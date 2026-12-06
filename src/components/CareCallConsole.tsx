import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Hospital,
  Mic,
  MicOff,
  PhoneCall,
  Send,
  Volume2,
  VolumeX,
  XCircle,
} from "lucide-react";
import { VoicePoweredOrb } from "@/components/ui/voice-powered-orb";
import { INDIAN_LANGUAGES } from "../data/languages";
import {
  buildApiHistory,
  buildBookingConfirmationSpeech,
  createEmptyBookingSession,
  filterUpcomingAppointments,
  formatBookingDateHuman,
  loadBookingSession,
  loadCachedDirectory,
  loadMirroredBookings,
  loadPreferredWelcomeLanguage,
  markBookingCancelled,
  saveBookingSession,
  saveCachedDirectory,
  saveMirroredBookings,
  savePreferredWelcomeLanguage,
} from "../utils/bookingPersistence";
import {
  findDuplicateAppointment,
  getNearestAlternativeSlots,
} from "../utils/bookingRules";
import { isSlotInPastIst } from "../utils/istTime";
import {
  ELDERLY_LANGUAGE_OPTIONS,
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
  type ElderlyLangCode,
} from "../utils/elderlyFlow";
import {
  normalizeHospitalSearchResponse,
  resolveKnownLocationCenter,
  type HospitalSearchApiResponse,
  type SharedLocationState,
} from "../utils/locationSearch";
import { sanitizeSpeechText } from "../utils/speechStream";
import { useSharedVoice } from "../utils/useSharedVoice";

import type {
  AppointmentRecord,
  BookingFlowStep,
  CareCallDatabaseState,
  ChatTurn,
  DoctorRecord,
  HospitalRecord,
  LiveHospitalItem,
  LiveWebHospitalFallback,
  SavedBookingSession,
  SlotRecord,
  SupportedLanguage,
  ToolEvent,
} from "../types/laya";

interface SpeechRecognitionAlternative {
  transcript: string;
}

interface SpeechRecognitionResult {
  isFinal: boolean;
  0: SpeechRecognitionAlternative;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResult>;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface CareCallConsoleProps {
  initialLangCode?: ElderlyLangCode;
  locationState?: SharedLocationState;
  onSelectCityChip?: (city: string) => void;
  onSearchLocation?: (query: string) => Promise<void> | void;
  onUseLocation?: () => void;
  onClearLocation?: () => void;
  onLocationToolEvents?: (toolEvents: ToolEvent[]) => void;
  pendingLiveRequest?: LiveHospitalItem | null;
  onClearPendingLiveRequest?: () => void;
  pendingVerifiedHospitalId?: string | null;
  onClearPendingVerifiedHospitalId?: () => void;
  onAppointmentChange?: () => void;
  onLanguageChange?: (code: ElderlyLangCode) => void;
  onBackToHome?: () => void;
}

type BookingStep = "hospital" | "slot" | "confirm" | "done";

function findSupportedLanguage(code: ElderlyLangCode): SupportedLanguage {
  return (
    INDIAN_LANGUAGES.find((l) => l.code === code) || INDIAN_LANGUAGES[0]
  );
}

function hasProvidedPatientName(name?: string): boolean {
  const trimmed = (name || "").trim();
  return Boolean(trimmed) && trimmed.toLowerCase() !== "walk-in patient";
}

export function CareCallConsole({
  initialLangCode,
  locationState,
  onSelectCityChip,
  onSearchLocation,
  onUseLocation,
  onClearLocation,
  onLocationToolEvents,
  pendingLiveRequest,
  onClearPendingLiveRequest,
  pendingVerifiedHospitalId,
  onClearPendingVerifiedHospitalId,
  onAppointmentChange,
  onLanguageChange,
  onBackToHome,
}: CareCallConsoleProps) {
  const [selectedLang, setSelectedLang] = useState<SupportedLanguage>(() => {
    const saved = loadBookingSession();
    const welcome = loadPreferredWelcomeLanguage();
    const code = initialLangCode || welcome || saved?.languageCode;
    if (code === "te" || code === "hi" || code === "en") {
      return findSupportedLanguage(code);
    }
    return findSupportedLanguage("en");
  });
  const [activeTab, setActiveTab] = useState<"book" | "appointments">("book");
  const [bookingStep, setBookingStep] = useState<BookingStep>("hospital");

  const [dbState, setDbState] = useState<CareCallDatabaseState | null>(null);
  const [filteredHospitalIds, setFilteredHospitalIds] = useState<string[] | null>(
    null,
  );
  const [liveHospitals, setLiveHospitals] = useState<LiveHospitalItem[]>([]);
  const [liveWebResults, setLiveWebResults] = useState<LiveWebHospitalFallback[]>(
    [],
  );
  const [liveWebUnavailable, setLiveWebUnavailable] = useState(false);
  const [duplicateConflict, setDuplicateConflict] = useState<{
    existingAppointment?: AppointmentRecord;
    alternatives: SlotRecord[];
  } | null>(null);
  const [userLocation, setUserLocation] = useState<{ lat: number; lon: number; label: string } | null>(null);
  const [manualLocationInput, setManualLocationInput] = useState(
    locationState?.query || "",
  );
  const [selectedCityFilter, setSelectedCityFilter] = useState<string>("All");
  const [selectedLiveRequest, setSelectedLiveRequest] =
    useState<LiveHospitalItem | null>(null);

  const [selectedHospital, setSelectedHospital] = useState<HospitalRecord | null>(
    null,
  );
  const [selectedDoctor, setSelectedDoctor] = useState<DoctorRecord | null>(null);
  const [doctorSlots, setDoctorSlots] = useState<SlotRecord[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedDate, setSelectedDate] = useState("");
  const [selectedSlot, setSelectedSlot] = useState<SlotRecord | null>(null);
  const [patientName, setPatientName] = useState<string>(
    () => loadBookingSession()?.patientName || "",
  );
  const [messages, setMessages] = useState<ChatTurn[]>(
    () => loadBookingSession()?.messages || [],
  );
  const [isConfirming, setIsConfirming] = useState(false);
  const [confirmedBooking, setConfirmedBooking] =
    useState<AppointmentRecord | null>(null);

  const [assistantNote, setAssistantNote] = useState<string>("");
  const [inputText, setInputText] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [plainErrorText, setPlainErrorText] = useState<string | null>(null);
  const {
    isListening,
    isTranscribing,
    plainError: voicePlainError,
    micStream,
    startListening,
    stopListening: stopVoiceListening,
    toggleListening: rawToggleListening,
  } = useSharedVoice({
    langCode: selectedLang.code,
    onTranscript: (transcript) => {
      stopAudioPlayback();
      void handleVoiceOrTextCommand(transcript);
    },
    onError: (errKey, msg) => {
      if (msg) setPlainErrorText(msg);
      setErrorKind(errKey as ElderlyErrorKind);
    },
  });

  const toggleMicrophone = () => {
    stopAudioPlayback();
    setPlainErrorText(null);
    setErrorKind(null);
    rawToggleListening();
  };

  const [readAloud, setReadAloud] = useState(true);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [emergencyBanner, setEmergencyBanner] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<ElderlyErrorKind | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? !navigator.onLine : false,
  );
  const [offlineSavedNotice, setOfflineSavedNotice] = useState<boolean>(false);

  // Appointments tab state
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [rescheduleTargetId, setRescheduleTargetId] = useState<string | null>(
    null,
  );
  const [rescheduleSlots, setRescheduleSlots] = useState<SlotRecord[]>([]);
  const [rescheduleLoading, setRescheduleLoading] = useState(false);
  const [rescheduleSelectedDate, setRescheduleSelectedDate] = useState("");
  const [rescheduleSelectedSlotId, setRescheduleSelectedSlotId] = useState("");
  const [rescheduleSaving, setRescheduleSaving] = useState(false);
  const currentAudioRef = useRef<HTMLAudioElement | null>(null);
  const playbackCtxRef = useRef<AudioContext | null>(null);
  const playbackSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const speechIdRef = useRef<number>(0);
  const speechTimerRef = useRef<number | null>(null);
  const activeSpeechResolveRef = useRef<(() => void) | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const speechQueueRef = useRef<
    Array<{
      text: string;
      audioPromise: Promise<{ audioBase64: string; mimeType: string } | null> | null;
    }>
  >([]);
  const isDrainingSpeechRef = useRef<boolean>(false);
  const selectedLangRef = useRef<SupportedLanguage>(selectedLang);
  selectedLangRef.current = selectedLang;
  const bookingStepRef = useRef<BookingStep>(bookingStep);
  bookingStepRef.current = bookingStep;
  const selectedHospitalRef = useRef<HospitalRecord | null>(selectedHospital);
  selectedHospitalRef.current = selectedHospital;
  const selectedDoctorRef = useRef<DoctorRecord | null>(selectedDoctor);
  selectedDoctorRef.current = selectedDoctor;
  const doctorSlotsRef = useRef<SlotRecord[]>(doctorSlots);
  doctorSlotsRef.current = doctorSlots;
  const selectedDateRef = useRef<string>(selectedDate);
  selectedDateRef.current = selectedDate;
  const selectedSlotRef = useRef<SlotRecord | null>(selectedSlot);
  selectedSlotRef.current = selectedSlot;
  const selectedLiveRequestRef = useRef<LiveHospitalItem | null>(selectedLiveRequest);
  selectedLiveRequestRef.current = selectedLiveRequest;
  const patientNameRef = useRef<string>(patientName);
  patientNameRef.current = patientName;
  const messagesRef = useRef<ChatTurn[]>(messages);
  messagesRef.current = messages;
  const restoredSessionRef = useRef<boolean>(false);
  const chatThreadContainerRef = useRef<HTMLDivElement | null>(null);
  const dbStateRef = useRef<CareCallDatabaseState | null>(dbState);
  dbStateRef.current = dbState;
  const isSendingRef = useRef<boolean>(isSending);
  isSendingRef.current = isSending;
  const readAloudRef = useRef<boolean>(readAloud);
  readAloudRef.current = readAloud;
  const ttsCooldownUntilRef = useRef<number>(0);
  const groqConfiguredRef = useRef<boolean>(true);

  const copy = getElderlyCopy(selectedLang.code);

  const persistBookingSession = (
    overrides?: Partial<SavedBookingSession>,
    syncToServer = true,
  ) => {
    const nextStep: BookingFlowStep = overrides?.step ?? bookingStepRef.current;
    const nextSession: SavedBookingSession = {
      step: nextStep,
      selectedHospitalId:
        overrides?.selectedHospitalId !== undefined
          ? overrides.selectedHospitalId
          : (selectedHospitalRef.current?.id ?? null),
      selectedDoctorId:
        overrides?.selectedDoctorId !== undefined
          ? overrides.selectedDoctorId
          : (selectedDoctorRef.current?.id ?? null),
      selectedDate:
        overrides?.selectedDate !== undefined
          ? overrides.selectedDate
          : selectedDateRef.current,
      selectedSlotId:
        overrides?.selectedSlotId !== undefined
          ? overrides.selectedSlotId
          : (selectedSlotRef.current?.id ?? null),
      patientName:
        overrides?.patientName !== undefined
          ? overrides.patientName
          : patientNameRef.current,
      languageCode:
        overrides?.languageCode ?? selectedLangRef.current.code,
      messages: overrides?.messages ?? messagesRef.current,
      updatedAt: new Date().toISOString(),
    };
    saveBookingSession(nextSession);
    if (syncToServer && (typeof navigator === "undefined" || navigator.onLine)) {
      void fetch("/api/conversation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookingSession: nextSession }),
      }).catch(() => {});
    }
  };

  const appendChatTurns = (
    userText?: string,
    assistantText?: string,
    langCode: string = selectedLangRef.current.code,
  ) => {
    const now = new Date().toISOString();
    const additions: ChatTurn[] = [];
    if (userText && userText.trim()) {
      additions.push({
        role: "user",
        text: userText.trim(),
        language: langCode,
        timestamp: now,
      });
    }
    if (assistantText && assistantText.trim()) {
      additions.push({
        role: "assistant",
        text: assistantText.trim(),
        language: langCode,
        timestamp: now,
      });
    }
    if (additions.length === 0) return;
    const nextMessages = [...messagesRef.current, ...additions].slice(-60);
    messagesRef.current = nextMessages;
    setMessages(nextMessages);
    persistBookingSession({ messages: nextMessages });
  };

  const clearBookingChat = () => {
    const emptyMessages: ChatTurn[] = [];
    messagesRef.current = emptyMessages;
    setMessages(emptyMessages);
    setAssistantNote("");
    persistBookingSession({
      ...createEmptyBookingSession(selectedLangRef.current.code),
      step: bookingStepRef.current,
      selectedHospitalId: selectedHospitalRef.current?.id ?? null,
      selectedDoctorId: selectedDoctorRef.current?.id ?? null,
      selectedDate: selectedDateRef.current,
      selectedSlotId: selectedSlotRef.current?.id ?? null,
      patientName: patientNameRef.current,
      messages: emptyMessages,
    });
  };

  const restoreSessionFromState = (state: CareCallDatabaseState) => {
    if (restoredSessionRef.current) return;
    restoredSessionRef.current = true;

    const localSession = loadBookingSession();
    const serverSession = state.conversations?.bookingSession;

    const pickSession = (): SavedBookingSession | null => {
      if (!localSession && !serverSession) return null;
      if (localSession && !serverSession) return localSession;
      if (!localSession && serverSession) return serverSession;
      if (localSession && serverSession) {
        const localHasContent =
          localSession.messages.length > 0 ||
          Boolean(localSession.selectedHospitalId) ||
          localSession.step !== "hospital";
        const serverHasContent =
          serverSession.messages.length > 0 ||
          Boolean(serverSession.selectedHospitalId) ||
          serverSession.step !== "hospital";
        if (localHasContent && !serverHasContent) return localSession;
        if (!localHasContent && serverHasContent) return serverSession;
        return localSession.updatedAt >= serverSession.updatedAt
          ? localSession
          : serverSession;
      }
      return null;
    };

    const session = pickSession();
    if (!session) return;

    if (
      !initialLangCode &&
      !loadPreferredWelcomeLanguage() &&
      (session.languageCode === "te" ||
        session.languageCode === "hi" ||
        session.languageCode === "en")
    ) {
      const restoredLang = findSupportedLanguage(session.languageCode);
      setSelectedLang(restoredLang);
      selectedLangRef.current = restoredLang;
    }

    if (session.patientName) {
      setPatientName(session.patientName);
      patientNameRef.current = session.patientName;
    }

    if (Array.isArray(session.messages) && session.messages.length > 0) {
      setMessages(session.messages);
      messagesRef.current = session.messages;
    }

    if (session.step === "done") {
      setBookingStep("hospital");
      bookingStepRef.current = "hospital";
      return;
    }

    const hosp = session.selectedHospitalId
      ? state.hospitals.find((h) => h.id === session.selectedHospitalId) || null
      : null;
    if (!hosp) return;

    const doc =
      (session.selectedDoctorId
        ? state.doctors.find((d) => d.id === session.selectedDoctorId)
        : null) ||
      state.doctors.find((d) => d.hospitalId === hosp.id) ||
      null;
    if (!doc) return;

    const futureSlots = state.slots.filter(
      (s) => s.doctorId === doc.id && !isSlotInPastIst(s.date, s.time),
    );
    setSelectedHospital(hosp);
    selectedHospitalRef.current = hosp;
    setSelectedDoctor(doc);
    selectedDoctorRef.current = doc;
    setDoctorSlots(futureSlots);
    doctorSlotsRef.current = futureSlots;

    const restoredDate =
      session.selectedDate && futureSlots.some((s) => s.date === session.selectedDate)
        ? session.selectedDate
        : futureSlots.find((s) => s.available)?.date || futureSlots[0]?.date || "";
    setSelectedDate(restoredDate);
    selectedDateRef.current = restoredDate;

    const slot = session.selectedSlotId
      ? futureSlots.find((s) => s.id === session.selectedSlotId && s.available) || null
      : null;

    if (session.step === "confirm" && slot) {
      setSelectedSlot(slot);
      selectedSlotRef.current = slot;
      setSelectedDate(slot.date);
      selectedDateRef.current = slot.date;
      setBookingStep("confirm");
      bookingStepRef.current = "confirm";
    } else if (session.step === "slot" || session.step === "confirm") {
      setBookingStep("slot");
      bookingStepRef.current = "slot";
    }
  };

  const applyAndMirrorState = (nextState: CareCallDatabaseState) => {
    setDbState(nextState);
    dbStateRef.current = nextState;
    saveMirroredBookings(nextState.appointments, nextState.patients);
    saveCachedDirectory({
      hospitals: nextState.hospitals,
      doctors: nextState.doctors,
      slots: nextState.slots,
    });
  };

  const showPlainError = (kind: ElderlyErrorKind, speakError = false) => {
    setErrorKind(kind);
    if (speakError) {
      speakText(getPlainLanguageError(kind, selectedLangRef.current.code), selectedLangRef.current);
    }
  };

  const fetchStateAndSyncMirror = async () => {
    const mirrored = loadMirroredBookings();
    const cachedDir = loadCachedDirectory();
    try {
      const res = await fetch("/api/state");
      if (!res.ok) throw new Error("state_load_failed");
      const serverState = (await res.json()) as CareCallDatabaseState;
      setIsOffline(false);
      setOfflineSavedNotice(false);
      const serverIds = new Set(serverState.appointments.map((a) => a.id));
      const cancelledSet = new Set(
        (mirrored?.cancelledIds || []).map((id) => id.toUpperCase()),
      );
      const missingOnServer = (mirrored?.appointments || []).filter(
        (a) => !serverIds.has(a.id) && !cancelledSet.has(a.id.toUpperCase()),
      );

      if (missingOnServer.length > 0 && mirrored) {
        const syncRes = await fetch("/api/state/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            appointments: missingOnServer,
            patients: mirrored.patients,
          }),
        });
        if (syncRes.ok) {
          const syncedState = (await syncRes.json()) as CareCallDatabaseState;
          applyAndMirrorState(syncedState);
          restoreSessionFromState(syncedState);
          return;
        }
      }

      applyAndMirrorState(serverState);
      restoreSessionFromState(serverState);
    } catch (err) {
      const offline = isNetworkOrOfflineError(err);
      if (offline) setIsOffline(true);

      const fallbackHospitals = dbStateRef.current?.hospitals?.length
        ? dbStateRef.current.hospitals
        : cachedDir?.hospitals || [];
      const fallbackDoctors = dbStateRef.current?.doctors?.length
        ? dbStateRef.current.doctors
        : cachedDir?.doctors || [];
      const fallbackSlots = dbStateRef.current?.slots?.length
        ? dbStateRef.current.slots
        : cachedDir?.slots || [];

      if (fallbackHospitals.length > 0 || mirrored) {
        const offlineState: CareCallDatabaseState = {
          hospitals: fallbackHospitals,
          doctors: fallbackDoctors,
          slots: fallbackSlots,
          patients: mirrored?.patients || [],
          appointments: mirrored?.appointments || [],
        };
        setDbState(offlineState);
        dbStateRef.current = offlineState;
        restoreSessionFromState(offlineState);
      }
      if (offline || fallbackHospitals.length === 0) {
        setErrorKind(offline ? "noInternet" : "assistantFailed");
      }
    }
  };

  useEffect(() => {
    void fetchStateAndSyncMirror();
    fetch("/api/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { groqConfigured?: boolean } | null) => {
        if (data && typeof data.groqConfigured === "boolean") {
          groqConfiguredRef.current = data.groqConfigured;
        }
      })
      .catch(() => {});
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.getVoices();
    }

    const handleOffline = () => {
      setIsOffline(true);
      setErrorKind("noInternet");
    };
    const handleOnline = () => {
      setIsOffline(false);
      setErrorKind((prev) => (prev === "noInternet" ? null : prev));
      void fetchStateAndSyncMirror();
    };
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, []);

  const unlockAudioPlayback = () => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (AudioCtx) {
        if (!playbackCtxRef.current || playbackCtxRef.current.state === "closed") {
          playbackCtxRef.current = new AudioCtx();
        }
        if (playbackCtxRef.current.state === "suspended") {
          playbackCtxRef.current.resume().catch(() => {});
        }
      }
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.getVoices();
      }
    } catch {
      // ignore unlock errors
    }
  };

  const stopAudioPlayback = () => {
    speechIdRef.current += 1;
    speechQueueRef.current = [];
    isDrainingSpeechRef.current = false;

    if (speechTimerRef.current !== null) {
      window.clearTimeout(speechTimerRef.current);
      speechTimerRef.current = null;
    }
    if (playbackSourceRef.current) {
      try {
        playbackSourceRef.current.stop();
        playbackSourceRef.current.disconnect();
      } catch {
        // ignore
      }
      playbackSourceRef.current = null;
    }
    if (currentAudioRef.current) {
      currentAudioRef.current.pause();
      currentAudioRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    if (activeSpeechResolveRef.current) {
      const resolve = activeSpeechResolveRef.current;
      activeSpeechResolveRef.current = null;
      resolve();
    }
    setIsSpeaking(false);
  };

  const speakChunkWithBrowserSynthesis = (
    cleanText: string,
    lang: SupportedLanguage,
    speechToken: number,
  ): Promise<void> => {
    if (
      typeof window === "undefined" ||
      !("speechSynthesis" in window) ||
      speechIdRef.current !== speechToken
    ) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      let settled = false;
      let safetyTimer: number | null = null;

      const finishSpeech = () => {
        if (settled) return;
        settled = true;
        if (safetyTimer !== null) {
          window.clearTimeout(safetyTimer);
          safetyTimer = null;
        }
        if (activeSpeechResolveRef.current === finishSpeech) {
          activeSpeechResolveRef.current = null;
        }
        resolve();
      };

      activeSpeechResolveRef.current = finishSpeech;

      const startUtterance = () => {
        speechTimerRef.current = null;
        if (speechIdRef.current !== speechToken) {
          finishSpeech();
          return;
        }

        try {
          const synth = window.speechSynthesis;
          const voices = synth.getVoices();
          const langLower = lang.bcp47.toLowerCase();
          const codeLower = lang.code.toLowerCase();
          const matchedVoice =
            voices.find((v) => v.lang.toLowerCase() === langLower) ||
            voices.find((v) => v.lang.toLowerCase().startsWith(`${codeLower}-`)) ||
            voices.find((v) => v.lang.toLowerCase() === codeLower);

          const utterance = new SpeechSynthesisUtterance(cleanText);
          utterance.lang = matchedVoice?.lang || lang.bcp47;
          if (matchedVoice) {
            utterance.voice = matchedVoice;
          }
          utterance.rate = 0.92;
          utterance.pitch = 1.0;
          utterance.onend = finishSpeech;
          utterance.onerror = finishSpeech;

          if (synth.paused) synth.resume();
          synth.speak(utterance);

          const estimatedMs = Math.min(18000, Math.max(2000, cleanText.length * 80));
          safetyTimer = window.setTimeout(finishSpeech, estimatedMs);
        } catch {
          finishSpeech();
        }
      };

      const synth = window.speechSynthesis;
      if (synth.speaking || synth.pending) {
        speechTimerRef.current = window.setTimeout(startUtterance, 40);
      } else {
        startUtterance();
      }
    });
  };

  const playEncodedAudioPromise = async (
    audioBase64: string,
    mimeType: string,
    cleanText: string,
    lang: SupportedLanguage,
    speechToken: number,
  ): Promise<void> => {
    if (speechIdRef.current !== speechToken) return;

    const ctx = playbackCtxRef.current;
    if (ctx && ctx.state !== "closed") {
      try {
        if (ctx.state === "suspended") {
          await ctx.resume();
        }
        const binary = atob(audioBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        const audioBuffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
        if (speechIdRef.current !== speechToken) return;

        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            if (activeSpeechResolveRef.current === finish) {
              activeSpeechResolveRef.current = null;
            }
            resolve();
          };
          activeSpeechResolveRef.current = finish;

          const source = ctx.createBufferSource();
          source.buffer = audioBuffer;
          source.connect(ctx.destination);
          source.onended = () => {
            if (playbackSourceRef.current === source) {
              playbackSourceRef.current = null;
            }
            finish();
          };
          playbackSourceRef.current = source;
          source.start(0);
        });
        return;
      } catch {
        // fallback to Audio element
      }
    }

    try {
      await new Promise<void>((resolve, reject) => {
        if (speechIdRef.current !== speechToken) {
          resolve();
          return;
        }
        const audio = new Audio(`data:${mimeType};base64,${audioBase64}`);
        currentAudioRef.current = audio;
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (currentAudioRef.current === audio) {
            currentAudioRef.current = null;
          }
          if (activeSpeechResolveRef.current === finish) {
            activeSpeechResolveRef.current = null;
          }
          resolve();
        };
        activeSpeechResolveRef.current = finish;
        audio.onended = finish;
        audio.onerror = () => {
          finish();
          reject(new Error("Audio error"));
        };
        audio.play().catch((err) => {
          finish();
          reject(err);
        });
      });
      return;
    } catch {
      if (speechIdRef.current === speechToken) {
        await speakChunkWithBrowserSynthesis(cleanText, lang, speechToken);
      }
    }
  };

  const fetchTtsAudio = async (
    cleanText: string,
    lang: SupportedLanguage,
  ): Promise<{ audioBase64: string; mimeType: string } | null> => {
    if (
      Date.now() < ttsCooldownUntilRef.current ||
      (typeof navigator !== "undefined" && !navigator.onLine)
    ) {
      return null;
    }
    try {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: cleanText,
          languageName: lang.name,
          languageCode: lang.code,
        }),
        signal: AbortSignal.timeout(7000),
      });
      if (res.status === 429) {
        ttsCooldownUntilRef.current = Date.now() + 60_000;
        return null;
      }
      if (!res.ok) return null;
      const data = (await res.json()) as {
        audioBase64?: string | null;
        mimeType?: string;
      };
      if (!data.audioBase64) return null;
      return {
        audioBase64: data.audioBase64,
        mimeType: data.mimeType || "audio/mpeg",
      };
    } catch {
      return null;
    }
  };

  const drainSpeechQueue = async (
    lang: SupportedLanguage,
    speechToken: number,
    forceSpeak = false,
  ) => {
    if (isDrainingSpeechRef.current) return;
    isDrainingSpeechRef.current = true;
    try {
      while (
        speechQueueRef.current.length > 0 &&
        speechIdRef.current === speechToken &&
        (forceSpeak || readAloudRef.current)
      ) {
        const nextItem = speechQueueRef.current.shift();
        if (!nextItem) break;
        setIsSpeaking(true);

        const audioPayload = nextItem.audioPromise
          ? await nextItem.audioPromise
          : null;
        if (
          speechIdRef.current !== speechToken ||
          (!forceSpeak && !readAloudRef.current)
        ) {
          break;
        }
        if (audioPayload) {
          await playEncodedAudioPromise(
            audioPayload.audioBase64,
            audioPayload.mimeType,
            nextItem.text,
            lang,
            speechToken,
          );
        } else {
          await speakChunkWithBrowserSynthesis(nextItem.text, lang, speechToken);
        }
      }
    } finally {
      isDrainingSpeechRef.current = false;
      if (
        speechIdRef.current === speechToken &&
        speechQueueRef.current.length === 0
      ) {
        setIsSpeaking(false);
      }
    }
  };

  const speakText = (
    text: string,
    lang: SupportedLanguage = selectedLangRef.current,
    forceSpeak = false,
  ) => {
    stopVoiceListening();
    const cleanText = sanitizeSpeechText(text);
    if ((!forceSpeak && !readAloudRef.current) || !cleanText) return;

    unlockAudioPlayback();
    stopAudioPlayback();
    const speechToken = speechIdRef.current;
    const audioPromise =
      Date.now() < ttsCooldownUntilRef.current
        ? null
        : fetchTtsAudio(cleanText, lang);
    speechQueueRef.current.push({ text: cleanText, audioPromise });
    setIsSpeaking(true);
    if (!isDrainingSpeechRef.current) {
      void drainSpeechQueue(lang, speechToken, forceSpeak);
    }
  };

  const handleLanguageChange = (code: ElderlyLangCode) => {
    unlockAudioPlayback();
    const lang = findSupportedLanguage(code);
    setSelectedLang(lang);
    selectedLangRef.current = lang;
    savePreferredWelcomeLanguage(code);
    onLanguageChange?.(code);
    persistBookingSession({ languageCode: lang.code });

    if (bookingStep === "confirm" && selectedHospital && selectedDoctor && selectedSlot) {
      speakText(
        buildBookingReadbackSpeech(
          {
            hospitalName: selectedHospital.name,
            doctorName: selectedDoctor.name,
            date: selectedSlot.date,
            time: selectedSlot.time,
          },
          lang.code,
        ),
        lang,
      );
    } else if (bookingStep === "done" && confirmedBooking) {
      speakText(
        buildBookingConfirmationSpeech(confirmedBooking, lang.code),
        lang,
      );
    } else {
      const nextCopy = getElderlyCopy(lang.code);
      setAssistantNote("");
      speakText(
        bookingStep === "slot" ? nextCopy.step2Heading : lang.greeting,
        lang,
      );
    }
  };

  const enterStep2WithHospital = async (
    hospital: HospitalRecord,
    preferredDoctor?: DoctorRecord,
    autoSpokenHint?: string,
  ): Promise<string> => {
    setErrorKind(null);
    setDuplicateConflict(null);
    setOfflineSavedNotice(false);
    setEmergencyBanner(null);
    setLiveWebResults([]);
    setLiveWebUnavailable(false);
    const state = dbStateRef.current;
    const doc =
      preferredDoctor ||
      state?.doctors.find((d) => d.hospitalId === hospital.id) ||
      state?.doctors[0] ||
      null;

    setSelectedHospital(hospital);
    selectedHospitalRef.current = hospital;
    setSelectedDoctor(doc);
    selectedDoctorRef.current = doc;
    setSelectedSlot(null);
    selectedSlotRef.current = null;
    setBookingStep("slot");
    bookingStepRef.current = "slot";
    setActiveTab("book");

    if (!doc) {
      setDoctorSlots([]);
      persistBookingSession({
        step: "slot",
        selectedHospitalId: hospital.id,
        selectedDoctorId: null,
        selectedDate: "",
        selectedSlotId: null,
      });
      return `${hospital.name}`;
    }

    const applyDoctorSlots = (slotsList: SlotRecord[]): string => {
      const futureSlots = slotsList.filter(
        (s) => !isSlotInPastIst(s.date, s.time),
      );
      setDoctorSlots(futureSlots);
      doctorSlotsRef.current = futureSlots;
      const firstDate =
        futureSlots.find((s) => s.available)?.date || futureSlots[0]?.date || "";
      setSelectedDate(firstDate);
      selectedDateRef.current = firstDate;

      persistBookingSession({
        step: "slot",
        selectedHospitalId: hospital.id,
        selectedDoctorId: doc.id,
        selectedDate: firstDate,
        selectedSlotId: null,
      });

      const activeLang = selectedLangRef.current;
      const activeCopy = getElderlyCopy(activeLang.code);
      const speakMsg =
        autoSpokenHint ||
        `${hospital.name}. ${doc.name}. ${activeCopy.step2Heading}.`;
      setAssistantNote("");
      speakText(speakMsg, activeLang);
      return speakMsg;
    };

    const cachedFuture = (dbStateRef.current?.slots || []).filter(
      (s) => s.doctorId === doc.id && !isSlotInPastIst(s.date, s.time),
    );
    if (
      typeof navigator !== "undefined" &&
      !navigator.onLine &&
      cachedFuture.length > 0
    ) {
      setIsOffline(true);
      return applyDoctorSlots(cachedFuture);
    }

    setLoadingSlots(true);
    try {
      const res = await fetch(
        `/api/slots?doctorId=${encodeURIComponent(doc.id)}&includeUnavailable=1`,
      );
      if (!res.ok) throw new Error("slots_fetch_failed");
      const data = (await res.json()) as { slots?: SlotRecord[] };
      return applyDoctorSlots(data.slots || []);
    } catch (err) {
      if (cachedFuture.length > 0) {
        const msg = applyDoctorSlots(cachedFuture);
        if (isNetworkOrOfflineError(err)) {
          setIsOffline(true);
        }
        return msg;
      } else {
        showPlainError(classifyApiFailure(err, "slotsLoadFailed"));
        return "";
      }
    } finally {
      setLoadingSlots(false);
    }
  };

  const enterStep3WithSlot = (
    slot: SlotRecord,
    hospitalOverride?: HospitalRecord,
    doctorOverride?: DoctorRecord,
  ): string => {
    const hosp = hospitalOverride || selectedHospitalRef.current;
    const doc = doctorOverride || selectedDoctorRef.current;
    if (!hosp || !doc) return "";

    if (!slot.available) {
      const alts = getNearestAlternativeSlots(
        doctorSlotsRef.current,
        slot.date,
        slot.time,
        3,
      );
      setDuplicateConflict({ alternatives: alts });
      showPlainError("slotTaken", true);
      return "";
    }

    setErrorKind(null);
    setDuplicateConflict(null);
    setSelectedSlot(slot);
    selectedSlotRef.current = slot;
    setSelectedDate(slot.date);
    selectedDateRef.current = slot.date;
    setBookingStep("confirm");
    bookingStepRef.current = "confirm";
    setAssistantNote("");

    persistBookingSession({
      step: "confirm",
      selectedHospitalId: hosp.id,
      selectedDoctorId: doc.id,
      selectedDate: slot.date,
      selectedSlotId: slot.id,
    });

    const activeLang = selectedLangRef.current;
    const readback = buildBookingReadbackSpeech(
      {
        hospitalName: hosp.name,
        doctorName: doc.name,
        date: slot.date,
        time: slot.time,
      },
      activeLang.code,
    );
    speakText(readback, activeLang, true);
    return readback;
  };

  const enterStep3WithLiveHospital = (item: LiveHospitalItem): string => {
    setErrorKind(null);
    setDuplicateConflict(null);
    setOfflineSavedNotice(false);
    setEmergencyBanner(null);
    setSelectedHospital(null);
    selectedHospitalRef.current = null;
    setSelectedDoctor(null);
    selectedDoctorRef.current = null;
    setSelectedSlot(null);
    selectedSlotRef.current = null;
    setSelectedLiveRequest(item);
    selectedLiveRequestRef.current = item;
    setBookingStep("confirm");
    bookingStepRef.current = "confirm";
    setActiveTab("book");
    setAssistantNote("");

    const activeLang = selectedLangRef.current;
    const readback = buildLiveRequestReadbackSpeech(
      {
        hospitalName: item.name,
        city: item.city,
      },
      activeLang.code,
    );
    speakText(readback, activeLang, true);
    return readback;
  };

  useEffect(() => {
    if (locationState) {
      setManualLocationInput(locationState.query || "");
    }
  }, [locationState?.query]);

  useEffect(() => {
    if (pendingLiveRequest) {
      enterStep3WithLiveHospital(pendingLiveRequest);
      onClearPendingLiveRequest?.();
    }
  }, [pendingLiveRequest]);

  useEffect(() => {
    if (pendingVerifiedHospitalId && dbState?.hospitals?.length) {
      const target = dbState.hospitals.find(
        (h) => h.id === pendingVerifiedHospitalId,
      );
      if (target) {
        void enterStep2WithHospital(target);
      }
      onClearPendingVerifiedHospitalId?.();
    }
  }, [pendingVerifiedHospitalId, dbState?.hospitals]);

  const confirmCurrentBooking = async () => {
    const liveReq = selectedLiveRequestRef.current;
    if (liveReq && !isConfirming) {
      setIsConfirming(true);
      setErrorKind(null);
      setDuplicateConflict(null);
      setOfflineSavedNotice(false);
      const typedPatientName =
        patientNameRef.current.trim() || "Walk-in Patient";

      const saveOfflineLiveRequest = () => {
        const currentState = dbStateRef.current;
        const localReq: AppointmentRecord = {
          id: `APT-REQ-${Date.now()}`,
          patientId: "PAT-LOCAL",
          patientName: typedPatientName,
          patientPhone: "",
          doctorId: "LIVE-REQUEST",
          doctorName:
            [liveReq.city, liveReq.area].filter(Boolean).join(" · ") ||
            "Live web result",
          speciality: liveReq.specialities?.[0] || "General",
          hospitalName: liveReq.name,
          slotId: "REQUEST-BY-PHONE",
          date: "",
          time: "To be confirmed by phone",
          status: "request",
          bookingType: "phone_confirmation_request",
          sourceUrl: liveReq.sourceUrl,
          ...(liveReq.city ? { city: liveReq.city } : {}),
          ...(liveReq.phone ? { hospitalPhone: liveReq.phone } : {}),
          note: "Request this appointment — we will confirm by phone; no slot is guaranteed",
          createdAt: new Date().toISOString(),
        };
        if (currentState) {
          applyAndMirrorState({
            ...currentState,
            appointments: [localReq, ...currentState.appointments],
          });
        }
        setConfirmedBooking(localReq);
        setSelectedLiveRequest(null);
        selectedLiveRequestRef.current = null;
        setBookingStep("done");
        bookingStepRef.current = "done";
        setOfflineSavedNotice(true);
        onAppointmentChange?.();
        const activeLang = selectedLangRef.current;
        speakText(
          buildBookingConfirmationSpeech(localReq, activeLang.code),
          activeLang,
          true,
        );
      };

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setIsOffline(true);
        saveOfflineLiveRequest();
        setIsConfirming(false);
        return;
      }

      try {
        const res = await fetch("/api/appointments", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            patientName: typedPatientName,
            preferredLanguage: selectedLangRef.current.name,
            liveHospitalRequest: {
              name: liveReq.name,
              city: liveReq.city,
              area: liveReq.area,
              speciality: liveReq.specialities?.[0],
              sourceUrl: liveReq.sourceUrl,
              phone: liveReq.phone,
            },
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          appointment?: AppointmentRecord;
          state?: CareCallDatabaseState;
        };
        if (!res.ok || !data.appointment) {
          throw new Error("live_request_save_failed");
        }
        if (data.state) {
          applyAndMirrorState(data.state);
        }
        setConfirmedBooking(data.appointment);
        setSelectedLiveRequest(null);
        selectedLiveRequestRef.current = null;
        setBookingStep("done");
        bookingStepRef.current = "done";
        onAppointmentChange?.();
        const activeLang = selectedLangRef.current;
        speakText(
          buildBookingConfirmationSpeech(data.appointment, activeLang.code),
          activeLang,
          true,
        );
      } catch (err) {
        if (isNetworkOrOfflineError(err)) {
          setIsOffline(true);
          saveOfflineLiveRequest();
        } else {
          showPlainError("bookingSaveFailed", true);
        }
      } finally {
        setIsConfirming(false);
      }
      return;
    }

    const hosp = selectedHospitalRef.current;
    const doc = selectedDoctorRef.current;
    const slot = selectedSlotRef.current;
    if (!hosp || !doc || !slot || isConfirming) return;

    setIsConfirming(true);
    setErrorKind(null);
    setDuplicateConflict(null);
    setOfflineSavedNotice(false);

    const typedPatientName = patientNameRef.current.trim() || "Walk-in Patient";
    const existingDuplicate = findDuplicateAppointment(
      dbStateRef.current?.appointments || [],
      {
        patientName: typedPatientName,
        doctorId: doc.id,
        date: slot.date,
        time: slot.time,
      },
    );
    if (existingDuplicate) {
      const alts = getNearestAlternativeSlots(
        doctorSlotsRef.current,
        slot.date,
        slot.time,
        3,
      );
      setDuplicateConflict({
        existingAppointment: existingDuplicate,
        alternatives: alts,
      });
      showPlainError("duplicateBooking", true);
      setIsConfirming(false);
      return;
    }

    const saveOfflineLocalBooking = () => {
      const currentState = dbStateRef.current;
      const localAppt: AppointmentRecord = {
        id: `APT-LOCAL-${Date.now()}`,
        patientId: "PAT-LOCAL",
        patientName: typedPatientName,
        patientPhone: "",
        doctorId: doc.id,
        doctorName: doc.name,
        speciality: doc.speciality,
        hospitalName: hosp.name,
        slotId: slot.id,
        date: slot.date,
        time: slot.time,
        status: "confirmed",
        createdAt: new Date().toISOString(),
      };
      if (currentState) {
        applyAndMirrorState({
          ...currentState,
          slots: currentState.slots.map((s) =>
            s.id === slot.id ? { ...s, available: false } : s,
          ),
          appointments: [localAppt, ...currentState.appointments],
        });
      }
      setConfirmedBooking(localAppt);
      setBookingStep("done");
      bookingStepRef.current = "done";
      setOfflineSavedNotice(true);
      persistBookingSession({ step: "done", selectedSlotId: slot.id });
      onAppointmentChange?.();
      const activeLang = selectedLangRef.current;
      speakText(
        buildBookingConfirmationSpeech(localAppt, activeLang.code),
        activeLang,
        true,
      );
    };

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setIsOffline(true);
      saveOfflineLocalBooking();
      setIsConfirming(false);
      return;
    }

    let responseStatus: number | undefined;
    let responseCode: string | undefined;
    try {
      const res = await fetch("/api/appointments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patientName: typedPatientName,
          preferredLanguage: selectedLangRef.current.name,
          doctorId: doc.id,
          slotId: slot.id,
        }),
      });
      responseStatus = res.status;
      const data = (await res.json().catch(() => ({}))) as {
        appointment?: AppointmentRecord;
        state?: CareCallDatabaseState;
        code?: string;
        existingAppointment?: AppointmentRecord;
        alternatives?: SlotRecord[];
      };
      if (!res.ok || !data.appointment) {
        responseCode = data.code;
        if (res.status === 409) {
          const alts = Array.isArray(data.alternatives)
            ? data.alternatives
            : getNearestAlternativeSlots(
                doctorSlotsRef.current,
                slot.date,
                slot.time,
                3,
              );
          setDuplicateConflict({
            existingAppointment: data.existingAppointment,
            alternatives: alts,
          });
        }
        throw new Error("booking_save_failed");
      }

      if (data.state) {
        applyAndMirrorState(data.state);
      }
      setConfirmedBooking(data.appointment);
      setBookingStep("done");
      bookingStepRef.current = "done";
      persistBookingSession({ step: "done", selectedSlotId: slot.id });
      onAppointmentChange?.();

      const activeLang = selectedLangRef.current;
      speakText(
        buildBookingConfirmationSpeech(data.appointment, activeLang.code),
        activeLang,
        true,
      );
    } catch (err) {
      if (isNetworkOrOfflineError(err)) {
        setIsOffline(true);
        saveOfflineLocalBooking();
      } else {
        showPlainError(
          classifyApiFailure(
            err,
            "bookingSaveFailed",
            typeof navigator !== "undefined" ? navigator.onLine : true,
            responseStatus,
            responseCode,
          ),
          responseStatus === 409,
        );
      }
    } finally {
      setIsConfirming(false);
    }
  };

  const declineConfirmationAndGoBack = () => {
    stopAudioPlayback();
    setDuplicateConflict(null);
    if (selectedLiveRequestRef.current) {
      setSelectedLiveRequest(null);
      selectedLiveRequestRef.current = null;
      setBookingStep("hospital");
      bookingStepRef.current = "hospital";
      persistBookingSession({ step: "hospital" });
      const activeLang = selectedLangRef.current;
      speakText(getElderlyCopy(activeLang.code).step1Heading, activeLang);
      return;
    }
    setBookingStep("slot");
    bookingStepRef.current = "slot";
    persistBookingSession({ step: "slot" });
    const activeLang = selectedLangRef.current;
    const activeCopy = getElderlyCopy(activeLang.code);
    speakText(activeCopy.cancelledStep3Prompt, activeLang);
  };

  const resetToStep1 = () => {
    stopAudioPlayback();
    setSelectedHospital(null);
    selectedHospitalRef.current = null;
    setSelectedDoctor(null);
    selectedDoctorRef.current = null;
    setSelectedSlot(null);
    selectedSlotRef.current = null;
    setSelectedLiveRequest(null);
    selectedLiveRequestRef.current = null;
    setSelectedDate("");
    selectedDateRef.current = "";
    setConfirmedBooking(null);
    setDuplicateConflict(null);
    setOfflineSavedNotice(false);
    setFilteredHospitalIds(null);
    setLiveHospitals([]);
    setLiveWebResults([]);
    setLiveWebUnavailable(false);
    setAssistantNote("");
    setErrorKind(null);
    setEmergencyBanner(null);
    setBookingStep("hospital");
    bookingStepRef.current = "hospital";
    setActiveTab("book");
    persistBookingSession({
      step: "hospital",
      selectedHospitalId: null,
      selectedDoctorId: null,
      selectedDate: "",
      selectedSlotId: null,
    });
  };

  const queryCareCallBrain = async (
    textToSend: string,
    activeLang: SupportedLanguage,
  ): Promise<{
    reply: string;
    toolEvents: ToolEvent[];
    emergencyAlert?: { triggered: boolean; message?: string };
  }> => {
    const res = await fetch("/api/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: textToSend,
        languageCode: activeLang.code,
        languageName: activeLang.name,
        history: buildApiHistory(messagesRef.current, 12),
        activeLocation: locationState?.query || userLocation?.label || "",
      }),
    });

    if (!res.ok || !res.body) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      const apiErr = new Error(
        errData.error || "Unable to reach CareCall assistant.",
      ) as Error & { status?: number };
      apiErr.status = res.status;
      throw apiErr;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finalReply = "";
    let finalTools: ToolEvent[] = [];
    let emergencyAlert: { triggered: boolean; message?: string } | undefined;

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const ev = JSON.parse(trimmed) as {
        type?: string;
        reply?: string;
        toolEvents?: ToolEvent[];
        emergencyAlert?: { triggered: boolean; message?: string };
        state?: CareCallDatabaseState;
        error?: string;
      };
      if (ev.type === "error") {
        throw new Error(ev.error || "CareCall error");
      }
      if (ev.type === "tools" && ev.toolEvents) {
        finalTools = ev.toolEvents;
        if (ev.state) applyAndMirrorState(ev.state);
      }
      if (ev.type === "reply") {
        finalReply = ev.reply || "";
        if (ev.toolEvents) finalTools = ev.toolEvents;
        if (ev.emergencyAlert) emergencyAlert = ev.emergencyAlert;
        if (ev.state) applyAndMirrorState(ev.state);
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) handleLine(line);
    }
    if (buffer.trim()) handleLine(buffer);

    return { reply: finalReply, toolEvents: finalTools, emergencyAlert };
  };

  const handleVoiceOrTextCommand = async (rawInput?: string) => {
    const textToSend = (rawInput ?? inputText).trim();
    if (!textToSend || isSendingRef.current) return;
    isSendingRef.current = true;
    setIsSending(true);

    unlockAudioPlayback();
    stopAudioPlayback();
    setErrorKind(null);
    if (!rawInput) setInputText("");

    const activeLang = selectedLangRef.current;
    const step = bookingStepRef.current;
    const currentHospitals = dbStateRef.current?.hospitals || [];
    const currentDoctors = dbStateRef.current?.doctors || [];

    // Step 3 fast confirmation voice/tap check (before hitting chat if clear yes/no)
    if (step === "confirm") {
      const intent = detectConfirmationIntent(textToSend);
      if (intent === "yes") {
        isSendingRef.current = false;
        setIsSending(false);
        const hosp = selectedHospitalRef.current;
        const doc = selectedDoctorRef.current;
        const slot = selectedSlotRef.current;
        const liveReq = selectedLiveRequestRef.current;
        await confirmCurrentBooking();
        if (liveReq) {
          appendChatTurns(
            textToSend,
            buildBookingConfirmationSpeech(
              {
                hospitalName: liveReq.name,
                doctorName: liveReq.city || "Live web result",
                date: "",
                time: "To be confirmed by phone",
                patientName: patientNameRef.current.trim() || "Walk-in Patient",
                status: "request",
                bookingType: "phone_confirmation_request",
              },
              activeLang.code,
            ),
            activeLang.code,
          );
        } else if (hosp && doc && slot) {
          appendChatTurns(
            textToSend,
            buildBookingConfirmationSpeech(
              {
                hospitalName: hosp.name,
                doctorName: doc.name,
                date: slot.date,
                time: slot.time,
                patientName: patientNameRef.current.trim() || "Walk-in Patient",
                status: "confirmed",
              },
              activeLang.code,
            ),
            activeLang.code,
          );
        }
        return;
      }
      if (intent === "no") {
        isSendingRef.current = false;
        setIsSending(false);
        const wasLiveReq = Boolean(selectedLiveRequestRef.current);
        declineConfirmationAndGoBack();
        appendChatTurns(
          textToSend,
          wasLiveReq
            ? getElderlyCopy(activeLang.code).step1Heading
            : getElderlyCopy(activeLang.code).cancelledStep3Prompt,
          activeLang.code,
        );
        return;
      }
    }

    // Step 2 fast slot voice match
    if (step === "slot") {
      const matchedSlot = matchSlotFromVoice(textToSend, doctorSlotsRef.current);
      if (matchedSlot) {
        isSendingRef.current = false;
        setIsSending(false);
        const readback = enterStep3WithSlot(matchedSlot);
        appendChatTurns(textToSend, readback, activeLang.code);
        return;
      }
      if (detectConfirmationIntent(textToSend) === "no") {
        isSendingRef.current = false;
        setIsSending(false);
        resetToStep1();
        appendChatTurns(
          textToSend,
          getElderlyCopy(activeLang.code).step1Heading,
          activeLang.code,
        );
        return;
      }
    }

    try {
      // Run Groq-backed CareCall brain (with built-in emergency & Olostep support)
      const brainPrompt =
        step === "slot" && selectedDoctorRef.current
          ? `${textToSend} (for ${selectedDoctorRef.current.name} at ${selectedHospitalRef.current?.name || ""})`
          : textToSend;

      const result = await queryCareCallBrain(brainPrompt, activeLang);

      if (result.emergencyAlert?.triggered && result.emergencyAlert.message) {
        setEmergencyBanner(result.emergencyAlert.message);
        appendChatTurns(textToSend, result.emergencyAlert.message, activeLang.code);
        speakText(result.emergencyAlert.message, activeLang, true);
        return;
      }

      // Check direct hospital/doctor match from spoken text
      const directMatch = matchHospitalFromVoice(
        textToSend,
        currentHospitals,
        currentDoctors,
      );
      if (directMatch && step === "hospital") {
        const spokenHint = await enterStep2WithHospital(
          directMatch.hospital,
          directMatch.doctor,
        );
        appendChatTurns(
          textToSend,
          result.reply || spokenHint,
          activeLang.code,
        );
        return;
      }

      // Inspect tool events from Groq brain
      const foundHospitals: HospitalRecord[] = [];
      const foundLiveHospitals: LiveHospitalItem[] = [];
      const foundLiveWeb: LiveWebHospitalFallback[] = [];
      let liveUnavailableFromBrain = false;
      let foundBooked: AppointmentRecord | null = null;
      let bookingConflictPayload: {
        code?: string;
        existingAppointment?: AppointmentRecord;
        alternatives?: SlotRecord[];
      } | null = null;

      onLocationToolEvents?.(result.toolEvents);

      for (const ev of result.toolEvents) {
        const res = ev.result as Record<string, unknown> | undefined;
        if (!res) continue;
        if (ev.name === "find_hospitals") {
          if (typeof res.olostepDiagnostic === "string" && res.olostepDiagnostic) {
            console.log(`[CareCall] olostep=${res.olostepDiagnostic}`);
          }
          if (Array.isArray(res.hospitals)) {
            foundHospitals.push(...(res.hospitals as HospitalRecord[]));
          }
          if (Array.isArray(res.liveHospitals)) {
            foundLiveHospitals.push(...(res.liveHospitals as LiveHospitalItem[]));
          }
          if (res.liveWebResult && typeof res.liveWebResult === "object") {
            foundLiveWeb.push(res.liveWebResult as LiveWebHospitalFallback);
          }
          if (
            res.liveWebStatus === "unconfigured" ||
            res.liveWebStatus === "error"
          ) {
            liveUnavailableFromBrain = true;
          }
        }
        if (ev.name === "book_appointment") {
          if (res.appointment) {
            foundBooked = res.appointment as AppointmentRecord;
          } else if (
            res.code === "DUPLICATE_BOOKING" ||
            res.code === "SLOT_UNAVAILABLE"
          ) {
            bookingConflictPayload = {
              code: String(res.code),
              existingAppointment: res.existingAppointment as
                | AppointmentRecord
                | undefined,
              alternatives: Array.isArray(res.alternatives)
                ? (res.alternatives as SlotRecord[])
                : [],
            };
          }
        }
      }

      if (bookingConflictPayload) {
        setDuplicateConflict({
          existingAppointment: bookingConflictPayload.existingAppointment,
          alternatives: bookingConflictPayload.alternatives || [],
        });
        showPlainError(
          bookingConflictPayload.code === "DUPLICATE_BOOKING"
            ? "duplicateBooking"
            : "slotTaken",
          false,
        );
        appendChatTurns(textToSend, result.reply, activeLang.code);
        speakText(result.reply, activeLang);
        return;
      }

      if (foundBooked) {
        setDuplicateConflict(null);
        setConfirmedBooking(foundBooked);
        setBookingStep("done");
        bookingStepRef.current = "done";
        persistBookingSession({ step: "done", selectedSlotId: foundBooked.slotId });
        onAppointmentChange?.();
        const confSpeech = buildBookingConfirmationSpeech(
          foundBooked,
          activeLang.code,
        );
        appendChatTurns(textToSend, result.reply || confSpeech, activeLang.code);
        speakText(confSpeech, activeLang, true);
        return;
      }

      if (foundLiveWeb.length > 0 && foundHospitals.length === 0) {
        setLiveHospitals(foundLiveHospitals);
        setLiveWebResults(foundLiveWeb);
        setLiveWebUnavailable(false);
        setFilteredHospitalIds(null);
        setAssistantNote("");
        const liveMsg = `${foundLiveWeb[0].label}. ${foundLiveWeb[0].text}`;
        appendChatTurns(textToSend, liveMsg, activeLang.code);
        speakText(liveMsg, activeLang);
        return;
      }

      if (liveUnavailableFromBrain && foundHospitals.length === 0) {
        setLiveHospitals([]);
        setLiveWebResults([]);
        setLiveWebUnavailable(true);
        setFilteredHospitalIds(null);
      }

      if (step === "hospital" && foundHospitals.length === 1 && foundLiveHospitals.length === 0) {
        const spokenHint = await enterStep2WithHospital(foundHospitals[0]);
        appendChatTurns(
          textToSend,
          result.reply || spokenHint,
          activeLang.code,
        );
        return;
      }

      if (step === "hospital" && (foundHospitals.length >= 1 || foundLiveHospitals.length > 0 || foundLiveWeb.length > 0)) {
        if (foundHospitals.length >= currentHospitals.length || foundHospitals.length === 0) {
          setFilteredHospitalIds(null);
          setSelectedCityFilter("All");
        } else {
          setFilteredHospitalIds(foundHospitals.map((h) => h.id));
          if (new Set(foundHospitals.map((h) => h.city)).size > 1) {
            setSelectedCityFilter("All");
          }
        }
        setLiveHospitals(foundLiveHospitals);
        setLiveWebResults(foundLiveWeb);
        setLiveWebUnavailable(liveUnavailableFromBrain && foundLiveWeb.length === 0);
        setAssistantNote(result.reply);
        appendChatTurns(textToSend, result.reply, activeLang.code);
        speakText(result.reply, activeLang);
        return;
      }

      setAssistantNote(result.reply);
      appendChatTurns(textToSend, result.reply, activeLang.code);
      speakText(result.reply, activeLang);
    } catch (err) {
      const fallbackMatch =
        step === "hospital"
          ? matchHospitalFromVoice(textToSend, currentHospitals, currentDoctors)
          : null;
      if (fallbackMatch) {
        const spokenHint = await enterStep2WithHospital(
          fallbackMatch.hospital,
          fallbackMatch.doctor,
        );
        appendChatTurns(textToSend, spokenHint, activeLang.code);
        return;
      }
      const status =
        typeof err === "object" && err !== null && "status" in err
          ? Number((err as { status?: number }).status)
          : undefined;
      const kind = classifyApiFailure(
        err,
        "assistantFailed",
        typeof navigator !== "undefined" ? navigator.onLine : true,
        status,
      );
      if (kind === "noInternet") setIsOffline(true);
      showPlainError(kind, true);
    } finally {
      setIsSending(false);
      isSendingRef.current = false;
    }
  };

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      stopAudioPlayback();
    };
  }, []);

  useEffect(() => {
    if (chatThreadContainerRef.current) {
      chatThreadContainerRef.current.scrollTop =
        chatThreadContainerRef.current.scrollHeight;
    }
  }, [messages.length]);

  const handleCancelAppointment = async (appointmentId: string) => {
    const cancelLocally = () => {
      markBookingCancelled(appointmentId);
      const currentState = dbStateRef.current;
      if (!currentState) return;
      const target = currentState.appointments.find((a) => a.id === appointmentId);
      applyAndMirrorState({
        ...currentState,
        slots: target
          ? currentState.slots.map((s) =>
              s.id === target.slotId ? { ...s, available: true } : s,
            )
          : currentState.slots,
        appointments: currentState.appointments.filter(
          (a) => a.id !== appointmentId,
        ),
      });
      setConfirmCancelId(null);
      if (rescheduleTargetId === appointmentId) setRescheduleTargetId(null);
      if (confirmedBooking?.id === appointmentId) setConfirmedBooking(null);
      onAppointmentChange?.();
    };

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setIsOffline(true);
      cancelLocally();
      return;
    }

    try {
      const res = await fetch(`/api/appointments/${appointmentId}/cancel`, {
        method: "POST",
      });
      if (!res.ok) throw new Error("cancel_failed");
      const data = (await res.json()) as {
        state?: CareCallDatabaseState;
      };
      markBookingCancelled(appointmentId);
      if (data.state) applyAndMirrorState(data.state);
      setConfirmCancelId(null);
      if (rescheduleTargetId === appointmentId) setRescheduleTargetId(null);
      if (confirmedBooking?.id === appointmentId) setConfirmedBooking(null);
      onAppointmentChange?.();
    } catch (err) {
      if (isNetworkOrOfflineError(err)) {
        setIsOffline(true);
        cancelLocally();
      } else {
        showPlainError("cancelFailed");
      }
    }
  };

  const openReschedulePicker = async (appt: AppointmentRecord) => {
    setConfirmCancelId(null);
    setErrorKind(null);
    setRescheduleTargetId(appt.id);
    setRescheduleLoading(true);
    setRescheduleSlots([]);
    setRescheduleSelectedDate("");
    setRescheduleSelectedSlotId("");

    const applyPickerSlots = (available: SlotRecord[]) => {
      setRescheduleSlots(available);
      if (available.length > 0) {
        setRescheduleSelectedDate(available[0].date);
        setRescheduleSelectedSlotId(available[0].id);
      }
    };

    const cachedAvailable = (dbStateRef.current?.slots || []).filter(
      (s) => s.doctorId === appt.doctorId && s.available && s.id !== appt.slotId,
    );
    if (
      typeof navigator !== "undefined" &&
      !navigator.onLine &&
      cachedAvailable.length > 0
    ) {
      setIsOffline(true);
      applyPickerSlots(cachedAvailable);
      setRescheduleLoading(false);
      return;
    }

    try {
      const res = await fetch(
        `/api/slots?doctorId=${encodeURIComponent(appt.doctorId)}`,
      );
      if (!res.ok) throw new Error("slots_fetch_failed");
      const data = (await res.json()) as { slots?: SlotRecord[] };
      const available = (data.slots || []).filter(
        (s) => s.available && s.id !== appt.slotId,
      );
      applyPickerSlots(available);
    } catch (err) {
      if (cachedAvailable.length > 0) {
        applyPickerSlots(cachedAvailable);
        if (isNetworkOrOfflineError(err)) setIsOffline(true);
      } else {
        showPlainError(classifyApiFailure(err, "slotsLoadFailed"));
      }
    } finally {
      setRescheduleLoading(false);
    }
  };

  const handleSaveReschedule = async (appointmentId: string) => {
    if (!rescheduleSelectedSlotId || rescheduleSaving) return;
    setRescheduleSaving(true);
    setErrorKind(null);
    setOfflineSavedNotice(false);

    const rescheduleLocally = () => {
      const currentState = dbStateRef.current;
      if (!currentState) return;
      const target = currentState.appointments.find((a) => a.id === appointmentId);
      const newSlot = currentState.slots.find(
        (s) => s.id === rescheduleSelectedSlotId,
      );
      if (!target || !newSlot) return;

      const updated: AppointmentRecord = {
        ...target,
        slotId: newSlot.id,
        date: newSlot.date,
        time: newSlot.time,
        status: "rescheduled",
      };

      applyAndMirrorState({
        ...currentState,
        slots: currentState.slots.map((s) => {
          if (s.id === target.slotId) return { ...s, available: true };
          if (s.id === newSlot.id) return { ...s, available: false };
          return s;
        }),
        appointments: currentState.appointments.map((a) =>
          a.id === appointmentId ? updated : a,
        ),
      });

      setRescheduleTargetId(null);
      setRescheduleSlots([]);
      setConfirmedBooking(updated);
      setBookingStep("done");
      setActiveTab("book");
      setOfflineSavedNotice(true);
      speakText(
        buildBookingConfirmationSpeech(updated, selectedLangRef.current.code),
        selectedLangRef.current,
        true,
      );
      onAppointmentChange?.();
    };

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setIsOffline(true);
      rescheduleLocally();
      setRescheduleSaving(false);
      return;
    }

    try {
      const res = await fetch(
        `/api/appointments/${appointmentId}/reschedule`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ newSlotId: rescheduleSelectedSlotId }),
        },
      );
      if (!res.ok) throw new Error("reschedule_failed");
      const data = (await res.json()) as {
        appointment?: AppointmentRecord;
        state?: CareCallDatabaseState;
      };
      if (data.state) applyAndMirrorState(data.state);
      setRescheduleTargetId(null);
      setRescheduleSlots([]);
      if (data.appointment) {
        setConfirmedBooking(data.appointment);
        setBookingStep("done");
        setActiveTab("book");
        speakText(
          buildBookingConfirmationSpeech(
            data.appointment,
            selectedLangRef.current.code,
          ),
          selectedLangRef.current,
          true,
        );
      }
      onAppointmentChange?.();
    } catch (err) {
      if (isNetworkOrOfflineError(err)) {
        setIsOffline(true);
        rescheduleLocally();
      } else {
        showPlainError("rescheduleFailed");
      }
    } finally {
      setRescheduleSaving(false);
    }
  };

  const allHospitals = dbState?.hospitals || [];
  const allDoctors = dbState?.doctors || [];
  const availableCities = Array.from(new Set(allHospitals.map((h) => h.city)));
  const effectiveCityFilter = locationState
    ? locationState.cityFilter
    : selectedCityFilter;
  const effectiveFilteredIds = locationState
    ? locationState.matchedHospitalIds
    : filteredHospitalIds;
  const effectiveUserLocation = locationState
    ? locationState.userCoords
      ? {
          lat: locationState.userCoords.lat,
          lon: locationState.userCoords.lon,
          label: locationState.query || "Location",
        }
      : null
    : userLocation;
  const effectiveLiveHospitals = locationState
    ? locationState.liveHospitals
    : liveHospitals;
  const effectiveLiveWebResults = locationState
    ? locationState.liveWebResults
    : liveWebResults;
  const effectiveLiveUnavailable = locationState
    ? locationState.liveStatus === "unconfigured" ||
      locationState.liveStatus === "error"
    : liveWebUnavailable;

  const visibleHospitals = filterAndSortHospitals(allHospitals, {
    selectedCity: effectiveCityFilter,
    filteredIds: effectiveFilteredIds,
    userLocation: effectiveUserLocation,
  });

  const activeAppointments = filterUpcomingAppointments(
    dbState?.appointments || [],
  );

  const uniqueSlotDates = Array.from(new Set(doctorSlots.map((s) => s.date)));
  const slotsForSelectedDate = doctorSlots.filter(
    (s) => s.date === selectedDate,
  );

  const orbHue = emergencyBanner ? 140 : isListening ? 195 : isSpeaking ? 25 : 325;

  return (
    <section
      id="carecall"
      aria-label="Laya CareCall"
      className="mx-auto w-full max-w-[980px] text-[18px] leading-relaxed text-[#100d0b]"
    >
      <div className="overflow-hidden rounded-3xl border-2 border-stone-900/15 bg-white shadow-[0_24px_60px_-30px_rgba(16,13,11,0.2)]">
        {/* Top Bar: Language Choice (First Screen & Always Reachable) + My Bookings */}
        <div className="border-b-2 border-stone-200 bg-[#fcfaf7] p-4 sm:p-5">
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                {onBackToHome && (
                  <button
                    type="button"
                    onClick={onBackToHome}
                    className="inline-flex min-h-[54px] items-center gap-2 rounded-2xl border-2 border-stone-800 bg-white px-5 py-2.5 text-lg font-bold text-[#100d0b] hover:bg-stone-100 whitespace-nowrap shrink-0"
                  >
                    <ArrowLeft size={20} />
                    <span>Back to Home</span>
                  </button>
                )}
                <p className="text-lg font-bold text-[#100d0b] mr-1">
                  {copy.chooseLanguageLabel}:
                </p>
                {ELDERLY_LANGUAGE_OPTIONS.map((opt) => {
                  const active = selectedLang.code === opt.code;
                  return (
                    <button
                      key={opt.code}
                      type="button"
                      onClick={() => handleLanguageChange(opt.code)}
                      aria-pressed={active}
                      className={`min-h-[54px] rounded-2xl border-2 px-5 py-2.5 text-xl font-bold whitespace-nowrap shrink-0 ${
                        active
                          ? "border-[#100d0b] bg-[#100d0b] text-white"
                          : "border-stone-400 bg-white text-[#100d0b] hover:border-[#100d0b] hover:bg-stone-100"
                      }`}
                    >
                      {opt.nativeName}
                      {opt.code !== "en" ? ` · ${opt.englishName}` : ""}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => {
                  unlockAudioPlayback();
                  if (readAloud) {
                    readAloudRef.current = false;
                    stopAudioPlayback();
                    setReadAloud(false);
                  } else {
                    readAloudRef.current = true;
                    setReadAloud(true);
                  }
                }}
                className={`inline-flex min-h-[54px] items-center gap-2 rounded-2xl border-2 px-4 py-2.5 text-lg font-bold whitespace-nowrap shrink-0 ${
                  readAloud
                    ? "border-[#0b5d4e] bg-teal-50 text-[#0b5d4e]"
                    : "border-stone-400 bg-white text-[#100d0b]"
                }`}
              >
                {readAloud ? <Volume2 size={22} /> : <VolumeX size={22} />}
                <span>{readAloud ? copy.voiceOnLabel : copy.voiceOffLabel}</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setActiveTab("book");
                  if (bookingStep === "done") resetToStep1();
                }}
                aria-pressed={activeTab === "book"}
                className={`min-h-[54px] rounded-2xl border-2 px-6 py-2.5 text-lg font-bold whitespace-nowrap shrink-0 ${
                  activeTab === "book"
                    ? "border-[#0b5d4e] bg-[#0b5d4e] text-white"
                    : "border-stone-400 bg-white text-[#100d0b] hover:bg-stone-100"
                }`}
              >
                {copy.voiceTabLabel}
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("appointments")}
                aria-pressed={activeTab === "appointments"}
                className={`min-h-[54px] rounded-2xl border-2 px-6 py-2.5 text-lg font-bold whitespace-nowrap shrink-0 ${
                  activeTab === "appointments"
                    ? "border-[#0b5d4e] bg-[#0b5d4e] text-white"
                    : "border-stone-400 bg-white text-[#100d0b] hover:bg-stone-100"
                }`}
              >
                {copy.bookingsTabLabel(activeAppointments.length)}
              </button>
            </div>
          </div>
        </div>

        {/* Emergency Banner */}
        {emergencyBanner ? (
          <div
            role="alert"
            className="border-b-2 border-red-700 bg-red-50 p-6 text-red-950"
          >
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-1 shrink-0 text-red-800" size={28} />
                <div>
                  <p className="text-xl font-bold text-red-950">
                    {copy.emergencyTitle}
                  </p>
                  <p className="mt-1 text-lg text-red-900">{emergencyBanner}</p>
                </div>
              </div>
              <a
                href="tel:108"
                className="inline-flex min-h-[60px] items-center justify-center gap-2 rounded-2xl bg-red-800 px-6 py-3 text-xl font-bold text-white hover:bg-red-900 whitespace-nowrap shrink-0"
              >
                <PhoneCall size={22} />
                {copy.callAmbulanceBtn}
              </a>
            </div>
          </div>
        ) : null}

        {(plainErrorText || errorKind) ? (
          <div
            role="alert"
            data-testid="plain-error-banner"
            className="border-b-2 border-amber-700 bg-amber-50 px-6 py-4 text-lg font-semibold text-[#100d0b]"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-lg font-bold text-amber-900">
                {plainErrorText || (errorKind ? copy.errors[errorKind] : "")}
              </p>
              <button
                type="button"
                onClick={() => {
                  setPlainErrorText(null);
                  setErrorKind(null);
                  setDuplicateConflict(null);
                }}
                className="rounded-xl border border-stone-400 bg-white px-4 py-1.5 text-base font-bold text-stone-800 hover:bg-stone-100 shrink-0"
              >
                Dismiss
              </button>
            </div>
            {duplicateConflict ? (
              <div
                data-testid="duplicate-conflict-details"
                className="mt-4 rounded-xl border border-amber-300 bg-white p-4 space-y-3"
              >
                {duplicateConflict.existingAppointment ? (
                  <p className="text-base font-semibold text-[#100d0b]">
                    Existing booking: {duplicateConflict.existingAppointment.doctorName} ·{" "}
                    {duplicateConflict.existingAppointment.hospitalName} ·{" "}
                    {formatBookingDateHuman(duplicateConflict.existingAppointment.date)} at{" "}
                    {duplicateConflict.existingAppointment.time}
                    {hasProvidedPatientName(duplicateConflict.existingAppointment.patientName)
                      ? ` (${duplicateConflict.existingAppointment.patientName.trim()})`
                      : ""}
                  </p>
                ) : null}
                {duplicateConflict.alternatives.length > 0 ? (
                  <div className="space-y-2">
                    <p className="text-sm font-bold uppercase tracking-wider text-[#0b5d4e]">
                      Nearest open times:
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {duplicateConflict.alternatives.map((alt) => (
                        <button
                          key={alt.id}
                          type="button"
                          onClick={() => {
                            setDuplicateConflict(null);
                            setErrorKind(null);
                            enterStep3WithSlot(alt);
                          }}
                          className="rounded-xl border-2 border-[#0b5d4e] bg-teal-50 px-4 py-2 text-base font-bold text-[#0b5d4e] hover:bg-[#0b5d4e] hover:text-white tabular-nums"
                        >
                          {formatBookingDateHuman(alt.date)} · {alt.time}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : isOffline ? (
          <div
            role="status"
            data-testid="offline-banner"
            className="border-b-2 border-amber-700 bg-amber-50 px-6 py-4 text-lg font-semibold text-[#100d0b]"
          >
            {offlineSavedNotice ? copy.offlineSavedNotice : copy.errors.noInternet}
          </div>
        ) : null}

        {/* APPOINTMENTS SCREEN */}
        {activeTab === "appointments" ? (
          <div className="p-6 sm:p-8">
            <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
              <h2 className="text-2xl font-bold text-[#100d0b] sm:text-3xl">
                {copy.bookingsHeading}
              </h2>
              <button
                type="button"
                onClick={resetToStep1}
                className="min-h-[56px] rounded-2xl bg-[#100d0b] px-6 py-3 text-lg font-bold text-white hover:bg-stone-800 whitespace-nowrap shrink-0"
              >
                {copy.voiceTabLabel}
              </button>
            </div>

            {activeAppointments.length === 0 ? (
              <div className="rounded-2xl border-2 border-stone-300 bg-[#fcfaf7] p-8 text-center">
                <p className="text-xl font-bold text-[#100d0b]">
                  {copy.bookingsEmptyTitle}
                </p>
                <p className="mt-2 text-lg text-stone-700">
                  {copy.bookingsEmptyHint}
                </p>
              </div>
            ) : (
              <div className="space-y-5">
                {activeAppointments.map((appt) => {
                  const isRescheduling = rescheduleTargetId === appt.id;
                  const isPhoneRequest =
                    appt.bookingType === "phone_confirmation_request" ||
                    appt.status === "request";
                  const uniqueReschedDates = Array.from(
                    new Set(rescheduleSlots.map((s) => s.date)),
                  );
                  const slotsForDate = rescheduleSlots.filter(
                    (s) => s.date === rescheduleSelectedDate,
                  );

                  return (
                    <div
                      key={appt.id}
                      data-testid={`appointment-card-${appt.id}`}
                      className="rounded-2xl border-2 border-stone-300 bg-[#fcfaf7] p-6"
                    >
                      <div className="grid gap-4 sm:grid-cols-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-lg font-semibold text-stone-700">
                              {copy.hospitalLabel}
                            </p>
                            {isPhoneRequest ? (
                              <span className="rounded-full bg-amber-100 px-3 py-0.5 text-sm font-bold text-amber-900">
                                Request · Confirm by phone
                              </span>
                            ) : null}
                          </div>
                          <p className="text-2xl font-bold text-[#100d0b]">
                            {appt.hospitalName}
                          </p>
                          <p className="mt-2 text-xl font-bold text-[#0b5d4e]">
                            {appt.doctorName}
                          </p>
                          {appt.hospitalPhone ? (
                            <p className="mt-1 text-base font-semibold text-amber-900">
                              Phone (unverified): {appt.hospitalPhone}
                            </p>
                          ) : null}
                          {appt.sourceUrl ? (
                            <a
                              href={appt.sourceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-1 inline-block text-sm font-bold text-[#0b5d4e] underline break-all"
                            >
                              Source: {appt.sourceUrl}
                            </a>
                          ) : null}
                          {hasProvidedPatientName(appt.patientName) ? (
                            <p className="mt-1 text-base font-semibold text-stone-700">
                              {copy.patientLabel}: {appt.patientName.trim()}
                            </p>
                          ) : null}
                        </div>
                        <div className="tabular-nums">
                          <p className="text-lg font-semibold text-stone-700">
                            {copy.dateLabel} & {copy.timeLabel}
                          </p>
                          <p className="text-2xl font-bold text-[#100d0b]">
                            {isPhoneRequest || !appt.date
                              ? "Confirm by phone"
                              : formatBookingDateHuman(appt.date)}
                          </p>
                          <p className="text-2xl font-bold text-[#0b5d4e]">
                            {isPhoneRequest
                              ? "No slot is guaranteed"
                              : appt.time}
                          </p>
                        </div>
                      </div>

                      {isRescheduling ? (
                        <div
                          data-testid="reschedule-panel"
                          className="mt-6 rounded-2xl border-2 border-[#0b5d4e] bg-white p-5"
                        >
                          <p className="text-xl font-bold text-[#100d0b]">
                            {copy.step2Heading}
                          </p>
                          {rescheduleLoading ? (
                            <p className="mt-3 text-lg text-stone-700">
                              {copy.checkingText}
                            </p>
                          ) : rescheduleSlots.length === 0 ? (
                            <p className="mt-3 text-lg text-stone-700">
                              {copy.noSlotsForDoctor}
                            </p>
                          ) : (
                            <div className="mt-4 space-y-4">
                              <div>
                                <p className="mb-2 text-lg font-bold text-stone-800">
                                  {copy.dateLabel}
                                </p>
                                <div className="flex flex-wrap gap-3">
                                  {uniqueReschedDates.map((dStr) => {
                                    const active = dStr === rescheduleSelectedDate;
                                    return (
                                      <button
                                        key={dStr}
                                        type="button"
                                        onClick={() => {
                                          setRescheduleSelectedDate(dStr);
                                          const first = rescheduleSlots.find(
                                            (s) => s.date === dStr,
                                          );
                                          setRescheduleSelectedSlotId(
                                            first?.id || "",
                                          );
                                        }}
                                        className={`min-h-[56px] rounded-xl border-2 px-5 py-3 text-lg font-bold transition-colors ${
                                          active
                                            ? "border-[#100d0b] bg-[#100d0b] text-white"
                                            : "border-stone-400 bg-white text-[#100d0b] hover:bg-stone-100"
                                        }`}
                                      >
                                        {formatBookingDateHuman(dStr)}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>

                              <div>
                                <p className="mb-2 text-lg font-bold text-stone-800">
                                  {copy.timeLabel}
                                </p>
                                <div className="flex flex-wrap gap-3">
                                  {slotsForDate.map((slot) => {
                                    const active =
                                      slot.id === rescheduleSelectedSlotId;
                                    return (
                                      <button
                                        key={slot.id}
                                        type="button"
                                        onClick={() =>
                                          setRescheduleSelectedSlotId(slot.id)
                                        }
                                        className={`min-h-[56px] rounded-xl border-2 px-5 py-3 text-lg font-bold transition-colors tabular-nums ${
                                          active
                                            ? "border-[#0b5d4e] bg-[#0b5d4e] text-white"
                                            : "border-[#0b5d4e] bg-teal-50 text-[#0b5d4e] hover:bg-teal-100"
                                        }`}
                                      >
                                        {slot.time} · {copy.periods[slot.period]}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            </div>
                          )}

                          <div className="mt-5 flex flex-wrap gap-3">
                            {rescheduleSlots.length > 0 && (
                              <button
                                type="button"
                                disabled={
                                  !rescheduleSelectedSlotId || rescheduleSaving
                                }
                                onClick={() => handleSaveReschedule(appt.id)}
                                className="min-h-[56px] rounded-xl bg-[#0b5d4e] px-6 py-3 text-lg font-bold text-white hover:bg-[#094a3e] disabled:opacity-50"
                              >
                                {rescheduleSaving
                                  ? copy.savingText
                                  : copy.saveNewTimeBtn}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setRescheduleTargetId(null)}
                              className="min-h-[56px] rounded-xl border-2 border-stone-400 bg-white px-5 py-3 text-lg font-bold text-[#100d0b] hover:bg-stone-100"
                            >
                              {copy.keepBookingBtn}
                            </button>
                          </div>
                        </div>
                      ) : null}

                      <div className="mt-5 flex flex-wrap items-center gap-3 border-t-2 border-stone-200 pt-4">
                        {!isPhoneRequest ? (
                          <button
                            type="button"
                            onClick={() => openReschedulePicker(appt)}
                            className="min-h-[56px] rounded-xl border-2 border-[#100d0b] bg-white px-5 py-3 text-lg font-bold text-[#100d0b] hover:bg-stone-100"
                          >
                            {copy.changeTimeBtn}
                          </button>
                        ) : null}

                        {confirmCancelId === appt.id ? (
                          <div className="flex flex-wrap items-center gap-3">
                            <button
                              type="button"
                              onClick={() => handleCancelAppointment(appt.id)}
                              className="min-h-[56px] rounded-xl bg-red-800 px-5 py-3 text-lg font-bold text-white hover:bg-red-900"
                            >
                              {copy.confirmCancelBtn}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmCancelId(null)}
                              className="min-h-[56px] rounded-xl border-2 border-stone-400 bg-white px-5 py-3 text-lg font-bold text-[#100d0b] hover:bg-stone-100"
                            >
                              {copy.keepBookingBtn}
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmCancelId(appt.id)}
                            className="inline-flex min-h-[56px] items-center gap-2 rounded-xl border-2 border-red-700 bg-white px-5 py-3 text-lg font-bold text-red-800 hover:bg-red-50"
                          >
                            <XCircle size={20} />
                            {copy.cancelVisitBtn}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : bookingStep === "done" && confirmedBooking ? (
          /* CONFIRMED SCREEN */
          <div
            data-testid="booking-confirmation"
            role="status"
            aria-live="polite"
            className="bg-teal-50/70 p-6 sm:p-10"
          >
            <div className="flex items-center gap-3 text-[#0b5d4e]">
              <CheckCircle2 size={36} className="shrink-0" />
              <h2 className="text-2xl font-bold text-[#100d0b] sm:text-3xl">
                {confirmedBooking.bookingType === "phone_confirmation_request" ||
                confirmedBooking.status === "request"
                  ? "Appointment Request Saved"
                  : confirmedBooking.status === "rescheduled"
                    ? copy.rescheduledTitle
                    : copy.confirmedTitle}
              </h2>
            </div>

            {confirmedBooking.bookingType === "phone_confirmation_request" ||
            confirmedBooking.status === "request" ? (
              <p className="mt-3 rounded-xl border border-amber-400 bg-amber-50 px-4 py-3 text-lg font-semibold text-amber-950">
                Request this appointment — we will confirm by phone; no slot is guaranteed.
              </p>
            ) : null}

            <div className="mt-6 grid gap-4 sm:grid-cols-2">
              <div className="rounded-2xl border-2 border-[#0b5d4e]/30 bg-white p-5">
                <p className="text-lg font-semibold text-stone-700">
                  {copy.hospitalLabel}
                </p>
                <p className="mt-1 text-2xl font-bold text-[#100d0b]">
                  {confirmedBooking.hospitalName}
                </p>
                {confirmedBooking.sourceUrl ? (
                  <a
                    href={confirmedBooking.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-2 inline-block text-sm font-bold text-[#0b5d4e] underline break-all"
                  >
                    Source: {confirmedBooking.sourceUrl}
                  </a>
                ) : null}
              </div>
              <div className="rounded-2xl border-2 border-[#0b5d4e]/30 bg-white p-5">
                <p className="text-lg font-semibold text-stone-700">
                  {confirmedBooking.bookingType === "phone_confirmation_request" ||
                  confirmedBooking.status === "request"
                    ? "Location & Source"
                    : copy.doctorLabel}
                </p>
                <p className="mt-1 text-2xl font-bold text-[#100d0b]">
                  {confirmedBooking.doctorName}
                </p>
                {confirmedBooking.hospitalPhone ? (
                  <p className="mt-1 text-base font-semibold text-amber-900">
                    Phone (unverified): {confirmedBooking.hospitalPhone}
                  </p>
                ) : null}
              </div>
              <div className="rounded-2xl border-2 border-[#0b5d4e]/30 bg-white p-5">
                <p className="text-lg font-semibold text-stone-700">
                  {copy.dateLabel}
                </p>
                <p className="mt-1 text-2xl font-bold text-[#100d0b] tabular-nums">
                  {confirmedBooking.bookingType === "phone_confirmation_request" ||
                  confirmedBooking.status === "request" ||
                  !confirmedBooking.date
                    ? "Confirm by phone"
                    : formatBookingDateHuman(confirmedBooking.date)}
                </p>
              </div>
              <div className="rounded-2xl border-2 border-[#0b5d4e]/30 bg-white p-5">
                <p className="text-lg font-semibold text-stone-700">
                  {copy.timeLabel}
                </p>
                <p className="mt-1 text-3xl font-bold text-[#0b5d4e] tabular-nums">
                  {confirmedBooking.time}
                </p>
              </div>
              {hasProvidedPatientName(confirmedBooking.patientName) ? (
                <div
                  data-testid="confirmation-patient-name"
                  className="rounded-2xl border-2 border-[#0b5d4e]/30 bg-white p-5 sm:col-span-2"
                >
                  <p className="text-lg font-semibold text-stone-700">
                    {copy.patientLabel}
                  </p>
                  <p className="mt-1 text-2xl font-bold text-[#100d0b]">
                    {confirmedBooking.patientName.trim()}
                  </p>
                </div>
              ) : null}
            </div>

            <div className="mt-8 flex flex-wrap gap-4">
              <button
                type="button"
                onClick={() =>
                  speakText(
                    buildBookingConfirmationSpeech(
                      confirmedBooking,
                      selectedLang.code,
                    ),
                    selectedLang,
                    true,
                  )
                }
                className="inline-flex min-h-[60px] items-center gap-2 rounded-2xl border-2 border-[#100d0b] bg-white px-6 py-3 text-xl font-bold text-[#100d0b] hover:bg-stone-100"
              >
                <Volume2 size={24} />
                {copy.listenAgainBtn}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("appointments")}
                className="min-h-[60px] rounded-2xl bg-[#0b5d4e] px-7 py-3 text-xl font-bold text-white hover:bg-[#094a3e]"
              >
                {copy.viewBookingsBtn}
              </button>
              <button
                type="button"
                onClick={resetToStep1}
                className="min-h-[60px] rounded-2xl border-2 border-stone-400 bg-white px-6 py-3 text-xl font-bold text-[#100d0b] hover:bg-stone-100"
              >
                {copy.bookAnotherBtn}
              </button>
            </div>
          </div>
        ) : (
          /* 3-STEP ELDERLY-FIRST BOOKING FLOW */
          <div className="p-6 sm:p-8">
            {/* Voice Controls + Step Title */}
            <div className="mb-6 flex flex-col gap-5 rounded-2xl bg-[#100d0b] p-5 text-white sm:flex-row sm:items-center sm:justify-between sm:p-6">
              <div className="flex items-center gap-4">
                <div className="relative h-[84px] w-[84px] shrink-0">
                  <VoicePoweredOrb
                    hue={orbHue}
                    enableVoiceControl={isListening}
                    isSpeaking={isSpeaking}
                    audioStream={micStream}
                    voiceSensitivity={1.6}
                    maxRotationSpeed={1.3}
                    maxHoverIntensity={0.85}
                  />
                </div>
                <div>
                  <p className="text-xl font-bold text-white">
                    {isListening
                      ? copy.listeningText
                      : isTranscribing
                        ? copy.understandingText
                        : isSpeaking
                          ? copy.speakingText
                          : isSending
                            ? copy.checkingText
                            : selectedLang.nativeName}
                  </p>
                  <p className="mt-1 text-lg text-stone-200">{copy.voiceHint}</p>
                </div>
              </div>

              <button
                type="button"
                onClick={toggleMicrophone}
                disabled={isTranscribing || isSending}
                aria-pressed={isListening}
                className={`flex min-h-[64px] items-center justify-center gap-3 rounded-2xl px-7 py-4 text-xl font-bold transition-all whitespace-nowrap shrink-0 disabled:opacity-60 ${
                  isListening
                    ? "bg-red-700 text-white animate-pulse"
                    : "bg-[#0b5d4e] text-white hover:bg-[#094a3e]"
                }`}
              >
                {isListening ? (
                  <>
                    <MicOff size={24} />
                    <span>Listening... (Tap to stop)</span>
                  </>
                ) : (
                  <>
                    <Mic size={24} />
                    <span>Tap to Speak</span>
                  </>
                )}
              </button>
            </div>

            {/* Optional simple text input so every voice step can also be typed */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleVoiceOrTextCommand();
              }}
              className="mb-8 flex flex-col gap-3 sm:flex-row"
            >
              <label htmlFor="carecall-message-input" className="sr-only">
                {copy.orTypePlaceholder}
              </label>
              <input
                id="carecall-message-input"
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                placeholder={copy.orTypePlaceholder}
                className="min-h-[58px] flex-1 rounded-2xl border-2 border-stone-400 bg-white px-5 text-lg font-medium text-[#100d0b] placeholder:text-stone-600 focus:border-[#0b5d4e] focus:outline-none"
              />
              <button
                type="submit"
                disabled={isSending || !inputText.trim()}
                aria-label={copy.sendBtn}
                className="inline-flex min-h-[58px] items-center justify-center gap-2 rounded-2xl bg-[#100d0b] px-7 text-xl font-bold text-white hover:bg-stone-800 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <Send size={20} />
                <span>{copy.sendBtn}</span>
              </button>
            </form>

            {messages.length > 0 ? (
              <div className="mb-6 rounded-2xl border-2 border-stone-200 bg-[#fcfaf7] p-4 sm:p-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-base font-bold uppercase tracking-wider text-stone-600">
                    Conversation
                  </p>
                  <button
                    type="button"
                    onClick={clearBookingChat}
                    className="rounded-xl border border-stone-300 bg-white px-3.5 py-1.5 text-sm font-bold text-stone-700 hover:bg-stone-100"
                  >
                    Clear Chat
                  </button>
                </div>
                <div
                  ref={chatThreadContainerRef}
                  data-testid="booking-chat-thread"
                  className="max-h-[260px] space-y-3 overflow-y-auto pr-1"
                >
                  {messages.map((turn, idx) => (
                    <div
                      key={`${turn.timestamp}-${idx}`}
                      data-testid={`booking-chat-turn-${turn.role}`}
                      className={`flex ${
                        turn.role === "user" ? "justify-end" : "justify-start"
                      }`}
                    >
                      {turn.role === "user" ? (
                        <div className="max-w-[85%] rounded-2xl bg-[#100d0b] px-4 py-3 text-lg font-medium text-white">
                          <p className="mb-0.5 text-xs font-bold uppercase tracking-wider text-stone-300">
                            You
                          </p>
                          <p>{turn.text}</p>
                        </div>
                      ) : (
                        <div className="flex w-full items-start justify-between gap-3 rounded-2xl border-2 border-[#0b5d4e]/30 bg-teal-50/70 p-4">
                          <div>
                            <p className="mb-0.5 text-xs font-bold uppercase tracking-wider text-[#0b5d4e]">
                              CareCall
                            </p>
                            <p className="text-lg font-medium text-[#100d0b]">
                              {turn.text}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => speakText(turn.text, selectedLang, true)}
                            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border border-[#0b5d4e] bg-white px-3 py-1.5 text-sm font-bold text-[#0b5d4e] hover:bg-teal-50"
                          >
                            <Volume2 size={18} />
                            <span>{copy.listenAgainBtn}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ) : assistantNote ? (
              <div className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border-2 border-[#0b5d4e]/30 bg-teal-50/70 p-5">
                <p className="text-xl font-medium text-[#100d0b]">
                  {assistantNote}
                </p>
                <button
                  type="button"
                  onClick={() => speakText(assistantNote, selectedLang, true)}
                  className="inline-flex min-h-[52px] items-center gap-2 rounded-xl border-2 border-[#0b5d4e] bg-white px-4 py-2 text-lg font-bold text-[#0b5d4e] hover:bg-teal-50 whitespace-nowrap shrink-0"
                >
                  <Volume2 size={20} />
                  {copy.listenAgainBtn}
                </button>
              </div>
            ) : null}

            {/* STEP 1: CHOOSE HOSPITAL */}
            {bookingStep === "hospital" ? (
              <div data-testid="step-choose-hospital">
                <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-2xl font-bold text-[#100d0b] sm:text-3xl">
                      {copy.step1Heading}
                    </h2>
                    <p className="mt-1 text-lg text-stone-700">{copy.step1Hint}</p>
                  </div>
                  {(effectiveFilteredIds ||
                  effectiveCityFilter !== "All" ||
                  Boolean(locationState?.query)) ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (onClearLocation) {
                          onClearLocation();
                        } else {
                          setFilteredHospitalIds(null);
                          setSelectedCityFilter("All");
                          setUserLocation(null);
                          setManualLocationInput("");
                          setLiveHospitals([]);
                          setLiveWebResults([]);
                          setLiveWebUnavailable(false);
                        }
                      }}
                      className="min-h-[52px] rounded-xl border-2 border-[#100d0b] bg-white px-5 py-2 text-lg font-bold text-[#100d0b] hover:bg-stone-100"
                    >
                      {copy.showAllHospitalsBtn}
                    </button>
                  ) : null}
                </div>

                {/* CITY FILTER CHIPS */}
                {availableCities.length > 0 ? (
                  <div
                    className="mb-5 flex flex-wrap items-center gap-2"
                    role="group"
                    aria-label="Filter hospitals by city"
                    data-testid="booking-city-filters"
                  >
                    <button
                      type="button"
                      aria-pressed={effectiveCityFilter === "All"}
                      onClick={() => {
                        if (onSelectCityChip) {
                          onSelectCityChip("All");
                        } else {
                          setSelectedCityFilter("All");
                          setFilteredHospitalIds(null);
                          setLiveHospitals([]);
                          setLiveWebResults([]);
                          setLiveWebUnavailable(false);
                        }
                      }}
                      className={`min-h-[44px] rounded-full border-2 px-4 py-1.5 text-base font-bold transition-colors ${
                        effectiveCityFilter === "All"
                          ? "border-[#0b5d4e] bg-[#0b5d4e] text-white"
                          : "border-stone-300 bg-white text-[#100d0b] hover:border-[#0b5d4e]"
                      }`}
                    >
                      All Cities ({allHospitals.length})
                    </button>
                    {availableCities.map((city) => {
                      const count = allHospitals.filter((h) => h.city === city).length;
                      const active = effectiveCityFilter === city;
                      return (
                        <button
                          key={city}
                          type="button"
                          aria-pressed={active}
                          onClick={() => {
                            if (onSelectCityChip) {
                              onSelectCityChip(city);
                            } else {
                              setSelectedCityFilter(city);
                            }
                          }}
                          className={`min-h-[44px] rounded-full border-2 px-4 py-1.5 text-base font-bold transition-colors ${
                            active
                              ? "border-[#0b5d4e] bg-[#0b5d4e] text-white"
                              : "border-stone-300 bg-white text-[#100d0b] hover:border-[#0b5d4e]"
                          }`}
                        >
                          {city} ({count})
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {/* LOCATION & MANUAL AREA STEP */}
                <div className="mb-6 rounded-2xl border-2 border-stone-300 bg-[#fcfaf7] p-5">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-xl font-bold text-[#100d0b]">
                        Find hospitals near you
                      </p>
                      <p className="mt-1 text-base text-stone-700">
                        Share your location or enter any city across India to view verified hospitals and live web results.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {(effectiveUserLocation || locationState?.query || effectiveCityFilter !== "All") ? (
                        <button
                          type="button"
                          onClick={() => {
                            if (onClearLocation) {
                              onClearLocation();
                            } else {
                              setUserLocation(null);
                              setManualLocationInput("");
                              setFilteredHospitalIds(null);
                              setSelectedCityFilter("All");
                              setLiveHospitals([]);
                              setLiveWebResults([]);
                              setLiveWebUnavailable(false);
                              setAssistantNote("Showing verified hospitals across all cities.");
                            }
                          }}
                          className="min-h-[48px] rounded-xl border-2 border-stone-400 bg-white px-4 py-2 text-base font-bold text-[#100d0b] hover:bg-stone-100"
                        >
                          Clear location
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => {
                          if (onUseLocation) {
                            onUseLocation();
                            return;
                          }
                          if (!navigator.geolocation) {
                            setAssistantNote("Location is not supported by your browser. Showing hospitals across all cities.");
                            return;
                          }
                          setAssistantNote("Detecting your location...");
                          navigator.geolocation.getCurrentPosition(
                            async (pos) => {
                              const lat = pos.coords.latitude;
                              const lon = pos.coords.longitude;
                              try {
                                const res = await fetch(`/api/hospitals?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`);
                                if (res.ok) {
                                  const data = (await res.json()) as HospitalSearchApiResponse;
                                  const next = normalizeHospitalSearchResponse(
                                    data,
                                    data.resolvedLocation || "Current Location",
                                    resolveKnownLocationCenter(data.resolvedLocation || ""),
                                    { lat, lon },
                                    getPlainLanguageError("liveSearchUnavailable", selectedLangRef.current.code),
                                  );
                                  setUserLocation({ lat, lon, label: next.query || "Current Location" });
                                  setLiveHospitals(next.liveHospitals);
                                  setLiveWebResults(next.liveWebResults);
                                  setLiveWebUnavailable(next.liveStatus === "unconfigured" || next.liveStatus === "error");
                                  setAssistantNote(next.statusNote);
                                }
                              } catch {
                                setUserLocation({ lat, lon, label: "Current Location" });
                                setAssistantNote("Location shared successfully. Hospitals sorted by distance.");
                              }
                            },
                            (err) => {
                              console.warn("Geolocation error:", err);
                              setUserLocation(null);
                              setAssistantNote("Location unavailable or denied. Showing hospitals across all cities — choose a city or enter your area below.");
                            },
                            { timeout: 8000, maximumAge: 60000 }
                          );
                        }}
                        className="inline-flex min-h-[56px] items-center justify-center gap-2 rounded-xl bg-[#0b5d4e] px-6 py-3 text-lg font-bold text-white transition-colors hover:bg-[#094a3e] whitespace-nowrap shrink-0"
                      >
                        <Hospital size={22} />
                        <span>Use my location</span>
                      </button>
                    </div>
                  </div>

                  <div className="mt-4 pt-4 border-t border-stone-200">
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const query = manualLocationInput.trim();
                        if (!query) return;
                        if (onSearchLocation) {
                          await onSearchLocation(query);
                          return;
                        }
                        setAssistantNote(`Searching hospitals near ${query}...`);
                        const matched = resolveKnownLocationCenter(query);
                        if (matched) {
                          setUserLocation({ lat: matched.lat, lon: matched.lon, label: query });
                          setSelectedCityFilter(matched.city || "All");
                        } else {
                          setUserLocation(null);
                          setSelectedCityFilter("All");
                        }

                        try {
                          const url = matched
                            ? `/api/hospitals?location=${encodeURIComponent(query)}&lat=${matched.lat}&lon=${matched.lon}`
                            : `/api/hospitals?location=${encodeURIComponent(query)}`;
                          const res = await fetch(url);
                          if (res.ok) {
                            const data = (await res.json()) as HospitalSearchApiResponse;
                            const next = normalizeHospitalSearchResponse(
                              data,
                              query,
                              matched,
                              null,
                              getPlainLanguageError("liveSearchUnavailable", selectedLangRef.current.code),
                            );
                            setLiveHospitals(next.liveHospitals);
                            setLiveWebResults(next.liveWebResults);
                            setLiveWebUnavailable(next.liveStatus === "unconfigured" || next.liveStatus === "error");
                            setFilteredHospitalIds(next.matchedHospitalIds);
                            setAssistantNote(next.statusNote);
                          }
                        } catch {
                          setLiveHospitals([]);
                          setLiveWebResults([]);
                          setLiveWebUnavailable(true);
                          setAssistantNote(
                            getPlainLanguageError("liveSearchUnavailable", selectedLangRef.current.code),
                          );
                        }
                      }}
                      className="flex gap-2"
                    >
                      <input
                        data-testid="booking-location-input"
                        type="text"
                        value={manualLocationInput}
                        onChange={(e) => setManualLocationInput(e.target.value)}
                        placeholder="Or enter city or area (e.g. Vijayawada, Bengaluru, Hyderabad, Delhi)..."
                        className="min-h-[50px] flex-1 rounded-xl border-2 border-stone-300 bg-white px-4 text-base text-[#100d0b] focus:border-[#0b5d4e] focus:outline-none"
                      />
                      <button
                        type="submit"
                        data-testid="booking-set-location-btn"
                        className="min-h-[50px] rounded-xl border-2 border-[#100d0b] bg-white px-5 text-base font-bold text-[#100d0b] hover:bg-stone-100 whitespace-nowrap"
                      >
                        Set Location
                      </button>
                    </form>
                    {locationState?.statusNote ? (
                      <p className="mt-2.5 text-base font-semibold text-[#0b5d4e]">
                        {locationState.statusNote}
                      </p>
                    ) : null}
                  </div>
                </div>

                {effectiveLiveUnavailable && effectiveLiveHospitals.length === 0 && effectiveLiveWebResults.length === 0 ? (
                  <div
                    data-testid="live-web-unavailable-banner"
                    className="mb-6 rounded-2xl border-2 border-amber-500 bg-amber-50 p-5"
                  >
                    <p className="text-lg font-bold text-amber-950">
                      {getPlainLanguageError("liveSearchUnavailable", selectedLang.code)}
                    </p>
                  </div>
                ) : null}

                {(effectiveLiveHospitals.length > 0 || effectiveLiveWebResults.length > 0) ? (
                  <div className="mb-6 space-y-4">
                    <h3 className="text-xl font-bold text-[#100d0b]">
                      Live web results
                    </h3>
                    <p className="text-sm text-stone-700">
                      Live web results are unverified directory additions. Please confirm by phone before booking; no slot is guaranteed.
                    </p>
                    {effectiveLiveHospitals.length > 0 ? (
                      <div className="grid gap-4 sm:grid-cols-2">
                        {effectiveLiveHospitals.map((item) => (
                          <div
                            key={item.id}
                            data-testid="live-web-hospital-result"
                            className="rounded-2xl border-2 border-amber-600 bg-amber-50 p-5 flex flex-col justify-between gap-3"
                          >
                            <div className="space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="rounded-full bg-amber-200 px-3 py-1 text-xs font-bold text-amber-900">
                                  Live web result
                                </span>
                                {item.distanceText ? (
                                  <span className="rounded-full bg-teal-100 px-2.5 py-0.5 text-xs font-bold text-[#0b5d4e]">
                                    {item.distanceText}
                                  </span>
                                ) : null}
                              </div>
                              <p className="text-xl font-bold text-[#100d0b]">
                                {item.name}
                              </p>
                              {(item.area || item.city) ? (
                                <p className="text-base font-medium text-stone-700">
                                  {[item.area, item.city].filter(Boolean).join(", ")}
                                </p>
                              ) : null}
                              {item.specialities && item.specialities.length > 0 ? (
                                <p className="text-sm text-stone-600">
                                  {item.specialities.join(" · ")}
                                </p>
                              ) : null}
                              {item.phone ? (
                                <p className="text-base font-semibold text-amber-900">
                                  Phone (unverified): {item.phone}
                                </p>
                              ) : null}
                              {item.sourceUrl ? (
                                <a
                                  href={item.sourceUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-block text-sm font-bold text-[#0b5d4e] underline break-all"
                                >
                                  Source: {item.sourceUrl}
                                </a>
                              ) : null}
                            </div>
                            <button
                              type="button"
                              onClick={() => enterStep3WithLiveHospital(item)}
                              className="w-full min-h-[50px] rounded-xl bg-[#0b5d4e] px-4 py-2.5 text-base font-bold text-white hover:bg-[#094a3e]"
                            >
                              Request this appointment →
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : (
                      effectiveLiveWebResults.map((live, idx) => (
                        <div
                          key={idx}
                          data-testid="live-web-hospital-result"
                          className="rounded-2xl border-2 border-amber-600 bg-amber-50 p-5 space-y-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="rounded-full bg-amber-200 px-3 py-1 text-xs font-bold text-amber-900">
                              Live web result
                            </span>
                            <span className="text-xs font-semibold text-amber-800">
                              Please confirm by phone before booking; no slot is guaranteed.
                            </span>
                          </div>
                          <p className="text-lg text-[#100d0b]">{live.text}</p>
                          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-amber-200">
                            {live.sourceUrl ? (
                              <a
                                href={live.sourceUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-base font-bold text-[#0b5d4e] underline break-all"
                              >
                                Source: {live.sourceUrl}
                              </a>
                            ) : <span />}
                            <button
                              type="button"
                              onClick={() =>
                                enterStep3WithLiveHospital({
                                  id: `LIVE-SUMMARY-${idx + 1}`,
                                  name:
                                    live.text.split(".")[0]?.trim() ||
                                    locationState?.query ||
                                    "Live Web Hospital",
                                  city: locationState?.query || "",
                                  sourceUrl: live.sourceUrl,
                                  verified: false,
                                  label: "Live web result",
                                })
                              }
                              className="rounded-xl bg-[#0b5d4e] px-4 py-2.5 text-base font-bold text-white hover:bg-[#094a3e]"
                            >
                              Request this appointment →
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                ) : null}

                <div className="grid gap-4 sm:grid-cols-2">
                  {visibleHospitals.map((hospital) => {
                    const doc = allDoctors.find(
                      (d) => d.hospitalId === hospital.id,
                    );
                    const distText = hospital.distanceKm !== undefined
                      ? `${hospital.distanceKm.toFixed(1)} km away`
                      : "";
                    return (
                      <button
                        key={hospital.id}
                        type="button"
                        onClick={() => void enterStep2WithHospital(hospital, doc)}
                        className="flex min-h-[112px] items-start gap-4 rounded-2xl border-2 border-stone-300 bg-[#fcfaf7] p-5 text-left transition-colors hover:border-[#0b5d4e] hover:bg-teal-50/50"
                      >
                        <Hospital
                          size={28}
                          className="mt-1 shrink-0 text-[#0b5d4e]"
                        />
                        <div>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-xl font-bold text-[#100d0b]">
                              {hospital.name}
                            </p>
                            {distText ? (
                              <span className="rounded-full bg-teal-100 px-2.5 py-0.5 text-xs font-bold text-[#0b5d4e]">
                                {distText}
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-1 text-lg text-stone-700">
                            {hospital.area}, {hospital.city}
                          </p>
                          {doc ? (
                            <p className="mt-1 text-lg font-semibold text-[#0b5d4e]">
                              {doc.name} ·{" "}
                              {simplifySpeciality(
                                doc.speciality,
                                selectedLang.code,
                              )}
                            </p>
                          ) : null}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* STEP 2: CHOOSE DATE AND TIME */}
            {bookingStep === "slot" && selectedHospital && selectedDoctor ? (
              <div data-testid="step-choose-slot">
                <div className="mb-5 flex flex-wrap items-center gap-4">
                  <button
                    type="button"
                    onClick={resetToStep1}
                    className="inline-flex min-h-[54px] items-center gap-2 rounded-xl border-2 border-[#100d0b] bg-white px-5 py-2 text-lg font-bold text-[#100d0b] hover:bg-stone-100"
                  >
                    <ArrowLeft size={20} />
                    {copy.backBtn}
                  </button>
                  <div>
                    <h2 className="text-2xl font-bold text-[#100d0b] sm:text-3xl">
                      {copy.step2Heading}
                    </h2>
                    <p className="mt-1 text-lg font-semibold text-[#0b5d4e]">
                      {selectedHospital.name} · {selectedDoctor.name}
                    </p>
                  </div>
                </div>

                <p className="mb-6 text-lg text-stone-700">{copy.step2Hint}</p>

                {loadingSlots ? (
                  <p className="text-xl font-semibold text-stone-700">
                    {copy.checkingText}
                  </p>
                ) : doctorSlots.length === 0 ? (
                  <div className="rounded-2xl border-2 border-stone-300 bg-[#fcfaf7] p-6">
                    <p className="text-xl font-bold text-[#100d0b]">
                      {copy.noSlotsForDoctor}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-6">
                    <div>
                      <p className="mb-3 text-xl font-bold text-[#100d0b]">
                        1. {copy.dateLabel}
                      </p>
                      <div className="flex flex-wrap gap-3">
                        {uniqueSlotDates.map((dateStr) => {
                          const active = dateStr === selectedDate;
                          return (
                            <button
                              key={dateStr}
                              type="button"
                              onClick={() => setSelectedDate(dateStr)}
                              aria-pressed={active}
                              className={`min-h-[60px] rounded-2xl border-2 px-6 py-3 text-xl font-bold transition-colors tabular-nums ${
                                active
                                  ? "border-[#100d0b] bg-[#100d0b] text-white"
                                  : "border-stone-400 bg-white text-[#100d0b] hover:bg-stone-100"
                              }`}
                            >
                              {formatBookingDateHuman(dateStr)}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <p className="mb-3 text-xl font-bold text-[#100d0b]">
                        2. {copy.timeLabel}
                      </p>
                      <div className="grid gap-3 sm:grid-cols-2">
                        {slotsForSelectedDate.map((slot) =>
                          slot.available ? (
                            <button
                              key={slot.id}
                              type="button"
                              onClick={() => enterStep3WithSlot(slot)}
                              className="flex min-h-[68px] items-center justify-center gap-3 rounded-2xl border-2 border-[#0b5d4e] bg-teal-50 px-6 py-4 text-xl font-bold text-[#0b5d4e] transition-colors hover:bg-[#0b5d4e] hover:text-white tabular-nums"
                            >
                              <Calendar size={22} />
                              <span>
                                {slot.time} · {copy.periods[slot.period]}
                              </span>
                            </button>
                          ) : (
                            <button
                              key={slot.id}
                              type="button"
                              disabled
                              aria-disabled="true"
                              data-testid={`slot-unavailable-${slot.id}`}
                              className="flex min-h-[68px] cursor-not-allowed items-center justify-between gap-3 rounded-2xl border-2 border-stone-300 bg-stone-100 px-6 py-4 text-xl font-bold text-stone-500 opacity-75 tabular-nums"
                            >
                              <span className="inline-flex items-center gap-2 line-through">
                                <Calendar size={20} />
                                {slot.time} · {copy.periods[slot.period]}
                              </span>
                              <span className="rounded-full bg-stone-200 px-3 py-1 text-sm font-bold text-stone-700">
                                Unavailable
                              </span>
                            </button>
                          ),
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ) : null}

            {/* STEP 3: CONFIRM (READ ALOUD + BIG YES / NO BUTTONS) */}
            {bookingStep === "confirm" && selectedLiveRequest ? (
              <div data-testid="step-confirm-booking">
                <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      onClick={declineConfirmationAndGoBack}
                      className="inline-flex min-h-[54px] items-center gap-2 rounded-xl border-2 border-[#100d0b] bg-white px-5 py-2 text-lg font-bold text-[#100d0b] hover:bg-stone-100"
                    >
                      <ArrowLeft size={20} />
                      {copy.backBtn}
                    </button>
                    <h2 className="text-2xl font-bold text-[#100d0b] sm:text-3xl">
                      {copy.step3Heading}
                    </h2>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      speakText(
                        buildLiveRequestReadbackSpeech(
                          {
                            hospitalName: selectedLiveRequest.name,
                            city: selectedLiveRequest.city,
                          },
                          selectedLang.code,
                        ),
                        selectedLang,
                        true,
                      )
                    }
                    className="inline-flex min-h-[54px] items-center gap-2 rounded-xl border-2 border-[#0b5d4e] bg-white px-5 py-2 text-lg font-bold text-[#0b5d4e] hover:bg-teal-50"
                  >
                    <Volume2 size={22} />
                    {copy.listenAgainBtn}
                  </button>
                </div>

                <div className="mb-5 rounded-2xl border-2 border-amber-500 bg-amber-50 p-5">
                  <span className="inline-block rounded-full bg-amber-200 px-3 py-1 text-xs font-bold text-amber-950">
                    Live web result
                  </span>
                  <p className="mt-2 text-xl font-bold text-amber-950">
                    Request this appointment — we will confirm by phone; no slot is guaranteed.
                  </p>
                </div>

                <div className="grid gap-4 rounded-2xl border-2 border-stone-300 bg-[#fcfaf7] p-6 sm:grid-cols-2">
                  <div>
                    <p className="text-lg font-semibold text-stone-700">
                      {copy.hospitalLabel}
                    </p>
                    <p className="mt-1 text-2xl font-bold text-[#100d0b]">
                      {selectedLiveRequest.name}
                    </p>
                  </div>
                  <div>
                    <p className="text-lg font-semibold text-stone-700">
                      City & Area
                    </p>
                    <p className="mt-1 text-2xl font-bold text-[#100d0b]">
                      {[selectedLiveRequest.area, selectedLiveRequest.city]
                        .filter(Boolean)
                        .join(", ") || "Live web result"}
                    </p>
                  </div>
                  <div>
                    <p className="text-lg font-semibold text-stone-700">
                      {copy.timeLabel}
                    </p>
                    <p className="mt-1 text-xl font-bold text-amber-900">
                      To be confirmed by phone (no slot guaranteed)
                    </p>
                  </div>
                  {selectedLiveRequest.phone ? (
                    <div>
                      <p className="text-lg font-semibold text-stone-700">
                        Phone (unverified)
                      </p>
                      <p className="mt-1 text-xl font-bold text-[#100d0b]">
                        {selectedLiveRequest.phone}
                      </p>
                    </div>
                  ) : null}
                  {selectedLiveRequest.sourceUrl ? (
                    <div className="sm:col-span-2">
                      <p className="text-lg font-semibold text-stone-700">
                        Source
                      </p>
                      <a
                        href={selectedLiveRequest.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1 inline-block text-base font-bold text-[#0b5d4e] underline break-all"
                      >
                        {selectedLiveRequest.sourceUrl}
                      </a>
                    </div>
                  ) : null}
                </div>

                <div className="mt-5">
                  <label
                    htmlFor="booking-patient-name"
                    className="mb-2 block text-lg font-bold text-[#100d0b]"
                  >
                    {copy.patientLabel} Name (Optional)
                  </label>
                  <input
                    id="booking-patient-name"
                    type="text"
                    value={patientName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPatientName(val);
                      patientNameRef.current = val;
                      persistBookingSession({ patientName: val }, false);
                    }}
                    onBlur={() =>
                      persistBookingSession({ patientName: patientNameRef.current }, true)
                    }
                    placeholder="Enter patient name if you like"
                    className="min-h-[54px] w-full rounded-xl border-2 border-stone-300 bg-white px-4 text-lg font-medium text-[#100d0b] placeholder:text-stone-500 focus:border-[#0b5d4e] focus:outline-none"
                  />
                </div>

                <p className="mt-7 text-2xl font-bold text-[#100d0b] sm:text-3xl">
                  Request this appointment?
                </p>

                <div className="mt-5 grid gap-4 sm:grid-cols-2">
                  <button
                    type="button"
                    data-testid="confirm-booking-yes"
                    disabled={isConfirming}
                    onClick={() => void confirmCurrentBooking()}
                    className="min-h-[72px] rounded-2xl bg-[#0b5d4e] px-6 py-4 text-2xl font-bold text-white transition-colors hover:bg-[#094a3e] disabled:opacity-50"
                  >
                    {isConfirming ? copy.savingText : "Yes, Request Appointment"}
                  </button>
                  <button
                    type="button"
                    data-testid="confirm-booking-no"
                    disabled={isConfirming}
                    onClick={declineConfirmationAndGoBack}
                    className="min-h-[72px] rounded-2xl border-2 border-[#100d0b] bg-white px-6 py-4 text-2xl font-bold text-[#100d0b] transition-colors hover:bg-stone-100"
                  >
                    {copy.backBtn}
                  </button>
                </div>
              </div>
            ) : bookingStep === "confirm" &&
            selectedHospital &&
            selectedDoctor &&
            selectedSlot ? (
              <div data-testid="step-confirm-booking">
                <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      onClick={declineConfirmationAndGoBack}
                      className="inline-flex min-h-[54px] items-center gap-2 rounded-xl border-2 border-[#100d0b] bg-white px-5 py-2 text-lg font-bold text-[#100d0b] hover:bg-stone-100"
                    >
                      <ArrowLeft size={20} />
                      {copy.backBtn}
                    </button>
                    <h2 className="text-2xl font-bold text-[#100d0b] sm:text-3xl">
                      {copy.step3Heading}
                    </h2>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      speakText(
                        buildBookingReadbackSpeech(
                          {
                            hospitalName: selectedHospital.name,
                            doctorName: selectedDoctor.name,
                            date: selectedSlot.date,
                            time: selectedSlot.time,
                          },
                          selectedLang.code,
                        ),
                        selectedLang,
                        true,
                      )
                    }
                    className="inline-flex min-h-[54px] items-center gap-2 rounded-xl border-2 border-[#0b5d4e] bg-white px-5 py-2 text-lg font-bold text-[#0b5d4e] hover:bg-teal-50"
                  >
                    <Volume2 size={22} />
                    {copy.listenAgainBtn}
                  </button>
                </div>

                <div className="grid gap-4 rounded-2xl border-2 border-stone-300 bg-[#fcfaf7] p-6 sm:grid-cols-2">
                  <div>
                    <p className="text-lg font-semibold text-stone-700">
                      {copy.hospitalLabel}
                    </p>
                    <p className="mt-1 text-2xl font-bold text-[#100d0b]">
                      {selectedHospital.name}
                    </p>
                  </div>
                  <div>
                    <p className="text-lg font-semibold text-stone-700">
                      {copy.doctorLabel}
                    </p>
                    <p className="mt-1 text-2xl font-bold text-[#100d0b]">
                      {selectedDoctor.name}
                    </p>
                  </div>
                  <div>
                    <p className="text-lg font-semibold text-stone-700">
                      {copy.dateLabel}
                    </p>
                    <p className="mt-1 text-2xl font-bold text-[#100d0b] tabular-nums">
                      {formatBookingDateHuman(selectedSlot.date)}
                    </p>
                  </div>
                  <div>
                    <p className="text-lg font-semibold text-stone-700">
                      {copy.timeLabel}
                    </p>
                    <p className="mt-1 text-2xl font-bold text-[#0b5d4e] tabular-nums">
                      {selectedSlot.time} · {copy.periods[selectedSlot.period]}
                    </p>
                  </div>
                  {hasProvidedPatientName(patientName) ? (
                    <div className="sm:col-span-2">
                      <p className="text-lg font-semibold text-stone-700">
                        {copy.patientLabel}
                      </p>
                      <p className="mt-1 text-2xl font-bold text-[#100d0b]">
                        {patientName.trim()}
                      </p>
                    </div>
                  ) : null}
                </div>

                <div className="mt-5">
                  <label
                    htmlFor="booking-patient-name"
                    className="mb-2 block text-lg font-bold text-[#100d0b]"
                  >
                    {copy.patientLabel} Name (Optional)
                  </label>
                  <input
                    id="booking-patient-name"
                    type="text"
                    value={patientName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPatientName(val);
                      patientNameRef.current = val;
                      persistBookingSession({ patientName: val }, false);
                    }}
                    onBlur={() => persistBookingSession({ patientName: patientNameRef.current }, true)}
                    placeholder="Enter patient name if you like"
                    className="min-h-[54px] w-full rounded-xl border-2 border-stone-300 bg-white px-4 text-lg font-medium text-[#100d0b] placeholder:text-stone-500 focus:border-[#0b5d4e] focus:outline-none"
                  />
                </div>

                <p className="mt-7 text-2xl font-bold text-[#100d0b] sm:text-3xl">
                  {copy.confirmQuestion}
                </p>

                <div className="mt-5 grid gap-4 sm:grid-cols-2">
                  <button
                    type="button"
                    data-testid="confirm-booking-yes"
                    disabled={isConfirming}
                    onClick={() => void confirmCurrentBooking()}
                    className="min-h-[72px] rounded-2xl bg-[#0b5d4e] px-6 py-4 text-2xl font-bold text-white transition-colors hover:bg-[#094a3e] disabled:opacity-50"
                  >
                    {isConfirming ? copy.savingText : copy.yesConfirmBtn}
                  </button>
                  <button
                    type="button"
                    data-testid="confirm-booking-no"
                    disabled={isConfirming}
                    onClick={declineConfirmationAndGoBack}
                    className="min-h-[72px] rounded-2xl border-2 border-[#100d0b] bg-white px-6 py-4 text-2xl font-bold text-[#100d0b] transition-colors hover:bg-stone-100"
                  >
                    {copy.noBackBtn}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        )}

        {/* Simple 18px Safety Footer */}
        <div className="border-t-2 border-stone-200 bg-[#fcfaf7] px-6 py-4 text-center text-lg font-medium text-stone-700">
          {copy.safetyFooter}
        </div>
      </div>
    </section>
  );
}
