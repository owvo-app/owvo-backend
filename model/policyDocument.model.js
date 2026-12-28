import mongoose from "mongoose";

/**
 * Policy documents store (Policies phase, 2026-12-29).
 *
 * Ek row = ek document ka ek version (maslan customer / customer_agreement
 * / 1.0). Apps hamesha audience+type ki PUBLISHED row dikhati hain; admin
 * nayi version draft bana kar publish karta hai to purani published row
 * "archived" ho jati hai (history mehfooz, delete kabhi nahi).
 *
 * effectiveDate String hai, Date nahi: client document mein abhi
 * "[Date of publication]" placeholder hai — jab tak client asal tareekh
 * confirm nahi karta, wahi imaandari se dikhta hai. Admin publish karte
 * waqt asal tareekh (maslan "1 January 2027") likh sakta hai.
 */
export const POLICY_AUDIENCES = ["customer", "provider"];

export const POLICY_TYPES_BY_AUDIENCE = {
  customer: [
    "customer_agreement",
    "cancellation_refund",
    "privacy_policy",
    "cookie_policy",
  ],
  provider: [
    "provider_agreement",
    "privacy_policy",
    "cookie_policy",
    "safety_guidelines",
  ],
};

export const ALL_POLICY_TYPES = [
  ...new Set(Object.values(POLICY_TYPES_BY_AUDIENCE).flat()),
];

const policyDocumentSchema = new mongoose.Schema(
  {
    audience: {
      type: String,
      enum: POLICY_AUDIENCES,
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: ALL_POLICY_TYPES,
      required: true,
      index: true,
    },
    title: { type: String, trim: true, required: true },
    version: { type: String, trim: true, required: true },
    effectiveDate: { type: String, trim: true, default: "[Date of publication]" },
    body: { type: String, required: true },
    status: {
      type: String,
      enum: ["draft", "published", "archived"],
      default: "draft",
      index: true,
    },
    publishedAt: { type: Date, default: null },
    publishedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { timestamps: true }
);

// Ek audience+type+version ki sirf ek row — seed idempotent isi se banta hai.
policyDocumentSchema.index(
  { audience: 1, type: 1, version: 1 },
  { unique: true }
);
policyDocumentSchema.index({ audience: 1, type: 1, status: 1 });

export const PolicyDocument = mongoose.model(
  "PolicyDocument",
  policyDocumentSchema
);
export default PolicyDocument;
