import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Calendar,
  Mic,
  MicOff,
  PhoneCall,
  RotateCcw,
  Send,
  Volume2,
  VolumeX,
} from "lucide-react";
import { VoicePoweredOrb } from "@/components/ui/voice-powered-orb";
import { INDIAN_LANGUAGES, QUICK_PROMPTS_BY_LANGUAGE } from "../data/languages";
import {
  buildApiHistory,
  filterUpcomingAppointments,
  formatBookingDateHuman,
  loadCachedDirectory,
  loadHomeChatHistory,
  loadMirroredBookings,
  markBookingCancelled,
  saveCachedDirectory,
  saveHomeChatHistory,
  saveMirroredBookings,
} from "../utils/bookingPersistence";
import {
  classifyApiFailure,
  getElderlyCopy,
  getPlainLanguageError,
  isNetworkOrOfflineError,
  type ElderlyErrorKind,
  type ElderlyLangCode,
} from "../utils/elderlyFlow";
import { sanitizeSpeechText } from "../utils/speechStream";
import { useSharedVoice } from "../utils/useSharedVoice";

import type {
  AppointmentRecord,
  CareCallDatabaseState,
  ChatTurn,
  SlotRecord,
  SupportedLanguage,
  ToolEvent,
} from "../types/laya";

interface CareCallVoicePanelProps {
  onOpenBooking: () => void;
  onAppointmentChange?: () => void;
}

const PRIMARY_LANGUAGES = INDIAN_LANGUAGES.slice(0, 6);

export function CareCallVoicePanel({
  onOpenBooking,
  onAppointmentChange,
}: CareCallVoicePanelProps) {
  const initialHome = loadHomeChatHistory();
  const initialLang =
    INDIAN_LANGUAGES.find((l) => l.code === initialHome.languageCode) ||
    INDIAN_LANGUAGES[0];

  const [selectedLang, setSelectedLang] =
    useState<SupportedLanguage>(initialLang);
  const [showAllLanguages, setShowAllLanguages] = useState(() =>
    INDIAN_LANGUAGES.slice(6).some((l) => l.code === initialLang.code),
  );
  const [activeTab, setActiveTab] = useState<"voice" | "appointments">("voice");
  const [voiceOn, setVoiceOn] = useState(true);

  const [dbState, setDbState] = useState<CareCallDatabaseState | null>(null);
  const [messages, setMessages] = useState<ChatTurn[]>(initialHome.messages);
  const [lastToolEvents, setLastToolEvents] = useState<ToolEvent[]>([]);
  const [inputText, setInputText] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [emergencyAlert, setEmergencyAlert] = useState<string | null>(null);
  const [plainError, setPlainError] = useState<ElderlyErrorKind | null>(null);
  const [plainErrorText, setPlainErrorText] = useState<string | null>(null);

  // Appointments tab management
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [rescheduleTargetId, setRescheduleTargetId] = useState<string | null>(
    null,
  );
  const [rescheduleSlots, setRescheduleSlots] = useState<SlotRecord[]>([]);
  const [rescheduleSelectedDate, setRescheduleSelectedDate] = useState("");
  const [rescheduleSelectedSlotId, setRescheduleSelectedSlotId] = useState("");
  const [rescheduleLoading, setRescheduleLoading] = useState(false);
  const [rescheduleSaving, setRescheduleSaving] = useState(false);

  const selectedLangRef = useRef<SupportedLanguage>(selectedLang);
  selectedLangRef.current = selectedLang;
  const voiceOnRef = useRef<boolean>(voiceOn);
  voiceOnRef.current = voiceOn;
  const dbStateRef = useRef<CareCallDatabaseState | null>(dbState);
  dbStateRef.current = dbState;
  const isSendingRef = useRef<boolean>(isSending);
  isSendingRef.current = isSending;
  const messagesRef = useRef<ChatTurn[]>(messages);
  messagesRef.current = messages;
  const chatThreadEndRef = useRef<HTMLDivElement | null>(null);

  const {
    isListening,
    isTranscribing,
    micStream,
    stopListening,
    toggleListening,
  } = useSharedVoice({
    langCode: selectedLang.code,
    onTranscript: (transcript) => {
      stopSpeaking();
      void handleSendMessage(transcript);
    },
    onError: (_, msg) => {
      if (msg) setPlainErrorText(msg);
    },
  });

  const persistHomeChat = (
    nextMessages: ChatTurn[],
    langCode: string = selectedLangRef.current.code,
  ) => {
    setMessages(nextMessages);
    messagesRef.current = nextMessages;
    saveHomeChatHistory(nextMessages, langCode);
    void fetch("/api/conversation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        homeMessages: nextMessages,
        homeLanguageCode: langCode,
      }),
    }).catch(() => {});
  };

  const quickPrompts =
    QUICK_PROMPTS_BY_LANGUAGE[selectedLang.code] ||
    QUICK_PROMPTS_BY_LANGUAGE.te;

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

  const syncState = async () => {
    const mirrored = loadMirroredBookings();
    const cachedDir = loadCachedDirectory();
    try {
      const res = await fetch("/api/state");
      if (!res.ok) throw new Error("state_load_failed");
      const serverState = (await res.json()) as CareCallDatabaseState;
      setPlainError(null);

      // Restore server-saved home chat if browser cache is empty
      const serverHomeMessages = serverState.conversations?.homeMessages || [];
      if (messagesRef.current.length === 0 && serverHomeMessages.length > 0) {
        setMessages(serverHomeMessages);
        messagesRef.current = serverHomeMessages;
        const savedLangCode =
          serverState.conversations?.homeLanguageCode || selectedLangRef.current.code;
        const foundLang = INDIAN_LANGUAGES.find((l) => l.code === savedLangCode);
        if (foundLang) {
          setSelectedLang(foundLang);
          selectedLangRef.current = foundLang;
        }
        saveHomeChatHistory(serverHomeMessages, savedLangCode);
      }

      const serverIds = new Set(serverState.appointments.map((a) => a.id));
      const missingOnServer = (mirrored?.appointments || []).filter(
        (a) => !serverIds.has(a.id),
      );

      if (missingOnServer.length > 0 && mirrored) {
        const syncRes = await fetch("/api/state/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            appointments: mirrored.appointments,
            patients: mirrored.patients,
          }),
        });
        if (syncRes.ok) {
          const syncedState = (await syncRes.json()) as CareCallDatabaseState;
          applyAndMirrorState(syncedState);
          return;
        }
      }

      applyAndMirrorState(serverState);
    } catch (err) {
      const offline = isNetworkOrOfflineError(err);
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
        setDbState({
          hospitals: fallbackHospitals,
          doctors: fallbackDoctors,
          slots: fallbackSlots,
          patients: mirrored?.patients || [],
          appointments: mirrored?.appointments || [],
        });
      }
      if (offline || fallbackHospitals.length === 0) {
        setPlainError(offline ? "noInternet" : "assistantFailed");
      }
    }
  };

  useEffect(() => {
    void syncState();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.getVoices();
    }
  }, []);

  useEffect(() => {
    if (messages.length > 0) {
      chatThreadEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [messages.length]);

  const handleLanguageChange = (lang: SupportedLanguage) => {
    setSelectedLang(lang);
    selectedLangRef.current = lang;
    setEmergencyAlert(null);
    setPlainError(null);
    saveHomeChatHistory(messagesRef.current, lang.code);
    void fetch("/api/conversation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ homeLanguageCode: lang.code }),
    }).catch(() => {});
  };

  const speakText = (text: string, lang: SupportedLanguage) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    try {
      stopListening();
      window.speechSynthesis.cancel();
      const sanitized = sanitizeSpeechText(text);
      if (!sanitized.trim()) return;

      const utterance = new SpeechSynthesisUtterance(sanitized);
      utterance.lang = lang.bcp47;
      utterance.rate = 0.95;
      utterance.pitch = 1.0;

      const voices = window.speechSynthesis.getVoices();
      const match =
        voices.find((v) => v.lang.toLowerCase() === lang.bcp47.toLowerCase()) ||
        voices.find((v) =>
          v.lang.toLowerCase().startsWith(lang.code.toLowerCase()),
        );
      if (match) utterance.voice = match;

      utterance.onstart = () => {
        stopListening();
        setIsSpeaking(true);
      };
      utterance.onend = () => setIsSpeaking(false);
      utterance.onerror = () => setIsSpeaking(false);

      window.speechSynthesis.speak(utterance);
    } catch {
      setIsSpeaking(false);
    }
  };

  const stopSpeaking = () => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
  };

  const handleSendMessage = async (rawMessage: string) => {
    const text = rawMessage.trim();
    if (!text || isSendingRef.current) return;
    isSendingRef.current = true;
    setIsSending(true);
    setInputText("");
    setPlainError(null);
    setPlainErrorText(null);

    const priorTurns = messagesRef.current;
    const userTurn: ChatTurn = {
      role: "user",
      text,
      language: selectedLangRef.current.code,
      timestamp: new Date().toISOString(),
    };
    const withUser = [...priorTurns, userTurn];
    persistHomeChat(withUser, selectedLangRef.current.code);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          languageCode: selectedLangRef.current.code,
          languageName: selectedLangRef.current.name,
          history: buildApiHistory(priorTurns, 12),
        }),
      });

      if (!res.ok) {
        const kind = classifyApiFailure(
          null,
          "assistantFailed",
          typeof navigator !== "undefined" ? navigator.onLine : true,
          res.status,
        );
        setPlainError(kind);
        return;
      }

      const data = (await res.json()) as {
        text?: string;
        reply?: string;
        toolEvents?: ToolEvent[];
        emergencyAlert?: { triggered: boolean; message: string };
      };

      if (data.emergencyAlert?.triggered) {
        setEmergencyAlert(data.emergencyAlert.message);
      } else {
        setEmergencyAlert(null);
      }

      const assistantText = data.text || data.reply || "";
      if (assistantText) {
        const assistantTurn: ChatTurn = {
          role: "assistant",
          text: assistantText,
          language: selectedLangRef.current.code,
          toolEvents: Array.isArray(data.toolEvents) ? data.toolEvents : undefined,
          emergencyAlert: data.emergencyAlert,
          timestamp: new Date().toISOString(),
        };
        persistHomeChat(
          [...withUser, assistantTurn],
          selectedLangRef.current.code,
        );
        if (voiceOnRef.current) {
          speakText(assistantText, selectedLangRef.current);
        }
      }

      if (Array.isArray(data.toolEvents)) {
        setLastToolEvents(data.toolEvents);
      }

      void syncState();
      onAppointmentChange?.();
    } catch (err) {
      const offline = isNetworkOrOfflineError(err);
      setPlainError(offline ? "noInternet" : "assistantFailed");
    } finally {
      isSendingRef.current = false;
      setIsSending(false);
    }
  };

  const toggleMicrophone = () => {
    stopSpeaking();
    setPlainErrorText(null);
    setPlainError(null);
    toggleListening();
  };

  const upcomingAppointments = filterUpcomingAppointments(
    dbState?.appointments || [],
  );

  const handleCancelAppointment = async (id: string) => {
    try {
      const res = await fetch(`/api/appointments/${id}/cancel`, {
        method: "POST",
      });
      if (!res.ok) throw new Error("cancel_failed");
      const data = (await res.json()) as { state?: CareCallDatabaseState };
      markBookingCancelled(id);
      if (data.state) {
        applyAndMirrorState(data.state);
      }
      setConfirmCancelId(null);
      onAppointmentChange?.();
    } catch {
      setPlainError("cancelFailed");
    }
  };

  const handleOpenReschedule = async (apt: AppointmentRecord) => {
    setRescheduleTargetId(apt.id);
    setRescheduleLoading(true);
    setRescheduleSelectedDate("");
    setRescheduleSelectedSlotId("");
    try {
      const res = await fetch(
        `/api/slots?doctorId=${encodeURIComponent(apt.doctorId)}`,
      );
      if (res.ok) {
        const data = (await res.json()) as { slots?: SlotRecord[] };
        const available = (data.slots || []).filter(
          (s) => s.available && s.id !== apt.slotId,
        );
        setRescheduleSlots(available);
        if (available.length > 0) {
          setRescheduleSelectedDate(available[0].date);
          setRescheduleSelectedSlotId(available[0].id);
        }
      }
    } catch {
      setPlainError("slotsLoadFailed");
    } finally {
      setRescheduleLoading(false);
    }
  };

  const handleSaveReschedule = async () => {
    if (!rescheduleTargetId || !rescheduleSelectedSlotId) return;
    setRescheduleSaving(true);
    try {
      const res = await fetch(
        `/api/appointments/${rescheduleTargetId}/reschedule`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ newSlotId: rescheduleSelectedSlotId }),
        },
      );
      if (!res.ok) throw new Error("reschedule_failed");
      const data = (await res.json()) as { state?: CareCallDatabaseState };
      if (data.state) {
        applyAndMirrorState(data.state);
      }
      setRescheduleTargetId(null);
      onAppointmentChange?.();
    } catch {
      setPlainError("rescheduleFailed");
    } finally {
      setRescheduleSaving(false);
    }
  };

  const langCode = selectedLang.code as ElderlyLangCode;
  const copy = getElderlyCopy(
    langCode === "te" || langCode === "hi" || langCode === "en"
      ? langCode
      : "en",
  );

  return (
    <section
      aria-label="Laya CareCall Voice Assistant"
      className="overflow-hidden rounded-3xl border border-stone-300 bg-white shadow-xl"
    >
      {/* TOP BAR: Language Selector + Tabs + Actions */}
      <div className="border-b border-stone-200 bg-[#f7f5f0] p-4 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Language Selection Chips */}
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <span className="text-sm font-bold text-stone-600 mr-1">
              Language:
            </span>
            {(showAllLanguages ? INDIAN_LANGUAGES : PRIMARY_LANGUAGES).map(
              (lang) => {
                const isSelected = selectedLang.code === lang.code;
                return (
                  <button
                    key={lang.code}
                    type="button"
                    onClick={() => handleLanguageChange(lang)}
                    aria-pressed={isSelected}
                    className={`rounded-full px-3 py-1.5 text-sm font-semibold transition-all ${
                      isSelected
                        ? "bg-[#0b5d4e] text-white shadow-sm"
                        : "bg-white text-stone-700 hover:bg-stone-100 border border-stone-300"
                    }`}
                  >
                    {lang.code === "en"
                      ? "English"
                      : `${lang.nativeName} · ${lang.name}`}
                  </button>
                );
              },
            )}
            {!showAllLanguages && (
              <button
                type="button"
                onClick={() => setShowAllLanguages(true)}
                className="rounded-full border border-stone-300 bg-white px-3 py-1.5 text-sm font-semibold text-stone-700 hover:bg-stone-100"
              >
                +6 Indian languages
              </button>
            )}
          </div>

          {/* Right Action Controls: Tabs + Voice Toggle + Book a Doctor Visit Button */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-xl bg-stone-200/80 p-1">
              <button
                type="button"
                onClick={() => setActiveTab("voice")}
                className={`rounded-lg px-3 py-1.5 text-sm font-bold transition-all ${
                  activeTab === "voice"
                    ? "bg-white text-[#100d0b] shadow-sm"
                    : "text-stone-600 hover:text-stone-900"
                }`}
              >
                CareCall Voice
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("appointments")}
                className={`rounded-lg px-3 py-1.5 text-sm font-bold transition-all ${
                  activeTab === "appointments"
                    ? "bg-white text-[#100d0b] shadow-sm"
                    : "text-stone-600 hover:text-stone-900"
                }`}
              >
                Appointments ({upcomingAppointments.length})
              </button>
            </div>

            <button
              type="button"
              aria-label="Mute CareCall voice"
              onClick={() => {
                if (voiceOn) stopSpeaking();
                setVoiceOn((v) => !v);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-sm font-semibold text-stone-700 hover:bg-stone-50"
            >
              {voiceOn ? (
                <>
                  <Volume2 size={16} className="text-[#0b5d4e]" />
                  <span>{copy.voiceOnLabel}</span>
                </>
              ) : (
                <>
                  <VolumeX size={16} className="text-stone-500" />
                  <span>{copy.voiceOffLabel}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onOpenBooking}
              className="inline-flex items-center gap-2 rounded-xl bg-[#0b5d4e] px-4 py-2 text-sm font-bold text-white shadow-sm transition-all hover:bg-[#094a3e]"
            >
              <Calendar size={16} />
              <span>Book a Doctor Visit</span>
            </button>
          </div>
        </div>
      </div>

      {/* EMERGENCY BANNER */}
      {emergencyAlert && (
        <div className="border-b-2 border-red-500 bg-red-50 p-4 text-red-950 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <AlertTriangle className="h-6 w-6 shrink-0 text-red-600" />
              <p className="font-bold text-base sm:text-lg">{emergencyAlert}</p>
            </div>
            <a
              href="tel:108"
              className="inline-flex items-center gap-2 rounded-xl bg-red-800 px-5 py-2 text-base font-bold text-white hover:bg-red-900"
            >
              <PhoneCall size={18} />
              <span>Emergency 108 / 112</span>
            </a>
          </div>
        </div>
      )}

      {/* PLAIN LANGUAGE ERROR BANNER */}
      {(plainErrorText || plainError) && (
        <div
          role="alert"
          data-testid="home-plain-error-banner"
          className="border-b border-amber-300 bg-amber-50 px-6 py-4 text-amber-950"
        >
          <div className="flex items-center justify-between gap-3">
            <p className="text-lg font-bold text-amber-900">
              {plainErrorText ||
                (plainError ? getPlainLanguageError(plainError, selectedLang.code) : "")}
            </p>
            <button
              type="button"
              onClick={() => {
                setPlainErrorText(null);
                setPlainError(null);
              }}
              className="rounded-lg border border-amber-400 bg-white px-3 py-1 text-sm font-bold text-stone-700 hover:bg-stone-100 shrink-0"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* TAB 1: CARECALL VOICE MAIN PANEL */}
      {activeTab === "voice" ? (
        <div className="grid lg:grid-cols-12 min-h-[460px]">
          {/* LEFT COLUMN: DARK ORB VOICE INTERFACE */}
          <div className="lg:col-span-5 bg-[#100d0b] text-white p-6 sm:p-8 flex flex-col justify-between items-center text-center">
            <div>
              <p className="text-lg font-bold tracking-tight text-white/90">
                Laya CareCall · {selectedLang.nativeName}
              </p>
              <p className="mt-1 text-sm text-stone-400">
                Tap the button below to speak
              </p>
            </div>

            <div className="my-6 relative w-48 h-48 sm:w-56 sm:h-56 flex items-center justify-center">
              <VoicePoweredOrb
                className="w-full h-full"
                hue={selectedLang.code === "te" ? 170 : 210}
                enableVoiceControl={isListening}
                isSpeaking={isSpeaking}
                audioStream={micStream}
              />
            </div>

            <div className="w-full space-y-4">
              <button
                type="button"
                onClick={toggleMicrophone}
                disabled={isTranscribing}
                aria-pressed={isListening}
                className={`w-full min-h-[56px] inline-flex items-center justify-center gap-3 rounded-2xl px-6 py-3 text-lg font-bold transition-all disabled:opacity-60 ${
                  isListening
                    ? "bg-red-700 text-white animate-pulse"
                    : "bg-[#0b5d4e] text-white hover:bg-[#094a3e]"
                }`}
              >
                {isListening ? (
                  <>
                    <MicOff size={22} />
                    <span>Listening... (Tap to stop)</span>
                  </>
                ) : (
                  <>
                    <Mic size={22} />
                    <span>Tap to Speak</span>
                  </>
                )}
              </button>

              <p className="text-xs text-stone-400">
                For appointments only · Not medical diagnosis · Emergency? Call
                108 / 112
              </p>
            </div>
          </div>

          {/* RIGHT COLUMN: VISIBLE PERSISTENT CHAT THREAD & PROMPTS */}
          <div className="lg:col-span-7 bg-white p-6 sm:p-8 flex flex-col justify-between">
            <div className="space-y-5">
              {/* CHAT THREAD HEADER */}
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold uppercase tracking-wider text-stone-500">
                  Conversation ({messages.length})
                </p>
                {messages.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      persistHomeChat([], selectedLang.code);
                      setLastToolEvents([]);
                      setEmergencyAlert(null);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-bold text-stone-700 hover:bg-stone-100"
                  >
                    <RotateCcw size={13} />
                    <span>Clear Chat</span>
                  </button>
                )}
              </div>

              {/* VISIBLE CHRONOLOGICAL CHAT HISTORY */}
              <div
                data-testid="home-chat-thread"
                className="max-h-[300px] overflow-y-auto space-y-3 pr-1"
              >
                {/* Initial localized greeting */}
                <div className="rounded-2xl border border-stone-200 bg-[#faf7f2] p-4 shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-base sm:text-lg font-medium text-[#100d0b] leading-relaxed">
                      {selectedLang.greeting}
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        speakText(selectedLang.greeting, selectedLangRef.current)
                      }
                      className="shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-bold text-stone-700 hover:bg-stone-50"
                    >
                      <Volume2 size={16} className="text-[#0b5d4e]" />
                      <span>Read aloud</span>
                    </button>
                  </div>
                </div>

                {messages.map((turn, idx) => (
                  <div
                    key={`${turn.timestamp}-${idx}`}
                    data-testid={`home-chat-turn-${turn.role}`}
                    className={`flex ${
                      turn.role === "user" ? "justify-end" : "justify-start"
                    }`}
                  >
                    {turn.role === "user" ? (
                      <div className="max-w-[85%] rounded-2xl bg-[#100d0b] px-4 py-3 text-base font-medium text-white shadow-sm">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-stone-300 mb-0.5">
                          You
                        </p>
                        <p>{turn.text}</p>
                      </div>
                    ) : (
                      <div className="w-full rounded-2xl border border-stone-200 bg-[#faf7f2] p-4 shadow-sm">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <p className="text-[11px] font-bold uppercase tracking-wider text-[#0b5d4e] mb-0.5">
                              CareCall
                            </p>
                            <p className="text-base sm:text-lg font-medium text-[#100d0b] leading-relaxed">
                              {turn.text}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              speakText(turn.text, selectedLangRef.current)
                            }
                            className="shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-bold text-stone-700 hover:bg-stone-50"
                          >
                            <Volume2 size={16} className="text-[#0b5d4e]" />
                            <span>Read aloud</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}

                {isSending && (
                  <div className="rounded-2xl border border-stone-200 bg-stone-50 px-4 py-3 text-sm font-semibold text-stone-600">
                    Checking verified hospital directory...
                  </div>
                )}
                <div ref={chatThreadEndRef} />
              </div>

              {/* TOOL EVENTS SUMMARY */}
              {lastToolEvents.length > 0 && (
                <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-4">
                  <p className="text-xs font-bold uppercase tracking-wider text-[#0b5d4e]">
                    Verified OPD Directory Information
                  </p>
                  <div className="mt-2 space-y-2">
                    {lastToolEvents.map((ev, i) => (
                      <div
                        key={i}
                        className="text-sm text-stone-800 flex items-center justify-between"
                      >
                        <span className="font-semibold">
                          {ev.name === "find_hospitals"
                            ? "Verified Hospitals Found"
                            : ev.name === "get_available_slots" ||
                                ev.name === "search_doctors"
                              ? "Doctor Availability Checked"
                              : ev.name === "book_appointment"
                                ? "Appointment Confirmed"
                                : "OPD Directory Updated"}
                        </span>
                        <button
                          type="button"
                          onClick={onOpenBooking}
                          className="text-xs font-bold text-[#0b5d4e] underline"
                        >
                          Book via 3-step flow →
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 3 QUICK PROMPT CHIPS */}
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-stone-500 mb-2">
                  Try asking in {selectedLang.name}:
                </p>
                <div className="flex flex-wrap gap-2">
                  {quickPrompts.map((prompt, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => void handleSendMessage(prompt)}
                      className="rounded-xl border border-stone-300 bg-stone-50 px-3.5 py-2 text-sm font-semibold text-stone-800 hover:border-[#0b5d4e] hover:bg-teal-50/50 transition-colors text-left"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* TEXT INPUT FORM */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSendMessage(inputText);
              }}
              className="mt-6"
            >
              <label
                htmlFor="carecall-chat-input"
                className="block text-sm font-semibold text-stone-700 mb-1.5"
              >
                Type your message in {selectedLang.name}
              </label>
              <div className="flex gap-2">
                <input
                  id="carecall-chat-input"
                  type="text"
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  placeholder={`Type in ${selectedLang.nativeName} or English...`}
                  disabled={isSending}
                  className="flex-1 rounded-xl border-2 border-stone-300 px-4 py-3 text-base text-[#100d0b] placeholder-stone-400 focus:border-[#0b5d4e] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!inputText.trim() || isSending}
                  aria-label="Send message"
                  className="inline-flex min-h-[50px] items-center justify-center gap-2 rounded-xl bg-[#0b5d4e] px-5 py-3 text-base font-bold text-white transition-colors hover:bg-[#094a3e] disabled:opacity-40"
                >
                  <Send size={18} />
                  <span>Send</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : (
        /* TAB 2: APPOINTMENTS TAB */
        <div className="p-6 sm:p-8 min-h-[460px] bg-[#faf7f2]">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-2xl font-bold text-[#100d0b]">
                Upcoming Appointments
              </h3>
              <p className="mt-1 text-base text-stone-700">
                Verified doctor bookings synced across browser and clinic
                servers.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenBooking}
              className="inline-flex items-center gap-2 rounded-xl bg-[#0b5d4e] px-5 py-2.5 text-base font-bold text-white hover:bg-[#094a3e]"
            >
              <Calendar size={18} />
              <span>Book a New Visit</span>
            </button>
          </div>

          {upcomingAppointments.length === 0 ? (
            <div className="rounded-2xl border-2 border-dashed border-stone-300 bg-white p-8 text-center">
              <Calendar
                size={40}
                className="mx-auto text-stone-400 mb-3"
              />
              <p className="text-xl font-bold text-[#100d0b]">
                No upcoming appointments
              </p>
              <p className="mt-2 text-stone-600 max-w-md mx-auto">
                You have no scheduled doctor visits right now. You can book an
                appointment in 3 easy steps.
              </p>
              <button
                type="button"
                onClick={onOpenBooking}
                className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[#0b5d4e] px-6 py-3 text-lg font-bold text-white hover:bg-[#094a3e]"
              >
                <span>Book a Doctor Visit Now</span>
              </button>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {upcomingAppointments.map((apt) => (
                <div
                  key={apt.id}
                  className="rounded-2xl border border-stone-300 bg-white p-5 shadow-sm space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xl font-bold text-[#100d0b]">
                        {apt.hospitalName}
                      </p>
                      <p className="text-base font-semibold text-[#0b5d4e]">
                        {apt.doctorName} · {apt.speciality}
                      </p>
                    </div>
                    <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-800">
                      Confirmed
                    </span>
                  </div>

                  <div className="rounded-xl bg-stone-50 p-3 text-stone-800 text-sm grid grid-cols-2 gap-2">
                    <div>
                      <span className="font-semibold text-stone-500 block">
                        Date
                      </span>
                      <span className="font-bold text-base">
                        {formatBookingDateHuman(apt.date)}
                      </span>
                    </div>
                    <div>
                      <span className="font-semibold text-stone-500 block">
                        Time
                      </span>
                      <span className="font-bold text-base text-[#0b5d4e]">
                        {apt.time}
                      </span>
                    </div>
                    <div className="col-span-2">
                      <span className="font-semibold text-stone-500 block">
                        Patient
                      </span>
                      <span className="font-medium">{apt.patientName}</span>
                    </div>
                  </div>

                  {confirmCancelId === apt.id ? (
                    <div className="rounded-xl border border-red-300 bg-red-50 p-3 text-center space-y-2">
                      <p className="text-sm font-bold text-red-900">
                        Cancel this appointment?
                      </p>
                      <div className="flex justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleCancelAppointment(apt.id)}
                          className="rounded-lg bg-red-800 px-4 py-1.5 text-sm font-bold text-white hover:bg-red-900"
                        >
                          Yes, Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmCancelId(null)}
                          className="rounded-lg border border-stone-300 bg-white px-4 py-1.5 text-sm font-bold text-stone-800"
                        >
                          Keep
                        </button>
                      </div>
                    </div>
                  ) : rescheduleTargetId === apt.id ? (
                    <div className="rounded-xl border border-teal-300 bg-teal-50 p-3 space-y-3">
                      <p className="text-sm font-bold text-[#0b5d4e]">
                        Reschedule Appointment
                      </p>
                      {rescheduleLoading ? (
                        <p className="text-xs text-stone-600">
                          Loading available slots...
                        </p>
                      ) : rescheduleSlots.length === 0 ? (
                        <p className="text-xs text-stone-600">
                          No alternative slots available.
                        </p>
                      ) : (
                        <div className="space-y-2">
                          <div className="flex flex-wrap gap-1.5">
                            {Array.from(
                              new Set(rescheduleSlots.map((s) => s.date)),
                            ).map((d) => (
                              <button
                                key={d}
                                type="button"
                                onClick={() => setRescheduleSelectedDate(d)}
                                className={`rounded px-2.5 py-1 text-xs font-bold ${
                                  rescheduleSelectedDate === d
                                    ? "bg-[#0b5d4e] text-white"
                                    : "bg-white text-stone-700 border border-stone-300"
                                }`}
                              >
                                {formatBookingDateHuman(d)}
                              </button>
                            ))}
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {rescheduleSlots
                              .filter((s) => s.date === rescheduleSelectedDate)
                              .map((s) => (
                                <button
                                  key={s.id}
                                  type="button"
                                  onClick={() =>
                                    setRescheduleSelectedSlotId(s.id)
                                  }
                                  className={`rounded px-2.5 py-1 text-xs font-bold ${
                                    rescheduleSelectedSlotId === s.id
                                      ? "bg-[#0b5d4e] text-white"
                                      : "bg-white text-stone-700 border border-stone-300"
                                  }`}
                                >
                                  {s.time}
                                </button>
                              ))}
                          </div>
                          <div className="flex justify-end gap-2 pt-2">
                            <button
                              type="button"
                              onClick={() => setRescheduleTargetId(null)}
                              className="rounded px-3 py-1 text-xs font-bold text-stone-600"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={
                                !rescheduleSelectedSlotId || rescheduleSaving
                              }
                              onClick={() => void handleSaveReschedule()}
                              className="rounded bg-[#0b5d4e] px-4 py-1 text-xs font-bold text-white hover:bg-[#094a3e] disabled:opacity-50"
                            >
                              {rescheduleSaving ? "Saving..." : "Confirm New Slot"}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => void handleOpenReschedule(apt)}
                        className="flex-1 rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm font-bold text-stone-800 hover:bg-stone-50"
                      >
                        Reschedule
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmCancelId(apt.id)}
                        className="rounded-xl border border-red-300 bg-white px-4 py-2 text-sm font-bold text-red-700 hover:bg-red-50"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
