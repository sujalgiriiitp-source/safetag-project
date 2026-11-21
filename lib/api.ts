/** Client-side OTP provider flag. Mirrors the server OTP_PROVIDER env; defaults to email. */
export function getClientOtpProvider(): "email" | "twilio" {
  return process.env.NEXT_PUBLIC_OTP_PROVIDER === "twilio" ? "twilio" : "email";
}

/** Plain-language version of common OTP failures for form error states. */
export function otpErrorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : fallback;
  if (/not configured/i.test(message)) {
    return "Email login is not set up yet. Ask the venue admin to configure Gmail (GMAIL_USER / GMAIL_APP_PASSWORD).";
  }
  if (/too many/i.test(message)) {
    return "Too many attempts. Please wait 10 minutes and try again.";
  }
  if (/expired|invalid/i.test(message)) {
    return "That code is wrong or expired. Request a fresh code and try again.";
  }
  if (/not found/i.test(message)) {
    return "No operator account was found for this email. Check the address or ask a venue manager to invite you.";
  }
  return message || fallback;
}

export async function readApiJson<T = Record<string, unknown>>(
  response: Response,
  fallbackMessage = "API request failed"
): Promise<T> {
  const rawBody = await response.text();
  let payload: unknown = {};

  if (rawBody) {
    try {
      payload = JSON.parse(rawBody);
    } catch {
      throw new Error(response.ok ? "API returned invalid JSON." : fallbackMessage);
    }
  }

  if (!response.ok) {
    const errorMessage =
      typeof payload === "object" &&
      payload !== null &&
      "error" in payload &&
      typeof payload.error === "string"
        ? payload.error
        : fallbackMessage;

    throw new Error(errorMessage);
  }

  return payload as T;
}
