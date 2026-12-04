/**
 * On-device ID-card OCR (Tesseract.js, in the browser). 100% free: no cloud
 * key, no card, no monthly limit. The card photo is downscaled locally and
 * OCRed locally — it is never uploaded anywhere, and the full ID number is
 * never returned, logged or stored (only the masked last-4 and a SHA-256
 * hash leave this module).
 *
 * Client-safe: browser APIs only (canvas, FileReader, WebCrypto). The
 * tesseract worker is loaded with a dynamic import inside ocrIdCard() so
 * this module never breaks SSR or the production build.
 *
 * Parsing rules mirror the old server-side Vision parser (lib/vision.ts):
 * same holder-name extraction, same PAN / Aadhaar / admit / I-card
 * detection and masking, same SHA-256 hex of the normalised full number.
 */
import type { IdType } from "@/types/pilot";

export type IdScanResult = {
  name: string;
  idType: IdType;
  masked: string;
  idHash: string;
};

const MAX_SIDE = 1600;

/** SHA-256 hex — byte-identical to the server's node:crypto hash(). */
async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Downscale a photo to at most 1600px on its longest side (JPEG ~0.85).
 * Phone photos are often 12–50 MP; OCR needs far less, and the smaller
 * image keeps the worker fast and the memory use low.
 */
export function downscaleImage(imageBase64: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
        const width = Math.max(1, Math.round(img.naturalWidth * scale));
        const height = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas unavailable");
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", 0.85));
      } catch (error) {
        reject(error instanceof Error ? error : new Error("Photo downscale failed"));
      }
    };
    img.onerror = () => reject(new Error("Photo could not be read"));
    img.src = imageBase64;
  });
}

const ID_LABELS = [
  "government of india", "aadhaar", "aadhar", "pan card", "permanent account number",
  "income tax", "department", "admit card", "roll no", "roll number", "candidate",
  "identity card", "student id", "i-card", "i card", "university", "college", "exam",
  "date of birth", "dob", "year of birth", "male", "female", "address", "signature",
  "father", "mother", "guardian", "valid", "issue", "enrolment", "enrollment", "board",
  "centre", "center", "session", "course", "branch", "school", "institute", "uidai",
  "unique identification", "elector", "voter", "driving", "licence", "license"
];

function isNameLike(line: string): boolean {
  const clean = line.trim();
  if (clean.length < 3 || clean.length > 60) return false;
  if (/\d/.test(clean)) return false;
  if (!/^[A-Za-z][A-Za-z .'-]+$/.test(clean)) return false;
  const words = clean.split(/\s+/);
  if (words.length < 2 || words.length > 5) return false;
  const lower = clean.toLowerCase();
  if (ID_LABELS.some((label) => lower.includes(label))) return false;
  return true;
}

/** Best-effort holder-name extraction from OCR lines. Never trusted blindly — the operator reviews and corrects it. */
function extractHolderName(lines: string[]): string {
  const labelled = lines.find((line) => /^(candidate'?s?\s+name|name\s+of\s+candidate|name)\s*[:\-]/i.test(line));
  if (labelled) {
    const after = labelled.replace(/^[^:\-]*[:\-]\s*/, "").trim();
    if (isNameLike(after)) return after;
  }
  const dobIndex = lines.findIndex((line) => /\b(dob|date of birth|year of birth)\b/i.test(line));
  if (dobIndex > 0) {
    for (let i = dobIndex - 1; i >= Math.max(0, dobIndex - 3); i--) {
      if (isNameLike(lines[i])) return lines[i].trim();
    }
  }
  const panIndex = lines.findIndex((line) => /permanent account number|income tax/i.test(line));
  if (panIndex >= 0) {
    for (let i = panIndex + 1; i < Math.min(lines.length, panIndex + 4); i++) {
      if (isNameLike(lines[i])) return lines[i].trim();
    }
  }
  const generic = lines.find((line) => isNameLike(line));
  return generic ? generic.trim() : "";
}

/**
 * Reads an ID card photo with on-device OCR and extracts only what the
 * counter needs: holder name, card type, the masked number (last 4
 * digits/characters) and a SHA-256 hash of the normalised full number for
 * matching. The full number is used only inside this function.
 */
export async function ocrIdCard(imageBase64: string): Promise<IdScanResult> {
  const empty: IdScanResult = { name: "", idType: "other", masked: "", idHash: "" };
  if (!imageBase64) return empty;
  const small = await downscaleImage(imageBase64);
  // Dynamic import: tesseract.js must never load during SSR or the build.
  // The worker script + English data load from its CDN at runtime (the
  // counter is online); nothing is uploaded — OCR runs in this browser.
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker("eng");
  let text = "";
  try {
    const result = await worker.recognize(small);
    text = result.data.text || "";
  } finally {
    await worker.terminate();
  }
  if (!text.trim()) return empty;
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const upper = text.toUpperCase();

  // Card type: admit-card wording first (its layouts vary most), then PAN, then Aadhaar.
  let idType: IdType = "other";
  let fullNumber = "";
  let masked = "";
  const panMatch = upper.match(/\b([A-Z]{5}[0-9]{4}[A-Z])\b/);
  const aadhaarLine = lines.find((line) => /\b\d{4}\s\d{4}\s\d{4}\b/.test(line) || /(?<!\d)\d{12}(?!\d)/.test(line));
  const aadhaarMasked = upper.match(/X{4}\s?X{4}\s?(\d{4})/);
  if (/ADMIT CARD|ROLL\s*NO/i.test(text)) {
    idType = "admit";
    const rollMatch = text.match(/ROLL\s*NO\.?\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-/]{3,19})/i);
    if (rollMatch) { fullNumber = rollMatch[1].toUpperCase(); masked = `XXXX-${fullNumber.slice(-4)}`; }
  } else if (panMatch) {
    idType = "pan";
    fullNumber = panMatch[1];
    masked = `XXXXX${fullNumber.slice(-4)}`;
  } else if (aadhaarLine) {
    idType = "aadhaar";
    const digits = aadhaarLine.replace(/\D/g, "");
    fullNumber = digits.slice(-12);
    masked = `XXXX-XXXX-${fullNumber.slice(-4)}`;
  } else if (aadhaarMasked) {
    idType = "aadhaar";
    masked = `XXXX-XXXX-${aadhaarMasked[1]}`;
  } else if (/IDENTITY CARD|STUDENT ID|I[-\s]?CARD/i.test(text)) {
    idType = "icard";
    const numLine = lines.find((line) => /\d{4,}/.test(line));
    const digits = numLine?.replace(/\D/g, "") || "";
    if (digits.length >= 4) { fullNumber = digits; masked = `XXXX-${digits.slice(-4)}`; }
  }
  const name = extractHolderName(lines);
  return {
    name,
    idType,
    masked,
    idHash: fullNumber ? await sha256Hex(fullNumber) : ""
  };
}
