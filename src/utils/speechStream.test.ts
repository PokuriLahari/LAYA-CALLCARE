import test from "node:test";
import assert from "node:assert/strict";
import {
  extractSpeakableChunks,
  sanitizeSpeechText,
  splitTtsSegment,
} from "./speechStream.ts";

test("extractSpeakableChunks does not split on Dr. abbreviations or times", () => {
  const { chunks, remainder } = extractSpeakableChunks(
    "You can see Dr. Kavitha Rao at 9.30 AM tomorrow. Would you like",
    false,
  );
  assert.deepEqual(chunks, ["You can see Dr. Kavitha Rao at 9.30 AM tomorrow."]);
  assert.equal(remainder, "Would you like");
});

test("extractSpeakableChunks flushes first clause early at natural pause once long enough", () => {
  const { chunks, remainder } = extractSpeakableChunks(
    "I found three heart hospitals in Hyderabad, Care Heart Hospital",
    false,
  );
  assert.deepEqual(chunks, ["I found three heart hospitals in Hyderabad,"]);
  assert.equal(remainder, "Care Heart Hospital");
});

test("extractSpeakableChunks supports Devanagari danda sentence delimiter", () => {
  const { chunks, remainder } = extractSpeakableChunks(
    "नमस्ते जी। मैं आपकी क्या सहायता",
    true,
  );
  assert.deepEqual(chunks, ["नमस्ते जी।"]);
  assert.equal(remainder, "मैं आपकी क्या सहायता");
});

test("extractSpeakableChunks supports Urdu full stop and question delimiters", () => {
  const { chunks, remainder } = extractSpeakableChunks(
    "السلام علیکم۔ آپ کو کس ڈاکٹر کا وقت چاہیے؟ باقی تفصیل",
    true,
  );
  assert.deepEqual(chunks, ["السلام علیکم۔", "آپ کو کس ڈاکٹر کا وقت چاہیے؟"]);
  assert.equal(remainder, "باقی تفصیل");
});

test("splitTtsSegment breaks long Indian-language text into <= 180 char chunks", () => {
  const longTelugu =
    "నమస్కారం, నేను లయా కేర్‌కాల్ సహాయకుడిని. హైదరాబాద్‌లోని బంజారా హిల్స్ కేర్ హార్ట్ హాస్పిటల్‌లో డాక్టర్ కవిత రావు ఉదయం తొమ్మిది గంటలకు అందుబాటులో ఉన్నారు. దయచేసి మీకు ఏ సమయం సౌకర్యంగా ఉంటుందో చెప్పండి.";
  const segments = splitTtsSegment(longTelugu, 90);
  assert.ok(segments.length >= 2);
  for (const s of segments) {
    assert.ok(s.length <= 90);
  }
});

test("sanitizeSpeechText removes hospital phone numbers and IDs cleanly", () => {
  const cleaned = sanitizeSpeechText(
    "Call **Care Hospital** +91 40 6165 6565 (DR-101) or 108 in emergencies.",
  );
  assert.equal(cleaned, "Call Care Hospital or 108 in emergencies.");
});
