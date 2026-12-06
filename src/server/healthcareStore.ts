import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AppointmentRecord,
  CareCallDatabaseState,
  DoctorRecord,
  HospitalRecord,
  PatientRecord,
  SavedBookingSession,
  SavedConversationState,
  SlotRecord,
} from "../types/laya.ts";
import {
  isUpcomingAppointment,
} from "../utils/bookingPersistence.ts";
import {
  findDuplicateAppointment,
  getNearestAlternativeSlots,
} from "../utils/bookingRules.ts";
import {
  getIstDateOffset,
  getIstNowParts,
  isSlotInPastIst,
  parseSlotTime24h,
} from "../utils/istTime.ts";

function compareSlotsChronological(a: SlotRecord, b: SlotRecord): number {
  if (a.date !== b.date) return a.date.localeCompare(b.date);
  const ta = parseSlotTime24h(a.time)?.totalMinutes ?? 0;
  const tb = parseSlotTime24h(b.time)?.totalMinutes ?? 0;
  return ta - tb;
}

export class DuplicateBookingError extends Error {
  code = "DUPLICATE_BOOKING" as const;
  existingAppointment: AppointmentRecord;
  alternatives: SlotRecord[];

  constructor(
    message: string,
    existingAppointment: AppointmentRecord,
    alternatives: SlotRecord[],
  ) {
    super(message);
    this.name = "DuplicateBookingError";
    this.existingAppointment = existingAppointment;
    this.alternatives = alternatives;
  }
}

export class SlotUnavailableError extends Error {
  code = "SLOT_UNAVAILABLE" as const;
  alternatives: SlotRecord[];

  constructor(message: string, alternatives: SlotRecord[]) {
    super(message);
    this.name = "SlotUnavailableError";
    this.alternatives = alternatives;
  }
}

const SEED_HOSPITALS: HospitalRecord[] = [
  {
    id: "HOSP-01",
    name: "Care Heart & Super Speciality Hospital",
    city: "Hyderabad",
    area: "Banjara Hills",
    address: "Road No. 1, Banjara Hills, Hyderabad, Telangana 500034",
    lat: 17.415,
    lon: 78.435,
    specialities: ["Cardiology", "General Medicine", "Neurology"],
    phone: "+91 40 6165 6565",
    appointmentInfo: "OPD Mon–Sat 9:00 AM to 6:30 PM. Senior citizen priority desk available.",
    website: "https://www.carehospitals.com",
    languages: ["Telugu", "Hindi", "English", "Urdu"],
    source: "directory",
  },
  {
    id: "HOSP-02",
    name: "Apollo Jubilee Heart Centre",
    city: "Hyderabad",
    area: "Jubilee Hills",
    address: "Film Nagar, Jubilee Hills, Hyderabad, Telangana 500033",
    lat: 17.427,
    lon: 78.408,
    specialities: ["Cardiology", "Pulmonology", "Orthopedics"],
    phone: "+91 40 2360 7777",
    appointmentInfo: "OPD Mon–Sat 8:30 AM to 7:00 PM. Wheelchair assistance at Gate 2.",
    website: "https://www.apollohospitals.com",
    languages: ["Telugu", "Hindi", "English", "Tamil"],
    source: "directory",
  },
  {
    id: "HOSP-03",
    name: "Yashoda Heart & Eye Institute",
    city: "Hyderabad",
    area: "Somajiguda",
    address: "Raj Bhavan Road, Somajiguda, Hyderabad, Telangana 500082",
    lat: 17.429,
    lon: 78.455,
    specialities: ["Cardiology", "Ophthalmology", "General Medicine"],
    phone: "+91 40 4567 4567",
    appointmentInfo: "OPD Mon–Sat 9:00 AM to 5:30 PM. Morning fasting clinic 7:30 AM.",
    website: "https://www.yashodahospitals.com",
    languages: ["Telugu", "Hindi", "English"],
    source: "directory",
  },
  {
    id: "HOSP-04",
    name: "Manipal Heart & Elder Care Hospital",
    city: "Bengaluru",
    area: "Old Airport Road",
    address: "98 HAL Old Airport Road, Bengaluru, Karnataka 560017",
    lat: 12.959,
    lon: 77.648,
    specialities: ["Cardiology", "Orthopedics", "Neurology"],
    phone: "+91 80 2502 4444",
    appointmentInfo: "OPD Mon–Sat 9:00 AM to 6:00 PM. Dedicated geriatric concierge.",
    website: "https://www.manipalhospitals.com",
    languages: ["Kannada", "Telugu", "Hindi", "English", "Tamil"],
    source: "directory",
  },
  {
    id: "HOSP-05",
    name: "MIOT Senior Cardiac & Ortho Centre",
    city: "Chennai",
    area: "Manapakkam",
    address: "4/112 Mount Poonamallee Road, Manapakkam, Chennai, Tamil Nadu 600089",
    lat: 13.018,
    lon: 77.174,
    specialities: ["Cardiology", "Orthopedics", "General Medicine"],
    phone: "+91 44 4200 2288",
    appointmentInfo: "OPD Mon–Sat 8:30 AM to 5:00 PM. Senior citizen check-in counter.",
    website: "https://www.miotinternational.com",
    languages: ["Tamil", "Telugu", "English", "Malayalam"],
    source: "directory",
  },
  {
    id: "HOSP-06",
    name: "Ramesh Cardiac & Multispeciality Hospital",
    city: "Vijayawada",
    area: "Ring Road",
    address: "ITI College Road, Jayaprakash Nagar, Vijayawada, Andhra Pradesh 520008",
    lat: 16.506,
    lon: 80.648,
    specialities: ["Cardiology", "General Medicine", "Pulmonology"],
    phone: "+91 866 247 2000",
    appointmentInfo: "OPD Mon–Sat 9:00 AM to 6:00 PM. Telugu-speaking care coordinators.",
    website: "https://www.rameshhospitals.com",
    languages: ["Telugu", "English", "Hindi"],
    source: "directory",
  },
  {
    id: "HOSP-07",
    name: "Max Heart & Lung Institute",
    city: "Delhi",
    area: "Saket",
    address: "1 & 2 Press Enclave Marg, Saket, New Delhi 110017",
    lat: 28.527,
    lon: 77.217,
    specialities: ["Cardiology", "Pulmonology", "Neurology"],
    phone: "+91 11 2651 5050",
    appointmentInfo: "OPD Mon–Sat 9:00 AM to 6:00 PM. Hindi & Punjabi care desk.",
    website: "https://www.maxhealthcare.in",
    languages: ["Hindi", "English", "Punjabi", "Urdu"],
    source: "directory",
  },
];

const SEED_DOCTORS: DoctorRecord[] = [
  {
    id: "DR-101",
    name: "Dr. Kavitha Rao",
    speciality: "Cardiology",
    hospitalId: "HOSP-01",
    hospitalName: "Care Heart & Super Speciality Hospital",
    city: "Hyderabad",
    languages: ["Telugu", "Hindi", "English"],
    experienceYears: 18,
    consultationFeeInr: 700,
  },
  {
    id: "DR-102",
    name: "Dr. Srinivasulu Reddy",
    speciality: "Cardiology",
    hospitalId: "HOSP-02",
    hospitalName: "Apollo Jubilee Heart Centre",
    city: "Hyderabad",
    languages: ["Telugu", "English", "Tamil"],
    experienceYears: 22,
    consultationFeeInr: 850,
  },
  {
    id: "DR-103",
    name: "Dr. Ananya Deshmukh",
    speciality: "General Medicine",
    hospitalId: "HOSP-03",
    hospitalName: "Yashoda Heart & Eye Institute",
    city: "Hyderabad",
    languages: ["Telugu", "Hindi", "Marathi", "English"],
    experienceYears: 14,
    consultationFeeInr: 500,
  },
  {
    id: "DR-104",
    name: "Dr. Rajeshwar Nair",
    speciality: "Orthopedics",
    hospitalId: "HOSP-04",
    hospitalName: "Manipal Heart & Elder Care Hospital",
    city: "Bengaluru",
    languages: ["Kannada", "Malayalam", "English", "Hindi"],
    experienceYears: 19,
    consultationFeeInr: 750,
  },
  {
    id: "DR-105",
    name: "Dr. Meenakshi Iyer",
    speciality: "Ophthalmology",
    hospitalId: "HOSP-03",
    hospitalName: "Yashoda Heart & Eye Institute",
    city: "Hyderabad",
    languages: ["Telugu", "Tamil", "English", "Hindi"],
    experienceYears: 16,
    consultationFeeInr: 600,
  },
  {
    id: "DR-106",
    name: "Dr. Harishankar Sharma",
    speciality: "Neurology",
    hospitalId: "HOSP-07",
    hospitalName: "Max Heart & Lung Institute",
    city: "Delhi",
    languages: ["Hindi", "English", "Punjabi"],
    experienceYears: 21,
    consultationFeeInr: 900,
  },
  {
    id: "DR-107",
    name: "Dr. Lakshmi Narayana",
    speciality: "Cardiology",
    hospitalId: "HOSP-06",
    hospitalName: "Ramesh Cardiac & Multispeciality Hospital",
    city: "Vijayawada",
    languages: ["Telugu", "English", "Hindi"],
    experienceYears: 24,
    consultationFeeInr: 650,
  },
  {
    id: "DR-108",
    name: "Dr. Farhan Siddiqui",
    speciality: "Pulmonology",
    hospitalId: "HOSP-02",
    hospitalName: "Apollo Jubilee Heart Centre",
    city: "Hyderabad",
    languages: ["Hindi", "Urdu", "Telugu", "English"],
    experienceYears: 15,
    consultationFeeInr: 700,
  },
];

function isoDateOffset(daysFromToday: number): string {
  return getIstDateOffset(daysFromToday);
}

function buildSeedSlots(): SlotRecord[] {
  const day0 = isoDateOffset(0);
  const day1 = isoDateOffset(1);
  const day2 = isoDateOffset(2);

  return [
    // DR-101 · Dr. Kavitha Rao (Cardiology, Hyderabad)
    { id: "SLOT-101-1", doctorId: "DR-101", date: day0, time: "09:30 AM", period: "Morning", available: true },
    { id: "SLOT-101-2", doctorId: "DR-101", date: day0, time: "11:15 AM", period: "Morning", available: true },
    { id: "SLOT-101-3", doctorId: "DR-101", date: day0, time: "04:30 PM", period: "Evening", available: true },
    { id: "SLOT-101-4", doctorId: "DR-101", date: day1, time: "10:00 AM", period: "Morning", available: true },
    { id: "SLOT-101-5", doctorId: "DR-101", date: day1, time: "05:15 PM", period: "Evening", available: true },
    { id: "SLOT-101-6", doctorId: "DR-101", date: day2, time: "09:30 AM", period: "Morning", available: true },

    // DR-102 · Dr. Srinivasulu Reddy (Cardiology, Hyderabad)
    { id: "SLOT-102-1", doctorId: "DR-102", date: day0, time: "10:30 AM", period: "Morning", available: true },
    { id: "SLOT-102-2", doctorId: "DR-102", date: day0, time: "05:00 PM", period: "Evening", available: true },
    { id: "SLOT-102-3", doctorId: "DR-102", date: day1, time: "11:00 AM", period: "Morning", available: true },
    { id: "SLOT-102-4", doctorId: "DR-102", date: day2, time: "04:30 PM", period: "Evening", available: true },
    { id: "SLOT-102-5", doctorId: "DR-102", date: day1, time: "05:30 PM", period: "Evening", available: true },
    { id: "SLOT-102-6", doctorId: "DR-102", date: day2, time: "10:00 AM", period: "Morning", available: true },

    // DR-103 · Dr. Ananya Deshmukh (General Medicine, Hyderabad)
    { id: "SLOT-103-1", doctorId: "DR-103", date: day0, time: "09:00 AM", period: "Morning", available: true },
    { id: "SLOT-103-2", doctorId: "DR-103", date: day0, time: "05:00 PM", period: "Evening", available: true },
    { id: "SLOT-103-3", doctorId: "DR-103", date: day1, time: "10:30 AM", period: "Morning", available: true },
    { id: "SLOT-103-4", doctorId: "DR-103", date: day2, time: "05:30 PM", period: "Evening", available: true },
    { id: "SLOT-103-5", doctorId: "DR-103", date: day1, time: "04:45 PM", period: "Evening", available: true },
    { id: "SLOT-103-6", doctorId: "DR-103", date: day2, time: "09:45 AM", period: "Morning", available: true },

    // DR-104 · Dr. Rajeshwar Nair (Orthopedics, Bengaluru)
    { id: "SLOT-104-1", doctorId: "DR-104", date: day0, time: "11:00 AM", period: "Morning", available: true },
    { id: "SLOT-104-2", doctorId: "DR-104", date: day0, time: "05:15 PM", period: "Evening", available: true },
    { id: "SLOT-104-3", doctorId: "DR-104", date: day1, time: "09:45 AM", period: "Morning", available: true },
    { id: "SLOT-104-4", doctorId: "DR-104", date: day2, time: "04:45 PM", period: "Evening", available: true },
    { id: "SLOT-104-5", doctorId: "DR-104", date: day1, time: "05:00 PM", period: "Evening", available: true },
    { id: "SLOT-104-6", doctorId: "DR-104", date: day2, time: "10:15 AM", period: "Morning", available: true },

    // DR-105 · Dr. Meenakshi Iyer (Ophthalmology, Hyderabad)
    { id: "SLOT-105-1", doctorId: "DR-105", date: day0, time: "10:15 AM", period: "Morning", available: true },
    { id: "SLOT-105-2", doctorId: "DR-105", date: day0, time: "04:15 PM", period: "Evening", available: true },
    { id: "SLOT-105-3", doctorId: "DR-105", date: day1, time: "11:45 AM", period: "Morning", available: true },
    { id: "SLOT-105-4", doctorId: "DR-105", date: day2, time: "05:00 PM", period: "Evening", available: true },
    { id: "SLOT-105-5", doctorId: "DR-105", date: day1, time: "04:30 PM", period: "Evening", available: true },
    { id: "SLOT-105-6", doctorId: "DR-105", date: day2, time: "10:00 AM", period: "Morning", available: true },

    // DR-106 · Dr. Harishankar Sharma (Neurology, Delhi)
    { id: "SLOT-106-1", doctorId: "DR-106", date: day0, time: "10:00 AM", period: "Morning", available: true },
    { id: "SLOT-106-2", doctorId: "DR-106", date: day0, time: "04:30 PM", period: "Evening", available: true },
    { id: "SLOT-106-3", doctorId: "DR-106", date: day1, time: "11:30 AM", period: "Morning", available: true },
    { id: "SLOT-106-4", doctorId: "DR-106", date: day2, time: "05:30 PM", period: "Evening", available: true },
    { id: "SLOT-106-5", doctorId: "DR-106", date: day1, time: "04:45 PM", period: "Evening", available: true },
    { id: "SLOT-106-6", doctorId: "DR-106", date: day2, time: "10:15 AM", period: "Morning", available: true },

    // DR-107 · Dr. Lakshmi Narayana (Cardiology, Vijayawada)
    { id: "SLOT-107-1", doctorId: "DR-107", date: day0, time: "09:45 AM", period: "Morning", available: true },
    { id: "SLOT-107-2", doctorId: "DR-107", date: day0, time: "05:00 PM", period: "Evening", available: true },
    { id: "SLOT-107-3", doctorId: "DR-107", date: day1, time: "10:30 AM", period: "Morning", available: true },
    { id: "SLOT-107-4", doctorId: "DR-107", date: day2, time: "04:45 PM", period: "Evening", available: true },
    { id: "SLOT-107-5", doctorId: "DR-107", date: day1, time: "05:15 PM", period: "Evening", available: true },
    { id: "SLOT-107-6", doctorId: "DR-107", date: day2, time: "09:45 AM", period: "Morning", available: true },

    // DR-108 · Dr. Farhan Siddiqui (Pulmonology, Hyderabad)
    { id: "SLOT-108-1", doctorId: "DR-108", date: day0, time: "10:45 AM", period: "Morning", available: true },
    { id: "SLOT-108-2", doctorId: "DR-108", date: day0, time: "05:30 PM", period: "Evening", available: true },
    { id: "SLOT-108-3", doctorId: "DR-108", date: day1, time: "11:00 AM", period: "Morning", available: true },
    { id: "SLOT-108-4", doctorId: "DR-108", date: day2, time: "04:15 PM", period: "Evening", available: true },
    { id: "SLOT-108-5", doctorId: "DR-108", date: day1, time: "05:00 PM", period: "Evening", available: true },
    { id: "SLOT-108-6", doctorId: "DR-108", date: day2, time: "10:30 AM", period: "Morning", available: true },
  ];
}

const SEED_PATIENTS: PatientRecord[] = [];

const SEED_APPOINTMENTS: AppointmentRecord[] = [];

const EMERGENCY_PATTERNS = [
  /\bchest\s*pain\b/i,
  /\bheart\s*attack\b/i,
  /\bstroke\b/i,
  /\bunconscious\b/i,
  /\bfaint(ed|ing)?\b/i,
  /\bcan'?t\s*breathe\b/i,
  /\bshortness\s*of\s*breath\b/i,
  /\bdifficulty\s*breathing\b/i,
  /\bsevere\s*bleeding\b/i,
  /\bheavy\s*bleeding\b/i,
  /\bseizure\b/i,
  /\bparalysis\b/i,
  /\bemergency\b/i,
  /ఛాతీ\s*నొప్పి/,
  /గుండె\s*నొప్పి/,
  /గుండెపోటు/,
  /ఊపిరి\s*ఆడ/,
  /శ్వాస/,
  /స్పృహ/,
  /सीने\s*में\s*दर्द/,
  /दिल\s*का\s*दौरा/,
  /सांस\s*(लेने\s*में\s*तकलीफ|नहीं\s*आ)/,
  /बेहोश/,
  /நெஞ்சு\s*வலி/,
  /மூச்சு/,
  /ఎమర్జెన్సీ/,
];

export function detectMedicalEmergency(message: string): {
  triggered: boolean;
  reason?: string;
} {
  const normalized = message.trim();
  if (!normalized) return { triggered: false };
  for (const pattern of EMERGENCY_PATTERNS) {
    if (pattern.test(normalized)) {
      return {
        triggered: true,
        reason: "Urgent medical symptoms reported",
      };
    }
  }
  return { triggered: false };
}

export function createDefaultConversations(): SavedConversationState {
  return {
    homeMessages: [],
    homeLanguageCode: "te",
    bookingSession: {
      step: "hospital",
      selectedHospitalId: null,
      selectedDoctorId: null,
      selectedDate: "",
      selectedSlotId: null,
      patientName: "",
      languageCode: "en",
      messages: [],
      updatedAt: "",
    },
  };
}

export function createSeedState(): CareCallDatabaseState {
  return {
    hospitals: structuredClone(SEED_HOSPITALS),
    doctors: structuredClone(SEED_DOCTORS),
    slots: buildSeedSlots(),
    patients: structuredClone(SEED_PATIENTS),
    appointments: structuredClone(SEED_APPOINTMENTS),
    conversations: createDefaultConversations(),
  };
}

export function resolveStoreDbPath(): string {
  if (process.env.CARECALL_DB_PATH?.trim()) {
    return path.resolve(process.env.CARECALL_DB_PATH.trim());
  }
  const bundledPath = path.resolve(process.cwd(), "data", "laya-db.json");
  if (process.env.VERCEL === "1" || process.env.VERCEL === "true") {
    const tmpPath = path.join(os.tmpdir(), "laya-db.json");
    if (!fs.existsSync(tmpPath) && fs.existsSync(bundledPath)) {
      try {
        fs.copyFileSync(bundledPath, tmpPath);
      } catch {
        // Ignore seed copy failure; HealthcareStore will initialize from createSeedState()
      }
    }
    return tmpPath;
  }
  return bundledPath;
}

export class HealthcareStore {
  private state: CareCallDatabaseState;
  private persistPath: string | null;

  constructor(persistPath: string | null = null) {
    this.persistPath = persistPath;
    if (persistPath && fs.existsSync(persistPath)) {
      try {
        const raw = fs.readFileSync(persistPath, "utf8");
        const parsed = JSON.parse(raw) as Partial<CareCallDatabaseState>;
        const seed = createSeedState();
        const now = new Date();

        const rawAppointments = Array.isArray(parsed.appointments)
          ? parsed.appointments
          : seed.appointments;
        const cleanAppointments = rawAppointments.filter((appt) =>
          isUpcomingAppointment(appt, now),
        );

        const todayIso = getIstNowParts(now).isoDate;
        const rawSlots = parsed.slots?.length ? parsed.slots : seed.slots;
        const futureExisting = rawSlots.filter((slot) => slot.date >= todayIso);
        const hasOnlyStaleSlots = futureExisting.length < seed.slots.length;
        const existingSlotIds = new Set(futureExisting.map((s) => s.id));
        const missingSeedSlots = seed.slots.filter((s) => !existingSlotIds.has(s.id));
        const migratedSlots = [...futureExisting, ...missingSeedSlots];

        const bookedSlotIds = new Set(cleanAppointments.map((a) => a.slotId));
        const finalSlots = (migratedSlots.length ? migratedSlots : seed.slots)
          .map((slot) => ({
            ...slot,
            available: bookedSlotIds.has(slot.id) ? false : slot.available,
          }))
          .sort(compareSlotsChronological);

        const defaultConv = createDefaultConversations();
        const rawPatients = Array.isArray(parsed.patients) ? parsed.patients : [];
        const cleanPatients = rawPatients.filter(
          (p) =>
            !(
              p.id === "PAT-001" &&
              p.name === "Lakshmi Devi" &&
              !cleanAppointments.some((a) => a.patientId === p.id)
            ),
        );

        const parsedConv = parsed.conversations;
        const bookingSess = parsedConv?.bookingSession;
        const mergedConv: SavedConversationState = {
          homeMessages: Array.isArray(parsedConv?.homeMessages)
            ? parsedConv.homeMessages
            : [],
          homeLanguageCode:
            typeof parsedConv?.homeLanguageCode === "string"
              ? parsedConv.homeLanguageCode
              : defaultConv.homeLanguageCode,
          bookingSession: {
            step:
              bookingSess?.step === "hospital" ||
              bookingSess?.step === "slot" ||
              bookingSess?.step === "confirm" ||
              bookingSess?.step === "done"
                ? bookingSess.step
                : "hospital",
            selectedHospitalId: bookingSess?.selectedHospitalId ?? null,
            selectedDoctorId: bookingSess?.selectedDoctorId ?? null,
            selectedDate:
              typeof bookingSess?.selectedDate === "string"
                ? bookingSess.selectedDate
                : "",
            selectedSlotId: bookingSess?.selectedSlotId ?? null,
            patientName:
              typeof bookingSess?.patientName === "string"
                ? bookingSess.patientName
                : "",
            languageCode:
              typeof bookingSess?.languageCode === "string"
                ? bookingSess.languageCode
                : "en",
            messages: Array.isArray(bookingSess?.messages)
              ? bookingSess.messages
              : [],
            updatedAt:
              typeof bookingSess?.updatedAt === "string"
                ? bookingSess.updatedAt
                : "",
          },
        };

        this.state = {
          hospitals: parsed.hospitals?.length ? parsed.hospitals : seed.hospitals,
          doctors: parsed.doctors?.length ? parsed.doctors : seed.doctors,
          slots: finalSlots,
          patients: cleanPatients,
          appointments: cleanAppointments,
          conversations: mergedConv,
        };

        if (
          cleanAppointments.length !== rawAppointments.length ||
          cleanPatients.length !== rawPatients.length ||
          hasOnlyStaleSlots ||
          finalSlots.length !== rawSlots.length
        ) {
          this.save();
        }
      } catch {
        this.state = createSeedState();
        this.save();
      }
    } else {
      this.state = createSeedState();
      this.save();
    }
  }

  private save() {
    if (!this.persistPath) return;
    try {
      const dir = path.dirname(this.persistPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.persistPath, JSON.stringify(this.state, null, 2), "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === "EROFS" || code === "EACCES" || code === "EPERM") {
        // On read-only serverless filesystems, keep state in memory without crashing
        this.persistPath = null;
        return;
      }
      throw err;
    }
  }

  getState(): CareCallDatabaseState {
    return structuredClone(this.state);
  }

  getConversations(): SavedConversationState {
    if (!this.state.conversations) {
      this.state.conversations = createDefaultConversations();
    }
    return structuredClone(this.state.conversations);
  }

  saveConversations(
    patch: Partial<{
      homeMessages: SavedConversationState["homeMessages"];
      homeLanguageCode: string;
      bookingSession: Partial<SavedBookingSession>;
    }>,
  ): SavedConversationState {
    const current = this.getConversations();
    const next: SavedConversationState = {
      homeMessages: Array.isArray(patch.homeMessages)
        ? patch.homeMessages.slice(-60)
        : current.homeMessages,
      homeLanguageCode:
        typeof patch.homeLanguageCode === "string"
          ? patch.homeLanguageCode
          : current.homeLanguageCode,
      bookingSession: patch.bookingSession
        ? {
            ...current.bookingSession,
            ...patch.bookingSession,
            messages: Array.isArray(patch.bookingSession.messages)
              ? patch.bookingSession.messages.slice(-60)
              : current.bookingSession.messages,
            updatedAt:
              patch.bookingSession.updatedAt || new Date().toISOString(),
          }
        : current.bookingSession,
    };
    this.state.conversations = next;
    this.save();
    return structuredClone(next);
  }

  searchDoctors(speciality?: string, language?: string): DoctorRecord[] {
    const spec = (speciality || "").trim().toLowerCase();
    const lang = (language || "").trim().toLowerCase();
    return this.state.doctors.filter((doc) => {
      const specMatch =
        !spec ||
        doc.speciality.toLowerCase().includes(spec) ||
        (spec.includes("heart") && doc.speciality.toLowerCase() === "cardiology") ||
        (spec.includes("eye") && doc.speciality.toLowerCase() === "ophthalmology") ||
        (spec.includes("bone") && doc.speciality.toLowerCase() === "orthopedics") ||
        (spec.includes("lung") && doc.speciality.toLowerCase() === "pulmonology") ||
        (spec.includes("brain") && doc.speciality.toLowerCase() === "neurology");
      const langMatch =
        !lang ||
        doc.languages.some((l) => l.toLowerCase().includes(lang));
      return specMatch && langMatch;
    });
  }

  findHospitals(location?: string, speciality?: string): HospitalRecord[] {
    const loc = (location || "").trim().toLowerCase();
    const spec = (speciality || "").trim().toLowerCase();
    return this.state.hospitals.filter((h) => {
      const locMatch =
        !loc ||
        h.city.toLowerCase().includes(loc) ||
        h.area.toLowerCase().includes(loc) ||
        h.address.toLowerCase().includes(loc);
      const specMatch =
        !spec ||
        h.specialities.some((s) => s.toLowerCase().includes(spec)) ||
        (spec.includes("heart") && h.specialities.some((s) => s.toLowerCase() === "cardiology")) ||
        (spec.includes("eye") && h.specialities.some((s) => s.toLowerCase() === "ophthalmology"));
      return locMatch && specMatch;
    });
  }

  getDoctorSlots(
    doctorId: string,
    date?: string,
    referenceDate: Date = new Date(),
  ): SlotRecord[] {
    const docId = doctorId.trim().toUpperCase();
    const docLower = doctorId.trim().toLowerCase();
    const dateFilter = (date || "").trim();
    return this.state.slots
      .filter((slot) => {
        const idMatch =
          slot.doctorId.toUpperCase() === docId ||
          this.state.doctors.some(
            (d) =>
              d.id === slot.doctorId &&
              d.name.toLowerCase().includes(docLower),
          );
        const dateMatch = !dateFilter || slot.date === dateFilter;
        const notPast = !isSlotInPastIst(slot.date, slot.time, referenceDate);
        return idMatch && dateMatch && notPast;
      })
      .sort(compareSlotsChronological)
      .map((s) => structuredClone(s));
  }

  getAvailableSlots(
    doctorId: string,
    date?: string,
    period?: "Morning" | "Afternoon" | "Evening",
    referenceDate: Date = new Date(),
  ): SlotRecord[] {
    return this.getDoctorSlots(doctorId, date, referenceDate).filter(
      (slot) => slot.available && (!period || slot.period === period),
    );
  }

  ensureBookingPatient(
    name?: string,
    phone?: string,
    preferredLanguage: string = "English",
  ): PatientRecord {
    const cleanName = (name || "").trim() || "Walk-in Patient";
    const cleanPhone = (phone || "").trim();
    const cleanLang = preferredLanguage.trim() || "English";

    const existing = this.state.patients.find((p) =>
      cleanPhone
        ? p.phone.replace(/\s+/g, "") === cleanPhone.replace(/\s+/g, "")
        : p.name.toLowerCase() === cleanName.toLowerCase(),
    );
    if (existing) {
      existing.name = cleanName;
      existing.preferredLanguage = cleanLang;
      this.save();
      return structuredClone(existing);
    }

    const maxPatNum = this.state.patients.reduce((max, p) => {
      const n = Number(p.id.replace(/\D/g, ""));
      return Number.isFinite(n) ? Math.max(max, n) : max;
    }, 0);

    const patient: PatientRecord = {
      id: `PAT-${String(maxPatNum + 1).padStart(3, "0")}`,
      name: cleanName,
      phone: cleanPhone,
      preferredLanguage: cleanLang,
      createdAt: new Date().toISOString(),
    };
    this.state.patients.push(patient);
    this.save();
    return structuredClone(patient);
  }

  registerPatient(
    name: string,
    phone: string,
    preferredLanguage: string,
  ): { patient: PatientRecord; alreadyExists: boolean } {
    const cleanName = name.trim();
    const cleanPhone = phone.trim();
    const cleanLang = preferredLanguage.trim() || "English";

    if (!cleanName || !cleanPhone) {
      throw new Error("Both patient name and phone number are required.");
    }

    const existing = this.state.patients.find(
      (p) => p.phone.replace(/\s+/g, "") === cleanPhone.replace(/\s+/g, ""),
    );
    if (existing) {
      existing.name = cleanName;
      existing.preferredLanguage = cleanLang;
      this.save();
      return { patient: structuredClone(existing), alreadyExists: true };
    }

    const maxPatNum = this.state.patients.reduce((max, p) => {
      const n = Number(p.id.replace(/\D/g, ""));
      return Number.isFinite(n) ? Math.max(max, n) : max;
    }, 0);

    const patient: PatientRecord = {
      id: `PAT-${String(maxPatNum + 1).padStart(3, "0")}`,
      name: cleanName,
      phone: cleanPhone,
      preferredLanguage: cleanLang,
      createdAt: new Date().toISOString(),
    };
    this.state.patients.push(patient);
    this.save();
    return { patient: structuredClone(patient), alreadyExists: false };
  }

  bookAppointment(
    patientId: string,
    doctorId: string,
    slotId: string,
  ): AppointmentRecord {
    const patient = this.state.patients.find((p) => p.id === patientId.trim());
    if (!patient) {
      throw new Error(`Patient ${patientId} was not found. Please register the patient first.`);
    }

    const doctor = this.state.doctors.find(
      (d) =>
        d.id.toUpperCase() === doctorId.trim().toUpperCase() ||
        d.name.toLowerCase() === doctorId.trim().toLowerCase(),
    );
    if (!doctor) {
      throw new Error(`Doctor ${doctorId} was not found.`);
    }

    const slot = this.state.slots.find(
      (s) => s.id.toUpperCase() === slotId.trim().toUpperCase(),
    );
    if (!slot || slot.doctorId !== doctor.id) {
      throw new Error(`Slot ${slotId} does not belong to ${doctor.name}.`);
    }

    const duplicate = findDuplicateAppointment(this.state.appointments, {
      patientName: patient.name,
      doctorId: doctor.id,
      date: slot.date,
      time: slot.time,
    });
    if (duplicate) {
      const alternatives = getNearestAlternativeSlots(
        this.getDoctorSlots(doctor.id),
        slot.date,
        slot.time,
      );
      throw new DuplicateBookingError(
        `You already have this appointment booked with ${doctor.name} on ${slot.date} at ${slot.time}.`,
        structuredClone(duplicate),
        alternatives,
      );
    }

    if (!slot.available || isSlotInPastIst(slot.date, slot.time)) {
      const alternatives = getNearestAlternativeSlots(
        this.getDoctorSlots(doctor.id),
        slot.date,
        slot.time,
      );
      throw new SlotUnavailableError(
        `Slot ${slotId} (${slot.date} ${slot.time}) is not available.`,
        alternatives,
      );
    }

    slot.available = false;

    const maxAptNum = this.state.appointments.reduce((max, a) => {
      const num = Number(a.id.replace(/\D/g, ""));
      return Number.isFinite(num) ? Math.max(max, num) : max;
    }, 1001);

    const appointment: AppointmentRecord = {
      id: `APT-${maxAptNum + 1}`,
      patientId: patient.id,
      patientName: patient.name,
      patientPhone: patient.phone,
      doctorId: doctor.id,
      doctorName: doctor.name,
      speciality: doctor.speciality,
      hospitalName: doctor.hospitalName,
      slotId: slot.id,
      date: slot.date,
      time: slot.time,
      status: "confirmed",
      createdAt: new Date().toISOString(),
    };
    this.state.appointments.unshift(appointment);
    this.save();
    return structuredClone(appointment);
  }

  createLiveHospitalRequest(params: {
    patientId: string;
    hospitalName: string;
    city?: string;
    area?: string;
    speciality?: string;
    sourceUrl?: string | null;
    phone?: string;
  }): AppointmentRecord {
    const patient = this.state.patients.find(
      (p) => p.id === params.patientId.trim(),
    );
    if (!patient) {
      throw new Error(
        `Patient ${params.patientId} was not found. Please register the patient first.`,
      );
    }

    const cleanHospital = params.hospitalName.trim();
    if (!cleanHospital) {
      throw new Error("Hospital name is required for an appointment request.");
    }

    const cleanCity = (params.city || "").trim();
    const cleanArea = (params.area || "").trim();
    const cleanSpeciality = (params.speciality || "").trim() || "General";
    const cleanPhone = (params.phone || "").trim();
    const cleanSourceUrl =
      typeof params.sourceUrl === "string" && /^https?:\/\/\S+$/i.test(params.sourceUrl.trim())
        ? params.sourceUrl.trim()
        : null;

    const maxAptNum = this.state.appointments.reduce((max, a) => {
      const num = Number(a.id.replace(/\D/g, ""));
      return Number.isFinite(num) ? Math.max(max, num) : max;
    }, 1001);

    const requestRecord: AppointmentRecord = {
      id: `APT-REQ-${maxAptNum + 1}`,
      patientId: patient.id,
      patientName: patient.name,
      patientPhone: patient.phone,
      doctorId: "LIVE-REQUEST",
      doctorName:
        [cleanCity, cleanArea].filter(Boolean).join(" · ") || "Live web result",
      speciality: cleanSpeciality,
      hospitalName: cleanHospital,
      slotId: "REQUEST-BY-PHONE",
      date: "",
      time: "To be confirmed by phone",
      status: "request",
      bookingType: "phone_confirmation_request",
      sourceUrl: cleanSourceUrl,
      ...(cleanCity ? { city: cleanCity } : {}),
      ...(cleanPhone ? { hospitalPhone: cleanPhone } : {}),
      note: "Request this appointment — we will confirm by phone; no slot is guaranteed",
      createdAt: new Date().toISOString(),
    };

    this.state.appointments.unshift(requestRecord);
    this.save();
    return structuredClone(requestRecord);
  }

  cancelAppointment(appointmentId: string): AppointmentRecord {
    const targetId = appointmentId.trim().toUpperCase();
    const idx = this.state.appointments.findIndex(
      (a) => a.id.toUpperCase() === targetId,
    );
    if (idx === -1) {
      throw new Error(`Appointment ${appointmentId} was not found.`);
    }
    const appt = this.state.appointments[idx];
    if (appt.status === "cancelled") {
      throw new Error(`Appointment ${appointmentId} is already cancelled.`);
    }

    const cancelledRecord: AppointmentRecord = {
      ...appt,
      status: "cancelled",
    };

    // Remove the cancelled appointment from active/upcoming storage and free its slot
    this.state.appointments.splice(idx, 1);
    const slot = this.state.slots.find((s) => s.id === appt.slotId);
    if (slot) {
      slot.available = true;
    }
    this.save();
    return cancelledRecord;
  }

  rescheduleAppointment(
    appointmentId: string,
    newSlotId: string,
  ): AppointmentRecord {
    const appt = this.state.appointments.find(
      (a) => a.id.toUpperCase() === appointmentId.trim().toUpperCase(),
    );
    if (!appt) {
      throw new Error(`Appointment ${appointmentId} was not found.`);
    }
    if (appt.status === "cancelled") {
      throw new Error(`Cannot reschedule a cancelled appointment (${appointmentId}).`);
    }
    if (
      appt.bookingType === "phone_confirmation_request" ||
      appt.status === "request"
    ) {
      throw new Error(
        "Appointment requests are confirmed by phone and cannot be rescheduled online.",
      );
    }

    const newSlot = this.state.slots.find(
      (s) => s.id.toUpperCase() === newSlotId.trim().toUpperCase(),
    );
    if (!newSlot || newSlot.doctorId !== appt.doctorId) {
      throw new Error(`Slot ${newSlotId} is not valid for ${appt.doctorName}.`);
    }
    if (!newSlot.available || isSlotInPastIst(newSlot.date, newSlot.time)) {
      const alternatives = getNearestAlternativeSlots(
        this.getDoctorSlots(appt.doctorId),
        newSlot.date,
        newSlot.time,
      );
      throw new SlotUnavailableError(
        `Slot ${newSlotId} is not available.`,
        alternatives,
      );
    }

    const oldSlot = this.state.slots.find((s) => s.id === appt.slotId);
    if (oldSlot) {
      oldSlot.available = true;
    }

    newSlot.available = false;
    appt.slotId = newSlot.id;
    appt.date = newSlot.date;
    appt.time = newSlot.time;
    appt.status = "rescheduled";
    this.save();
    return structuredClone(appt);
  }

  syncClientBookings(
    mirroredAppointments: AppointmentRecord[],
    mirroredPatients: PatientRecord[] = [],
  ): CareCallDatabaseState {
    const now = new Date();
    let changed = false;

    for (const patient of mirroredPatients) {
      if (
        patient?.id &&
        patient?.name &&
        !this.state.patients.some((p) => p.id === patient.id)
      ) {
        this.state.patients.push(structuredClone(patient));
        changed = true;
      }
    }

    for (const appt of mirroredAppointments) {
      if (!appt?.id || !isUpcomingAppointment(appt, now)) continue;
      if (this.state.appointments.some((existing) => existing.id === appt.id)) {
        continue;
      }
      const slot = this.state.slots.find((s) => s.id === appt.slotId);
      if (slot && slot.available) {
        slot.available = false;
      }
      this.state.appointments.push(structuredClone(appt));
      changed = true;
    }

    if (changed) {
      this.save();
    }
    return this.getState();
  }
}
