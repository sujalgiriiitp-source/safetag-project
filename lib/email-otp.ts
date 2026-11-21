import { createHash, randomInt } from "node:crypto";
import { connectToDatabase } from "@/lib/mongodb";
import { OtpSessionModel } from "@/models/OtpSession";
import { PilotError, safeEqual } from "@/lib/pilot/security";
import { isEmailConfigured, sendEmail } from "@/lib/email";
import { isDemoMode } from "@/lib/demo-mode";
import type { OtpPurpose } from "@/types";

const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// isMongoConfigured() throws when MONGODB_URI is missing (fail-closed design),
// so the store choice is a plain env check: Mongo when a URI is set,
// in-memory otherwise.
function hasMongoStore(): boolean {
  return !isDemoMode() && Boolean(process.env.MONGODB_URI?.trim());
}

export function normalizeEmail(value: unknown): string {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!EMAIL_PATTERN.test(email)) {
    throw new PilotError(400, "INVALID_EMAIL", "Enter a valid email address");
  }
  return email;
}

export function hashOtpCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

function compareOtpHash(code: string, otpHash: string): boolean {
  // Both values are 64-char hex digests; safeEqual is timing-safe and
  // length-guarded.
  return safeEqual(hashOtpCode(code), otpHash);
}

export interface EmailOtpSession {
  email: string;
  otpHash: string;
  purpose: OtpPurpose;
  expiresAt: Date;
  used: boolean;
  attempts: number;
}

// In-memory fallback for local/dev runs without MongoDB. Mirrors the
// Mongo-backed path below so OTP works the same with or without a database.
const mockSessions: EmailOtpSession[] = [];

export function clearEmailOtpSessionsForTests(): void {
  mockSessions.length = 0;
  rateLimitStore.clear();
}

const rateLimitStore = new Map<string, number[]>();

function assertRateLimit(key: string): void {
  const now = Date.now();
  const timestamps = (rateLimitStore.get(key) ?? []).filter((value) => now - value < RATE_LIMIT_WINDOW_MS);
  if (timestamps.length >= RATE_LIMIT_MAX) {
    throw new PilotError(429, "RATE_LIMIT", "Too many OTP requests. Please wait 10 minutes and try again.");
  }
  timestamps.push(now);
  rateLimitStore.set(key, timestamps);
}

export async function createEmailOtpSession(
  email: string,
  purpose: OtpPurpose,
  otpHash: string,
  expiresAt: Date = new Date(Date.now() + CODE_TTL_MS)
): Promise<void> {
  if (hasMongoStore()) {
    await connectToDatabase();
    await OtpSessionModel.create({ email, otpHash, purpose, expiresAt, used: false, attempts: 0 });
    return;
  }
  mockSessions.push({ email, otpHash, purpose, expiresAt, used: false, attempts: 0 });
}

export async function getLatestEmailOtpSession(
  email: string,
  purpose: OtpPurpose
): Promise<EmailOtpSession | null> {
  if (hasMongoStore()) {
    await connectToDatabase();
    const doc = (await OtpSessionModel.findOne({ email, purpose, used: false }).sort({ createdAt: -1 }).lean()) as unknown as {
      email?: string;
      otpHash?: string;
      purpose?: OtpPurpose;
      expiresAt?: Date;
      used?: boolean;
      attempts?: number;
    } | null;
    if (!doc || !doc.email || !doc.otpHash) return null;
    return {
      email: doc.email,
      otpHash: doc.otpHash,
      purpose: doc.purpose as OtpPurpose,
      expiresAt: new Date(doc.expiresAt as Date),
      used: Boolean(doc.used),
      attempts: Number(doc.attempts ?? 0)
    };
  }
  for (let i = mockSessions.length - 1; i >= 0; i -= 1) {
    const session = mockSessions[i];
    if (session.email === email && session.purpose === purpose && !session.used) return session;
  }
  return null;
}

async function markEmailOtpSessionUsed(email: string, purpose: OtpPurpose, otpHash: string): Promise<void> {
  if (hasMongoStore()) {
    await connectToDatabase();
    await OtpSessionModel.updateOne({ email, purpose, otpHash, used: false }, { $set: { used: true } });
    return;
  }
  const session = mockSessions.find((item) => item.email === email && item.purpose === purpose && item.otpHash === otpHash && !item.used);
  if (session) session.used = true;
}

async function incrementEmailOtpAttempts(email: string, purpose: OtpPurpose, otpHash: string): Promise<number> {
  if (hasMongoStore()) {
    await connectToDatabase();
    const updated = await OtpSessionModel.findOneAndUpdate(
      { email, purpose, otpHash, used: false },
      { $inc: { attempts: 1 } },
      { new: true }
    ).lean();
    const attempts = Number((updated as { attempts?: number } | null)?.attempts ?? 0);
    if (attempts >= MAX_ATTEMPTS) {
      await OtpSessionModel.updateOne({ email, purpose, otpHash, used: false }, { $set: { used: true } });
    }
    return attempts;
  }
  const session = mockSessions.find((item) => item.email === email && item.purpose === purpose && item.otpHash === otpHash && !item.used);
  if (!session) return 0;
  session.attempts += 1;
  if (session.attempts >= MAX_ATTEMPTS) session.used = true;
  return session.attempts;
}

function otpNotConfiguredError(): Error {
  const error = new Error(
    "Email OTP is not configured. Set GMAIL_USER and GMAIL_APP_PASSWORD (Gmail App Password)."
  );
  (error as NodeJS.ErrnoException).code = "OTP_NOT_CONFIGURED";
  return error;
}

/**
 * Sends a 6-digit email OTP. Returns { mode: "email" } when sent via Gmail.
 * In non-production runs without Gmail configured, the code is logged to the
 * server console ONLY (never returned to the client) and mode is "dev".
 * In production without Gmail configured it throws OTP_NOT_CONFIGURED (503).
 * The code itself is never returned to the caller.
 */
export async function requestEmailOtp(email: string, purpose: OtpPurpose): Promise<{ mode: "email" | "dev" }> {
  if (isDemoMode()) throw new Error("OTP delivery is disabled in DEMO MODE.");
  const normalized = normalizeEmail(email);
  assertRateLimit(`${purpose}:${normalized}`);

  const code = String(randomInt(100000, 1000000));
  await createEmailOtpSession(normalized, purpose, hashOtpCode(code));

  if (!isEmailConfigured()) {
    if (process.env.NODE_ENV === "production") throw otpNotConfiguredError();
    console.log(`[safetag] Email OTP for ${normalized} (${purpose}): ${code} — dev only, never share this code.`);
    return { mode: "dev" };
  }

  const sent = await sendEmail({
    to: normalized,
    subject: "Your SafeTag verification code",
    text: `Your SafeTag verification code is ${code}. Valid for 10 minutes. Never share it.`,
    html: `<p>Your SafeTag verification code is <strong>${code}</strong>.</p><p>Valid for 10 minutes. Never share it.</p>`
  });
  if (!sent) throw otpNotConfiguredError();
  return { mode: "email" };
}

/**
 * Verifies a 6-digit email OTP. Returns true only on a matching, unexpired,
 * unused code; consumes the code on success and locks it after 5 wrong
 * attempts. Returns false (never throws) when the code is wrong, expired,
 * already used, or no session exists — so callers cannot probe whether an
 * email has an account.
 */
export async function verifyEmailOtp(email: string, purpose: OtpPurpose, code: string): Promise<boolean> {
  if (isDemoMode()) return false;
  const normalized = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!EMAIL_PATTERN.test(normalized)) return false;

  const session = await getLatestEmailOtpSession(normalized, purpose);
  if (!session) return false;
  if (session.expiresAt.getTime() <= Date.now()) {
    await markEmailOtpSessionUsed(normalized, purpose, session.otpHash);
    return false;
  }
  if (!/^\d{6}$/.test(String(code))) {
    await incrementEmailOtpAttempts(normalized, purpose, session.otpHash);
    return false;
  }
  if (!compareOtpHash(String(code), session.otpHash)) {
    await incrementEmailOtpAttempts(normalized, purpose, session.otpHash);
    return false;
  }
  await markEmailOtpSessionUsed(normalized, purpose, session.otpHash);
  return true;
}
