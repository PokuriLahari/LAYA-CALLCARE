import test from "node:test";
import assert from "node:assert/strict";
import { HealthcareStore, detectMedicalEmergency } from "./healthcareStore.ts";
import { cleanTextForSpeech, toOpenAiTools } from "./carecallAgent.ts";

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

  // Cancelling frees second slot
  const cancelled = store.cancelAppointment(booked.id);
  assert.equal(cancelled.status, "cancelled");
  assert.ok(store.getAvailableSlots("DR-101").some((s) => s.id === secondSlot.id));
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
