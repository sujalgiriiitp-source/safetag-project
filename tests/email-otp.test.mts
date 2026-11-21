import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

// No Gmail credentials and no MONGODB_URI in this process (NODE_ENV=test is
// already set by the npm test script): the module uses the in-memory mock
// store and the dev-only console fallback for codes.
delete process.env.GMAIL_USER;
delete process.env.GMAIL_APP_PASSWORD;
delete process.env.MONGODB_URI;

const {
  requestEmailOtp,
  verifyEmailOtp,
  normalizeEmail,
  hashOtpCode,
  createEmailOtpSession,
  getLatestEmailOtpSession,
  clearEmailOtpSessionsForTests
} = await import("@/lib/email-otp");

beforeEach(() => {
  clearEmailOtpSessionsForTests();
});

function captureCode(logs: string[]): string {
  const line = logs.find((entry) => entry.includes("Email OTP for"));
  assert.ok(line, "expected a dev OTP log line");
  const match = line.match(/: (\d{6}) —/);
  assert.ok(match, `expected a 6-digit code in log line: ${line}`);
  return match[1];
}

test("request sends a dev code and verify accepts it once, then rejects reuse", async () => {
  const logs: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => { logs.push(args.join(" ")); };
  try {
    const result = await requestEmailOtp("Operator@Example.com", "operator_login");
    assert.equal(result.mode, "dev");
  } finally {
    console.log = originalLog;
  }
  const code = captureCode(logs);

  // Stored only as a hash, never plaintext.
  const stored = await getLatestEmailOtpSession("operator@example.com", "operator_login");
  assert.ok(stored);
  assert.equal(stored.otpHash, createHash("sha256").update(code).digest("hex"));
  assert.notEqual(stored.otpHash, code);

  assert.equal(await verifyEmailOtp("operator@example.com", "operator_login", code), true);
  assert.equal(await verifyEmailOtp("operator@example.com", "operator_login", code), false);
});

test("wrong codes fail and five wrong attempts lock the code out", async () => {
  const logs: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => { logs.push(args.join(" ")); };
  try {
    await requestEmailOtp("lockout@example.com", "operator_login");
  } finally {
    console.log = originalLog;
  }
  const code = captureCode(logs);
  const wrong = code === "000000" ? "111111" : "000000";

  for (let i = 0; i < 5; i += 1) {
    assert.equal(await verifyEmailOtp("lockout@example.com", "operator_login", wrong), false);
  }
  // Even the correct code is now rejected.
  assert.equal(await verifyEmailOtp("lockout@example.com", "operator_login", code), false);
});

test("expired codes are rejected", async () => {
  const code = "123456";
  await createEmailOtpSession(
    "expired@example.com",
    "venue_registration",
    hashOtpCode(code),
    new Date(Date.now() - 1000)
  );
  assert.equal(await verifyEmailOtp("expired@example.com", "venue_registration", code), false);
});

test("unknown emails verify false without revealing anything", async () => {
  assert.equal(await verifyEmailOtp("nobody@example.com", "operator_login", "123456"), false);
});

test("rate limit blocks the sixth request within ten minutes", async () => {
  for (let i = 0; i < 5; i += 1) {
    const result = await requestEmailOtp("ratelimit@example.com", "visitor_login");
    assert.equal(result.mode, "dev");
  }
  await assert.rejects(
    requestEmailOtp("ratelimit@example.com", "visitor_login"),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal((error as { status?: number }).status, 429);
      return true;
    }
  );
});

test("invalid emails are rejected at request time", async () => {
  await assert.rejects(
    requestEmailOtp("not-an-email", "operator_login"),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal((error as { status?: number }).status, 400);
      return true;
    }
  );
});

test("normalizeEmail trims and lowercases", () => {
  assert.equal(normalizeEmail("  Admin@Example.COM "), "admin@example.com");
  assert.throws(() => normalizeEmail("missing-at-sign"), /valid email/);
});
