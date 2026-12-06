# Laya — CareCall Healthcare Voice & Appointment Assistant

Laya CareCall is a patient-friendly, elderly-first healthcare voice and appointment assistant supporting **Telugu, Hindi, English**, and additional Indian languages across Home, a 3-step booking flow, My Bookings, and an Admin view.

---

## Verified Runtime Architecture

### 1. AI Provider & Text-to-Speech (TTS)
- **AI provider (Groq only)**: Chat completions use Groq exclusively (live debug logs show `groq-stream` using `openai/gpt-oss-120b`, with automatic fallback to other active Groq chat models and a built-in deterministic assistant fallback in `src/server/localFreeTierAgent.ts` when `GROQ_API_KEY` is absent or unavailable). No other AI provider is used.
- **Voice Input (Speech-to-Text)**: Shared client voice hook (`src/utils/useSharedVoice.ts`) uses browser `SpeechRecognition` with an 8-second no-speech timeout and plain-language mic error handling, plus Whisper transcription via `POST /api/transcribe` when `GROQ_API_KEY` is configured.
- **Voice Output (TTS)**: Client speech playback (`CareCallVoicePanel.tsx` and `CareCallConsole.tsx`) tries server-generated audio via `POST /api/tts` first (including Google Translate TTS audio fetch when reachable on the server) and falls back to browser `window.speechSynthesis`.

### 2. Live Hospital Discovery (Olostep)
- **Directory + Live Web Search**: Searches for hospitals and doctors by speciality and location call `https://api.olostep.com/v1/answers` via `queryOlostepDiscovery` (45-second timeout, in-flight deduplication, and 5-minute TTL cache) whenever an explicit city or location is provided—even when verified directory hospitals exist in that city.
- **Strict Separation & Honesty**:
  - Live results are rendered in a separate section labelled **`Live web result`** with a clickable `sourceUrl`.
  - Phone numbers returned from live web search are explicitly labelled **`Phone (unverified)`** and must be confirmed by phone; missing numbers are never invented.
  - **No fake slots**: No OPD time slots are invented for live-discovered hospitals. Selecting **`Request this appointment`** opens Step 3 confirmation and saves an app-side **`phone_confirmation_request`** (`status: "request"`, time `"To be confirmed by phone"`) rather than a confirmed hospital slot.

### 3. Storage & Backend
- **Backend**: Single-process Express server (`server.ts` + `src/server/createApp.ts`; Vercel serverless adapter at `api/index.ts`), serving Vite middleware in development and `dist/` in production. No FastAPI, no Supabase, and no Postgres.
- **Persistence**: Server-side JSON file store (`data/laya-db.json` via `HealthcareStore` in `src/server/healthcareStore.ts`, or `/tmp/laya-db.json` on read-only serverless filesystems) paired with client `localStorage` mirroring for cached directories, home chat history, welcome language preference, and bookings (`src/utils/bookingPersistence.ts`).
- **Default Directory**: 7 verified seed hospitals (`HOSP-01` through `HOSP-07`) across 5 Indian cities (**Hyderabad, Bengaluru, Chennai, Vijayawada, Delhi**) serve as the default **`All Cities (7)`** view and fallback when no location is set or when live web search is unavailable.

### 4. Clinical Scope & Emergency Triage
- **Appointments Only**: CareCall assists with hospital/doctor lookup and routine appointment booking or phone-confirmation requests only. It does **not** provide medical diagnosis, medication advice, or treatment recommendations.
- **Urgent Symptom Detection**: Phrases indicating urgent emergencies (for example chest pain, severe breathlessness, stroke signs, or unconsciousness) bypass routine booking and direct the user immediately to Indian emergency services (**108 / 112**).

---

## Configuration (AI Studio Secrets / Local `.env`)

Configure secrets in **AI Studio Settings → Secrets** (or a local `.env` ignored by git — never commit real keys):

- `GROQ_API_KEY`: Optional Groq API key for LLM chat responses and Whisper audio transcription. When unset, CareCall falls back to its built-in deterministic flow (`localFreeTierAgent.ts`).
- `OLOSTEP_API_KEY`: Optional Olostep API key for live web hospital discovery. When unset, CareCall cleanly informs the user that live web search is unavailable right now and displays the verified directory.

---

## Development & Verification Commands

```bash
npm run dev       # Start Express + Vite dev server on port 3000
npm run lint      # TypeScript type-check (tsc --noEmit)
npm run build     # Build client bundle into dist/
npx --yes tsx --test src/server/healthcareStore.test.ts src/utils/elderlyFlow.test.ts
```

---

## Known Limitations

- **No patient authentication or admin authorization**: There is no phone/OTP login for patients and no full administrator authentication. The **Admin** view is currently openly reachable from the top navigation and displays real bookings from the store; any production deployment must enforce administrator authorization first. Test bookings should not be treated as real patient visits.
- **No external hospital booking APIs**: No hospital HIS/EHR or bed-management APIs exist or are integrated. Slot availability for the 7 verified hospitals comes strictly from the app's own store; live-discovered hospitals via Olostep create app-side phone-confirmation requests only. Live bed availability is not provided.
- **Non-transactional booking concurrency**: Verified slot booking performs a check-then-insert in the server JSON/in-memory store with duplicate detection (identical patient/doctor/date/time is blocked with HTTP 409, and cancelling a booking frees the slot immediately). Because this is not a Postgres/Supabase database transaction, two truly simultaneous requests are not guaranteed atomic.
- **Location accuracy & persistence**: A manually typed city or area performs text/city-center matching only and is not GPS-verified—distances shown for typed city searches (for example `0.0 km away` when matching a city center) are not GPS-verified, and the 5 km proximity concept is not a true GPS radius filter unless browser geolocation provides coordinates. Selected location state resets to `All Cities (7)` on page reload, and the initial welcome screen prompts for language only, not area.
- **No caregiver portal or reminders**: There is no caregiver dashboard and no automated reminder integration (no n8n, SMS, or WhatsApp delivery). Appointment details are not sent to any caregiver by default.
- **Runtime & device verification coverage**: Groq `429` rate-limit and timeout recovery paths are implemented and unit-tested with mocked responses, but a live upstream `429` rate-limit was not triggered in the preview. Real microphone capture was not tested across all physical hardware/browsers (the microphone-denied plain-language fallback and 8-second no-speech handling were verified in preview). Olostep live web search requires `OLOSTEP_API_KEY` in AI Studio Secrets.
