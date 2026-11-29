import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { HealthcareStore } from "./src/server/healthcareStore.ts";
import {
  runCareCallTurn,
  runCareCallTurnStream,
  synthesizeCareCallSpeech,
  transcribePatientAudio,
} from "./src/server/carecallAgent.ts";

const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = path.resolve(process.cwd(), "data", "laya-db.json");
const store = new HealthcareStore(DB_PATH);

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "12mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      app: "Laya CareCall",
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      groqConfigured: Boolean(process.env.GROQ_API_KEY),
    });
  });

  app.get("/api/state", (_req, res) => {
    res.json(store.getState());
  });

  app.get("/api/hospitals", (req, res) => {
    const location = String(req.query.location ?? "");
    const speciality = String(req.query.speciality ?? "");
    res.json({ hospitals: store.findHospitals(location, speciality) });
  });

  app.get("/api/doctors", (req, res) => {
    const speciality = String(req.query.speciality ?? "");
    const language = req.query.language ? String(req.query.language) : undefined;
    res.json({ doctors: store.searchDoctors(speciality, language) });
  });

  app.get("/api/slots", (req, res) => {
    const doctorId = String(req.query.doctorId ?? "");
    const date = req.query.date ? String(req.query.date) : undefined;
    res.json({ slots: store.getAvailableSlots(doctorId, date) });
  });

  app.post("/api/chat", async (req, res) => {
    try {
      const { message, languageCode = "en", languageName = "English", history = [] } =
        req.body || {};

      if (!message || typeof message !== "string" || !message.trim()) {
        res.status(400).json({ error: "Please enter or speak a message." });
        return;
      }

      const result = await runCareCallTurn(store, {
        message: message.trim(),
        languageCode: String(languageCode),
        languageName: String(languageName),
        history: Array.isArray(history) ? history : [],
      });

      res.json({
        ...result,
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
      const text = await transcribePatientAudio(
        audioBase64,
        String(mimeType),
        String(languageName),
      );
      res.json({ text });
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : "Audio transcription failed.";
      res.status(500).json({ error: msg });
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
      res.json({ audioBase64: result.audioBase64, mimeType: result.mimeType });
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : "Speech synthesis failed.";
      const status =
        msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED") ? 429 : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.post("/api/appointments/:id/cancel", (req, res) => {
    try {
      const appointment = store.cancelAppointment(req.params.id);
      res.json({ appointment, state: store.getState() });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Cannot cancel appointment.",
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
      const appointment = store.rescheduleAppointment(req.params.id, String(newSlotId));
      res.json({ appointment, state: store.getState() });
    } catch (error) {
      res.status(400).json({
        error:
          error instanceof Error ? error.message : "Cannot reschedule appointment.",
      });
    }
  });

  app.post("/api/talk", (req, res) => {
    res.json({ ok: true, receivedAt: new Date().toISOString(), payload: req.body });
  });

  app.post("/api/subscribe", (req, res) => {
    res.json({ ok: true, receivedAt: new Date().toISOString(), payload: req.body });
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("/{*path}", (_req, res) => {
      const indexFile = path.join(distDir, "index.html");
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send("Build artifacts not found.");
      }
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Laya server listening on http://localhost:${PORT}`);
  });
}

startServer();
