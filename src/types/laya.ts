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
  lat?: number;
  lon?: number;
  distanceKm?: number;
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
  status: "confirmed" | "cancelled" | "rescheduled" | "request";
  bookingType?: "verified_slot" | "phone_confirmation_request";
  sourceUrl?: string | null;
  city?: string;
  hospitalPhone?: string;
  note?: string;
  createdAt: string;
}

export interface LiveHospitalItem {
  id: string;
  name: string;
  city: string;
  area?: string;
  address?: string;
  specialities?: string[];
  distanceText?: string;
  phone?: string;
  sourceUrl: string | null;
  verified: false;
  label: "Live web result";
}

export interface LiveWebHospitalFallback {
  label: "Live web result — please confirm by phone before booking";
  text: string;
  sourceUrl: string | null;
  sources?: string[];
  verified: false;
  hospitals?: LiveHospitalItem[];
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

export type BookingFlowStep = "hospital" | "slot" | "confirm" | "done";

export interface SavedBookingSession {
  step: BookingFlowStep;
  selectedHospitalId: string | null;
  selectedDoctorId: string | null;
  selectedDate: string;
  selectedSlotId: string | null;
  patientName: string;
  languageCode: string;
  messages: ChatTurn[];
  updatedAt: string;
}

export interface SavedConversationState {
  homeMessages: ChatTurn[];
  homeLanguageCode: string;
  bookingSession: SavedBookingSession;
}

export interface CareCallDatabaseState {
  hospitals: HospitalRecord[];
  doctors: DoctorRecord[];
  slots: SlotRecord[];
  patients: PatientRecord[];
  appointments: AppointmentRecord[];
  conversations?: SavedConversationState;
}

