import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  DuplicateBookingError,
  HealthcareStore,
  detectMedicalEmergency,
  resolveStoreDbPath,
} from "./healthcareStore.ts";
import { getIstDateOffset, isSlotInPastIst } from "../utils/istTime.ts";
import {
  OLOSTEP_LIVE_WEB_LABEL,
  cleanTextForSpeech,
  executeTool,
  queryOlostepDiscovery,
  resolveOlostepApiKey,
  runCareCallTurnStream,
  streamGroqStep,
  toOpenAiTools,
} from "./carecallAgent.ts";
import {
  createThinkTagStreamFilter,
  runLocalFreeTierCareCallTurn,
  stripThinkTags,
} from "./localFreeTierAgent.ts";
import { createCareCallApiApp } from "./createApp.ts";

test("searchDoctors filters by speciality and language", () => {
  const store = new HealthcareStore(null);
  const cardio = store.searchDoctors("Cardiology", "Telugu");
  assert.ok(cardio.length >= 2);
  assert.ok(cardio.every((d) => d.speciality === "Cardiology"));
  assert.ok(cardio.every((d) => d.languages.includes("Telugu")));
});

test("findHospitals returns verified hospitals by location and speciality", () => {
  const store = new HealthcareStore(null);
  const hyd = store.findHospitals("Hyderabad", "Cardiology");
  assert.equal(hyd.length, 3);
  assert.ok(hyd.every((h) => h.city === "Hyderabad"));
});

test("registerPatient, bookAppointment, rescheduleAppointment, and cancelAppointment enforce real slot availability", () => {
  const store = new HealthcareStore(null);
  const { patient } = store.registerPatient("Ramaiah Naidu", "+91 90000 12345", "Telugu");
  assert.ok(patient.id.startsWith("PAT-"));

  const slotsBefore = store.getAvailableSlots("DR-101");
  assert.ok(slotsBefore.length >= 2);
  const firstSlot = slotsBefore[0];
  const secondSlot = slotsBefore[1];

  const booked = store.bookAppointment(patient.id, "DR-101", firstSlot.id);
  assert.equal(booked.status, "confirmed");
  assert.equal(booked.slotId, firstSlot.id);

  // Double-booking same slot must throw
  assert.throws(() => store.bookAppointment(patient.id, "DR-101", firstSlot.id));

  // Rescheduling moves booking and frees old slot
  const rescheduled = store.rescheduleAppointment(booked.id, secondSlot.id);
  assert.equal(rescheduled.status, "rescheduled");
  assert.equal(rescheduled.slotId, secondSlot.id);
  assert.ok(store.getAvailableSlots("DR-101").some((s) => s.id === firstSlot.id));

  // Cancelling removes the booking from Upcoming and frees second slot
  const cancelled = store.cancelAppointment(booked.id);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(
    store.getState().appointments.some((a) => a.id === booked.id),
    false,
  );
  assert.ok(store.getAvailableSlots("DR-101").some((s) => s.id === secondSlot.id));
});

test("seed state has no stale APT-1001 and provides future morning & evening slots from today+", () => {
  const store = new HealthcareStore(null);
  const state = store.getState();
  const todayIso = getIstDateOffset(0);
  assert.equal(state.appointments.length, 0);
  assert.equal(
    state.appointments.some((a) => a.id === "APT-1001"),
    false,
  );

  for (const doc of state.doctors) {
    const slots = store.getAvailableSlots(doc.id);
    assert.ok(slots.length >= 4, `${doc.id} should have upcoming slots`);
    assert.ok(
      slots.every((s) => s.date >= todayIso),
      `${doc.id} has stale slot dates`,
    );
    assert.ok(
      slots.some((s) => s.period === "Morning"),
      `${doc.id} missing morning slot`,
    );
    assert.ok(
      slots.some((s) => s.period === "Evening"),
      `${doc.id} missing evening slot`,
    );
  }
});

test("HealthcareStore migrates stale JSON store removing APT-1001 and restores browser-mirrored bookings via syncClientBookings", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "laya-store-"));
  const dbPath = path.join(tmpDir, "laya-db.json");
  try {
    fs.writeFileSync(
      dbPath,
      JSON.stringify({
        slots: [
          {
            id: "SLOT-101-1",
            doctorId: "DR-101",
            date: "2026-11-29",
            time: "09:30 AM",
            period: "Morning",
            available: true,
          },
        ],
        appointments: [
          {
            id: "APT-1001",
            patientId: "PAT-TEST-1",
            patientName: "Sita Ramayya",
            patientPhone: "+91 90000 11223",
            doctorId: "DR-103",
            doctorName: "Dr. Ananya Deshmukh",
            speciality: "General Medicine",
            hospitalName: "Yashoda Heart & Eye Institute",
            slotId: "SLOT-103-SEED",
            date: "2026-11-30",
            time: "10:30 AM",
            status: "confirmed",
            createdAt: "2026-11-27T10:15:00.000Z",
          },
        ],
      }),
      "utf8",
    );

    const todayIso = getIstDateOffset(0);
    const store = new HealthcareStore(dbPath);
    assert.equal(store.getState().appointments.length, 0);
    assert.ok(store.getState().slots.every((s) => s.date >= todayIso));

    const synced = store.syncClientBookings([
      {
        id: "APT-1099",
        patientId: "PAT-TEST-1",
        patientName: "Sita Ramayya",
        patientPhone: "+91 90000 11223",
        doctorId: "DR-101",
        doctorName: "Dr. Kavitha Rao",
        speciality: "Cardiology",
        hospitalName: "Care Heart & Super Speciality Hospital",
        slotId: "SLOT-101-1",
        date: todayIso,
        time: "09:30 AM",
        status: "confirmed",
        createdAt: new Date().toISOString(),
      },
    ]);
    assert.equal(synced.appointments.length, 1);
    assert.equal(synced.appointments[0].id, "APT-1099");
    assert.equal(
      synced.slots.find((s) => s.id === "SLOT-101-1")?.available,
      false,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("detectMedicalEmergency detects English, Telugu, and Hindi emergency phrases", () => {
  assert.equal(detectMedicalEmergency("I have severe chest pain").triggered, true);
  assert.equal(detectMedicalEmergency("నాకు ఛాతీ నొప్పిగా ఉంది").triggered, true);
  assert.equal(detectMedicalEmergency("मुझे सीने में दर्द हो रहा है").triggered, true);
  assert.equal(detectMedicalEmergency("I want to book an eye checkup tomorrow").triggered, false);
});

test("cleanTextForSpeech removes hospital phone numbers and internal IDs but preserves 108/112 and times", () => {
  const spoken = cleanTextForSpeech(
    "**Care Heart Hospital** +91 40 6165 6565 has Dr. Kavitha Rao (DR-101) at 9:30 AM. Call 108 or 112 in emergencies.",
  );
  assert.equal(spoken.includes("6165"), false);
  assert.equal(spoken.includes("DR-101"), false);
  assert.equal(spoken.includes("9:30 AM"), true);
  assert.equal(spoken.includes("108"), true);
  assert.equal(spoken.includes("112"), true);
});

test("toOpenAiTools produces valid lowercase JSON Schema definitions for Groq tool calling", () => {
  const tools = toOpenAiTools();
  assert.equal(tools.length, 7);
  const findHosp = tools.find((t) => t.function.name === "find_hospitals");
  assert.ok(findHosp);
  assert.equal(findHosp.function.parameters.type, "object");
  const props = findHosp.function.parameters.properties as Record<string, { type: string }>;
  assert.equal(props.location.type, "string");
  assert.equal(props.include_phone.type, "boolean");
});

test("resolveStoreDbPath uses writable tmpdir under Vercel and createCareCallApiApp returns Express handler", () => {
  const prevVercel = process.env.VERCEL;
  const prevCustom = process.env.CARECALL_DB_PATH;
  delete process.env.CARECALL_DB_PATH;
  process.env.VERCEL = "1";
  try {
    const resolved = resolveStoreDbPath();
    assert.equal(resolved, path.join(os.tmpdir(), "laya-db.json"));
    const { app, store } = createCareCallApiApp(new HealthcareStore(null));
    assert.equal(typeof app, "function");
    assert.ok(store.getState().hospitals.length > 0);
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevCustom === undefined) delete process.env.CARECALL_DB_PATH;
    else process.env.CARECALL_DB_PATH = prevCustom;
  }
});

function sseResponseFromChunks(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

test("streamGroqStep fails over on 404 model_not_found to an accessible Groq model and streams deltas", async () => {
  const originalFetch = globalThis.fetch;
  const attemptedModels: string[] = [];
  const deltas: string[] = [];

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || "{}")) as { model?: string };
    const model = body.model || "";
    attemptedModels.push(model);

    if (model !== "llama-3.1-8b-instant") {
      return new Response(
        JSON.stringify({
          error: {
            message: `The model \`${model}\` does not exist or you do not have access to it.`,
            type: "invalid_request_error",
            code: "model_not_found",
          },
        }),
        { status: 404, headers: { "Content-Type": "application/json" } },
      );
    }

    return sseResponseFromChunks([
      'data: {"choices":[{"delta":{"content":"Hello! "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"Which hospital would you like?"}}]}\n\n',
      "data: [DONE]\n\n",
    ]);
  }) as typeof fetch;

  try {
    const res = await streamGroqStep(
      "test-key",
      [{ role: "user", content: "Find a cardiologist" }],
      toOpenAiTools(),
      (d) => deltas.push(d),
    );
    assert.ok(attemptedModels.includes("llama-3.3-70b-versatile"));
    assert.equal(attemptedModels.at(-1), "llama-3.1-8b-instant");
    assert.equal(res.content, "Hello! Which hospital would you like?");
    assert.deepEqual(deltas, ["Hello! ", "Which hospital would you like?"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("streamGroqStep discovers accessible chat models from /v1/models when static candidates return 404", async () => {
  const originalFetch = globalThis.fetch;
  const attemptedModels: string[] = [];
  let modelsEndpointCalled = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/openai/v1/models")) {
      modelsEndpointCalled = true;
      return new Response(
        JSON.stringify({
          data: [
            { id: "whisper-large-v3", active: true },
            { id: "playai-tts", active: true },
            { id: "groq-custom-chat-70b", active: true },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    const body = JSON.parse(String(init?.body || "{}")) as { model?: string };
    const model = body.model || "";
    attemptedModels.push(model);

    if (model === "groq-custom-chat-70b") {
      return sseResponseFromChunks([
        'data: {"choices":[{"delta":{"content":"Discovered model ready."}}]}\n\n',
        "data: [DONE]\n\n",
      ]);
    }

    return new Response(
      JSON.stringify({
        error: {
          message: `The model \`${model}\` does not exist.`,
          code: "model_not_found",
        },
      }),
      { status: 404, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const res = await streamGroqStep(
      "test-key",
      [{ role: "user", content: "Hello" }],
      toOpenAiTools(),
    );
    assert.equal(modelsEndpointCalled, true);
    assert.equal(attemptedModels.includes("whisper-large-v3"), false);
    assert.equal(attemptedModels.includes("playai-tts"), false);
    assert.equal(attemptedModels.at(-1), "groq-custom-chat-70b");
    assert.equal(res.content, "Discovered model ready.");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("streamGroqStep fails fast on HTTP 401 unauthorized instead of exhausting all fallback models", async () => {
  const originalFetch = globalThis.fetch;
  let attempts = 0;

  globalThis.fetch = (async () => {
    attempts += 1;
    return new Response(
      JSON.stringify({ error: { message: "Invalid API Key", code: "invalid_api_key" } }),
      { status: 401, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        streamGroqStep(
          "bad-key",
          [{ role: "user", content: "Hello" }],
          toOpenAiTools(),
        ),
      /Groq HTTP 401/,
    );
    assert.equal(attempts, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("createThinkTagStreamFilter and stripThinkTags remove reasoning blocks cleanly", () => {
  assert.equal(
    stripThinkTags("<think>internal plan</think>Namaste! How can I help?"),
    "Namaste! How can I help?",
  );

  const filter = createThinkTagStreamFilter();
  const out =
    filter("<thi") +
    filter("nk>thinking ") +
    filter("across chunks</thi") +
    filter("nk>Care Heart ") +
    filter("Hospital is open.");
  assert.equal(out, "Care Heart Hospital is open.");
});

test("runLocalFreeTierCareCallTurn searches hospitals, checks slots, and books appointments without any API key", async () => {
  const store = new HealthcareStore(null);
  const searchTurn = await runLocalFreeTierCareCallTurn(store, {
    message: "హైదరాబాద్‌లో గుండె ఆసుపత్రులు చూపించండి",
    languageCode: "te",
    languageName: "Telugu",
    history: [],
  });
  assert.equal(searchTurn.toolEvents[0]?.name, "find_hospitals");
  assert.ok(searchTurn.reply.includes("Care Heart"));

  const slotTurn = await runLocalFreeTierCareCallTurn(store, {
    message: "Check Dr. Kavitha Rao's available slots",
    languageCode: "en",
    languageName: "English",
    history: [],
  });
  assert.equal(slotTurn.toolEvents[0]?.name, "get_available_slots");

  const openSlot = store.getAvailableSlots("DR-101")[0];
  assert.ok(openSlot);
  const bookedTurn = await runLocalFreeTierCareCallTurn(store, {
    message: `Yes please confirm ${openSlot.id}`,
    languageCode: "en",
    languageName: "English",
    history: [],
  });
  assert.equal(bookedTurn.toolEvents[0]?.name, "book_appointment");
  assert.equal(
    store.getState().appointments.some((a) => a.slotId === openSlot.id),
    true,
  );
});

test("runCareCallTurnStream works on free tier with no keys and falls back seamlessly on Groq 429", async () => {
  const prevGroq = process.env.GROQ_API_KEY;
  const originalFetch = globalThis.fetch;
  const store = new HealthcareStore(null);

  try {
    delete process.env.GROQ_API_KEY;
    const noKeyRes = await runCareCallTurnStream(store, {
      message: "Find cardiology hospitals in Hyderabad",
      languageCode: "en",
      languageName: "English",
      history: [],
    });
    assert.equal(noKeyRes.toolEvents[0]?.name, "find_hospitals");
    assert.ok(noKeyRes.reply.includes("Care Heart"));

    process.env.GROQ_API_KEY = "test-free-key";
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { message: "Rate limit" } }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    const rateLimitedRes = await runCareCallTurnStream(store, {
      message: "Check Dr. Kavitha Rao's available slots",
      languageCode: "en",
      languageName: "English",
      history: [],
    });
    assert.equal(rateLimitedRes.toolEvents[0]?.name, "get_available_slots");
    assert.ok(rateLimitedRes.reply.includes("Dr. Kavitha Rao"));
  } finally {
    globalThis.fetch = originalFetch;
    if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroq;
  }
});

test("API routes return clean HTTP 200 browser fallbacks without external AI keys", async () => {
  const prevGroq = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;
  const { app } = createCareCallApiApp(new HealthcareStore(null));
  const srv = http.createServer(app);
  await new Promise<void>((r) => srv.listen(0, r));
  const address = srv.address();
  const port = typeof address === "object" && address ? address.port : 0;

  try {
    const health = (await fetch(`http://127.0.0.1:${port}/api/health`).then((r) =>
      r.json(),
    )) as Record<string, unknown>;
    assert.equal(health.ok, true);
    assert.equal(health.freeTierOnly, true);
    const forbiddenHealthKey = `${"gem" + "ini"}Configured`;
    assert.equal(forbiddenHealthKey in health, false);

    const ttsRes = await fetch(`http://127.0.0.1:${port}/api/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "ନମସ୍କାର",
        languageName: "Odia",
        languageCode: "or",
      }),
    });
    assert.equal(ttsRes.status, 200);
    const ttsJson = (await ttsRes.json()) as {
      audioBase64: string | null;
      fallback?: string;
    };
    assert.equal(ttsJson.audioBase64, null);
    assert.equal(ttsJson.fallback, "browser_speech_synthesis");

    const sttRes = await fetch(`http://127.0.0.1:${port}/api/transcribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audioBase64: "AAAA",
        mimeType: "audio/webm",
        languageName: "English",
      }),
    });
    assert.equal(sttRes.status, 200);
    const sttJson = (await sttRes.json()) as {
      text: string;
      fallback?: string;
    };
    assert.equal(sttJson.text, "");
    assert.equal(sttJson.fallback, "browser_speech_recognition");
  } finally {
    srv.close();
    if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroq;
  }
});

test("application source contains zero legacy cloud-AI provider or SDK references", () => {
  const bannedProvider = "gem" + "ini";
  const bannedSdk = "@google/" + "ge" + "nai";
  const bannedRegex = new RegExp(bannedProvider, "i");
  const files = [
    "src/server/carecallAgent.ts",
    "src/server/createApp.ts",
    "src/server/localFreeTierAgent.ts",
    "src/server/healthcareStore.ts",
    "src/server/healthcareStore.test.ts",
    "src/components/CareCallConsole.tsx",
    "src/components/CareCallVoicePanel.tsx",
    "src/components/LanguageWelcomeScreen.tsx",
    "src/components/AdminDashboard.tsx",
    "src/App.tsx",
    "api/index.ts",
    "server.ts",
    ".env.example",
    "metadata.json",
    "package.json",
    "bun.lock",
  ];
  for (const rel of files) {
    const content = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
    assert.equal(
      bannedRegex.test(content),
      false,
      `${rel} references banned AI provider`,
    );
    assert.equal(content.includes(bannedSdk), false, `${rel} imports banned SDK`);
  }
});

test("find_hospitals queries Olostep whenever a location is specified, skips it on city-free browse, preserves verified phone numbers, and falls back cleanly on error", async () => {
  const prevOlostep = process.env.OLOSTEP_API_KEY;
  const originalFetch = globalThis.fetch;
  const store = new HealthcareStore(null);

  try {
    process.env.OLOSTEP_API_KEY = "test-olostep-key";
    let olostepCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://api.olostep.com/v1/answers") {
        olostepCalls += 1;
        assert.equal(
          (init?.headers as Record<string, string>)?.Authorization,
          "Bearer test-olostep-key",
        );
        assert.ok(init?.signal, "Olostep fetch must include timeout AbortSignal");
        const body = JSON.parse(String(init?.body || "{}")) as { task?: string };
        if (body.task?.includes("BrokenCity")) {
          return new Response("Upstream error", { status: 500 });
        }
        if (body.task?.includes("Hyderabad")) {
          return new Response(
            JSON.stringify({
              result: {
                json_content: {
                  summary: "Live web search found NIMS Hospital in Panjagutta, Hyderabad.",
                  hospitals: [
                    {
                      name: "NIMS Hospital",
                      area: "Panjagutta",
                      city: "Hyderabad",
                      specialities: ["Cardiology"],
                      phone: "NOT_FOUND",
                      sourceUrl: "https://www.nims.edu.in/cardiology",
                    },
                  ],
                },
                sources: ["https://www.nims.edu.in/cardiology"],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            result: {
              json_content: JSON.stringify({
                summary:
                  "Ruby Hall Clinic in Pune offers Cardiology OPD consultations.",
                hospitals: [
                  {
                    name: "Ruby Hall Clinic",
                    area: "Sangamwadi",
                    city: "Pune",
                    specialities: ["Cardiology"],
                    phone: "+91 20 6645 5100",
                    sourceUrl: "https://www.rubyhall.com/cardiology",
                  },
                ],
              }),
              sources: [
                "https://www.rubyhall.com/cardiology",
                "https://example.com/other",
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    // 1. Directory match exists with explicit location -> Olostep IS called alongside verified directory, and verified phone is preserved
    const dirResult = await executeTool(store, "find_hospitals", {
      location: "Hyderabad",
      speciality: "Cardiology",
      include_phone: true,
    });
    assert.equal(olostepCalls, 1);
    const dirModel = dirResult.modelResult as {
      hospitals: Array<{ name: string; phone?: string }>;
      liveHospitals: Array<{ name: string; phone?: string; sourceUrl?: string | null; verified: boolean }>;
      liveWebResult: { verified: boolean; text: string } | null;
    };
    assert.equal(dirModel.hospitals.length, 3);
    assert.equal(dirModel.hospitals[0].phone, "+91 40 6165 6565");
    assert.equal(dirModel.liveHospitals.length, 1);
    assert.equal(dirModel.liveHospitals[0].name, "NIMS Hospital");
    assert.equal(dirModel.liveHospitals[0].verified, false);
    assert.equal(dirModel.liveHospitals[0].phone, undefined, "NOT_FOUND phone must not be exposed or invented");
    assert.equal(dirModel.liveWebResult?.verified, false);

    // 2. Empty location & speciality -> Olostep is NOT called (default All Cities verified directory)
    const allResult = await executeTool(store, "find_hospitals", {
      location: "",
      speciality: "",
    });
    assert.equal(olostepCalls, 1);
    assert.equal((allResult.modelResult as { hospitals: unknown[] }).hospitals.length, 7);

    // 3. Zero directory matches -> Olostep called, labelled clearly with source URL, NOT added to verified directory
    const fallbackResult = await executeTool(store, "find_hospitals", {
      location: "Pune",
      speciality: "Cardiology",
    });
    assert.equal(olostepCalls, 2);
    const fbModel = fallbackResult.modelResult as {
      hospitals: unknown[];
      liveHospitals: Array<{ name: string; phone?: string; sourceUrl?: string | null }>;
      liveWebResult: {
        label: string;
        text: string;
        sourceUrl: string | null;
        verified: boolean;
      };
    };
    assert.equal(fbModel.hospitals.length, 0);
    assert.equal(fbModel.liveHospitals[0]?.name, "Ruby Hall Clinic");
    assert.equal(fbModel.liveHospitals[0]?.phone, "+91 20 6645 5100");
    assert.equal(fbModel.liveWebResult.label, OLOSTEP_LIVE_WEB_LABEL);
    assert.equal(fbModel.liveWebResult.verified, false);
    assert.ok(fbModel.liveWebResult.text.includes("Ruby Hall Clinic"));
    assert.equal(
      fbModel.liveWebResult.sourceUrl,
      "https://www.rubyhall.com/cardiology",
    );

    // 4. Olostep error -> fails cleanly to directory without throwing
    const errorResult = await executeTool(store, "find_hospitals", {
      location: "BrokenCity",
      speciality: "Cardiology",
    });
    assert.equal(olostepCalls, 3);
    const errModel = errorResult.modelResult as {
      hospitals: unknown[];
      liveWebResult: unknown;
      liveWebStatus?: string;
      availableDirectoryCities?: string[];
    };
    assert.equal(errModel.hospitals.length, 0);
    assert.equal(errModel.liveWebResult, null);
    assert.equal(errModel.liveWebStatus, "error");
    assert.ok(errModel.availableDirectoryCities?.includes("Hyderabad"));

    // 5. Local free-tier agent also surfaces labelled live web fallback for unverified city
    const localTurn = await runLocalFreeTierCareCallTurn(store, {
      message: "Find Cardiology hospitals in Pune",
      languageCode: "en",
      languageName: "English",
      history: [],
    });
    assert.ok(localTurn.reply.includes(OLOSTEP_LIVE_WEB_LABEL));
    assert.ok(localTurn.reply.includes("https://www.rubyhall.com/cardiology"));
  } finally {
    globalThis.fetch = originalFetch;
    if (prevOlostep === undefined) delete process.env.OLOSTEP_API_KEY;
    else process.env.OLOSTEP_API_KEY = prevOlostep;
  }
});

test("runCareCallTurnStream makes exactly one Groq chat completion call per message", async () => {
  const store = new HealthcareStore(null);
  const originalFetch = globalThis.fetch;
  const prevGroqKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "gsk_test_123456789";

  let groqCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("api.groq.com/openai/v1/chat/completions")) {
      groqCalls++;
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              `data: {"choices":[{"delta":{"content":"We have verified heart hospitals in Hyderabad."}}]}\n\ndata: [DONE]\n\n`,
            ),
          );
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  try {
    const result = await runCareCallTurnStream(store, {
      message: "Show heart hospitals in Hyderabad",
      languageCode: "en",
      languageName: "English",
      history: [],
    });

    assert.equal(groqCalls, 1, "Must make exactly 1 Groq call");
    assert.ok(result.toolEvents.length > 0, "Pre-resolves find_hospitals tool events");
    assert.equal(result.toolEvents[0].name, "find_hospitals");
    assert.ok(result.reply.includes("heart hospitals in Hyderabad"));
  } finally {
    globalThis.fetch = originalFetch;
    if (prevGroqKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroqKey;
  }
});

test("HealthcareStore seed starts with zero assumed patients and persists conversations via /api/conversation", async () => {
  const store = new HealthcareStore(null);
  const state = store.getState();
  assert.equal(state.patients.length, 0);
  assert.equal(state.appointments.length, 0);
  assert.equal(
    state.doctors.some((d) => d.name === "Dr. Lakshmi Narayana"),
    true,
    "Directory doctor Dr. Lakshmi Narayana must be preserved",
  );

  const { app } = createCareCallApiApp(store);
  const srv = http.createServer(app);
  await new Promise<void>((r) => srv.listen(0, r));
  const address = srv.address();
  const port = typeof address === "object" && address ? address.port : 0;

  try {
    const saveRes = await fetch(`http://127.0.0.1:${port}/api/conversation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        homeMessages: [
          {
            role: "user",
            text: "Show heart hospitals in Hyderabad",
            timestamp: "2026-12-04T10:00:00.000Z",
          },
        ],
        homeLanguageCode: "en",
      }),
    });
    assert.equal(saveRes.status, 200);

    const getRes = await fetch(`http://127.0.0.1:${port}/api/conversation`).then((r) =>
      r.json(),
    ) as { homeMessages: Array<{ text: string }>; homeLanguageCode: string };
    assert.equal(getRes.homeLanguageCode, "en");
    assert.equal(getRes.homeMessages.length, 1);
    assert.equal(getRes.homeMessages[0].text, "Show heart hospitals in Hyderabad");
  } finally {
    srv.close();
  }
});

test("runLocalFreeTierCareCallTurn remembers hospital across turns and resolves slots without re-asking", async () => {
  const store = new HealthcareStore(null);
  const turn1 = await runLocalFreeTierCareCallTurn(store, {
    message: "I want Apollo Jubilee Heart Centre in Hyderabad",
    languageCode: "en",
    languageName: "English",
    history: [],
  });
  assert.ok(turn1.reply.includes("Apollo Jubilee Heart Centre"));

  const turn2 = await runLocalFreeTierCareCallTurn(store, {
    message: "What slots tomorrow morning?",
    languageCode: "en",
    languageName: "English",
    history: [
      { role: "user", text: "I want Apollo Jubilee Heart Centre in Hyderabad" },
      { role: "assistant", text: turn1.reply },
    ],
  });
  assert.equal(turn2.toolEvents[0]?.name, "get_available_slots");
  assert.ok(turn2.reply.includes("Dr. Srinivasulu"));

  const turn3 = await runLocalFreeTierCareCallTurn(store, {
    message: "11:00 AM",
    languageCode: "en",
    languageName: "English",
    history: [
      { role: "user", text: "I want Apollo Jubilee Heart Centre in Hyderabad" },
      { role: "assistant", text: turn1.reply },
      { role: "user", text: "What slots tomorrow morning?" },
      { role: "assistant", text: turn2.reply },
    ],
  });
  assert.ok(turn3.reply.includes("11:00 AM"));
  assert.ok(turn3.reply.includes("Apollo Jubilee Heart Centre"));

  const turn4 = await runLocalFreeTierCareCallTurn(store, {
    message: "Yes, please confirm",
    languageCode: "en",
    languageName: "English",
    history: [
      { role: "user", text: "I want Apollo Jubilee Heart Centre in Hyderabad" },
      { role: "assistant", text: turn1.reply },
      { role: "user", text: "What slots tomorrow morning?" },
      { role: "assistant", text: turn2.reply },
      { role: "user", text: "11:00 AM" },
      { role: "assistant", text: turn3.reply },
    ],
  });
  assert.equal(turn4.toolEvents[0]?.name, "book_appointment");
  const booked = store.getState().appointments[0];
  assert.ok(booked);
  assert.equal(booked.hospitalName, "Apollo Jubilee Heart Centre");
  assert.equal(booked.time, "11:00 AM");
});

test("city-free hospital queries return hospitals across all directory cities without defaulting to Hyderabad", async () => {
  const store = new HealthcareStore(null);

  // 1. executeTool with empty location returns all 7 hospitals across 5 cities
  const toolRes = await executeTool(store, "find_hospitals", { location: "" });
  const toolModel = toolRes.modelResult as {
    hospitals: Array<{ name: string; city: string }>;
    directoryCities?: string[];
  };
  assert.equal(toolModel.hospitals.length, 7);
  assert.ok(toolModel.directoryCities?.includes("Hyderabad"));
  assert.ok(toolModel.directoryCities?.includes("Bengaluru"));
  assert.ok(toolModel.directoryCities?.includes("Chennai"));
  assert.ok(toolModel.directoryCities?.includes("Vijayawada"));
  assert.ok(toolModel.directoryCities?.includes("Delhi"));

  // 2. Local free-tier agent handles "Show me hospitals" in English and Telugu across all cities
  for (const [langCode, langName, msg] of [
    ["en", "English", "Show me hospitals"],
    ["te", "Telugu", "ఆసుపత్రులు చూపించండి"],
  ] as const) {
    const res = await runLocalFreeTierCareCallTurn(store, {
      message: msg,
      languageCode: langCode,
      languageName: langName,
      history: [],
    });
    assert.ok(res.reply.includes("Hyderabad"));
    assert.ok(res.reply.includes("Bengaluru"));
    assert.ok(res.reply.includes("Chennai"));
    assert.ok(res.reply.includes("Vijayawada"));
    assert.ok(res.reply.includes("Delhi"));
  }

  // 3. runCareCallTurnStream pre-resolution does not default location to "Hyderabad"
  const originalFetch = globalThis.fetch;
  const prevGroqKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "gsk_test_123456789";

  globalThis.fetch = (async () =>
    sseResponseFromChunks([
      'data: {"choices":[{"delta":{"content":"Across India we have Care Heart in Hyderabad, Manipal in Bengaluru, and MIOT in Chennai."}}]}\n\n',
      "data: [DONE]\n\n",
    ])) as typeof fetch;

  try {
    const streamRes = await runCareCallTurnStream(store, {
      message: "Show me hospitals",
      languageCode: "en",
      languageName: "English",
      history: [],
    });
    const findEv = streamRes.toolEvents.find((e) => e.name === "find_hospitals");
    assert.ok(findEv);
    assert.equal((findEv.args as { location?: string }).location, "");
    const foundList = (findEv.result as { hospitals: Array<{ city: string }> }).hospitals;
    assert.equal(new Set(foundList.map((h) => h.city)).size, 5);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevGroqKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroqKey;
  }
});

test("duplicate booking prevention blocks identical patient/doctor/date/time across direct store and HTTP 409 API while allowing different patients", async () => {
  const store = new HealthcareStore(null);
  const { app } = createCareCallApiApp(store);
  const srv = http.createServer(app);
  await new Promise<void>((r) => srv.listen(0, r));
  const address = srv.address();
  const port = typeof address === "object" && address ? address.port : 0;

  try {
    const openSlots = store.getAvailableSlots("DR-101");
    assert.ok(openSlots.length >= 2);
    const slot1 = openSlots[0];
    const slot2 = openSlots[1];

    // 1. First booking for Rama Devi succeeds
    const res1 = await fetch(`http://127.0.0.1:${port}/api/appointments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        patientName: "Rama Devi",
        doctorId: "DR-101",
        slotId: slot1.id,
      }),
    });
    assert.equal(res1.status, 200);

    // 2. Duplicate booking for trimmed/case-insensitive same patient on same doctor+date+time returns 409 DUPLICATE_BOOKING
    // even if a second matching slot record existed or same slot is attempted
    const patClone = store.ensureBookingPatient("  rama devi  ", undefined, "English");
    assert.throws(
      () => store.bookAppointment(patClone.id, "DR-101", slot1.id),
      (err: unknown) => err instanceof DuplicateBookingError && err.code === "DUPLICATE_BOOKING",
    );

    const resDup = await fetch(`http://127.0.0.1:${port}/api/appointments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        patientName: " rama devi ",
        doctorId: "DR-101",
        slotId: slot1.id,
      }),
    });
    assert.equal(resDup.status, 409);
    const dupJson = (await resDup.json()) as {
      code: string;
      existingAppointment?: { patientName: string };
      alternatives?: Array<{ id: string }>;
    };
    assert.equal(dupJson.code, "DUPLICATE_BOOKING");
    assert.equal(dupJson.existingAppointment?.patientName, "Rama Devi");
    assert.ok((dupJson.alternatives?.length ?? 0) >= 1);

    // 3. Different patient booking a different open slot succeeds
    const res2 = await fetch(`http://127.0.0.1:${port}/api/appointments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        patientName: "Lakshmi Rao",
        doctorId: "DR-101",
        slotId: slot2.id,
      }),
    });
    assert.equal(res2.status, 200);

    // 4. GET /api/slots?doctorId=DR-101&includeUnavailable=1 exposes booked slots with available: false
    const slotsRes = (await fetch(
      `http://127.0.0.1:${port}/api/slots?doctorId=DR-101&includeUnavailable=1`,
    ).then((r) => r.json())) as {
      slots: Array<{ id: string; available: boolean }>;
      allSlots: Array<{ id: string; available: boolean }>;
    };
    const slot1Meta = slotsRes.slots.find((s) => s.id === slot1.id);
    assert.equal(slot1Meta?.available, false);

    // 5. Unnamed ("") and "Walk-in Patient" map to same duplicate key
    const openOther = store.getAvailableSlots("DR-102")[0];
    const walkin1 = store.ensureBookingPatient("", undefined, "English");
    store.bookAppointment(walkin1.id, "DR-102", openOther.id);
    const walkin2 = store.ensureBookingPatient("Walk-in Patient", undefined, "English");
    assert.throws(
      () => store.bookAppointment(walkin2.id, "DR-102", openOther.id),
      (err: unknown) => err instanceof DuplicateBookingError,
    );
  } finally {
    srv.close();
  }
});

test("isSlotInPastIst blocks past dates and elapsed IST clock times while allowing future slots", () => {
  // 2026-12-06 10:00 AM UTC === 2026-12-06 03:30 PM IST (15:30 IST)
  const ref = new Date("2026-12-06T10:00:00.000Z");
  assert.equal(isSlotInPastIst("2026-12-05", "05:00 PM", ref), true);
  assert.equal(isSlotInPastIst("2026-12-06", "09:30 AM", ref), true);
  assert.equal(isSlotInPastIst("2026-12-06", "03:30 PM", ref), true);
  assert.equal(isSlotInPastIst("2026-12-06", "05:15 PM", ref), false);
  assert.equal(isSlotInPastIst("2026-12-07", "09:30 AM", ref), false);
});

test("zero verified directory matches report Olostep unavailability clearly with verified alternatives instead of inventing hospitals", async () => {
  const prevOlostep = process.env.OLOSTEP_API_KEY;
  delete process.env.OLOSTEP_API_KEY;
  const store = new HealthcareStore(null);

  try {
    const eyeVjw = await runLocalFreeTierCareCallTurn(store, {
      message: "Show eye specialists in Vijayawada",
      languageCode: "en",
      languageName: "English",
      history: [],
    });
    assert.equal(eyeVjw.toolEvents[0]?.name, "find_hospitals");
    assert.ok(eyeVjw.reply.includes("Live web search is not available right now"));
    assert.ok(eyeVjw.reply.includes("Yashoda Heart & Eye Institute") || eyeVjw.reply.includes("Hyderabad"));

    const dentNzb = await runLocalFreeTierCareCallTurn(store, {
      message: "I need a dentist in Nizamabad",
      languageCode: "en",
      languageName: "English",
      history: [],
    });
    assert.equal(dentNzb.toolEvents[0]?.name, "find_hospitals");
    assert.ok(dentNzb.reply.includes("Live web search is not available right now"));
    assert.equal(store.getState().hospitals.length, 7);
  } finally {
    if (prevOlostep === undefined) delete process.env.OLOSTEP_API_KEY;
    else process.env.OLOSTEP_API_KEY = prevOlostep;
  }
});

test("resolveOlostepApiKey trims quotes and resolves fallback Secret env names, and queryOlostepDiscovery avoids fabricating missing phones", async () => {
  const prevKeys = {
    OLOSTEP_API_KEY: process.env.OLOSTEP_API_KEY,
    OLOSTEP_KEY: process.env.OLOSTEP_KEY,
    OLOSTEP_SECRET: process.env.OLOSTEP_SECRET,
    VITE_OLOSTEP_API_KEY: process.env.VITE_OLOSTEP_API_KEY,
  };
  const originalFetch = globalThis.fetch;

  try {
    delete process.env.OLOSTEP_API_KEY;
    delete process.env.OLOSTEP_KEY;
    delete process.env.OLOSTEP_SECRET;
    delete process.env.VITE_OLOSTEP_API_KEY;
    assert.equal(resolveOlostepApiKey(), "");

    process.env.OLOSTEP_KEY = ' "olostep_trimmed_secret" ';
    assert.equal(resolveOlostepApiKey(), "olostep_trimmed_secret");

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          result: {
            json_content: JSON.stringify({
              summary: "Live eye clinics in Vijayawada",
              hospitals: [
                {
                  name: "L V Prasad Eye Institute",
                  area: "Tadepalli",
                  city: "Vijayawada",
                  specialities: ["Ophthalmology"],
                  phone: "NOT_FOUND",
                  sourceUrl: "https://www.lvpei.org/vijayawada",
                },
              ],
            }),
            sources: ["https://www.lvpei.org/vijayawada"],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;

    const res = await queryOlostepDiscovery("Vijayawada", "Ophthalmology");
    assert.equal(res.status, "ok");
    assert.equal(res.liveHospitals.length, 1);
    assert.equal(res.liveHospitals[0].name, "L V Prasad Eye Institute");
    assert.equal(res.liveHospitals[0].phone, undefined);
    assert.equal(res.liveHospitals[0].sourceUrl, "https://www.lvpei.org/vijayawada");
  } finally {
    globalThis.fetch = originalFetch;
    for (const [k, v] of Object.entries(prevKeys)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("GET /api/hospitals returns all 7 verified hospitals by default and separates verified vs live Olostep results when location is set", async () => {
  const prevOlostep = process.env.OLOSTEP_API_KEY;
  const originalFetch = globalThis.fetch;
  const store = new HealthcareStore(null);
  const { app } = createCareCallApiApp(store);
  const srv = http.createServer(app);
  await new Promise<void>((r) => srv.listen(0, r));
  const address = srv.address();
  const port = typeof address === "object" && address ? address.port : 0;

  try {
    process.env.OLOSTEP_API_KEY = "test-olostep-key";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://api.olostep.com/v1/answers") {
        return new Response(
          JSON.stringify({
            result: {
              json_content: {
                summary: "Live eye hospitals found in Vijayawada.",
                hospitals: [
                  {
                    name: "Vasan Eye Care Vijayawada",
                    area: "MG Road",
                    city: "Vijayawada",
                    specialities: ["Ophthalmology"],
                    phone: "NOT_FOUND",
                    sourceUrl: "https://example.org/vasan-vijayawada",
                  },
                ],
              },
              sources: ["https://example.org/vasan-vijayawada"],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const allRes = (await fetch(`http://127.0.0.1:${port}/api/hospitals`).then(
      (r) => r.json(),
    )) as {
      hospitals: Array<{ city: string }>;
      liveHospitals: unknown[];
      liveWebStatus: string;
    };
    assert.equal(allRes.hospitals.length, 7);
    assert.equal(new Set(allRes.hospitals.map((h) => h.city)).size, 5);
    assert.equal(allRes.liveHospitals.length, 0);
    assert.equal(allRes.liveWebStatus, "idle");

    const vjwRes = (await fetch(
      `http://127.0.0.1:${port}/api/hospitals?location=Vijayawada`,
    ).then((r) => r.json())) as {
      hospitals: Array<{ id: string; name: string }>;
      liveHospitals: Array<{ name: string; phone?: string; sourceUrl?: string | null; verified: boolean }>;
      liveWebStatus: string;
    };
    assert.equal(vjwRes.hospitals.length, 1);
    assert.equal(
      vjwRes.hospitals[0].name,
      "Ramesh Cardiac & Multispeciality Hospital",
    );
    assert.equal(vjwRes.liveHospitals.length, 1);
    assert.equal(vjwRes.liveHospitals[0].name, "Vasan Eye Care Vijayawada");
    assert.equal(vjwRes.liveHospitals[0].phone, undefined);
    assert.equal(vjwRes.liveHospitals[0].verified, false);
    assert.equal(vjwRes.liveWebStatus, "ok");
  } finally {
    srv.close();
    globalThis.fetch = originalFetch;
    if (prevOlostep === undefined) delete process.env.OLOSTEP_API_KEY;
    else process.env.OLOSTEP_API_KEY = prevOlostep;
  }
});

test("Show me hospitals after prior Hyderabad turns still lists all 5 cities instead of defaulting to Hyderabad", async () => {
  const store = new HealthcareStore(null);
  const history = [
    { role: "user" as const, text: "Show heart hospitals in Hyderabad" },
    { role: "assistant" as const, text: "Here are Care Heart and Apollo Jubilee in Hyderabad." },
  ];

  const turn = await runLocalFreeTierCareCallTurn(store, {
    message: "Show me hospitals",
    languageCode: "en",
    languageName: "English",
    history,
  });
  const findEv = turn.toolEvents.find((e) => e.name === "find_hospitals");
  assert.equal((findEv?.args as { location?: string })?.location, "");
  assert.ok(turn.reply.includes("Hyderabad"));
  assert.ok(turn.reply.includes("Bengaluru"));
  assert.ok(turn.reply.includes("Chennai"));
  assert.ok(turn.reply.includes("Vijayawada"));
  assert.ok(turn.reply.includes("Delhi"));

  // Also test streamed Groq pre-resolution with prior Hyderabad history
  const originalFetch = globalThis.fetch;
  const prevGroqKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "gsk_test_123456789";
  globalThis.fetch = (async () =>
    sseResponseFromChunks([
      'data: {"choices":[{"delta":{"content":"Across India, we have hospitals in Hyderabad, Bengaluru, Chennai, Vijayawada, and Delhi."}}]}\n\n',
      "data: [DONE]\n\n",
    ])) as typeof fetch;

  try {
    const streamed = await runCareCallTurnStream(store, {
      message: "Show me hospitals",
      languageCode: "en",
      languageName: "English",
      history,
    });
    const streamFind = streamed.toolEvents.find((e) => e.name === "find_hospitals");
    assert.equal((streamFind?.args as { location?: string })?.location, "");
    assert.equal((streamFind?.result as { hospitals: unknown[] }).hospitals.length, 7);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevGroqKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroqKey;
  }
});

test("POST /api/appointments supports liveHospitalRequest phone-confirmation requests without fake slots and allows cancellation", async () => {
  const store = new HealthcareStore(null);
  const { app } = createCareCallApiApp(store);
  const srv = http.createServer(app);
  await new Promise<void>((r) => srv.listen(0, r));
  const address = srv.address();
  const port = typeof address === "object" && address ? address.port : 0;

  try {
    const createRes = await fetch(`http://127.0.0.1:${port}/api/appointments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        patientName: "Sita Devi",
        language: "Telugu",
        liveHospitalRequest: {
          name: "Vasan Eye Care",
          area: "MG Road",
          city: "Vijayawada",
          specialities: ["Ophthalmology"],
          sourceUrl: "https://example.org/vasan",
        },
      }),
    });
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()) as {
      appointment: {
        id: string;
        status: string;
        bookingType?: string;
        hospitalName: string;
        date: string;
        time: string;
        hospitalPhone?: string;
        sourceUrl?: string;
      };
    };
    assert.equal(created.appointment.status, "request");
    assert.equal(created.appointment.bookingType, "phone_confirmation_request");
    assert.equal(created.appointment.hospitalName, "Vasan Eye Care");
    assert.equal(created.appointment.date, "");
    assert.equal(created.appointment.time, "To be confirmed by phone");
    assert.equal(created.appointment.hospitalPhone, undefined);
    assert.equal(created.appointment.sourceUrl, "https://example.org/vasan");

    // Reschedule is rejected for phone_confirmation_request
    const reschedRes = await fetch(
      `http://127.0.0.1:${port}/api/appointments/${created.appointment.id}/reschedule`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newSlotId: "SLOT-1" }),
      },
    );
    assert.equal(reschedRes.status, 400);

    // Cancel succeeds and removes from upcoming appointments
    const cancelRes = await fetch(
      `http://127.0.0.1:${port}/api/appointments/${created.appointment.id}/cancel`,
      { method: "POST" },
    );
    assert.equal(cancelRes.status, 200);
    const cancelledJson = (await cancelRes.json()) as {
      appointment: { status: string };
      state: { appointments: unknown[] };
    };
    assert.equal(cancelledJson.appointment.status, "cancelled");
    assert.equal(store.getState().appointments.length, 0);
  } finally {
    srv.close();
  }
});



