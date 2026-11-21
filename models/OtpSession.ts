import { Schema, model, models } from "mongoose";

const OtpSessionSchema = new Schema(
  {
    // Legacy Twilio path (phone-keyed, plaintext otp) — kept for the
    // optional twilio provider. The active email path uses email + otpHash.
    phone: { type: String, required: false, index: true },
    email: { type: String, required: false, index: true },
    otp: { type: String, required: false },
    otpHash: { type: String, required: false },
    purpose: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    used: { type: Boolean, default: false },
    attempts: { type: Number, default: 0 }
  },
  { timestamps: true }
);

export const OtpSessionModel = models.OtpSession || model("OtpSession", OtpSessionSchema);
