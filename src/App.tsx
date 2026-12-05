/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useState } from "react";
import { ArrowLeft, PhoneCall } from "lucide-react";
import { CairnAgentsLanding, type CnlLogo } from "./components/ui/cairn-agents-landing";
import { CareCallVoicePanel } from "./components/CareCallVoicePanel";
import { CareCallConsole } from "./components/CareCallConsole";
import { INDIAN_LANGUAGES } from "./data/languages";
import {
  filterUpcomingAppointments,
  loadCachedDirectory,
  loadMirroredBookings,
} from "./utils/bookingPersistence";
import { getElderlyCopy, type ElderlyLangCode } from "./utils/elderlyFlow";
import type { CareCallDatabaseState, HospitalRecord } from "./types/laya";

const LOGO_STYLES: Array<{ style: CnlLogo["style"]; color: string }> = [
  { style: "heavy", color: "#0b5d4e" },
  { style: "badge", color: "#1d4ed8" },
  { style: "serif", color: "#991b1b" },
  { style: "mono", color: "#065f46" },
  { style: "round", color: "#4338ca" },
  { style: "script", color: "#b91c1c" },
  { style: "heavy", color: "#0f766e" },
];

function hospitalToLogo(hospital: HospitalRecord, idx: number): CnlLogo {
  const palette = LOGO_STYLES[idx % LOGO_STYLES.length];
  return {
    id: hospital.id,
    name: hospital.name,
    city: hospital.city,
    area: hospital.area,
    specialities: hospital.specialities,
    style: palette.style,
    color: palette.color,
  };
}

export default function App() {
  const [view, setView] = useState<"home" | "booking">("home");
  const [langCode, setLangCode] = useState<ElderlyLangCode>("en");
  const [liveState, setLiveState] = useState<CareCallDatabaseState | null>(() => {
    const dir = loadCachedDirectory();
    const mirrored = loadMirroredBookings();
    if (!dir && !mirrored) return null;
    return {
      hospitals: dir?.hospitals || [],
      doctors: dir?.doctors || [],
      slots: dir?.slots || [],
      patients: mirrored?.patients || [],
      appointments: mirrored?.appointments || [],
    };
  });

  const copy = getElderlyCopy(langCode);

  const refreshLiveState = useCallback(async () => {
    try {
      const res = await fetch("/api/state");
      if (!res.ok) return;
      const data = (await res.json()) as CareCallDatabaseState;
      setLiveState(data);
    } catch {
      // Keep cached directory & mirrored bookings when offline
    }
  }, []);

  useEffect(() => {
    void refreshLiveState();
  }, [refreshLiveState, view]);

  if (view === "booking") {
    return (
      <div className="min-h-screen bg-[#faf7f2] text-[18px] text-[#100d0b]">
        <header className="border-b-2 border-stone-300 bg-white">
          <div className="mx-auto flex max-w-[980px] flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setView("home")}
                className="inline-flex items-center gap-2 rounded-xl border border-stone-300 bg-stone-100 px-3 py-2 text-base font-bold text-[#100d0b] hover:bg-stone-200 transition-colors mr-1"
              >
                <ArrowLeft size={18} />
                <span>Home</span>
              </button>
              <span
                aria-hidden="true"
                className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#0b5d4e] text-2xl font-bold text-white"
              >
                L
              </span>
              <span className="text-2xl font-bold tracking-tight text-[#100d0b] sm:text-3xl">
                Laya CareCall
              </span>
            </div>

            <a
              href="tel:108"
              className="inline-flex min-h-[50px] items-center justify-center gap-2 rounded-2xl bg-red-800 px-5 py-2.5 text-base font-bold text-white transition-colors hover:bg-red-900 whitespace-nowrap shrink-0 sm:text-lg"
            >
              <PhoneCall size={20} />
              <span>{copy.headerEmergencyBtn}</span>
            </a>
          </div>
        </header>

        <main className="mx-auto max-w-[980px] px-4 py-6 sm:px-6 sm:py-8">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-3xl font-bold tracking-tight text-[#100d0b] sm:text-4xl">
                {copy.appHeading}
              </h1>
              <p className="mt-2 text-xl text-stone-800">{copy.appSubtitle}</p>
            </div>
          </div>

          <CareCallConsole
            onAppointmentChange={() => void refreshLiveState()}
            onLanguageChange={setLangCode}
            onBackToHome={() => setView("home")}
          />
        </main>
      </div>
    );
  }

  const verifiedHospitals = liveState?.hospitals || [];
  const verifiedDoctors = liveState?.doctors || [];
  const activeUpcomingCount = filterUpcomingAppointments(
    liveState?.appointments || [],
  ).length;
  const openSlotsCount = (liveState?.slots || []).filter((s) => s.available).length;

  const realLogos: CnlLogo[] | null =
    verifiedHospitals.length > 0
      ? verifiedHospitals.map(hospitalToLogo)
      : null;

  const realStats = liveState
    ? {
        kicker: "Live directory",
        title: "Available right now.",
        items: [
          {
            value: verifiedHospitals.length,
            label: "Verified hospitals in directory",
          },
          {
            value: verifiedDoctors.length,
            label: "Verified doctors across specialities",
          },
          {
            value: INDIAN_LANGUAGES.length,
            label: "Indian languages supported",
          },
          {
            value:
              activeUpcomingCount > 0 ? activeUpcomingCount : openSlotsCount,
            label:
              activeUpcomingCount > 0
                ? "Active upcoming appointments"
                : "Open OPD slots available",
          },
        ],
      }
    : null;

  return (
    <CairnAgentsLanding
      brand="Laya"
      palette="ember"
      nav={[
        { label: "CareCall", href: "#carecall" },
        { label: "Hospitals", href: "#customers" },
      ]}
      login={null}
      action={{ label: "Book a Doctor Visit", href: "#booking" }}
      announcement={{
        label: `Multilingual OPD Voice · ${INDIAN_LANGUAGES.length} Indian Languages`,
        href: "#carecall",
      }}
      title={"Every patient call,\nanswered kindly."}
      subtitle="Laya CareCall helps elderly patients find verified hospitals, check doctor availability, and book appointments calmly in their own language."
      primaryAction={{ label: "Book a Doctor Visit" }}
      onPrimary={() => setView("booking")}
      onBookingClick={() => setView("booking")}
      heroSlot={
        <CareCallVoicePanel
          onOpenBooking={() => setView("booking")}
          onAppointmentChange={() => void refreshLiveState()}
        />
      }
      scenarios={[]}
      liveCalls={null}
      logosLabel={
        realLogos
          ? "Verified hospitals across India in the Laya directory"
          : ""
      }
      logos={realLogos}
      canvas={null}
      call={null}
      stats={realStats}
      quotes={null}
      cta={null}
      footer={{
        tagline:
          "Laya CareCall: patient-friendly healthcare appointment assistance in Indian languages.",
        columns: [
          {
            title: "CareCall",
            links: [
              { label: "Voice Assistant", href: "#carecall" },
              { label: "Book a Doctor Visit", href: "#booking" },
            ],
          },
          {
            title: "Hospitals",
            links: [
              { label: "Verified Directory", href: "#customers" },
              { label: "Choose a Hospital", href: "#booking" },
            ],
          },
          {
            title: "Safety",
            links: [{ label: "Emergency 108 / 112", href: "#carecall" }],
          },
        ],
        note: "For appointment assistance only, not medical diagnosis.",
      }}
    />
  );
}
