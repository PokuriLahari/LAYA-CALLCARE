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
  loadPreferredWelcomeLanguage,
  markBookingCancelled,
  saveCachedDirectory,
  saveHomeChatHistory,
  saveMirroredBookings,
  savePreferredWelcomeLanguage,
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
  HospitalRecord,
  LiveHospitalItem,
  LiveWebHospitalFallback,
  SlotRecord,
  SupportedLanguage,
  ToolEvent,
} from "../types/laya";

interface CareCallVoicePanelProps {
  initialLangCode?: string;
  activeLocation?: string;
  onLanguageChange?: (code: string) => void;
  onOpenBooking: () => void;
  onAppointmentChange?: () => void;
  onLocationToolEvents?: (toolEvents: ToolEvent[]) => void;
  onRequestLiveHospital?: (item: LiveHospitalItem) => void;
}

const PRIMARY_LANGUAGES = INDIAN_LANGUAGES.slice(0, 6);

export function CareCallVoicePanel({
  initialLangCode,
  activeLocation,
  onLanguageChange,
  onOpenBooking,
  onAppointmentChange,
  onLocationToolEvents,
  onRequestLiveHospital,
}: CareCallVoicePanelProps) {
  const initialHome = loadHomeChatHistory();
  const preferredLangCode =
    initialLangCode || loadPreferredWelcomeLanguage() || initialHome.languageCode;
  const initialLang =
    INDIAN_LANGUAGES.find((l) => l.code === preferredLangCode) ||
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

  // Home TTS playback & voice state/refs
  const [availableVoices, setAvailableVoices] = useState<SpeechSynthesisVoice[]>([]);
  const availableVoicesRef = useRef<SpeechSynthesisVoice[]>([]);
  availableVoicesRef.current = availableVoices;
  const playbackCtxRef = useRef<AudioContext | null>(null);
  const playbackSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const currentAudioRef = useRef<HTMLAudioElement | null>(null);
  const speechIdRef = useRef<number>(0);
  const speechTimerRef = useRef<number | null>(null);
  const activeSpeechResolveRef = useRef<(() => void) | null>(null);
  const ttsCooldownUntilRef = useRef<number>(0);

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
        const explicitWelcomeLang = loadPreferredWelcomeLanguage();
        const savedLangCode =
          explicitWelcomeLang ||
          serverState.conversations?.homeLanguageCode ||
          selectedLangRef.current.code;
        if (!explicitWelcomeLang) {
          const foundLang = INDIAN_LANGUAGES.find((l) => l.code === savedLangCode);
          if (foundLang) {
            setSelectedLang(foundLang);
            selectedLangRef.current = foundLang;
          }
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
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      return;
    }
    const synth = window.speechSynthesis;
    const refreshVoices = () => {
      try {
        const list = synth.getVoices();
        availableVoicesRef.current = list;
        setAvailableVoices(list);
      } catch {
        // ignore voice enumeration errors
      }
    };
    refreshVoices();
    synth.addEventListener?.("voiceschanged", refreshVoices);
    return () => {
      synth.removeEventListener?.("voiceschanged", refreshVoices);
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
      try {
        synth.cancel();
      } catch {
        // ignore
      }
    };
  }, []);

  useEffect(() => {
    if (messages.length > 0) {
      chatThreadEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [messages.length]);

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
        const list = window.speechSynthesis.getVoices();
        if (list.length > 0) {
          availableVoicesRef.current = list;
          setAvailableVoices(list);
        }
      }
    } catch {
      // ignore unlock errors
    }
  };

  const matchSpeechVoice = (
    voices: SpeechSynthesisVoice[],
    lang: SupportedLanguage,
  ): SpeechSynthesisVoice | undefined => {
    const langLower = lang.bcp47.toLowerCase();
    const codeLower = lang.code.toLowerCase();
    return (
      voices.find((v) => v.lang.toLowerCase() === langLower) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(`${codeLower}-`)) ||
      voices.find((v) => v.lang.toLowerCase() === codeLower)
    );
  };

  const handleLanguageChange = (lang: SupportedLanguage) => {
    unlockAudioPlayback();
    setSelectedLang(lang);
    selectedLangRef.current = lang;
    setEmergencyAlert(null);
    setPlainError(null);
    if (lang.code === "te" || lang.code === "hi" || lang.code === "en") {
      savePreferredWelcomeLanguage(lang.code);
    }
    onLanguageChange?.(lang.code);
    saveHomeChatHistory(messagesRef.current, lang.code);
    void fetch("/api/conversation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ homeLanguageCode: lang.code }),
    }).catch(() => {});
  };

  const stopSpeaking = () => {
    speechIdRef.current += 1;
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
      const synth = window.speechSynthesis;
      if (synth.speaking || synth.pending) {
        synth.cancel();
      }
    }
    if (activeSpeechResolveRef.current) {
      const resolve = activeSpeechResolveRef.current;
      activeSpeechResolveRef.current = null;
      resolve();
    }
    setIsSpeaking(false);
  };

  const fetchTtsAudio = async (
    cleanText: string,
    lang: SupportedLanguage,
  ): Promise<{ audioBase64: string; mimeType: string } | null> => {
    if (Date.now() < ttsCooldownUntilRef.current) {
      console.error(
        `[CareCall][home-tts] Server TTS skipped during 429 cooldown (language=${lang.code})`,
      );
      return null;
    }
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      console.error(
        `[CareCall][home-tts] Server TTS skipped while offline (language=${lang.code})`,
      );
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
        console.error(
          `[CareCall][home-tts] Server TTS rate-limited (429); entering 60s cooldown (language=${lang.code})`,
        );
        return null;
      }
      if (!res.ok) {
        console.error(
          `[CareCall][home-tts] Server TTS request failed (status=${res.status} language=${lang.code})`,
        );
        return null;
      }
      const data = (await res.json()) as {
        audioBase64?: string | null;
        mimeType?: string;
        fallback?: string;
      };
      if (!data.audioBase64) {
        console.error(
          `[CareCall][home-tts] Server TTS returned no audio; falling back to browser synthesis (language=${lang.code} fallback=${data.fallback || "none"})`,
        );
        return null;
      }
      return {
        audioBase64: data.audioBase64,
        mimeType: data.mimeType || "audio/mpeg",
      };
    } catch (err) {
      console.error(
        `[CareCall][home-tts] Server TTS fetch error; falling back to browser synthesis (language=${lang.code} error=${err instanceof Error ? err.message : String(err)})`,
      );
      return null;
    }
  };

  const waitForMatchedVoice = async (
    synth: SpeechSynthesis,
    lang: SupportedLanguage,
    speechToken: number,
  ): Promise<{ voices: SpeechSynthesisVoice[]; matched?: SpeechSynthesisVoice }> => {
    let voices = synth.getVoices();
    if (voices.length === 0) {
      voices = availableVoicesRef.current;
    } else {
      availableVoicesRef.current = voices;
      setAvailableVoices(voices);
    }
    let matched = matchSpeechVoice(voices, lang);
    if (matched || speechIdRef.current !== speechToken) {
      return { voices, matched };
    }

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        synth.removeEventListener?.("voiceschanged", onVoicesChanged);
        window.clearTimeout(timer);
        resolve();
      };
      const onVoicesChanged = () => {
        const updated = synth.getVoices();
        if (updated.length > 0) {
          voices = updated;
          availableVoicesRef.current = updated;
          setAvailableVoices(updated);
          matched = matchSpeechVoice(updated, lang);
          if (matched) finish();
        }
      };
      synth.addEventListener?.("voiceschanged", onVoicesChanged);
      const timer = window.setTimeout(finish, 450);
    });

    const latest = synth.getVoices();
    if (latest.length > 0) {
      voices = latest;
      availableVoicesRef.current = latest;
      setAvailableVoices(latest);
      matched = matchSpeechVoice(latest, lang);
    }
    return { voices, matched };
  };

  const speakWithBrowserSynthesis = async (
    cleanText: string,
    lang: SupportedLanguage,
    speechToken: number,
  ): Promise<void> => {
    if (
      typeof window === "undefined" ||
      !("speechSynthesis" in window) ||
      speechIdRef.current !== speechToken
    ) {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        console.error(
          `[CareCall][home-tts] Browser speechSynthesis unavailable (language=${lang.code})`,
        );
      }
      return;
    }

    const synth = window.speechSynthesis;
    const { voices, matched } = await waitForMatchedVoice(synth, lang, speechToken);
    if (speechIdRef.current !== speechToken) return;

    if (!matched) {
      console.error(
        `[CareCall][home-tts] No browser voice found for language=${lang.code} bcp47=${lang.bcp47} voicesCount=${voices.length}`,
      );
    }

    console.log(
      `[CareCall][home-tts] source=browser-synthesis language=${lang.code} textLength=${cleanText.length} voicesCount=${voices.length} matchedVoice=${matched?.name || "none"}`,
    );

    await new Promise<void>((resolve) => {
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
        if (speechIdRef.current === speechToken) {
          setIsSpeaking(false);
        }
        resolve();
      };

      activeSpeechResolveRef.current = finishSpeech;

      const startUtterance = (isRetry = false) => {
        speechTimerRef.current = null;
        if (speechIdRef.current !== speechToken || settled) {
          finishSpeech();
          return;
        }

        try {
          const utterance = new SpeechSynthesisUtterance(cleanText);
          utterance.lang = matched?.lang || lang.bcp47;
          if (matched) utterance.voice = matched;
          utterance.rate = 0.95;
          utterance.pitch = 1.0;

          utterance.onstart = () => {
            if (speechIdRef.current === speechToken) {
              stopListening();
              setIsSpeaking(true);
            }
          };
          utterance.onend = finishSpeech;
          utterance.onerror = (ev: SpeechSynthesisErrorEvent) => {
            console.error(
              `[CareCall][home-tts] Browser synthesis utterance error (language=${lang.code} error=${ev?.error || "unknown"} retrying=${!isRetry})`,
            );
            if (
              !isRetry &&
              speechIdRef.current === speechToken &&
              ev?.error !== "canceled" &&
              ev?.error !== "interrupted"
            ) {
              speechTimerRef.current = window.setTimeout(() => {
                startUtterance(true);
              }, 100);
              return;
            }
            finishSpeech();
          };

          if (synth.paused) {
            synth.resume();
          }
          synth.speak(utterance);

          if (safetyTimer !== null) window.clearTimeout(safetyTimer);
          const estimatedMs = Math.min(18000, Math.max(2500, cleanText.length * 85));
          safetyTimer = window.setTimeout(finishSpeech, estimatedMs);
        } catch (err) {
          console.error(
            `[CareCall][home-tts] Browser synthesis threw exception (language=${lang.code} error=${err instanceof Error ? err.message : String(err)})`,
          );
          finishSpeech();
        }
      };

      if (synth.speaking || synth.pending) {
        synth.cancel();
        speechTimerRef.current = window.setTimeout(() => startUtterance(false), 75);
      } else {
        speechTimerRef.current = window.setTimeout(() => startUtterance(false), 50);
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

    const voices = availableVoicesRef.current;
    const matched = matchSpeechVoice(voices, lang);
    console.log(
      `[CareCall][home-tts] source=server-audio language=${lang.code} textLength=${cleanText.length} voicesCount=${voices.length} matchedVoice=${matched?.name || "none"} mimeType=${mimeType}`,
    );

    const AudioCtx =
      typeof window !== "undefined"
        ? window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext
        : undefined;
    if (AudioCtx && (!playbackCtxRef.current || playbackCtxRef.current.state === "closed")) {
      try {
        playbackCtxRef.current = new AudioCtx();
      } catch {
        // ignore AudioContext construction errors
      }
    }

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
            if (speechIdRef.current === speechToken) {
              setIsSpeaking(false);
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
      } catch (err) {
        console.error(
          `[CareCall][home-tts] AudioContext playback failed; trying HTMLAudio fallback (language=${lang.code} error=${err instanceof Error ? err.message : String(err)})`,
        );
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
          if (speechIdRef.current === speechToken) {
            setIsSpeaking(false);
          }
          resolve();
        };
        activeSpeechResolveRef.current = finish;
        audio.onended = finish;
        audio.onerror = () => {
          finish();
          reject(new Error("HTMLAudio playback error"));
        };
        audio.play().catch((playErr) => {
          finish();
          reject(playErr);
        });
      });
      return;
    } catch (err) {
      console.error(
        `[CareCall][home-tts] HTMLAudio playback failed; falling back to browser synthesis (language=${lang.code} error=${err instanceof Error ? err.message : String(err)})`,
      );
      if (speechIdRef.current === speechToken) {
        await speakWithBrowserSynthesis(cleanText, lang, speechToken);
      }
    }
  };

  const speakText = async (
    text: string,
    lang: SupportedLanguage = selectedLangRef.current,
    forceSpeak = false,
  ) => {
    stopListening();
    const sanitized = sanitizeSpeechText(text).trim();
    if (!sanitized || (!forceSpeak && !voiceOnRef.current)) return;

    unlockAudioPlayback();
    stopSpeaking();
    const speechToken = speechIdRef.current;
    setIsSpeaking(true);

    const serverAudio = await fetchTtsAudio(sanitized, lang);
    if (speechIdRef.current !== speechToken) return;
    if (!forceSpeak && !voiceOnRef.current) {
      setIsSpeaking(false);
      return;
    }

    if (serverAudio) {
      await playEncodedAudioPromise(
        serverAudio.audioBase64,
        serverAudio.mimeType,
        sanitized,
        lang,
        speechToken,
      );
    } else {
      await speakWithBrowserSynthesis(sanitized, lang, speechToken);
    }
  };

  const handleSendMessage = async (rawMessage: string) => {
    const text = rawMessage.trim();
    if (!text || isSendingRef.current) return;
    unlockAudioPlayback();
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
          activeLocation: activeLocation || "",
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
          void speakText(assistantText, selectedLangRef.current);
        }
      }

      if (Array.isArray(data.toolEvents)) {
        setLastToolEvents(data.toolEvents);
        onLocationToolEvents?.(data.toolEvents);
        for (const ev of data.toolEvents) {
          const diag = (ev.result as { olostepDiagnostic?: string } | undefined)
            ?.olostepDiagnostic;
          if (diag) {
            console.log(`[CareCall] olostep=${diag}`);
          }
        }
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
    unlockAudioPlayback();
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
                unlockAudioPlayback();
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
                        void speakText(
                          selectedLang.greeting,
                          selectedLangRef.current,
                          true,
                        )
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
                              void speakText(
                                turn.text,
                                selectedLangRef.current,
                                true,
                              )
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
                <div className="space-y-3">
                  {lastToolEvents.map((ev, i) => {
                    const res = (ev.result || {}) as {
                      hospitals?: HospitalRecord[];
                      liveHospitals?: LiveHospitalItem[];
                      liveWebResult?: LiveWebHospitalFallback;
                      liveWebStatus?: "ok" | "unconfigured" | "error" | "empty";
                      nearbyAlternatives?: HospitalRecord[];
                      code?: string;
                    };
                    if (ev.name === "find_hospitals") {
                      const verifiedCount = Array.isArray(res.hospitals)
                        ? res.hospitals.length
                        : 0;
                      const liveList = Array.isArray(res.liveHospitals)
                        ? res.liveHospitals
                        : [];
                      const showLive = liveList.length > 0 || Boolean(res.liveWebResult);
                      const showUnavailable =
                        !showLive &&
                        (res.liveWebStatus === "unconfigured" ||
                          res.liveWebStatus === "error");

                      return (
                        <div key={`find-hospitals-${i}`} className="space-y-3">
                          {verifiedCount > 0 ? (
                            <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-3.5 text-sm text-stone-800 flex items-center justify-between gap-2">
                              <span className="font-semibold">
                                Verified Hospitals Found ({verifiedCount})
                              </span>
                              <button
                                type="button"
                                onClick={onOpenBooking}
                                className="text-xs font-bold text-[#0b5d4e] underline"
                              >
                                Book via 3-step flow →
                              </button>
                            </div>
                          ) : null}

                          {showLive ? (
                            <div
                              data-testid="home-olostep-live-card"
                              className="rounded-xl border-2 border-amber-500 bg-amber-50 p-4 space-y-3"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="rounded-full bg-amber-200 px-3 py-0.5 text-xs font-bold text-amber-950">
                                  Live web result
                                </span>
                                <span className="text-xs font-semibold text-amber-900">
                                  Please confirm by phone before booking; no slot is guaranteed.
                                </span>
                              </div>

                              {liveList.length > 0 ? (
                                <div className="space-y-2.5">
                                  {liveList.map((item) => (
                                    <div
                                      key={item.id}
                                      className="rounded-lg border border-amber-300 bg-white p-3 space-y-1.5"
                                    >
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <p className="text-sm font-bold text-[#100d0b]">
                                          {item.name}
                                        </p>
                                        {item.distanceText ? (
                                          <span className="rounded-full bg-teal-100 px-2 py-0.5 text-[11px] font-bold text-[#0b5d4e]">
                                            {item.distanceText}
                                          </span>
                                        ) : null}
                                      </div>
                                      {(item.area || item.city) ? (
                                        <p className="text-xs text-stone-600">
                                          {[item.area, item.city].filter(Boolean).join(", ")}
                                        </p>
                                      ) : null}
                                      {item.phone ? (
                                        <p className="text-xs font-semibold text-amber-900">
                                          Phone (unverified): {item.phone}
                                        </p>
                                      ) : null}
                                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                        {item.sourceUrl ? (
                                          <a
                                            href={item.sourceUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="text-xs font-bold text-[#0b5d4e] underline break-all"
                                          >
                                            Source: {item.sourceUrl}
                                          </a>
                                        ) : <span />}
                                        {onRequestLiveHospital ? (
                                          <button
                                            type="button"
                                            onClick={() => onRequestLiveHospital(item)}
                                            className="rounded-lg bg-[#0b5d4e] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#094a3e]"
                                          >
                                            Request this appointment
                                          </button>
                                        ) : null}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              ) : res.liveWebResult ? (
                                <>
                                  <p className="text-sm font-medium text-[#100d0b]">
                                    {res.liveWebResult.text}
                                  </p>
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    {res.liveWebResult.sourceUrl ? (
                                      <a
                                        href={res.liveWebResult.sourceUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-block text-xs font-bold text-[#0b5d4e] underline break-all"
                                      >
                                        Source: {res.liveWebResult.sourceUrl}
                                      </a>
                                    ) : <span />}
                                    {onRequestLiveHospital ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onRequestLiveHospital({
                                            id: `LIVE-CHAT-${i}`,
                                            name:
                                              res.liveWebResult?.text.split(".")[0]?.trim() ||
                                              "Live Hospital",
                                            city: String(ev.args?.location ?? ""),
                                            sourceUrl: res.liveWebResult?.sourceUrl || null,
                                            verified: false,
                                            label: "Live web result",
                                          })
                                        }
                                        className="rounded-lg bg-[#0b5d4e] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#094a3e]"
                                      >
                                        Request this appointment
                                      </button>
                                    ) : null}
                                  </div>
                                </>
                              ) : null}
                            </div>
                          ) : null}

                          {showUnavailable ? (
                            <div
                              data-testid="home-olostep-unavailable-card"
                              className="rounded-xl border-2 border-amber-400 bg-amber-50 p-4 space-y-2"
                            >
                              <p className="text-sm font-bold text-amber-950">
                                {getPlainLanguageError("liveSearchUnavailable", selectedLang.code)}
                              </p>
                              {Array.isArray(res.nearbyAlternatives) && res.nearbyAlternatives.length > 0 ? (
                                <p className="text-xs font-medium text-stone-700">
                                  Verified directory alternatives:{" "}
                                  {res.nearbyAlternatives
                                    .slice(0, 3)
                                    .map((h) => `${h.name} (${h.city})`)
                                    .join(" · ")}
                                </p>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      );
                    }
                    return (
                      <div
                        key={i}
                        className="rounded-xl border border-teal-200 bg-teal-50/60 p-3.5 text-sm text-stone-800 flex items-center justify-between"
                      >
                        <span className="font-semibold">
                          {ev.name === "get_available_slots" ||
                              ev.name === "search_doctors"
                            ? "Doctor Availability Checked"
                            : ev.name === "book_appointment"
                              ? res.code === "DUPLICATE_BOOKING"
                                ? "Already Booked"
                                : "Appointment Confirmed"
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
                    );
                  })}
                </div>
              )}

              {/* 3 QUICK PROMPT CHIPS */}
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-stone-500 mb-2">
                  {`Try asking in ${selectedLang.name}:`}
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
                {`Type your message in ${selectedLang.name}`}
              </label>
              <div className="flex gap-2">
                <input
                  id="carecall-chat-input"
                  type="text"
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  placeholder={
                    selectedLang.code === "en"
                      ? "Type your message in English..."
                      : `Type in ${selectedLang.nativeName} or English...`
                  }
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
              {upcomingAppointments.map((apt) => {
                const isPhoneRequest =
                  apt.bookingType === "phone_confirmation_request" ||
                  apt.status === "request";
                return (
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
                      {apt.sourceUrl ? (
                        <a
                          href={apt.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-1 inline-block text-xs font-bold text-[#0b5d4e] underline break-all"
                        >
                          Source: {apt.sourceUrl}
                        </a>
                      ) : null}
                    </div>
                    <span
                      className={`rounded-full px-3 py-1 text-xs font-bold ${
                        isPhoneRequest
                          ? "bg-amber-100 text-amber-900"
                          : "bg-emerald-100 text-emerald-800"
                      }`}
                    >
                      {isPhoneRequest ? "Confirm by phone" : "Confirmed"}
                    </span>
                  </div>

                  <div className="rounded-xl bg-stone-50 p-3 text-stone-800 text-sm grid grid-cols-2 gap-2">
                    <div>
                      <span className="font-semibold text-stone-500 block">
                        Date
                      </span>
                      <span className="font-bold text-base">
                        {isPhoneRequest || !apt.date
                          ? "To be confirmed"
                          : formatBookingDateHuman(apt.date)}
                      </span>
                    </div>
                    <div>
                      <span className="font-semibold text-stone-500 block">
                        Time
                      </span>
                      <span className="font-bold text-base text-[#0b5d4e]">
                        {isPhoneRequest ? "Confirm by phone" : apt.time}
                      </span>
                    </div>
                    {apt.hospitalPhone ? (
                      <div className="col-span-2">
                        <span className="font-semibold text-stone-500 block">
                          Phone (unverified)
                        </span>
                        <span className="font-medium">{apt.hospitalPhone}</span>
                      </div>
                    ) : null}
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
                      {!isPhoneRequest ? (
                        <button
                          type="button"
                          onClick={() => void handleOpenReschedule(apt)}
                          className="flex-1 rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm font-bold text-stone-800 hover:bg-stone-50"
                        >
                          Reschedule
                        </button>
                      ) : null}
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
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
