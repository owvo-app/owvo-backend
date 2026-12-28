import mongoose from "mongoose";

const bookingSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    // Searching flow me provider accept se pehle null rehta hai —
    // is liye required nahi. Purani bookings par koi asar nahi.
    provider: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    service: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Service",
      required: true,
    },
    vehicle: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vehicle",
      default: null,
    },
    vehicleSnapshot: {
      registrationNo: { type: String, default: "" },
      make: { type: String, default: "" },
      model: { type: String, default: "" },
      year: { type: Number },
      size: { type: String, default: "" },
      image: { type: String, default: "" },
    },
    price: {
      type: Number,
      required: true,
    },
    addons: [
      {
        addon: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Addon",
        },
        name: {
          type: String,
          default: "",
        },
        price: {
          type: Number,
          default: 0,
        },
      },
    ],
    addonsTotal: {
      type: Number,
      default: 0,
    },
    discountPrice: {
      type: Number,
      default: 0,
    },
    finalPrice: {
      type: Number,
      required: true,
    },
    address: {
      addressLine: { type: String, required: true },
      latitude: { type: Number, required: true },
      longitude: { type: Number, required: true },
    },
    // Customer ki live location — jab customer washer ke driveway ki taraf
    // travel kar raha ho. Customer app PATCH /bookings/:id/customer-location
    // se update bhejti hai.
    customerLocation: {
      latitude: { type: Number, default: null },
      longitude: { type: Number, default: null },
      updatedAt: { type: Date, default: null },
    },
    // Google traffic-aware ETA (minutes) aur distance (miles) — customerLocation
    // update par backend calculate karta hai.
    customerEtaMinutes: { type: Number, default: null },
    customerDistanceMiles: { type: Number, default: null },
    postalCode: {
      type: String,
      trim: true,
      uppercase: true,
    },
    coupon: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Coupon",
      default: null,
    },
    bookingDate: {
      type: Date,
      required: true,
    },
    payment: {
      method: {
        type: String,
        enum: ["online", "wallet", "split"],
        default: "online",
      },
      // "authorised" = card hold laga hai, paisa kata nahi (searching
      // flow). "released" = hold chor diya, charge kabhi hua hi nahi.
      // "capture_failed" = accept par capture fail — admin dekhe.
      // "refunded" = capture ke baad mukammal refund ho gaya.
      status: {
        type: String,
        enum: [
          "pending",
          "authorised",
          "paid",
          "failed",
          "released",
          "capture_failed",
          "refunded",
        ],
        default: "pending",
      },
      // Searching flow ka authorisation record: kis raaste se hold
      // laga ("card" Stripe manual-capture / "wallet" sirf balance
      // check) aur us ka PaymentIntent.
      authorisationMethod: {
        type: String,
        enum: ["", "card", "wallet"],
        default: "",
      },
      paymentIntentId: { type: String, default: "" },
      authorisedAt: { type: Date, default: null },
      capturedAt: { type: Date, default: null },
      releasedAt: { type: Date, default: null },
      captureError: { type: String, trim: true, default: "" },
      trxId: {
        type: String,
      },
      // Wallet/Card split (Payments phase) — refund asal raaste par
      // wapas bhejne ke liye dono hisse record rehte hain.
      walletAmount: { type: Number, default: 0 },
      cardAmount: { type: Number, default: 0 },
    },
    status: {
      type: String,
      enum: ["pending", "searching", "no_provider", "accepted","arrived", "ongoing", "completed", "cancelled", "declined"],
      default: "pending",
    },
    cancellationReason: {
      type: String,
      trim: true,
      default: "",
    },
    cancelledBy: {
      type: String,
      enum: ["", "user", "provider", "admin", "system"],
      default: "",
    },
    cancelledAt: {
      type: Date,
    },
    statusHistory: [
      {
        status: { type: String, default: "" },
        at: { type: Date, default: Date.now },
        by: {
          type: String,
          enum: ["user", "provider", "admin", "system"],
          default: "system",
        },
        note: { type: String, trim: true, default: "" },
        _id: false,
      },
    ],
    estimatedArrival: {
      type: Date,
    },
    refund: {
      status: {
        type: String,
        enum: ["none", "refunded"],
        default: "none",
      },
      amount: { type: Number, default: 0 },
      refundId: { type: String, default: "" },
      reason: { type: String, trim: true, default: "" },
      at: { type: Date, default: null },
      by: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },
    },
    // Admin ka manual earning hold (Earnings phase) — is booking ki
    // kamai Available se nikaal kar "On Hold" rakhta hai.
    earningHold: {
      active: { type: Boolean, default: false },
      amount: { type: Number, default: 0 },
      reason: { type: String, trim: true, default: "" },
      by: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },
      at: { type: Date, default: null },
      releasedAt: { type: Date, default: null },
      releasedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },
    },
    // Book for Later — scheduled booking ke fields. "now" purani
    // tamam bookings ke liye default hai (koi tabdeeli nahi).
    // Uber-style searching rounds: round 0 = booking bani, hold laga,
    // round abhi shuru nahi. Har round 30 second ka hota hai;
    // searchExpiresAt guzar jaye to status "no_provider" ho jata hai
    // aur customer Try Again se agla round shuru karta hai.
    // Simplified flow: customer ne Driveway/Local chuna ho to
    // search sirf usi type ke providers ko jati hai. Null =
    // koi bhi type (purani bookings / purana app).
    requestedProviderType: {
      type: String,
      enum: ["driveway", "local", null],
      default: null,
    },
    searchRound: { type: Number, default: 0 },
    searchExpiresAt: { type: Date, default: null },
    // Is round me kin providers ko request gayi (popup band karne ke
    // liye) aur kinho ne searching ke doran decline kiya (unhe dobara
    // tang nahi karna).
    searchNotifiedProviders: [
      { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    ],
    searchDeclinedBy: [
      { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    ],
    bookingType: {
      type: String,
      enum: ["now", "later"],
      default: "now",
      index: true,
    },
    scheduledAt: { type: Date, default: null },
    paymentDeadline: { type: Date, default: null },
    requestExpiresAt: { type: Date, default: null },
    reminder1hSent: { type: Boolean, default: false },
    providerReminderSent: { type: Boolean, default: false },
    // Commission snapshot (Payments phase) — booking complete hone
    // par us lamhe ka rate hamesha ke liye; null = abhi snapshot nahi.
    commissionRate: { type: Number, default: null },
    commissionAmount: { type: Number, default: null },
    providerNetAmount: { type: Number, default: null },
    isRated: {
      type: Boolean,
      default: false,
    },
    savedForLater: {
      type: Boolean,
      default: false,
    },
    // Policies phase (2026-12-29) — statutory 14-day cancellation
    // period ke andar service shuru karne ki customer ki wazeh
    // darkhwast (Customer Agreement Part E). Booking banne par
    // record hoti hai; requestedAt server ka waqt hai.
    earlyCommencement: {
      requested: { type: Boolean, default: false },
      policyVersion: { type: String, trim: true, default: "" },
      requestedAt: { type: Date, default: null },
    },

    currency: {
      type: String,
      default: "GBP",
      uppercase: true,
      trim: true,
    },
    completedAt: {
      type: Date,
    },
    arrivedAt: {
      type: Date,
    },
    washEndsAt: {
      type: Date,
    },
    // Live Journey: wash asal me kab shuru hui + mojooda stage
    // (provider chalata hai: rinsing -> washing -> drying).
    washStartedAt: {
      type: Date,
    },
    washStage: {
      type: String,
      enum: ["rinsing", "washing", "drying", null],
      default: null,
    },
  },
  { timestamps: true }
);

bookingSchema.pre("save", function () {
  if (this.isModified("status") && this.status === "completed") {
    this.completedAt = new Date();
  }
});
bookingSchema.index({ "address.latitude": 1, "address.longitude": 1 });
// Searching sweep (har minute) ke liye.
bookingSchema.index({ status: 1, searchExpiresAt: 1 });
bookingSchema.index({ status: 1, updatedAt: 1 });

export const Booking = mongoose.model("Booking", bookingSchema);
