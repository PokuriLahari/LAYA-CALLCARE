import type {
  HospitalRecord,
  LiveHospitalItem,
  LiveWebHospitalFallback,
} from "../types/laya.ts";

export type LiveSearchStatus =
  | "idle"
  | "loading"
  | "ok"
  | "unconfigured"
  | "error"
  | "empty";

export interface SharedLocationState {
  query: string;
  cityFilter: string;
  userCoords: { lat: number; lon: number } | null;
  matchedHospitalIds: string[] | null;
  liveHospitals: LiveHospitalItem[];
  liveWebResults: LiveWebHospitalFallback[];
  liveStatus: LiveSearchStatus;
  statusNote: string;
  olostepDiagnostic?: string;
  source?: "none" | "ui" | "chat";
}

export const INITIAL_SHARED_LOCATION_STATE: SharedLocationState = {
  query: "",
  cityFilter: "All",
  userCoords: null,
  matchedHospitalIds: null,
  liveHospitals: [],
  liveWebResults: [],
  liveStatus: "idle",
  statusNote: "",
  source: "none",
};

export const KNOWN_CITY_CENTERS: Array<{
  pattern: RegExp;
  lat: number;
  lon: number;
  city?: string;
}> = [
  {
    pattern: /bengaluru|bangalore|old airport|indiranagar/i,
    lat: 12.9716,
    lon: 77.5946,
    city: "Bengaluru",
  },
  {
    pattern: /chennai|manapakkam|guindy|adyar/i,
    lat: 13.0827,
    lon: 80.2707,
    city: "Chennai",
  },
  {
    pattern: /vijayawada|mg road|ring road/i,
    lat: 16.5062,
    lon: 80.648,
    city: "Vijayawada",
  },
  {
    pattern: /delhi|saket|new delhi/i,
    lat: 28.6139,
    lon: 77.209,
    city: "Delhi",
  },
  {
    pattern: /hyderabad|banjara|jubilee|somajiguda/i,
    lat: 17.415,
    lon: 78.435,
    city: "Hyderabad",
  },
  { pattern: /mumbai/i, lat: 19.076, lon: 72.8777 },
  { pattern: /pune/i, lat: 18.5204, lon: 73.8567 },
  { pattern: /kolkata/i, lat: 22.5726, lon: 88.3639 },
  { pattern: /kochi/i, lat: 9.9312, lon: 76.2673 },
];

export function resolveKnownLocationCenter(query: string): {
  lat: number;
  lon: number;
  city?: string;
} | null {
  const clean = query.trim();
  if (!clean) return null;
  const match = KNOWN_CITY_CENTERS.find((entry) => entry.pattern.test(clean));
  if (!match) return null;
  return { lat: match.lat, lon: match.lon, city: match.city };
}

export interface HospitalSearchApiResponse {
  hospitals?: HospitalRecord[];
  liveHospitals?: LiveHospitalItem[];
  liveWebResults?: LiveWebHospitalFallback[];
  liveWebStatus?: "ok" | "unconfigured" | "error" | "idle" | "empty";
  resolvedLocation?: string;
  olostepDiagnostic?: string;
}

export function normalizeHospitalSearchResponse(
  data: HospitalSearchApiResponse,
  requestedLabel: string,
  matchedCenter: { lat: number; lon: number; city?: string } | null,
  coordsOverride: { lat: number; lon: number } | null,
  fallbackUnavailableText: string,
): SharedLocationState {
  const effectiveLabel = (data.resolvedLocation || requestedLabel || "").trim();
  const hospitals = Array.isArray(data.hospitals) ? data.hospitals : [];
  const liveHospitals = Array.isArray(data.liveHospitals)
    ? data.liveHospitals
    : [];
  const liveWebResults = Array.isArray(data.liveWebResults)
    ? data.liveWebResults
    : [];

  const hasLiveContent = liveHospitals.length > 0 || liveWebResults.length > 0;
  let liveStatus: LiveSearchStatus = "idle";
  if (hasLiveContent) {
    liveStatus = "ok";
  } else if (data.liveWebStatus === "unconfigured") {
    liveStatus = "unconfigured";
  } else if (data.liveWebStatus === "error") {
    liveStatus = "error";
  } else if (effectiveLabel) {
    liveStatus = "empty";
  }

  let statusNote = "";
  if (liveStatus === "ok") {
    statusNote = hospitals.length > 0
      ? `Showing ${hospitals.length} verified directory hospital${hospitals.length === 1 ? "" : "s"} and live web results near ${effectiveLabel}.`
      : `Showing live web results near ${effectiveLabel}. Please confirm by phone before visiting.`;
  } else if (liveStatus === "unconfigured" || liveStatus === "error") {
    statusNote = fallbackUnavailableText;
  } else if (liveStatus === "empty") {
    statusNote = hospitals.length > 0
      ? `Showing verified directory hospitals near ${effectiveLabel}. No extra live web listings returned right now.`
      : `No live hospitals found for "${effectiveLabel}". Showing verified directory hospitals across India.`;
  }

  return {
    query: effectiveLabel,
    cityFilter: matchedCenter?.city || "All",
    userCoords:
      coordsOverride ||
      (matchedCenter ? { lat: matchedCenter.lat, lon: matchedCenter.lon } : null),
    matchedHospitalIds:
      !matchedCenter && hospitals.length > 0 ? hospitals.map((h) => h.id) : null,
    liveHospitals,
    liveWebResults,
    liveStatus,
    statusNote,
    olostepDiagnostic: data.olostepDiagnostic,
  };
}
