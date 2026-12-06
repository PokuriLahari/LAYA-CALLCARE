import React from "react";
import { PhoneCall } from "lucide-react";
import {
  ELDERLY_LANGUAGE_OPTIONS,
  type ElderlyLangCode,
} from "../utils/elderlyFlow";

interface LanguageWelcomeScreenProps {
  onSelectLanguage: (code: ElderlyLangCode) => void;
}

export function LanguageWelcomeScreen({
  onSelectLanguage,
}: LanguageWelcomeScreenProps) {
  return (
    <div
      data-testid="language-welcome-screen"
      className="min-h-screen bg-[#faf7f2] text-[#100d0b] flex flex-col justify-between px-4 py-8 sm:px-6"
    >
      <header className="mx-auto flex w-full max-w-[780px] items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#0b5d4e] text-2xl font-bold text-white"
          >
            L
          </span>
          <div>
            <span className="text-2xl font-bold tracking-tight text-[#100d0b] sm:text-3xl">
              Laya CareCall
            </span>
          </div>
        </div>

        <a
          href="tel:108"
          className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-red-800 px-4 py-2 text-base font-bold text-white hover:bg-red-900 whitespace-nowrap"
        >
          <PhoneCall size={18} />
          <span>Emergency 108</span>
        </a>
      </header>

      <main className="mx-auto my-auto w-full max-w-[780px] py-10">
        <div className="rounded-3xl border-2 border-stone-300 bg-white p-7 shadow-xl sm:p-12">
          <p className="text-sm font-bold uppercase tracking-wider text-[#0b5d4e]">
            Step 1 · Choose Your Language
          </p>
          <h1 className="mt-3 text-3xl font-bold tracking-tight text-[#100d0b] sm:text-5xl leading-tight">
            Choose your language to begin
          </h1>
          <p className="mt-4 text-xl text-stone-700 leading-relaxed">
            మీ భాషను ఎంచుకోండి · अपनी भाषा चुनें · Select your preferred language
            to find verified hospitals and book doctor visits.
          </p>

          <div
            className="mt-8 grid gap-4 sm:grid-cols-3"
            role="group"
            aria-label="Choose your preferred language"
          >
            {ELDERLY_LANGUAGE_OPTIONS.map((opt) => (
              <button
                key={opt.code}
                type="button"
                data-testid={`welcome-lang-${opt.code}`}
                onClick={() => onSelectLanguage(opt.code)}
                className="flex min-h-[116px] flex-col items-center justify-center gap-2 rounded-2xl border-2 border-[#0b5d4e] bg-[#fcfaf7] px-5 py-6 text-center transition-all hover:bg-[#0b5d4e] hover:text-white focus:outline-none focus-visible:ring-4 focus-visible:ring-[#0b5d4e]/30 group"
              >
                <span className="text-3xl font-bold tracking-tight">
                  {opt.nativeName}
                </span>
                {opt.code !== "en" ? (
                  <span className="text-lg font-semibold text-stone-700 group-hover:text-teal-50">
                    {opt.englishName}
                  </span>
                ) : (
                  <span className="text-lg font-semibold text-stone-700 group-hover:text-teal-50">
                    Continue in English
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      </main>

      <footer className="mx-auto w-full max-w-[780px] text-center text-base text-stone-700">
        For routine doctor appointment booking across India · Not medical diagnosis
      </footer>
    </div>
  );
}
