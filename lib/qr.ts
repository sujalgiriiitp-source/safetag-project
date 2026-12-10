import { VenueType } from "@/types";
import { VENUE_TYPE_META } from "@/lib/constants";

export function buildTokenId(venueType: VenueType, sequence: number) {
  const shortCode = VENUE_TYPE_META[venueType].shortCode;
  // Random suffix makes token IDs non-enumerable: sequential IDs let anyone
  // scrape the whole deposit database via the public receipt lookup.
  // 16 random bytes = 128 bits of entropy (32 hex chars). An earlier
  // 3-byte (24-bit) suffix was small enough to brute-force, and legacy
  // sequential IDs (ST-EXAM-00001, no suffix) have zero entropy — they
  // stay valid for already-printed QR coupons, and are safe only because
  // the public receipt now returns masked fields (see lib/repository.ts
  // toPublicReceiptDeposit). Uses Web Crypto so this module stays safe
  // to import in client components.
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  return `ST-${shortCode}-${String(sequence).padStart(5, "0")}-${suffix}`;
}

export function buildShortCode(tokenId: string) {
  return tokenId.toLowerCase().replace(/[^a-z0-9]/g, "").slice(-10);
}

export function buildShortUrl(shortCode: string) {
  return `/r/${shortCode}`;
}

export function extractTokenId(input: string) {
  // Matches legacy sequential IDs (ST-EXAM-00001), the older 6-hex-char
  // suffix form (ST-EXAM-00001-A3F9C2), and the current 32-hex-char
  // suffix form (ST-EXAM-00001-<32 hex chars>).
  const match = input.match(/ST-[A-Z]+-\d{5}(?:-[A-Z0-9]{4,32})?/i);
  return match ? match[0].toUpperCase() : input.trim().toUpperCase();
}
