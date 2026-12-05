import test from "node:test";
import assert from "node:assert/strict";
import {
  buildBookingReadbackSpeech,
  classifyApiFailure,
  detectConfirmationIntent,
  filterAndSortHospitals,
  getElderlyCopy,
  getPlainLanguageError,
  isNetworkOrOfflineError,
  matchHospitalFromVoice,
  matchSlotFromVoice,
  simplifySpeciality,
  type ElderlyErrorKind,
} from "./elderlyFlow.ts";
import { HealthcareStore } from "../server/healthcareStore.ts";

test("getElderlyCopy provides localized confirmation questions in Telugu, Hindi, and English", () => {
  assert.equal(
    getElderlyCopy("en").confirmQuestion,
    "Shall I confirm this booking?",
  );
  assert.equal(
    getElderlyCopy("te").confirmQuestion,
    "నేను ఈ బుకింగ్‌ను నిర్ధారించనా?",
  );
  assert.equal(
    getElderlyCopy("hi").confirmQuestion,
    "क्या मैं यह बुकिंग पक्की कर दूँ?",
  );
});

test("simplifySpeciality translates medical jargon into plain language", () => {
  assert.equal(simplifySpeciality("Cardiology", "en"), "Heart Care");
  assert.equal(simplifySpeciality("Ophthalmology", "en"), "Eye Care");
  assert.equal(simplifySpeciality("Cardiology", "te"), "గుండె వైద్యం");
  assert.equal(simplifySpeciality("Cardiology", "hi"), "दिल की देखभाल");
});

test("buildBookingReadbackSpeech reads back hospital, doctor, date, time, and asks Shall I confirm this booking?", () => {
  const en = buildBookingReadbackSpeech(
    {
      hospitalName: "Care Heart & Super Speciality Hospital",
      doctorName: "Dr. Kavitha Rao",
      date: "2026-12-04",
      time: "09:30 AM",
    },
    "en",
  );
  assert.ok(en.includes("Care Heart & Super Speciality Hospital"));
  assert.ok(en.includes("Dr. Kavitha Rao"));
  assert.ok(en.includes("09:30 AM"));
  assert.ok(en.includes("Shall I confirm this booking?"));

  const te = buildBookingReadbackSpeech(
    {
      hospitalName: "Care Heart & Super Speciality Hospital",
      doctorName: "Dr. Kavitha Rao",
      date: "2026-12-04",
      time: "09:30 AM",
    },
    "te",
  );
  assert.ok(te.includes("నేను ఈ బుకింగ్‌ను నిర్ధారించనా?"));

  const hi = buildBookingReadbackSpeech(
    {
      hospitalName: "Care Heart & Super Speciality Hospital",
      doctorName: "Dr. Kavitha Rao",
      date: "2026-12-04",
      time: "09:30 AM",
    },
    "hi",
  );
  assert.ok(hi.includes("क्या मैं यह बुकिंग पक्की कर दूँ?"));
});

test("matchHospitalFromVoice and matchSlotFromVoice resolve spoken hospital and time selections", () => {
  const store = new HealthcareStore(null);
  const { hospitals, doctors } = store.getState();

  const matchCare = matchHospitalFromVoice(
    "I want Care Heart hospital",
    hospitals,
    doctors,
  );
  assert.equal(matchCare?.hospital.id, "HOSP-01");
  assert.equal(matchCare?.doctor.id, "DR-101");

  const matchTeluguDoctor = matchHospitalFromVoice(
    "డాక్టర్ కవిత రావు",
    hospitals,
    doctors,
  );
  assert.equal(matchTeluguDoctor?.doctor.id, "DR-101");

  const dr101Slots = store.getAvailableSlots("DR-101");
  const eveningSlot = matchSlotFromVoice("evening 5:15", dr101Slots);
  assert.equal(eveningSlot?.time, "05:15 PM");
  const tomorrowIso = (() => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  })();
  assert.equal(eveningSlot?.date, tomorrowIso);

  const morningSlotTe = matchSlotFromVoice("రేపు ఉదయం", dr101Slots);
  assert.equal(morningSlotTe?.period, "Morning");
  assert.equal(morningSlotTe?.date, tomorrowIso);
});

test("detectConfirmationIntent recognizes Yes and No in English, Telugu, and Hindi", () => {
  assert.equal(detectConfirmationIntent("Yes please confirm"), "yes");
  assert.equal(detectConfirmationIntent("అవును బుక్ చేయండి"), "yes");
  assert.equal(detectConfirmationIntent("हाँ पक्का कर दो"), "yes");

  assert.equal(detectConfirmationIntent("No, change time"), "no");
  assert.equal(detectConfirmationIntent("వద్దు సమయం మార్చండి"), "no");
  assert.equal(detectConfirmationIntent("नहीं समय बदलें"), "no");
});

test("plain-language failure messages have zero codes/jargon and cover Telugu, Hindi, and English", () => {
  const kinds: ElderlyErrorKind[] = [
    "micUnavailable",
    "voiceUnclear",
    "noInternet",
    "assistantFailed",
    "slotsLoadFailed",
    "bookingSaveFailed",
    "slotTaken",
    "rescheduleFailed",
    "cancelFailed",
  ];

  for (const lang of ["en", "te", "hi"] as const) {
    for (const kind of kinds) {
      const msg = getPlainLanguageError(kind, lang);
      assert.ok(msg.length > 15, `Message too short for ${lang}.${kind}`);
      assert.equal(
        /\b(http|404|500|429|api|json|exception|error)\b/i.test(msg),
        false,
        `Jargon or error code leaked in ${lang}.${kind}: ${msg}`,
      );
    }
  }
});

test("isNetworkOrOfflineError and classifyApiFailure distinguish offline, 409 conflict, and API failures", () => {
  assert.equal(isNetworkOrOfflineError(new Error("anything"), false), true);
  assert.equal(isNetworkOrOfflineError(new TypeError("Failed to fetch"), true), true);
  assert.equal(isNetworkOrOfflineError(new Error("HTTP 500"), true), false);

  assert.equal(
    classifyApiFailure(new TypeError("Failed to fetch"), "assistantFailed", true),
    "noInternet",
  );
  assert.equal(
    classifyApiFailure(new Error("boom"), "assistantFailed", false),
    "noInternet",
  );
  assert.equal(
    classifyApiFailure(new Error("conflict"), "bookingSaveFailed", true, 409),
    "slotTaken",
  );
  assert.equal(
    classifyApiFailure(new Error("server down"), "assistantFailed", true, 500),
    "assistantFailed",
  );
});

test("filterAndSortHospitals shows all cities by default, filters cleanly by city, and sorts only when location is set", () => {
  const store = new HealthcareStore(null);
  const hospitals = store.getState().hospitals;

  const allDefault = filterAndSortHospitals(hospitals, { selectedCity: "All" });
  assert.equal(allDefault.length, 7);
  assert.equal(new Set(allDefault.map((h) => h.city)).size, 5);
  assert.equal(allDefault[0].distanceKm, undefined);

  const chennaiOnly = filterAndSortHospitals(hospitals, { selectedCity: "Chennai" });
  assert.equal(chennaiOnly.length, 1);
  assert.equal(chennaiOnly[0].city, "Chennai");

  const nearBengaluru = filterAndSortHospitals(hospitals, {
    selectedCity: "All",
    userLocation: { lat: 12.9716, lon: 77.5946, label: "Bengaluru" },
  });
  assert.equal(nearBengaluru[0].city, "Bengaluru");
  assert.ok(typeof nearBengaluru[0].distanceKm === "number");
});


