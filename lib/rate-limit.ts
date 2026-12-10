/**
 * In-memory sliding-window rate limiter, used as the fallback for public,
 * unauthenticated endpoints (receipt pages, short links) when MongoDB is
 * not configured (mock/demo mode) or is unreachable. Counters are per
 * server instance — on multi-instance deploys each instance enforces its
 * own budget, so the in-memory limiter alone cannot stop distributed
 * guessing. Production traffic goes through `checkPublicReceiptLimit`
 * below, which uses the Mongo-backed `limit()` in lib/pilot/security.ts
 * (one budget shared by all instances) and falls back to this limiter
 * only when MongoDB is unavailable.
 */

import { isMongoConfigured } from "@/lib/mongodb";
import { limit as mongoLimit, PilotError } from "@/lib/pilot/security";

export const PUBLIC_RECEIPT_LIMIT = { max: 120, windowMs: 60_000 } as const;

/**
 * Rate-limit check for the public receipt pages and short links.
 * Prefers the Mongo-backed limiter (shared across all Vercel serverless
 * instances); falls back to the in-memory limiter when MongoDB is not
 * configured (mock/demo mode) or the Mongo limiter errors (DB down).
 * Returns false when the budget is exhausted.
 */
export async function checkPublicReceiptLimit(ip: string): Promise<boolean> {
  let mongoConfigured = false;
  try {
    mongoConfigured = isMongoConfigured();
  } catch {
    mongoConfigured = false;
  }
  if (mongoConfigured) {
    try {
      await mongoLimit("public-receipt", ip, PUBLIC_RECEIPT_LIMIT.max, PUBLIC_RECEIPT_LIMIT.windowMs / 1000);
      return true;
    } catch (error) {
      if (error instanceof PilotError && error.status === 429) return false;
      // MongoDB unreachable — fall through to the per-instance limiter
      // rather than failing the receipt open outright.
    }
  }
  return checkRateLimit(`public-receipt:${ip}`, PUBLIC_RECEIPT_LIMIT.max, PUBLIC_RECEIPT_LIMIT.windowMs);
}

const hits = new Map<string, number[]>();

/** Record one hit for `key`. Returns false when the budget is exhausted. */
export function checkRateLimit(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((timestamp) => now - timestamp < windowMs);
  if (recent.length >= max) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5_000) {
    for (const [storedKey, timestamps] of hits) {
      if (timestamps.every((timestamp) => now - timestamp >= windowMs)) hits.delete(storedKey);
    }
  }
  return true;
}

export function clearRateLimitsForTests(): void {
  hits.clear();
}

/** First client IP from proxy headers, or "unknown" when absent. */
export function clientIpFromHeaders(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]?.trim() || "unknown";
  return headers.get("x-real-ip")?.trim() || "unknown";
}
