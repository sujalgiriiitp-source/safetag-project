export type CustodyState = "REGISTERED" | "STORED" | "RETURNED" | "CANCELLED";
/** ID proof shown at check-in so the visitor can collect without the paper slip. Aadhaar is always optional — never mandatory. */
export type IdType = "aadhaar" | "pan" | "admit" | "icard" | "other";
export const ID_TYPE_LABELS: Record<IdType, string> = { aadhaar: "Aadhaar card", pan: "PAN card", admit: "Admit card", icard: "I-card", other: "ID card" };
export type MessageState = "pending" | "processing" | "queued" | "sent" | "delivered" | "read" | "failed" | "not_configured" | "opted_out" | "uncertain";
export interface CustodyItem { name: string; quantity: number; condition: string; notes: string }
export interface AuditEvent { action: string; actor: string; at: Date; reason: string }
export interface NotificationJob {
  id: string; recipient: string; audience: "visitor" | "guardian"; event: "stored" | "returned";
  state: MessageState; attempts: number; nextAttemptAt: Date; leaseUntil?: Date; leaseId?: string;
  sid?: string; errorCode?: string; updatedAt: Date;
}
export interface Custody {
  _id: string; venueId: string; receiptNumber: string; requestKey: string; requestHash: string;
  nonce: string; receiptHash: string; collectionHash: string; collectionVersion: number;
  visitorName: string; visitorPhone: string; visitorEmail: string; guardianPhone: string; guardianEmail: string;
  visitorConsent: boolean; guardianConsent: boolean; consentAt: Date;
  // Optional ID proof for slip-free return. Only the masked number (last 4)
  // and a SHA-256 hash of the normalised number are stored — never the full
  // number, never the card photo. The hash reaches the browser only as an
  // opaque value from the scan endpoint, to be sent back at registration; it
  // is never rendered and never appears in custodyView.
  idType?: IdType; idHolderName?: string; idMasked?: string; idHash?: string; idConsent?: boolean;
  // Single-use, 10-minute ID-verification token (hash only) issued by verify-id.
  idVerifyHash?: string; idVerifyExpiresAt?: Date;
  items: CustodyItem[]; state: CustodyState; location?: string;
  photoAsset?: string; createdAt: Date; storedAt?: Date; returnedAt?: Date;
  acceptedBy?: string; returnedBy?: string; returnRequestKey?: string;
  amountPaise: number; pricingTerms: string;
  paymentState: "pending" | "paid" | "waived" | "refunded";
  paymentMethod: "cash" | "manual"; paymentReference?: string;
  incident: string; events: AuditEvent[]; outbox: NotificationJob[];
}
export interface VenueOperations {
  venueId: string; review: "pending" | "approved" | "rejected" | "suspended";
  hours: string; locations: string[]; acceptedItems: string[]; prohibitedItems: string[];
  feePaise: number; pricingTerms: string; retentionDays: number;
  nearbyCentres: string[]; travelNote: string;
}
