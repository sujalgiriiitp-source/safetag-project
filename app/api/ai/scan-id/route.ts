import { NextRequest, NextResponse } from "next/server";
import { scanIdCardFromImage } from "@/lib/vision";
import { getCurrentSession } from "@/lib/session";
import { authorize } from "@/lib/pilot/custody";
import { failure, jsonBody, limit } from "@/lib/pilot/security";
import { sanitizePhoto } from "@/lib/pilot/media";
import { isDemoMode } from "@/lib/demo-mode";

/**
 * OCRs an ID card photo (Aadhaar / PAN / admit card / I-card) with Vision
 * DOCUMENT_TEXT_DETECTION. Returns only the holder name, card type, masked
 * number (last 4) and a SHA-256 hash of the normalised number — the full
 * number never leaves the server and never reaches the browser.
 */
export async function POST(request: NextRequest) {
  try {
    const session = await getCurrentSession();
    if (!session) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
    if (!isDemoMode()) { await authorize(session); await limit("ai", session.operatorId, 10); }
    const { imageBase64 } = await jsonBody(request, 7_100_000);
    if (isDemoMode()) return NextResponse.json({ name: "", idType: "other", masked: "", idHash: "", source: "demo", warning: "Demo mode: ID details manually bharein / Fill ID details manually" });
    if (!process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON) return NextResponse.json({ name: "", idType: "other", masked: "", idHash: "", source: "unavailable", warning: "AI unavailable. Details manually bharein" });
    const bytes = await sanitizePhoto(Buffer.from(String(imageBase64).split(",")[1] || "", "base64"));
    const result = await scanIdCardFromImage(`data:image/jpeg;base64,${bytes.toString("base64")}`);
    return NextResponse.json({ ...result, warning: "OCR se bhara — galat ho to theek karein. Poora number kabhi save nahi hota." });
  } catch (error) {
    return failure(error);
  }
}
