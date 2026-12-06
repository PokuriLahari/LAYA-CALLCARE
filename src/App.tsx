/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, PhoneCall } from "lucide-react";
import { CairnAgentsLanding, type CnlLogo } from "./components/ui/cairn-agents-landing";
import { CareCallVoicePanel } from "./components/CareCallVoicePanel";
import { CareCallConsole } from "./components/CareCallConsole";
import { LanguageWelcomeScreen } from "./components/LanguageWelcomeScreen";
import { AdminDashboard } from "./components/AdminDashboard";
import { INDIAN_LANGUAGES } from "./data/languages";
import {
  createEmptyBookingSession,
  filterUpcomingAppointments,
  loadBookingSession,
  loadCachedDirectory,
  loadHomeChatHistory,
  loadMirroredBookings,
  loadPreferredWelcomeLanguage,
  saveBookingSession,
  saveHomeChatHistory,
  savePreferredWelcomeLanguage,
} from "./utils/bookingPersistence";
import { getElderlyCopy, type ElderlyLangCode } from "./utils/elderlyFlow";
import {
  INITIAL_SHARED_LOCATION_STATE,
  normalizeHospitalSearchResponse,
  resolveKnownLocationCenter,
  type HospitalSearchApiResponse,
  type SharedLocationState,
} from "./utils/locationSearch";
import type {
  CareCallDatabaseState,
  HospitalRecord,
  LiveHospitalItem,
  LiveWebHospitalFallback,
  ToolEvent,
} from "./types/laya";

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
    lat: hospital.lat,
    lon: hospital.lon,
    specialities: hospital.specialities,
    style: palette.style,
    color: palette.color,
  };
}

function normalizeElderlyLang(code?: string | null): ElderlyLangCode {
  if (code === "te" || code === "hi" || code === "en") return code;
  return "en";
}

export default function App() {
  const [hasChosenLanguage, setHasChosenLanguage] = useState<boolean>(
    () => loadPreferredWelcomeLanguage() !== null,
  );
  const [view, setView] = useState<"home" | "booking" | "admin">("home");
  const [langCode, setLangCode] = useState<ElderlyLangCode>(() => {
    const welcomeLang = loadPreferredWelcomeLanguage();
    if (welcomeLang) return welcomeLang;
    const savedBookingLang = loadBookingSession()?.languageCode;
    if (savedBookingLang === "te" || savedBookingLang === "hi" || savedBookingLang === "en") {
      return savedBookingLang;
    }
    return normalizeElderlyLang(loadHomeChatHistory().languageCode);
  });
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
  const [locationState, setLocationState] = useState<SharedLocationState>(
    INITIAL_SHARED_LOCATION_STATE,
  );
  const [pendingLiveRequest, setPendingLiveRequest] =
    useState<LiveHospitalItem | null>(null);
  const [pendingVerifiedHospitalId, setPendingVerifiedHospitalId] = useState<
    string | null
  >(null);
  const locationSearchSeqRef = useRef(0);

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
  }, [refreshLiveState, view, hasChosenLanguage]);

  const executeHospitalLocationSearch = useCallback(
    async (query: string, explicitCity?: string) => {
      const trimmed = query.trim();
      if (!trimmed) {
        locationSearchSeqRef.current += 1;
        setLocationState(INITIAL_SHARED_LOCATION_STATE);
        return;
      }
      const seq = ++locationSearchSeqRef.current;
      const matched = resolveKnownLocationCenter(trimmed);
      const cityFilter = explicitCity || matched?.city || "All";

      setLocationState((prev) => ({
        ...prev,
        query: trimmed,
        cityFilter,
        userCoords: matched ? { lat: matched.lat, lon: matched.lon } : null,
        matchedHospitalIds: null,
        liveStatus: "loading",
        statusNote: `Searching hospitals near ${trimmed}...`,
      }));

      try {
        const params = new URLSearchParams({ location: trimmed });
        if (matched) {
          params.set("lat", String(matched.lat));
          params.set("lon", String(matched.lon));
        }
        const res = await fetch(`/api/hospitals?${params.toString()}`);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as HospitalSearchApiResponse;
        if (seq !== locationSearchSeqRef.current) return;
        if (data.olostepDiagnostic) {
          console.log(`[CareCall] olostep=${data.olostepDiagnostic}`);
        }
        const normalized = normalizeHospitalSearchResponse(
          data,
          trimmed,
          matched,
          null,
          copy.errors.liveSearchUnavailable,
        );
        setLocationState({
          ...normalized,
          cityFilter: explicitCity || normalized.cityFilter,
          source: "ui",
        });
      } catch {
        if (seq !== locationSearchSeqRef.current) return;
        setLocationState((prev) => ({
          ...prev,
          query: trimmed,
          cityFilter,
          liveHospitals: [],
          liveWebResults: [],
          liveStatus: "error",
          statusNote: copy.errors.liveSearchUnavailable,
        }));
      }
    },
    [copy.errors.liveSearchUnavailable],
  );

  const handleSelectCityChip = useCallback(
    (city: string) => {
      if (city === "All") {
        locationSearchSeqRef.current += 1;
        setLocationState(INITIAL_SHARED_LOCATION_STATE);
        return;
      }
      void executeHospitalLocationSearch(city, city);
    },
    [executeHospitalLocationSearch],
  );

  const handleSearchLocation = useCallback(
    async (query: string) => {
      const trimmed = query.trim();
      if (!trimmed) {
        locationSearchSeqRef.current += 1;
        setLocationState(INITIAL_SHARED_LOCATION_STATE);
        return;
      }
      await executeHospitalLocationSearch(trimmed);
    },
    [executeHospitalLocationSearch],
  );

  const handleClearLocation = useCallback(() => {
    locationSearchSeqRef.current += 1;
    setLocationState(INITIAL_SHARED_LOCATION_STATE);
  }, []);

  const handleUseLocation = useCallback(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setLocationState((prev) => ({
        ...prev,
        liveStatus: "idle",
        statusNote:
          "Location is not supported in this browser. Showing hospitals across all cities — choose a city or enter your area below.",
      }));
      return;
    }
    const seq = ++locationSearchSeqRef.current;
    setLocationState((prev) => ({
      ...prev,
      liveStatus: "loading",
      statusNote: "Detecting your location...",
    }));

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        if (seq !== locationSearchSeqRef.current) return;
        const { latitude: lat, longitude: lon } = position.coords;
        try {
          const res = await fetch(`/api/hospitals?lat=${lat}&lon=${lon}`);
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          const data = (await res.json()) as HospitalSearchApiResponse;
          if (seq !== locationSearchSeqRef.current) return;
          if (data.olostepDiagnostic) {
            console.log(`[CareCall] olostep=${data.olostepDiagnostic}`);
          }
          const resolvedLabel = (data.resolvedLocation || "").trim();
          const matchedCenter = resolvedLabel
            ? resolveKnownLocationCenter(resolvedLabel)
            : null;
          setLocationState({
            ...normalizeHospitalSearchResponse(
              data,
              resolvedLabel || `${lat.toFixed(3)}, ${lon.toFixed(3)}`,
              matchedCenter,
              { lat, lon },
              copy.errors.liveSearchUnavailable,
            ),
            source: "ui",
          });
        } catch {
          if (seq !== locationSearchSeqRef.current) return;
          setLocationState((prev) => ({
            ...prev,
            userCoords: { lat, lon },
            liveHospitals: [],
            liveWebResults: [],
            liveStatus: "error",
            statusNote: copy.errors.liveSearchUnavailable,
          }));
        }
      },
      () => {
        if (seq !== locationSearchSeqRef.current) return;
        setLocationState((prev) => ({
          ...prev,
          liveStatus: "idle",
          statusNote:
            "Location unavailable or denied. Showing hospitals across all cities — choose a city or enter your area below.",
        }));
      },
      { timeout: 10000, maximumAge: 60000 },
    );
  }, [copy.errors.liveSearchUnavailable]);

  const handleSyncLocationFromChatTool = useCallback(
    (toolEvents: ToolEvent[]) => {
      for (const ev of toolEvents) {
        if (ev.name !== "find_hospitals") continue;
        const args = (ev.args || {}) as { location?: string };
        const locArg = typeof args.location === "string" ? args.location.trim() : "";
        const res = (ev.result || {}) as {
          hospitals?: HospitalRecord[];
          liveHospitals?: LiveHospitalItem[];
          liveWebResult?: LiveWebHospitalFallback;
          liveWebStatus?: "ok" | "unconfigured" | "error" | "idle" | "empty";
          olostepDiagnostic?: string;
        };

        if (res.olostepDiagnostic) {
          console.log(`[CareCall] olostep=${res.olostepDiagnostic}`);
        }

        if (!locArg) {
          const allCount = liveState?.hospitals.length || 7;
          if ((res.hospitals?.length ?? 0) >= allCount) {
            locationSearchSeqRef.current += 1;
            setLocationState(INITIAL_SHARED_LOCATION_STATE);
          }
          continue;
        }

        const matched = resolveKnownLocationCenter(locArg);
        locationSearchSeqRef.current += 1;
        setLocationState({
          ...normalizeHospitalSearchResponse(
            {
              hospitals: res.hospitals || [],
              liveHospitals: res.liveHospitals || [],
              liveWebResults: res.liveWebResult ? [res.liveWebResult] : [],
              liveWebStatus:
                res.liveWebStatus ||
                (res.liveHospitals?.length || res.liveWebResult ? "ok" : "empty"),
              resolvedLocation: locArg,
              olostepDiagnostic: res.olostepDiagnostic,
            },
            locArg,
            matched,
            null,
            copy.errors.liveSearchUnavailable,
          ),
          source: "chat",
        });
      }
    },
    [copy.errors.liveSearchUnavailable, liveState?.hospitals.length],
  );

  const handleRequestLiveHospital = useCallback((item: LiveHospitalItem) => {
    setPendingVerifiedHospitalId(null);
    setPendingLiveRequest(item);
    setView("booking");
  }, []);

  const handleSelectVerifiedHospital = useCallback((hospitalId: string) => {
    setPendingLiveRequest(null);
    setPendingVerifiedHospitalId(hospitalId);
    setView("booking");
  }, []);

  const handleSelectWelcomeLanguage = (chosen: ElderlyLangCode) => {
    savePreferredWelcomeLanguage(chosen);
    const home = loadHomeChatHistory();
    saveHomeChatHistory(home.messages, chosen);
    const existingSession = loadBookingSession();
    saveBookingSession(
      existingSession
        ? { ...existingSession, languageCode: chosen }
        : createEmptyBookingSession(chosen),
    );
    void fetch("/api/conversation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ homeLanguageCode: chosen }),
    }).catch(() => {});
    setLangCode(chosen);
    setHasChosenLanguage(true);
  };

  const handleLanguageSync = (code: string) => {
    if (code === "te" || code === "hi" || code === "en") {
      savePreferredWelcomeLanguage(code);
      setLangCode(code);
    }
  };

  if (!hasChosenLanguage) {
    return (
      <LanguageWelcomeScreen onSelectLanguage={handleSelectWelcomeLanguage} />
    );
  }

  if (view === "admin") {
    return (
      <AdminDashboard
        onBackHome={() => setView("home")}
        onOpenBooking={() => setView("booking")}
        onStateRefresh={() => void refreshLiveState()}
      />
    );
  }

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

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setView("admin")}
                className="inline-flex min-h-[50px] items-center justify-center rounded-2xl border border-stone-300 bg-stone-100 px-4 py-2 text-base font-bold text-[#100d0b] hover:bg-stone-200 transition-colors whitespace-nowrap shrink-0"
              >
                Admin
              </button>
              <a
                href="tel:108"
                className="inline-flex min-h-[50px] items-center justify-center gap-2 rounded-2xl bg-red-800 px-5 py-2.5 text-base font-bold text-white transition-colors hover:bg-red-900 whitespace-nowrap shrink-0 sm:text-lg"
              >
                <PhoneCall size={20} />
                <span>{copy.headerEmergencyBtn}</span>
              </a>
            </div>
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
            initialLangCode={langCode}
            locationState={locationState}
            onSelectCityChip={handleSelectCityChip}
            onSearchLocation={handleSearchLocation}
            onUseLocation={handleUseLocation}
            onClearLocation={handleClearLocation}
            onLocationToolEvents={handleSyncLocationFromChatTool}
            pendingLiveRequest={pendingLiveRequest}
            onClearPendingLiveRequest={() => setPendingLiveRequest(null)}
            pendingVerifiedHospitalId={pendingVerifiedHospitalId}
            onClearPendingVerifiedHospitalId={() =>
              setPendingVerifiedHospitalId(null)
            }
            onAppointmentChange={() => void refreshLiveState()}
            onLanguageChange={handleLanguageSync}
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
        { label: "Admin", href: "#admin" },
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
      onAdminClick={() => setView("admin")}
      locationState={locationState}
      onSelectCityChip={handleSelectCityChip}
      onSearchLocation={handleSearchLocation}
      onUseLocation={handleUseLocation}
      onClearLocation={handleClearLocation}
      onRequestLiveHospital={handleRequestLiveHospital}
      onSelectVerifiedHospital={handleSelectVerifiedHospital}
      heroSlot={
        <CareCallVoicePanel
          initialLangCode={langCode}
          activeLocation={
            locationState.source === "ui" ? locationState.query : ""
          }
          onLanguageChange={handleLanguageSync}
          onOpenBooking={() => setView("booking")}
          onAppointmentChange={() => void refreshLiveState()}
          onLocationToolEvents={handleSyncLocationFromChatTool}
          onRequestLiveHospital={handleRequestLiveHospital}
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
              { label: "Admin", href: "#admin" },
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
