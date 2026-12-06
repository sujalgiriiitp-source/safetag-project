import type { Custody } from "@/types/pilot";
import { ID_TYPE_LABELS } from "@/types/pilot";
import { sendEmail } from "@/lib/email";

export interface DepositEmailStatus { sentTo: string[]; failed: string[] }

function formatIst(value: Date): string {
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(value);
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Deposit-confirmation email for a registered check-in. Plain, honest facts
 * only: venue, visitor, items, IST date/time, receipt/token number and the
 * collection code. No pricing, no stats, no claims. Sent separately to each
 * address so the visitor and the guardian never see each other's email.
 */
export function depositEmailContent(record: Custody, venueName: string, collectionCode: string): { subject: string; text: string; html: string } {
  const items = record.items.map((item) => `${item.quantity} × ${item.name}`).join(", ");
  const when = `${formatIst(record.createdAt)} (IST)`;
  const subject = `SafeTag deposit confirmed — ${record.receiptNumber} · ${venueName}`;
  const idLine = record.idType ? `Aap apna ${ID_TYPE_LABELS[record.idType]}${record.idMasked ? ` (${record.idMasked})` : ""} dikha kar bhi saman le sakte hain — slip zaroori nahi.` : "";
  const text = [
    `Namaste ${record.visitorName},`,
    ``,
    `Your belongings have been registered at ${venueName} (SafeTag).`,
    ``,
    `Items: ${items}`,
    `Date & time: ${when}`,
    `Receipt / Token: ${record.receiptNumber}`,
    `Collection code: ${collectionCode}`,
    ...(idLine ? [``, idLine] : []),
    ``,
    `To collect your items, show the collection coupon at the counter AND the same ID card you showed at check-in — the coupon only finds your deposit, and items are handed back only after ID verification. Please keep this email safe.`,
    ``,
    `— SafeTag`,
  ].join("\n");
  const html = [
    `<p>Namaste ${escapeHtml(record.visitorName)},</p>`,
    `<p>Your belongings have been registered at ${escapeHtml(venueName)} (SafeTag).</p>`,
    `<table cellpadding="6" cellspacing="0" border="0">`,
    `<tr><td><strong>Items</strong></td><td>${escapeHtml(items)}</td></tr>`,
    `<tr><td><strong>Date &amp; time</strong></td><td>${escapeHtml(when)}</td></tr>`,
    `<tr><td><strong>Receipt / Token</strong></td><td>${escapeHtml(record.receiptNumber)}</td></tr>`,
    `<tr><td><strong>Collection code</strong></td><td>${escapeHtml(collectionCode)}</td></tr>`,
    `</table>`,
    ...(idLine ? [`<p>${escapeHtml(idLine)}</p>`] : []),
    `<p>To collect your items, show the collection coupon at the counter AND the same ID card you showed at check-in — the coupon only finds your deposit, and items are handed back only after ID verification. Please keep this email safe.</p>`,
    `<p>— SafeTag</p>`,
  ].join("\n");
  return { subject, text, html };
}

/**
 * Best-effort deposit emails to the visitor and/or guardian addresses stored
 * on the record. Never throws: a failed send is reported in `failed` and the
 * deposit itself is never blocked.
 */
export async function sendDepositConfirmationEmails(record: Custody, venueName: string, collectionCode: string): Promise<DepositEmailStatus> {
  const recipients = [...new Set([record.visitorEmail, record.guardianEmail]
    .map((value) => (value || "").trim().toLowerCase()).filter(Boolean))];
  const status: DepositEmailStatus = { sentTo: [], failed: [] };
  if (recipients.length === 0) return status;
  const content = depositEmailContent(record, venueName, collectionCode);
  for (const to of recipients) {
    try {
      if (await sendEmail({ to, ...content })) status.sentTo.push(to);
      else status.failed.push(to);
    } catch (error) {
      console.error("[safetag] Deposit email failed:", error);
      status.failed.push(to);
    }
  }
  return status;
}

/**
 * Return-confirmation email for a collected check-in. Plain, honest facts
 * only: venue, visitor, items, IST return date/time and the receipt/token
 * number, plus the line that the items were collected after ID verification. No collection code (it is already used up), no pricing, no stats,
 * no claims. Sent separately to each address so the visitor and the guardian
 * never see each other's email.
 */
export function returnEmailContent(record: Custody, venueName: string): { subject: string; text: string; html: string } {
  const items = record.items.map((item) => `${item.quantity} × ${item.name}`).join(", ");
  const when = `${formatIst(record.returnedAt ?? new Date())} (IST)`;
  const subject = `SafeTag return confirmed — ${record.receiptNumber} · ${venueName}`;
  const text = [
    `Namaste ${record.visitorName},`,
    ``,
    `Your belongings have been collected from ${venueName} (SafeTag).`,
    ``,
    `Items: ${items}`,
    `Returned on: ${when}`,
    `Receipt / Token: ${record.receiptNumber}`,
    ``,
    `Your items were returned after ID verification at the counter. This receipt is now closed.`,
    ``,
    `— SafeTag`,
  ].join("\n");
  const html = [
    `<p>Namaste ${escapeHtml(record.visitorName)},</p>`,
    `<p>Your belongings have been collected from ${escapeHtml(venueName)} (SafeTag).</p>`,
    `<table cellpadding="6" cellspacing="0" border="0">`,
    `<tr><td><strong>Items</strong></td><td>${escapeHtml(items)}</td></tr>`,
    `<tr><td><strong>Returned on</strong></td><td>${escapeHtml(when)}</td></tr>`,
    `<tr><td><strong>Receipt / Token</strong></td><td>${escapeHtml(record.receiptNumber)}</td></tr>`,
    `</table>`,
    `<p>Your items were returned after ID verification at the counter. This receipt is now closed.</p>`,
    `<p>— SafeTag</p>`,
  ].join("\n");
  return { subject, text, html };
}

/**
 * Best-effort return emails to the visitor and/or guardian addresses stored
 * on the record. Never throws: a failed send is reported in `failed` and the
 * return itself is never blocked.
 */
export async function sendReturnConfirmationEmails(record: Custody, venueName: string): Promise<DepositEmailStatus> {
  const recipients = [...new Set([record.visitorEmail, record.guardianEmail]
    .map((value) => (value || "").trim().toLowerCase()).filter(Boolean))];
  const status: DepositEmailStatus = { sentTo: [], failed: [] };
  if (recipients.length === 0) return status;
  const content = returnEmailContent(record, venueName);
  for (const to of recipients) {
    try {
      if (await sendEmail({ to, ...content })) status.sentTo.push(to);
      else status.failed.push(to);
    } catch (error) {
      console.error("[safetag] Return email failed:", error);
      status.failed.push(to);
    }
  }
  return status;
}
