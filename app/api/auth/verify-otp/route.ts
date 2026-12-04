import { NextRequest, NextResponse } from "next/server";
import { createSessionCookie, REMEMBER_ME_MAX_AGE } from "@/lib/session";
import { getOperatorByEmail, getOperatorByPhone, getVenueById } from "@/lib/repository";
import { verifyOtp } from "@/lib/twilio";
import { verifyEmailOtp, normalizeEmail } from "@/lib/email-otp";
import { getOtpProvider } from "@/lib/otp-provider";
import { OtpPurpose } from "@/types";
import { isDemoMode } from "@/lib/demo-mode";
import { phone as phoneSchema, limit, failure } from "@/lib/pilot/security";
import { platformEmail, platformFactor, platformPhone, registrationGrant } from "@/lib/pilot/auth";
import { acceptInvite, acceptInviteByEmail } from "@/lib/pilot/custody";
import { hash } from "@/lib/pilot/security";

const PURPOSES = ["operator_login", "venue_registration", "visitor_login"];

async function readVerifyOtpBody(request: NextRequest) {
  const contentType = request.headers.get("content-type") || "";

  if (contentType.includes("application/json")) {
    try {
      return await request.json();
    } catch {
      return null;
    }
  }

  if (
    contentType.includes("application/x-www-form-urlencoded") ||
    contentType.includes("multipart/form-data")
  ) {
    const formData = await request.formData();

    return {
      email: formData.get("email"),
      phone: formData.get("phone"),
      purpose: formData.get("purpose"),
      code: formData.get("code")
    };
  }

  return null;
}

export async function POST(request: NextRequest) {
  try {
    if (isDemoMode()) {
      return NextResponse.json(
        { error: "OTP login is disabled in DEMO MODE. Use the dedicated demo credentials." },
        { status: 403 }
      );
    }

    const body = await readVerifyOtpBody(request);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "A valid request body is required." }, { status: 400 });
    }

    const { email, phone, purpose, code } = body as {
      code?: FormDataEntryValue | null;
      email?: FormDataEntryValue | null;
      phone?: FormDataEntryValue | null;
      purpose?: FormDataEntryValue | null;
    };
    const normalizedPurpose = String(purpose) as OtpPurpose;
    const normalizedCode = String(code);
    if (!PURPOSES.includes(normalizedPurpose)) return NextResponse.json({ error: "Unsupported OTP purpose" }, { status: 400 });

    if (getOtpProvider() === "email") {
      if (!email || !code) {
        return NextResponse.json({ error: "Email and code are required." }, { status: 400 });
      }
      const normalizedEmail = normalizeEmail(email);
      await limit("otp-verify", normalizedEmail, 8, 600);

      const verified = await verifyEmailOtp(normalizedEmail, normalizedPurpose, normalizedCode);
      if (!verified) {
        return NextResponse.json({ error: "Invalid or expired code. Check your email for the latest 6-digit code." }, { status: 401 });
      }

      if (normalizedPurpose === "operator_login") {
        if (platformEmail(normalizedEmail)) {
          await platformFactor(normalizedEmail, String((body as Record<string, unknown>).totpCode || ""));
          const adminSession = { operatorId: `platform-${hash(normalizedEmail).slice(-4)}`, venueId: "platform", role: "admin", name: "Platform administrator", phone: "", email: normalizedEmail, platformAdmin: true } as const;
          // "Remember this device" is an explicit admin choice at login; the
          // first login still requires the full email OTP + TOTP.
          if ((body as Record<string, unknown>).rememberMe === true) await createSessionCookie(adminSession, REMEMBER_ME_MAX_AGE);
          else await createSessionCookie(adminSession);
          return NextResponse.json({ success: true, redirectTo: "/pilot/platform" });
        }
        const invite = (body as Record<string, unknown>).inviteToken;
        const invited = typeof invite === "string" ? await acceptInviteByEmail(invite, normalizedEmail) : null;
        const operator = invited ? { _id: invited._id.toString(), venueId: invited.venueId.toString(), role: invited.role, phone: invited.phone, email: invited.email, name: invited.name } : await getOperatorByEmail(normalizedEmail);
        if (!operator) {
          return NextResponse.json({ error: "Operator account not found." }, { status: 404 });
        }

        await createSessionCookie({
          operatorId: operator._id,
          venueId: operator.venueId,
          role: operator.role,
          phone: operator.phone,
          email: operator.email,
          name: operator.name
        });

        // Tell the login screen whether this operator's venue is approved,
        // so a pending-approval venue shows a plain explanation instead of
        // a confusing banner after a "successful" login.
        const venue = await getVenueById(operator.venueId).catch(() => null);
        return NextResponse.json({
          success: true,
          redirectTo: "/pilot",
          operator,
          venue: venue ? { name: venue.name, isApproved: venue.isApproved } : null
        });
      }

      if (normalizedPurpose === "venue_registration") {
        await registrationGrant(normalizedEmail, "email");
        return NextResponse.json({ success: true });
      }

      // visitor_login: proof of email ownership only; no session, no grant.
      return NextResponse.json({ success: true });
    }

    if (!phone || !purpose || !code) {
      return NextResponse.json({ error: "Phone, purpose, and code are required." }, { status: 400 });
    }

    const normalizedPhone = phoneSchema.parse(String(phone));
    await limit("otp-verify", normalizedPhone, 8, 600);

    const verified = await verifyOtp(normalizedPhone, normalizedPurpose, normalizedCode);
    if (!verified) {
      return NextResponse.json({ error: "Invalid or expired OTP." }, { status: 401 });
    }

    if (normalizedPurpose === "operator_login") {
      if (platformPhone(normalizedPhone)) {
        await platformFactor(normalizedPhone, String((body as Record<string, unknown>).totpCode || ""));
        const adminSession = { operatorId: `platform-${normalizedPhone.slice(-4)}`, venueId: "platform", role: "admin", name: "Platform administrator", phone: normalizedPhone, platformAdmin: true } as const;
        if ((body as Record<string, unknown>).rememberMe === true) await createSessionCookie(adminSession, REMEMBER_ME_MAX_AGE);
        else await createSessionCookie(adminSession);
        return NextResponse.json({ success: true, redirectTo: "/pilot/platform" });
      }
      const invite = (body as Record<string, unknown>).inviteToken;
      const invited = typeof invite === "string" ? await acceptInvite(invite, normalizedPhone) : null;
      const operator = invited ? { _id: invited._id.toString(), venueId: invited.venueId.toString(), role: invited.role, phone: invited.phone, name: invited.name } : await getOperatorByPhone(normalizedPhone);
      if (!operator) {
        return NextResponse.json({ error: "Operator account not found." }, { status: 404 });
      }

      await createSessionCookie({
        operatorId: operator._id,
        venueId: operator.venueId,
        role: operator.role,
        phone: operator.phone,
        name: operator.name
      });

      const venue = await getVenueById(operator.venueId).catch(() => null);
      return NextResponse.json({
        success: true,
        redirectTo: "/pilot",
        operator,
        venue: venue ? { name: venue.name, isApproved: venue.isApproved } : null
      });
    }

    if (normalizedPurpose === "venue_registration") {
      await registrationGrant(normalizedPhone);
      return NextResponse.json({ success: true });
    }

    // visitor_login: proof of phone ownership only; no session, no grant.
    return NextResponse.json({ success: true });
  } catch (error) {
    return failure(error);
  }
}
