import { randomBytes, randomUUID } from "node:crypto";
import { Types } from "mongoose";
import { z } from "zod";
import type { AuthSession } from "@/types";
import type { Custody, CustodyState, NotificationJob, VenueOperations } from "@/types/pilot";
import { connectToDatabase } from "@/lib/mongodb";
import { isDemoMode } from "@/lib/demo-mode";
import { CustodyModel, OperationsModel, AuditModel, SessionModel, InviteModel, StaffBindingModel } from "@/models/Pilot";
import { VenueModel } from "@/models/Venue";
import { OperatorModel } from "@/models/Operator";
import { AssetModel } from "@/models/PilotAsset";
import { CounterModel } from "@/models/Counter";
import { hash, idSchema, keySchema, phone, PilotError, safeEqual, token } from "@/lib/pilot/security";
import { getOtpProvider } from "@/lib/otp-provider";
import { sendDepositConfirmationEmails, sendReturnConfirmationEmails } from "@/lib/pilot/deposit-email";
import { scanIdCardFromImage } from "@/lib/vision";

export const itemSchema = z.object({
  name: z.string().trim().min(1).max(80), quantity: z.number().int().min(1).max(20),
  condition: z.string().trim().min(1).max(200), notes: z.string().trim().max(300).default("")
}).strict();
export const checkinSchema = z.object({
  requestKey: keySchema, visitorName: z.string().trim().min(2).max(100), visitorPhone: phone,
  visitorEmail: z.union([z.literal(""), z.string().trim().toLowerCase().email().max(254)]).default(""),
  guardianPhone: z.union([z.literal(""), phone]).default(""),
  guardianEmail: z.union([z.literal(""), z.string().trim().toLowerCase().email().max(254)]).default(""),
  visitorConsent: z.boolean().default(false), guardianConsent: z.boolean().default(false),
  // Optional ID proof for slip-free return. Only the masked number (last 4
  // digits) and a SHA-256 hash of the normalised number are stored — never
  // the full number, never the card photo. Any ID field requires consent.
  idType: z.enum(["aadhaar", "pan", "admit", "icard", "other"]).optional(),
  idHolderName: z.string().trim().max(100).default(""),
  idMasked: z.string().trim().max(30).default(""),
  idHash: z.union([z.literal(""), z.string().trim().regex(/^[a-f0-9]{64}$/)]).default(""),
  idConsent: z.boolean().default(false),
  items: z.array(itemSchema).min(1).max(20)
}).strict().refine((value) => {
  const hasId = Boolean(value.idType || value.idHolderName || value.idMasked || value.idHash);
  if (hasId && !value.idConsent) return false;
  if (value.idMasked && !value.idMasked.startsWith("XXXX")) return false;
  return true;
}, "ID use needs consent, and only the masked number (last 4 digits) may be stored");
export const operationsSchema = z.object({
  hours: z.string().trim().min(1).max(100),
  locations: z.array(z.string().trim().min(1).max(60).transform((v) => v.toUpperCase())).min(1).max(500),
  acceptedItems: z.array(z.string().trim().min(1).max(80)).min(1).max(80),
  prohibitedItems: z.array(z.string().trim().min(1).max(80)).max(80),
  feePaise: z.number().int().min(0).max(100_000), pricingTerms: z.string().trim().min(1).max(500),
  retentionDays: z.number().int().min(1).max(90)
}).strict().refine((value) => new Set(value.locations).size === value.locations.length, "Locations must be unique");

export function requireManager(actor: AuthSession) {
  if (actor.role !== "admin") throw new PilotError(403, "ROLE", "Venue manager required / Manager ki anumati chahiye");
}

/** Checks current staff and venue status for every operation, including revoked sessions. */
export async function authorize(actor: AuthSession | null, venueId?: string, accepting = false) {
  if (!actor) throw new PilotError(401, "AUTH", "Please sign in / Login karein");
  // A platform admin may act at ONE approved venue only after explicitly
  // choosing "Open as operator" on the admin page (actingAsVenue). Without
  // that explicit choice the admin still cannot act as venue staff.
  const actingAsVenue = Boolean(actor.platformAdmin && actor.actingAsVenue);
  if (actor.platformAdmin && !actingAsVenue) throw new PilotError(403, "ROLE", "Platform admin cannot act as venue staff directly. On the admin page, choose “Open as operator” on an approved venue to work there.");
  if (isDemoMode()) throw new PilotError(409, "DEMO", "Pilot records are unavailable in demo mode");
  if (venueId && actor.venueId !== venueId) throw new PilotError(404, "NOT_FOUND", "Record not found");
  await connectToDatabase();
  // The platform identity has no Operator record, so an acting admin skips
  // the staff lookup; the venue-approval checks below still apply in full.
  const staff = actingAsVenue ? null : await OperatorModel.findOne({ _id: actor.operatorId, venueId: actor.venueId, isActive: true });
  if (!actingAsVenue && !staff) throw new PilotError(401, "REVOKED", "Staff access for this login was revoked. Ask your venue manager to re-invite you, or contact the SafeTag team at teamsafetag@gmail.com.");
  const venue = await VenueModel.findById(actor.venueId);
  const operations = await OperationsModel.findOne({ venueId: actor.venueId }).lean();
  if (!venue) throw new PilotError(403, "VENUE", "This venue record no longer exists. Contact the SafeTag team at teamsafetag@gmail.com.");
  if (!venue.isApproved || (operations && operations.review !== "approved")) {
    const review = operations?.review;
    if (review === "suspended" || review === "rejected") {
      throw new PilotError(403, "VENUE", `Your venue “${venue.name}” was ${review} by the SafeTag admin, so staff sign-in is paused. Contact the SafeTag team at teamsafetag@gmail.com.`);
    }
    throw new PilotError(403, "VENUE", `Your venue “${venue.name}” is not approved yet. The SafeTag admin must approve it before staff can sign in. Contact the SafeTag team at teamsafetag@gmail.com.`);
  }
  if (accepting && (!operations || !operations.locations.length)) throw new PilotError(409, "CAPACITY", "Manager must configure storage locations first");
  if (accepting) {
    const indexes = await CustodyModel.collection.indexes().catch(() => []);
    if (!indexes.some((index) => index.unique && index.key.venueId === 1 && index.key.location === 1 && index.partialFilterExpression?.state === "STORED")) throw new PilotError(503, "INDEXES", "Pilot allocation index is missing. Run the reviewed index setup before accepting deposits");
  }
  return { actor: { ...actor, role: actingAsVenue ? "admin" : (staff?.role ?? "operator") } as AuthSession, venue, operations };
}

export function receiptCredentials(record: Custody) {
  const access = token(record.nonce, "view");
  return { receiptPath: `/pilot/receipt#${access}`, collectionCode: token(record.nonce, `collect:${record.collectionVersion}`) };
}

export function custodyView(record: Custody) {
  return {
    id: record._id, venueId: record.venueId, receiptNumber: record.receiptNumber,
    visitorName: record.visitorName, visitorPhone: `${record.visitorPhone.slice(0, 3)}******${record.visitorPhone.slice(-2)}`,
    visitorEmail: record.visitorEmail ? (() => { const [local, domain] = record.visitorEmail.split("@"); return `${(local || "").slice(0, 2)}***@${domain || ""}`; })() : "",
    guardianPhone: record.guardianPhone ? `${record.guardianPhone.slice(0, 3)}******${record.guardianPhone.slice(-2)}` : "",
    guardianEmail: record.guardianEmail ? (() => { const [local, domain] = record.guardianEmail.split("@"); return `${(local || "").slice(0, 2)}***@${domain || ""}`; })() : "",
    items: record.items, state: record.state, location: record.location, createdAt: record.createdAt,
    storedAt: record.storedAt, returnedAt: record.returnedAt, amountPaise: record.amountPaise,
    paymentState: record.paymentState, paymentMethod: record.paymentMethod, pricingTerms: record.pricingTerms,
    // ID proof the counter may show: type, holder name and masked number only.
    // idHash and the verify token hash never leave the server.
    idType: record.idType, idHolderName: record.idHolderName, idMasked: record.idMasked,
    incident: record.incident, photoPath: record.photoAsset ? `/api/pilot/assets/${record.photoAsset}` : undefined,
    events: record.events, notifications: record.outbox.map(({ audience, event, state, attempts, errorCode }) => ({ audience, event, state, attempts, errorCode }))
  };
}

function jobs(record: Custody, event: "stored" | "returned"): NotificationJob[] {
  const now = new Date();
  return ([
    [record.visitorPhone, "visitor", record.visitorConsent],
    [record.guardianPhone, "guardian", record.guardianConsent]
  ] as const).filter(([recipient, , consent]) => recipient && consent).map(([recipient, audience]) => ({
    id: randomUUID(), recipient, audience, event, state: "pending", attempts: 0, nextAttemptAt: now, updatedAt: now
  }));
}

export async function registerCustody(actor: AuthSession, input: unknown) {
  const body = checkinSchema.parse(input);
  const { operations } = await authorize(actor, undefined, true);
  const requestHash = hash(JSON.stringify(body));
  const existing = await CustodyModel.findOne({ venueId: actor.venueId, requestKey: body.requestKey }).lean();
  if (existing) {
    if (existing.requestHash !== requestHash) throw new PilotError(409, "IDEMPOTENCY", "Request key was already used with different details");
    return { record: custodyView(existing), ...receiptCredentials(existing), replayed: true, email: { sentTo: [], failed: [] } };
  }
  const prohibited = new Set(operations!.prohibitedItems.map((value) => value.toLowerCase()));
  if (body.items.some((item) => prohibited.has(item.name.toLowerCase()))) throw new PilotError(400, "PROHIBITED", "A selected item is prohibited at this venue");
  const sequence = await CounterModel.findOneAndUpdate({ _id: "pilot-receipt" }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  const nonce = randomBytes(32).toString("base64url");
  const now = new Date();
  const record: Custody = {
    _id: randomUUID(), venueId: actor.venueId, receiptNumber: `ST-P-${String(sequence.seq).padStart(8, "0")}`,
    ...body, requestHash, nonce, receiptHash: hash(token(nonce, "view")), collectionHash: hash(token(nonce, "collect:1")),
    collectionVersion: 1, consentAt: now, state: "REGISTERED", createdAt: now,
    amountPaise: operations!.feePaise, pricingTerms: operations!.pricingTerms, paymentState: "pending", paymentMethod: "cash",
    incident: "", events: [{ action: "REGISTERED", actor: actor.operatorId, at: now, reason: "Visitor registered; physical custody not yet accepted" }], outbox: []
  };
  try { await CustodyModel.create(record); }
  catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    return registerCustody(actor, body);
  }
  // Best-effort deposit email to the visitor and/or guardian addresses stored
  // on the record. A failed send never blocks the registration; the result is
  // returned so the counter can show honestly whether the email went out.
  const venue = await VenueModel.findById(actor.venueId);
  const credentials = receiptCredentials(record);
  const email = await sendDepositConfirmationEmails(record, venue?.name || "SafeTag venue", credentials.collectionCode);
  return { record: custodyView(record), ...credentials, replayed: false, email };
}

export async function findCustody(actor: AuthSession, id: string) {
  await authorize(actor);
  idSchema.parse(id);
  const record = await CustodyModel.findOne({ venueId: actor.venueId, $or: [{ _id: id }, { receiptNumber: id }] }).lean();
  if (!record) throw new PilotError(404, "NOT_FOUND", "Deposit not found for your venue");
  return record;
}

export async function storeCustody(actor: AuthSession, id: string, input: unknown) {
  const body = z.object({ location: z.string().min(1).max(60), photoAsset: z.string().uuid(), physicalAcceptance: z.literal(true), itemsVerified: z.literal(true) }).strict().parse(input);
  const { operations } = await authorize(actor, undefined, true);
  const record = await findCustody(actor, id);
  if (record.state === "STORED" && record.location === body.location && record.photoAsset === body.photoAsset) return custodyView(record);
  if (record.state !== "REGISTERED") throw new PilotError(409, "STATE", "Only registered deposits can be stored");
  if (!operations!.locations.includes(body.location)) throw new PilotError(400, "LOCATION", "Unknown physical storage location");
  const asset = await AssetModel.exists({ _id: body.photoAsset, venueId: actor.venueId, custodyId: record._id, deletedAt: null });
  if (!asset) throw new PilotError(400, "PHOTO", "A private item photo for this deposit is required");
  try {
    const updated = await CustodyModel.findOneAndUpdate({ _id: record._id, venueId: actor.venueId, state: "REGISTERED" }, {
      $set: { state: "STORED", location: body.location, photoAsset: body.photoAsset, acceptedBy: actor.operatorId, storedAt: new Date() },
      $push: { events: { action: "STORED", actor: actor.operatorId, at: new Date(), reason: "Photo and actual items verified; physically accepted" }, outbox: { $each: jobs(record, "stored") } }
    }, { new: true }).lean();
    if (!updated) throw new PilotError(409, "STATE", "Deposit changed. Refresh before continuing");
    return custodyView(updated);
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new PilotError(409, "CAPACITY", "Location occupied. Choose another rack/bin");
    throw error;
  }
}

export async function returnCustody(actor: AuthSession, id: string, input: unknown) {
  // Either the collection coupon OR a fresh ID-verification token (issued by
  // verify-id, single-use, 10 minutes) authorises the return. The payment,
  // incident and physical-handover gates are identical on both paths.
  const body = z.object({
    requestKey: keySchema,
    collectionCode: z.string().min(1).max(100).default(""),
    idVerifyToken: z.string().min(1).max(100).default(""),
    physicalHandover: z.literal(true), itemsVerified: z.literal(true)
  }).strict().refine((value) => Boolean(value.collectionCode || value.idVerifyToken), "Coupon ya ID verification chahiye").parse(input);
  const record = await findCustody(actor, id);
  // A lost-response retry is a replay, not another successful handover.
  // No email resend on replay.
  if (record.state === "RETURNED" && record.returnRequestKey === body.requestKey && record.returnedBy === actor.operatorId) return { record: custodyView(record), replayed: true, email: { sentTo: [], failed: [] } };
  if (record.state !== "STORED") throw new PilotError(409, "ALREADY_RETURNED_OR_NOT_STORED", "Already returned or not stored / Dobara return nahi ho sakta");
  if (record.incident) throw new PilotError(409, "INCIDENT", "Manager must resolve the open incident first");
  if (record.paymentState === "pending") throw new PilotError(409, "PAYMENT_PENDING", "Record payment or manager waiver before return");
  const viaId = Boolean(body.idVerifyToken);
  if (viaId) {
    if (!record.idVerifyHash || !record.idVerifyExpiresAt || record.idVerifyExpiresAt.getTime() < Date.now() || !safeEqual(hash(body.idVerifyToken), record.idVerifyHash)) {
      throw new PilotError(409, "ID_VERIFY", "ID verification expire ho gaya — dobara scan karein");
    }
  }
  const updated = await CustodyModel.findOneAndUpdate({
    _id: record._id, venueId: actor.venueId, state: "STORED",
    ...(viaId ? {} : { collectionHash: hash(body.collectionCode) }),
    incident: "",
    paymentState: { $in: ["paid", "waived", "refunded"] }
  }, {
    $set: { state: "RETURNED", collectionHash: "", returnedBy: actor.operatorId, returnedAt: new Date(), returnRequestKey: body.requestKey },
    $unset: { idVerifyHash: "", idVerifyExpiresAt: "" },
    $push: { events: { action: "RETURNED", actor: actor.operatorId, at: new Date(), reason: viaId ? "ID card verified (name/number match); physical handover confirmed" : "Collection coupon and item/photo/condition comparison verified; physical handover confirmed" }, outbox: { $each: jobs(record, "returned") } }
  }, { new: true }).lean();
  if (!updated) throw new PilotError(409, "COLLECTION", viaId ? "ID verification expire ho gaya — dobara scan karein" : "Invalid, replaced or already-used collection code");
  // Best-effort return email to the visitor and/or guardian addresses stored
  // on the record. A failed send never blocks or fails the return; the result
  // is returned so the counter can show honestly whether the email went out.
  const venue = await VenueModel.findById(actor.venueId);
  const email = await sendReturnConfirmationEmails(updated, venue?.name || "SafeTag venue");
  return { record: custodyView(updated), replayed: false, email };
}

/** Lowercase, trimmed, single-spaced, punctuation-free — for comparing OCR names with the stored holder name. */
function normalizeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
}

/** The visible tail of a masked number ("XXXX-XXXX-1234" → "1234", "XXXXX234F" → "234F"). */
function visibleTail(masked: string): string {
  return masked.replace(/^[X\- ]+/i, "").toUpperCase();
}

/**
 * Verifies a return by ID card instead of the paper coupon. The operator
 * scans the visitor's card; the server OCRs it and compares it with the
 * identity stored at check-in. Match rule: the number hash is equal, OR the
 * normalised holder name AND the last-4 are equal. On a match this issues a
 * single-use, 10-minute verification token (hash stored on the record) that
 * Mark Returned accepts in place of the collection code. The card photo is
 * used for OCR only and is never stored. No raw numbers are ever returned.
 */
export async function verifyIdForReturn(actor: AuthSession, id: string, input: unknown) {
  const body = z.object({ imageBase64: z.string().min(1).max(10_000_000) }).strict().parse(input);
  const record = await findCustody(actor, id);
  if (record.state !== "STORED") throw new PilotError(409, "STATE", "ID verification is available only while stored");
  if (!record.idHash && !record.idHolderName) throw new PilotError(409, "NO_ID", "Is record par ID save nahi hai — coupon se return karein");
  // Sanitise here (dynamic import: media.ts imports this module, so a static
  // import would close a module cycle). The card image is OCRed and discarded.
  const { sanitizePhoto } = await import("@/lib/pilot/media");
  const bytes = await sanitizePhoto(Buffer.from(String(body.imageBase64).split(",")[1] || "", "base64"));
  const scanned = await scanIdCardFromImage(`data:image/jpeg;base64,${bytes.toString("base64")}`);
  if (scanned.source === "unavailable") throw new PilotError(503, "AI_UNAVAILABLE", "ID scan abhi available nahi — coupon se return karein");
  const scannedName = normalizeName(scanned.name);
  const storedName = normalizeName(record.idHolderName || "");
  const hashMatch = Boolean(scanned.idHash && record.idHash && scanned.idHash.length === record.idHash.length && safeEqual(scanned.idHash, record.idHash));
  const scannedTail = visibleTail(scanned.masked || "");
  const storedTail = visibleTail(record.idMasked || "");
  const nameAndLast4 = Boolean(scannedName && storedName && scannedName === storedName && scannedTail && storedTail && scannedTail === storedTail);
  if (!scanned.name && !scanned.idHash && !scanned.masked) {
    return { matched: false, reason: "unreadable", matchedName: "", masked: record.idMasked ?? "" };
  }
  if (!hashMatch && !nameAndLast4) {
    return { matched: false, reason: "nomatch", matchedName: scanned.name || "", masked: record.idMasked ?? "" };
  }
  const reason = hashMatch ? "hash" : "name-and-last4";
  const idVerifyToken = randomBytes(32).toString("base64url");
  await CustodyModel.updateOne({ _id: record._id, venueId: actor.venueId }, {
    $set: { idVerifyHash: hash(idVerifyToken), idVerifyExpiresAt: new Date(Date.now() + 10 * 60 * 1000) }
  });
  return { matched: true, reason, matchedName: scanned.name || "", masked: record.idMasked ?? "", idVerifyToken };
}

/**
 * The CURRENT collection code for a STORED record, for reprinting the
 * collection coupon. Venue-scoped through findCustody; the code is never
 * rotated by reading it. Only while STORED — a returned or cancelled record
 * has no valid coupon.
 */
export async function currentCollectionCode(actor: AuthSession, id: string): Promise<string> {
  const record = await findCustody(actor, id);
  if (record.state !== "STORED") throw new PilotError(409, "STATE", "Collection code is available only while stored");
  return token(record.nonce, `collect:${record.collectionVersion}`);
}

export async function managerAction(actor: AuthSession, id: string, input: unknown) {
  const { actor: currentActor } = await authorize(actor);
  const body = z.discriminatedUnion("action", [
    z.object({ action: z.literal("replace"), reason: z.string().trim().min(15).max(500), verification: z.string().trim().min(15).max(500) }),
    z.object({ action: z.literal("payment"), state: z.enum(["paid", "waived", "refunded"]), method: z.enum(["cash", "manual"]), reference: z.string().trim().min(3).max(100), reason: z.string().trim().min(5).max(500) }),
    z.object({ action: z.literal("resolve"), reason: z.string().trim().min(10).max(500) })
  ]).parse(input);
  if (!(body.action === "payment" && body.state === "paid" && body.method === "cash")) requireManager(currentActor);
  const record = await findCustody(actor, id);
  if (body.action === "replace") {
    if (record.state !== "STORED") throw new PilotError(409, "STATE", "Replacement is available only while stored");
    const version = record.collectionVersion + 1;
    const collectionCode = token(record.nonce, `collect:${version}`);
    const updated = await CustodyModel.findOneAndUpdate({ _id: id, venueId: actor.venueId, state: "STORED", collectionVersion: record.collectionVersion }, {
      $set: { collectionVersion: version, collectionHash: hash(collectionCode) },
      $push: { events: { action: "COLLECTION_REPLACED", actor: actor.operatorId, at: new Date(), reason: `${body.reason}; verification: ${body.verification}` } }
    }, { new: true }).lean();
    if (!updated) throw new PilotError(409, "CONFLICT", "Record changed. Refresh");
    return { record: custodyView(updated), collectionCode };
  }
  if (body.action === "payment") {
    if (body.state === "refunded" && record.paymentState !== "paid") throw new PilotError(409, "PAYMENT", "Only paid fees can be refunded");
    if (body.state !== "refunded" && record.paymentState !== "pending") throw new PilotError(409, "PAYMENT", "Payment is already reconciled");
    const updated = await CustodyModel.findOneAndUpdate({ _id: id, venueId: actor.venueId, paymentState: record.paymentState }, {
      $set: { paymentState: body.state, paymentMethod: body.method, paymentReference: body.reference },
      $push: { events: { action: `PAYMENT_${body.state.toUpperCase()}`, actor: actor.operatorId, at: new Date(), reason: `${body.reason}; reference: ${body.reference}` } }
    }, { new: true }).lean();
    if (!updated) throw new PilotError(409, "CONFLICT", "Payment changed. Refresh");
    return { record: custodyView(updated) };
  }
  const updated = await CustodyModel.findOneAndUpdate({ _id: id, venueId: actor.venueId }, {
    $set: { incident: "" }, $push: { events: { action: "INCIDENT_RESOLVED", actor: actor.operatorId, at: new Date(), reason: body.reason } }
  }, { new: true }).lean();
  return { record: custodyView(updated!) };
}

export async function controlCustody(actor: AuthSession, id: string, input: unknown) {
  const body = z.object({ action: z.enum(["cancel", "incident"]), reason: z.string().trim().min(10).max(500) }).strict().parse(input);
  const record = await findCustody(actor, id);
  if (body.action === "cancel" && record.state !== "REGISTERED") throw new PilotError(409, "STATE", "Stored records cannot be cancelled");
  const updated = await CustodyModel.findOneAndUpdate({ _id: id, venueId: actor.venueId, state: record.state }, {
    $set: body.action === "cancel" ? { state: "CANCELLED", collectionHash: "" } : { incident: body.reason },
    $push: { events: { action: body.action.toUpperCase(), actor: actor.operatorId, at: new Date(), reason: body.reason } }
  }, { new: true }).lean();
  if (!updated) throw new PilotError(409, "STATE", "Record changed. Refresh");
  return custodyView(updated);
}

export async function publicReceipt(access: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(access)) throw new PilotError(404, "NOT_FOUND", "Receipt not found");
  await connectToDatabase();
  const record = await CustodyModel.findOne({ receiptHash: hash(access) }).lean();
  if (!record) throw new PilotError(404, "NOT_FOUND", "Receipt not found");
  const venue = await VenueModel.findById(record.venueId);
  const view = custodyView(record);
  // Public view deliberately excludes the private photo, exact bin, events and collection credential.
  return { receiptNumber: view.receiptNumber, visitorName: view.visitorName, visitorPhone: view.visitorPhone,
    guardianPhone: view.guardianPhone, items: view.items.map(({ name, quantity }) => ({ name, quantity })),
    state: view.state, amountPaise: view.amountPaise, pricingTerms: view.pricingTerms, paymentState: view.paymentState,
    createdAt: view.createdAt, storedAt: view.storedAt, returnedAt: view.returnedAt, notifications: view.notifications,
    venueName: venue?.name, city: venue?.city };
}

export async function saveOperations(actor: AuthSession, input: unknown) {
  const { actor: currentActor, operations } = await authorize(actor); requireManager(currentActor);
  const body = operationsSchema.parse(input);
  if (operations?.locations.some((location) => !body.locations.includes(location))) throw new PilotError(409, "CAPACITY", "During the pilot locations may be added but not removed; use supervised maintenance to retire bins");
  const occupied = await CustodyModel.distinct("location", { venueId: actor.venueId, state: "STORED" });
  if (occupied.some((location) => !body.locations.includes(location))) throw new PilotError(409, "CAPACITY", "Cannot remove an occupied location");
  await OperationsModel.findOneAndUpdate({ venueId: actor.venueId }, { ...body, review: operations?.review || "approved" }, { upsert: true });
  await AuditModel.create({ action: "OPERATIONS_UPDATED", actor: actor.operatorId, venueId: actor.venueId, at: new Date(), reason: "Storage capacity, pricing and retention configured" });
}

export async function staffAction(actor: AuthSession, input: unknown) {
  const { actor: currentActor } = await authorize(actor); requireManager(currentActor);
  const email = z.string().trim().toLowerCase().email().max(254);
  const body = z.discriminatedUnion("action", [
    z.object({ action: z.literal("invite"), phone, email: z.union([z.literal(""), email]).default(""), name: z.string().min(2).max(100), role: z.enum(["operator", "admin"]) }),
    z.object({ action: z.literal("revoke"), operatorId: z.string().min(1).max(100) }),
    z.object({ action: z.literal("role"), operatorId: z.string().min(1).max(100), role: z.enum(["operator", "admin"]) })
  ]).parse(input);
  if (body.action === "invite") {
    // Email-OTP mode logs staff in by email, so the invite must carry one.
    // The phone is still required: it drives the one-phone-one-venue binding.
    if (getOtpProvider() === "email" && !body.email) {
      throw new PilotError(400, "INVITE_EMAIL", "Staff email is required when email login is enabled");
    }
    const raw = randomBytes(32).toString("base64url");
    await InviteModel.create({ _id: hash(raw), venueId: actor.venueId, ...body, expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000) });
    await AuditModel.create({ action: "STAFF_INVITED", actor: actor.operatorId, venueId: actor.venueId, at: new Date(), reason: `Role ${body.role}` });
    return { inviteToken: raw };
  }
  if (body.operatorId === actor.operatorId) throw new PilotError(409, "SELF", "Ask another manager to change your access");
  const member = await OperatorModel.findOne({ _id: body.operatorId, venueId: actor.venueId });
  if (!member) throw new PilotError(404, "NOT_FOUND", "Staff member not found");
  await OperatorModel.updateOne({ _id: member._id, venueId: actor.venueId }, body.action === "revoke" ? { isActive: false } : { role: body.role });
  await SessionModel.deleteMany({ operatorId: body.operatorId });
  await AuditModel.create({ action: `STAFF_${body.action.toUpperCase()}`, actor: actor.operatorId, venueId: actor.venueId, at: new Date(), reason: "Manager access change" });
  return { success: true };
}

/**
 * Email-mode invite acceptance. The invite is matched on the verified email;
 * the phone stored on the invite still drives the one-phone-one-venue
 * StaffBinding, so the binding invariant is unchanged. Both identifiers are
 * stored on the operator.
 */
export async function acceptInviteByEmail(inviteToken: string, verifiedEmail: string) {
  await connectToDatabase();
  const email = verifiedEmail.trim().toLowerCase();
  const invitation = await InviteModel.findOne({ _id: hash(inviteToken), email, expiresAt: { $gt: new Date() } });
  if (!invitation) throw new PilotError(403, "INVITATION", "Invitation expired or email does not match");
  const verifiedPhone = invitation.phone as string;
  const other = await OperatorModel.findOne({ phone: verifiedPhone, venueId: { $ne: invitation.venueId }, isActive: true });
  if (other) throw new PilotError(409, "VENUE", "This phone already belongs to another venue");
  const existing = await OperatorModel.findOne({ phone: verifiedPhone, venueId: invitation.venueId });
  const binding = await StaffBindingModel.findOneAndUpdate({ _id: hash(verifiedPhone) }, {
    $setOnInsert: { venueId: invitation.venueId, operatorId: existing?._id.toString() || new Types.ObjectId().toString() }
  }, { upsert: true, new: true });
  if (binding.venueId !== invitation.venueId) throw new PilotError(409, "VENUE", "Phone belongs to another venue. A supervised transfer is required");
  const consumed = await InviteModel.findOneAndDelete({ _id: invitation._id, email, expiresAt: { $gt: new Date() } });
  if (!consumed) throw new PilotError(409, "INVITATION", "Invitation already used or expired");
  const operator = await OperatorModel.findOneAndUpdate({ _id: binding.operatorId }, {
    phone: verifiedPhone, email, venueId: invitation.venueId, name: invitation.name, role: invitation.role, isActive: true
  }, { upsert: true, new: true });
  await SessionModel.deleteMany({ operatorId: operator._id.toString() });
  return operator;
}

export async function acceptInvite(inviteToken: string, verifiedPhone: string) {
  await connectToDatabase();
  const invitation = await InviteModel.findOne({ _id: hash(inviteToken), phone: verifiedPhone, expiresAt: { $gt: new Date() } });
  if (!invitation) throw new PilotError(403, "INVITATION", "Invitation expired or phone does not match");
  const other = await OperatorModel.findOne({ phone: verifiedPhone, venueId: { $ne: invitation.venueId }, isActive: true });
  if (other) throw new PilotError(409, "VENUE", "This phone already belongs to another venue");
  const existing = await OperatorModel.findOne({ phone: verifiedPhone, venueId: invitation.venueId });
  const binding = await StaffBindingModel.findOneAndUpdate({ _id: hash(verifiedPhone) }, {
    $setOnInsert: { venueId: invitation.venueId, operatorId: existing?._id.toString() || new Types.ObjectId().toString() }
  }, { upsert: true, new: true });
  if (binding.venueId !== invitation.venueId) throw new PilotError(409, "VENUE", "Phone belongs to another venue. A supervised transfer is required");
  const consumed = await InviteModel.findOneAndDelete({ _id: invitation._id, phone: verifiedPhone, expiresAt: { $gt: new Date() } });
  if (!consumed) throw new PilotError(409, "INVITATION", "Invitation already used or expired");
  const operator = await OperatorModel.findOneAndUpdate({ _id: binding.operatorId }, {
    phone: verifiedPhone, venueId: invitation.venueId, name: invitation.name, role: invitation.role, isActive: true
  }, { upsert: true, new: true });
  await SessionModel.deleteMany({ operatorId: operator._id.toString() });
  return operator;
}

export const allowedStates: CustodyState[] = ["REGISTERED", "STORED", "RETURNED", "CANCELLED"];
export type Operations = VenueOperations;
