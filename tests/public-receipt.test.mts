import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

const { checkRateLimit, clearRateLimitsForTests, clientIpFromHeaders } = await import(
  "@/lib/rate-limit"
);

beforeEach(() => {
  clearRateLimitsForTests();
});

test("allows up to max hits, then blocks within the window", () => {
  assert.equal(checkRateLimit("receipt:1.2.3.4", 3, 60_000), true);
  assert.equal(checkRateLimit("receipt:1.2.3.4", 3, 60_000), true);
  assert.equal(checkRateLimit("receipt:1.2.3.4", 3, 60_000), true);
  assert.equal(checkRateLimit("receipt:1.2.3.4", 3, 60_000), false);
  assert.equal(checkRateLimit("receipt:1.2.3.4", 3, 60_000), false);
});

test("budget is per key, not global", () => {
  assert.equal(checkRateLimit("receipt:1.1.1.1", 1, 60_000), true);
  assert.equal(checkRateLimit("receipt:1.1.1.1", 1, 60_000), false);
  assert.equal(checkRateLimit("receipt:2.2.2.2", 1, 60_000), true);
});

test("budget refills after the window passes", async () => {
  assert.equal(checkRateLimit("receipt:9.9.9.9", 1, 50), true);
  assert.equal(checkRateLimit("receipt:9.9.9.9", 1, 50), false);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(checkRateLimit("receipt:9.9.9.9", 1, 50), true);
});

test("clear resets all budgets", () => {
  assert.equal(checkRateLimit("receipt:5.5.5.5", 1, 60_000), true);
  assert.equal(checkRateLimit("receipt:5.5.5.5", 1, 60_000), false);
  clearRateLimitsForTests();
  assert.equal(checkRateLimit("receipt:5.5.5.5", 1, 60_000), true);
});

test("clientIpFromHeaders prefers x-forwarded-for first entry", () => {
  const headers = new Headers({ "x-forwarded-for": "203.0.113.7, 198.51.100.2" });
  assert.equal(clientIpFromHeaders(headers), "203.0.113.7");
});

test("clientIpFromHeaders falls back to x-real-ip, then unknown", () => {
  assert.equal(clientIpFromHeaders(new Headers({ "x-real-ip": "198.51.100.9" })), "198.51.100.9");
  assert.equal(clientIpFromHeaders(new Headers()), "unknown");
});
