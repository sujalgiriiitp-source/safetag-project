import vision from "@google-cloud/vision";
import { DEFAULT_ITEM_CATEGORIES } from "@/lib/constants";
import { VenueType } from "@/types";
import type { IdType } from "@/types/pilot";
import { parseJsonEnv } from "@/lib/utils";
import { isDemoMode } from "@/lib/demo-mode";
import { hash } from "@/lib/pilot/security";

const credentials = parseJsonEnv<{
  client_email: string;
  private_key: string;
}>(process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON);

const visionClient =
  credentials && process.env.GOOGLE_VISION_PROJECT_ID
    ? new vision.ImageAnnotatorClient({
        credentials,
        projectId: process.env.GOOGLE_VISION_PROJECT_ID
      })
    : null;

const LABEL_MAP: Record<string, string> = {
  "cell phone": "Mobile Phone",
  phone: "Mobile Phone",
  smartphone: "Mobile Phone",
  wallet: "Wallet",
  purse: "Wallet",
  backpack: "Bag",
  handbag: "Bag",
  bag: "Bag",
  watch: "Watch",
  key: "Keys",
  keys: "Keys",
  camera: "Camera",
  bottle: "Water Bottle",
  water: "Water Bottle",
  shoe: "Shoes",
  footwear: "Shoes",
  umbrella: "Umbrella",
  binoculars: "Binoculars",
  id: "ID Card",
  card: "ID Card"
};

export function detectFromFilename(fileName = "", venueType: VenueType) {
  const normalized = fileName.toLowerCase();
  const matches = Object.entries(LABEL_MAP)
    .filter(([needle]) => normalized.includes(needle))
    .map(([, item]) => item);

  const allowed = new Set(DEFAULT_ITEM_CATEGORIES[venueType]);
  return [...new Set(matches)].filter((item) => allowed.has(item));
}

export async function detectItemsFromImage(
  imageBase64: string,
  fileName: string,
  venueType: VenueType
) {
  const fallback = detectFromFilename(fileName, venueType);
  if (isDemoMode()) return fallback;
  if (!visionClient || !imageBase64) return [];
  const client = visionClient;

  const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "");
  const [batch] = await client.batchAnnotateImages({
    requests: [{ image: { content: cleanBase64 }, features: [{ type: "OBJECT_LOCALIZATION" }] }]
  }, { timeout: 5000 });
  const result = batch.responses?.[0];

  const objects = result?.localizedObjectAnnotations ?? [];
  const allowed = new Set(DEFAULT_ITEM_CATEGORIES[venueType]);

  const mapped = objects
    .map((item) => LABEL_MAP[item.name?.toLowerCase() ?? ""])
    .filter(Boolean)
    .filter((item) => allowed.has(item));

  return [...new Set(mapped)];
}

export type IdScanResult = {
  name: string; idType: IdType; masked: string; idHash: string;
  source: "google-vision" | "unavailable";
};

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
 * Reads an ID card photo with Vision DOCUMENT_TEXT_DETECTION and extracts
 * only what the counter needs: holder name, card type, the masked number
 * (last 4 digits/characters) and a SHA-256 hash of the normalised full
 * number for matching. The full number is used only inside this function —
 * it is never returned, logged or stored.
 */
export async function scanIdCardFromImage(imageBase64: string): Promise<IdScanResult> {
  const empty: IdScanResult = { name: "", idType: "other", masked: "", idHash: "", source: "unavailable" };
  if (!visionClient || !imageBase64) return empty;
  const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "");
  const [batch] = await visionClient.batchAnnotateImages({
    requests: [{ image: { content: cleanBase64 }, features: [{ type: "DOCUMENT_TEXT_DETECTION" }] }]
  }, { timeout: 8000 });
  const text = batch.responses?.[0]?.fullTextAnnotation?.text || "";
  if (!text.trim()) return { ...empty, source: "google-vision" };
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
    name, idType, masked,
    idHash: fullNumber ? hash(fullNumber) : "",
    source: "google-vision"
  };
}
