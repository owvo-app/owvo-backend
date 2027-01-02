import fs from "fs";
import httpStatus from "http-status";
import mongoose from "mongoose";
import AppError from "../errors/AppError.js";
import { Booking } from "../model/booking.model.js";
import { Rating } from "../model/rating.model.js";
import { User } from "../model/user.model.js";
import { TrainingModule } from "../model/trainingModule.model.js";
import { BankChangeRequest } from "../model/bankChangeRequest.model.js";
import { Payout } from "../model/payout.model.js";
import { recordActivity } from "../utils/activityLog.util.js";
import {
  MAX_BANK_ACCOUNTS,
  defaultBankAccountId,
  defaultVerifiedBankAccount,
  ensureBankAccounts,
  serializeBankAccount,
  serializeBankAccounts,
  syncDefaultBankDetails,
} from "../utils/bankAccounts.util.js";
import { PlatformSetting } from "../model/platformSetting.model.js";
import { syncProviderCompletedJobs } from "../utils/completedJobs.util.js";
import { uploadOnCloudinary } from "../utils/common.Method.js";
import catchAsync from "../utils/catch.Async.js";
import sendResponse from "../utils/sendResponse.js";
import {
  buildBankSecurityOptions,
  verifyBankSecurityToken,
} from "./bankSecurity.controller.js";

const getPlatformSettingsDoc = async () =>
  PlatformSetting.findOneAndUpdate(
    { key: "global" },
    { $setOnInsert: { key: "global" } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

/**
 * UK sort code ke pehle 2 digits se major high-street bank pehchanne ke
 * liye. Koi live bank API nahi — sirf publicly-known sort code ranges.
 * Kisi kam-jaani bank ka code na mile to "UK Bank Account" dikha dete hain
 * (koi ghalat naam nahi dikhate).
 */
const UK_SORT_CODE_BANK_PREFIXES = {
  "04": "HSBC",
  "08": "Co-operative Bank",
  "09": "Santander",
  "16": "Clydesdale Bank",
  "20": "Barclays",
  "23": "Metro Bank",
  "30": "Lloyds Bank",
  "40": "HSBC",
  "60": "NatWest",
  "77": "Bank of Scotland",
  "80": "TSB",
  "83": "Nationwide",
  "87": "Halifax",
};

const identifyBankFromSortCode = (sortCode) => {
  const digits = String(sortCode || "").replace(/\D/g, "");
  if (digits.length !== 6) return "";
  return UK_SORT_CODE_BANK_PREFIXES[digits.slice(0, 2)] || "UK Bank Account";
};

/**
 * Current account display: "12345678" -> "1234 \u2022\u2022\u2022\u2022".
 * First four shown, last four hidden: the provider must type the
 * last four to confirm the account, so they must never be readable
 * from the card above the input.
 */
const maskAccountNumber = (value) => {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length <= 4) return "\u2022\u2022\u2022\u2022";
  return `${digits.slice(0, 4)} \u2022\u2022\u2022\u2022`;
};

/** "123456" -> "\u2022\u2022-\u2022\u2022-56" */
const maskSortCode = (value) => {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length !== 6) return "";
  return `\u2022\u2022-\u2022\u2022-${digits.slice(4)}`;
};

/**
 * Provider ki apni app ko bankDetails bhejte waqt hamesha isay use karo —
 * asal account number/sort code kabhi wapas nahi jaana chahiye, sirf
 * masked version aur bank ka naam.
 */
const maskBankDetailsForResponse = (bankDetails) => {
  if (!bankDetails) return bankDetails;
  const plain =
    typeof bankDetails.toObject === "function"
      ? bankDetails.toObject()
      : bankDetails;
  return {
    accountHolderName: plain.accountHolderName || "",
    address: plain.address || "",
    city: plain.city || "",
    postcode: plain.postcode || "",
    dateOfBirth: plain.dateOfBirth || null,
    bankName: plain.bankName || "",
    accountNumberMasked: maskAccountNumber(plain.accountNumber),
    sortCodeMasked: maskSortCode(plain.sortCode),
  };
};

const resolveProviderDailyWashLimitMax = (user, settings) => {
  const providerMax = Number(user?.dailyWashLimitMax);
  if (Number.isInteger(providerMax) && providerMax > 0) return providerMax;

  const platformMax = Number(settings?.dailyWashLimitMax);
  return Number.isInteger(platformMax) && platformMax > 0 ? platformMax : 7;
};

const buildProfilePayload = async (user) => {
  if (user.role !== "provider") {
    const plain = user.toObject();
    plain.bankAccounts = serializeBankAccounts(user);
    plain.bankDetails = maskBankDetailsForResponse(user.bankDetails);
    return plain;
  }

  const [settings, completedJobs] = await Promise.all([
    getPlatformSettingsDoc(),
    syncProviderCompletedJobs(user._id),
  ]);

  return {
    ...user.toObject(),
    bankDetails: maskBankDetailsForResponse(user.bankDetails),
    bankAccounts: serializeBankAccounts(user),
    defaultBankAccountId: defaultBankAccountId(user),
    bankVerificationStatus: user.bankVerificationStatus || "none",
    dailyWashLimitMax: resolveProviderDailyWashLimitMax(user, settings),
    completedJobs,
  };
};


export const getProfile = catchAsync(async (req, res) => {
  const user = await User.findById(req.user._id).select(
    "-password -refreshToken -verificationInfo.token -password_reset_token"
  );

  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found");
  }

  if (
    user.role === "provider" &&
    user.isOnline &&
    (user.adminVerification?.status !== "approved" ||
      ["suspended", "banned"].includes(user.enforcement?.status))
  ) {
    user.isOnline = false;
    user.isBusy = false;
    await user.save();
  }

  if (user.role === "provider") await ensureBankAccounts(user);

  const data = await buildProfilePayload(user);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Profile fetched successfully",
    data,
  });
});


const calculateAge = (date) => {
  const today = new Date();
  const dob = new Date(date);

  let age = today.getFullYear() - dob.getFullYear();
  const monthDiff = today.getMonth() - dob.getMonth();

  if (
    monthDiff < 0 ||
    (monthDiff === 0 && today.getDate() < dob.getDate())
  ) {
    age--;
  }

  return age;
};

const parseBoolean = (value) => {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
  }
  return undefined;
};

const normalizeOptionalString = (value) => {
  if (value === undefined || value === null) return undefined;
  const normalized = value.toString().trim();
  return normalized ? normalized : undefined;
};

const isCloudinaryConfigured = () =>
  Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET
  );

const localUploadReference = (file) => ({
  public_id: file.filename || "",
  url: file.path ? `/${file.path.replace(/\\/g, "/")}` : "",
});

const requiresDurableUploadStorage = () =>
  process.env.NODE_ENV === "production" || Boolean(process.env.RENDER);

const uploadUserFile = async (file, folder) => {
  if (!file?.path) {
    throw new AppError(httpStatus.BAD_REQUEST, "No file uploaded");
  }

  if (!isCloudinaryConfigured()) {
    if (requiresDurableUploadStorage()) {
      throw new AppError(
        httpStatus.INTERNAL_SERVER_ERROR,
        "Secure document storage is not configured. Please contact OWVO support."
      );
    }
    return localUploadReference(file);
  }

  let uploadResult;
  try {
    uploadResult = await uploadOnCloudinary(file.path, folder, {
      deleteOnError: false,
    });
  } catch (error) {
    if (requiresDurableUploadStorage()) {
      throw new AppError(
        httpStatus.BAD_GATEWAY,
        "Secure document storage is temporarily unavailable. Please try again later."
      );
    }
    console.error(
      `Cloudinary upload failed for ${file.fieldname || "file"}; using local development upload reference.`,
      error?.message || error
    );
    return localUploadReference(file);
  }

  const url = uploadResult?.secure_url || uploadResult?.url;
  if (!url) {
    throw new AppError(
      httpStatus.INTERNAL_SERVER_ERROR,
      "Uploaded file did not return a usable URL"
    );
  }

  return {
    public_id: uploadResult.public_id || uploadResult.asset_id || file.filename || "",
    url,
  };
};

const uploadProviderDocumentFile = async (file, folder) => ({
  document: await uploadUserFile(file, folder),
  uploadedAt: new Date(),
});

const ensureProfileSubdocuments = (user) => {
  if (!user.identityVerification) user.identityVerification = {};
  if (!user.drivewayEligibility) user.drivewayEligibility = {};
  if (!user.bankDetails) user.bankDetails = {};
  if (!user.providerAddress) user.providerAddress = {};
};

const normalizeUploadFieldName = (fieldName = "") =>
  fieldName.toString().toLowerCase().replace(/[^a-z0-9]/g, "");

const fileGroupsFromUpload = (files) => {
  if (!files) return {};
  if (!Array.isArray(files)) return files;

  return files.reduce((groupedFiles, file) => {
    if (!groupedFiles[file.fieldname]) groupedFiles[file.fieldname] = [];
    groupedFiles[file.fieldname].push(file);
    return groupedFiles;
  }, {});
};

const firstUploadedFile = (files, fieldNames, fieldMatcher) => {
  const groupedFiles = fileGroupsFromUpload(files);
  for (const fieldName of fieldNames) {
    const file = groupedFiles?.[fieldName]?.[0];
    if (file) return file;
  }

  for (const [fieldName, fileList] of Object.entries(groupedFiles)) {
    if (fieldMatcher?.(normalizeUploadFieldName(fieldName))) {
      return fileList?.[0] || null;
    }
  }

  return null;
};

const providerInsuranceUploadFields = [
  "publicLiabilityInsurance",
  "publicLiabilityInsuranceFile",
  "publicLiabilityInsuranceDocument",
  "liabilityInsurance",
  "insuranceDocument",
  "insurance",
];

const drivewayPhotoUploadFields = [
  "drivewayPhoto",
  "drivewayPhotoFile",
  "drivewayPicture",
  "drivewayImage",
];

const entrancePhotoUploadFields = [
  "entrancePhoto",
  "entrancePhotoFile",
  "entranceImage",
  "entrancePicture",
];

const isProviderInsuranceUploadField = (fieldName) =>
  fieldName.includes("insurance") || fieldName.includes("liability");

const isDrivewayPhotoUploadField = (fieldName) =>
  fieldName.includes("driveway") ||
  fieldName.includes("parkingphoto") ||
  fieldName.includes("parkingimage");

const isEntrancePhotoUploadField = (fieldName) =>
  fieldName.includes("entrance");

export const updateProfile = catchAsync(async (req, res) => {
  const {
    name,
    email,
    phoneNumber,
    language,
    dateOfBirth,
    residentialAddress,
    rightToWorkUK,
    serviceArea,
    providerStreetAddress,
    providerCity,
    providerCountry,
    providerPostcode,
    // Service Location / Driveway — home address se alag, isi se customer
    // search ki GPS coordinates banti hain.
    serviceStreetAddress,
    serviceCity,
    servicePostcode,
    sameAsHomeAddress,
    nationalInsuranceNumber,

    documentType,
    documentNumber,
    providerType,

    isPrivateProperty,
    hasPermission,
    noRoadPayment,
    oneCarSpaceOnly,
    notSharedOrCommunal,
    isSafeWorkingArea,
    isResidentialAreaSuitable,

    accountHolderName,
    bankAddress,
    city,
    postcode,
    bankDateOfBirth,
    accountNumber,
    sortCode,
  } = req.body;

  const user = await User.findById(req.user._id);
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found");
  }
  ensureProfileSubdocuments(user);

  // ---------------------------
  // Unique checks
  // ---------------------------
  const normalizedEmail = normalizeOptionalString(email)?.toLowerCase();
  if (email !== undefined && normalizedEmail && normalizedEmail !== user.email) {
    const existingEmailUser = await User.findOne({ email: normalizedEmail, _id: { $ne: user._id } });
    if (existingEmailUser) throw new AppError(httpStatus.BAD_REQUEST, "Email already in use");
    user.email = normalizedEmail;
  }

  const normalizedPhoneNumber = normalizeOptionalString(phoneNumber);
  if (phoneNumber !== undefined && normalizedPhoneNumber !== user.phoneNumber) {
    if (normalizedPhoneNumber) {
      const existingPhoneUser = await User.findOne({ phoneNumber: normalizedPhoneNumber, _id: { $ne: user._id } });
      if (existingPhoneUser) throw new AppError(httpStatus.BAD_REQUEST, "Phone number already in use");
    }
    user.phoneNumber = normalizedPhoneNumber;
  }

  // ---------------------------
  // Basic profile fields
  // ---------------------------
  if (name !== undefined) user.name = name;
  if (language !== undefined) user.language = language;
  if (residentialAddress !== undefined) user.residentialAddress = residentialAddress;
  if (serviceArea !== undefined) user.serviceArea = serviceArea;
  const hasProviderAddressUpdate =
    providerStreetAddress !== undefined ||
    providerCity !== undefined ||
    providerCountry !== undefined ||
    providerPostcode !== undefined;

  if (hasProviderAddressUpdate) {
    if (!user.providerAddress) user.providerAddress = {};
    if (providerStreetAddress !== undefined) {
      user.providerAddress.streetAddress = providerStreetAddress;
    }
    if (providerCity !== undefined) user.providerAddress.city = providerCity;
    if (providerCountry !== undefined) user.providerAddress.country = providerCountry;
    if (providerPostcode !== undefined) user.providerAddress.postcode = providerPostcode;

    const providerAddressLine = [
      user.providerAddress.streetAddress,
      user.providerAddress.city,
      user.providerAddress.country,
      user.providerAddress.postcode,
    ]
      .filter(Boolean)
      .join(", ");

    // residentialAddress = provider ka apna ghar (display ke liye). Ye ab
    // "location"/customer search ko kabhi affect nahi karti — sirf
    // serviceLocationAddress karti hai (neeche).
    if (providerAddressLine && residentialAddress === undefined) {
      user.residentialAddress = providerAddressLine;
    }
  }

  // ---------------------------
  // Service Location / Driveway — YE address customer search (GPS) chalati
  // hai, home address nahi. "Same as home address" ho to home ka postcode
  // hi copy kar lete hain.
  // ---------------------------
  const hasServiceLocationUpdate =
    serviceStreetAddress !== undefined ||
    serviceCity !== undefined ||
    servicePostcode !== undefined ||
    sameAsHomeAddress !== undefined;

  if (hasServiceLocationUpdate) {
    if (!user.serviceLocationAddress) user.serviceLocationAddress = {};

    const useHomeAddress = parseBoolean(sameAsHomeAddress) === true;
    user.serviceLocationAddress.sameAsHomeAddress = useHomeAddress;

    if (useHomeAddress) {
      user.serviceLocationAddress.streetAddress =
        user.providerAddress?.streetAddress || "";
      user.serviceLocationAddress.city = user.providerAddress?.city || "";
      user.serviceLocationAddress.postcode =
        user.providerAddress?.postcode || "";
    } else {
      if (serviceStreetAddress !== undefined) {
        user.serviceLocationAddress.streetAddress = serviceStreetAddress;
      }
      if (serviceCity !== undefined) {
        user.serviceLocationAddress.city = serviceCity;
      }
      if (servicePostcode !== undefined) {
        user.serviceLocationAddress.postcode = servicePostcode;
      }
    }

    const serviceAddressLine = [
      user.serviceLocationAddress.streetAddress,
      user.serviceLocationAddress.city,
      user.serviceLocationAddress.postcode,
    ]
      .filter(Boolean)
      .join(", ");

    if (serviceAddressLine) {
      user.serviceArea = serviceAddressLine;
    }

    // Postcode se GPS coordinates nikal kar location field mein save kar
    // dete hain — is se pehle sirf "Go Online" hone par (live GPS se)
    // location set hoti thi, matlab naye providers jab tak online na
    // jaayein customer ko nazar hi nahi aate thay. Ab address submit
    // karte hi search-eligible ho jaate hain. postcodes.io free hai,
    // koi API key nahi chahiye.
    const postcodeToGeocode = user.serviceLocationAddress.postcode;
    if (postcodeToGeocode) {
      try {
        const cleaned = String(postcodeToGeocode).trim().replace(/\s+/g, "");
        const geoResponse = await fetch(
          `https://api.postcodes.io/postcodes/${encodeURIComponent(cleaned)}`
        );
        if (geoResponse.ok) {
          const geoPayload = await geoResponse.json();
          const result = geoPayload?.result;
          if (result?.latitude && result?.longitude) {
            user.location = {
              type: "Point",
              coordinates: [result.longitude, result.latitude],
            };
          }
        }
      } catch (err) {
        // Geocoding fail ho to bhi address save hona chahiye — provider
        // baad mein "Go Online" karega to live GPS se location aa jayegi.
        console.error("Postcode geocoding failed:", err);
      }
    }
  }
  if (nationalInsuranceNumber !== undefined) user.nationalInsuranceNumber = nationalInsuranceNumber;

  const parsedRightToWorkUK = parseBoolean(rightToWorkUK);
  if (parsedRightToWorkUK !== undefined) {
    user.rightToWorkUK = parsedRightToWorkUK;
    if (parsedRightToWorkUK && !user.rightToWorkConfirmedAt) {
      user.rightToWorkConfirmedAt = new Date();
    }
    if (!parsedRightToWorkUK) {
      user.rightToWorkConfirmedAt = null;
    }
  }

  if (dateOfBirth) {
    const age = calculateAge(dateOfBirth);
    if (age < 18) throw new AppError(httpStatus.BAD_REQUEST, "User must be 18 years or older");
    user.dateOfBirth = new Date(dateOfBirth);
  }

  // ---------------------------
  // Identity verification
  // ---------------------------
  if (documentType !== undefined) user.identityVerification.documentType = documentType;
  "providerAddress.postcode serviceLocationAddress.postcode providerType"
  if (documentNumber !== undefined) {
    user.identityVerification.documentNumber = documentNumber;
    if (!user.identityVerification.documentType) {
      user.identityVerification.documentType = "driving_license";
    }
  }

  // ---------------------------
  // Driveway eligibility
  // ---------------------------
  if (isPrivateProperty !== undefined) user.drivewayEligibility.isPrivateProperty = parseBoolean(isPrivateProperty);
  if (hasPermission !== undefined) user.drivewayEligibility.hasPermission = parseBoolean(hasPermission);
  if (noRoadPayment !== undefined) user.drivewayEligibility.noRoadPayment = parseBoolean(noRoadPayment);
  if (oneCarSpaceOnly !== undefined) user.drivewayEligibility.oneCarSpaceOnly = parseBoolean(oneCarSpaceOnly);
  if (notSharedOrCommunal !== undefined) user.drivewayEligibility.notSharedOrCommunal = parseBoolean(notSharedOrCommunal);
  if (isSafeWorkingArea !== undefined) user.drivewayEligibility.isSafeWorkingArea = parseBoolean(isSafeWorkingArea);
  if (isResidentialAreaSuitable !== undefined) user.drivewayEligibility.isResidentialAreaSuitable = parseBoolean(isResidentialAreaSuitable);

  // ---------------------------
  // Bank details
  // ---------------------------
  if (accountHolderName !== undefined) user.bankDetails.accountHolderName = accountHolderName;
  if (bankAddress !== undefined) user.bankDetails.address = bankAddress;
  if (city !== undefined) user.bankDetails.city = city;
  if (postcode !== undefined) user.bankDetails.postcode = postcode;
  if (bankDateOfBirth) {
    const bankAge = calculateAge(bankDateOfBirth);
    if (bankAge < 18) throw new AppError(httpStatus.BAD_REQUEST, "Bank date of birth must be 18 years or older");
    user.bankDetails.dateOfBirth = new Date(bankDateOfBirth);
  }
  // Account number / sort code profile se seedha nahi badalta —
  // sirf bank verification se (PUT /bank par bhi yehi pabandi hai).
  // Wahi purani value dobara bhejna (form ka hissa) theek hai.
  const digitsOnly = (v) => String(v || "").replace(/\D/g, "");
  if (
    (accountNumber !== undefined &&
      digitsOnly(accountNumber) !== digitsOnly(user.bankDetails.accountNumber)) ||
    (sortCode !== undefined &&
      digitsOnly(sortCode) !== digitsOnly(user.bankDetails.sortCode))
  ) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Bank account details can only be set or changed through the verification process. Please submit a bank verification request."
    );
  }

  // ---------------------------
  // File uploads
  // ---------------------------
  if (req.files?.photo?.[0]) {
    user.photo = await uploadUserFile(req.files.photo[0], "users");
  }

  if (req.files?.idFile?.[0]) {
    user.identityVerification.idFile = await uploadUserFile(
      req.files.idFile[0],
      "users/identity"
    );
  }

  if (req.files?.passportOrDrivingLicenseFile?.[0]) {
    user.identityVerification.passportOrDrivingLicenseFile = await uploadUserFile(
      req.files.passportOrDrivingLicenseFile[0],
      "users/identity"
    );
  }

  const publicLiabilityInsuranceFile = firstUploadedFile(
    req.files,
    providerInsuranceUploadFields,
    isProviderInsuranceUploadField
  );
  if (publicLiabilityInsuranceFile) {
    const uploadedPublicLiabilityInsurance = await uploadProviderDocumentFile(
      publicLiabilityInsuranceFile,
      "users/insurance"
    );
    user.publicLiabilityInsurance = uploadedPublicLiabilityInsurance;
    user.insurance = uploadedPublicLiabilityInsurance;
  }

  const drivewayPhotoFile = firstUploadedFile(
    req.files,
    drivewayPhotoUploadFields,
    isDrivewayPhotoUploadField
  );
  if (drivewayPhotoFile) {
    user.drivewayPhoto = await uploadProviderDocumentFile(
      drivewayPhotoFile,
      "users/driveway"
    );
  }

  // Optional — client ke mutabiq "if required" hi maangi jati hai, koi
  // completion check isay zaroori nahi banata.
  const entrancePhotoFile = firstUploadedFile(
    req.files,
    entrancePhotoUploadFields,
    isEntrancePhotoUploadField
  );
  if (entrancePhotoFile) {
    user.entrancePhoto = await uploadProviderDocumentFile(
      entrancePhotoFile,
      "users/entrance"
    );
  }
  // ---------------------------
  // Completion checks
  // ---------------------------
  const providerAddressLine = [
    user.providerAddress?.streetAddress,
    user.providerAddress?.city,
    user.providerAddress?.country,
    user.providerAddress?.postcode,
  ]
    .filter(Boolean)
    .join(", ");
  const isPersonalCompleted = Boolean(
    user.name &&
    user.email &&
    user.phoneNumber &&
    user.dateOfBirth &&
    (user.residentialAddress || providerAddressLine)
  );
  user.isProfileCompleted = isPersonalCompleted;

  const d = user.drivewayEligibility;
  const hasPublicLiabilityInsurance = Boolean(
    user.publicLiabilityInsurance?.document?.url || user.insurance?.document?.url
  );
  const hasDrivewayPhoto = Boolean(user.drivewayPhoto?.document?.url);
  const isIdentityCompleted = Boolean(
    user.identityVerification.documentType &&
    user.identityVerification.documentNumber &&
    user.identityVerification.passportOrDrivingLicenseFile?.url &&
    hasPublicLiabilityInsurance &&
    hasDrivewayPhoto &&
    d.isPrivateProperty &&
    d.hasPermission &&
    d.noRoadPayment &&
    d.oneCarSpaceOnly &&
    d.notSharedOrCommunal
  );
  user.isIdentityCompleted = isIdentityCompleted;
  if (isIdentityCompleted && !user.identityVerification.submittedAt) {
    user.identityVerification.submittedAt = new Date();
  }

  const isBankCompleted = Boolean(
    user.bankDetails.accountHolderName &&
    user.bankDetails.address &&
    user.bankDetails.city &&
    user.bankDetails.postcode &&
    user.bankDetails.dateOfBirth &&
    user.bankDetails.accountNumber &&
    user.bankDetails.sortCode
  );
  user.isBankCompleted = isBankCompleted;

  const hasProviderVerificationDocuments = Boolean(
    user.role === "provider" &&
      user.isProfileCompleted &&
      user.isBankCompleted &&
      user.photo?.url &&
      user.identityVerification?.documentType &&
      user.identityVerification?.documentNumber &&
      user.identityVerification?.passportOrDrivingLicenseFile?.url &&
      hasPublicLiabilityInsurance &&
      hasDrivewayPhoto
  );

  if (
    hasProviderVerificationDocuments &&
    !["approved", "rejected"].includes(user.adminVerification?.status)
  ) {
    user.adminVerification = {
      ...(user.adminVerification?.toObject?.() || user.adminVerification || {}),
      status: "pending",
      reviewedBy: null,
      reviewedAt: undefined,
      rejectionReason: "",
    };
    user.identityVerification.status = "pending";
    user.identityVerification.submittedAt =
      user.identityVerification.submittedAt || new Date();
    user.isOnline = false;
    user.isBusy = false;
  }

  // ---------------------------
  // Save user and respond
  // ---------------------------
  await user.save();
  const data = await buildProfilePayload(user);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Profile updated successfully",
    data,
  });
});

export const uploadPhoto = catchAsync(async (req, res) => {
  if (!req.files || req.files.length === 0) {
    throw new AppError(httpStatus.BAD_REQUEST, "No file uploaded");
  }

  const user = await User.findById(req.user._id);
  if (!user) throw new AppError(httpStatus.NOT_FOUND, "User not found");
  if (user.photo && fs.existsSync(user.photo)) fs.unlinkSync(user.photo);
  user.photo = req.files[0].path;

  await user.save();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Photo uploaded successfully",
    data: user,
  });
});

export const changePassword = catchAsync(async (req, res) => {
  const { currentPassword, newPassword, confirmPassword } = req.body;

  if (!currentPassword || !newPassword || !confirmPassword) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "All password fields are required"
    );
  }

  if (newPassword !== confirmPassword) {
    throw new AppError(httpStatus.BAD_REQUEST, "Passwords do not match");
  }

  const user = await User.findById(req.user._id).select("+password");
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found");
  }

  const isMatch = await User.isPasswordMatched(
    currentPassword,
    user.password
  );

  if (!isMatch) {
    throw new AppError(
      httpStatus.UNAUTHORIZED,
      "Current password is incorrect"
    );
  }

  user.password = newPassword;
  await user.save();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Password changed successfully",
  });
});

export const updateIdentityInfo = catchAsync(async (req, res) => {
  const {
    documentType, // "passport" | "driving_license"
    drivewayEligibility, // object of booleans
  } = req.body;
  const drivewayEligibility1 = JSON.parse(drivewayEligibility || "{}");

  const user = await User.findById(req.user._id);
  if (!user) throw new AppError(httpStatus.NOT_FOUND, "User not found");

  // ✅ documentType update
  if (documentType) {
    const allowed = ["passport", "driving_license"];
    if (!allowed.includes(documentType)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "documentType must be passport or driving_license"
      );
    }
    user.identityVerification = user.identityVerification || {};
    user.identityVerification.documentType = documentType;
  }

  // ✅ driveway eligibility update
  if (drivewayEligibility && typeof drivewayEligibility === "object") {
    user.drivewayEligibility = user.drivewayEligibility || {};

    const keys = [
      "isPrivateProperty",
      "hasPermission",
      "noRoadPayment",
      "oneCarSpaceOnly",
      "notSharedOrCommunal",
    ];

    keys.forEach((k) => {
      if (drivewayEligibility1[k] !== undefined) {
        user.drivewayEligibility[k] = Boolean(drivewayEligibility1[k]);
      }
    });
  }

  const allDrivewayChecks =
    user.drivewayEligibility?.isPrivateProperty &&
    user.drivewayEligibility?.hasPermission &&
    user.drivewayEligibility?.noRoadPayment &&
    user.drivewayEligibility?.oneCarSpaceOnly &&
    user.drivewayEligibility?.notSharedOrCommunal;

  if (
    user.identityVerification?.documentType &&
    user.identityVerification?.idFile &&
    allDrivewayChecks
  ) {
    user.isIdentityCompleted = true;
    user.identityVerification.status = "pending";
    user.identityVerification.submittedAt = new Date();
  } else {
    user.isIdentityCompleted = false;
  }
    user.identityVerification = user.identityVerification || {};

  // ✅ delete old id file if exists
  if (user.identityVerification.idFile && fs.existsSync(user.identityVerification.idFile)) {
    fs.unlinkSync(user.identityVerification.idFile);
  }

  user.identityVerification.idFile = req.file.path;

  // if they upload file, keep status pending
  if (!user.identityVerification.status) user.identityVerification.status = "pending";
  user.idNumber = idNumber || user.idNumber;

  await user.save();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Identity information updated successfully",
    data: user,
  });
});

export const uploadIdentityIdFile = catchAsync(async (req, res) => {
  if (!req.file) {
    throw new AppError(httpStatus.BAD_REQUEST, "No file uploaded");
  }

  const user = await User.findById(req.user._id);
  if (!user) throw new AppError(httpStatus.NOT_FOUND, "User not found");

  user.identityVerification = user.identityVerification || {};

  if (user.identityVerification.idFile && fs.existsSync(user.identityVerification.idFile)) {
    fs.unlinkSync(user.identityVerification.idFile);
  }

  user.identityVerification.idFile = req.file.path;

  if (!user.identityVerification.status) user.identityVerification.status = "pending";

  await user.save();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "ID uploaded successfully",
    data: user,
  });
});

export const getBankDetails = catchAsync(async (req, res) => {
  const user = await User.findById(req.user._id).select(
    "bankDetails bankAccounts bankVerificationStatus isBankCompleted email phoneNumber role dateOfBirth providerAddress"
  );

  if (!user) throw new AppError(httpStatus.NOT_FOUND, "User not found");
  await ensureBankAccounts(user);

  const latestRequest = await BankChangeRequest.findOne({
    provider: user._id,
  }).sort({ createdAt: -1 });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Bank details fetched successfully",
    data: {
      bankDetails: maskBankDetailsForResponse(user.bankDetails),
      isBankCompleted: user.isBankCompleted,
      bankVerificationStatus: user.bankVerificationStatus || "none",
      accounts: serializeBankAccounts(user),
      defaultBankAccountId: defaultBankAccountId(user),
      verification: bankRequestSummary(latestRequest),
      // Masked SMS/email destinations for the security-code step.
      securityOptions: buildBankSecurityOptions(user),
    },
  });
});

export const updateBankDetails = catchAsync(async (req, res) => {
  const {
    accountHolderName,
    address,
    city,
    postcode,
    dateOfBirth,
    accountNumber,
    sortCode,
  } = req.body;

  const user = await User.findById(req.user._id);
  if (!user) throw new AppError(httpStatus.NOT_FOUND, "User not found");
  await ensureBankAccounts(user);

  // Account number / sort code ab seedha nahi badalta — pehli dafa ho
  // ya tabdeeli, bank verification darkhwast lazmi hai taake koi
  // payout unverified account par na jaye.
  if (accountNumber !== undefined || sortCode !== undefined) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Bank account details can only be set or changed through the verification process. Please submit a bank verification request."
    );
  }

  user.bankDetails = user.bankDetails || {};

  if (accountHolderName !== undefined)
    user.bankDetails.accountHolderName = accountHolderName;

  // Address/DOB har baar dobara nahi maangte — agar provider ne pehle hi
  // apni personal details mein bhar diye hain, wahi reuse kar lete hain.
  if (address !== undefined) {
    user.bankDetails.address = address;
  } else if (!user.bankDetails.address && user.providerAddress?.streetAddress) {
    user.bankDetails.address = user.providerAddress.streetAddress;
  }

  if (city !== undefined) {
    user.bankDetails.city = city;
  } else if (!user.bankDetails.city && user.providerAddress?.city) {
    user.bankDetails.city = user.providerAddress.city;
  }

  if (postcode !== undefined) {
    user.bankDetails.postcode = postcode;
  } else if (!user.bankDetails.postcode && user.providerAddress?.postcode) {
    user.bankDetails.postcode = user.providerAddress.postcode;
  }

  if (dateOfBirth) {
    const dob = new Date(dateOfBirth);
    if (Number.isNaN(dob.getTime())) {
      throw new AppError(httpStatus.BAD_REQUEST, "Invalid dateOfBirth");
    }
    user.bankDetails.dateOfBirth = dob;
  } else if (!user.bankDetails.dateOfBirth && user.dateOfBirth) {
    user.bankDetails.dateOfBirth = user.dateOfBirth;
  }

  if (accountNumber !== undefined) {
    const digits = String(accountNumber).replace(/\D/g, "");
    if (digits.length !== 8) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Enter a valid 8-digit account number"
      );
    }
    user.bankDetails.accountNumber = digits;
  }

  if (sortCode !== undefined) {
    const digits = String(sortCode).replace(/\D/g, "");
    if (digits.length !== 6) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Enter a valid 6-digit sort code"
      );
    }
    user.bankDetails.sortCode = digits;
    user.bankDetails.bankName = identifyBankFromSortCode(digits);
  }

  // Personal fields (holder/address/city/postcode) default verified
  // account par bhi likho, warna agli sync purani values wapas le
  // aayegi. Account number/sort code yahan badalta hi nahi.
  const defaultAccount = defaultVerifiedBankAccount(user);
  if (defaultAccount) {
    defaultAccount.accountHolderName = user.bankDetails.accountHolderName;
    defaultAccount.bankAddress = user.bankDetails.address;
    defaultAccount.city = user.bankDetails.city;
    defaultAccount.postcode = user.bankDetails.postcode;
    syncDefaultBankDetails(user);
  } else {
    const bd = user.bankDetails;
    user.isBankCompleted = Boolean(
      bd.accountHolderName &&
        bd.address &&
        bd.city &&
        bd.postcode &&
        bd.dateOfBirth &&
        bd.accountNumber &&
        bd.sortCode
    );
  }

  const hasPublicLiabilityInsurance = Boolean(
    user.publicLiabilityInsurance?.document?.url || user.insurance?.document?.url
  );
  const hasDrivewayPhoto = Boolean(user.drivewayPhoto?.document?.url);

  const hasProviderVerificationDocuments = Boolean(
    user.role === "provider" &&
      user.isProfileCompleted &&
      user.isBankCompleted &&
      user.photo?.url &&
      user.identityVerification?.documentType &&
      user.identityVerification?.documentNumber &&
      user.identityVerification?.passportOrDrivingLicenseFile?.url &&
      hasPublicLiabilityInsurance &&
      hasDrivewayPhoto
  );

  if (
    hasProviderVerificationDocuments &&
    !["approved", "rejected"].includes(user.adminVerification?.status)
  ) {
    user.adminVerification = {
      ...(user.adminVerification?.toObject?.() || user.adminVerification || {}),
      status: "pending",
      reviewedBy: null,
      reviewedAt: undefined,
      rejectionReason: "",
    };
    user.identityVerification.status = "pending";
    user.identityVerification.submittedAt =
      user.identityVerification.submittedAt || new Date();
    user.isOnline = false;
    user.isBusy = false;
  }

  await user.save();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Bank details updated successfully",
    data: {
      bankDetails: maskBankDetailsForResponse(user.bankDetails),
      isBankCompleted: user.isBankCompleted,
    },
  });
});

export const getUserActivity = catchAsync(async (req, res) => {
  const userId = req.user._id;

  const bookings = await Booking.find({ user: userId })
    .populate(
      "provider",
      "_id name email role photo phoneNumber location providerAddress residentialAddress serviceArea"
    )
    .populate("service", "_id title price serviceType carSize carName carModel")
    .populate("vehicle", "registrationNo make model year size image isDefault")
    .sort({ createdAt: -1 })
    .lean();

  const bookingIds = bookings.map((booking) => booking._id);
  const providerIds = [
    ...new Set(
      bookings
        .map((booking) => booking.provider?._id?.toString())
        .filter(Boolean)
    ),
  ];

  const [bookingRatings, providerRatingStats] = await Promise.all([
    Rating.find({ booking: { $in: bookingIds }, user: userId })
      .select("booking rating review createdAt")
      .lean(),
    Rating.aggregate([
      {
        $match: {
          provider: {
            $in: providerIds.map((id) => new mongoose.Types.ObjectId(id)),
          },
        },
      },
      {
        $group: {
          _id: "$provider",
          averageRating: { $avg: "$rating" },
          totalRatings: { $sum: 1 },
        },
      },
    ]),
  ]);

  const ratingsByBookingId = new Map(
    bookingRatings.map((rating) => [
      rating.booking.toString(),
      {
        rating: rating.rating,
        review: rating.review || "",
        createdAt: rating.createdAt,
      },
    ])
  );

  const ratingsByProviderId = new Map(
    providerRatingStats.map((stat) => [
      stat._id.toString(),
      {
        averageRating: Number((stat.averageRating || 0).toFixed(1)),
        totalRatings: stat.totalRatings || 0,
      },
    ])
  );

  const decorateBooking = (booking) => {
    const rating = ratingsByBookingId.get(booking._id.toString()) || null;
    const providerId = booking.provider?._id?.toString();
    const providerRating = providerId
      ? ratingsByProviderId.get(providerId) || {
          averageRating: 0,
          totalRatings: 0,
        }
      : { averageRating: 0, totalRatings: 0 };

    return {
      ...booking,
      isRated: Boolean(rating) || Boolean(booking.isRated),
      userRating: rating,
      provider: booking.provider
        ? {
            ...booking.provider,
            averageRating: providerRating.averageRating,
            totalRatings: providerRating.totalRatings,
          }
        : booking.provider,
    };
  };

  const decoratedBookings = bookings.map(decorateBooking);
  const activeStatuses = new Set(["pending", "accepted", "arrived", "ongoing"]);
  const ongoingBooking =
    decoratedBookings.find((booking) => activeStatuses.has(booking.status)) ||
    null;
  const getBookingActivityTime = (booking) => {
    const value =
      booking.completedAt || booking.updatedAt || booking.bookingDate || booking.createdAt;
    const time = value ? new Date(value).getTime() : 0;
    return Number.isNaN(time) ? 0 : time;
  };
  const recentBookings = decoratedBookings.slice(0, 10);
  const washHistory = decoratedBookings
    .filter((booking) => booking.status?.toLowerCase?.() === "completed")
    .sort((a, b) => getBookingActivityTime(b) - getBookingActivityTime(a));

  const providerHistory = new Map();
  decoratedBookings.forEach((booking) => {
    const provider = booking.provider;
    if (!provider?._id) return;

    const providerId = provider._id.toString();
    const providerRating = ratingsByProviderId.get(providerId) || {
      averageRating: 0,
      totalRatings: 0,
    };

    const current = providerHistory.get(providerId) || {
      _id: provider._id,
      name: provider.name,
      email: provider.email,
      role: provider.role,
      photo: provider.photo,
      phoneNumber: provider.phoneNumber,
      averageRating: providerRating.averageRating,
      totalRatings: providerRating.totalRatings,
      totalBookings: 0,
      lastBooking: null,
      ongoingBooking: null,
      recentBookings: [],
    };

    current.totalBookings += 1;
    if (!current.lastBooking) current.lastBooking = booking;
    if (!current.ongoingBooking && activeStatuses.has(booking.status)) {
      current.ongoingBooking = booking;
    }
    if (current.recentBookings.length < 3) {
      current.recentBookings.push(booking);
    }

    providerHistory.set(providerId, current);
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "User activity fetched successfully",
    data: {
      ongoingBooking,
      recentBookings,
      washHistory,
      providers: Array.from(providerHistory.values()),
      totalBookings: bookings.length,
      totalCompletedWashes: washHistory.length,
    },
  });
});
/**
 * Save / refresh the device's FCM push token.
 * Body: { token: string, platform: 'android' | 'ios' | 'web' }
 * Called by the app on login and on token refresh.
 */
export const saveFcmToken = catchAsync(async (req, res) => {
  const { token, platform } = req.body || {};

  if (!token || typeof token !== "string" || token.trim().length < 10) {
    throw new AppError(httpStatus.BAD_REQUEST, "A valid FCM token is required");
  }

  const cleanPlatform = ["android", "ios", "web"].includes(platform)
    ? platform
    : "android";

  // Remove any existing entry for this token, then push a fresh one.
  await User.updateOne(
    { _id: req.user._id },
    { $pull: { fcmTokens: { token: token.trim() } } }
  );
  await User.updateOne(
    { _id: req.user._id },
    {
      $push: {
        fcmTokens: {
          token: token.trim(),
          platform: cleanPlatform,
          updatedAt: new Date(),
        },
      },
    }
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Push token saved",
    data: null,
  });
});

/** Remove an FCM token (call on logout). Body: { token: string } */
export const removeFcmToken = catchAsync(async (req, res) => {
  const { token } = req.body || {};
  if (token) {
    await User.updateOne(
      { _id: req.user._id },
      { $pull: { fcmTokens: { token: token.toString().trim() } } }
    );
  }
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Push token removed",
    data: null,
  });
});

/**
 * GET /user/training/modules
 * Customer Academy — sirf customer audience ki active videos, order me.
 * (Provider Academy is se alag hai: /washer/training/modules.)
 */
export const getCustomerTrainingModules = catchAsync(async (req, res) => {
  const modules = await TrainingModule.find({
    isActive: true,
    audience: "customer",
  })
    .sort({ order: 1 })
    .lean();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Customer training modules fetched",
    data: modules,
  });
});

// ─── Bank Verification (change / first-time requests) ─────────────────────
// Provider bank details sirf verification ke baad active hoti hain:
// darkhwast -> admin review -> (Stripe Connect ho to) Stripe check ->
// approved. Tab tak purani verified details hi chalti hain.

const bankRequestSummary = (r) => {
  if (!r) return null;
  const nd = r.newDetails || {};
  return {
    id: r._id,
    type: r.type,
    status: r.status,
    rejectionReason: r.rejectionReason || "",
    bankName: nd.bankName || "",
    accountHolderName: nd.accountHolderName || "",
    accountNumberMasked: nd.accountNumber
      ? `•••• ${String(nd.accountNumber).slice(-4)}`
      : "",
    sortCodeMasked: nd.sortCode
      ? `••-••-${String(nd.sortCode).slice(-2)}`
      : "",
    // Provider ki apni pending darkhwast hai — board par sort code
    // poora (12-34-56) dikhta hai, account number masked hi rehta hai.
    sortCode: (() => {
      const digits = String(nd.sortCode || "").replace(/\D/g, "");
      return digits.length === 6
        ? `${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4)}`
        : "";
    })(),
    createdAt: r.createdAt,
    reviewedAt: r.reviewedAt || null,
  };
};

export const submitBankChangeRequest = catchAsync(async (req, res) => {
  const user = await User.findById(req.user._id).select("+password");
  if (!user) throw new AppError(httpStatus.NOT_FOUND, "User not found");
  if (user.role !== "provider") {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Only providers can submit bank details"
    );
  }

  const {
    accountHolderName,
    address,
    city,
    postcode,
    dateOfBirth,
    accountNumber,
    sortCode,
    bankName,
    currentPassword,
    last4,
    securityToken,
  } = req.body || {};

  await ensureBankAccounts(user);

  // Multi-bank me 'add' wali pending darkhwast ke saath legacy
  // change/initial chal sakti hai; ek waqt me ek hi legacy pending.
  const existingPending = await BankChangeRequest.findOne({
    provider: user._id,
    status: "pending",
    type: { $in: ["initial", "change"] },
  });
  if (existingPending) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "You already have a bank verification request pending. Please wait for it to be reviewed."
    );
  }

  const currentDefault = defaultVerifiedBankAccount(user);
  const isInitial = !currentDefault;

  // Tabdeeli par: mojooda account ki akhri 4 digits + security
  // verification (SMS/email code se mila token) — baghair in ke
  // darkhwast aage nahi barhti. Purani app password bhejti hai, woh
  // rasta bhi chalta rehta hai taake purana version na toote.
  if (!isInitial) {
    const expectedLast4 = String(currentDefault.accountNumber).slice(-4);
    if (!last4 || String(last4).replace(/\D/g, "") !== expectedLast4) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "The last four digits do not match your current bank account."
      );
    }
    if (securityToken) {
      verifyBankSecurityToken(securityToken, user._id);
    } else if (currentPassword) {
      const matched = await User.isPasswordMatched(
        currentPassword,
        user.password
      );
      if (!matched) {
        throw new AppError(
          httpStatus.UNAUTHORIZED,
          "Your password is incorrect."
        );
      }
    } else {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Please complete security verification"
      );
    }
  }

  const accountDigits = String(accountNumber || "").replace(/\D/g, "");
  if (accountDigits.length !== 8) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Enter a valid 8-digit account number"
    );
  }
  const sortDigits = String(sortCode || "").replace(/\D/g, "");
  if (sortDigits.length !== 6) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Enter a valid 6-digit sort code"
    );
  }
  if (!accountHolderName || !String(accountHolderName).trim()) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Enter the account holder name"
    );
  }

  // Bank statement lazmi hai — admin isi se details ki tasdeeq karta hai.
  if (!req.file) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Please attach your bank statement for verification."
    );
  }
  const statement = await uploadUserFile(req.file, "bank-statements");

  let dob = null;
  if (dateOfBirth) {
    dob = new Date(dateOfBirth);
    if (Number.isNaN(dob.getTime())) {
      throw new AppError(httpStatus.BAD_REQUEST, "Invalid dateOfBirth");
    }
  }

  // Duplicate (rejected ke ilawa) account dobara pending nahi banta.
  const duplicate = (user.bankAccounts || []).find(
    (a) =>
      a.status !== "rejected" &&
      a.accountNumber === accountDigits &&
      a.sortCode === sortDigits
  );
  if (duplicate) {
    throw new AppError(
      httpStatus.CONFLICT,
      "This bank account has already been added."
    );
  }

  const request = await BankChangeRequest.create({
    provider: user._id,
    type: isInitial ? "initial" : "change",
    newDetails: {
      accountHolderName: String(accountHolderName).trim(),
      address:
        address || user.providerAddress?.streetAddress || "",
      city: city || user.providerAddress?.city || "",
      postcode: postcode || user.providerAddress?.postcode || "",
      dateOfBirth: dob || user.dateOfBirth || null,
      accountNumber: accountDigits,
      sortCode: sortDigits,
      // Provider ne bank ka naam khud chuna ho to wohi, warna sort
      // code se pehchana hua naam.
      bankName:
        bankName && String(bankName).trim()
          ? String(bankName).trim().slice(0, 100)
          : identifyBankFromSortCode(sortDigits),
    },
    statementUrl: statement.url,
    statementPublicId: statement.public_id,
    status: "pending",
  });

  // Multi-bank: pending account bhi banta hai, request se linked.
  user.bankAccounts.push({
    bankName: request.newDetails.bankName,
    accountHolderName: request.newDetails.accountHolderName,
    accountNumber: accountDigits,
    sortCode: sortDigits,
    bankAddress: request.newDetails.address,
    city: request.newDetails.city,
    postcode: request.newDetails.postcode,
    statement: { public_id: statement.public_id, url: statement.url },
    status: "pending",
    rejectionReason: "",
    isDefault: false,
    stripeExternalAccountId: "",
    bankChangeRequestId: request._id,
    verifiedAt: null,
  });
  const pendingAccount = user.bankAccounts[user.bankAccounts.length - 1];
  request.bankAccountId = pendingAccount._id;
  await request.save();
  syncDefaultBankDetails(user);
  await user.save();

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message:
      "Bank details submitted for verification. You will be notified once they are reviewed.",
    data: {
      ...bankRequestSummary(request),
      account: serializeBankAccount(pendingAccount),
    },
  });
});

export const getBankChangeStatus = catchAsync(async (req, res) => {
  const user = await User.findById(req.user._id).select("isBankCompleted");
  if (!user) throw new AppError(httpStatus.NOT_FOUND, "User not found");

  const latest = await BankChangeRequest.findOne({
    provider: user._id,
  }).sort({ createdAt: -1 });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Bank verification status fetched",
    data: {
      isBankCompleted: user.isBankCompleted,
      request: bankRequestSummary(latest),
    },
  });
});

// ─── Multi-bank accounts ─────────────────────────────────────────────
// GET    /user/bank/accounts
// POST   /user/bank/accounts            (multipart, securityToken lazmi)
// DELETE /user/bank/accounts/:id        ({ securityToken } lazmi)
// PATCH  /user/bank/accounts/:id/default (sirf verified)

const bankAccountsPayload = (user) => ({
  accounts: serializeBankAccounts(user),
  defaultBankAccountId: defaultBankAccountId(user),
});

const loadProviderForBankAccounts = async (req) => {
  const user = await User.findById(req.user._id);
  if (!user) throw new AppError(httpStatus.NOT_FOUND, "User not found");
  if (user.role !== "provider") {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Only providers can manage bank accounts"
    );
  }
  await ensureBankAccounts(user);
  return user;
};

export const getBankAccounts = catchAsync(async (req, res) => {
  const user = await User.findById(req.user._id);
  if (!user) throw new AppError(httpStatus.NOT_FOUND, "User not found");
  await ensureBankAccounts(user);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Bank accounts fetched successfully",
    data: bankAccountsPayload(user),
  });
});

export const addBankAccount = catchAsync(async (req, res) => {
  const user = await loadProviderForBankAccounts(req);
  const {
    bankName,
    accountHolderName,
    accountNumber,
    sortCode,
    bankAddress,
    address,
    city,
    postcode,
    securityToken,
  } = req.body || {};

  // Naya account jorna bhi sensitive hai — security code ka token
  // lazmi, pehla account ho tab bhi.
  verifyBankSecurityToken(securityToken, user._id);

  const accountDigits = String(accountNumber || "").replace(/\D/g, "");
  if (accountDigits.length !== 8) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Enter a valid 8-digit account number"
    );
  }
  const sortDigits = String(sortCode || "").replace(/\D/g, "");
  if (sortDigits.length !== 6) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Enter a valid 6-digit sort code"
    );
  }
  if (!accountHolderName || !String(accountHolderName).trim()) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Enter the account holder name"
    );
  }
  if (!req.file) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Please attach your bank statement for verification."
    );
  }

  const activeAccounts = (user.bankAccounts || []).filter(
    (a) => a.status !== "rejected"
  );
  if (activeAccounts.length >= MAX_BANK_ACCOUNTS) {
    throw new AppError(
      httpStatus.CONFLICT,
      `You can add up to ${MAX_BANK_ACCOUNTS} bank accounts.`
    );
  }
  const duplicate = activeAccounts.find(
    (a) => a.accountNumber === accountDigits && a.sortCode === sortDigits
  );
  if (duplicate) {
    throw new AppError(
      httpStatus.CONFLICT,
      "This bank account has already been added."
    );
  }

  const resolvedBankName =
    bankName && String(bankName).trim()
      ? String(bankName).trim().slice(0, 100)
      : identifyBankFromSortCode(sortDigits);
  const resolvedAddress =
    bankAddress || address || user.providerAddress?.streetAddress || "";
  const resolvedCity = city || user.providerAddress?.city || "";
  const resolvedPostcode = postcode || user.providerAddress?.postcode || "";

  const statement = await uploadUserFile(req.file, "bank-statements");

  const request = await BankChangeRequest.create({
    provider: user._id,
    type: "add",
    newDetails: {
      accountHolderName: String(accountHolderName).trim(),
      address: resolvedAddress,
      city: resolvedCity,
      postcode: resolvedPostcode,
      dateOfBirth: user.dateOfBirth || null,
      accountNumber: accountDigits,
      sortCode: sortDigits,
      bankName: resolvedBankName,
    },
    statementUrl: statement.url,
    statementPublicId: statement.public_id,
    status: "pending",
  });

  user.bankAccounts.push({
    bankName: resolvedBankName,
    accountHolderName: String(accountHolderName).trim(),
    accountNumber: accountDigits,
    sortCode: sortDigits,
    bankAddress: resolvedAddress,
    city: resolvedCity,
    postcode: resolvedPostcode,
    statement: { public_id: statement.public_id, url: statement.url },
    status: "pending",
    rejectionReason: "",
    isDefault: false,
    stripeExternalAccountId: "",
    bankChangeRequestId: request._id,
    verifiedAt: null,
  });
  const account = user.bankAccounts[user.bankAccounts.length - 1];
  request.bankAccountId = account._id;
  await request.save();
  syncDefaultBankDetails(user);
  await user.save();

  await recordActivity({
    req,
    action: "bank_account.add_requested",
    entityType: "BankChangeRequest",
    entityId: request._id,
    metadata: {
      bankAccountId: account._id.toString(),
      bankName: resolvedBankName,
      accountNumberMasked: serializeBankAccount(account).accountNumberMasked,
    },
  });

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message:
      "Bank account submitted for verification. You will be notified once it is reviewed.",
    data: serializeBankAccount(account),
  });
});

export const deleteBankAccount = catchAsync(async (req, res) => {
  const user = await loadProviderForBankAccounts(req);
  const { securityToken } = req.body || {};
  verifyBankSecurityToken(securityToken, user._id);

  const account = (user.bankAccounts || []).find(
    (a) => String(a._id) === String(req.params.id)
  );
  if (!account) {
    throw new AppError(httpStatus.NOT_FOUND, "Bank account not found");
  }

  // Is account par payout chal raha ho to delete nahi — paisa kahan
  // gaya, is ka record account ke baghair adhoora reh jayega.
  const activePayout = await Payout.findOne({
    provider: user._id,
    bankAccountId: account._id,
    status: { $in: ["pending", "processing"] },
  }).select("_id");
  if (activePayout) {
    throw new AppError(
      httpStatus.CONFLICT,
      "This bank account has a payout in progress and cannot be deleted yet."
    );
  }

  const wasDefault = Boolean(account.isDefault);
  const masked = serializeBankAccount(account);

  // Linked pending darkhwast cancel — admin queue se hat jayegi.
  await BankChangeRequest.updateMany(
    {
      provider: user._id,
      status: "pending",
      $or: [
        { bankAccountId: account._id },
        ...(account.bankChangeRequestId
          ? [{ _id: account.bankChangeRequestId }]
          : []),
      ],
    },
    { $set: { status: "cancelled", reviewedAt: new Date() } }
  );

  user.bankAccounts.pull(account._id);

  // Default gaya to sab se purana doosra verified default banega.
  if (wasDefault) {
    const oldestVerified = (user.bankAccounts || [])
      .filter((a) => a.status === "verified")
      .sort(
        (a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0)
      )[0];
    if (oldestVerified) oldestVerified.isDefault = true;
  }
  syncDefaultBankDetails(user);
  await user.save();

  await recordActivity({
    req,
    action: "bank_account.deleted",
    entityType: "User",
    entityId: user._id,
    metadata: {
      bankAccountId: String(req.params.id),
      bankName: masked.bankName,
      accountNumberMasked: masked.accountNumberMasked,
      wasDefault,
    },
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Bank account deleted successfully",
    data: bankAccountsPayload(user),
  });
});

export const setDefaultBankAccount = catchAsync(async (req, res) => {
  const user = await loadProviderForBankAccounts(req);

  const account = (user.bankAccounts || []).find(
    (a) => String(a._id) === String(req.params.id)
  );
  if (!account) {
    throw new AppError(httpStatus.NOT_FOUND, "Bank account not found");
  }
  if (account.status !== "verified") {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Only a verified bank account can be set as default."
    );
  }

  for (const entry of user.bankAccounts) {
    entry.isDefault = String(entry._id) === String(account._id);
  }
  syncDefaultBankDetails(user);
  await user.save();

  await recordActivity({
    req,
    action: "bank_account.default_changed",
    entityType: "User",
    entityId: user._id,
    metadata: {
      bankAccountId: account._id.toString(),
      bankName: account.bankName || "",
      accountNumberMasked: serializeBankAccount(account).accountNumberMasked,
    },
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Default bank account updated successfully",
    data: bankAccountsPayload(user),
  });
});
