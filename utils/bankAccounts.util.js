import { BankChangeRequest } from "../model/bankChangeRequest.model.js";

/**
 * Multi-bank accounts (provider ke ek se zyada bank accounts).
 *
 * Source of truth ab User.bankAccounts hai. Purana single
 * User.bankDetails sirf legacy mirror hai: hamesha DEFAULT VERIFIED
 * account ki copy, taake purani app/admin/payout code jo bankDetails
 * parhti hai wohi account dekhe jo default hai. Har tabdeeli ke baad
 * syncDefaultBankDetails(user) lazmi chalao (save caller karta hai).
 *
 * Masking board ke mutabiq:
 *  - verified account: "1234 ••••" (pehle 4), sort "••-••-56"
 *    (last4 provider ko khud type karna hota hai, is liye chhupa).
 *  - pending/rejected: "•••• 5678" (akhri 4), sort poora "12-34-56"
 *    (provider apni pending darkhwast pehchan sake).
 */

export const MAX_BANK_ACCOUNTS = 5;

const digitsOf = (value) => String(value || "").replace(/\D/g, "");

export const maskVerifiedAccountNumber = (value) => {
  const digits = digitsOf(value);
  if (!digits) return "";
  if (digits.length <= 4) return "••••";
  return `${digits.slice(0, 4)} ••••`;
};

export const maskPendingAccountNumber = (value) => {
  const digits = digitsOf(value);
  if (!digits) return "";
  return `•••• ${digits.slice(-4)}`;
};

export const maskVerifiedSortCode = (value) => {
  const digits = digitsOf(value);
  if (digits.length !== 6) return "";
  return `••-••-${digits.slice(4)}`;
};

export const formatFullSortCode = (value) => {
  const digits = digitsOf(value);
  if (digits.length !== 6) return "";
  return `${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4)}`;
};

/** Status ke hisaab se sahi mask — serialize ke ilawa kahin bhi yehi use karo. */
export const maskBankAccountNumber = (account) =>
  account?.status === "verified"
    ? maskVerifiedAccountNumber(account.accountNumber)
    : maskPendingAccountNumber(account?.accountNumber);

export const maskBankSortCode = (account) =>
  account?.status === "verified"
    ? maskVerifiedSortCode(account.sortCode)
    : formatFullSortCode(account?.sortCode);

/** App ko bhejne wali shakal — asal number/sort code kabhi bahar nahi. */
export const serializeBankAccount = (account) => {
  if (!account) return null;
  const plain =
    typeof account.toObject === "function" ? account.toObject() : account;
  return {
    id: plain._id,
    bankName: plain.bankName || "",
    accountHolderName: plain.accountHolderName || "",
    accountNumberMasked: maskBankAccountNumber(plain),
    sortCodeMasked: maskBankSortCode(plain),
    status: plain.status || "pending",
    isDefault: Boolean(plain.isDefault),
    rejectionReason: plain.rejectionReason || "",
    createdAt: plain.createdAt || null,
    verifiedAt: plain.verifiedAt || null,
  };
};

export const serializeBankAccounts = (user) =>
  (user?.bankAccounts || []).map(serializeBankAccount);

export const defaultVerifiedBankAccount = (user) =>
  (user?.bankAccounts || []).find(
    (a) => a.status === "verified" && a.isDefault
  ) ||
  (user?.bankAccounts || []).find((a) => a.status === "verified") ||
  null;

export const defaultBankAccountId = (user) =>
  defaultVerifiedBankAccount(user)?._id || null;

/**
 * Legacy mirror: bankDetails + bankVerificationStatus + isBankCompleted
 * hamesha default verified account se. Verified account na ho to
 * bankDetails ke account number/sort code saaf kar dete hain taake koi
 * purana code delete/reject hue account par payout na bhej de
 * (address/DOB rehne dete hain — woh provider ki personal details hain).
 * Save NAHI karta; caller user.save() kare.
 */
export const syncDefaultBankDetails = (user) => {
  if (!user) return null;
  if (!user.bankDetails) user.bankDetails = {};
  const def = defaultVerifiedBankAccount(user);

  if (def) {
    // Sirf default verified hi isDefault reh sakta hai.
    for (const account of user.bankAccounts || []) {
      account.isDefault = String(account._id) === String(def._id);
    }
    user.bankDetails.accountHolderName = def.accountHolderName || "";
    user.bankDetails.address =
      def.bankAddress || user.bankDetails.address || "";
    user.bankDetails.city = def.city || user.bankDetails.city || "";
    user.bankDetails.postcode =
      def.postcode || user.bankDetails.postcode || "";
    // dateOfBirth account par nahi hota — legacy wala hi rehta hai.
    if (!user.bankDetails.dateOfBirth && user.dateOfBirth) {
      user.bankDetails.dateOfBirth = user.dateOfBirth;
    }
    user.bankDetails.accountNumber = def.accountNumber || "";
    user.bankDetails.sortCode = def.sortCode || "";
    user.bankDetails.bankName = def.bankName || "";
    user.bankVerificationStatus = "verified";
  } else {
    for (const account of user.bankAccounts || []) {
      account.isDefault = false;
    }
    user.bankDetails.accountNumber = "";
    user.bankDetails.sortCode = "";
    user.bankDetails.bankName = "";
    // accountHolderName rehne dete hain — pehli verification se pehle
    // bhari hui personal detail hai, account ka daawa nahi.
    user.bankVerificationStatus = (user.bankAccounts || []).some(
      (a) => a.status === "pending"
    )
      ? "pending"
      : "none";
  }

  const bd = user.bankDetails;
  user.isBankCompleted = Boolean(
    def &&
      bd.accountHolderName &&
      bd.address &&
      bd.city &&
      bd.postcode &&
      bd.dateOfBirth &&
      bd.accountNumber &&
      bd.sortCode
  );
  return def;
};

/**
 * Lazy migration — pehli dafa jab provider bank accounts ko chhoota hai:
 *  1. bankAccounts khaali + legacy bankDetails me account hai
 *     -> wohi verified + default account ban jata hai (purane providers
 *     ko dobara verification nahi karni parti).
 *  2. Pending BankChangeRequest jis ka koi linked account nahi
 *     -> us se pending account banta hai aur request link ho jati hai.
 *  3. Default ki safai (ek hi default, woh bhi verified; verified hai
 *     magar default koi nahi to sab se purana verified default).
 * Phir legacy mirror sync. Tabdeeli ho to user (aur linked requests)
 * save kar deta hai. User document (lean NAHI) chahiye.
 */
export const ensureBankAccounts = async (user) => {
  if (!user) return user;
  if (!Array.isArray(user.bankAccounts)) user.bankAccounts = [];
  let changed = false;

  if (
    user.bankAccounts.length === 0 &&
    digitsOf(user.bankDetails?.accountNumber)
  ) {
    const bd = user.bankDetails;
    user.bankAccounts.push({
      bankName: bd.bankName || "",
      accountHolderName: bd.accountHolderName || "",
      accountNumber: digitsOf(bd.accountNumber),
      sortCode: digitsOf(bd.sortCode),
      bankAddress: bd.address || "",
      city: bd.city || "",
      postcode: bd.postcode || "",
      statement: { public_id: "", url: "" },
      status: "verified",
      rejectionReason: "",
      isDefault: true,
      stripeExternalAccountId: "",
      bankChangeRequestId: null,
      // Asal verification ki tareekh record me nahi thi — migration
      // ka waqt hi verifiedAt hai (jhooti purani tareekh nahi lagate).
      verifiedAt: new Date(),
    });
    changed = true;
  }

  const pendingRequests = await BankChangeRequest.find({
    provider: user._id,
    status: "pending",
  }).sort({ createdAt: 1 });

  for (const request of pendingRequests) {
    const linked = user.bankAccounts.some(
      (a) =>
        (request.bankAccountId &&
          String(a._id) === String(request.bankAccountId)) ||
        (a.bankChangeRequestId &&
          String(a.bankChangeRequestId) === String(request._id))
    );
    if (linked) continue;

    const nd = request.newDetails || {};
    user.bankAccounts.push({
      bankName: nd.bankName || "",
      accountHolderName: nd.accountHolderName || "",
      accountNumber: digitsOf(nd.accountNumber),
      sortCode: digitsOf(nd.sortCode),
      bankAddress: nd.address || "",
      city: nd.city || "",
      postcode: nd.postcode || "",
      statement: {
        public_id: request.statementPublicId || "",
        url: request.statementUrl || "",
      },
      status: "pending",
      rejectionReason: "",
      isDefault: false,
      stripeExternalAccountId: "",
      bankChangeRequestId: request._id,
      verifiedAt: null,
    });
    const created = user.bankAccounts[user.bankAccounts.length - 1];
    request.bankAccountId = created._id;
    await request.save();
    changed = true;
  }

  // Default ki safai.
  const verified = user.bankAccounts.filter((a) => a.status === "verified");
  if (verified.length > 0 && !verified.some((a) => a.isDefault)) {
    const oldest = [...verified].sort(
      (a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0)
    )[0];
    oldest.isDefault = true;
    changed = true;
  }
  for (const account of user.bankAccounts) {
    if (account.isDefault && account.status !== "verified") {
      account.isDefault = false;
      changed = true;
    }
  }

  const before = JSON.stringify({
    bd: user.bankDetails?.accountNumber || "",
    sc: user.bankDetails?.sortCode || "",
    st: user.bankVerificationStatus || "",
    done: Boolean(user.isBankCompleted),
  });
  syncDefaultBankDetails(user);
  const after = JSON.stringify({
    bd: user.bankDetails?.accountNumber || "",
    sc: user.bankDetails?.sortCode || "",
    st: user.bankVerificationStatus || "",
    done: Boolean(user.isBankCompleted),
  });
  if (before !== after) changed = true;

  if (changed && typeof user.save === "function") {
    await user.save();
  }
  return user;
};

/** Payout par lagne wala masked snapshot (asal number kabhi nahi). */
export const bankSnapshotForPayout = (account) =>
  account
    ? {
        bankName: account.bankName || "",
        accountHolderName: account.accountHolderName || "",
        accountNumberMasked: maskPendingAccountNumber(account.accountNumber),
        sortCodeMasked: formatFullSortCode(account.sortCode),
      }
    : {
        bankName: "",
        accountHolderName: "",
        accountNumberMasked: "",
        sortCodeMasked: "",
      };
