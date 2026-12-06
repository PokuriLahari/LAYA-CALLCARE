import type { AppointmentRecord, SlotRecord } from "../types/laya.ts";
import { isSlotInPastIst, parseSlotTime24h } from "./istTime.ts";

export function normalizePatientKey(name?: string): string {
  const cleaned = (name || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!cleaned || cleaned === "walk-in patient" || cleaned === "walk-in") {
    return "__unnamed__";
  }
  return cleaned;
}

export function findDuplicateAppointment(
  appointments: AppointmentRecord[],
  params: {
    patientName?: string;
    doctorId: string;
    date: string;
    time: string;
  },
): AppointmentRecord | undefined {
  const targetPatient = normalizePatientKey(params.patientName);
  const targetDoctor = params.doctorId.trim().toUpperCase();
  const targetDate = params.date.trim();
  const targetTime = params.time.trim().toUpperCase();

  return appointments.find(
    (appt) =>
      appt.status !== "cancelled" &&
      appt.doctorId.trim().toUpperCase() === targetDoctor &&
      appt.date.trim() === targetDate &&
      appt.time.trim().toUpperCase() === targetTime &&
      normalizePatientKey(appt.patientName) === targetPatient,
  );
}

export function getNearestAlternativeSlots(
  allSlotsForDoctor: SlotRecord[],
  excludedDate: string,
  excludedTime: string,
  limit: number = 3,
  referenceDate: Date = new Date(),
): SlotRecord[] {
  const open = allSlotsForDoctor.filter(
    (s) =>
      s.available &&
      !isSlotInPastIst(s.date, s.time, referenceDate) &&
      !(
        s.date === excludedDate &&
        s.time.trim().toUpperCase() === excludedTime.trim().toUpperCase()
      ),
  );
  const targetMin = parseSlotTime24h(excludedTime)?.totalMinutes ?? 0;
  return open
    .sort((a, b) => {
      const aSameDay = a.date === excludedDate ? 0 : 1;
      const bSameDay = b.date === excludedDate ? 0 : 1;
      if (aSameDay !== bSameDay) return aSameDay - bSameDay;
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      const aMin = parseSlotTime24h(a.time)?.totalMinutes ?? 0;
      const bMin = parseSlotTime24h(b.time)?.totalMinutes ?? 0;
      return Math.abs(aMin - targetMin) - Math.abs(bMin - targetMin);
    })
    .slice(0, limit);
}
