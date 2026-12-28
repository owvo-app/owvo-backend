import mongoose from "mongoose";

// One-time security codes for sensitive actions (bank detail changes).
// Only the SHA-256 hash of the code is stored — never the code itself —
// so a database leak does not hand out usable codes.
const securityCodeSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    purpose: {
      type: String,
      enum: ["bank_change"],
      required: true,
    },
    channel: {
      type: String,
      enum: ["sms", "email"],
      required: true,
    },
    // sha256(`${userId}:${purpose}:${code}`) hex digest.
    codeHash: { type: String, required: true },
    // Code is valid only while expiresAt is in the future (checked in
    // every query — the TTL index below is just cleanup).
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    lastSentAt: { type: Date, required: true },
    // Set when the code is used successfully or replaced by a newer one.
    consumedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// TTL cleanup one hour AFTER expiry, not at expiry: the send-rate limit
// (max 5 codes per hour) counts recent documents, so they must survive
// long enough to be counted. An expired code is never accepted — the
// verify query filters on expiresAt — this only delays deletion.
securityCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 3600 });
securityCodeSchema.index({ user: 1, purpose: 1, createdAt: -1 });

export const SecurityCode = mongoose.model(
  "SecurityCode",
  securityCodeSchema
);
