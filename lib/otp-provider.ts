/**
 * OTP provider selection. `email` is the default (free, via Gmail SMTP);
 * `twilio` keeps the legacy Twilio Verify SMS path available.
 * Set OTP_PROVIDER=twilio only when Twilio Verify is configured.
 * The client-side forms read NEXT_PUBLIC_OTP_PROVIDER (same value, default
 * "email") to decide whether to ask for an email address or a phone number.
 */
export type OtpProvider = "email" | "twilio";

export function getOtpProvider(): OtpProvider {
  return process.env.OTP_PROVIDER?.trim().toLowerCase() === "twilio" ? "twilio" : "email";
}

export function isEmailOtpProvider(): boolean {
  return getOtpProvider() === "email";
}
