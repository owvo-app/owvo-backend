import bcrypt from "bcryptjs";
import mongoose, { Schema } from "mongoose";

const availabilityDaySchema = new Schema(
  {
    enabled: { type: Boolean, default: true },
    startTime: { type: String, default: "08:00" },
    endTime: { type: String, default: "17:30" },
  },
  { _id: false }
);

const defaultAvailabilityDay = () => ({
  enabled: true,
  startTime: "08:00",
  endTime: "17:30",
});

const normalizeOptionalString = (value) => {
  if (value === undefined || value === null) return undefined;
  const normalized = value.toString().trim();
  return normalized ? normalized : undefined;
};

const normalizeEmail = (value) => value?.toString().trim().toLowerCase();

const userSchema = new Schema(
  {
    name: { type: String, maxlength: 100, trim: true, default: "" },

    email: {
      type: String,
      trim: true,
      unique: true,
      lowercase: true,
      required: true,
    },

    password: { type: String, select: false },

    role: {
      type: String,
      enum: ["user", "admin", "provider", "staff"],
      default: "user",
    },
    staffPermissions: {
      menus: {
        type: [String],
        default: ["bookings"],
      },
      actions: {
        type: [String],
        default: ["booking.status.update"],
      },
    },
    accountStatus: {
      type: String,
      enum: ["active", "disabled"],
      default: "active",
    },
    // Staff Management (role-based staff system) — sirf role:"staff"
    // walay accounts par meaningful hain.
    staffRole: {
      type: String,
      enum: [
        "operations_manager",
        "support_agent",
        "finance_staff",
        "dispatch_staff",
        "custom",
      ],
      default: "custom",
    },
    department: { type: String, trim: true, default: "" },
    // Staff ka office/base (provider wale GeoJSON location se alag —
    // ye sirf ek label hai, maslan "HQ London").
    staffLocation: { type: String, trim: true, default: "" },
    reportingTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    // Employment status — accountStatus (login band/chaalu) se alag:
    // on_leave wala staff login kar sakta hai, ye sirf ek label hai.
    staffStatus: {
      type: String,
      enum: ["active", "on_leave"],
      default: "active",
    },
    lastLoginAt: { type: Date, default: null },
    isDeleted: {
      type: Boolean,
      default: false,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    adminVerification: {
      status: {
        type: String,
        enum: ["not_submitted", "pending", "approved", "rejected"],
        default: "not_submitted",
      },
      reviewedBy: {
        type: Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },
      reviewedAt: { type: Date },
      rejectionReason: { type: String, trim: true, default: "" },
      notes: { type: String, trim: true, default: "" },
    },
    enforcement: {
      status: {
        type: String,
        enum: ["clear", "warned", "suspended", "banned"],
        default: "clear",
      },
      reason: { type: String, trim: true, default: "" },
      updatedBy: {
        type: Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },
      updatedAt: { type: Date },
    },

    isOnline: { type: Boolean, default: false },
    isBusy: { type: Boolean, default: false },
    dailyWashLimit: { type: Number, default: 7 },
    dailyWashLimitMax: { type: Number, min: 1, max: 50 },
    // Admin "reset training" dabaye to yahan waqt save hota hai — is se
    // PEHLE ke saare training completions provider ke liye "ginte" nahi,
    // isay dobara har module dekhna parta hai. Audit history (ProviderAcceptance)
    // delete nahi hoti, sirf gating ka reference point badalta hai.
    trainingResetAt: { type: Date, default: null },
    policyAcceptance: {
      safetyGuidelinesAccepted: { type: Boolean, default: false },
      safetyGuidelinesAcceptedAt: { type: Date },
      washerAgreementAccepted: { type: Boolean, default: false },
      washerAgreementAcceptedAt: { type: Date },
      // Client ke 6-item Provider Agreement list ke baaqi 4 — Terms aur
      // Safety/Washer Agreement pehle se the
      termsConditionsAccepted: { type: Boolean, default: false },
      termsConditionsAcceptedAt: { type: Date },
      privacyPolicyAccepted: { type: Boolean, default: false },
      privacyPolicyAcceptedAt: { type: Date },
      marketplaceRulesAccepted: { type: Boolean, default: false },
      marketplaceRulesAcceptedAt: { type: Date },
      independentContractorAgreementAccepted: { type: Boolean, default: false },
      independentContractorAgreementAcceptedAt: { type: Date },
      // Policies phase (2026-12-29) — client documents v1.0.
      // Customer documents + cookie policy ke flags; provider ke
      // washerAgreement/safetyGuidelines/privacyPolicy flags upar
      // walay hi hain (search eligibility inhi ko dekhti hai).
      // Har document ka accepted version alag record hai taake
      // version bump par re-acceptance manga ja sakay
      // (GET /policies/my-status upToDate=false).
      customerAgreementAccepted: { type: Boolean, default: false },
      customerAgreementAcceptedAt: { type: Date },
      customerAgreementVersion: { type: String, default: "" },
      cancellationRefundAccepted: { type: Boolean, default: false },
      cancellationRefundAcceptedAt: { type: Date },
      cancellationRefundVersion: { type: String, default: "" },
      cookiePolicyAccepted: { type: Boolean, default: false },
      cookiePolicyAcceptedAt: { type: Date },
      cookiePolicyVersion: { type: String, default: "" },
      washerAgreementVersion: { type: String, default: "" },
      safetyGuidelinesVersion: { type: String, default: "" },
      privacyPolicyVersion: { type: String, default: "" },
      version: { type: String, default: "2026-06-03" },
    },
    availability: {
      mode: {
        type: String,
        enum: ["always", "schedule"],
        default: "always",
      },
      days: {
        monday: { type: availabilityDaySchema, default: defaultAvailabilityDay },
        tuesday: { type: availabilityDaySchema, default: defaultAvailabilityDay },
        wednesday: { type: availabilityDaySchema, default: defaultAvailabilityDay },
        thursday: { type: availabilityDaySchema, default: defaultAvailabilityDay },
        friday: { type: availabilityDaySchema, default: defaultAvailabilityDay },
        saturday: { type: availabilityDaySchema, default: defaultAvailabilityDay },
        sunday: { type: availabilityDaySchema, default: defaultAvailabilityDay },
      },
      updatedAt: { type: Date },
    },

    verificationInfo: {
      verified: { type: Boolean, default: false },
      token: { type: String, default: "" },
    },

    password_reset_token: { type: String, default: "" },
    refreshToken: { type: String, default: "" },
    isEmailVerified: { type: Boolean, default: false },
    resetPasswordOTP: { type: String },
    resetPasswordOTPExpiry: { type: Date },
    deleteReason: { type: String },
    deletedAt: { type: Date },

    phoneNumber: {
      type: String,
      required: false,
      trim: true,
      set: normalizeOptionalString,
    },

    language: {
      type: String,
      enum: ["English", "Spanish"],
      default: "English",
    },

    serviceArea: { type: String, trim: true, default: "" },
    nationalInsuranceNumber: { type: String, trim: true, default: "" },
    nationalInsuranceStatus: {
      type: String,
      enum: ["pending", "verified", "rejected"],
      default: "pending",
    },

    photo: {
        public_id: { type: String, default: "" },
        url: { type: String, default: "" }
    },

    dateOfBirth: {
      type: Date,
      validate: {
        validator: function (value) {
          if (!value) return true;

          const today = new Date();
          const dob = new Date(value);

          let age = today.getFullYear() - dob.getFullYear();
          const m = today.getMonth() - dob.getMonth();
          if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) age--;

          return age >= 18;
        },
        message: "User must be 18+",
      },
    },

    residentialAddress: { type: String, trim: true, default: "" },
    // Provider ka apna ghar ka address — bank/identity verification ke
    // liye. Customer search yahan se KABHI nahi chalti.
    providerAddress: {
      streetAddress: { type: String, trim: true, default: "" },
      city: { type: String, trim: true, default: "" },
      country: { type: String, trim: true, default: "" },
      postcode: { type: String, trim: true, default: "" },
    },
    // Jahan customer gaari lekar aata hai — driveway/service location.
    // "location" (GPS, customer search) hamesha ISI se geocode hoti hai,
    // "providerAddress" se nahi. Agar sameAsHomeAddress true hai to
    // providerAddress ke postcode ko hi copy kar lete hain.
    serviceLocationAddress: {
      streetAddress: { type: String, trim: true, default: "" },
      city: { type: String, trim: true, default: "" },
      postcode: { type: String, trim: true, default: "" },
      sameAsHomeAddress: { type: Boolean, default: false },
    },
    // Abhi self-declaration hai (checkbox) — UK govt Share Code se asal
    // verification alag, bara kaam hai (naya integration chahiye).
    rightToWorkUK: { type: Boolean, default: false },
    rightToWorkConfirmedAt: { type: Date, default: null },
    providerType: { type: String, enum: ["driveway", "local"], default: "driveway" },
    
    isProfileCompleted: { type: Boolean, default: false },

    identityVerification: {
      documentType: {
        type: String,
        enum: ["passport", "driving_license", ""],
        default: "",
      },
      documentNumber: { type: String, trim: true, default: "" },
      idFile: { public_id: String, url: String, default: {} },
      passportOrDrivingLicenseFile: { public_id: String, url: String, default: {} },
      status: {
        type: String,
        enum: ["pending", "approved", "rejected"],
        default: "pending",
      },
      submittedAt: { type: Date },
    },

    drivewayEligibility: {
      isPrivateProperty: { type: Boolean, default: false },
      hasPermission: { type: Boolean, default: false },
      noRoadPayment: { type: Boolean, default: false },
      oneCarSpaceOnly: { type: Boolean, default: false },
      notSharedOrCommunal: { type: Boolean, default: false },
      // Client ke 6-item checklist ke baaqi 2 — pehle 4 pehle se maujood thay
      isSafeWorkingArea: { type: Boolean, default: false },
      isResidentialAreaSuitable: { type: Boolean, default: false },
    },

    isIdentityCompleted: { type: Boolean, default: false },

    bankDetails: {
      accountHolderName: { type: String, trim: true, default: "" },
      address: { type: String, trim: true, default: "" },
      city: { type: String, trim: true, default: "" },
      postcode: { type: String, trim: true, default: "" },
      dateOfBirth: { type: Date },
      accountNumber: { type: String, trim: true, default: "" },
      sortCode: { type: String, trim: true, default: "" },
      // Sort code ke pehle 2 digits se khud pata chal jata hai (major UK
      // high-street banks ke liye) — koi bank API nahi, sirf ek chhoti
      // reference table.
      bankName: { type: String, trim: true, default: "" },
    },

    // Multi-bank: provider ke saaray bank accounts (source of truth).
    // Upar wala bankDetails sirf legacy mirror hai — hamesha default
    // verified account ki copy (utils/bankAccounts.util.js sync karta
    // hai), taake purani app/admin code wohi account dekhe.
    bankAccounts: {
      type: [
        new Schema(
          {
            bankName: { type: String, trim: true, default: "" },
            accountHolderName: { type: String, trim: true, default: "" },
            accountNumber: { type: String, trim: true, default: "" },
            sortCode: { type: String, trim: true, default: "" },
            bankAddress: { type: String, trim: true, default: "" },
            city: { type: String, trim: true, default: "" },
            postcode: { type: String, trim: true, default: "" },
            statement: {
              public_id: { type: String, default: "" },
              url: { type: String, default: "" },
            },
            status: {
              type: String,
              enum: ["verified", "pending", "rejected"],
              default: "pending",
            },
            rejectionReason: { type: String, trim: true, default: "" },
            // Sirf ek verified account default ho sakta hai.
            isDefault: { type: Boolean, default: false },
            // Stripe Connect par is account ka external account id
            // (approve par banta hai; cashout par isi ko default
            // external account bana kar payout bhejte hain).
            stripeExternalAccountId: { type: String, trim: true, default: "" },
            bankChangeRequestId: {
              type: Schema.Types.ObjectId,
              ref: "BankChangeRequest",
              default: null,
            },
            verifiedAt: { type: Date, default: null },
          },
          { timestamps: true }
        ),
      ],
      default: [],
    },
    // Default account ki halat ka legacy mirror:
    // verified = default verified hai; pending = sirf pending hai;
    // none = koi verified/pending account nahi.
    bankVerificationStatus: {
      type: String,
      enum: ["verified", "pending", "none"],
      default: "none",
    },

    stripeConnect: {
      accountId: { type: String, trim: true, default: "" },
      payoutsEnabled: { type: Boolean, default: false },
      onboardingComplete: { type: Boolean, default: false },
    },

    // Payout ka tarika: "auto" = Stripe Connect automatic jahan
    // mumkin ho; "manual" = sirf admin ke bank transfer se.
    // Saved cards (Stripe customer) — card save karne par banta hai.
    stripeCustomerId: {
      type: String,
      default: "",
    },
    payoutMode: {
      type: String,
      enum: ["auto", "manual"],
      default: "auto",
    },

    isBankCompleted: { type: Boolean, default: false },

   insurance: {
      document: {
           public_id: { type: String, default: "" },
          url: { type: String, default: "" },
    },
      uploadedAt: { type: Date },
},

    publicLiabilityInsurance: {
      document: {
        public_id: { type: String, default: "" },
        url: { type: String, default: "" },
      },
      uploadedAt: { type: Date },
      policyNumber: { type: String, trim: true, default: "" },
      insuranceCompany: { type: String, trim: true, default: "" },
      expiryDate: { type: Date, default: null },
      status: {
        type: String,
        enum: ["pending", "verified", "rejected"],
        default: "pending",
      },
      rejectionReason: { type: String, trim: true, default: "" },
    },

    drivewayPhoto: {
      document: {
        public_id: { type: String, default: "" },
        url: { type: String, default: "" },
      },
      uploadedAt: { type: Date },
    },
    // Optional dusri photo — driveway tak entrance/gaadi kahan se andar aati hai
    entrancePhoto: {
      document: {
        public_id: { type: String, default: "" },
        url: { type: String, default: "" },
      },
      uploadedAt: { type: Date },
    },

    location: {
      type: {
        type: String,
        enum: ["Point"],
      },
      coordinates: {
        type: [Number],
      },
    },

    preferredServices: [
      {
        type: Schema.Types.ObjectId,
        ref: "Service",
      },
    ],

    balance: {
      type: Number,
      default: 0,
    },

    totalTipsEarned: {
      type: Number,
      default: 0,
    },
    customerRatingAverage: {
      type: Number,
      default: 0,
    },
    customerRatingCount: {
      type: Number,
      default: 0,
    },
    completedJobs: {
      today: { type: Number, default: 0 },
      week: { type: Number, default: 0 },
      yearly: { type: Number, default: 0 },
      allTime: { type: Number, default: 0 },
      syncedAt: { type: Date },
    },

    // Push notification device tokens (Firebase Cloud Messaging).
    // One entry per device — refreshed by the app on login/token refresh.
    fcmTokens: {
      type: [
        {
          token: { type: String, required: true },
          platform: {
            type: String,
            enum: ["android", "ios", "web"],
            default: "android",
          },
          updatedAt: { type: Date, default: Date.now },
          _id: false,
        },
      ],
      default: [],
    },
  },
  { timestamps: true }
);
userSchema.index({ location: "2dsphere" }, { sparse: true });
userSchema.index(
  { phoneNumber: 1 },
  {
    unique: true,
    name: "phoneNumber_unique_when_present",
    partialFilterExpression: { phoneNumber: { $type: "string", $gt: "" } },
  }
);

userSchema.pre("save", async function () {
  if (!this.isModified("password")) return;
  this.password = await bcrypt.hash(this.password, 12);
});

userSchema.statics.isUserExistsByEmail = async function (email) {
  return await this.findOne({ email: normalizeEmail(email) }).select("+password");
};

userSchema.statics.isOTPVerified = async function (id) {
  const user = await this.findById(id).select("+verificationInfo");
  return user?.verificationInfo.verified;
};

userSchema.statics.isPasswordMatched = async function (
  plainTextPassword,
  hashPassword
) {
  return await bcrypt.compare(plainTextPassword, hashPassword);
};

export const User = mongoose.model("User", userSchema);