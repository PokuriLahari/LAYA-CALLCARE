import type { DoctorRecord, HospitalRecord, SlotRecord, ToolEvent } from "../types/laya.ts";
import { isUpcomingAppointment } from "../utils/bookingPersistence.ts";
import { matchSlotFromVoice } from "../utils/elderlyFlow.ts";
import { queryOlostepFallback } from "./carecallAgent.ts";
import type { HealthcareStore } from "./healthcareStore.ts";

export interface LocalTurnInput {
  message: string;
  languageCode: string;
  languageName: string;
  history: Array<{ role: "user" | "assistant"; text: string }>;
}

export interface LocalTurnCallbacks {
  onDelta?: (textDelta: string) => void;
  onTools?: (toolEvents: ToolEvent[]) => void;
}

export interface LocalTurnOutput {
  reply: string;
  toolEvents: ToolEvent[];
  emergencyAlert: {
    triggered: boolean;
    message?: string;
  };
}

export function stripThinkTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

export function createThinkTagStreamFilter(): (chunk: string) => string {
  let inThink = false;
  let carry = "";

  return (chunk: string): string => {
    let input = carry + chunk;
    carry = "";
    let out = "";

    while (input.length > 0) {
      if (inThink) {
        const closeIdx = input.toLowerCase().indexOf("</think>");
        if (closeIdx === -1) {
          // Keep tail in case `</think>` spans chunks
          if (input.length > 8) {
            carry = input.slice(-8);
          } else {
            carry = input;
          }
          break;
        }
        inThink = false;
        input = input.slice(closeIdx + 8);
      } else {
        const openIdx = input.toLowerCase().indexOf("<think>");
        if (openIdx === -1) {
          const lastLt = input.lastIndexOf("<");
          if (lastLt !== -1 && input.length - lastLt < 7 && "<think>".startsWith(input.slice(lastLt).toLowerCase())) {
            out += input.slice(0, lastLt);
            carry = input.slice(lastLt);
          } else {
            out += input;
          }
          break;
        }
        out += input.slice(0, openIdx);
        inThink = true;
        input = input.slice(openIdx + 7);
      }
    }

    return out;
  };
}

export function detectLocation(text: string): string {
  const lower = text.toLowerCase();
  if (/hyderabad|హైదరాబాద్|हैदराबाद/.test(lower)) return "Hyderabad";
  if (/banjara|బంజారా|बंजारा/.test(lower)) return "Banjara Hills";
  if (/jubilee|జూబ్లీ|जुबली/.test(lower)) return "Jubilee Hills";
  if (/somajiguda|సోమాజిగూడ/.test(lower)) return "Somajiguda";
  if (/bengaluru|bangalore|బెంగళూరు|बेंगलुरु/.test(lower)) return "Bengaluru";
  if (/chennai|చెన్నై|चेन्नई/.test(lower)) return "Chennai";
  if (/vijayawada|విజయవాడ|विजयवाड़ा/.test(lower)) return "Vijayawada";
  if (/delhi|ఢిల్లీ|दिल्ली/.test(lower)) return "Delhi";
  const inCityMatch = text.match(
    /\b(?:in|at|near)\s+([A-Z][a-zA-Z]{2,}(?:\s+[A-Z][a-zA-Z]{2,})?)/,
  );
  if (inCityMatch) {
    const candidate = inCityMatch[1].trim();
    if (!/^(Cardiology|Orthopedics|Ophthalmology|Neurology|Pulmonology|General|English|Telugu|Hindi|Tamil|Kannada|Malayalam)$/i.test(candidate)) {
      return candidate;
    }
  }
  return "";
}

export function detectSpeciality(text: string): string {
  const lower = text.toLowerCase();
  if (/cardio|heart|గుండె|दिल|हृदय|இதய|ಹೃದಯ/.test(lower)) return "Cardiology";
  if (/ophthal|eye|కంటి|కళ్ళ|आंख|आँख|கண்|ಕಣ್ಣು/.test(lower)) return "Ophthalmology";
  if (/ortho|bone|joint|knee|ఎముక|హड्डी|हड्डी|எலும்பு/.test(lower)) return "Orthopedics";
  if (/neuro|brain|nerve|మెదడు|दिमाग/.test(lower)) return "Neurology";
  if (/pulmo|lung|breath|ఊపిరి|फेफड़े/.test(lower)) return "Pulmonology";
  if (/general|fever|checkup|సాధారణ|सामान्य/.test(lower)) return "General Medicine";
  return "";
}

export function findMentionedDoctor(store: HealthcareStore, text: string) {
  const lower = text.toLowerCase();
  const idMatch = lower.match(/\bdr-\d+\b/i);
  const docs = store.getState().doctors;
  if (idMatch) {
    const byId = docs.find((d) => d.id.toLowerCase() === idMatch[0].toLowerCase());
    if (byId) return byId;
  }
  if (/kavitha|కవిత|कविता/.test(lower)) return docs.find((d) => d.id === "DR-101");
  if (/srinivasulu|శ్రీనివాసులు|श्रीनिवास/.test(lower)) return docs.find((d) => d.id === "DR-102");
  if (/ananya|అనన్య|अनन्या/.test(lower)) return docs.find((d) => d.id === "DR-103");
  if (/rajeshwar|రాజేశ్వర్/.test(lower)) return docs.find((d) => d.id === "DR-104");
  if (/meenakshi|మీనాక్షి|मीनाक्षी/.test(lower)) return docs.find((d) => d.id === "DR-105");
  if (/harishankar|హరిశంకర్/.test(lower)) return docs.find((d) => d.id === "DR-106");
  if (/lakshmi narayana|లక్ష్మీ నారాయణ/.test(lower)) return docs.find((d) => d.id === "DR-107");
  if (/farhan|ఫర్హాన్|फरहान/.test(lower)) return docs.find((d) => d.id === "DR-108");
  return undefined;
}

export function findMentionedHospital(store: HealthcareStore, text: string) {
  const lower = text.toLowerCase();
  const hospitals = store.getState().hospitals;
  return hospitals.find(
    (h) =>
      lower.includes(h.name.toLowerCase()) ||
      (h.id === "HOSP-01" && /care\s*heart|banjara|కేర్|బంజారా|केयर|बंजारा/.test(lower)) ||
      (h.id === "HOSP-02" && /apollo|jubilee|అపోలో|జూబ్లీ|अपोलो|जुबली/.test(lower)) ||
      (h.id === "HOSP-03" && /yashoda|somajiguda|యశోద|సోమాజిగూడ|यशोदा/.test(lower)) ||
      (h.id === "HOSP-04" && /manipal|మణిపాల్|मणिपाल/.test(lower)) ||
      (h.id === "HOSP-05" && /miot|మియోట్/.test(lower)) ||
      (h.id === "HOSP-06" && /ramesh|రమేష్|रमेश/.test(lower)) ||
      (h.id === "HOSP-07" && /max\s*heart|saket|మాక్స్|मैक्स/.test(lower)),
  );
}

export function extractPatientName(text: string): string {
  const match = text.match(
    /(?:my name is|patient name is|patient is|i am|this is|book for|appointment for)\s+([A-Z][a-zA-Z]{1,20}(?:\s+[A-Z][a-zA-Z]{1,20})?)/,
  );
  if (!match) return "";
  const candidate = match[1].trim();
  if (
    /^(Cardiology|General|Hospital|Doctor|Hyderabad|Bengaluru|Chennai|Delhi|Vijayawada|Apollo|Care|Yashoda|Manipal|Tomorrow|Morning|Evening|Afternoon)$/i.test(
      candidate,
    )
  ) {
    return "";
  }
  return candidate;
}

export interface ConversationMemory {
  location: string;
  speciality: string;
  hospital?: HospitalRecord;
  doctor?: DoctorRecord;
  patientName: string;
}

export function extractConversationMemory(
  store: HealthcareStore,
  message: string,
  history: Array<{ role: "user" | "assistant"; text: string }>,
): ConversationMemory {
  const sequence = [...history.map((h) => h.text), message];
  let location = "";
  let speciality = "";
  let hospital: HospitalRecord | undefined;
  let doctor: DoctorRecord | undefined;
  let patientName = "";

  for (let i = sequence.length - 1; i >= 0; i -= 1) {
    const chunk = sequence[i];
    if (!chunk) continue;
    if (!hospital) hospital = findMentionedHospital(store, chunk);
    if (!doctor) doctor = findMentionedDoctor(store, chunk);
    if (!speciality) speciality = detectSpeciality(chunk);
    if (!location) location = detectLocation(chunk);
    if (!patientName) patientName = extractPatientName(chunk);
  }

  if (!hospital && doctor) {
    hospital = store.getState().hospitals.find((h) => h.id === doctor!.hospitalId);
  }
  if (!location && hospital) {
    location = hospital.city;
  }

  return { location, speciality, hospital, doctor, patientName };
}

function localizedText(
  langCode: string,
  variants: { en: string; te?: string; hi?: string; ta?: string; kn?: string; ml?: string },
): string {
  if (langCode === "te" && variants.te) return variants.te;
  if (langCode === "hi" && variants.hi) return variants.hi;
  if (langCode === "ta" && variants.ta) return variants.ta;
  if (langCode === "kn" && variants.kn) return variants.kn;
  if (langCode === "ml" && variants.ml) return variants.ml;
  return variants.en;
}

function emitStreamedReply(reply: string, onDelta?: (delta: string) => void) {
  if (!onDelta) return;
  const words = reply.split(/(\s+)/);
  let buf = "";
  for (const w of words) {
    buf += w;
    if (buf.length >= 18) {
      onDelta(buf);
      buf = "";
    }
  }
  if (buf) onDelta(buf);
}

export async function runLocalFreeTierCareCallTurn(
  store: HealthcareStore,
  input: LocalTurnInput,
  callbacks?: LocalTurnCallbacks,
): Promise<LocalTurnOutput> {
  const msg = input.message.trim();
  const lower = msg.toLowerCase();
  const langCode = (input.languageCode || "en").toLowerCase();
  const combinedHistory = input.history.map((h) => h.text).join("\n");
  const toolEvents: ToolEvent[] = [];

  const finish = (reply: string): LocalTurnOutput => {
    if (toolEvents.length > 0) {
      callbacks?.onTools?.([...toolEvents]);
    }
    emitStreamedReply(reply, callbacks?.onDelta);
    return {
      reply,
      toolEvents,
      emergencyAlert: { triggered: false },
    };
  };

  const activeAppointments = store
    .getState()
    .appointments.filter((a) => isUpcomingAppointment(a));

  // 1. Explicit cancellation flow
  const aptMatchesInHistory = [...combinedHistory.matchAll(/\bAPT-\d+\b/gi)];
  const aptMatch =
    msg.match(/\bAPT-\d+\b/i) ||
    (aptMatchesInHistory.length > 0
      ? aptMatchesInHistory[aptMatchesInHistory.length - 1]
      : null);
  const wantsCancel = /cancel|రద్దు|कैंसल|रद्द/.test(lower);
  const hasConfirmWord = /\b(yes|confirm|proceed|sure|ok|book it|do it)\b|అవును|నిర్ధారించ|కన్ఫర్మ్|हाँ|जी|कन्फर्म/.test(
    lower,
  );

  if (wantsCancel && activeAppointments.length > 0) {
    const targetApt =
      (aptMatch &&
        activeAppointments.find(
          (a) => a.id.toUpperCase() === aptMatch[0].toUpperCase(),
        )) ||
      activeAppointments[0];

    if (hasConfirmWord) {
      const cancelled = store.cancelAppointment(targetApt.id);
      toolEvents.push({
        name: "cancel_appointment",
        args: { appointment_id: targetApt.id },
        result: { appointment: cancelled },
      });
      return finish(
        localizedText(langCode, {
          te: `${cancelled.doctorName} వద్ద ఉన్న మీ ${cancelled.date} ${cancelled.time} అపాయింట్‌మెంట్ రద్దు చేయబడింది. మీరు మరొక సమయం చూడాలనుకుంటున్నారా?`,
          hi: `${cancelled.doctorName} के साथ ${cancelled.date} को ${cancelled.time} का आपका अपॉइंटमेंट रद्द कर दिया गया है। क्या आप कोई नया समय देखना चाहेंगे?`,
          en: `Your appointment with ${cancelled.doctorName} on ${cancelled.date} at ${cancelled.time} has been cancelled. Would you like to check a new time instead?`,
        }),
      );
    }

    return finish(
      localizedText(langCode, {
        te: `${targetApt.doctorName} వద్ద ${targetApt.date} ${targetApt.time} అపాయింట్‌మెంట్‌ను రద్దు చేయమంటారా? దయచేసి నిర్ధారించండి.`,
        hi: `क्या आप ${targetApt.doctorName} के साथ ${targetApt.date} को ${targetApt.time} का अपॉइंटमेंट रद्द करना चाहते हैं? कृपया पुष्टि करें।`,
        en: `Would you like me to cancel your appointment with ${targetApt.doctorName} on ${targetApt.date} at ${targetApt.time}? Please say yes to confirm.`,
      }),
    );
  }

  // 2. Upcoming appointments lookup
  if (
    /upcoming|my appointment|appointments|आने वाली|अपॉइंटमेंट दिखा|నా అపాయింట్/.test(
      lower,
    ) &&
    !/book|find|search|hospital|doctor|slot|reschedule/.test(lower)
  ) {
    if (activeAppointments.length === 0) {
      return finish(
        localizedText(langCode, {
          te: "ప్రస్తుతం మీకు రాబోయే అపాయింట్‌మెంట్‌లు లేవు. ఏ డాక్టర్ లేదా ఆసుపత్రిలో అపాయింట్‌మెంట్ బుక్ చేయమంటారు?",
          hi: "अभी आपका कोई आने वाला अपॉइंटमेंट नहीं है। आप किस डॉक्टर या अस्पताल में अपॉइंटमेंट बुक करना चाहेंगे?",
          en: "You have no upcoming appointments right now. Which doctor or hospital would you like to book with?",
        }),
      );
    }
    const next = activeAppointments[0];
    return finish(
      localizedText(langCode, {
        te: `మీకు ${next.hospitalName} లో ${next.doctorName} వద్ద ${next.date} న ${next.time} కు అపాయింట్‌మెంట్ ఉంది. దీనిని మార్చాలా లేక కొత్త అపాయింట్‌మెంట్ కావాలా?`,
        hi: `आपका ${next.hospitalName} में ${next.doctorName} के साथ ${next.date} को ${next.time} बजे अपॉइंटमेंट है। क्या आप इसे बदलना चाहेंगे या नया अपॉइंटमेंट बुक करें?`,
        en: `You have an upcoming appointment with ${next.doctorName} at ${next.hospitalName} on ${next.date} at ${next.time}. Would you like to reschedule it or book a new visit?`,
      }),
    );
  }

  const memory = extractConversationMemory(store, msg, input.history);
  const currentHospital = findMentionedHospital(store, msg) || memory.hospital;
  const currentDoctor =
    findMentionedDoctor(store, msg) ||
    memory.doctor ||
    (currentHospital
      ? store.getState().doctors.find((d) => d.hospitalId === currentHospital.id)
      : undefined);

  // 3. Booking / Rescheduling a specific SLOT-... or natural time expression when doctor/hospital is known
  const slotMatchesInHistory = [...combinedHistory.matchAll(/\bSLOT-[\w-]+\b/gi)];
  const explicitSlotToken =
    msg.match(/\bSLOT-[\w-]+\b/i)?.[0] ||
    (hasConfirmWord && slotMatchesInHistory.length > 0
      ? slotMatchesInHistory[slotMatchesInHistory.length - 1][0]
      : null);

  let matchedSlot: SlotRecord | null = null;
  if (explicitSlotToken) {
    matchedSlot =
      store
        .getState()
        .slots.find((s) => s.id.toUpperCase() === explicitSlotToken.toUpperCase()) ||
      null;
  } else if (currentDoctor) {
    const docSlots = store.getAvailableSlots(currentDoctor.id);
    const hasTimeCue =
      /\b\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b|morning|evening|afternoon|ఉదయం|సాయంత్రం|सुबह|शाम/i.test(
        lower,
      );
    if (hasTimeCue) {
      matchedSlot = matchSlotFromVoice(msg, docSlots);
    } else if (hasConfirmWord) {
      for (let i = input.history.length - 1; i >= 0; i -= 1) {
        const candidate = matchSlotFromVoice(input.history[i].text, docSlots);
        if (candidate) {
          matchedSlot = candidate;
          break;
        }
      }
    }
  }

  if (matchedSlot) {
    const slot = matchedSlot;
    const doc =
      store.getState().doctors.find((d) => d.id === slot.doctorId) ||
      currentDoctor;

    if (doc && slot.available) {
      const wantsReschedule =
        /reschedule|మార్చ|बदल/.test(lower) ||
        /reschedule|మార్చ|बदल/.test(combinedHistory.toLowerCase());

      if (wantsReschedule && aptMatch && hasConfirmWord) {
        const updated = store.rescheduleAppointment(aptMatch[0], slot.id);
        toolEvents.push({
          name: "reschedule_appointment",
          args: { appointment_id: aptMatch[0], new_slot_id: slot.id },
          result: { appointment: updated },
        });
        return finish(
          localizedText(langCode, {
            te: `మీ అపాయింట్‌మెంట్ ${updated.doctorName} వద్ద ${updated.date} న ${updated.time} కు మార్చబడింది. ఇంకేమైనా సహాయం కావాలా?`,
            hi: `आपका अपॉइंटमेंट ${updated.doctorName} के साथ ${updated.date} को ${updated.time} बजे के लिए बदल दिया गया है। क्या मैं कुछ और मदद कर सकता हूँ?`,
            en: `Your appointment with ${updated.doctorName} has been rescheduled to ${updated.date} at ${updated.time}. Is there anything else I can help you with?`,
          }),
        );
      }

      if (hasConfirmWord) {
        const statePatients = store.getState().patients;
        let patient =
          (memory.patientName
            ? statePatients.find(
                (p) => p.name.toLowerCase() === memory.patientName.toLowerCase(),
              )
            : undefined) ||
          statePatients.find((p) => lower.includes(p.name.toLowerCase()));
        if (!patient) {
          patient = store.ensureBookingPatient(
            memory.patientName || "Walk-in Patient",
            "",
            input.languageName || "English",
          );
        }
        const booked = store.bookAppointment(patient.id, doc.id, slot.id);
        toolEvents.push({
          name: "book_appointment",
          args: { patient_id: patient.id, doctor_id: doc.id, slot_id: slot.id },
          result: { appointment: booked },
        });
        return finish(
          localizedText(langCode, {
            te: `${booked.patientName} గారి కోసం ${booked.hospitalName} లో ${booked.doctorName} వద్ద ${booked.date} న ${booked.time} అపాయింట్‌మెంట్ ఖరారు చేయబడింది.`,
            hi: `${booked.patientName} जी के लिए ${booked.hospitalName} में ${booked.doctorName} के साथ ${booked.date} को ${booked.time} का अपॉइंटमेंट पक्का हो गया है।`,
            en: `Your appointment for ${booked.patientName} with ${booked.doctorName} at ${booked.hospitalName} on ${booked.date} at ${booked.time} is now confirmed.`,
          }),
        );
      }

      toolEvents.push({
        name: "get_available_slots",
        args: { doctor_id: doc.id },
        result: { doctorId: doc.id, slots: store.getAvailableSlots(doc.id) },
      });
      return finish(
        localizedText(langCode, {
          te: `${doc.hospitalName} లో ${doc.name} వద్ద ${slot.date} న ${slot.time} సమయం ఖాళీగా ఉంది. ఈ అపాయింట్‌మెంట్‌ను నిర్ధారించమంటారా?`,
          hi: `${doc.hospitalName} में ${doc.name} के पास ${slot.date} को ${slot.time} का समय उपलब्ध है। क्या मैं इस अपॉइंटमेंट की पुष्टि करूँ?`,
          en: `${doc.name} at ${doc.hospitalName} is available on ${slot.date} at ${slot.time}. Should I confirm this appointment for you?`,
        }),
      );
    }
  }

  // 4. Reschedule prompt (show available slots for the appointment's doctor)
  if (/reschedule|మార్చ|बदल/.test(lower) && activeAppointments.length > 0) {
    const targetApt =
      (aptMatch &&
        activeAppointments.find(
          (a) => a.id.toUpperCase() === aptMatch[0].toUpperCase(),
        )) ||
      activeAppointments[0];
    const openSlots = store.getAvailableSlots(targetApt.doctorId).slice(0, 4);
    toolEvents.push({
      name: "get_available_slots",
      args: { doctor_id: targetApt.doctorId },
      result: { doctorId: targetApt.doctorId, slots: openSlots },
    });
    const slotText = openSlots
      .slice(0, 2)
      .map((s) => `${s.date} at ${s.time}`)
      .join(" or ");
    return finish(
      localizedText(langCode, {
        te: `${targetApt.doctorName} వద్ద ${slotText} సమయాలు అందుబాటులో ఉన్నాయి. మీకు ఏ సమయం సౌకర్యంగా ఉంటుంది?`,
        hi: `${targetApt.doctorName} के पास ${slotText} का समय खाली है। आपको कौन-सा समय ठीक रहेगा?`,
        en: `${targetApt.doctorName} has openings on ${slotText}. Which time works best for you?`,
      }),
    );
  }

  // 5. Doctor or hospital already chosen (either in this turn or remembered from history) -> check slots directly
  const explicitNewHospitalSearch =
    !findMentionedHospital(store, msg) &&
    !findMentionedDoctor(store, msg) &&
    (Boolean(detectLocation(msg)) ||
      Boolean(detectSpeciality(msg)) ||
      /other hospital|another hospital|show hospitals|list hospitals|వేరే ఆసుపత్రి|दूसरा अस्पताल/.test(
        lower,
      ));

  if (
    (currentDoctor || currentHospital) &&
    !explicitNewHospitalSearch
  ) {
    const doc =
      currentDoctor ||
      store
        .getState()
        .doctors.find((d) => d.hospitalId === currentHospital?.id) ||
      store.getState().doctors[0];
    const openSlots = store.getAvailableSlots(doc.id).slice(0, 4);
    toolEvents.push({
      name: "get_available_slots",
      args: { doctor_id: doc.id },
      result: { doctorId: doc.id, slots: openSlots },
    });
    const firstTwo = openSlots
      .slice(0, 2)
      .map((s) => `${s.date} at ${s.time}`)
      .join(" or ");
    return finish(
      localizedText(langCode, {
        te: `${doc.hospitalName} లో ${doc.name} వద్ద ${firstTwo} సమయాలు ఖాళీగా ఉన్నాయి. వీటిలో ఏ సమయం మీకు సౌకర్యంగా ఉంటుంది?`,
        hi: `${doc.hospitalName} में ${doc.name} के पास ${firstTwo} का समय खाली है। कौन-सा समय आपके लिए ठीक रहेगा?`,
        en: `${doc.name} at ${doc.hospitalName} has open slots on ${firstTwo}. Which time works best for you?`,
      }),
    );
  }

  // 6. Search doctors or hospitals by location / speciality (preserving remembered location/speciality if one is newly added)
  const location = detectLocation(msg) || memory.location;
  const speciality = detectSpeciality(msg) || memory.speciality;

  if (speciality && !detectLocation(msg) && /doctor|డాక్టర్|डॉक्टर|மருத்துவர்|వైద్య/.test(lower)) {
    const doctors = store.searchDoctors(speciality);
    toolEvents.push({
      name: "search_doctors",
      args: { speciality },
      result: { doctors },
    });
    const names = doctors
      .slice(0, 2)
      .map((d) => `${d.name} (${d.hospitalName})`)
      .join(" and ");
    return finish(
      localizedText(langCode, {
        te: `${names} అందుబాటులో ఉన్నారు. వీరిలో ఏ డాక్టర్ వద్ద సమయం చూడమంటారు?`,
        hi: `${names} उपलब्ध हैं। आप किस डॉक्टर का समय देखना चाहेंगे?`,
        en: `I found ${names}. Which doctor's available slots would you like to check?`,
      }),
    );
  }

  if (
    location ||
    speciality ||
    /hospital|hospitals|clinic|ఆసుపత్రి|ఆసుపత్రులు|హాస్పిటల్|హాస్పిటళ్లు|अस्पताल|மருத்துவமனை|ಆಸ್ಪತ್ರೆ|ആശുപത്രി/.test(
      lower,
    )
  ) {
    const hospitals = store.findHospitals(location, speciality);
    if (hospitals.length === 0 && location) {
      const liveWebResult = await queryOlostepFallback(location, speciality);
      if (liveWebResult) {
        toolEvents.push({
          name: "find_hospitals",
          args: { location, speciality },
          result: {
            hospitals: [],
            webSource: "olostep_live",
            liveWebResult,
          },
        });
        const srcSuffix = liveWebResult.sourceUrl
          ? ` Source: ${liveWebResult.sourceUrl}`
          : "";
        return finish(
          `${liveWebResult.label}: ${liveWebResult.text}${srcSuffix}`,
        );
      }
    }
    const results =
      hospitals.length > 0 ? hospitals : store.findHospitals("", speciality || "");
    toolEvents.push({
      name: "find_hospitals",
      args: { location: location || "", speciality },
      result: { hospitals: results, webSource: "verified_hospital_directory" },
    });

    let topNames: string;
    if (!location) {
      const byCity = new Map<string, HospitalRecord[]>();
      for (const h of results) {
        const list = byCity.get(h.city) ?? [];
        list.push(h);
        byCity.set(h.city, list);
      }
      topNames = Array.from(byCity.entries())
        .map(
          ([city, list]) =>
            `${city}: ${list.map((h) => `${h.name} (${h.area})`).join(", ")}`,
        )
        .join("; ");
    } else {
      topNames = results
        .slice(0, 4)
        .map((h) => `${h.name} in ${h.area}, ${h.city}`)
        .join(", ");
    }

    return finish(
      localizedText(langCode, {
        te: `మీ కోసం ఈ ఆసుపత్రులు అందుబాటులో ఉన్నాయి: ${topNames}. వీటిలో ఏ నగరం లేదా ఆసుపత్రిలో అపాయింట్‌మెంట్ కావాలి?`,
        hi: `आपके लिए ये अस्पताल उपलब्ध हैं: ${topNames}। आप किस शहर या अस्पताल में अपॉइंटमेंट बुक करना चाहेंगे?`,
        ta: `உங்களுக்காக இந்த மருத்துவமனைகள் உள்ளன: ${topNames}. எந்த நகரம் அல்லது மருத்துவமனையில் நேரம் பதிவு செய்ய வேண்டும்?`,
        kn: `ನಿಮಗಾಗಿ ಈ ಆಸ್ಪತ್ರೆಗಳು ಲಭ್ಯವಿವೆ: ${topNames}. ಯಾವ ನಗರ ಅಥವಾ ಆಸ್ಪತ್ರೆಯಲ್ಲಿ ಸಮಯ ಕಾಯ್ದಿರಿಸಬೇಕು?`,
        ml: `നിങ്ങൾക്കായി ഈ ആശുപത്രികൾ ലഭ്യമാണ്: ${topNames}. ഏത് നഗരത്തിലോ ആശുപത്രിയിലോ അപ്പോയിന്റ്മെന്റ് വേണം?`,
        en: `Here are verified hospitals in our directory: ${topNames}. Which city or hospital would you like to book at?`,
      }),
    );
  }

  // 7. Gentle generic guidance in the patient's language
  return finish(
    localizedText(langCode, {
      te: "నేను మీకు డాక్టర్ లేదా ఆసుపత్రి అపాయింట్‌మెంట్ బుక్ చేయడంలో సహాయం చేయగలను. మీకు ఏ నగరంలో, ఏ విభాగంలో డాక్టర్ కావాలి?",
      hi: "मैं आपको सही डॉक्टर और अस्पताल में अपॉइंटमेंट बुक करने में मदद कर सकता हूँ। कृपया बताएं, आपको किस शहर या विभाग के डॉक्टर चाहिए?",
      ta: "மருத்துவர் அல்லது மருத்துவமனை நேரம் பதிவு செய்ய நான் உதவ முடியும். எந்த ஊரில் எந்தப் பிரிவு மருத்துவர் வேண்டும்?",
      kn: "ವೈದ್ಯರು ಅಥವಾ ಆಸ್ಪತ್ರೆಯ ಸಮಯವನ್ನು ಕಾಯ್ದಿರಿಸಲು ನಾನು ಸಹಾಯ ಮಾಡಬಲ್ಲೆ. ನಿಮಗೆ ಯಾವ ನಗರದಲ್ಲಿ ಯಾವ ವಿಭಾಗದ ವೈದ್ಯರು ಬೇಕು?",
      ml: "ഡോക്ടറെയോ ആശുപത്രിയിലോ സമയം ബുക്ക് ചെയ്യാൻ ഞാൻ സഹായിക്കാം. ഏത് നഗരത്തിലും വിഭാഗത്തിലുമാണ് നിങ്ങൾക്ക് ഡോക്ടറെ വേണ്ടത്?",
      en: "I can help you find verified hospitals, check doctor slots, or manage an appointment. Which city or medical speciality are you looking for?",
    }),
  );
}
