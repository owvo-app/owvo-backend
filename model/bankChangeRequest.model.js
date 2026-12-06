import mongoose from "mongoose";

// Bank verification request — provider pehli dafa bank lagaye ya
// mojooda bank tabdeel kare, dono sooraton me pehle ye darkhwast
// banti hai. Nayi details provider ke profile par TABHI lagti hain
// jab admin approve kare (aur Stripe Connect ho to Stripe bhi
// qabool kar le). Tab tak purani verified details hi active rehti
// hain, taake payout kabhi unverified account par na jaye.
const bankChangeRequestSchema = new mongoose.Schema(
  {
    provider: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    // 'initial' = pehli dafa bank lagana; 'change' = tabdeeli
    type: {
      type: String,
      enum: ["initial", "change"],
      default: "change",
    },
    newDetails: {
      accountHolderName: { type: String, default: "" },
      address: { type: String, default: "" },
      city: { type: String, default: "" },
      postcode: { type: String, default: "" },
      dateOfBirth: { type: Date },
      accountNumber: { type: String, default: "" },
      sortCode: { type: String, default: "" },
      bankName: { type: String, default: "" },
    },
    statementUrl: { type: String, default: "" },
    statementPublicId: { type: String, default: "" },
    status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
      index: true,
    },
    rejectionReason: { type: String, default: "" },
    // Approve ke waqt Stripe Connect par bank qabool hua ya nahi
    // (bina Connect walay provider par false rehta hai — wahan
    // admin ki manzoori hi final hoti hai).
    stripeVerified: { type: Boolean, default: false },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    reviewedAt: { type: Date },
  },
  { timestamps: true }
);

export const BankChangeRequest = mongoose.model(
  "BankChangeRequest",
  bankChangeRequestSchema
);
