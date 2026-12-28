import mongoose from "mongoose";
import { ALL_POLICY_TYPES, POLICY_AUDIENCES } from "./policyDocument.model.js";

/**
 * Har policy acceptance ka audit record — ek row = ek acceptance event
 * (customer aur provider dono ke liye). Purana ProviderAcceptance model
 * provider ke 6-item checklist + training history ke liye waisa hi rehta
 * hai; ye collection naye client documents (v1.0+) ki tareekh rakhti hai.
 * User.policyAcceptance flags "abhi accepted hai ya nahi" ka current
 * status hain, ye collection poori history hai — rows kabhi update/delete
 * nahi hotin, re-acceptance par nayi row banti hai.
 */
const policyAcceptanceSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    role: { type: String, trim: true, default: "" },
    audience: { type: String, enum: POLICY_AUDIENCES, required: true },
    type: { type: String, enum: ALL_POLICY_TYPES, required: true },
    version: { type: String, trim: true, required: true },
    acceptedAt: { type: Date, default: Date.now },
    device: { type: String, trim: true, default: "" },
    appVersion: { type: String, trim: true, default: "" },
    ipAddress: { type: String, trim: true, default: "" },
    // Kahan se accept hua: "registration" | "app" | "re_acceptance" waghera.
    source: { type: String, trim: true, default: "app" },
  },
  { timestamps: true }
);

policyAcceptanceSchema.index({ user: 1, audience: 1, type: 1, acceptedAt: -1 });
policyAcceptanceSchema.index({ audience: 1, type: 1, acceptedAt: -1 });

export const PolicyAcceptance = mongoose.model(
  "PolicyAcceptance",
  policyAcceptanceSchema
);
export default PolicyAcceptance;
