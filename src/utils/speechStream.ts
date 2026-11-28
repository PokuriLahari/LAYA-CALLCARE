const ABBREVIATIONS = new Set([
  "dr",
  "mr",
  "mrs",
  "ms",
  "prof",
  "sr",
  "jr",
  "st",
  "no",
  "rd",
  "ave",
  "opd",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
]);

export function sanitizeSpeechText(text: string): string {
  return text
    .replace(/\*\*/g, "")
    .replace(/[*#_`]/g, "")
    .replace(/(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{2,5}\)?[\s-]?){2,4}\d{3,5}/g, (match) => {
      const digits = match.replace(/\D/g, "");
      if (digits.length >= 7) return "";
      return match;
    })
    .replace(/\(\s*(?:DR|HOSP|SLOT|PAT|APT)-[\w-]+\s*\)/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,!?])/g, "$1")
    .trim();
}

function isAbbreviationBeforeDot(text: string, dotIndex: number): boolean {
  let start = dotIndex - 1;
  while (start >= 0 && /[A-Za-z]/.test(text[start])) {
    start -= 1;
  }
  const word = text.slice(start + 1, dotIndex).toLowerCase();
  return word.length > 0 && ABBREVIATIONS.has(word);
}

/**
 * Extracts speakable chunks incrementally from an LLM token stream buffer.
 * Yields complete sentences (respecting abbreviations like "Dr." and decimal numbers)
 * and, for the very first chunk, can also flush on an early natural comma/colon pause
 * once at least ~40 characters have arrived so audio begins almost immediately.
 */
export function extractSpeakableChunks(
  buffer: string,
  hasSpokenFirstChunk: boolean,
): { chunks: string[]; remainder: string } {
  const chunks: string[] = [];
  let cursor = 0;
  let firstChunkPending = !hasSpokenFirstChunk;

  for (let i = 0; i < buffer.length; i++) {
    const ch = buffer[i];
    const next = buffer[i + 1];

    // Newline break
    if (ch === "\n") {
      const raw = buffer.slice(cursor, i + 1);
      const cleaned = sanitizeSpeechText(raw);
      if (cleaned) {
        chunks.push(cleaned);
        firstChunkPending = false;
      }
      cursor = i + 1;
      continue;
    }

    // Sentence terminators followed by whitespace
    const isSentenceEndChar =
      ch === "." ||
      ch === "!" ||
      ch === "?" ||
      ch === "।" ||
      ch === "॥" ||
      ch === "۔" ||
      ch === "؟";

    if (isSentenceEndChar && next && /\s/.test(next)) {
      if (ch === ".") {
        const prev = buffer[i - 1] || "";
        // Skip decimals like 9.30 and abbreviations like Dr.
        if (/\d/.test(prev) && /\d/.test(buffer[i + 1] || "")) {
          continue;
        }
        if (isAbbreviationBeforeDot(buffer, i)) {
          continue;
        }
      }

      const raw = buffer.slice(cursor, i + 1);
      const cleaned = sanitizeSpeechText(raw);
      if (cleaned) {
        chunks.push(cleaned);
        firstChunkPending = false;
      }
      cursor = i + 2;
      i += 1;
      continue;
    }

    // Early first-chunk clause boundary (~42+ chars at comma/colon/dash + space)
    if (
      firstChunkPending &&
      (ch === "," ||
        ch === "،" ||
        ch === ";" ||
        ch === ":" ||
        ch === "—" ||
        ch === "–") &&
      next &&
      /\s/.test(next)
    ) {
      const candidate = sanitizeSpeechText(buffer.slice(cursor, i + 1));
      if (candidate.length >= 42) {
        chunks.push(candidate);
        firstChunkPending = false;
        cursor = i + 2;
        i += 1;
      }
    }
  }

  return {
    chunks,
    remainder: buffer.slice(cursor),
  };
}

export function splitTtsSegment(text: string, maxLen = 180): string[] {
  const clean = sanitizeSpeechText(text);
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const parts: string[] = [];
  let remaining = clean;

  while (remaining.length > maxLen) {
    const windowSlice = remaining.slice(0, maxLen);
    let cutAt = -1;
    for (let i = windowSlice.length - 1; i >= Math.floor(maxLen * 0.4); i--) {
      const c = windowSlice[i];
      if (
        c === "." ||
        c === "!" ||
        c === "?" ||
        c === "।" ||
        c === "۔" ||
        c === "؟" ||
        c === "," ||
        c === "،"
      ) {
        cutAt = i + 1;
        break;
      }
    }
    if (cutAt === -1) {
      cutAt = windowSlice.lastIndexOf(" ");
    }
    if (cutAt <= 0) {
      cutAt = maxLen;
    }
    const piece = remaining.slice(0, cutAt).trim();
    if (piece) parts.push(piece);
    remaining = remaining.slice(cutAt).trim();
  }

  if (remaining) parts.push(remaining);
  return parts;
}
