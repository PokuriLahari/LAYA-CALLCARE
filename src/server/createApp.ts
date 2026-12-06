import express from "express";
import { calculateDistanceKm } from "../utils/elderlyFlow.ts";
import {
  DuplicateBookingError,
  HealthcareStore,
  SlotUnavailableError,
  resolveStoreDbPath,
} from "./healthcareStore.ts";
import {
  queryOlostepDiscovery,
  resolveGroqApiKey,
  resolveOlostepApiKey,
  runCareCallTurn,
  runCareCallTurnStream,
  synthesizeCareCallSpeech,
  transcribePatientAudio,
} from "./carecallAgent.ts";

async function reverseGeocodeCoords(
  lat: number,
  lon: number,
): Promise<string> {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`;
    const res = await fetch(url, {
      headers: {
        "User-Agent": "LayaCareCall/1.0 (https://carecall.local)",
        "Accept-Language": "en",
      },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return "";
    const data = (await res.json()) as {
      address?: {
        city?: string;
        town?: string;
        village?: string;
        state_district?: string;
        county?: string;
        suburb?: string;
        state?: string;
      };
    };
    const addr = data.address || {};
    return (
      addr.city ||
      addr.town ||
      addr.village ||
      addr.suburb ||
      addr.state_district ||
      addr.county ||
      addr.state ||
      ""
    ).trim();
  } catch {
    return "";
  }
}

export interface CareCallAppContext {
  app: express.Express;
  store: HealthcareStore;
}

export function createCareCallApiApp(
  existingStore?: HealthcareStore,
): CareCallAppContext {
  const store = existingStore ?? new HealthcareStore(resolveStoreDbPath());
  const app = express();
  app.use(express.json({ limit: "12mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      app: "Laya CareCall",
      freeTierOnly: true,
      groqConfigured: Boolean(resolveGroqApiKey()),
      olostepConfigured: Boolean(resolveOlostepApiKey()),
      runtime: process.env.VERCEL ? "vercel" : "node",
    });
  });

  app.get("/api/state", (_req, res) => {
    res.json(store.getState());
  });

  app.post("/api/state/sync", (req, res) => {
    const { appointments = [], patients = [] } = req.body || {};
    const state = store.syncClientBookings(
      Array.isArray(appointments) ? appointments : [],
      Array.isArray(patients) ? patients : [],
    );
    res.json(state);
  });

  app.get("/api/conversation", (_req, res) => {
    res.json(store.getConversations());
  });

  app.post("/api/conversation", (req, res) => {
    const body = req.body || {};
    const saved = store.saveConversations(body);
    res.json(saved);
  });

  app.post("/api/appointments", (req, res) => {
    try {
      const {
        patientId,
        patientName,
        patientPhone,
        preferredLanguage = "English",
        doctorId,
        slotId,
        liveHospitalRequest,
      } = req.body || {};

      const resolveOrCreatePatientId = () => {
        let resolved = patientId ? String(patientId) : "";
        const hasExplicitPatient =
          resolved &&
          store.getState().patients.some((p) => p.id === resolved);
        if (!hasExplicitPatient) {
          if (patientName && patientPhone) {
            const reg = store.registerPatient(
              String(patientName),
              String(patientPhone),
              String(preferredLanguage),
            );
            resolved = reg.patient.id;
          } else {
            const ensured = store.ensureBookingPatient(
              patientName ? String(patientName) : undefined,
              patientPhone ? String(patientPhone) : undefined,
              String(preferredLanguage),
            );
            resolved = ensured.id;
          }
        }
        return resolved;
      };

      if (liveHospitalRequest && typeof liveHospitalRequest === "object") {
        const reqName = String(liveHospitalRequest.name ?? "").trim();
        if (!reqName) {
          res.status(400).json({ error: "Hospital name is required." });
          return;
        }
        const resolvedPatientId = resolveOrCreatePatientId();
        const appointment = store.createLiveHospitalRequest({
          patientId: resolvedPatientId,
          hospitalName: reqName,
          city: liveHospitalRequest.city
            ? String(liveHospitalRequest.city)
            : undefined,
          area: liveHospitalRequest.area
            ? String(liveHospitalRequest.area)
            : undefined,
          speciality: liveHospitalRequest.speciality
            ? String(liveHospitalRequest.speciality)
            : undefined,
          sourceUrl: liveHospitalRequest.sourceUrl
            ? String(liveHospitalRequest.sourceUrl)
            : null,
          phone: liveHospitalRequest.phone
            ? String(liveHospitalRequest.phone)
            : undefined,
        });
        res.json({ appointment, state: store.getState() });
        return;
      }

      if (!doctorId || !slotId) {
        res.status(400).json({ error: "doctorId and slotId are required." });
        return;
      }
      const resolvedPatientId = resolveOrCreatePatientId();
      const appointment = store.bookAppointment(
        resolvedPatientId,
        String(doctorId),
        String(slotId),
      );
      res.json({ appointment, state: store.getState() });
    } catch (error) {
      if (error instanceof DuplicateBookingError) {
        res.status(409).json({
          error: error.message,
          code: error.code,
          existingAppointment: error.existingAppointment,
          alternatives: error.alternatives,
        });
        return;
      }
      if (error instanceof SlotUnavailableError) {
        res.status(409).json({
          error: error.message,
          code: error.code,
          alternatives: error.alternatives,
        });
        return;
      }
      res.status(400).json({
        error:
          error instanceof Error ? error.message : "Cannot book appointment.",
      });
    }
  });

  app.get("/api/hospitals", async (req, res) => {
    const location = String(req.query.location ?? "").trim();
    const speciality = String(req.query.speciality ?? "").trim();
    const latRaw = req.query.lat;
    const lonRaw = req.query.lon;
    const latNum = latRaw !== undefined ? Number(latRaw) : NaN;
    const lonNum = lonRaw !== undefined ? Number(lonRaw) : NaN;
    const hasCoords =
      Number.isFinite(latNum) &&
      Number.isFinite(lonNum) &&
      Math.abs(latNum) <= 90 &&
      Math.abs(lonNum) <= 180;

    let resolvedLocation = location;
    if (!resolvedLocation && hasCoords) {
      const reverseCity = await reverseGeocodeCoords(latNum, lonNum);
      resolvedLocation =
        reverseCity || `near ${latNum.toFixed(4)}, ${lonNum.toFixed(4)}`;
    }

    let hospitals = store.findHospitals(location, speciality);
    if (hasCoords) {
      const baseList =
        hospitals.length > 0 ? hospitals : store.findHospitals("", speciality);
      hospitals = baseList
        .map((h) => {
          if (typeof h.lat === "number" && typeof h.lon === "number") {
            return {
              ...h,
              distanceKm: calculateDistanceKm(latNum, lonNum, h.lat, h.lon),
            };
          }
          return h;
        })
        .sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
    }

    if (resolvedLocation) {
      const discovery = await queryOlostepDiscovery(
        resolvedLocation,
        speciality,
      );
      res.json({
        hospitals,
        liveHospitals: discovery.liveHospitals,
        liveWebResults: discovery.liveWebResult ? [discovery.liveWebResult] : [],
        liveWebStatus: discovery.liveWebResult ? "ok" : discovery.status,
        resolvedLocation,
        olostepDiagnostic: discovery.diagnostic,
      });
      return;
    }

    res.json({
      hospitals,
      liveHospitals: [],
      liveWebResults: [],
      liveWebStatus: "idle",
      resolvedLocation: "",
    });
  });

  app.get("/api/doctors", (req, res) => {
    const speciality = String(req.query.speciality ?? "");
    const language = req.query.language ? String(req.query.language) : undefined;
    res.json({ doctors: store.searchDoctors(speciality, language) });
  });

  app.get("/api/slots", (req, res) => {
    const doctorId = String(req.query.doctorId ?? "");
    const date = req.query.date ? String(req.query.date) : undefined;
    const includeUnavailable =
      String(req.query.includeUnavailable ?? "") === "1" ||
      String(req.query.includeUnavailable ?? "") === "true";
    const availableSlots = store.getAvailableSlots(doctorId, date);
    const allSlots = store.getDoctorSlots(doctorId, date);
    res.json({
      slots: includeUnavailable ? allSlots : availableSlots,
      allSlots,
    });
  });

  app.post("/api/chat", async (req, res) => {
    try {
      const {
        message,
        languageCode = req.body?.language || "en",
        languageName = req.body?.languageName || "English",
        history = req.body?.conversationHistory || [],
        activeLocation = "",
      } = req.body || {};

      if (!message || typeof message !== "string" || !message.trim()) {
        res.status(400).json({ error: "Please enter or speak a message." });
        return;
      }

      const result = await runCareCallTurn(store, {
        message: message.trim(),
        languageCode: String(languageCode),
        languageName: String(languageName),
        history: Array.isArray(history) ? history : [],
        activeLocation:
          typeof activeLocation === "string" ? activeLocation.trim() : "",
      });

      res.json({
        ...result,
        text: result.reply,
        state: store.getState(),
      });
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : "Failed to contact CareCall AI.";
      const status =
        msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")
          ? 429
          : msg.includes("503") || msg.includes("UNAVAILABLE")
            ? 503
            : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.post("/api/chat/stream", async (req, res) => {
    let clientClosed = false;
    res.on("close", () => {
      if (!res.writableFinished) {
        clientClosed = true;
      }
    });

    try {
      const {
        message,
        languageCode = "en",
        languageName = "English",
        history = [],
        activeLocation = "",
      } = req.body || {};

      if (!message || typeof message !== "string" || !message.trim()) {
        res.status(400).json({ error: "Please enter or speak a message." });
        return;
      }

      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();

      const writeEvent = (payload: Record<string, unknown>) => {
        if (!clientClosed && !res.writableEnded) {
          res.write(`${JSON.stringify(payload)}\n`);
        }
      };

      const result = await runCareCallTurnStream(
        store,
        {
          message: message.trim(),
          languageCode: String(languageCode),
          languageName: String(languageName),
          history: Array.isArray(history) ? history : [],
          activeLocation:
            typeof activeLocation === "string" ? activeLocation.trim() : "",
        },
        {
          onTools: (toolEvents) => {
            writeEvent({
              type: "tools",
              toolEvents,
              state: store.getState(),
            });
          },
          onDelta: (text) => {
            writeEvent({
              type: "delta",
              text,
            });
          },
        },
      );

      writeEvent({
        type: "reply",
        ...result,
        state: store.getState(),
      });

      if (!res.writableEnded) {
        res.end();
      }
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : "Failed to contact CareCall AI.";
      const status =
        msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")
          ? 429
          : msg.includes("503") || msg.includes("UNAVAILABLE")
            ? 503
            : 500;
      if (!res.headersSent) {
        res.status(status).json({ error: msg });
      } else {
        if (!clientClosed && !res.writableEnded) {
          res.write(`${JSON.stringify({ type: "error", error: msg })}\n`);
          res.end();
        }
      }
    }
  });

  app.post("/api/transcribe", async (req, res) => {
    try {
      const { audioBase64, mimeType = "audio/webm", languageName = "English" } =
        req.body || {};
      if (!audioBase64 || typeof audioBase64 !== "string") {
        res.status(400).json({ error: "Audio payload is required." });
        return;
      }
      const result = await transcribePatientAudio(
        audioBase64,
        String(mimeType),
        String(languageName),
      );
      res.json(result);
    } catch {
      res.json({ text: "", fallback: "browser_speech_recognition" });
    }
  });

  app.post("/api/tts", async (req, res) => {
    try {
      const {
        text,
        languageName = "English",
        languageCode,
      } = req.body || {};
      if (!text || typeof text !== "string" || !text.trim()) {
        res.status(400).json({ error: "Text is required for speech output." });
        return;
      }
      const result = await synthesizeCareCallSpeech(
        text.trim(),
        String(languageName),
        typeof languageCode === "string" ? languageCode : undefined,
      );
      if (!result) {
        res.json({ audioBase64: null, fallback: "browser_speech_synthesis" });
        return;
      }
      res.json({ audioBase64: result.audioBase64, mimeType: result.mimeType });
    } catch {
      res.json({ audioBase64: null, fallback: "browser_speech_synthesis" });
    }
  });

  app.post("/api/appointments/:id/cancel", (req, res) => {
    try {
      const appointment = store.cancelAppointment(req.params.id);
      res.json({ appointment, state: store.getState() });
    } catch (error) {
      res.status(400).json({
        error:
          error instanceof Error ? error.message : "Cannot cancel appointment.",
      });
    }
  });

  app.post("/api/appointments/:id/reschedule", (req, res) => {
    try {
      const { newSlotId } = req.body || {};
      if (!newSlotId) {
        res.status(400).json({ error: "newSlotId is required." });
        return;
      }
      const appointment = store.rescheduleAppointment(
        req.params.id,
        String(newSlotId),
      );
      res.json({ appointment, state: store.getState() });
    } catch (error) {
      res.status(400).json({
        error:
          error instanceof Error
            ? error.message
            : "Cannot reschedule appointment.",
      });
    }
  });

  app.post("/api/talk", (req, res) => {
    res.json({ ok: true, receivedAt: new Date().toISOString(), payload: req.body });
  });

  app.post("/api/subscribe", (req, res) => {
    res.json({ ok: true, receivedAt: new Date().toISOString(), payload: req.body });
  });

  return { app, store };
}
