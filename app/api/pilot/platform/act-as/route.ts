import { z } from "zod";
import { cookies } from "next/headers";
import { clearSessionCookie, createSessionCookie, getCurrentSession, isPlatformAdmin } from "@/lib/session";
import { connectToDatabase } from "@/lib/mongodb";
import { AuditModel, OperationsModel, SessionModel } from "@/models/Pilot";
import { VenueModel } from "@/models/Venue";
import { failure, hash, jsonBody, PilotError } from "@/lib/pilot/security";
export const dynamic = "force-dynamic";

async function platform() {
  const actor = await getCurrentSession();
  if (!actor) throw new PilotError(401, "AUTH", "Sign in required");
  if (!isPlatformAdmin(actor)) throw new PilotError(403, "ROLE", "Platform administrator required");
  await connectToDatabase(); return actor;
}

/**
 * Keep the current session's remaining lifetime (including a 30-day
 * "remember this device" login) when switching into or out of acting mode.
 */
async function remainingSessionSeconds(): Promise<number | undefined> {
  const raw = (await cookies()).get("safetag-session")?.value;
  if (!raw) return undefined;
  const current = await SessionModel.findOne({ _id: hash(raw) }).lean() as { expiresAt?: Date } | null;
  if (!current?.expiresAt) return undefined;
  return Math.max(60, Math.floor((new Date(current.expiresAt).getTime() - Date.now()) / 1000));
}

/**
 * POST { venueId } — platform admin starts acting as the operator of ONE
 * approved venue. The venue must already be approved; approval is never
 * bypassed here. The new session keeps platformAdmin (so the admin can
 * return) but its venueId IS the venue, so every custody, operations and
 * staff check runs exactly as it does for that venue's own manager.
 */
export async function POST(request: Request) {
  try {
    const actor = await platform();
    const body = z.object({ venueId: z.string().regex(/^[a-f0-9]{24}$/i) }).strict().parse(await jsonBody(request));
    const venue = await VenueModel.findById(body.venueId);
    if (!venue) throw new PilotError(404, "VENUE", "Venue not found");
    const operations = await OperationsModel.findOne({ venueId: body.venueId }).lean();
    if (!venue.isApproved || (operations && operations.review !== "approved")) {
      throw new PilotError(403, "VENUE", `“${venue.name}” is not approved, so it cannot be opened as operator. Approve it first.`);
    }
    const remaining = await remainingSessionSeconds();
    await clearSessionCookie();
    await createSessionCookie({
      operatorId: actor.operatorId, venueId: body.venueId, role: "admin",
      phone: actor.phone, email: actor.email, name: actor.name,
      platformAdmin: true, actingAsVenue: true
    }, remaining);
    await AuditModel.create({ action: "ADMIN_ACT_AS_VENUE", actor: actor.operatorId, venueId: body.venueId, at: new Date(), reason: `Platform admin opened ${venue.name} as operator` });
    return Response.json({ success: true, venue: { name: venue.name } });
  } catch (error) { return failure(error); }
}

/** DELETE — stop acting and return to the pure platform-admin session. */
export async function DELETE() {
  try {
    const actor = await platform();
    const remaining = await remainingSessionSeconds();
    await clearSessionCookie();
    await createSessionCookie({
      operatorId: actor.operatorId, venueId: "platform", role: "admin",
      phone: actor.phone, email: actor.email, name: actor.name, platformAdmin: true
    }, remaining);
    return Response.json({ success: true });
  } catch (error) { return failure(error); }
}
