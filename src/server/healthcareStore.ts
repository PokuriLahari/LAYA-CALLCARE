import fs from "node:fs";
import path from "node:path";
import type {
  AppointmentRecord,
  CareCallDatabaseState,
  DoctorRecord,
  HospitalRecord,
  PatientRecord,
  SlotRecord,
} from "../types/laya.ts";

const SEED_HOSPITALS: HospitalRecord[] = [
  {
    id: "HOSP-01",
    name: "Care Heart & Super Speciality Hospital",
    city: "Hyderabad",
    area: "Banjara Hills",
    address: "Road No. 1, Banjara Hills, Hyderabad, Telangana 500034",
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

const SEED_SLOTS: SlotRecord[] = [
  { id: "SLOT-101-1", doctorId: "DR-101", date: "2026-11-29", time: "09:30 AM", period: "Morning", available: true },
  { id: "SLOT-101-2", doctorId: "DR-101", date: "2026-11-29", time: "11:15 AM", period: "Morning", available: true },
  { id: "SLOT-101-3", doctorId: "DR-101", date: "2026-11-29", time: "04:00 PM", period: "Evening", available: true },
  { id: "SLOT-101-4", doctorId: "DR-101", date: "2026-11-30", time: "10:00 AM", period: "Morning", available: true },
  { id: "SLOT-102-1", doctorId: "DR-102", date: "2026-11-29", time: "10:30 AM", period: "Morning", available: true },
  { id: "SLOT-102-2", doctorId: "DR-102", date: "2026-11-30", time: "02:30 PM", period: "Afternoon", available: true },
  { id: "SLOT-103-1", doctorId: "DR-103", date: "2026-11-29", time: "09:00 AM", period: "Morning", available: true },
  { id: "SLOT-103-2", doctorId: "DR-103", date: "2026-11-29", time: "05:00 PM", period: "Evening", available: true },
  { id: "SLOT-104-1", doctorId: "DR-104", date: "2026-11-29", time: "11:00 AM", period: "Morning", available: true },
  { id: "SLOT-104-2", doctorId: "DR-104", date: "2026-11-30", time: "03:30 PM", period: "Afternoon", available: true },
  { id: "SLOT-105-1", doctorId: "DR-105", date: "2026-11-29", time: "10:15 AM", period: "Morning", available: true },
  { id: "SLOT-105-2", doctorId: "DR-105", date: "2026-11-30", time: "11:45 AM", period: "Morning", available: true },
  { id: "SLOT-106-1", doctorId: "DR-106", date: "2026-11-29", time: "12:00 PM", period: "Afternoon", available: true },
  { id: "SLOT-106-2", doctorId: "DR-106", date: "2026-11-30", time: "04:30 PM", period: "Evening", available: true },
  { id: "SLOT-107-1", doctorId: "DR-107", date: "2026-11-29", time: "09:45 AM", period: "Morning", available: true },
  { id: "SLOT-107-2", doctorId: "DR-107", date: "2026-11-30", time: "10:30 AM", period: "Morning", available: true },
  { id: "SLOT-108-1", doctorId: "DR-108", date: "2026-11-29", time: "03:00 PM", period: "Afternoon", available: true },
  { id: "SLOT-108-2", doctorId: "DR-108", date: "2026-11-30", time: "11:00 AM", period: "Morning", available: true },
];

const SEED_PATIENTS: PatientRecord[] = [
  {
    id: "PAT-001",
    name: "Lakshmi Devi",
    phone: "+91 98490 11223",
    preferredLanguage: "Telugu",
    createdAt: "2026-11-20T09:00:00.000Z",
  },
];

const SEED_APPOINTMENTS: AppointmentRecord[] = [
  {
    id: "APT-1001",
    patientId: "PAT-001",
    patientName: "Lakshmi Devi",
    patientPhone: "+91 98490 11223",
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
];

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

export function createSeedState(): CareCallDatabaseState {
  return {
    hospitals: structuredClone(SEED_HOSPITALS),
    doctors: structuredClone(SEED_DOCTORS),
    slots: structuredClone(SEED_SLOTS),
    patients: structuredClone(SEED_PATIENTS),
    appointments: structuredClone(SEED_APPOINTMENTS),
  };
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
        this.state = {
          hospitals: parsed.hospitals?.length ? parsed.hospitals : seed.hospitals,
          doctors: parsed.doctors?.length ? parsed.doctors : seed.doctors,
          slots: parsed.slots?.length ? parsed.slots : seed.slots,
          patients: parsed.patients?.length ? parsed.patients : seed.patients,
          appointments: parsed.appointments ?? seed.appointments,
        };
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
    const dir = path.dirname(this.persistPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(this.persistPath, JSON.stringify(this.state, null, 2), "utf8");
  }

  getState(): CareCallDatabaseState {
    return structuredClone(this.state);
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

  getAvailableSlots(doctorId: string, date?: string): SlotRecord[] {
    const docId = doctorId.trim().toUpperCase();
    const dateFilter = (date || "").trim();
    return this.state.slots.filter((slot) => {
      const idMatch =
        slot.doctorId.toUpperCase() === docId ||
        this.state.doctors.some(
          (d) =>
            d.id === slot.doctorId &&
            d.name.toLowerCase().includes(doctorId.trim().toLowerCase()),
        );
      const dateMatch = !dateFilter || slot.date === dateFilter;
      return idMatch && dateMatch && slot.available;
    });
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

    const patient: PatientRecord = {
      id: `PAT-${String(this.state.patients.length + 1).padStart(3, "0")}`,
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
    if (!slot.available) {
      throw new Error(`Slot ${slotId} (${slot.date} ${slot.time}) is already booked.`);
    }

    slot.available = false;

    const appointment: AppointmentRecord = {
      id: `APT-${1001 + this.state.appointments.length}`,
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

  cancelAppointment(appointmentId: string): AppointmentRecord {
    const appt = this.state.appointments.find(
      (a) => a.id.toUpperCase() === appointmentId.trim().toUpperCase(),
    );
    if (!appt) {
      throw new Error(`Appointment ${appointmentId} was not found.`);
    }
    if (appt.status === "cancelled") {
      throw new Error(`Appointment ${appointmentId} is already cancelled.`);
    }

    appt.status = "cancelled";
    const slot = this.state.slots.find((s) => s.id === appt.slotId);
    if (slot) {
      slot.available = true;
    }
    this.save();
    return structuredClone(appt);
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

    const newSlot = this.state.slots.find(
      (s) => s.id.toUpperCase() === newSlotId.trim().toUpperCase(),
    );
    if (!newSlot || newSlot.doctorId !== appt.doctorId) {
      throw new Error(`Slot ${newSlotId} is not valid for ${appt.doctorName}.`);
    }
    if (!newSlot.available) {
      throw new Error(`Slot ${newSlotId} is not available.`);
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
}
