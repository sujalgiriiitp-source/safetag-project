import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { Deposit, Venue } from "@/types";

const { checkRateLimit, clearRateLimitsForTests, clientIpFromHeaders, checkPublicReceiptLimit, PUBLIC_RECEIPT_LIMIT } = await import(
  "@/lib/rate-limit"
);
const { toPublicReceiptDeposit, toPublicReceiptVenue } = await import("@/lib/repository");
const { buildTokenId, extractTokenId } = await import("@/lib/qr");
const { maskPhone } = await import("@/lib/utils");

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

const fullDeposit = (): Deposit => ({
  _id: "test-deposit-1",
  tokenId: "ST-EXAM-00001",
  visitorName: "Test Visitor",
  visitorPhone: "+919812345678",
  visitorEmail: "visitor@example.test",
  guardianName: "Test Guardian",
  guardianPhone: "+919800000111",
  guardianEmail: "guardian@example.test",
  guardianRelation: "Mother",
  venueId: "venue-1",
  venueType: "exam",
  venueCity: "Prayagraj",
  venueName: "Test Venue",
  itemsList: ["Mobile Phone", "Wallet"],
  aiDetectedItems: ["Mobile Phone"],
  operatorDetectedItems: ["Mobile Phone", "Wallet"],
  visitorUploadPhotoUrl: "https://res.cloudinary.com/demo/visitor-photo.jpg",
  operatorCapturedPhotoUrl: "https://res.cloudinary.com/demo/operator-photo.jpg",
  itemsPhotoUrl: "https://res.cloudinary.com/demo/items-photo.jpg",
  photoMismatchAlert: false,
  status: "in_custody",
  checkedInByPhone: "+919811110001",
  returnedByPhone: "+919811110002",
  receivedByOperatorId: "operator-1",
  collectedByOperatorId: "operator-2",
  shortUrl: "/r/exam00001",
  receiptPdfUrl: "https://res.cloudinary.com/demo/receipt.pdf",
  checkInTime: "2026-12-10T10:00:00.000Z",
  returnTime: undefined,
  collectionTime: undefined,
  printedAt: undefined,
  createdAt: "2026-12-10T10:00:00.000Z",
  rating: 5,
  reviewText: "Great service"
});

test("public receipt view masks phones and drops all other PII", () => {
  const view = toPublicReceiptDeposit(fullDeposit());
  const serialised = JSON.stringify(view);
  // Masked, not full, phone numbers.
  assert.equal(view.visitorPhone, maskPhone("+919812345678"));
  assert.equal(view.guardianPhone, maskPhone("+919800000111"));
  assert.ok(!serialised.includes("+919812345678"));
  assert.ok(!serialised.includes("+919800000111"));
  assert.ok(!serialised.includes("9812345678"));
  assert.ok(!serialised.includes("9800000111"));
  // No emails, guardian identity, photo URLs, operator IDs or feedback.
  for (const leaked of [
    "visitor@example.test",
    "guardian@example.test",
    "Test Guardian",
    "Mother",
    "res.cloudinary.com",
    "receipt.pdf",
    "operator-1",
    "operator-2",
    "Great service",
    "+919811110001",
    "+919811110002"
  ]) {
    assert.ok(!serialised.includes(leaked), `public view must not contain ${leaked}`);
  }
  // Nothing but the allow-listed fields survives.
  assert.deepEqual(Object.keys(view).sort(), [
    "checkInTime",
    "guardianPhone",
    "itemsList",
    "returnTime",
    "shortUrl",
    "status",
    "tokenId",
    "venueId",
    "visitorName",
    "visitorPhone"
  ]);
  // The receipt still renders: token, name, masked phones, items, time.
  assert.equal(view.tokenId, "ST-EXAM-00001");
  assert.equal(view.visitorName, "Test Visitor");
  assert.deepEqual(view.itemsList, ["Mobile Phone", "Wallet"]);
});

test("public receipt view omits guardianPhone when no guardian was given", () => {
  const deposit = fullDeposit();
  delete deposit.guardianPhone;
  const view = toPublicReceiptDeposit(deposit);
  assert.equal(view.guardianPhone, undefined);
  assert.ok(!("guardianPhone" in view) || view.guardianPhone === undefined);
});

test("public receipt venue exposes only name, city and printer size", () => {
  const venue = {
    _id: "venue-1",
    name: "Test Venue",
    type: "exam",
    city: "Prayagraj",
    state: "UP",
    address: "1 Test Road",
    pincode: "211001",
    contactName: "Venue Manager",
    contactPhone: "+919811110009",
    contactEmail: "venue@example.test",
    logoUrl: "/icons/safetag-icon.svg",
    customItemCategories: [],
    customInstructions: "",
    thermalPrinterSize: "80mm",
    isApproved: true,
    operatorPhones: ["+919811110008"],
    operatingHours: "08:00 AM - 08:00 PM",
    createdAt: "2026-12-10T10:00:00.000Z",
    subscriptionStatus: "none"
  } as unknown as Venue;
  const view = toPublicReceiptVenue(venue);
  assert.deepEqual(view, { name: "Test Venue", city: "Prayagraj", thermalPrinterSize: "80mm" });
  assert.ok(!JSON.stringify(view).includes("+919811110009"));
  assert.ok(!JSON.stringify(view).includes("venue@example.test"));
});

test("new token IDs carry a 128-bit random suffix", () => {
  const first = buildTokenId("exam", 1);
  const second = buildTokenId("exam", 1);
  assert.match(first, /^ST-EXAM-00001-[0-9A-F]{32}$/);
  assert.notEqual(first, second, "same sequence must still produce distinct tokens");
});

test("extractTokenId accepts legacy, 6-char and 32-char suffix forms", () => {
  const legacy = "ST-EXAM-00001";
  const short = "ST-EXAM-00001-A3F9C2";
  const long = buildTokenId("exam", 42);
  assert.equal(extractTokenId(legacy), legacy);
  assert.equal(extractTokenId(short), short);
  assert.equal(extractTokenId(long), long);
  assert.equal(extractTokenId(`https://www.teamsafetag.me/receipt/${long}`), long);
});

test("checkPublicReceiptLimit falls back to the in-memory budget without MongoDB", async () => {
  // This test process sets no MONGODB_URI, so the Mongo-backed limiter is
  // unavailable and the in-memory fallback must enforce the budget.
  const ip = "203.0.113.99";
  for (let i = 0; i < PUBLIC_RECEIPT_LIMIT.max; i++) {
    assert.equal(await checkPublicReceiptLimit(ip), true);
  }
  assert.equal(await checkPublicReceiptLimit(ip), false);
  assert.equal(await checkPublicReceiptLimit("203.0.113.100"), true, "budget is per IP");
});
