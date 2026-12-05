import type { AppointmentRecord, PatientRecord } from "../types/laya";

export const BOOKING_STORAGE_KEY = "laya_carecall_bookings_v1";

export interface MirroredBookingStorage {
  appointments: AppointmentRecord[];
  patients: PatientRecord[];
  cancelledIds?: string[];
  updatedAt: string;
}

export function isRemovedTestBooking(appt: Pick<AppointmentRecord, "id" | "createdAt">): boolean {
  return appt.id === "APT-1002" && appt.createdAt === "2026-12-03T16:26:17.367Z";
}

/**
 * Parses a YYYY-MM-DD date and optional "HH:MM AM/PM" time into local epoch ms.
 */
export function parseAppointmentTimestamp(dateStr: string, timeStr?: string): number {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!dateMatch) return NaN;
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]) - 1;
  const day = Number(dateMatch[3]);

  let hours = 23;
  let minutes = 59;
  if (timeStr) {
    const timeMatch = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(timeStr.trim());
    if (timeMatch) {
      hours = Number(timeMatch[1]);
      minutes = Number(timeMatch[2]);
      const meridiem = timeMatch[3]?.toUpperCase();
      if (meridiem === "PM" && hours < 12) hours += 12;
      if (meridiem === "AM" && hours === 12) hours = 0;
    }
  }

  return new Date(year, month, day, hours, minutes, 0, 0).getTime();
}

export function isUpcomingAppointment(
  appt: Pick<AppointmentRecord, "date" | "time" | "status">,
  referenceDate: Date = new Date(),
): boolean {
  if (appt.status === "cancelled") return false;
  const todayStr = referenceDate.toISOString().slice(0, 10);
  return appt.date >= todayStr;
}

export function filterUpcomingAppointments(
  appointments: AppointmentRecord[],
  referenceDate: Date = new Date(),
): AppointmentRecord[] {
  return appointments.filter(
    (appt) => !isRemovedTestBooking(appt) && isUpcomingAppointment(appt, referenceDate),
  );
}

export function formatBookingDateHuman(dateIso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso.trim());
  if (!match) return dateIso;
  const dt = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return dt.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function buildBookingConfirmationSpeech(
  appt: Pick<
    AppointmentRecord,
    "hospitalName" | "doctorName" | "date" | "time" | "patientName" | "status"
  >,
  languageCode: string,
): string {
  const readableDate = formatBookingDateHuman(appt.date);
  const action = appt.status === "rescheduled" ? "rescheduled" : "confirmed";

  switch (languageCode.toLowerCase()) {
    case "te":
      return `మీ అపాయింట్‌మెంట్ నిర్ధారించబడింది. ఆసుపత్రి: ${appt.hospitalName}. డాక్టర్: ${appt.doctorName}. తేదీ: ${readableDate}, సమయం: ${appt.time}.`;
    case "hi":
      return `आपका अपॉइंटमेंट पक्का हो गया है। अस्पताल: ${appt.hospitalName}। डॉक्टर: ${appt.doctorName}। तारीख: ${readableDate}, समय: ${appt.time}।`;
    case "ta":
      return `உங்கள் மருத்துவமனை நேரம் உறுதி செய்யப்பட்டது. மருத்துவமனை: ${appt.hospitalName}. மருத்துவர்: ${appt.doctorName}. தேதி: ${readableDate}, நேரம்: ${appt.time}.`;
    case "kn":
      return `ನಿಮ್ಮ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ದೃಢೀಕರಿಸಲಾಗಿದೆ. ಆಸ್ಪತ್ರೆ: ${appt.hospitalName}. ವೈದ್ಯರು: ${appt.doctorName}. ದಿನಾಂಕ: ${readableDate}, ಸಮಯ: ${appt.time}.`;
    case "ml":
      return `നിങ്ങളുടെ അപ്പോയിന്റ്മെന്റ് സ്ഥിരീകരിച്ചു. ആശുപത്രി: ${appt.hospitalName}. ഡോക്ടർ: ${appt.doctorName}. തീയതി: ${readableDate}, സമയം: ${appt.time}.`;
    default:
      return `Your appointment is ${action}. Hospital: ${appt.hospitalName}. Doctor: ${appt.doctorName}. Date: ${readableDate} at ${appt.time}.`;
  }
}

export function loadMirroredBookings(
  storage: Pick<Storage, "getItem"> | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined,
  referenceDate: Date = new Date(),
): MirroredBookingStorage | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(BOOKING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<MirroredBookingStorage>;
    const cancelledIds = Array.isArray(parsed.cancelledIds)
      ? parsed.cancelledIds.filter((id): id is string => typeof id === "string")
      : [];
    const cancelledSet = new Set(cancelledIds.map((id) => id.toUpperCase()));
    const appointments = Array.isArray(parsed.appointments)
      ? filterUpcomingAppointments(parsed.appointments, referenceDate).filter(
          (a) => !cancelledSet.has(a.id.toUpperCase()),
        )
      : [];
    const patients = Array.isArray(parsed.patients) ? parsed.patients : [];
    return {
      appointments,
      patients,
      cancelledIds,
      updatedAt:
        typeof parsed.updatedAt === "string"
          ? parsed.updatedAt
          : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveMirroredBookings(
  appointments: AppointmentRecord[],
  patients: PatientRecord[],
  storage: Pick<Storage, "setItem" | "getItem"> | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined,
  referenceDate: Date = new Date(),
  cancelledIdsOverride?: string[],
): MirroredBookingStorage | null {
  if (!storage) return null;
  let existingCancelled: string[] = [];
  try {
    if ("getItem" in storage && typeof storage.getItem === "function") {
      const prevRaw = storage.getItem(BOOKING_STORAGE_KEY);
      if (prevRaw) {
        const prevParsed = JSON.parse(prevRaw) as Partial<MirroredBookingStorage>;
        if (Array.isArray(prevParsed.cancelledIds)) {
          existingCancelled = prevParsed.cancelledIds.filter(
            (id): id is string => typeof id === "string",
          );
        }
      }
    }
  } catch {
    existingCancelled = [];
  }
  const activeIds = new Set(appointments.map((a) => a.id.toUpperCase()));
  const mergedCancelled = Array.from(
    new Set([...(cancelledIdsOverride ?? existingCancelled)]),
  ).filter((id) => !activeIds.has(id.toUpperCase()));

  const cancelledSet = new Set(mergedCancelled.map((id) => id.toUpperCase()));
  const cleanAppointments = filterUpcomingAppointments(
    appointments,
    referenceDate,
  ).filter((a) => !cancelledSet.has(a.id.toUpperCase()));

  const payload: MirroredBookingStorage = {
    appointments: cleanAppointments,
    patients,
    cancelledIds: mergedCancelled.slice(-50),
    updatedAt: new Date().toISOString(),
  };
  try {
    storage.setItem(BOOKING_STORAGE_KEY, JSON.stringify(payload));
    return payload;
  } catch {
    return null;
  }
}

export function markBookingCancelled(
  appointmentId: string,
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined,
  referenceDate: Date = new Date(),
): void {
  if (!storage) return;
  const targetUpper = appointmentId.trim().toUpperCase();
  const current = loadMirroredBookings(storage, referenceDate);
  const nextCancelled = Array.from(
    new Set([...(current?.cancelledIds || []), appointmentId]),
  );
  const remaining = (current?.appointments || []).filter(
    (a) => a.id.toUpperCase() !== targetUpper,
  );
  saveMirroredBookings(
    remaining,
    current?.patients || [],
    storage,
    referenceDate,
    nextCancelled,
  );
}

export const DIRECTORY_STORAGE_KEY = "laya_carecall_directory_v1";

export interface CachedDirectorySnapshot {
  hospitals: import("../types/laya").HospitalRecord[];
  doctors: import("../types/laya").DoctorRecord[];
  slots: import("../types/laya").SlotRecord[];
}

export function saveCachedDirectory(
  directory: CachedDirectorySnapshot,
  storage: Pick<Storage, "setItem"> | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined,
): void {
  if (!storage) return;
  try {
    storage.setItem(DIRECTORY_STORAGE_KEY, JSON.stringify(directory));
  } catch {
    // ignore storage quota errors
  }
}

export function loadCachedDirectory(
  storage: Pick<Storage, "getItem"> | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined,
): CachedDirectorySnapshot | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(DIRECTORY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedDirectorySnapshot>;
    if (!Array.isArray(parsed.hospitals) || !Array.isArray(parsed.doctors)) {
      return null;
    }
    return {
      hospitals: parsed.hospitals,
      doctors: parsed.doctors,
      slots: Array.isArray(parsed.slots) ? parsed.slots : [],
    };
  } catch {
    return null;
  }
}

export const HOME_CHAT_STORAGE_KEY = "laya_carecall_home_chat_v1";
export const BOOKING_SESSION_STORAGE_KEY = "laya_carecall_booking_session_v1";

export function createEmptyBookingSession(
  languageCode: string = "en",
): import("../types/laya").SavedBookingSession {
  return {
    step: "hospital",
    selectedHospitalId: null,
    selectedDoctorId: null,
    selectedDate: "",
    selectedSlotId: null,
    patientName: "",
    languageCode,
    messages: [],
    updatedAt: "",
  };
}

export function loadHomeChatHistory(
  storage: Pick<Storage, "getItem"> | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined,
): { messages: import("../types/laya").ChatTurn[]; languageCode: string } {
  if (!storage) return { messages: [], languageCode: "te" };
  try {
    const raw = storage.getItem(HOME_CHAT_STORAGE_KEY);
    if (!raw) return { messages: [], languageCode: "te" };
    const parsed = JSON.parse(raw) as {
      messages?: import("../types/laya").ChatTurn[];
      languageCode?: string;
    };
    return {
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      languageCode:
        typeof parsed.languageCode === "string" ? parsed.languageCode : "te",
    };
  } catch {
    return { messages: [], languageCode: "te" };
  }
}

export function saveHomeChatHistory(
  messages: import("../types/laya").ChatTurn[],
  languageCode: string,
  storage: Pick<Storage, "setItem"> | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined,
): void {
  if (!storage) return;
  try {
    storage.setItem(
      HOME_CHAT_STORAGE_KEY,
      JSON.stringify({
        messages: messages.slice(-60),
        languageCode,
        updatedAt: new Date().toISOString(),
      }),
    );
  } catch {
    // ignore quota errors
  }
}

export function loadBookingSession(
  storage: Pick<Storage, "getItem"> | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined,
): import("../types/laya").SavedBookingSession | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(BOOKING_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<
      import("../types/laya").SavedBookingSession
    >;
    const step =
      parsed.step === "hospital" ||
      parsed.step === "slot" ||
      parsed.step === "confirm" ||
      parsed.step === "done"
        ? parsed.step
        : "hospital";
    return {
      step,
      selectedHospitalId: parsed.selectedHospitalId ?? null,
      selectedDoctorId: parsed.selectedDoctorId ?? null,
      selectedDate:
        typeof parsed.selectedDate === "string" ? parsed.selectedDate : "",
      selectedSlotId: parsed.selectedSlotId ?? null,
      patientName:
        typeof parsed.patientName === "string" ? parsed.patientName : "",
      languageCode:
        typeof parsed.languageCode === "string" ? parsed.languageCode : "en",
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      updatedAt:
        typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    };
  } catch {
    return null;
  }
}

export function saveBookingSession(
  session: import("../types/laya").SavedBookingSession,
  storage: Pick<Storage, "setItem"> | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined,
): void {
  if (!storage) return;
  try {
    storage.setItem(
      BOOKING_SESSION_STORAGE_KEY,
      JSON.stringify({
        ...session,
        messages: session.messages.slice(-60),
        updatedAt: new Date().toISOString(),
      }),
    );
  } catch {
    // ignore quota errors
  }
}

export function buildApiHistory(
  turns: import("../types/laya").ChatTurn[],
  limit = 10,
): Array<{ role: "user" | "assistant"; text: string }> {
  return turns.slice(-limit).map((t) => ({
    role: t.role,
    text: t.text,
  }));
}


