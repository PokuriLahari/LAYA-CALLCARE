import test from "node:test";
import assert from "node:assert/strict";
import {
  buildBookingReadbackSpeech,
  buildLiveRequestReadbackSpeech,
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
import { isUpcomingAppointment } from "./bookingPersistence.ts";
import {
  normalizeHospitalSearchResponse,
  resolveKnownLocationCenter,
} from "./locationSearch.ts";
import { getIstDateOffset, parseRequestedDateAndPeriodIst } from "./istTime.ts";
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
  const tomorrowIso = getIstDateOffset(1);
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
    "rateLimited",
    "liveSearchUnavailable",
    "duplicateBooking",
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
    classifyApiFailure(new Error("429 rate limit"), "assistantFailed", true, 429),
    "rateLimited",
  );
  assert.equal(
    classifyApiFailure(
      new Error("duplicate"),
      "bookingSaveFailed",
      true,
      409,
      "DUPLICATE_BOOKING",
    ),
    "duplicateBooking",
  );
  assert.equal(
    classifyApiFailure(new Error("server down"), "assistantFailed", true, 500),
    "assistantFailed",
  );
});

test("parseRequestedDateAndPeriodIst resolves today, tomorrow, day after tomorrow, and weekdays strictly in IST", () => {
  // 2026-12-06T20:00:00Z === 2026-12-07 01:30 AM IST (Monday in IST, even though Sunday in UTC)
  const istMondayRef = new Date("2026-12-06T20:00:00.000Z");
  assert.equal(parseRequestedDateAndPeriodIst("today morning", istMondayRef).date, "2026-12-07");
  assert.equal(parseRequestedDateAndPeriodIst("today morning", istMondayRef).period, "Morning");
  assert.equal(parseRequestedDateAndPeriodIst("రేపు సాయంత్రం", istMondayRef).date, "2026-12-08");
  assert.equal(parseRequestedDateAndPeriodIst("రేపు సాయంత్రం", istMondayRef).period, "Evening");
  assert.equal(parseRequestedDateAndPeriodIst("परसों", istMondayRef).date, "2026-12-09");
  assert.equal(parseRequestedDateAndPeriodIst("Wednesday", istMondayRef).date, "2026-12-09");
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

test("buildLiveRequestReadbackSpeech and isUpcomingAppointment handle phone_confirmation_request records cleanly", () => {
  const speechEn = buildLiveRequestReadbackSpeech(
    { hospitalName: "Sankara Eye Hospital", city: "Bengaluru" },
    "en",
  );
  assert.ok(speechEn.includes("Sankara Eye Hospital"));
  assert.ok(speechEn.includes("confirm by phone"));

  assert.equal(
    isUpcomingAppointment({
      date: "",
      time: "To be confirmed by phone",
      status: "request",
      bookingType: "phone_confirmation_request",
    }),
    true,
  );
});

test("resolveKnownLocationCenter and normalizeHospitalSearchResponse keep verified and live results separated cleanly", () => {
  const vjwCenter = resolveKnownLocationCenter("Vijayawada");
  assert.equal(vjwCenter?.city, "Vijayawada");

  const normalized = normalizeHospitalSearchResponse(
    {
      hospitals: [
        {
          id: "HOSP-06",
          name: "Ramesh Cardiac & Multispeciality Hospital",
          city: "Vijayawada",
          area: "MG Road",
          address: "MG Road, Vijayawada",
          lat: 16.5062,
          lon: 80.648,
          phone: "+91 866 247 2000",
          specialities: ["Cardiology"],
          languages: ["Telugu", "English"],
          appointmentInfo: "OPD desk",
          website: "https://rameshhospitals.com",
          source: "directory",
        },
      ],
      liveHospitals: [
        {
          id: "LIVE-1",
          name: "Vasan Eye Care",
          city: "Vijayawada",
          area: "Benz Circle",
          specialities: ["Ophthalmology"],
          sourceUrl: "https://example.org/vasan",
          verified: false,
          label: "Live web result",
        },
      ],
      liveWebStatus: "ok",
    },
    "Vijayawada",
    vjwCenter,
    null,
    "Live web search is not available right now.",
  );

  assert.equal(normalized.cityFilter, "Vijayawada");
  assert.equal(normalized.liveStatus, "ok");
  assert.equal(normalized.liveHospitals.length, 1);
  assert.equal(normalized.liveHospitals[0].phone, undefined);
});




