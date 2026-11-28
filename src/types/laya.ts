export type SupportedLanguageCode =
  | "te"
  | "hi"
  | "en"
  | "ta"
  | "kn"
  | "ml"
  | "mr"
  | "bn"
  | "gu"
  | "pa"
  | "or"
  | "ur";

export interface SupportedLanguage {
  code: SupportedLanguageCode;
  name: string;
  nativeName: string;
  bcp47: string;
  greeting: string;
}

export interface HospitalRecord {
  id: string;
  name: string;
  city: string;
  area: string;
  address: string;
  specialities: string[];
  phone: string;
  appointmentInfo: string;
  website: string;
  languages: string[];
  source: "directory" | "olostep";
}

export interface DoctorRecord {
  id: string;
  name: string;
  speciality: string;
  hospitalId: string;
  hospitalName: string;
  city: string;
  languages: string[];
  experienceYears: number;
  consultationFeeInr: number;
}

export interface SlotRecord {
  id: string;
  doctorId: string;
  date: string;
  time: string;
  period: "Morning" | "Afternoon" | "Evening";
  available: boolean;
}

export interface PatientRecord {
  id: string;
  name: string;
  phone: string;
  preferredLanguage: string;
  createdAt: string;
}

export interface AppointmentRecord {
  id: string;
  patientId: string;
  patientName: string;
  patientPhone: string;
  doctorId: string;
  doctorName: string;
  speciality: string;
  hospitalName: string;
  slotId: string;
  date: string;
  time: string;
  status: "confirmed" | "cancelled" | "rescheduled";
  createdAt: string;
}

export interface ToolEvent {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
}

export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
  language?: string;
  toolEvents?: ToolEvent[];
  emergencyAlert?: {
    triggered: boolean;
    message: string;
  };
  timestamp: string;
}

export interface CareCallDatabaseState {
  hospitals: HospitalRecord[];
  doctors: DoctorRecord[];
  slots: SlotRecord[];
  patients: PatientRecord[];
  appointments: AppointmentRecord[];
}
