import test from "node:test";
import assert from "node:assert/strict";
import {
  BOOKING_STORAGE_KEY,
  buildApiHistory,
  buildBookingConfirmationSpeech,
  createEmptyBookingSession,
  filterUpcomingAppointments,
  formatBookingDateHuman,
  isUpcomingAppointment,
  loadBookingSession,
  loadHomeChatHistory,
  loadMirroredBookings,
  saveBookingSession,
  saveHomeChatHistory,
  saveMirroredBookings,
} from "./bookingPersistence.ts";
import type { AppointmentRecord, ChatTurn, PatientRecord } from "../types/laya.ts";

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

const SAMPLE_PATIENT: PatientRecord = {
  id: "PAT-TEST-1",
  name: "Sita Ramayya",
  phone: "+91 90000 11223",
  preferredLanguage: "Telugu",
  createdAt: "2026-11-20T09:00:00.000Z",
};

const PAST_APT: AppointmentRecord = {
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
};

const FUTURE_APT: AppointmentRecord = {
  id: "APT-1002",
  patientId: "PAT-TEST-1",
  patientName: "Sita Ramayya",
  patientPhone: "+91 90000 11223",
  doctorId: "DR-101",
  doctorName: "Dr. Kavitha Rao",
  speciality: "Cardiology",
  hospitalName: "Care Heart & Super Speciality Hospital",
  slotId: "SLOT-101-1",
  date: "2026-12-04",
  time: "09:30 AM",
  status: "confirmed",
  createdAt: "2026-12-03T10:00:00.000Z",
};

const CANCELLED_FUTURE_APT: AppointmentRecord = {
  ...FUTURE_APT,
  id: "APT-1003",
  status: "cancelled",
};

test("isUpcomingAppointment and filterUpcomingAppointments reject past and cancelled bookings", () => {
  const ref = new Date(2026, 11, 3, 12, 0, 0); // 2026-12-03 12:00 PM
  assert.equal(isUpcomingAppointment(PAST_APT, ref), false);
  assert.equal(isUpcomingAppointment(CANCELLED_FUTURE_APT, ref), false);
  assert.equal(isUpcomingAppointment(FUTURE_APT, ref), true);

  const filtered = filterUpcomingAppointments(
    [PAST_APT, FUTURE_APT, CANCELLED_FUTURE_APT],
    ref,
  );
  assert.deepEqual(
    filtered.map((a) => a.id),
    ["APT-1002"],
  );
});

test("saveMirroredBookings and loadMirroredBookings persist upcoming bookings and drop stale ones", () => {
  const ref = new Date(2026, 11, 3, 12, 0, 0);
  const storage = makeMemoryStorage();

  saveMirroredBookings([PAST_APT, FUTURE_APT], [SAMPLE_PATIENT], storage, ref);
  assert.ok(storage.getItem(BOOKING_STORAGE_KEY));

  const loaded = loadMirroredBookings(storage, ref);
  assert.ok(loaded);
  assert.equal(loaded.appointments.length, 1);
  assert.equal(loaded.appointments[0].id, "APT-1002");
  assert.equal(loaded.patients.length, 1);
});

test("buildBookingConfirmationSpeech includes hospital, doctor, date, and time", () => {
  const enSpeech = buildBookingConfirmationSpeech(FUTURE_APT, "en");
  assert.ok(enSpeech.includes(FUTURE_APT.hospitalName));
  assert.ok(enSpeech.includes(FUTURE_APT.doctorName));
  assert.ok(enSpeech.includes(formatBookingDateHuman(FUTURE_APT.date)));
  assert.ok(enSpeech.includes(FUTURE_APT.time));

  const teSpeech = buildBookingConfirmationSpeech(FUTURE_APT, "te");
  assert.ok(teSpeech.includes(FUTURE_APT.hospitalName));
  assert.ok(teSpeech.includes(FUTURE_APT.doctorName));
  assert.ok(teSpeech.includes(FUTURE_APT.time));
});

test("saveHomeChatHistory and loadHomeChatHistory persist chat turns and language across reloads", () => {
  const storage = makeMemoryStorage();
  const turns: ChatTurn[] = [
    { role: "user", text: "Show heart hospitals in Hyderabad", timestamp: "2026-12-04T10:00:00.000Z" },
    { role: "assistant", text: "Here are verified heart hospitals in Hyderabad.", timestamp: "2026-12-04T10:00:02.000Z" },
  ];
  saveHomeChatHistory(turns, "en", storage);
  const loaded = loadHomeChatHistory(storage);
  assert.equal(loaded.languageCode, "en");
  assert.equal(loaded.messages.length, 2);
  assert.equal(loaded.messages[0].text, "Show heart hospitals in Hyderabad");

  const apiHistory = buildApiHistory(loaded.messages, 10);
  assert.deepEqual(apiHistory, [
    { role: "user", text: "Show heart hospitals in Hyderabad" },
    { role: "assistant", text: "Here are verified heart hospitals in Hyderabad." },
  ]);
});

test("saveBookingSession and loadBookingSession persist step, selections, patientName, and messages", () => {
  const storage = makeMemoryStorage();
  const base = createEmptyBookingSession("en");
  saveBookingSession(
    {
      ...base,
      step: "slot",
      selectedHospitalId: "HOSP-02",
      selectedDoctorId: "DR-102",
      selectedDate: "2026-12-04",
      patientName: "Venkatesh Rao",
      messages: [
        { role: "user", text: "I want Apollo Jubilee Heart Centre", timestamp: "2026-12-04T10:01:00.000Z" },
      ],
    },
    storage,
  );
  const loaded = loadBookingSession(storage);
  assert.ok(loaded);
  assert.equal(loaded.step, "slot");
  assert.equal(loaded.selectedHospitalId, "HOSP-02");
  assert.equal(loaded.selectedDoctorId, "DR-102");
  assert.equal(loaded.patientName, "Venkatesh Rao");
  assert.equal(loaded.messages.length, 1);
});
