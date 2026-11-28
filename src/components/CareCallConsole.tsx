import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Hospital,
  Mic,
  MicOff,
  PhoneCall,
  Send,
  Stethoscope,
  Volume2,
  VolumeX,
  XCircle,
} from "lucide-react";
import { VoicePoweredOrb } from "@/components/ui/voice-powered-orb";
import { INDIAN_LANGUAGES, QUICK_PROMPTS_BY_LANGUAGE } from "../data/languages";
import {
  extractSpeakableChunks,
  sanitizeSpeechText,
} from "../utils/speechStream";
import type {
  AppointmentRecord,
  CareCallDatabaseState,
  ChatTurn,
  DoctorRecord,
  HospitalRecord,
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
  onAppointmentChange?: () => void;
}

function extractToolEntities(toolEvents: ToolEvent[]) {
  const hospitals: HospitalRecord[] = [];
  const doctors: DoctorRecord[] = [];
  const slots: SlotRecord[] = [];

  for (const ev of toolEvents) {
    const res = ev.result as Record<string, unknown> | undefined;
    if (!res) continue;
    if (ev.name === "find_hospitals" && Array.isArray(res.hospitals)) {
      hospitals.push(...(res.hospitals as HospitalRecord[]));
    }
    if (ev.name === "search_doctors" && Array.isArray(res.doctors)) {
      doctors.push(...(res.doctors as DoctorRecord[]));
    }
    if (ev.name === "get_available_slots" && Array.isArray(res.slots)) {
      slots.push(...(res.slots as SlotRecord[]));
    }
  }

  return { hospitals, doctors, slots };
}

export function CareCallConsole({ onAppointmentChange }: CareCallConsoleProps) {
  const [selectedLang, setSelectedLang] = useState<SupportedLanguage>(
    INDIAN_LANGUAGES[0],
  );
  const [showAllLanguages, setShowAllLanguages] = useState(false);
  const [messages, setMessages] = useState<ChatTurn[]>([
    {
      role: "assistant",
      text: INDIAN_LANGUAGES[0].greeting,
      language: INDIAN_LANGUAGES[0].name,
      timestamp: new Date().toISOString(),
    },
  ]);
  const [inputText, setInputText] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [streamingReply, setStreamingReply] = useState<string | null>(null);
  const [streamingToolEvents, setStreamingToolEvents] = useState<ToolEvent[]>([]);
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [voiceDetected, setVoiceDetected] = useState(false);
  const [micStream, setMicStream] = useState<MediaStream | null>(null);
  const [readAloud, setReadAloud] = useState(true);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [emergencyBanner, setEmergencyBanner] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [dbState, setDbState] = useState<CareCallDatabaseState | null>(null);
  const [activeTab, setActiveTab] = useState<"assistant" | "appointments">(
    "assistant",
  );
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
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
  const speechBufferRef = useRef<string>("");
  const hasSpokenFirstChunkRef = useRef<boolean>(false);
  const speechStreamActiveRef = useRef<boolean>(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const messagesRef = useRef<ChatTurn[]>(messages);
  messagesRef.current = messages;
  const selectedLangRef = useRef<SupportedLanguage>(selectedLang);
  selectedLangRef.current = selectedLang;
  const isSendingRef = useRef<boolean>(isSending);
  isSendingRef.current = isSending;
  const readAloudRef = useRef<boolean>(readAloud);
  readAloudRef.current = readAloud;
  const ttsCooldownUntilRef = useRef<number>(0);
  const hasSpokenRef = useRef<boolean>(false);
  const silenceTimerRef = useRef<number | null>(null);

  const fetchState = async () => {
    try {
      const res = await fetch("/api/state");
      if (res.ok) {
        const data = (await res.json()) as CareCallDatabaseState;
        setDbState(data);
      }
    } catch {
      // ignore initial offline error
    }
  };

  useEffect(() => {
    fetchState();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.getVoices();
    }
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [messages, streamingReply, streamingToolEvents, isSending]);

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
    speechBufferRef.current = "";
    hasSpokenFirstChunkRef.current = false;
    isDrainingSpeechRef.current = false;
    speechStreamActiveRef.current = false;

    if (speechTimerRef.current !== null) {
      window.clearTimeout(speechTimerRef.current);
      speechTimerRef.current = null;
    }
    if (playbackSourceRef.current) {
      try {
        playbackSourceRef.current.stop();
        playbackSourceRef.current.disconnect();
      } catch {
        // ignore already stopped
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
          utterance.rate = 0.96;
          utterance.pitch = 1.0;
          utterance.onend = finishSpeech;
          utterance.onerror = finishSpeech;

          if (synth.paused) synth.resume();
          synth.speak(utterance);

          // Safety fallback in case a platform speech engine drops the onend event
          const estimatedMs = Math.min(18000, Math.max(2000, cleanText.length * 75));
          safetyTimer = window.setTimeout(finishSpeech, estimatedMs);
        } catch {
          finishSpeech();
        }
      };

      // Yield briefly only if synthesis is still cancelling/busy from a prior turn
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
        // Fall back to HTMLAudioElement below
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
          reject(new Error("Audio element error"));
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
    if (Date.now() < ttsCooldownUntilRef.current) return null;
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
        audioBase64?: string;
        mimeType?: string;
      };
      if (!data.audioBase64) return null;
      return {
        audioBase64: data.audioBase64,
        mimeType: data.mimeType || "audio/wav",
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

        let audioPayload: { audioBase64: string; mimeType: string } | null = null;
        if (nextItem.audioPromise) {
          audioPayload = await nextItem.audioPromise;
        }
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
        speechQueueRef.current.length === 0 &&
        !speechStreamActiveRef.current
      ) {
        setIsSpeaking(false);
      }
    }
  };

  const enqueueSpeechChunk = (
    rawChunk: string,
    lang: SupportedLanguage,
    speechToken: number,
    forceSpeak = false,
  ) => {
    const cleanText = sanitizeSpeechText(rawChunk);
    if (
      !cleanText ||
      speechIdRef.current !== speechToken ||
      (!forceSpeak && !readAloudRef.current)
    ) {
      return;
    }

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

  const speakText = async (
    text: string,
    lang: SupportedLanguage,
    forceSpeak = false,
  ) => {
    const cleanText = sanitizeSpeechText(text);
    if ((!forceSpeak && !readAloudRef.current) || !cleanText) return;

    unlockAudioPlayback();
    stopAudioPlayback();
    const speechToken = speechIdRef.current;
    enqueueSpeechChunk(cleanText, lang, speechToken, forceSpeak);
  };

  const handleLanguageChange = (lang: SupportedLanguage) => {
    unlockAudioPlayback();
    setSelectedLang(lang);
    setEmergencyBanner(null);
    setErrorBanner(null);
    setMessages((prev) => {
      if (prev.length === 1 && prev[0].role === "assistant") {
        return [
          {
            role: "assistant",
            text: lang.greeting,
            language: lang.name,
            timestamp: new Date().toISOString(),
          },
        ];
      }
      return prev;
    });
    if (readAloud) {
      speakText(lang.greeting, lang);
    }
  };

  const sendMessage = async (textOverride?: string) => {
    const textToSend = (textOverride ?? inputText).trim();
    if (!textToSend || isSendingRef.current) return;

    unlockAudioPlayback();
    stopAudioPlayback();
    streamAbortRef.current?.abort();
    const abortController = new AbortController();
    streamAbortRef.current = abortController;

    const activeLang = selectedLangRef.current;
    const priorMessages = messagesRef.current;
    const shouldSpeak = readAloudRef.current;
    const turnSpeechToken = speechIdRef.current;
    speechStreamActiveRef.current = shouldSpeak;

    setErrorBanner(null);
    setStreamingReply(null);
    setStreamingToolEvents([]);
    if (!textOverride) setInputText("");

    const userTurn: ChatTurn = {
      role: "user",
      text: textToSend,
      language: activeLang.name,
      timestamp: new Date().toISOString(),
    };
    const nextHistory = [...priorMessages, userTurn];
    setMessages(nextHistory);
    setIsSending(true);
    isSendingRef.current = true;

    let liveReplyText = "";
    let liveToolEvents: ToolEvent[] = [];
    let handledReply = false;

    try {
      const res = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: textToSend,
          languageCode: activeLang.code,
          languageName: activeLang.name,
          history: priorMessages.map((m) => ({ role: m.role, text: m.text })),
        }),
        signal: abortController.signal,
      });

      if (!res.ok || !res.body) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || "Unable to reach CareCall assistant.");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      const processLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        const event = JSON.parse(trimmed) as {
          type?: string;
          text?: string;
          reply?: string;
          toolEvents?: ToolEvent[];
          emergencyAlert?: { triggered: boolean; message?: string };
          state?: CareCallDatabaseState;
          error?: string;
        };

        if (event.type === "error") {
          throw new Error(event.error || "Unable to reach CareCall assistant.");
        }

        if (event.type === "tools") {
          liveToolEvents = event.toolEvents || [];
          setStreamingToolEvents(liveToolEvents);
          if (event.state) {
            setDbState(event.state);
            onAppointmentChange?.();
          }
          return;
        }

        if (event.type === "delta" && typeof event.text === "string" && event.text) {
          liveReplyText += event.text;
          setStreamingReply(liveReplyText);

          if (
            shouldSpeak &&
            readAloudRef.current &&
            speechIdRef.current === turnSpeechToken
          ) {
            speechBufferRef.current += event.text;
            const { chunks, remainder } = extractSpeakableChunks(
              speechBufferRef.current,
              hasSpokenFirstChunkRef.current,
            );
            speechBufferRef.current = remainder;

            for (const chunk of chunks) {
              hasSpokenFirstChunkRef.current = true;
              enqueueSpeechChunk(chunk, activeLang, turnSpeechToken);
            }
          }
          return;
        }

        if (event.type === "reply") {
          handledReply = true;
          if (event.state) {
            setDbState(event.state);
            onAppointmentChange?.();
          }
          if (event.emergencyAlert?.triggered && event.emergencyAlert.message) {
            setEmergencyBanner(event.emergencyAlert.message);
          } else {
            setEmergencyBanner(null);
          }

          const replyText =
            event.reply ||
            liveReplyText.trim() ||
            "I am listening. How can I help you?";
          const finalTools = event.toolEvents || liveToolEvents;

          if (
            shouldSpeak &&
            readAloudRef.current &&
            speechIdRef.current === turnSpeechToken
          ) {
            const tailSource =
              liveReplyText.length > 0 ? speechBufferRef.current : replyText;
            speechBufferRef.current = "";
            const tailChunk = sanitizeSpeechText(tailSource);
            if (tailChunk) {
              hasSpokenFirstChunkRef.current = true;
              enqueueSpeechChunk(tailChunk, activeLang, turnSpeechToken);
            }
          }

          speechStreamActiveRef.current = false;
          if (
            !isDrainingSpeechRef.current &&
            speechQueueRef.current.length === 0 &&
            speechIdRef.current === turnSpeechToken
          ) {
            setIsSpeaking(false);
          }

          const assistantTurn: ChatTurn = {
            role: "assistant",
            text: replyText,
            language: activeLang.name,
            toolEvents: finalTools,
            emergencyAlert: event.emergencyAlert?.triggered
              ? { triggered: true, message: event.emergencyAlert.message || replyText }
              : undefined,
            timestamp: new Date().toISOString(),
          };
          setStreamingReply(null);
          setStreamingToolEvents([]);
          setMessages((prev) => [...prev, assistantTurn]);
          setIsSending(false);
          isSendingRef.current = false;
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          processLine(line);
        }
      }
      if (buffer.trim()) {
        processLine(buffer);
      }

      if (!handledReply && liveReplyText.trim()) {
        const assistantTurn: ChatTurn = {
          role: "assistant",
          text: liveReplyText.trim(),
          language: activeLang.name,
          toolEvents: liveToolEvents,
          timestamp: new Date().toISOString(),
        };
        setStreamingReply(null);
        setStreamingToolEvents([]);
        setMessages((prev) => [...prev, assistantTurn]);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      const msg =
        err instanceof Error ? err.message : "Something went wrong sending your message.";
      setErrorBanner(msg);
      setStreamingReply(null);
      setStreamingToolEvents([]);
      speechStreamActiveRef.current = false;
      if (!isDrainingSpeechRef.current && speechQueueRef.current.length === 0) {
        setIsSpeaking(false);
      }
    } finally {
      speechStreamActiveRef.current = false;
      setIsSending(false);
      isSendingRef.current = false;
    }
  };

  const clearSilenceTimer = () => {
    if (silenceTimerRef.current !== null) {
      window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  };

  const releaseMicStream = () => {
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    setMicStream(null);
  };

  const stopListening = () => {
    clearSilenceTimer();
    hasSpokenRef.current = false;
    setIsListening(false);
    setVoiceDetected(false);

    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        releaseMicStream();
      }
    } else {
      releaseMicStream();
    }
  };

  useEffect(() => {
    return () => {
      clearSilenceTimer();
      streamAbortRef.current?.abort();
      stopAudioPlayback();
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      releaseMicStream();
    };
  }, []);

  const handleVoiceDetected = (detected: boolean) => {
    setVoiceDetected(detected);
    if (!isListening) return;
    if (detected) {
      hasSpokenRef.current = true;
      clearSilenceTimer();
    } else if (hasSpokenRef.current && silenceTimerRef.current === null) {
      silenceTimerRef.current = window.setTimeout(() => {
        silenceTimerRef.current = null;
        stopListening();
      }, 1400);
    }
  };

  const startSpeechRecognitionFallback = (): boolean => {
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRec) return false;

    try {
      const rec = new SpeechRec();
      rec.lang = selectedLangRef.current.bcp47;
      rec.interimResults = false;
      rec.continuous = false;

      rec.onresult = (event) => {
        const transcript = Array.from(event.results)
          .map((r) => r[0].transcript)
          .join(" ")
          .trim();
        stopListening();
        if (transcript) {
          sendMessage(transcript);
        }
      };
      rec.onerror = () => {
        stopListening();
        setErrorBanner(
          "Could not capture voice with browser speech recognition. Please allow microphone access or type your message below.",
        );
      };
      rec.onend = () => {
        setIsListening(false);
      };

      recognitionRef.current = rec;
      setIsListening(true);
      rec.start();
      return true;
    } catch {
      return false;
    }
  };

  const toggleMicrophone = async () => {
    if (isListening) {
      stopListening();
      return;
    }
    if (isTranscribing || isSending) return;

    setErrorBanner(null);
    unlockAudioPlayback();
    stopAudioPlayback();
    clearSilenceTimer();
    hasSpokenRef.current = false;

    if (
      navigator.mediaDevices &&
      navigator.mediaDevices.getUserMedia &&
      typeof MediaRecorder !== "undefined"
    ) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        micStreamRef.current = stream;
        setMicStream(stream);

        const preferredTypes = [
          "audio/webm;codecs=opus",
          "audio/webm",
          "audio/mp4",
          "audio/ogg;codecs=opus",
        ];
        const supportedMime = preferredTypes.find((type) =>
          MediaRecorder.isTypeSupported(type),
        );
        const recorder = supportedMime
          ? new MediaRecorder(stream, { mimeType: supportedMime })
          : new MediaRecorder(stream);

        audioChunksRef.current = [];
        recorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) {
            audioChunksRef.current.push(e.data);
          }
        };

        recorder.onstop = async () => {
          const rawMime =
            recorder.mimeType || audioChunksRef.current[0]?.type || "audio/webm";
          const cleanMimeType = rawMime.split(";")[0].trim() || "audio/webm";
          const blob = new Blob(audioChunksRef.current, { type: cleanMimeType });
          audioChunksRef.current = [];
          mediaRecorderRef.current = null;
          releaseMicStream();

          if (blob.size < 150) {
            setErrorBanner(
              "No voice was captured. Tap 'Tap to Speak', speak clearly, then tap 'Stop & Send'.",
            );
            return;
          }

          setIsTranscribing(true);
          try {
            const base64 = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onloadend = () => {
                const result = String(reader.result || "");
                const encoded = result.split(",")[1] || "";
                if (!encoded) {
                  reject(new Error("Empty audio recording"));
                } else {
                  resolve(encoded);
                }
              };
              reader.onerror = () => reject(new Error("Failed to read audio"));
              reader.readAsDataURL(blob);
            });

            const res = await fetch("/api/transcribe", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                audioBase64: base64,
                mimeType: cleanMimeType,
                languageName: selectedLangRef.current.name,
              }),
            });
            const data = (await res.json()) as { text?: string; error?: string };
            if (!res.ok) {
              setErrorBanner(
                data.error ||
                  "Could not transcribe audio. Please try speaking again or type below.",
              );
              return;
            }
            const transcript = (data.text || "").trim();
            if (!transcript) {
              setErrorBanner(
                "I couldn't hear any words clearly. Please try speaking a little closer or type below.",
              );
              return;
            }
            await sendMessage(transcript);
          } catch {
            setErrorBanner(
              "Could not transcribe your voice. Please check your connection or type below.",
            );
          } finally {
            setIsTranscribing(false);
          }
        };

        mediaRecorderRef.current = recorder;
        setIsListening(true);
        recorder.start(250);
        return;
      } catch (err) {
        releaseMicStream();
        const errName = err instanceof Error ? err.name : "";
        if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
          setErrorBanner(
            "Microphone permission is blocked. Please allow microphone access in your browser address bar, or type your message below.",
          );
          return;
        }
        if (startSpeechRecognitionFallback()) {
          return;
        }
        setErrorBanner(
          "Microphone access is unavailable here. Please plug in or allow a microphone, or type your request below.",
        );
        setIsListening(false);
        return;
      }
    }

    if (startSpeechRecognitionFallback()) {
      return;
    }

    setErrorBanner("Voice recording is not supported in this browser. Please type your request below.");
  };

  const handleCancelAppointment = async (appointmentId: string) => {
    try {
      const res = await fetch(`/api/appointments/${appointmentId}/cancel`, {
        method: "POST",
      });
      const data = (await res.json()) as {
        state?: CareCallDatabaseState;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Could not cancel appointment.");
      }
      if (data.state) setDbState(data.state);
      setConfirmCancelId(null);
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Could not cancel appointment.",
      );
    }
  };

  const visibleLanguages = showAllLanguages
    ? INDIAN_LANGUAGES
    : INDIAN_LANGUAGES.slice(0, 6);
  const starterPrompts =
    QUICK_PROMPTS_BY_LANGUAGE[selectedLang.code] || QUICK_PROMPTS_BY_LANGUAGE.en;
  const activeAppointments: AppointmentRecord[] =
    dbState?.appointments.filter((a) => a.status !== "cancelled") || [];

  const orbHue = emergencyBanner ? 140 : isListening ? 195 : isSpeaking ? 25 : 325;

  return (
    <section
      id="carecall"
      data-sec="carecall"
      aria-label="Laya CareCall Voice Assistant"
      className="mx-auto mt-5 w-full max-w-[1180px] px-4 sm:px-6"
    >
      <div className="overflow-hidden rounded-2xl border border-stone-200/90 bg-white shadow-[0_30px_80px_-34px_rgba(16,13,11,0.22)]">
        {/* Language & Mode Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200/80 bg-[#fcfaf7] px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-xs font-semibold tracking-wide text-stone-600">
              Language:
            </span>
            {visibleLanguages.map((lang) => {
              const active = lang.code === selectedLang.code;
              return (
                <button
                  key={lang.code}
                  type="button"
                  onClick={() => handleLanguageChange(lang)}
                  className={`min-h-[36px] rounded-lg px-3 py-1.5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? "bg-[#100d0b] text-white"
                      : "bg-stone-100 text-stone-700 hover:bg-stone-200"
                  }`}
                >
                  {lang.nativeName}
                  {lang.code !== "en" ? ` · ${lang.name}` : ""}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setShowAllLanguages((v) => !v)}
              className="min-h-[36px] rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50 whitespace-nowrap shrink-0"
            >
              {showAllLanguages ? "Fewer languages" : "+6 Indian languages"}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg bg-stone-100 p-1">
              <button
                type="button"
                onClick={() => setActiveTab("assistant")}
                className={`min-h-[34px] rounded-md px-3.5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                  activeTab === "assistant"
                    ? "bg-white text-stone-900 shadow-xs"
                    : "text-stone-600 hover:text-stone-900"
                }`}
              >
                CareCall Voice
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("appointments")}
                className={`min-h-[34px] rounded-md px-3.5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                  activeTab === "appointments"
                    ? "bg-white text-stone-900 shadow-xs"
                    : "text-stone-600 hover:text-stone-900"
                }`}
              >
                Appointments ({activeAppointments.length})
              </button>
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
                  const latestAssistant = [...messagesRef.current]
                    .reverse()
                    .find((m) => m.role === "assistant");
                  if (latestAssistant) {
                    speakText(latestAssistant.text, selectedLang, true);
                  }
                }
              }}
              aria-label={readAloud ? "Mute CareCall voice" : "Read replies aloud"}
              className={`flex min-h-[38px] items-center gap-2 rounded-lg border px-3 text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                readAloud
                  ? "border-teal-700/20 bg-teal-50 text-teal-900"
                  : "border-stone-200 bg-white text-stone-600"
              }`}
            >
              {readAloud ? <Volume2 size={16} /> : <VolumeX size={16} />}
              <span>{readAloud ? "Voice On" : "Muted"}</span>
            </button>
          </div>
        </div>

        {emergencyBanner ? (
          <div
            role="alert"
            className="flex flex-col gap-3 border-b border-red-200 bg-red-50 px-6 py-5 text-red-950 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 shrink-0 text-red-700" size={24} />
              <div>
                <p className="text-base font-bold text-red-900">
                  Medical Emergency Guidance — Call 108 or 112 Immediately
                </p>
                <p className="mt-1 text-sm leading-relaxed text-red-900">
                  {emergencyBanner}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <a
                href="tel:108"
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 whitespace-nowrap shrink-0"
              >
                <PhoneCall size={16} />
                Call 108 Ambulance
              </a>
            </div>
          </div>
        ) : null}

        {activeTab === "appointments" ? (
          <div className="p-6 sm:p-8">
            <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl font-semibold tracking-tight text-stone-900">
                  Upcoming Appointments
                </h2>
                <p className="mt-1 text-sm text-stone-600">
                  Verified bookings stored in the Laya CareCall backend.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab("assistant")}
                className="min-h-[44px] rounded-lg bg-[#100d0b] px-4 py-2 text-sm font-medium text-white hover:bg-stone-800 whitespace-nowrap shrink-0"
              >
                Book New Appointment
              </button>
            </div>

            {activeAppointments.length === 0 ? (
              <div className="rounded-xl border border-stone-200 bg-stone-50 p-8 text-center">
                <p className="text-base font-medium text-stone-800">
                  No upcoming appointments yet.
                </p>
                <p className="mt-1 text-sm text-stone-600">
                  Speak or type in {selectedLang.name} to find a doctor and book a slot.
                </p>
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {activeAppointments.map((appt) => (
                  <div
                    key={appt.id}
                    className="flex flex-col justify-between rounded-xl border border-stone-200 bg-[#fcfaf7] p-5"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2 text-xs font-medium text-stone-500">
                        <span>{appt.id}</span>
                        <span className="inline-flex items-center gap-1 font-semibold text-teal-800">
                          <CheckCircle2 size={14} />
                          {appt.status.toUpperCase()}
                        </span>
                      </div>
                      <h3 className="mt-2 text-lg font-semibold text-stone-900">
                        {appt.doctorName}
                      </h3>
                      <p className="text-sm text-stone-700">
                        {appt.speciality} · {appt.hospitalName}
                      </p>
                      <div className="mt-3 space-y-1 text-sm text-stone-700 tabular-nums">
                        <p>
                          <strong>Patient:</strong> {appt.patientName} ({appt.patientPhone})
                        </p>
                        <p>
                          <strong>Date & Time:</strong> {appt.date} at {appt.time}
                        </p>
                      </div>
                    </div>

                    <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-stone-200 pt-4">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTab("assistant");
                          sendMessage(
                            `I would like to reschedule appointment ${appt.id} with ${appt.doctorName}`,
                          );
                        }}
                        className="min-h-[40px] rounded-lg border border-stone-300 bg-white px-3.5 py-2 text-sm font-medium text-stone-800 hover:bg-stone-100 whitespace-nowrap shrink-0"
                      >
                        Reschedule
                      </button>

                      {confirmCancelId === appt.id ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleCancelAppointment(appt.id)}
                            className="min-h-[40px] rounded-lg bg-red-700 px-3.5 py-2 text-sm font-medium text-white hover:bg-red-800 whitespace-nowrap shrink-0"
                          >
                            Confirm Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmCancelId(null)}
                            className="min-h-[40px] rounded-lg px-3 py-2 text-sm text-stone-600 hover:bg-stone-100 whitespace-nowrap shrink-0"
                          >
                            Keep
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmCancelId(appt.id)}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3.5 py-2 text-sm font-medium text-red-700 hover:bg-red-50 whitespace-nowrap shrink-0"
                        >
                          <XCircle size={15} />
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 items-stretch lg:grid-cols-12">
            {/* Left Major Centerpiece: Exact VoicePoweredOrb */}
            <div className="flex flex-col items-center justify-between bg-[#100d0b] px-6 py-6 text-white lg:col-span-5">
              <div className="w-full text-center">
                <p className="text-xs font-medium tracking-wider text-amber-200/80 uppercase">
                  Laya CareCall · {selectedLang.nativeName}
                </p>
                <p className="mt-1 text-base font-medium text-white">
                  {isListening
                    ? voiceDetected
                      ? "Listening to your voice..."
                      : "Speak now · Tap button below when done"
                    : isTranscribing
                      ? "Understanding your voice..."
                      : isSpeaking
                        ? "Reading options aloud..."
                        : isSending
                          ? "Checking hospital availability..."
                          : "Tap the button below to speak"}
                </p>
              </div>

              {/* VoicePoweredOrb exact component as major centerpiece */}
              <div className="relative my-2 h-[220px] w-[220px] sm:h-[250px] sm:w-[250px]">
                <VoicePoweredOrb
                  hue={orbHue}
                  enableVoiceControl={isListening}
                  isSpeaking={isSpeaking}
                  audioStream={micStream}
                  voiceSensitivity={1.6}
                  maxRotationSpeed={1.3}
                  maxHoverIntensity={0.85}
                  onVoiceDetected={handleVoiceDetected}
                />
              </div>

              <div className="flex w-full max-w-sm flex-col items-center gap-2.5">
                <button
                  type="button"
                  onClick={toggleMicrophone}
                  disabled={isTranscribing || isSending}
                  className={`flex min-h-[48px] w-full items-center justify-center gap-3 rounded-xl px-6 py-2.5 text-base font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 ${
                    isListening
                      ? "bg-[#d9480f] text-white hover:bg-[#b83b0b]"
                      : "bg-white text-[#100d0b] hover:bg-stone-100"
                  }`}
                >
                  {isListening ? <MicOff size={20} /> : <Mic size={20} />}
                  <span>
                    {isListening
                      ? "Stop & Send Voice"
                      : isTranscribing
                        ? "Transcribing..."
                        : "Tap to Speak"}
                  </span>
                </button>

                <p className="text-center text-xs leading-relaxed text-stone-400">
                  For appointments only · Not medical diagnosis · Emergency? Call 108 / 112
                </p>
              </div>
            </div>

            {/* Right Interactive Conversation & Verified Backend Results */}
            <div className="flex flex-col justify-between bg-white lg:col-span-7">
              <div className="max-h-[340px] min-h-[260px] flex-1 space-y-4 overflow-y-auto p-5 sm:p-6">
                {messages.map((turn, idx) => {
                  const entities = turn.toolEvents
                    ? extractToolEntities(turn.toolEvents)
                    : { hospitals: [], doctors: [], slots: [] };

                  return (
                    <div
                      key={idx}
                      className={`flex flex-col ${
                        turn.role === "user" ? "items-end" : "items-start"
                      }`}
                    >
                      <div
                        className={`max-w-[92%] rounded-2xl px-4 py-3 text-base leading-relaxed ${
                          turn.role === "user"
                            ? "bg-[#100d0b] text-white"
                            : turn.emergencyAlert?.triggered
                              ? "border border-red-200 bg-red-50 text-red-950"
                              : "border border-stone-200 bg-[#fcfaf7] text-stone-900"
                        }`}
                      >
                        <p className="whitespace-pre-line">{turn.text}</p>
                        {turn.role === "assistant" && (
                          <div className="mt-2 flex items-center gap-3 text-xs text-stone-500">
                            <button
                              type="button"
                              onClick={() => {
                                const turnLang =
                                  INDIAN_LANGUAGES.find(
                                    (l) => l.name === turn.language,
                                  ) || selectedLang;
                                speakText(turn.text, turnLang, true);
                              }}
                              className="inline-flex items-center gap-1 font-medium text-teal-800 hover:underline"
                            >
                              <Volume2 size={13} />
                              Read aloud
                            </button>
                            {turn.toolEvents && turn.toolEvents.length > 0 && (
                              <span>
                                Verified via{" "}
                                {turn.toolEvents.map((t) => t.name).join(", ")}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Verified Hospitals returned from tool */}
                      {entities.hospitals.length > 0 && (
                        <div className="mt-3 grid w-full gap-2.5 sm:grid-cols-2">
                          {entities.hospitals.map((h) => (
                            <button
                              key={h.id}
                              type="button"
                              onClick={() =>
                                sendMessage(`I would like to book an appointment at ${h.name}`)
                              }
                              className="rounded-xl border border-stone-200 bg-white p-3.5 text-left text-sm transition-colors hover:border-teal-700 hover:bg-teal-50/40"
                            >
                              <div className="flex items-start gap-2">
                                <Hospital
                                  size={16}
                                  className="mt-0.5 shrink-0 text-[#0f7c6e]"
                                />
                                <div>
                                  <p className="font-semibold text-stone-900">
                                    {h.name}
                                  </p>
                                  <p className="mt-0.5 text-xs text-stone-600">
                                    {h.area}, {h.city}
                                  </p>
                                  <p className="mt-1 text-xs text-stone-700">
                                    {h.specialities.join(" · ")}
                                  </p>
                                  <p className="mt-1 text-xs text-stone-600">
                                    {h.appointmentInfo}
                                  </p>
                                  <span className="mt-1.5 inline-block text-xs font-semibold text-teal-800">
                                    Tap to book here →
                                  </span>
                                </div>
                              </div>
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Verified Doctors returned from tool */}
                      {entities.doctors.length > 0 && (
                        <div className="mt-3 grid w-full gap-2.5 sm:grid-cols-2">
                          {entities.doctors.map((d) => (
                            <button
                              key={d.id}
                              type="button"
                              onClick={() =>
                                sendMessage(
                                  `Check available slots for ${d.name} (${d.id})`,
                                )
                              }
                              className="rounded-xl border border-stone-200 bg-white p-3.5 text-left text-sm transition-colors hover:border-teal-700 hover:bg-teal-50/40"
                            >
                              <div className="flex items-start gap-2">
                                <Stethoscope
                                  size={16}
                                  className="mt-0.5 shrink-0 text-[#0f7c6e]"
                                />
                                <div>
                                  <p className="font-semibold text-stone-900">
                                    {d.name}
                                  </p>
                                  <p className="text-xs text-stone-600">
                                    {d.speciality} · {d.hospitalName}
                                  </p>
                                  <p className="mt-1 text-xs text-stone-700">
                                    Speaks: {d.languages.join(", ")} · ₹{d.consultationFeeInr}
                                  </p>
                                  <span className="mt-1.5 inline-block text-xs font-semibold text-teal-800">
                                    Tap to check slots →
                                  </span>
                                </div>
                              </div>
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Verified Available Slots returned from tool */}
                      {entities.slots.length > 0 && (
                        <div className="mt-3 flex w-full flex-wrap gap-2">
                          {entities.slots.map((s) => (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() =>
                                sendMessage(
                                  `I would like slot ${s.id} on ${s.date} at ${s.time}.`,
                                )
                              }
                              className="inline-flex min-h-[42px] items-center gap-2 rounded-lg border border-teal-700/30 bg-teal-50 px-3.5 py-2 text-sm font-medium text-teal-950 hover:bg-teal-100 whitespace-nowrap shrink-0"
                            >
                              <Calendar size={14} />
                              <span>
                                {s.date} · {s.time}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}

                {(streamingReply !== null || streamingToolEvents.length > 0) && (() => {
                  const liveEntities = extractToolEntities(streamingToolEvents);
                  return (
                    <div className="flex flex-col items-start">
                      {streamingReply !== null && (
                        <div className="max-w-[92%] rounded-2xl border border-stone-200 bg-[#fcfaf7] px-4 py-3 text-base leading-relaxed text-stone-900">
                          <p className="whitespace-pre-line">{streamingReply}</p>
                        </div>
                      )}

                      {liveEntities.hospitals.length > 0 && (
                        <div className="mt-3 grid w-full gap-2.5 sm:grid-cols-2">
                          {liveEntities.hospitals.map((h) => (
                            <div
                              key={h.id}
                              className="rounded-xl border border-stone-200 bg-white p-3.5 text-left text-sm"
                            >
                              <div className="flex items-start gap-2">
                                <Hospital
                                  size={16}
                                  className="mt-0.5 shrink-0 text-[#0f7c6e]"
                                />
                                <div>
                                  <p className="font-semibold text-stone-900">{h.name}</p>
                                  <p className="mt-0.5 text-xs text-stone-600">
                                    {h.area}, {h.city}
                                  </p>
                                  <p className="mt-1 text-xs text-stone-700">
                                    {h.specialities.join(" · ")}
                                  </p>
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {liveEntities.doctors.length > 0 && (
                        <div className="mt-3 grid w-full gap-2.5 sm:grid-cols-2">
                          {liveEntities.doctors.map((d) => (
                            <div
                              key={d.id}
                              className="rounded-xl border border-stone-200 bg-white p-3.5 text-left text-sm"
                            >
                              <div className="flex items-start gap-2">
                                <Stethoscope
                                  size={16}
                                  className="mt-0.5 shrink-0 text-[#0f7c6e]"
                                />
                                <div>
                                  <p className="font-semibold text-stone-900">{d.name}</p>
                                  <p className="text-xs text-stone-600">
                                    {d.speciality} · {d.hospitalName}
                                  </p>
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {liveEntities.slots.length > 0 && (
                        <div className="mt-3 flex w-full flex-wrap gap-2">
                          {liveEntities.slots.map((s) => (
                            <span
                              key={s.id}
                              className="inline-flex min-h-[42px] items-center gap-2 rounded-lg border border-teal-700/30 bg-teal-50 px-3.5 py-2 text-sm font-medium text-teal-950 whitespace-nowrap shrink-0"
                            >
                              <Calendar size={14} />
                              <span>
                                {s.date} · {s.time}
                              </span>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {isTranscribing && (
                  <div className="flex items-start">
                    <div className="rounded-2xl border border-stone-200 bg-[#fcfaf7] px-4 py-3 text-sm text-stone-600">
                      Transcribing your voice...
                    </div>
                  </div>
                )}

                {isSending && streamingReply === null && (
                  <div className="flex items-start">
                    <div className="rounded-2xl border border-stone-200 bg-[#fcfaf7] px-4 py-3 text-sm text-stone-600">
                      CareCall is checking verified hospital records...
                    </div>
                  </div>
                )}

                {errorBanner && (
                  <div
                    role="alert"
                    className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
                  >
                    {errorBanner}
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Starter Prompts + Input Bar */}
              <div className="border-t border-stone-200/80 bg-[#fcfaf7] p-4 sm:p-5">
                <div className="mb-3 flex flex-wrap gap-2">
                  {starterPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => sendMessage(prompt)}
                      disabled={isSending}
                      className="min-h-[38px] rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-left text-xs font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    sendMessage();
                  }}
                  className="flex items-center gap-2"
                >
                  <label htmlFor="carecall-message-input" className="sr-only">
                    Type your message in {selectedLang.name}
                  </label>
                  <input
                    id="carecall-message-input"
                    type="text"
                    value={inputText}
                    onChange={(e) => setInputText(e.target.value)}
                    placeholder={
                      selectedLang.code === "en"
                        ? "Type in English..."
                        : `Type in ${selectedLang.nativeName} or English...`
                    }
                    className="h-[48px] flex-1 rounded-xl border border-stone-300 bg-white px-4 text-base text-stone-900 placeholder:text-stone-400 focus:border-[#0f7c6e] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={isSending || !inputText.trim()}
                    aria-label="Send message"
                    className="flex h-[48px] items-center gap-2 rounded-xl bg-[#100d0b] px-5 text-sm font-semibold text-white hover:bg-stone-800 disabled:opacity-45 whitespace-nowrap shrink-0"
                  >
                    <Send size={16} />
                    <span>Send</span>
                  </button>
                </form>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
