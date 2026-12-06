import type {
  LiveHospitalItem,
  LiveWebHospitalFallback,
  ToolEvent,
} from "../types/laya.ts";
import { isUpcomingAppointment } from "../utils/bookingPersistence.ts";
import {
  formatIstDateReadable,
  getIstDateOffset,
  getIstNowParts,
  parseRequestedDateAndPeriodIst,
} from "../utils/istTime.ts";
import { sanitizeSpeechText, splitTtsSegment } from "../utils/speechStream.ts";
import {
  DuplicateBookingError,
  HealthcareStore,
  SlotUnavailableError,
  detectMedicalEmergency,
} from "./healthcareStore.ts";
import {
  createThinkTagStreamFilter,
  detectLocation,
  detectSpeciality,
  extractConversationMemory,
  findMentionedDoctor,
  findMentionedHospital,
  isGenericHospitalBrowseQuery,
  runLocalFreeTierCareCallTurn,
  stripThinkTags,
} from "./localFreeTierAgent.ts";

export const OLOSTEP_LIVE_WEB_LABEL =
  "Live web result — please confirm by phone before booking" as const;

const GROQ_CHAT_MODEL_CANDIDATES = [
  "llama-3.3-70b-versatile",
  "openai/gpt-oss-120b",
  "meta-llama/llama-4-scout-17b-16e-instruct",
  "openai/gpt-oss-20b",
  "llama-3.1-8b-instant",
  "qwen/qwen3-32b",
];
const GROQ_WHISPER_MODELS = ["whisper-large-v3-turbo", "whisper-large-v3"];

let cachedWorkingGroqModel: string | null = null;

// In-memory bounded TTS cache so greetings, emergency alerts, and repeated phrases play instantly
const ttsAudioCache = new Map<string, { audioBase64: string; mimeType: string }>();
const TTS_CACHE_MAX = 80;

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

const FREE_TTS_SUPPORTED = new Set([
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

const EMERGENCY_MESSAGES: Record<string, string> = {
  te: "ఇది వైద్య అత్యవసర పరిస్థితిగా కనిపిస్తోంది. దయచేసి వెంటనే 108 లేదా 112 కు కాల్ చేయండి లేదా సమీపంలోని ఆసుపత్రి అత్యవసర విభాగానికి వెళ్లండి. నేను సాధారణ అపాయింట్‌మెంట్‌ల కోసం మాత్రమే సహాయం చేయగలను.",
  hi: "यह एक चिकित्सीय आपात स्थिति लग रही है। कृपया तुरंत 108 या 112 पर कॉल करें या नजदीकी अस्पताल के इमरजेंसी विभाग में जाएं। मैं केवल सामान्य अपॉइंटमेंट बुकिंग में मदद कर सकता हूँ।",
  ta: "இது மருத்துவ அவசர நிலையாகத் தெரிகிறது. தயவுசெய்து உடனே 108 அல்லது 112 ஐ அழைக்கவும் அல்லது அருகிலுள்ள மருத்துவமனையின் அவசரப் பிரிவுக்குச் செல்லவும்.",
  kn: "ಇದು ವೈದ್ಯಕೀಯ ತುರ್ತು ಪರಿಸ್ಥಿತಿಯಂತೆ ಕಾಣುತ್ತಿದೆ. ದయವಿಟ್ಟು ತಕ್ಷಣ 108 ಅಥವಾ 112 ಕ್ಕೆ ಕರೆ ಮಾಡಿ ಅಥವಾ ಹತ್ತಿರದ ಆಸ್ಪತ್ರೆಯ ತುರ್ತು ವಿಭಾಗಕ್ಕೆ ಭೇಟಿ ನೀಡಿ.",
  ml: "ഇത് ഒരു അടിയന്തര വൈദ്യസഹായ സാഹചര്യമായി തോന്നുന്നു. ദയവായി ഉടൻ 108 അല്ലെങ്കിൽ 112 എന്ന നമ്പറിൽ വിളിക്കുക, അല്ലെങ്കിൽ അടുത്തുള്ള ആശുപത്രിയിലെ എമർജൻസി വിഭാഗത്തിൽ പോകുക.",
  en: "This sounds like a medical emergency. Please call 108 or 112 immediately, or go to the nearest hospital emergency department right away. Laya CareCall only assists with routine appointments and cannot provide emergency care or medical diagnosis.",
};

interface ToolDeclaration {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, { type: string; description: string }>;
    required: string[];
  };
}

const TOOL_DECLARATIONS: ToolDeclaration[] = [
  {
    name: "search_doctors",
    description:
      "Search verified doctors by medical speciality and optional language, returning doctors with their next available slots.",
    parameters: {
      type: "object",
      properties: {
        speciality: {
          type: "string",
          description:
            "Medical speciality such as Cardiology, General Medicine, Orthopedics, Ophthalmology, Neurology, or Pulmonology.",
        },
        language: {
          type: "string",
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
      "Find verified hospitals across India or in a specified city/area for an optional speciality, returning hospital names, cities, areas, doctors, and available slots. Omit or leave location empty when the patient asks for hospitals without naming a city so all cities in the directory are returned. Set include_phone=true ONLY if the patient explicitly asked for a phone number.",
    parameters: {
      type: "object",
      properties: {
        location: {
          type: "string",
          description:
            "Optional city or neighbourhood, e.g. Hyderabad, Bengaluru, Chennai, Vijayawada, Delhi. Leave empty when no city is specified.",
        },
        speciality: {
          type: "string",
          description:
            "Optional speciality such as Cardiology, Eye, Orthopedics, Neurology.",
        },
        include_phone: {
          type: "boolean",
          description:
            "Only set true if the patient explicitly asked for a hospital's phone number.",
        },
      },
      required: [],
    },
  },
  {
    name: "get_available_slots",
    description:
      "Retrieve currently unbooked appointment slots for a given doctor ID and optional date (YYYY-MM-DD).",
    parameters: {
      type: "object",
      properties: {
        doctor_id: {
          type: "string",
          description: "Doctor ID such as DR-101, DR-102, DR-103.",
        },
        date: {
          type: "string",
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
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Full name of the patient.",
        },
        phone: {
          type: "string",
          description: "Patient phone number.",
        },
        preferred_language: {
          type: "string",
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
      type: "object",
      properties: {
        patient_id: {
          type: "string",
          description: "Patient ID returned by register_patient (e.g. PAT-001).",
        },
        doctor_id: {
          type: "string",
          description: "Doctor ID (e.g. DR-101).",
        },
        slot_id: {
          type: "string",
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
      type: "object",
      properties: {
        appointment_id: {
          type: "string",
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
      type: "object",
      properties: {
        appointment_id: {
          type: "string",
          description: "Appointment ID such as APT-1001.",
        },
        new_slot_id: {
          type: "string",
          description: "New available slot ID from get_available_slots.",
        },
      },
      required: ["appointment_id", "new_slot_id"],
    },
  },
];

export interface OpenAiToolSchema {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export function toOpenAiTools(
  declarations: ToolDeclaration[] = TOOL_DECLARATIONS,
): OpenAiToolSchema[] {
  return declarations.map((decl) => ({
    type: "function",
    function: {
      name: decl.name,
      description: decl.description,
      parameters: decl.parameters,
    },
  }));
}

function stripWrappingQuotes(raw: string | undefined): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  return trimmed.replace(/^['"]|['"]$/g, "").trim();
}

export function resolveGroqApiKey(): string {
  return (
    stripWrappingQuotes(process.env.GROQ_API_KEY) ||
    stripWrappingQuotes(process.env.GROQ_KEY)
  );
}

export function resolveOlostepApiKey(): string {
  return (
    stripWrappingQuotes(process.env.OLOSTEP_API_KEY) ||
    stripWrappingQuotes(process.env.OLOSTEP_KEY) ||
    stripWrappingQuotes(process.env.OLOSTEP_SECRET) ||
    stripWrappingQuotes(process.env.VITE_OLOSTEP_API_KEY)
  );
}

const INVALID_FIELD_PATTERN =
  /^(not[_\s-]*found|n\/a|none|unknown|unavailable|null|undefined|-+)$/i;

function cleanOptionalWebString(val: unknown): string {
  if (typeof val !== "string") return "";
  const trimmed = val.trim();
  if (!trimmed || INVALID_FIELD_PATTERN.test(trimmed)) return "";
  return trimmed;
}

function cleanOptionalWebPhone(val: unknown): string | undefined {
  const s = cleanOptionalWebString(val);
  if (!s) return undefined;
  const digits = s.replace(/\D/g, "");
  if (digits.length < 6 || /^0+$/.test(digits)) return undefined;
  return s;
}

function normalizeHttpUrl(val: unknown): string | null {
  const s = cleanOptionalWebString(val);
  if (!s) return null;
  return /^https?:\/\/\S+$/i.test(s) ? s : null;
}

function extractAllSourceUrls(rawSources: unknown): string[] {
  if (!Array.isArray(rawSources) || rawSources.length === 0) return [];
  const urls: string[] = [];
  for (const item of rawSources) {
    const candidate =
      typeof item === "string"
        ? item.trim()
        : item && typeof item === "object" && "url" in item
          ? String((item as { url?: unknown }).url ?? "").trim()
          : "";
    if (/^https?:\/\/\S+$/i.test(candidate) && !urls.includes(candidate)) {
      urls.push(candidate);
    }
  }
  return urls;
}

function parseJsonCandidate(raw: unknown): unknown {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "object") return raw;
  if (typeof raw !== "string") return null;
  let trimmed = raw.trim();
  if (!trimmed) return null;
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  if (fenceMatch) {
    trimmed = fenceMatch[1].trim();
  }
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function extractStructuredLiveHospitals(
  parsed: unknown,
  fallbackCity: string,
  sources: string[],
): LiveHospitalItem[] {
  if (!parsed || typeof parsed !== "object") return [];
  const rawList: unknown[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown>).hospitals)
      ? ((parsed as Record<string, unknown>).hospitals as unknown[])
      : Array.isArray((parsed as Record<string, unknown>).results)
        ? ((parsed as Record<string, unknown>).results as unknown[])
        : Array.isArray((parsed as Record<string, unknown>).items)
          ? ((parsed as Record<string, unknown>).items as unknown[])
          : [];

  const items: LiveHospitalItem[] = [];
  rawList.forEach((entry, idx) => {
    if (!entry || typeof entry !== "object") return;
    const rec = entry as Record<string, unknown>;
    const name = cleanOptionalWebString(
      rec.name ?? rec.hospital_name ?? rec.hospitalName ?? rec.title,
    );
    if (!name) return;

    const city = cleanOptionalWebString(rec.city) || fallbackCity;
    const area = cleanOptionalWebString(
      rec.area ?? rec.locality ?? rec.address,
    );
    const address = cleanOptionalWebString(rec.address);
    const distanceText = cleanOptionalWebString(
      rec.distance ?? rec.distance_km ?? rec.distanceText,
    );
    const phone = cleanOptionalWebPhone(
      rec.phone ?? rec.phone_number ?? rec.contact,
    );
    const rawSpecs = rec.specialities ?? rec.speciality ?? rec.specialty;
    const specialities = Array.isArray(rawSpecs)
      ? rawSpecs
          .map((s) => cleanOptionalWebString(s))
          .filter(Boolean)
      : cleanOptionalWebString(rawSpecs)
        ? cleanOptionalWebString(rawSpecs)
            .split(/[,·;]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;

    const sourceUrl =
      normalizeHttpUrl(rec.source_url ?? rec.sourceUrl ?? rec.url) ||
      sources[idx] ||
      sources[0] ||
      null;

    items.push({
      id: `LIVE-HOSP-${idx + 1}`,
      name,
      city,
      ...(area ? { area } : {}),
      ...(address ? { address } : {}),
      ...(specialities && specialities.length > 0 ? { specialities } : {}),
      ...(distanceText ? { distanceText } : {}),
      ...(phone ? { phone } : {}),
      sourceUrl,
      verified: false,
      label: "Live web result",
    });
  });

  return items.slice(0, 6);
}

function extractOlostepAnswerText(
  raw: unknown,
  liveHospitals: LiveHospitalItem[] = [],
): string {
  const parsed = parseJsonCandidate(raw);
  if (typeof parsed === "string") {
    return parsed.trim();
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    for (const field of ["summary", "answer", "content", "text", "description"]) {
      const val = cleanOptionalWebString(obj[field]);
      if (val) return val;
    }
    const flatParts = Object.entries(obj)
      .map(([k, v]) => [k, cleanOptionalWebString(v)] as const)
      .filter(([, v]) => Boolean(v))
      .map(([k, v]) => `${k}: ${v}`);
    if (flatParts.length > 0) {
      return flatParts.join(" · ");
    }
  }
  if (liveHospitals.length > 0) {
    return liveHospitals
      .map(
        (h) =>
          `${h.name}${h.area ? ` (${h.area})` : ""}${h.city ? `, ${h.city}` : ""}${h.distanceText ? ` — ${h.distanceText}` : ""}`,
      )
      .join("; ");
  }
  return "";
}

const OLOSTEP_TIMEOUT_MS = 45000;
const OLOSTEP_CACHE_TTL_MS = 5 * 60 * 1000;

interface OlostepCacheEntry {
  expiresAt: number;
  fetchRef: typeof fetch;
  result: OlostepDiscoveryResult;
}

const olostepSuccessCache = new Map<string, OlostepCacheEntry>();
const olostepInFlight = new Map<string, Promise<OlostepDiscoveryResult>>();

export interface OlostepDiscoveryResult {
  status: "ok" | "unconfigured" | "error";
  liveWebResult: LiveWebHospitalFallback | null;
  liveHospitals: LiveHospitalItem[];
  diagnostic: string;
}

export async function queryOlostepDiscovery(
  location: string,
  speciality: string,
): Promise<OlostepDiscoveryResult> {
  const key = resolveOlostepApiKey();
  if (!key) {
    console.log(
      `[CareCall] olostep unconfigured location="${location}" speciality="${speciality || "all"}"`,
    );
    return {
      status: "unconfigured",
      liveWebResult: null,
      liveHospitals: [],
      diagnostic: "unconfigured",
    };
  }

  const cacheKey = `${location.trim().toLowerCase()}::${speciality.trim().toLowerCase()}`;
  const currentFetch = globalThis.fetch;
  const cached = olostepSuccessCache.get(cacheKey);
  if (cached && cached.fetchRef === currentFetch && cached.expiresAt > Date.now()) {
    console.log(
      `[CareCall] olostep cache_hit location="${location}" speciality="${speciality || "all"}" hospitals=${cached.result.liveHospitals.length}`,
    );
    return cached.result;
  }

  const existingFlight = olostepInFlight.get(cacheKey);
  if (!process.env.NODE_TEST_CONTEXT && existingFlight) {
    return existingFlight;
  }

  const runPromise = (async (): Promise<OlostepDiscoveryResult> => {
    const t0 = Date.now();
    try {
      console.log(
        `[CareCall] olostep start location="${location}" speciality="${speciality || "all"}"`,
      );
      const response = await fetch("https://api.olostep.com/v1/answers", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          task: `Find 3 real ${speciality ? `${speciality} ` : ""}hospitals or medical clinics in or near ${location}, India. Return real hospital name, area/locality, city, specialities, distance if known, official phone ONLY if explicitly stated on an official source (otherwise empty), official source_url, and a brief 2-sentence summary. Never invent any hospital, slot time, or phone number.`,
          json_format: {
            summary: "",
            hospitals: [
              {
                name: "",
                area: "",
                city: "",
                specialities: "",
                distance: "",
                phone: "",
                source_url: "",
              },
            ],
          },
        }),
        signal: AbortSignal.timeout(OLOSTEP_TIMEOUT_MS),
      });
      const elapsed = Date.now() - t0;
      if (!response.ok) {
        const errSnippet = (await response.text().catch(() => "")).slice(0, 140);
        console.error(
          `[CareCall] olostep http_error status=${response.status} ms=${elapsed} detail=${errSnippet}`,
        );
        return {
          status: "error",
          liveWebResult: null,
          liveHospitals: [],
          diagnostic: `http_${response.status} (${elapsed}ms)`,
        };
      }

    const data = (await response.json()) as {
      content?: unknown;
      answer?: unknown;
      sources?: unknown;
      result?: {
        json_content?: unknown;
        markdown_content?: unknown;
        content?: unknown;
        answer?: unknown;
        sources?: unknown;
      };
    };
    const sources = extractAllSourceUrls(
      data.result?.sources ?? data.sources,
    );
    const candidates = [
      data.result?.json_content,
      data.result?.content,
      data.result?.answer,
      data.result?.markdown_content,
      data.content,
      data.answer,
    ];

    let liveHospitals: LiveHospitalItem[] = [];
    let text = "";
    for (const candidate of candidates) {
      if (candidate === undefined || candidate === null || candidate === "") {
        continue;
      }
      const parsed = parseJsonCandidate(candidate);
      if (liveHospitals.length === 0) {
        liveHospitals = extractStructuredLiveHospitals(parsed, location, sources);
      }
      if (!text) {
        text = extractOlostepAnswerText(candidate, liveHospitals);
      }
      if (text && liveHospitals.length > 0) break;
    }

    if (!text && liveHospitals.length === 0) {
      console.error(
        `[CareCall] olostep empty_payload status=200 ms=${elapsed} sources=${sources.length}`,
      );
      return {
        status: "error",
        liveWebResult: null,
        liveHospitals: [],
        diagnostic: `empty_payload (${elapsed}ms)`,
      };
    }

    const sourceUrl =
      sources[0] ||
      liveHospitals.find((h) => h.sourceUrl)?.sourceUrl ||
      null;
    const summaryText =
      text ||
      liveHospitals
        .map((h) => `${h.name}${h.area ? ` (${h.area})` : ""}, ${h.city || location}`)
        .join("; ");

      console.log(
        `[CareCall] olostep ok status=200 ms=${elapsed} hospitals=${liveHospitals.length} sourceUrl=${Boolean(sourceUrl)}`,
      );

      const okResult: OlostepDiscoveryResult = {
        status: "ok",
        liveHospitals,
        diagnostic: `ok (${elapsed}ms, ${liveHospitals.length} hospitals)`,
        liveWebResult: {
          label: OLOSTEP_LIVE_WEB_LABEL,
          text: summaryText,
          sourceUrl,
          ...(sources.length > 0 ? { sources } : {}),
          verified: false,
          ...(liveHospitals.length > 0 ? { hospitals: liveHospitals } : {}),
        },
      };
      olostepSuccessCache.set(cacheKey, {
        expiresAt: Date.now() + OLOSTEP_CACHE_TTL_MS,
        fetchRef: currentFetch,
        result: okResult,
      });
      return okResult;
    } catch (err) {
      const elapsed = Date.now() - t0;
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error(`[CareCall] olostep exception ms=${elapsed} error=${errMsg}`);
      return {
        status: "error",
        liveWebResult: null,
        liveHospitals: [],
        diagnostic: `exception (${elapsed}ms): ${errMsg.slice(0, 80)}`,
      };
    }
  })();

  if (!process.env.NODE_TEST_CONTEXT) {
    olostepInFlight.set(cacheKey, runPromise);
  }
  try {
    return await runPromise;
  } finally {
    olostepInFlight.delete(cacheKey);
  }
}

export async function queryOlostepFallback(
  location: string,
  speciality: string,
): Promise<LiveWebHospitalFallback | null> {
  const discovery = await queryOlostepDiscovery(location, speciality);
  return discovery.liveWebResult;
}

interface ExecutedToolPayload {
  uiResult: unknown;
  modelResult: unknown;
}

export async function executeTool(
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
      const location = String(args.location ?? "").trim();
      const speciality = args.speciality ? String(args.speciality).trim() : "";
      const includePhone = Boolean(args.include_phone);
      const hospitals = store.findHospitals(location, speciality);
      const allDoctors = store.getState().doctors;
      const shouldQueryLive = Boolean(location || (hospitals.length === 0 && speciality));
      const discovery = shouldQueryLive
        ? await queryOlostepDiscovery(location || "India", speciality)
        : null;
      const liveWebResult = discovery?.liveWebResult ?? null;
      const liveHospitals = discovery?.liveHospitals ?? [];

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

      const hospitalsByCity: Record<string, typeof modelHospitals> = {};
      for (const h of modelHospitals) {
        if (!hospitalsByCity[h.city]) hospitalsByCity[h.city] = [];
        hospitalsByCity[h.city].push(h);
      }

      const specAlt =
        hospitals.length === 0 && !liveWebResult && speciality
          ? store.findHospitals("", speciality)
          : [];
      const nearbyAlternatives =
        hospitals.length === 0 && !liveWebResult
          ? (specAlt.length > 0 ? specAlt : store.findHospitals("", "")).map((h) => ({
              name: h.name,
              area: h.area,
              city: h.city,
              specialities: h.specialities,
            }))
          : undefined;

      const availableDirectoryCities =
        hospitals.length === 0 && !liveWebResult
          ? Array.from(new Set(store.getState().hospitals.map((h) => h.city)))
          : undefined;

      const liveWebStatus =
        discovery && !liveWebResult ? discovery.status : discovery?.status;

      const webSource = liveWebResult
        ? hospitals.length > 0
          ? "verified_and_olostep_live"
          : "olostep_live"
        : hospitals.length === 0 && liveWebStatus
          ? "olostep_unavailable"
          : "verified_hospital_directory";

      return {
        uiResult: {
          hospitals,
          webSource,
          ...(liveHospitals.length > 0 ? { liveHospitals } : {}),
          ...(liveWebResult ? { liveWebResult } : {}),
          ...(liveWebStatus ? { liveWebStatus } : {}),
          ...(discovery?.diagnostic ? { olostepDiagnostic: discovery.diagnostic } : {}),
          ...(nearbyAlternatives ? { nearbyAlternatives } : {}),
        },
        modelResult: {
          hospitals: modelHospitals,
          ...(!location
            ? { hospitalsByCity, directoryCities: Object.keys(hospitalsByCity) }
            : {}),
          liveHospitals,
          liveWebResult,
          ...(liveWebStatus ? { liveWebStatus } : {}),
          ...(nearbyAlternatives ? { nearbyAlternatives } : {}),
          ...(availableDirectoryCities ? { availableDirectoryCities } : {}),
        },
      };
    }
    case "get_available_slots": {
      const doctorId = String(args.doctor_id ?? "");
      const date = args.date ? String(args.date) : undefined;
      const period =
        args.period === "Morning" ||
        args.period === "Afternoon" ||
        args.period === "Evening"
          ? args.period
          : undefined;
      const matching = store.getAvailableSlots(doctorId, date, period);
      const fallbackAll =
        matching.length === 0 ? store.getAvailableSlots(doctorId) : matching;
      const unavailableSlots = store
        .getDoctorSlots(doctorId, date)
        .filter((s) => !s.available);
      const payload = {
        doctorId,
        slots: fallbackAll,
        requestedDate: date,
        requestedPeriod: period,
        exactWindowEmpty: matching.length === 0 && Boolean(date || period),
        unavailableSlots,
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
      try {
        const payload = {
          appointment: store.bookAppointment(
            String(args.patient_id ?? ""),
            String(args.doctor_id ?? ""),
            String(args.slot_id ?? ""),
          ),
        };
        return { uiResult: payload, modelResult: payload };
      } catch (err) {
        if (err instanceof DuplicateBookingError || err instanceof SlotUnavailableError) {
          const payload = {
            error: err.message,
            code: err.code,
            ...(err instanceof DuplicateBookingError
              ? { existingAppointment: err.existingAppointment }
              : {}),
            alternatives: err.alternatives,
          };
          return { uiResult: payload, modelResult: payload };
        }
        throw err;
      }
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
  activeLocation?: string;
}

export interface RunCareCallTurnOutput {
  reply: string;
  toolEvents: ToolEvent[];
  emergencyAlert: {
    triggered: boolean;
    message?: string;
  };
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

export interface StreamTurnCallbacks {
  onDelta?: (textDelta: string) => void;
  onTools?: (toolEvents: ToolEvent[]) => void;
}

interface GroqStreamToolAccumulator {
  id: string;
  name: string;
  arguments: string;
}

function isNonChatGroqModel(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return (
    lower.includes("whisper") ||
    lower.includes("tts") ||
    lower.includes("playai") ||
    lower.includes("guard") ||
    lower.includes("safeguard") ||
    lower.includes("orpheus")
  );
}

async function discoverGroqChatModels(
  groqKey: string,
  excludeModels: Set<string>,
): Promise<string[]> {
  try {
    const res = await fetch("https://api.groq.com/openai/v1/models", {
      headers: { Authorization: `Bearer ${groqKey}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const payload = (await res.json()) as {
      data?: Array<{ id?: string; active?: boolean }>;
    };
    const ids = (payload.data || [])
      .filter((m) => m.id && m.active !== false && !isNonChatGroqModel(m.id))
      .map((m) => m.id as string)
      .filter((id) => !excludeModels.has(id));
    return ids.slice(0, 4);
  } catch {
    return [];
  }
}

export async function streamGroqStep(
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
  const envModel = process.env.GROQ_MODEL?.trim();
  const initialCandidates = Array.from(
    new Set(
      [envModel, cachedWorkingGroqModel, ...GROQ_CHAT_MODEL_CANDIDATES].filter(
        (m): m is string => Boolean(m),
      ),
    ),
  );

  const tried = new Set<string>();
  const queue = [...initialCandidates];
  let discoveredFallback = false;
  let lastErr: Error | null = null;

  while (queue.length > 0) {
    const model = queue.shift()!;
    if (tried.has(model)) continue;
    tried.add(model);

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
        max_tokens: 900,
        stream: true,
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok || !res.body) {
      const errBody = await res.text().catch(() => "");
      lastErr = new Error(`Groq HTTP ${res.status}: ${errBody.slice(0, 300)}`);
      const isModelUnavailable =
        res.status === 404 ||
        res.status === 403 ||
        errBody.includes("model_not_found");
      const isTransient = res.status === 429 || res.status === 503;
      const isToolSchemaQuirk =
        res.status === 400 && errBody.includes("tool_use_failed");

      if (isModelUnavailable && cachedWorkingGroqModel === model) {
        cachedWorkingGroqModel = null;
      }

      if (isModelUnavailable || isTransient || isToolSchemaQuirk) {
        if (queue.length === 0 && isModelUnavailable && !discoveredFallback) {
          discoveredFallback = true;
          const discovered = await discoverGroqChatModels(groqKey, tried);
          queue.push(...discovered);
        }
        continue;
      }

      throw lastErr;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const filterThink = createThinkTagStreamFilter();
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
            const cleanDelta = filterThink(delta.content);
            if (cleanDelta) {
              onDelta?.(cleanDelta);
            }
          }
        }
      }
    }

    cachedWorkingGroqModel = model;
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

    return { content: stripThinkTags(fullContent), toolCalls };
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
  const toolEvents: ToolEvent[] = [];
  const modelToolResults: Array<{ tool: string; result: unknown }> = [];

  const msg = input.message.trim();
  const lower = msg.toLowerCase();
  const combinedHistory = input.history.map((h) => h.text).join("\n");
  const historyLower = combinedHistory.toLowerCase();

  const memory = extractConversationMemory(store, msg, input.history);
  const wantsPhone = /phone|number|contact|call|నెంబర్|ఫోన్|ఫోను|नंबर|फोन/.test(lower);
  const explicitMsgLocation = detectLocation(msg);
  const activeUiLocation = (input.activeLocation || "").trim();
  const genericAllCities =
    isGenericHospitalBrowseQuery(msg, store) && !activeUiLocation;
  const location = genericAllCities
    ? ""
    : explicitMsgLocation || activeUiLocation || memory.location;
  const speciality = detectSpeciality(msg) || (genericAllCities ? "" : memory.speciality);
  const mentionedDoc = genericAllCities
    ? undefined
    : findMentionedDoctor(store, msg) || memory.doctor;
  const mentionedHosp = genericAllCities
    ? undefined
    : findMentionedHospital(store, msg) || memory.hospital;

  const activeAppointments = store
    .getState()
    .appointments.filter((a) => isUpcomingAppointment(a));
  const aptMatchesInHistory = [...combinedHistory.matchAll(/\bAPT-\d+\b/gi)];
  const aptMatch =
    msg.match(/\bAPT-\d+\b/i) ||
    (aptMatchesInHistory.length > 0
      ? aptMatchesInHistory[aptMatchesInHistory.length - 1]
      : null);
  const wantsCancel = /cancel|రద్దు|कैंसल|रद्द/.test(lower);
  const hasConfirmWord =
    /\b(yes|confirm|proceed|sure|ok|book it|do it)\b|అవును|నిర్ధారించ|కన్ఫర్మ్|हाँ|जी|कन्फर्म/.test(
      lower,
    );

  // 1. Cancellation pre-resolution
  if (wantsCancel && activeAppointments.length > 0 && hasConfirmWord) {
    const targetApt =
      (aptMatch &&
        activeAppointments.find(
          (a) => a.id.toUpperCase() === aptMatch[0].toUpperCase(),
        )) ||
      activeAppointments[0];
    const cancelled = store.cancelAppointment(targetApt.id);
    const payload = { appointment: cancelled };
    toolEvents.push({
      name: "cancel_appointment",
      args: { appointment_id: targetApt.id },
      result: payload,
    });
    modelToolResults.push({ tool: "cancel_appointment", result: payload });
  }

  // 2. Slot booking / rescheduling pre-resolution
  const slotMatchesInHistory = [...combinedHistory.matchAll(/\bSLOT-[\w-]+\b/gi)];
  const slotMatch =
    msg.match(/\bSLOT-[\w-]+\b/i) ||
    (hasConfirmWord && slotMatchesInHistory.length > 0
      ? slotMatchesInHistory[slotMatchesInHistory.length - 1]
      : null);
  if (slotMatch && hasConfirmWord) {
    const slotId = slotMatch[0].toUpperCase();
    const slot = store
      .getState()
      .slots.find((s) => s.id.toUpperCase() === slotId);
    const doc =
      (slot && store.getState().doctors.find((d) => d.id === slot.doctorId)) ||
      mentionedDoc;
    if (slot && doc) {
      const wantsReschedule =
        /reschedule|మార్చ|बदल/.test(lower) ||
        /reschedule|మార్చ|बदल/.test(historyLower);
      if (wantsReschedule && aptMatch) {
        try {
          const updated = store.rescheduleAppointment(aptMatch[0], slot.id);
          const payload = { appointment: updated };
          toolEvents.push({
            name: "reschedule_appointment",
            args: { appointment_id: aptMatch[0], new_slot_id: slot.id },
            result: payload,
          });
          modelToolResults.push({ tool: "reschedule_appointment", result: payload });
        } catch (err) {
          if (err instanceof SlotUnavailableError) {
            const payload = { error: err.message, code: err.code, alternatives: err.alternatives };
            toolEvents.push({ name: "reschedule_appointment", args: { appointment_id: aptMatch[0], new_slot_id: slot.id }, result: payload });
            modelToolResults.push({ tool: "reschedule_appointment", result: payload });
          } else {
            throw err;
          }
        }
      } else {
        const statePatients = store.getState().patients;
        const patient =
          (memory.patientName
            ? statePatients.find(
                (p) => p.name.toLowerCase() === memory.patientName.toLowerCase(),
              )
            : undefined) ||
          statePatients.find((p) => lower.includes(p.name.toLowerCase())) ||
          store.ensureBookingPatient(
            memory.patientName || "Walk-in Patient",
            "",
            input.languageName || "English",
          );
        try {
          const booked = store.bookAppointment(patient.id, doc.id, slot.id);
          const payload = { appointment: booked };
          toolEvents.push({
            name: "book_appointment",
            args: { patient_id: patient.id, doctor_id: doc.id, slot_id: slot.id },
            result: payload,
          });
          modelToolResults.push({ tool: "book_appointment", result: payload });
        } catch (err) {
          if (err instanceof DuplicateBookingError || err instanceof SlotUnavailableError) {
            const payload = {
              error: err.message,
              code: err.code,
              ...(err instanceof DuplicateBookingError
                ? { existingAppointment: err.existingAppointment }
                : {}),
              alternatives: err.alternatives,
            };
            toolEvents.push({
              name: "book_appointment",
              args: { patient_id: patient.id, doctor_id: doc.id, slot_id: slot.id },
              result: payload,
            });
            modelToolResults.push({ tool: "book_appointment", result: payload });
          } else {
            throw err;
          }
        }
      }
    }
  }

  // 3. Hospital lookup pre-resolution
  if (
    location ||
    speciality ||
    mentionedHosp ||
    /hospital|hospitals|clinic|specialist|specialists|ఆసుపత్రి|ఆసుపత్రులు|హాస్పిటల్|హాస్పిటళ్లు|अस्पताल|மருத்துவமனை|ಆಸ್ಪತ್ರೆ|ആശുപത്രി/.test(
      lower,
    ) ||
    wantsPhone
  ) {
    const loc = location || (mentionedHosp ? mentionedHosp.city : "");
    const spec = speciality || (mentionedHosp?.specialities[0] ?? "");
    const executed = await executeTool(store, "find_hospitals", {
      location: loc,
      speciality: spec,
      include_phone: wantsPhone,
    });
    toolEvents.push({
      name: "find_hospitals",
      args: { location: loc, speciality: spec, include_phone: wantsPhone },
      result: executed.uiResult,
    });
    modelToolResults.push({ tool: "find_hospitals", result: executed.modelResult });
  }

  // 4. Doctor or slots lookup pre-resolution (including IST date/period cues like "tomorrow morning")
  const { date: reqDate, period: reqPeriod } = parseRequestedDateAndPeriodIst(msg);
  if (mentionedDoc || mentionedHosp) {
    const doc =
      mentionedDoc ||
      store.getState().doctors.find((d) => d.hospitalId === mentionedHosp?.id) ||
      store.getState().doctors[0];
    const executed = await executeTool(store, "get_available_slots", {
      doctor_id: doc.id,
      ...(reqDate ? { date: reqDate } : {}),
      ...(reqPeriod ? { period: reqPeriod } : {}),
    });
    toolEvents.push({
      name: "get_available_slots",
      args: {
        doctor_id: doc.id,
        ...(reqDate ? { date: reqDate } : {}),
        ...(reqPeriod ? { period: reqPeriod } : {}),
      },
      result: executed.uiResult,
    });
    modelToolResults.push({ tool: "get_available_slots", result: executed.modelResult });
  } else if (speciality && /doctor|డాక్టర్|डॉक्टर|மருத்துவர்|వైద్య/.test(lower)) {
    const docs = store.searchDoctors(speciality);
    if (docs.length > 0) {
      const executed = await executeTool(store, "search_doctors", { speciality });
      toolEvents.push({
        name: "search_doctors",
        args: { speciality },
        result: executed.uiResult,
      });
      modelToolResults.push({ tool: "search_doctors", result: executed.modelResult });
      if (reqDate || reqPeriod) {
        const slotExec = await executeTool(store, "get_available_slots", {
          doctor_id: docs[0].id,
          ...(reqDate ? { date: reqDate } : {}),
          ...(reqPeriod ? { period: reqPeriod } : {}),
        });
        toolEvents.push({
          name: "get_available_slots",
          args: { doctor_id: docs[0].id, date: reqDate, period: reqPeriod },
          result: slotExec.uiResult,
        });
        modelToolResults.push({ tool: "get_available_slots", result: slotExec.modelResult });
      }
    }
  }

  if (toolEvents.length > 0) {
    callbacks?.onTools?.([...toolEvents]);
  }

  let enrichedInstruction = systemInstruction;
  const knownDetails: string[] = [];
  if (mentionedHosp) knownDetails.push(`Chosen hospital: ${mentionedHosp.name} (${mentionedHosp.area}, ${mentionedHosp.city})`);
  if (mentionedDoc) knownDetails.push(`Chosen doctor: ${mentionedDoc.name} (${mentionedDoc.speciality})`);
  if (location) knownDetails.push(`Location: ${location}`);
  if (speciality) knownDetails.push(`Speciality: ${speciality}`);
  if (memory.patientName) knownDetails.push(`Patient name: ${memory.patientName}`);
  if (genericAllCities) {
    enrichedInstruction += `\n\nIMPORTANT ALL-CITIES RULE: The patient asked for hospitals without specifying a city, and no location filter is active. Summarize hospitals across ALL 5 cities (Hyderabad, Bengaluru, Chennai, Vijayawada, Delhi) from hospitalsByCity — NEVER default to Hyderabad alone.`;
  }
  if (knownDetails.length > 0) {
    enrichedInstruction += `\n\nKnown Details Already Given in Conversation (DO NOT re-ask for any of these, especially never re-ask which hospital if one is already chosen):\n- ${knownDetails.join("\n- ")}`;
  }
  if (modelToolResults.length > 0) {
    enrichedInstruction += `\n\nVerified Directory Tool Results to use for answering the patient:\n${JSON.stringify(modelToolResults, null, 2)}`;
  }

  const messages: GroqChatMessage[] = [
    { role: "system", content: enrichedInstruction },
    ...input.history.slice(-12).map((turn) => ({
      role: turn.role as "user" | "assistant",
      content: turn.text,
    })),
    { role: "user", content: input.message },
  ];

  // Call Groq ONCE with empty tools so it immediately streams the conversational response
  const stepRes = await streamGroqStep(
    groqKey,
    messages,
    [],
    callbacks?.onDelta,
  );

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
  const istNow = getIstNowParts();
  const tomorrowIso = getIstDateOffset(1);
  const dayAfterIso = getIstDateOffset(2);

  const systemInstruction = `You are CareCall by Laya, a warm, calm healthcare appointment assistant for elderly patients in India.

Strict Rules:
1. Language & Length: Reply warmly in ${input.languageName} using simple everyday words in 2 to 3 short sentences maximum so it sounds clear and fast when spoken aloud. No markdown bullets or bold formatting.
2. Never Read Phone Numbers or IDs: NEVER include hospital phone numbers, street PIN codes, websites, or internal IDs (DR-101, HOSP-01, SLOT-101-1, PAT-001) in your reply unless the patient explicitly asks for a phone number.
3. Guided Follow-up (Ask ONE question per turn & NEVER re-ask known details):
   - Always check the conversation history first: if a hospital, doctor, location, speciality, time slot, or patient name was already chosen or mentioned, remember it and build directly on it—NEVER re-ask which hospital they want if one is already known.
   - When showing hospitals: if no specific city was named by the patient, summarize verified hospitals across ALL cities in the directory grouped by city (using hospitalsByCity/directoryCities — never default to Hyderabad alone); if a specific city was named, name matching hospitals and their area (without phone numbers unless asked). Then ask which city or hospital the patient would like to book at.
   - When the patient has chosen a hospital or doctor: offer 2 or 3 open dates/times from the tool data (never offer past dates or clock times already elapsed today in IST) and ask which time works best.
   - Before calling book_appointment, cancel_appointment, or reschedule_appointment: briefly confirm doctor, hospital, date, time, and patient name, and ask "Should I confirm this appointment?" first.
   - If book_appointment returns DUPLICATE_BOOKING or SLOT_UNAVAILABLE, explain clearly in everyday words that the booking already exists or the slot is unavailable, and offer the returned alternatives instead of creating a duplicate.
4. Real Data Only: Never invent doctors, hospitals, slots, or bookings. Always use the backend tools. If find_hospitals returns a liveWebResult (when the verified directory has zero matches), present it clearly as "Live web result — Olostep (please confirm by phone before booking)" with the returned summary and source URL, never as a verified directory entry, and never replace a verified directory phone number with an unverified result. If liveWebStatus is "unconfigured" or "error", clearly say "Live web search is not available right now" and offer the verified directory nearbyAlternatives instead.
5. Safety: For emergencies (chest pain, breathing trouble, fainting, stroke), tell them to call 108 or 112 right away.
6. IST Context (India Standard Time, Asia/Kolkata): Today is ${formatIstDateReadable(istNow.isoDate)} (${istNow.isoDate}), current IST clock time ${istNow.timeLabel}. Tomorrow is ${tomorrowIso}. Day after tomorrow is ${dayAfterIso}. Registered patients: ${JSON.stringify(stateSnapshot.patients.map((p) => ({ id: p.id, name: p.name, phone: p.phone, preferredLanguage: p.preferredLanguage })))}. Active upcoming appointments: ${JSON.stringify(stateSnapshot.appointments.filter((a) => isUpcomingAppointment(a)).map((a) => ({ id: a.id, patientName: a.patientName, doctorName: a.doctorName, date: a.date, time: a.time })))}.`;

  const groqKey = resolveGroqApiKey();
  if (groqKey) {
    let streamedDelta = false;
    try {
      return await runGroqCareCallTurn(
        store,
        input,
        systemInstruction,
        groqKey,
        {
          onTools: callbacks?.onTools,
          onDelta: (delta) => {
            streamedDelta = true;
            callbacks?.onDelta?.(delta);
          },
        },
      );
    } catch (groqErr) {
      const msg = groqErr instanceof Error ? groqErr.message : String(groqErr);
      console.info(
        `[CareCall] Groq free-tier fallback to local assistant: ${msg}`,
      );
      if (streamedDelta) {
        return {
          reply:
            "I checked the hospital records for you. Which hospital or doctor slot would you like?",
          toolEvents: [],
          emergencyAlert: { triggered: false },
        };
      }
    }
  }

  return runLocalFreeTierCareCallTurn(store, input, callbacks);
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
): Promise<{ text: string; fallback?: string }> {
  const groqKey = resolveGroqApiKey();
  if (!groqKey) {
    return { text: "", fallback: "browser_speech_recognition" };
  }

  const audioBuffer = Buffer.from(base64Audio, "base64");
  const ext = mimeType.includes("mp4")
    ? "mp4"
    : mimeType.includes("ogg")
      ? "ogg"
      : mimeType.includes("wav")
        ? "wav"
        : "webm";

  for (const whisperModel of GROQ_WHISPER_MODELS) {
    try {
      const form = new FormData();
      form.append("file", new Blob([audioBuffer], { type: mimeType }), `patient.${ext}`);
      form.append("model", whisperModel);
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
        return { text: (data.text || "").trim() };
      }

      const errBody = await res.text().catch(() => "");
      if (
        res.status === 404 ||
        res.status === 403 ||
        res.status === 429 ||
        res.status === 503 ||
        errBody.includes("model_not_found")
      ) {
        continue;
      }
      break;
    } catch {
      break;
    }
  }

  return { text: "", fallback: "browser_speech_recognition" };
}

async function synthesizeMultilingualFallbackTts(
  cleanText: string,
  langCode: string,
): Promise<{ audioBase64: string; mimeType: string } | null> {
  if (!FREE_TTS_SUPPORTED.has(langCode)) return null;
  const segments = splitTtsSegment(cleanText, 180);
  if (segments.length === 0) return null;

  try {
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
  } catch {
    return null;
  }
}

export async function synthesizeCareCallSpeech(
  text: string,
  languageName: string,
  languageCode?: string,
): Promise<{ audioBase64: string; mimeType: string } | null> {
  const cleanText = cleanTextForSpeech(text);
  if (!cleanText) {
    return null;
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

  const freeTts = await synthesizeMultilingualFallbackTts(cleanText, resolvedCode);
  if (freeTts) {
    if (ttsAudioCache.size >= TTS_CACHE_MAX) {
      const firstKey = ttsAudioCache.keys().next().value;
      if (firstKey) ttsAudioCache.delete(firstKey);
    }
    ttsAudioCache.set(cacheKey, freeTts);
    return freeTts;
  }

  return null;
}
