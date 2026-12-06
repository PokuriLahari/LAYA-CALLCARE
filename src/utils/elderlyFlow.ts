import type { DoctorRecord, HospitalRecord, SlotRecord } from "../types/laya.ts";
import { formatBookingDateHuman } from "./bookingPersistence.ts";
import { parseRequestedDateAndPeriodIst } from "./istTime.ts";

export type ElderlyLangCode = "te" | "hi" | "en";

export type ElderlyErrorKind =
  | "micUnavailable"
  | "voiceUnclear"
  | "noInternet"
  | "assistantFailed"
  | "rateLimited"
  | "liveSearchUnavailable"
  | "slotsLoadFailed"
  | "bookingSaveFailed"
  | "slotTaken"
  | "duplicateBooking"
  | "rescheduleFailed"
  | "cancelFailed";

export interface ElderlyCopyBundle {
  headerEmergencyBtn: string;
  appHeading: string;
  appSubtitle: string;
  chooseLanguageLabel: string;
  voiceTabLabel: string;
  bookingsTabLabel: (count: number) => string;
  voiceOnLabel: string;
  voiceOffLabel: string;
  step1Heading: string;
  step1Hint: string;
  step2Heading: string;
  step2Hint: string;
  step3Heading: string;
  confirmQuestion: string;
  yesConfirmBtn: string;
  noBackBtn: string;
  backBtn: string;
  listenAgainBtn: string;
  tapToSpeakBtn: string;
  stopAndSendBtn: string;
  listeningText: string;
  understandingText: string;
  speakingText: string;
  checkingText: string;
  voiceHint: string;
  orTypePlaceholder: string;
  sendBtn: string;
  dateLabel: string;
  timeLabel: string;
  hospitalLabel: string;
  doctorLabel: string;
  patientLabel: string;
  confirmedTitle: string;
  rescheduledTitle: string;
  viewBookingsBtn: string;
  bookAnotherBtn: string;
  bookingsHeading: string;
  bookingsEmptyTitle: string;
  bookingsEmptyHint: string;
  changeTimeBtn: string;
  cancelVisitBtn: string;
  confirmCancelBtn: string;
  keepBookingBtn: string;
  saveNewTimeBtn: string;
  savingText: string;
  emergencyTitle: string;
  callAmbulanceBtn: string;
  safetyFooter: string;
  periods: { Morning: string; Afternoon: string; Evening: string };
  noSlotsForDoctor: string;
  cancelledStep3Prompt: string;
  showAllHospitalsBtn: string;
  offlineSavedNotice: string;
  errors: Record<ElderlyErrorKind, string>;
}

export const ELDERLY_LANGUAGE_OPTIONS: Array<{
  code: ElderlyLangCode;
  nativeName: string;
  englishName: string;
}> = [
  { code: "te", nativeName: "తెలుగు", englishName: "Telugu" },
  { code: "hi", nativeName: "हिन्दी", englishName: "Hindi" },
  { code: "en", nativeName: "English", englishName: "English" },
];

const COPY_BY_LANG: Record<ElderlyLangCode, ElderlyCopyBundle> = {
  en: {
    headerEmergencyBtn: "Emergency: Call 108",
    appHeading: "Book a Doctor Visit",
    appSubtitle: "Calm 3-step booking in Telugu, Hindi, or English — by tapping or speaking.",
    chooseLanguageLabel: "Choose Language",
    voiceTabLabel: "Book a Visit",
    bookingsTabLabel: (n) => `My Bookings (${n})`,
    voiceOnLabel: "Voice On",
    voiceOffLabel: "Voice Off",
    step1Heading: "Step 1 of 3: Choose a Hospital",
    step1Hint: "Tap any hospital below, or tap Speak and say the hospital or city name.",
    step2Heading: "Step 2 of 3: Choose Date and Time",
    step2Hint: "Tap a date first, then tap a time that suits you — or say the time aloud.",
    step3Heading: "Step 3 of 3: Check and Confirm",
    confirmQuestion: "Shall I confirm this booking?",
    yesConfirmBtn: "Yes, Confirm Booking",
    noBackBtn: "No, Change Time",
    backBtn: "Back",
    listenAgainBtn: "Read Aloud",
    tapToSpeakBtn: "Tap to Speak",
    stopAndSendBtn: "Stop & Send Voice",
    listeningText: "Listening to you...",
    understandingText: "Understanding your voice...",
    speakingText: "Speaking aloud...",
    checkingText: "Checking open times...",
    voiceHint: "Speak calmly — for chest pain or emergency, call 108 right away.",
    orTypePlaceholder: "Or type here (example: Care Heart, 9:30 AM, Yes)...",
    sendBtn: "Send",
    dateLabel: "Date",
    timeLabel: "Time",
    hospitalLabel: "Hospital",
    doctorLabel: "Doctor",
    patientLabel: "Patient",
    confirmedTitle: "Your Booking is Confirmed",
    rescheduledTitle: "Your New Time is Saved",
    viewBookingsBtn: "View My Bookings",
    bookAnotherBtn: "Book Another Visit",
    bookingsHeading: "My Upcoming Bookings",
    bookingsEmptyTitle: "You have no upcoming bookings right now.",
    bookingsEmptyHint: "Tap Book a Visit above to choose a hospital and time.",
    changeTimeBtn: "Change Time",
    cancelVisitBtn: "Cancel Booking",
    confirmCancelBtn: "Yes, Cancel",
    keepBookingBtn: "Keep Booking",
    saveNewTimeBtn: "Save New Time",
    savingText: "Saving...",
    emergencyTitle: "Emergency — Please Call 108 or 112 Right Away",
    callAmbulanceBtn: "Call 108 Now",
    safetyFooter: "For routine doctor visits only. Not for medical diagnosis.",
    periods: { Morning: "Morning", Afternoon: "Afternoon", Evening: "Evening" },
    noSlotsForDoctor: "No open times left for this doctor. Please go back and pick another hospital.",
    cancelledStep3Prompt: "Okay, let us pick a different date or time.",
    showAllHospitalsBtn: "Show All Hospitals",
    offlineSavedNotice:
      "You have no internet connection right now, so your booking was saved on this phone and you can keep tapping below.",
    errors: {
      micUnavailable:
        "Your microphone is unavailable or turned off, so please tap a hospital or time button below to book.",
      voiceUnclear:
        "We could not hear your voice clearly, so please tap Speak again or tap a button below.",
      noInternet:
        "You are not connected to the internet right now, so please tap a hospital and time below to book.",
      assistantFailed:
        "The voice helper could not reply right now, so please tap a hospital or time button below to book.",
      rateLimited:
        "The voice helper is busy right now. Please wait a few seconds or tap a hospital and time button below to book.",
      liveSearchUnavailable:
        "Live web search is not available right now. Please choose one of the verified hospitals in our directory below.",
      slotsLoadFailed:
        "We could not load doctor times right now, so please tap Back and choose a hospital again.",
      bookingSaveFailed:
        "We could not save your booking right now, so please tap Yes, Confirm Booking again.",
      slotTaken:
        "Someone else just took that time, so please pick another open time below.",
      duplicateBooking:
        "You already have this appointment booked. Review your existing booking below or choose another time.",
      rescheduleFailed:
        "We could not save your new time right now, so please pick a time and tap Save New Time again.",
      cancelFailed:
        "We could not cancel that booking right now, so please tap Yes, Cancel again.",
    },
  },
  te: {
    headerEmergencyBtn: "అత్యవసరమైతే: 108 కాల్ చేయండి",
    appHeading: "డాక్టర్ అపాయింట్‌మెంట్ బుక్ చేయండి",
    appSubtitle: "తెలుగు, హిందీ లేదా ఇంగ్లీష్‌లో 3 సులభమైన దశల్లో బుక్ చేయండి.",
    chooseLanguageLabel: "భాషను ఎంచుకోండి",
    voiceTabLabel: "అపాయింట్‌మెంట్ బుక్ చేయండి",
    bookingsTabLabel: (n) => `నా బుకింగ్‌లు (${n})`,
    voiceOnLabel: "వాయిస్ ఆన్",
    voiceOffLabel: "వాయిస్ ఆఫ్",
    step1Heading: "దశ 1 / 3: ఆసుపత్రిని ఎంచుకోండి",
    step1Hint: "కింద ఉన్న ఆసుపత్రిని నొక్కండి లేదా మాట్లాడి ఆసుపత్రి పేరు చెప్పండి.",
    step2Heading: "దశ 2 / 3: తేదీ మరియు సమయం ఎంచుకోండి",
    step2Hint: "ముందుగా తేదీని నొక్కండి, తర్వాత మీకు నచ్చిన సమయాన్ని నొక్కండి లేదా చెప్పండి.",
    step3Heading: "దశ 3 / 3: వివరాలు చూసి నిర్ధారించండి",
    confirmQuestion: "నేను ఈ బుకింగ్‌ను నిర్ధారించనా?",
    yesConfirmBtn: "అవును, బుక్ చేయండి",
    noBackBtn: "వద్దు, సమయం మార్చండి",
    backBtn: "వెనక్కి",
    listenAgainBtn: "మళ్ళీ వినండి",
    tapToSpeakBtn: "మాట్లాడటానికి నొక్కండి",
    stopAndSendBtn: "ఆపి పంపండి",
    listeningText: "మీ మాటలు వింటున్నాను...",
    understandingText: "మీ మాటలు అర్థం చేసుకుంటున్నాను...",
    speakingText: "చదివి వినిపిస్తున్నాను...",
    checkingText: "ఖాళీ సమయాలు చూస్తున్నాను...",
    voiceHint: "నిదానంగా మాట్లాడండి — ఛాతీ నొప్పి లేదా అత్యవసరమైతే వెంటనే 108 కి కాల్ చేయండి.",
    orTypePlaceholder: "లేదా ఇక్కడ టైప్ చేయండి (ఉదా: కేర్ హార్ట్, 9:30, అవును)...",
    sendBtn: "పంపండి",
    dateLabel: "తేదీ",
    timeLabel: "సమయం",
    hospitalLabel: "ఆసుపత్రి",
    doctorLabel: "డాక్టర్",
    patientLabel: "రోగి పేరు",
    confirmedTitle: "మీ అపాయింట్‌మెంట్ ఖరారైంది",
    rescheduledTitle: "మీ కొత్త సమయం సేవ్ చేయబడింది",
    viewBookingsBtn: "నా బుకింగ్‌లు చూడండి",
    bookAnotherBtn: "మరొక బుకింగ్ చేయండి",
    bookingsHeading: "నా రాబోయే బుకింగ్‌లు",
    bookingsEmptyTitle: "ప్రస్తుతం మీకు రాబోయే బుకింగ్‌లు ఏవీ లేవు.",
    bookingsEmptyHint: "కొత్త అపాయింట్‌మెంట్ కోసం పైన ఉన్న బుక్ బటన్‌ను నొక్కండి.",
    changeTimeBtn: "సమయం మార్చండి",
    cancelVisitBtn: "బుకింగ్ రద్దు చేయండి",
    confirmCancelBtn: "అవును, రద్దు చేయండి",
    keepBookingBtn: "ఉంచండి",
    saveNewTimeBtn: "కొత్త సమయం సేవ్ చేయండి",
    savingText: "సేవ్ అవుతోంది...",
    emergencyTitle: "అత్యవసర పరిస్థితి — వెంటనే 108 లేదా 112 కి కాల్ చేయండి",
    callAmbulanceBtn: "వెంటనే 108 కి కాల్ చేయండి",
    safetyFooter: "సాధారణ డాక్టర్ అపాయింట్‌మెంట్‌ల కోసం మాత్రమే.",
    periods: { Morning: "ఉదయం", Afternoon: "మధ్యాహ్నం", Evening: "సాయంత్రం" },
    noSlotsForDoctor: "ఈ డాక్టర్ వద్ద ఖాళీ సమయాలు లేవు. దయచేసి వెనక్కి వెళ్లి వేరే ఆసుపత్రిని ఎంచుకోండి.",
    cancelledStep3Prompt: "సరే, దయచేసి వేరే తేదీ లేదా సమయం ఎంచుకోండి.",
    showAllHospitalsBtn: "అన్ని ఆసుపత్రులు చూపించు",
    offlineSavedNotice:
      "ఇప్పుడు ఇంటర్నెట్ లేదు, కాబట్టి మీ బుకింగ్ ఈ ఫోన్‌లో సేవ్ చేయబడింది మరియు మీరు కింద ఉన్న బటన్‌లను నొక్కవచ్చు.",
    errors: {
      micUnavailable:
        "మైక్రోఫోన్ అందుబాటులో లేదు లేదా ఆఫ్‌లో ఉంది, కాబట్టి దయచేసి కింద ఉన్న ఆసుపత్రి లేదా సమయం బటన్‌ను నొక్కి బుక్ చేయండి.",
      voiceUnclear:
        "మీ మాటలు స్పష్టంగా వినిపించలేదు, దయచేసి మళ్ళీ మాట్లాడండి లేదా కింద ఉన్న బటన్‌ను నొక్కండి.",
      noInternet:
        "ఇప్పుడు ఇంటర్నెట్ కనెక్షన్ లేదు, కాబట్టి దయచేసి కింద ఉన్న ఆసుపత్రి మరియు సమయం బటన్‌లను నొక్కి బుక్ చేయండి.",
      assistantFailed:
        "వాయిస్ సహాయకుడు ఇప్పుడు స్పందించలేకపోయారు, కాబట్టి దయచేసి కింద ఉన్న ఆసుపత్రి లేదా సమయం బటన్‌ను నొక్కి బుక్ చేయండి.",
      rateLimited:
        "వాయిస్ సహాయకుడు ఇప్పుడు బిజీగా ఉన్నారు. దయచేసి కొద్ది సెకన్లు ఆగండి లేదా కింద ఉన్న ఆసుపత్రి మరియు సమయం బటన్లను నొక్కండి.",
      liveSearchUnavailable:
        "లైవ్ వెబ్ శోధన ఇప్పుడు అందుబాటులో లేదు. దయచేసి కింద ఉన్న మా ఆసుపత్రులలో ఒకదాన్ని ఎంచుకోండి.",
      slotsLoadFailed:
        "డాక్టర్ ఖాళీ సమయాలు ఇప్పుడు లోడ్ కాలేదు, దయచేసి వెనక్కి వెళ్లి మళ్ళీ ఆసుపత్రిని ఎంచుకోండి.",
      bookingSaveFailed:
        "మీ బుకింగ్ ఇప్పుడు సేవ్ కాలేదు, దయచేసి మళ్ళీ అవును, బుక్ చేయండి బటన్‌ను నొక్కండి.",
      slotTaken:
        "ఆ సమయాన్ని ఇప్పుడే మరొకరు తీసుకున్నారు, దయచేసి కింద ఉన్న వేరే సమయాన్ని ఎంచుకోండి.",
      duplicateBooking:
        "మీకు ఇప్పటికే ఈ అపాయింట్‌మెంట్ బుక్ చేయబడింది. కింద మీ ప్రస్తుత బుకింగ్ చూడండి లేదా వేరే సమయాన్ని ఎంచుకోండి.",
      rescheduleFailed:
        "మీ కొత్త సమయం ఇప్పుడు సేవ్ కాలేదు, దయచేసి సమయం ఎంచుకుని మళ్ళీ కొత్త సమయం సేవ్ చేయండి నొక్కండి.",
      cancelFailed:
        "మీ బుకింగ్ ఇప్పుడు రద్దు కాలేదు, దయచేసి మళ్ళీ అవును, రద్దు చేయండి బటన్‌ను నొక్కండి.",
    },
  },
  hi: {
    headerEmergencyBtn: "इमरजेंसी: 108 पर कॉल करें",
    appHeading: "डॉक्टर अपॉइंटमेंट बुक करें",
    appSubtitle: "तेलुगु, हिंदी या अंग्रेज़ी में 3 आसान कदमों में बुक करें — दबाकर या बोलकर।",
    chooseLanguageLabel: "अपनी भाषा चुनें",
    voiceTabLabel: "अपॉइंटमेंट बुक करें",
    bookingsTabLabel: (n) => `मेरी बुकिंग (${n})`,
    voiceOnLabel: "आवाज़ चालू",
    voiceOffLabel: "आवाज़ बंद",
    step1Heading: "कदम 1 / 3: अस्पताल चुनें",
    step1Hint: "नीचे किसी अस्पताल को दबाएं, या बोलकर अस्पताल या शहर का नाम बताएं।",
    step2Heading: "कदम 2 / 3: तारीख और समय चुनें",
    step2Hint: "पहले तारीख चुनें, फिर अपनी सुविधा का समय दबाएं या बोलकर बताएं।",
    step3Heading: "कदम 3 / 3: जांचें और पक्का करें",
    confirmQuestion: "क्या मैं यह बुकिंग पक्की कर दूँ?",
    yesConfirmBtn: "हाँ, बुकिंग पक्की करें",
    noBackBtn: "नहीं, समय बदलें",
    backBtn: "पीछे जाएं",
    listenAgainBtn: "फिर से सुनें",
    tapToSpeakBtn: "बोलने के लिए दबाएं",
    stopAndSendBtn: "रोकें और भेजें",
    listeningText: "आपकी बात सुन रहा हूँ...",
    understandingText: "आपकी बात समझ रहा हूँ...",
    speakingText: "पढ़कर सुना रहा हूँ...",
    checkingText: "खाली समय देख रहा हूँ...",
    voiceHint: "आराम से बोलें — सीने में दर्द या इमरजेंसी में तुरंत 108 पर कॉल करें।",
    orTypePlaceholder: "या यहाँ लिखें (जैसे: केयर हार्ट, 9:30, हाँ)...",
    sendBtn: "भेजें",
    dateLabel: "तारीख",
    timeLabel: "समय",
    hospitalLabel: "अस्पताल",
    doctorLabel: "डॉक्टर",
    patientLabel: "मरीज़",
    confirmedTitle: "आपकी बुकिंग पक्की हो गई है",
    rescheduledTitle: "आपका नया समय सेव हो गया है",
    viewBookingsBtn: "मेरी बुकिंग देखें",
    bookAnotherBtn: "एक और बुकिंग करें",
    bookingsHeading: "मेरी आने वाली बुकिंग",
    bookingsEmptyTitle: "अभी आपकी कोई आने वाली बुकिंग नहीं है।",
    bookingsEmptyHint: "नई बुकिंग के लिए ऊपर अपॉइंटमेंट बुक करें दबाएं।",
    changeTimeBtn: "समय बदलें",
    cancelVisitBtn: "बुकिंग रद्द करें",
    confirmCancelBtn: "हाँ, रद्द करें",
    keepBookingBtn: "रहने दें",
    saveNewTimeBtn: "नया समय सेव करें",
    savingText: "सेव हो रहा है...",
    emergencyTitle: "इमरजेंसी — कृपया तुरंत 108 या 112 पर कॉल करें",
    callAmbulanceBtn: "अभी 108 पर कॉल करें",
    safetyFooter: "केवल सामान्य डॉक्टर अपॉइंटमेंट के लिए।",
    periods: { Morning: "सुबह", Afternoon: "दोपहर", Evening: "शाम" },
    noSlotsForDoctor: "इस डॉक्टर के पास अभी खाली समय नहीं है। कृपया पीछे जाकर दूसरा अस्पताल चुनें।",
    cancelledStep3Prompt: "ठीक है, कृपया कोई दूसरी तारीख या समय चुनें।",
    showAllHospitalsBtn: "सभी अस्पताल दिखाएं",
    offlineSavedNotice:
      "अभी इंटरनेट नहीं है, इसलिए आपकी बुकिंग इस फोन में सेव कर दी गई है और आप नीचे के बटन दबाकर आगे बढ़ सकते हैं।",
    errors: {
      micUnavailable:
        "माइक्रोफ़ोन उपलब्ध नहीं है या बंद है, इसलिए कृपया नीचे दिए गए अस्पताल या समय के बटन दबाकर बुकिंग करें।",
      voiceUnclear:
        "आपकी आवाज़ साफ़ सुनाई नहीं दी, कृपया फिर से बोलें या नीचे दिया गया बटन दबाएं।",
      noInternet:
        "अभी इंटरनेट कनेक्शन नहीं है, इसलिए कृपया नीचे दिए गए अस्पताल और समय के बटन दबाकर बुकिंग करें।",
      assistantFailed:
        "आवाज़ सहायक अभी जवाब नहीं दे सका, इसलिए कृपया नीचे दिए गए अस्पताल या समय के बटन दबाकर बुकिंग करें।",
      rateLimited:
        "आवाज़ सहायक अभी व्यस्त है। कृपया कुछ सेकंड रुकें या नीचे अस्पताल और समय का बटन दबाकर बुक करें।",
      liveSearchUnavailable:
        "लाइव वेब खोज अभी उपलब्ध नहीं है। कृपया नीचे हमारी सूची में से किसी सत्यापित अस्पताल को चुनें।",
      slotsLoadFailed:
        "डॉक्टर के खाली समय अभी लोड नहीं हो सके, कृपया पीछे जाकर फिर से अस्पताल चुनें।",
      bookingSaveFailed:
        "आपकी बुकिंग अभी सेव नहीं हो सकी, कृपया फिर से हाँ, बुकिंग पक्की करें दबाएं।",
      slotTaken:
        "वह समय अभी किसी और ने चुन लिया है, कृपया नीचे कोई दूसरा खाली समय चुनें।",
      duplicateBooking:
        "आपका यह अपॉइंटमेंट पहले से बुक है। नीचे अपनी मौजूदा बुकिंग देखें या कोई दूसरा समय चुनें।",
      rescheduleFailed:
        "आपका नया समय अभी सेव नहीं हो सका, कृपया समय चुनकर फिर से नया समय सेव करें दबाएं।",
      cancelFailed:
        "आपकी बुकिंग अभी रद्द नहीं हो सकी, कृपया फिर से हाँ, रद्द करें दबाएं।",
    },
  },
};

export function getElderlyCopy(langCode: string): ElderlyCopyBundle {
  const code = langCode.toLowerCase();
  if (code === "te") return COPY_BY_LANG.te;
  if (code === "hi") return COPY_BY_LANG.hi;
  return COPY_BY_LANG.en;
}

export function getPlainLanguageError(
  kind: ElderlyErrorKind,
  langCode: string,
): string {
  return getElderlyCopy(langCode).errors[kind];
}

export function isNetworkOrOfflineError(
  err: unknown,
  online: boolean = typeof navigator !== "undefined" ? navigator.onLine : true,
): boolean {
  if (!online) return true;
  if (err instanceof TypeError) return true;
  const msg =
    err instanceof Error
      ? err.message.toLowerCase()
      : typeof err === "string"
        ? err.toLowerCase()
        : "";
  return (
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("network request failed") ||
    msg.includes("load failed") ||
    msg.includes("offline")
  );
}

export function classifyApiFailure(
  err: unknown,
  fallbackKind: Exclude<
    ElderlyErrorKind,
    "micUnavailable" | "voiceUnclear" | "noInternet"
  >,
  online: boolean = typeof navigator !== "undefined" ? navigator.onLine : true,
  statusCode?: number,
  errorCode?: string,
): ElderlyErrorKind {
  if (isNetworkOrOfflineError(err, online)) {
    return "noInternet";
  }
  if (statusCode === 429) {
    return "rateLimited";
  }
  if (errorCode === "DUPLICATE_BOOKING") {
    return "duplicateBooking";
  }
  if (statusCode === 409 && fallbackKind === "bookingSaveFailed") {
    return "slotTaken";
  }
  return fallbackKind;
}

const SPECIALITY_MAP: Record<string, Record<ElderlyLangCode, string>> = {
  cardiology: {
    en: "Heart Care",
    te: "గుండె వైద్యం",
    hi: "दिल की देखभाल",
  },
  "general medicine": {
    en: "General Health",
    te: "సాధారణ వైద్యం",
    hi: "सामान्य स्वास्थ्य",
  },
  orthopedics: {
    en: "Bone & Joint Care",
    te: "ఎముకలు & కీళ్ళ వైద్యం",
    hi: "हड्डी और जोड़ों की देखभाल",
  },
  ophthalmology: {
    en: "Eye Care",
    te: "కంటి వైద్యం",
    hi: "आँखों की देखभाल",
  },
  neurology: {
    en: "Brain & Nerve Care",
    te: "మెదడు & నరాల వైద్యం",
    hi: "दिमाग और नसों की देखभाल",
  },
  pulmonology: {
    en: "Lung & Breathing Care",
    te: "ఊపిరితిత్తుల వైద్యం",
    hi: "फेफड़ों और सांस की देखभाल",
  },
};

export function simplifySpeciality(speciality: string, langCode: string): string {
  const key = speciality.trim().toLowerCase();
  const code: ElderlyLangCode =
    langCode.toLowerCase() === "te"
      ? "te"
      : langCode.toLowerCase() === "hi"
        ? "hi"
        : "en";
  return SPECIALITY_MAP[key]?.[code] || speciality;
}

export function buildBookingReadbackSpeech(
  params: {
    hospitalName: string;
    doctorName: string;
    date: string;
    time: string;
  },
  langCode: string,
): string {
  const readableDate = formatBookingDateHuman(params.date);
  switch (langCode.toLowerCase()) {
    case "te":
      return `మీరు ఎంచుకున్న వివరాలు: ${params.hospitalName}, ${params.doctorName}, తేదీ ${readableDate}, సమయం ${params.time}. నేను ఈ బుకింగ్‌ను నిర్ధారించనా?`;
    case "hi":
      return `आपने चुना है: ${params.hospitalName}, ${params.doctorName}, तारीख ${readableDate}, समय ${params.time}। क्या मैं यह बुकिंग पक्की कर दूँ?`;
    default:
      return `You chose ${params.hospitalName} with ${params.doctorName} on ${readableDate} at ${params.time}. Shall I confirm this booking?`;
  }
}

export function buildLiveRequestReadbackSpeech(
  params: {
    hospitalName: string;
    city?: string;
  },
  langCode: string,
): string {
  const cityPart = params.city ? `, ${params.city}` : "";
  switch (langCode.toLowerCase()) {
    case "te":
      return `మీరు ${params.hospitalName}${cityPart} ఎంచుకున్నారు. ఈ అపాయింట్‌మెంట్ కోసం అభ్యర్థించండి — మేము ఫోన్ ద్వారా నిర్ధారిస్తాము; సమయం ఖాయమని హామీ లేదు. నేను ఈ అభ్యర్థనను పంపనా?`;
    case "hi":
      return `आपने ${params.hospitalName}${cityPart} चुना है। इस अपॉइंटमेंट का अनुरोध करें — हम फोन से पुष्टि करेंगे; कोई स्लॉट पक्का नहीं है। क्या मैं यह अनुरोध भेज दूँ?`;
    default:
      return `You chose ${params.hospitalName}${cityPart}. Request this appointment — we will confirm by phone; no slot is guaranteed. Shall I send this request?`;
  }
}

export function detectConfirmationIntent(
  transcript: string,
): "yes" | "no" | null {
  const lower = transcript.trim().toLowerCase();
  if (!lower) return null;

  if (
    /\b(no|nope|cancel|back|change|wrong|not)\b/.test(lower) ||
    /వద్దు|కాదు|మార్చ|మార్చు|రద్దు|నహి|नहीं|बदलो|बदलना|रद्द|पीछे/.test(lower)
  ) {
    return "no";
  }

  if (
    /\b(yes|yeah|yep|confirm|book|ok|okay|sure|proceed|done|please)\b/.test(
      lower,
    ) ||
    /అవును|నిర్ధారించ|కన్ఫర్మ్|సరే|బుక్ చేయ|हाँ|जी|पक्का|कन्फर्म|ठीक/.test(
      lower,
    )
  ) {
    return "yes";
  }

  return null;
}

const HOSPITAL_ALIASES: Array<{ id: string; pattern: RegExp }> = [
  { id: "HOSP-01", pattern: /care\s*heart|banjara|కేర్|బంజారా|केयर|बंजारा/i },
  { id: "HOSP-02", pattern: /apollo|jubilee|అపోలో|జూబ్లీ|अपोलो|जुबली/i },
  { id: "HOSP-03", pattern: /yashoda|somajiguda|యశోద|సోమాజిగూడ|यशोदा/i },
  { id: "HOSP-04", pattern: /manipal|bengaluru|bangalore|మణిపాల్|बेंगलुरु/i },
  { id: "HOSP-05", pattern: /miot|chennai|మియోట్|చెన్నై|चेन्नई/i },
  { id: "HOSP-06", pattern: /ramesh|vijayawada|రమేష్|విజయవాడ|विजयवाड़ा/i },
  { id: "HOSP-07", pattern: /max\s*heart|saket|delhi|మాక్స్|ఢిల్లీ|दिल्ली/i },
];

const DOCTOR_ALIASES: Array<{ id: string; pattern: RegExp }> = [
  { id: "DR-101", pattern: /kavitha|కవిత|కవితా|कविता/i },
  { id: "DR-102", pattern: /srinivasulu|శ్రీనివాసులు|శ్రీనివాస్|श्रीनिवास/i },
  { id: "DR-103", pattern: /ananya|deshmukh|అనన్య|దేశ్‌ముఖ్|अनन्या/i },
  { id: "DR-104", pattern: /rajeshwar|nair|రాజేశ్వర్|నాయర్|राजेश्वर/i },
  { id: "DR-105", pattern: /meenakshi|iyer|మీనాక్షి|अय्यर|मीनाक्षी/i },
  { id: "DR-106", pattern: /harishankar|sharma|హరిశంకర్|శర్మ|हरिशंकर/i },
  { id: "DR-107", pattern: /lakshmi\s*narayana|లక్ష్మీ\s*నారాయణ|लक्ष्मी\s*नारायण/i },
  { id: "DR-108", pattern: /farhan|siddiqui|ఫర్హాన్|सिद्दीकी|फरहान/i },
];

export function matchHospitalFromVoice(
  transcript: string,
  hospitals: HospitalRecord[],
  doctors: DoctorRecord[],
): { hospital: HospitalRecord; doctor: DoctorRecord } | null {
  const lower = transcript.trim().toLowerCase();
  if (!lower) return null;

  // 1. Direct hospital name or alias match
  let matchedHospital = hospitals.find((h) =>
    lower.includes(h.name.toLowerCase()),
  );
  if (!matchedHospital) {
    const alias = HOSPITAL_ALIASES.find((a) => a.pattern.test(lower));
    if (alias) {
      matchedHospital = hospitals.find((h) => h.id === alias.id);
    }
  }

  // 2. Doctor name match (English or Telugu/Hindi alias) -> maps to doctor's hospital
  const doctorAlias = DOCTOR_ALIASES.find((a) => a.pattern.test(lower));
  const matchedDoctorByName =
    (doctorAlias ? doctors.find((d) => d.id === doctorAlias.id) : undefined) ||
    doctors.find((d) => {
      const cleanLast = d.name.replace(/^Dr\.\s*/i, "").toLowerCase();
      const parts = cleanLast.split(/\s+/);
      return (
        lower.includes(d.name.toLowerCase()) ||
        lower.includes(cleanLast) ||
        parts.some((p) => p.length >= 4 && lower.includes(p))
      );
    });

  if (matchedDoctorByName) {
    const hosp = hospitals.find((h) => h.id === matchedDoctorByName.hospitalId);
    if (hosp) return { hospital: hosp, doctor: matchedDoctorByName };
  }

  if (matchedHospital) {
    const doc =
      doctors.find((d) => d.hospitalId === matchedHospital!.id) || doctors[0];
    if (doc) return { hospital: matchedHospital, doctor: doc };
  }

  return null;
}

export function matchSlotFromVoice(
  transcript: string,
  slots: SlotRecord[],
  referenceDate: Date = new Date(),
): SlotRecord | null {
  const openSlots = slots.filter((s) => s.available);
  if (openSlots.length === 0) return null;
  const lower = transcript.trim().toLowerCase();
  if (!lower) return null;

  // Filter by date first using IST calendar resolution
  let dateFiltered = openSlots;
  const { date: parsedDate, period: parsedPeriod } =
    parseRequestedDateAndPeriodIst(transcript, referenceDate);

  if (parsedDate) {
    const exact = openSlots.filter((s) => s.date === parsedDate);
    if (exact.length > 0) dateFiltered = exact;
  }

  // Exact slot ID match
  const slotIdMatch = lower.match(/\bslot-[\w-]+\b/i);
  if (slotIdMatch) {
    const byId = openSlots.find(
      (s) => s.id.toUpperCase() === slotIdMatch[0].toUpperCase(),
    );
    if (byId) return byId;
  }

  // Time match e.g. "9:30", "09:30", "4:30", "11:15", "10"
  const timeToken = lower.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/);
  if (timeToken) {
    const hr = timeToken[1].padStart(2, "0");
    const hrNoPad = String(Number(timeToken[1]));
    const min = timeToken[2] || "";
    const mer = timeToken[3]?.toUpperCase() || "";
    const byTime = dateFiltered.find((s) => {
      const slotLower = s.time.toLowerCase();
      if (min) {
        const hasHourMin =
          slotLower.includes(`${hr}:${min}`) ||
          slotLower.includes(`${hrNoPad}:${min}`);
        if (!hasHourMin) return false;
        return !mer || s.time.toUpperCase().includes(mer);
      }
      return (
        slotLower.startsWith(`${hr}:`) || slotLower.startsWith(`${hrNoPad}:`)
      );
    });
    if (byTime) return byTime;
  }

  // Period match: morning / evening / afternoon
  if (parsedPeriod) {
    const byPeriod = dateFiltered.find((s) => s.period === parsedPeriod);
    if (byPeriod) return byPeriod;
  }

  // If user specifically named a date and there is only 1 slot or said "book", pick first for that date
  if (dateFiltered.length > 0 && dateFiltered.length < openSlots.length) {
    return dateFiltered[0];
  }

  return null;
}

export function calculateDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusKm * c;
}

export function filterAndSortHospitals(
  hospitals: HospitalRecord[],
  options: {
    selectedCity?: string;
    filteredIds?: string[] | null;
    userLocation?: { lat: number; lon: number; label: string } | null;
  },
): HospitalRecord[] {
  const { selectedCity = "All", filteredIds = null, userLocation = null } = options;

  let list = hospitals;
  if (filteredIds && filteredIds.length > 0) {
    list = list.filter((h) => filteredIds.includes(h.id));
  }
  if (selectedCity && selectedCity !== "All") {
    list = list.filter(
      (h) => h.city.toLowerCase() === selectedCity.trim().toLowerCase(),
    );
  }

  if (!userLocation) {
    return list;
  }

  return list
    .map((h) => {
      if (typeof h.lat === "number" && typeof h.lon === "number") {
        return {
          ...h,
          distanceKm: calculateDistanceKm(
            userLocation.lat,
            userLocation.lon,
            h.lat,
            h.lon,
          ),
        };
      }
      return h;
    })
    .sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
}

