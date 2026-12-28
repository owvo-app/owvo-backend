import mongoose from "mongoose";
import { POLICY_AUDIENCES } from "./policyDocument.model.js";

/**
 * Cookie / tracking consent — agreement acceptance se BILKUL alag record
 * (client instruction). Ek row = ek consent faisla; preferences badalne
 * ya withdraw karne par nayi row banti hai, purani history rehti hai.
 * "essential" hamesha true hai (booking/auth ke liye zaroori) — server
 * khud true set karta hai, client jo bheje us par bharosa nahi.
 * Optional categories default OFF hain.
 */
const cookieConsentSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    role: { type: String, trim: true, default: "" },
    audience: { type: String, enum: POLICY_AUDIENCES, required: true },
    essential: { type: Boolean, default: true },
    analytics: { type: Boolean, default: false },
    functional: { type: Boolean, default: false },
    advertising: { type: Boolean, default: false },
    // Kis cookie-policy version ke tahat consent diya gaya.
    version: { type: String, trim: true, default: "" },
    // "registration" | "account" | "login" waghera.
    source: { type: String, trim: true, default: "account" },
    device: { type: String, trim: true, default: "" },
    appVersion: { type: String, trim: true, default: "" },
    ipAddress: { type: String, trim: true, default: "" },
  },
  { timestamps: true }
);

cookieConsentSchema.index({ user: 1, createdAt: -1 });
cookieConsentSchema.index({ audience: 1, createdAt: -1 });

export const CookieConsent = mongoose.model(
  "CookieConsent",
  cookieConsentSchema
);
export default CookieConsent;
