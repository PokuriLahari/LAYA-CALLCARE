import { useState, useRef, useEffect } from "react";

interface UseSharedVoiceOptions {
  langCode: string;
  onTranscript: (transcript: string) => void;
  onError?: (errorKey: string, message?: string) => void;
}

export function useSharedVoice({ langCode, onTranscript, onError }: UseSharedVoiceOptions) {
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [plainError, setPlainError] = useState<string | null>(null);

  const recognitionRef = useRef<any>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const noSpeechTimerRef = useRef<number | null>(null);
  const isProcessingRef = useRef(false);

  const clearNoSpeechTimer = () => {
    if (noSpeechTimerRef.current !== null) {
      clearTimeout(noSpeechTimerRef.current);
      noSpeechTimerRef.current = null;
    }
  };

  const stopListening = () => {
    clearNoSpeechTimer();
    try {
      if (recognitionRef.current) {
        recognitionRef.current.stop();
        recognitionRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.stop();
      }
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((t) => t.stop());
        micStreamRef.current = null;
      }
    } catch {
      // ignore cleanup errors
    }
    setIsListening(false);
    setIsTranscribing(false);
  };

  const startListening = async () => {
    stopListening();
    setPlainError(null);

    if (typeof window === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      const msg = "The microphone is not supported by your browser.";
      setPlainError(msg);
      onError?.("micUnavailable", msg);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      micStreamRef.current = stream;
      setIsListening(true);

      // 8-second no-speech timeout
      clearNoSpeechTimer();
      noSpeechTimerRef.current = window.setTimeout(() => {
        stopListening();
        const msg = "Nothing was heard. Please tap Tap to Speak again and speak clearly.";
        setPlainError(msg);
        onError?.("voiceUnclear", msg);
      }, 8000);

      const SpeechRecognitionCtor =
        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

      if (SpeechRecognitionCtor) {
        try {
          const rec = new SpeechRecognitionCtor();
          recognitionRef.current = rec;
          const bcp = langCode === "te" ? "te-IN" : langCode === "hi" ? "hi-IN" : "en-US";
          rec.lang = bcp;
          rec.interimResults = false;
          rec.continuous = false;

          rec.onresult = (event: any) => {
            clearNoSpeechTimer();
            const transcript = event.results?.[0]?.[0]?.transcript?.trim();
            stopListening();
            if (transcript && !isProcessingRef.current) {
              isProcessingRef.current = true;
              onTranscript(transcript);
              setTimeout(() => {
                isProcessingRef.current = false;
              }, 1200);
            }
          };

          rec.onerror = (err: any) => {
            if (err?.error === "no-speech") {
              // Allow the full 8-second timeout to trigger naturally
              return;
            }
            clearNoSpeechTimer();
            stopListening();
            const isBlocked = err?.error === "not-allowed" || err?.error === "service-not-allowed";
            const msg = isBlocked
              ? "Microphone is blocked. Tap the lock icon in the address bar, allow Microphone, then tap Tap to Speak again."
              : "We could not hear your voice clearly. Please tap Tap to Speak again.";
            setPlainError(msg);
            onError?.(isBlocked ? "micUnavailable" : "voiceUnclear", msg);
          };

          rec.onend = () => {
            if (noSpeechTimerRef.current !== null) {
              // Still within the 8-second listening window
              return;
            }
            stopListening();
          };

          rec.start();
          return;
        } catch {
          // Fall through to MediaRecorder if constructor fails
        }
      }

      // MediaRecorder fallback
      audioChunksRef.current = [];
      const mime = MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : MediaRecorder.isTypeSupported("audio/mp4")
          ? "audio/mp4"
          : "";
      const mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      mediaRecorderRef.current = mr;

      mr.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };

      mr.onstop = async () => {
        clearNoSpeechTimer();
        const blob = new Blob(audioChunksRef.current, { type: mime || "audio/webm" });
        audioChunksRef.current = [];
        if (blob.size < 300) {
          const msg = "Nothing was heard. Please tap Tap to Speak again.";
          setPlainError(msg);
          onError?.("voiceUnclear", msg);
          return;
        }

        setIsTranscribing(true);
        try {
          const reader = new FileReader();
          const base64 = await new Promise<string>((resolve, reject) => {
            reader.onloadend = () => {
              const res = String(reader.result || "").split(",")[1] || "";
              if (!res) reject(new Error("Empty audio"));
              else resolve(res);
            };
            reader.onerror = () => reject(new Error("Read failed"));
            reader.readAsDataURL(blob);
          });

          const sttRes = await fetch("/api/transcribe", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              audioBase64: base64,
              mimeType: mime || "audio/webm",
              languageName: langCode === "te" ? "Telugu" : langCode === "hi" ? "Hindi" : "English",
            }),
          });
          if (!sttRes.ok) throw new Error("transcribe_failed");
          const data = (await sttRes.json()) as { text?: string };
          const transcript = (data.text || "").trim();
          if (transcript && !isProcessingRef.current) {
            isProcessingRef.current = true;
            onTranscript(transcript);
            setTimeout(() => {
              isProcessingRef.current = false;
            }, 1200);
          } else {
            const msg = "We could not hear your voice clearly. Please tap Tap to Speak again.";
            setPlainError(msg);
            onError?.("voiceUnclear", msg);
          }
        } catch {
          const msg = "The speech service failed. Please type your message below.";
          setPlainError(msg);
          onError?.("assistantFailed", msg);
        } finally {
          setIsTranscribing(false);
          stopListening();
        }
      };

      mr.start();
    } catch {
      clearNoSpeechTimer();
      stopListening();
      const msg = "Microphone is blocked. Tap the lock icon in the address bar, allow Microphone, then tap Tap to Speak again.";
      setPlainError(msg);
      onError?.("micUnavailable", msg);
    }
  };

  useEffect(() => {
    return () => {
      stopListening();
    };
  }, []);

  return {
    isListening,
    isTranscribing,
    plainError,
    setPlainError,
    micStream: micStreamRef.current,
    startListening,
    stopListening,
    toggleListening: () => {
      if (isListening) stopListening();
      else void startListening();
    },
  };
}
