/**
 * In-memory sliding-window rate limiter for public, unauthenticated
 * endpoints (receipt pages, short links). Kept in-process on purpose:
 * the legacy receipt flow must also work without MongoDB (mock store),
 * so the Mongo-backed `limit()` in lib/pilot/security.ts is not usable
 * here. Counters are per server instance — on multi-instance deploys
 * each instance enforces its own budget.
 *
 * This slows (but cannot eliminate) guessing of bearer tokens: legacy
 * sequential token IDs are enumerable, and the 6-hex-char suffix on new
 * IDs is only 24 bits of entropy. See lib/qr.ts.
 */

export const PUBLIC_RECEIPT_LIMIT = { max: 120, windowMs: 60_000 } as const;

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
