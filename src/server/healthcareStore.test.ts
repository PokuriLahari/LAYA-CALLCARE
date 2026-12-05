import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  HealthcareStore,
  detectMedicalEmergency,
  resolveStoreDbPath,
} from "./healthcareStore.ts";
import {
  OLOSTEP_LIVE_WEB_LABEL,
  cleanTextForSpeech,
  executeTool,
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
  const todayIso = new Date().toISOString().slice(0, 10);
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

    const todayIso = new Date().toISOString().slice(0, 10);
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

  const bookedTurn = await runLocalFreeTierCareCallTurn(store, {
    message: "Yes please confirm SLOT-101-1",
    languageCode: "en",
    languageName: "English",
    history: [],
  });
  assert.equal(bookedTurn.toolEvents[0]?.name, "book_appointment");
  assert.equal(
    store.getState().appointments.some((a) => a.slotId === "SLOT-101-1"),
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

test("API routes return clean HTTP 200 browser fallbacks without Gemini API keys", async () => {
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
    assert.equal("geminiConfigured" in health, false);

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

test("application source contains zero Gemini API key or @google/genai references", () => {
  const files = [
    "src/server/carecallAgent.ts",
    "src/server/createApp.ts",
    "src/server/localFreeTierAgent.ts",
    "src/components/CareCallConsole.tsx",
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
      /gemini/i.test(content),
      false,
      `${rel} references Gemini`,
    );
    assert.equal(content.includes("@google/genai"), false, `${rel} imports @google/genai`);
  }
});

test("find_hospitals only calls Olostep on zero directory matches, labels result clearly, preserves verified phone numbers, and fails silently on error", async () => {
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
        assert.ok(init?.signal, "Olostep fetch must include 3s timeout AbortSignal");
        const body = JSON.parse(String(init?.body || "{}")) as { task?: string };
        if (body.task?.includes("BrokenCity")) {
          return new Response("Upstream error", { status: 500 });
        }
        return new Response(
          JSON.stringify({
            result: {
              json_content: JSON.stringify({
                summary:
                  "Ruby Hall Clinic in Pune offers Cardiology OPD consultations.",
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

    // 1. Directory match exists -> Olostep is NOT called & verified seed phone is preserved
    const dirResult = await executeTool(store, "find_hospitals", {
      location: "Hyderabad",
      speciality: "Cardiology",
      include_phone: true,
    });
    assert.equal(olostepCalls, 0);
    const dirModel = dirResult.modelResult as {
      hospitals: Array<{ name: string; phone?: string }>;
      liveWebResult: unknown;
    };
    assert.equal(dirModel.hospitals.length, 3);
    assert.equal(dirModel.hospitals[0].phone, "+91 40 6165 6565");
    assert.equal(dirModel.liveWebResult, null);

    // 2. Zero directory matches -> Olostep called, labelled clearly with first source URL, NOT added to verified directory
    const fallbackResult = await executeTool(store, "find_hospitals", {
      location: "Pune",
      speciality: "Cardiology",
    });
    assert.equal(olostepCalls, 1);
    const fbModel = fallbackResult.modelResult as {
      hospitals: unknown[];
      liveWebResult: {
        label: string;
        text: string;
        sourceUrl: string | null;
        verified: boolean;
      };
    };
    assert.equal(fbModel.hospitals.length, 0);
    assert.equal(fbModel.liveWebResult.label, OLOSTEP_LIVE_WEB_LABEL);
    assert.equal(fbModel.liveWebResult.verified, false);
    assert.ok(fbModel.liveWebResult.text.includes("Ruby Hall Clinic"));
    assert.equal(
      fbModel.liveWebResult.sourceUrl,
      "https://www.rubyhall.com/cardiology",
    );

    // 3. Olostep error -> fails silently to directory without throwing
    const errorResult = await executeTool(store, "find_hospitals", {
      location: "BrokenCity",
      speciality: "Cardiology",
    });
    assert.equal(olostepCalls, 2);
    const errModel = errorResult.modelResult as {
      hospitals: unknown[];
      liveWebResult: unknown;
      availableDirectoryCities?: string[];
    };
    assert.equal(errModel.hospitals.length, 0);
    assert.equal(errModel.liveWebResult, null);
    assert.ok(errModel.availableDirectoryCities?.includes("Hyderabad"));

    // 4. Local free-tier agent also surfaces labelled live web fallback for unverified city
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

