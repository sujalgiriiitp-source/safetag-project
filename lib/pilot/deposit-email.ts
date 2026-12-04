import type { Custody } from "@/types/pilot";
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
  const text = [
    `Namaste ${record.visitorName},`,
    ``,
    `Your belongings have been registered at ${venueName} (SafeTag).`,
    ``,
    `Items: ${items}`,
    `Date & time: ${when}`,
    `Receipt / Token: ${record.receiptNumber}`,
    `Collection code: ${collectionCode}`,
    ``,
    `Your items will be returned only against the same token / collection coupon. Please keep this email safe and show the coupon at the counter to collect your items.`,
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
    `<p>Your items will be returned only against the same token / collection coupon. Please keep this email safe and show the coupon at the counter to collect your items.</p>`,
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
