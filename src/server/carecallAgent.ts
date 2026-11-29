import {
  GoogleGenAI,
  ThinkingLevel,
  Type,
  type Content,
  type FunctionDeclaration,
} from "@google/genai";
import type { ToolEvent } from "../types/laya.ts";
import { sanitizeSpeechText, splitTtsSegment } from "../utils/speechStream.ts";
import { detectMedicalEmergency, HealthcareStore } from "./healthcareStore.ts";

const MODEL_CONVERSATION_FAST = "gemini-3.1-flash-lite";
const MODEL_CONVERSATION_FALLBACK = "gemini-4-hydrogen";
const MODEL_TRANSCRIBE = "gemini-3.5-transcribe";
const MODEL_TTS = "gemini-3.8-flash-lite-tts";
const MODEL_GROQ_PRIMARY = "llama-3.3-70b-versatile";
const MODEL_GROQ_FALLBACK = "llama-3.1-8b-instant";
const MODEL_GROQ_TRANSCRIBE = "whisper-large-v3-turbo";

// In-memory bounded TTS cache so greetings, emergency alerts, and repeated phrases play instantly
const ttsAudioCache = new Map<string, { audioBase64: string; mimeType: string }>();
const TTS_CACHE_MAX = 80;
let geminiTtsCooldownUntil = 0;

const LANGUAGE_NAME_TO_CODE: Record<string, string> = {
  telugu: "te",
  hindi: "hi",
  english: "en",
  tamil: "ta",
  kannada: "kn",
  malayalam: "ml",
  marathi: "mr",
  bengali: "bn",
  gujarati: "gu",
  punjabi: "pa",
  odia: "or",
  urdu: "ur",
};

const FALLBACK_TTS_SUPPORTED = new Set([
  "te",
  "hi",
  "en",
  "ta",
  "kn",
  "ml",
  "mr",
  "bn",
  "gu",
  "pa",
  "ur",
]);

export function cleanTextForSpeech(text: string): string {
  return sanitizeSpeechText(text);
}

let cachedAi: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  if (cachedAi) return cachedAi;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not configured. Please add it in Settings > Secrets.",
    );
  }
  cachedAi = new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
  return cachedAi;
}

const EMERGENCY_MESSAGES: Record<string, string> = {
  te: "ఇది వైద్య అత్యవసర పరిస్థితిగా కనిపిస్తోంది. దయచేసి వెంటనే 108 లేదా 112 కు కాల్ చేయండి లేదా సమీపంలోని ఆసుపత్రి అత్యవసర విభాగానికి వెళ్లండి. నేను సాధారణ అపాయింట్‌మెంట్‌ల కోసం మాత్రమే సహాయం చేయగలను.",
  hi: "यह एक चिकित्सीय आपात स्थिति लग रही है। कृपया तुरंत 108 या 112 पर कॉल करें या नजदीकी अस्पताल के इमरजेंसी विभाग में जाएं। मैं केवल सामान्य अपॉइंटमेंट बुकिंग में मदद कर सकता हूँ।",
  ta: "இது மருத்துவ அவசர நிலையாகத் தெரிகிறது. தயவுசெய்து உடனே 108 அல்லது 112 ஐ அழைக்கவும் அல்லது அருகிலுள்ள மருத்துவமனையின் அவசரப் பிரிவுக்குச் செல்லவும்.",
  kn: "ಇದು ವೈದ್ಯಕೀಯ ತುರ್ತು ಪರಿಸ್ಥಿತಿಯಂತೆ ಕಾಣುತ್ತಿದೆ. ದಯವಿಟ್ಟು ತಕ್ಷಣ 108 ಅಥವಾ 112 ಕ್ಕೆ ಕರೆ ಮಾಡಿ ಅಥವಾ ಹತ್ತಿರದ ಆಸ್ಪತ್ರೆಯ ತುರ್ತು ವಿಭಾಗಕ್ಕೆ ಭೇಟಿ ನೀಡಿ.",
  ml: "ഇത് ഒരു അടിയന്തര വൈദ്യസഹായ സാഹചര്യമായി തോന്നുന്നു. ദയവായി ഉടൻ 108 അല്ലെങ്കിൽ 112 എന്ന നമ്പറിൽ വിളിക്കുക, അല്ലെങ്കിൽ അടുത്തുള്ള ആശുപത്രിയിലെ എമർജൻസി വിഭാഗത്തിൽ പോകുക.",
  en: "This sounds like a medical emergency. Please call 108 or 112 immediately, or go to the nearest hospital emergency department right away. Laya CareCall only assists with routine appointments and cannot provide emergency care or medical diagnosis.",
};

const TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: "search_doctors",
    description:
      "Search verified doctors by medical speciality and optional language, returning doctors with their next available slots.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        speciality: {
          type: Type.STRING,
          description:
            "Medical speciality such as Cardiology, General Medicine, Orthopedics, Ophthalmology, Neurology, or Pulmonology.",
        },
        language: {
          type: Type.STRING,
          description:
            "Optional preferred language spoken by the doctor, e.g. Telugu, Hindi, English, Tamil, Kannada.",
        },
      },
      required: ["speciality"],
    },
  },
  {
    name: "find_hospitals",
    description:
      "Find verified hospitals in a city or area for a speciality, returning hospital names, areas, doctors, and available slots. Set include_phone=true ONLY if the patient explicitly asked for a phone number.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        location: {
          type: Type.STRING,
          description:
            "City or neighbourhood, e.g. Hyderabad, Banjara Hills, Bengaluru, Chennai, Vijayawada, Delhi.",
        },
        speciality: {
          type: Type.STRING,
          description:
            "Optional speciality such as Cardiology, Eye, Orthopedics, Neurology.",
        },
        include_phone: {
          type: Type.BOOLEAN,
          description:
            "Only set true if the patient explicitly asked for a hospital's phone number.",
        },
      },
      required: ["location"],
    },
  },
  {
    name: "get_available_slots",
    description:
      "Retrieve currently unbooked appointment slots for a given doctor ID and optional date (YYYY-MM-DD).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        doctor_id: {
          type: Type.STRING,
          description: "Doctor ID such as DR-101, DR-102, DR-103.",
        },
        date: {
          type: Type.STRING,
          description: "Optional date filter in YYYY-MM-DD format.",
        },
      },
      required: ["doctor_id"],
    },
  },
  {
    name: "register_patient",
    description:
      "Register a patient profile in the backend database before booking an appointment.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: {
          type: Type.STRING,
          description: "Full name of the patient.",
        },
        phone: {
          type: Type.STRING,
          description: "Patient phone number.",
        },
        preferred_language: {
          type: Type.STRING,
          description: "Patient's preferred language, e.g. Telugu, Hindi, English.",
        },
      },
      required: ["name", "phone", "preferred_language"],
    },
  },
  {
    name: "book_appointment",
    description:
      "Book a confirmed appointment ONLY after the patient explicitly confirms the doctor, date, time, and their details.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        patient_id: {
          type: Type.STRING,
          description: "Patient ID returned by register_patient (e.g. PAT-001).",
        },
        doctor_id: {
          type: Type.STRING,
          description: "Doctor ID (e.g. DR-101).",
        },
        slot_id: {
          type: Type.STRING,
          description:
            "Exact available slot ID returned by get_available_slots (e.g. SLOT-101-1).",
        },
      },
      required: ["patient_id", "doctor_id", "slot_id"],
    },
  },
  {
    name: "cancel_appointment",
    description:
      "Cancel an existing appointment ONLY after the patient explicitly confirms cancellation.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        appointment_id: {
          type: Type.STRING,
          description: "Appointment ID such as APT-1001.",
        },
      },
      required: ["appointment_id"],
    },
  },
  {
    name: "reschedule_appointment",
    description:
      "Reschedule an existing appointment to a new available slot ONLY after the patient explicitly confirms.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        appointment_id: {
          type: Type.STRING,
          description: "Appointment ID such as APT-1001.",
        },
        new_slot_id: {
          type: Type.STRING,
          description: "New available slot ID from get_available_slots.",
        },
      },
      required: ["appointment_id", "new_slot_id"],
    },
  },
];

interface OpenAiToolSchema {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

function convertSchemaNode(node: unknown): unknown {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(convertSchemaNode);
  const record = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (k === "type" && typeof v === "string") {
      out[k] = v.toLowerCase();
    } else {
      out[k] = convertSchemaNode(v);
    }
  }
  return out;
}

export function toOpenAiTools(
  declarations: FunctionDeclaration[] = TOOL_DECLARATIONS,
): OpenAiToolSchema[] {
  return declarations.map((decl) => ({
    type: "function",
    function: {
      name: decl.name || "",
      description: decl.description || "",
      parameters: (convertSchemaNode(decl.parameters) as Record<string, unknown>) || {
        type: "object",
        properties: {},
      },
    },
  }));
}

async function queryOlostepIfConfigured(
  location: string,
  speciality: string,
): Promise<string | null> {
  const key = process.env.OLOSTEP_API_KEY;
  if (!key) return null;
  try {
    const response = await fetch("https://api.olostep.com/v1/answers", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        task: `Find official hospital pages for ${speciality || "healthcare"} hospitals in ${location}, extracting hospital name, area, and speciality.`,
      }),
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      result?: { json_content?: string; content?: string };
    };
    return data.result?.content || data.result?.json_content || null;
  } catch {
    return null;
  }
}

interface ExecutedToolPayload {
  uiResult: unknown;
  modelResult: unknown;
}

async function executeTool(
  store: HealthcareStore,
  name: string,
  args: Record<string, unknown>,
): Promise<ExecutedToolPayload> {
  switch (name) {
    case "search_doctors": {
      const speciality = String(args.speciality ?? "");
      const language = args.language ? String(args.language) : undefined;
      const doctors = store.searchDoctors(speciality, language);
      const enriched = doctors.map((d) => ({
        id: d.id,
        name: d.name,
        speciality: d.speciality,
        hospitalName: d.hospitalName,
        city: d.city,
        languages: d.languages,
        consultationFeeInr: d.consultationFeeInr,
        availableSlots: store.getAvailableSlots(d.id).slice(0, 4),
      }));
      return {
        uiResult: { doctors },
        modelResult: { doctors: enriched },
      };
    }
    case "find_hospitals": {
      const location = String(args.location ?? "");
      const speciality = args.speciality ? String(args.speciality) : "";
      const includePhone = Boolean(args.include_phone);
      const hospitals = store.findHospitals(location, speciality);
      const allDoctors = store.getState().doctors;
      const olostepSummary =
        hospitals.length === 0
          ? await queryOlostepIfConfigured(location, speciality)
          : null;

      const modelHospitals = hospitals.map((h) => {
        const hospitalDoctors = allDoctors
          .filter((d) => d.hospitalId === h.id)
          .map((d) => d.name);
        return {
          name: h.name,
          area: h.area,
          city: h.city,
          specialities: h.specialities,
          doctors: hospitalDoctors,
          ...(includePhone ? { phone: h.phone } : {}),
        };
      });

      return {
        uiResult: {
          hospitals,
          webSource: olostepSummary ? "olostep_live" : "verified_hospital_directory",
        },
        modelResult: {
          hospitals: modelHospitals,
          olostepSummary,
        },
      };
    }
    case "get_available_slots": {
      const doctorId = String(args.doctor_id ?? "");
      const date = args.date ? String(args.date) : undefined;
      const payload = {
        doctorId,
        slots: store.getAvailableSlots(doctorId, date),
      };
      return { uiResult: payload, modelResult: payload };
    }
    case "register_patient": {
      const payload = store.registerPatient(
        String(args.name ?? ""),
        String(args.phone ?? ""),
        String(args.preferred_language ?? "English"),
      );
      return { uiResult: payload, modelResult: payload };
    }
    case "book_appointment": {
      const payload = {
        appointment: store.bookAppointment(
          String(args.patient_id ?? ""),
          String(args.doctor_id ?? ""),
          String(args.slot_id ?? ""),
        ),
      };
      return { uiResult: payload, modelResult: payload };
    }
    case "cancel_appointment": {
      const payload = {
        appointment: store.cancelAppointment(String(args.appointment_id ?? "")),
      };
      return { uiResult: payload, modelResult: payload };
    }
    case "reschedule_appointment": {
      const payload = {
        appointment: store.rescheduleAppointment(
          String(args.appointment_id ?? ""),
          String(args.new_slot_id ?? ""),
        ),
      };
      return { uiResult: payload, modelResult: payload };
    }
    default: {
      const payload = { error: `Unknown tool: ${name}` };
      return { uiResult: payload, modelResult: payload };
    }
  }
}

export interface RunCareCallTurnInput {
  message: string;
  languageCode: string;
  languageName: string;
  history: Array<{ role: "user" | "assistant"; text: string }>;
}

export interface RunCareCallTurnOutput {
  reply: string;
  toolEvents: ToolEvent[];
  emergencyAlert: {
    triggered: boolean;
    message?: string;
  };
}

async function generateWithRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  const delays = [500, 1200];
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient = msg.includes("503") || msg.includes("UNAVAILABLE");
      if (!isTransient || attempt === delays.length) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, delays[attempt]));
    }
  }
  throw lastError;
}

interface GroqChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: {
      name: string;
      arguments: string;
    };
  }>;
}

interface GroqChatCompletionResponse {
  choices?: Array<{
    message?: GroqChatMessage;
  }>;
  error?: {
    message?: string;
  };
}

export interface StreamTurnCallbacks {
  onDelta?: (textDelta: string) => void;
  onTools?: (toolEvents: ToolEvent[]) => void;
}

interface GroqStreamToolAccumulator {
  id: string;
  name: string;
  arguments: string;
}

async function streamGroqStep(
  groqKey: string,
  messages: GroqChatMessage[],
  tools: OpenAiToolSchema[],
  onDelta?: (delta: string) => void,
): Promise<{
  content: string;
  toolCalls: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
}> {
  const models = [MODEL_GROQ_PRIMARY, MODEL_GROQ_FALLBACK];
  let lastErr: Error | null = null;

  for (const model of models) {
    const t0 = Date.now();
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${groqKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        tools,
        tool_choice: "auto",
        temperature: 0.3,
        max_tokens: 320,
        stream: true,
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok || !res.body) {
      const errBody = await res.text().catch(() => "");
      lastErr = new Error(`Groq HTTP ${res.status}: ${errBody.slice(0, 300)}`);
      if (res.status !== 429 && res.status !== 503) {
        throw lastErr;
      }
      continue;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullContent = "";
    const toolMap = new Map<number, GroqStreamToolAccumulator>();

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;

        let parsed: {
          choices?: Array<{
            delta?: {
              content?: string;
              tool_calls?: Array<{
                index?: number;
                id?: string;
                function?: { name?: string; arguments?: string };
              }>;
            };
          }>;
        };
        try {
          parsed = JSON.parse(payload);
        } catch {
          continue;
        }

        const delta = parsed.choices?.[0]?.delta;
        if (!delta) continue;

        if (delta.tool_calls && delta.tool_calls.length > 0) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            const existing = toolMap.get(idx) ?? {
              id: tc.id || `call_${idx}`,
              name: "",
              arguments: "",
            };
            if (tc.id) existing.id = tc.id;
            if (tc.function?.name) existing.name += tc.function.name;
            if (tc.function?.arguments) existing.arguments += tc.function.arguments;
            toolMap.set(idx, existing);
          }
        }

        if (delta.content) {
          fullContent += delta.content;
          if (toolMap.size === 0) {
            onDelta?.(delta.content);
          }
        }
      }
    }

    console.log(`[CareCall] groq-stream model=${model} ms=${Date.now() - t0}`);
    const toolCalls = Array.from(toolMap.entries())
      .sort(([a], [b]) => a - b)
      .map(([, acc]) => ({
        id: acc.id,
        type: "function" as const,
        function: {
          name: acc.name,
          arguments: acc.arguments,
        },
      }));

    return { content: fullContent, toolCalls };
  }

  throw lastErr || new Error("Groq streaming request failed.");
}

async function runGroqCareCallTurn(
  store: HealthcareStore,
  input: RunCareCallTurnInput,
  systemInstruction: string,
  groqKey: string,
  callbacks?: StreamTurnCallbacks,
): Promise<RunCareCallTurnOutput> {
  const tools = toOpenAiTools();
  const messages: GroqChatMessage[] = [
    { role: "system", content: systemInstruction },
    ...input.history.slice(-8).map((turn) => ({
      role: turn.role as "user" | "assistant",
      content: turn.text,
    })),
    { role: "user", content: input.message },
  ];

  const toolEvents: ToolEvent[] = [];

  for (let step = 0; step < 5; step++) {
    const stepRes = await streamGroqStep(
      groqKey,
      messages,
      tools,
      callbacks?.onDelta,
    );

    if (stepRes.toolCalls.length === 0) {
      const replyText = stepRes.content.trim();
      const finalReply =
        replyText ||
        "I am here to help you book or manage your hospital appointment. Which hospital or doctor would you like to visit?";
      if (!replyText) {
        callbacks?.onDelta?.(finalReply);
      }
      return {
        reply: finalReply,
        toolEvents,
        emergencyAlert: { triggered: false },
      };
    }

    messages.push({
      role: "assistant",
      content: stepRes.content || null,
      tool_calls: stepRes.toolCalls,
    });

    for (const call of stepRes.toolCalls) {
      const callName = call.function?.name || "";
      let callArgs: Record<string, unknown> = {};
      try {
        callArgs = call.function?.arguments
          ? (JSON.parse(call.function.arguments) as Record<string, unknown>)
          : {};
      } catch {
        callArgs = {};
      }

      let executed: ExecutedToolPayload;
      try {
        executed = await executeTool(store, callName, callArgs);
      } catch (err) {
        const errPayload = {
          error: err instanceof Error ? err.message : "Tool execution failed",
        };
        executed = { uiResult: errPayload, modelResult: errPayload };
      }

      toolEvents.push({
        name: callName,
        args: callArgs,
        result: executed.uiResult,
      });

      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(executed.modelResult),
      });
    }

    callbacks?.onTools?.([...toolEvents]);
  }

  const fallback =
    "I checked the hospital records for you. Which hospital or time would you like me to book?";
  callbacks?.onDelta?.(fallback);
  return {
    reply: fallback,
    toolEvents,
    emergencyAlert: { triggered: false },
  };
}

export async function runCareCallTurnStream(
  store: HealthcareStore,
  input: RunCareCallTurnInput,
  callbacks?: StreamTurnCallbacks,
): Promise<RunCareCallTurnOutput> {
  const emergency = detectMedicalEmergency(input.message);
  if (emergency.triggered) {
    const emergencyMessage =
      EMERGENCY_MESSAGES[input.languageCode] || EMERGENCY_MESSAGES.en;
    callbacks?.onDelta?.(emergencyMessage);
    return {
      reply: emergencyMessage,
      toolEvents: [],
      emergencyAlert: {
        triggered: true,
        message: emergencyMessage,
      },
    };
  }

  const stateSnapshot = store.getState();

  const systemInstruction = `You are CareCall by Laya, a warm, calm healthcare appointment assistant for elderly patients in India.

Strict Rules:
1. Language & Length: Reply warmly in ${input.languageName} using simple everyday words in 2 to 3 short sentences maximum so it sounds clear and fast when spoken aloud. No markdown bullets or bold formatting.
2. Never Read Phone Numbers or IDs: NEVER include hospital phone numbers, street PIN codes, websites, or internal IDs (DR-101, HOSP-01, SLOT-101-1, PAT-001) in your reply unless the patient explicitly asks for a phone number.
3. Guided Follow-up (Ask ONE question per turn):
   - When showing hospitals: briefly name 2 or 3 matching hospitals and their area (not their phone numbers), then ask which hospital the patient would like to book at (e.g., "Which hospital would you like to book at — Care Heart Hospital in Banjara Hills or Apollo Jubilee Heart Centre?").
   - When the patient chooses a hospital or doctor: offer 2 or 3 open dates/times from the tool data and ask which time works best.
   - Before calling book_appointment, cancel_appointment, or reschedule_appointment: briefly confirm doctor, hospital, date, time, and patient name, and ask "Should I confirm this appointment?" first.
4. Real Data Only: Never invent doctors, hospitals, slots, or bookings. Always use the backend tools.
5. Safety: For emergencies (chest pain, breathing trouble, fainting, stroke), tell them to call 108 or 112 right away.
6. Context (Today is 2026-11-28): Registered patients: ${JSON.stringify(stateSnapshot.patients.map((p) => ({ id: p.id, name: p.name, phone: p.phone, preferredLanguage: p.preferredLanguage })))}. Active appointments: ${JSON.stringify(stateSnapshot.appointments.filter((a) => a.status !== "cancelled").map((a) => ({ id: a.id, patientName: a.patientName, doctorName: a.doctorName, date: a.date, time: a.time })))}.`;

  const groqKey = process.env.GROQ_API_KEY?.trim();
  if (groqKey) {
    try {
      return await runGroqCareCallTurn(
        store,
        input,
        systemInstruction,
        groqKey,
        callbacks,
      );
    } catch (groqErr) {
      const msg = groqErr instanceof Error ? groqErr.message : String(groqErr);
      console.warn(`[CareCall] Groq stream failed, trying Gemini fallback: ${msg}`);
      if (!process.env.GEMINI_API_KEY) {
        throw groqErr;
      }
    }
  }

  const ai = getGeminiClient();
  const contents: Content[] = input.history.slice(-8).map((turn) => ({
    role: turn.role === "assistant" ? "model" : "user",
    parts: [{ text: turn.text }],
  }));
  contents.push({
    role: "user",
    parts: [{ text: input.message }],
  });

  const toolEvents: ToolEvent[] = [];

  const streamGeminiStep = async (step: number) => {
    const runModelStream = async (
      model: string,
      thinkingLevel: ThinkingLevel,
      timeoutMs: number,
    ) => {
      const t0 = Date.now();
      const stream = await ai.models.generateContentStream({
        model,
        contents,
        config: {
          systemInstruction,
          tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
          thinkingConfig: { thinkingLevel },
          abortSignal: AbortSignal.timeout(timeoutMs),
        },
      });

      let fullText = "";
      const collectedCalls: Array<{
        id?: string;
        name?: string;
        args?: Record<string, unknown>;
      }> = [];
      let lastCandidateContent: Content | undefined;

      for await (const chunk of stream) {
        if (chunk.functionCalls && chunk.functionCalls.length > 0) {
          for (const fc of chunk.functionCalls) {
            collectedCalls.push({
              id: fc.id,
              name: fc.name,
              args: (fc.args || {}) as Record<string, unknown>,
            });
          }
        }
        const candContent = chunk.candidates?.[0]?.content;
        if (candContent) {
          lastCandidateContent = candContent;
        }
        const delta = chunk.text || "";
        if (delta && collectedCalls.length === 0) {
          fullText += delta;
          callbacks?.onDelta?.(delta);
        }
      }

      console.log(
        `[CareCall] gemini-stream step=${step} model=${model} ms=${Date.now() - t0}`,
      );
      return { fullText, collectedCalls, lastCandidateContent };
    };

    try {
      return await runModelStream(
        MODEL_CONVERSATION_FAST,
        ThinkingLevel.MINIMAL,
        15000,
      );
    } catch (fastErr) {
      const fastMsg = fastErr instanceof Error ? fastErr.message : String(fastErr);
      console.warn(
        `[CareCall] step=${step} fast stream failed: ${fastMsg}`,
      );
      const isFailover =
        fastMsg.includes("404") ||
        fastMsg.includes("NOT_FOUND") ||
        fastMsg.includes("429") ||
        fastMsg.includes("RESOURCE_EXHAUSTED") ||
        fastMsg.includes("503") ||
        fastMsg.includes("UNAVAILABLE") ||
        fastMsg.includes("Timeout") ||
        fastMsg.includes("aborted") ||
        fastMsg.includes("400") ||
        fastMsg.includes("INVALID_ARGUMENT");
      if (isFailover) {
        try {
          return await runModelStream(
            MODEL_CONVERSATION_FALLBACK,
            ThinkingLevel.LOW,
            35000,
          );
        } catch (fallbackErr) {
          const fbMsg =
            fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
          if (fbMsg.includes("429") || fbMsg.includes("RESOURCE_EXHAUSTED")) {
            throw new Error(
              "Gemini API free-tier daily quota (429 RESOURCE_EXHAUSTED) has been reached. Upgrading to a paid tier or selecting a billing-enabled API key in Settings > Secrets increases your quota.",
            );
          }
          if (fastMsg.includes("503") || fbMsg.includes("503")) {
            throw new Error(
              "Gemini AI service is temporarily experiencing high demand (503 UNAVAILABLE). Please try again in a moment.",
            );
          }
          throw new Error(`CareCall AI error: ${fbMsg}`);
        }
      }
      throw fastErr;
    }
  };

  for (let step = 0; step < 5; step++) {
    const stepRes = await streamGeminiStep(step);

    if (stepRes.collectedCalls.length === 0) {
      const replyText = stepRes.fullText.trim();
      const finalReply =
        replyText ||
        "I am here to help you book or manage your hospital appointment. Which hospital or doctor would you like to visit?";
      if (!replyText) {
        callbacks?.onDelta?.(finalReply);
      }
      return {
        reply: finalReply,
        toolEvents,
        emergencyAlert: { triggered: false },
      };
    }

    if (stepRes.lastCandidateContent) {
      contents.push(stepRes.lastCandidateContent);
    } else {
      contents.push({
        role: "model",
        parts: stepRes.collectedCalls.map((fc) => ({
          functionCall: {
            id: fc.id,
            name: fc.name || "",
            args: fc.args || {},
          },
        })),
      });
    }

    const functionResponseParts = [];
    for (const call of stepRes.collectedCalls) {
      const callName = call.name || "";
      const callArgs = call.args || {};
      let executed: ExecutedToolPayload;
      try {
        executed = await executeTool(store, callName, callArgs);
      } catch (err) {
        const errPayload = {
          error: err instanceof Error ? err.message : "Tool execution failed",
        };
        executed = { uiResult: errPayload, modelResult: errPayload };
      }
      toolEvents.push({
        name: callName,
        args: callArgs,
        result: executed.uiResult,
      });
      functionResponseParts.push({
        functionResponse: {
          id: call.id,
          name: callName,
          response: { result: executed.modelResult },
        },
      });
    }

    callbacks?.onTools?.([...toolEvents]);

    contents.push({
      role: "user",
      parts: functionResponseParts,
    });
  }

  const fallback =
    "I checked the hospital records for you. Which hospital or time would you like me to book?";
  callbacks?.onDelta?.(fallback);
  return {
    reply: fallback,
    toolEvents,
    emergencyAlert: { triggered: false },
  };
}

export async function runCareCallTurn(
  store: HealthcareStore,
  input: RunCareCallTurnInput,
): Promise<RunCareCallTurnOutput> {
  return runCareCallTurnStream(store, input);
}

export async function transcribePatientAudio(
  base64Audio: string,
  mimeType: string,
  languageName: string,
): Promise<string> {
  const groqKey = process.env.GROQ_API_KEY?.trim();
  if (groqKey) {
    try {
      const audioBuffer = Buffer.from(base64Audio, "base64");
      const ext = mimeType.includes("mp4")
        ? "mp4"
        : mimeType.includes("ogg")
          ? "ogg"
          : mimeType.includes("wav")
            ? "wav"
            : "webm";
      const form = new FormData();
      form.append("file", new Blob([audioBuffer], { type: mimeType }), `patient.${ext}`);
      form.append("model", MODEL_GROQ_TRANSCRIBE);
      form.append(
        "prompt",
        `Patient speaking in ${languageName} or English about a hospital appointment.`,
      );

      const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${groqKey}`,
        },
        body: form,
        signal: AbortSignal.timeout(12000),
      });

      if (res.ok) {
        const data = (await res.json()) as { text?: string };
        const text = (data.text || "").trim();
        if (text) return text;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[CareCall] Groq Whisper failed, falling back to Gemini: ${msg}`);
    }
  }

  const ai = getGeminiClient();
  const response = await generateWithRetry(() =>
    ai.models.generateContent({
      model: MODEL_TRANSCRIBE,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType,
              data: base64Audio,
            },
          },
          {
            text: `Transcribe this patient voice message accurately. The patient may be speaking ${languageName} or another Indian language or English. Return only the clean transcription text in the spoken language script.`,
          },
        ],
      },
    }),
  );
  return (response.text || "").trim();
}

async function synthesizeMultilingualFallbackTts(
  cleanText: string,
  langCode: string,
): Promise<{ audioBase64: string; mimeType: string } | null> {
  if (!FALLBACK_TTS_SUPPORTED.has(langCode)) return null;
  const segments = splitTtsSegment(cleanText, 180);
  if (segments.length === 0) return null;

  const buffers: Buffer[] = [];
  for (const segment of segments) {
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(langCode)}&q=${encodeURIComponent(segment)}`;
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0",
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      return null;
    }
    const arr = await res.arrayBuffer();
    if (arr.byteLength === 0) {
      return null;
    }
    buffers.push(Buffer.from(arr));
  }

  return {
    audioBase64: Buffer.concat(buffers).toString("base64"),
    mimeType: "audio/mpeg",
  };
}

export async function synthesizeCareCallSpeech(
  text: string,
  languageName: string,
  languageCode?: string,
): Promise<{ audioBase64: string; mimeType: string }> {
  const cleanText = cleanTextForSpeech(text);
  if (!cleanText) {
    throw new Error("No speakable text provided.");
  }

  const resolvedCode =
    (languageCode || "").toLowerCase().trim() ||
    LANGUAGE_NAME_TO_CODE[languageName.toLowerCase().trim()] ||
    "en";

  const cacheKey = `${resolvedCode}::${cleanText}`;
  const cached = ttsAudioCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const saveCache = (result: { audioBase64: string; mimeType: string }) => {
    if (ttsAudioCache.size >= TTS_CACHE_MAX) {
      const firstKey = ttsAudioCache.keys().next().value;
      if (firstKey) ttsAudioCache.delete(firstKey);
    }
    ttsAudioCache.set(cacheKey, result);
    return result;
  };

  if (Date.now() >= geminiTtsCooldownUntil && process.env.GEMINI_API_KEY) {
    const ai = getGeminiClient();
    const requestForModel = (model: string) =>
      ai.models.generateContent({
        model,
        contents: [
          {
            role: "user",
            parts: [
              {
                text: cleanText,
                speechMetadata: {
                  style: `Warm, patient, calm, respectful healthcare assistant speaking clearly for an elderly patient in ${languageName}`,
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: "Kore" },
            },
          },
        },
      });

    let geminiErr: unknown = null;
    try {
      const response = await requestForModel(MODEL_TTS);
      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (base64Audio) {
        return saveCache({ audioBase64: base64Audio, mimeType: "audio/wav" });
      }
    } catch (err) {
      geminiErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) {
        try {
          const response = await requestForModel("gemini-3.8-flash-tts");
          const base64Audio =
            response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
          if (base64Audio) {
            return saveCache({ audioBase64: base64Audio, mimeType: "audio/wav" });
          }
        } catch (err2) {
          geminiErr = err2;
          const msg2 = err2 instanceof Error ? err2.message : String(err2);
          if (msg2.includes("429") || msg2.includes("RESOURCE_EXHAUSTED")) {
            geminiTtsCooldownUntil = Date.now() + 120_000;
          }
        }
      }
    }

    const fallbackResult = await synthesizeMultilingualFallbackTts(
      cleanText,
      resolvedCode,
    );
    if (fallbackResult) {
      return saveCache(fallbackResult);
    }

    throw geminiErr instanceof Error
      ? geminiErr
      : new Error("Speech synthesis failed.");
  }

  const fallbackResult = await synthesizeMultilingualFallbackTts(
    cleanText,
    resolvedCode,
  );
  if (fallbackResult) {
    return saveCache(fallbackResult);
  }

  throw new Error("Speech synthesis temporarily unavailable for this language.");
}
