import httpStatus from "http-status";
import mongoose from "mongoose";
import AppError from "../errors/AppError.js";
import { Booking } from "../model/booking.model.js";
import {
  applyCommissionSnapshot,
  bookingNetAmount,
  computeProviderBalances,
  getUnpaidBookingEarnings,
} from "../utils/money.util.js";
import { attemptPayoutTransfer } from "../utils/payout.util.js";
import {
  bankSnapshotForPayout,
  defaultVerifiedBankAccount,
  ensureBankAccounts,
  maskBankAccountNumber,
  maskBankSortCode,
} from "../utils/bankAccounts.util.js";
import { Refund } from "../model/refund.model.js";
import { EarningAdjustment } from "../model/earningAdjustment.model.js";
import { renderStatementPdf } from "../utils/earningsStatementPdf.util.js";
import { getServiceAreaState, coverageForPostcode, providerPostcodeOf, isProviderCovered } from "../utils/serviceArea.util.js";
import Stripe from "stripe";
import { paymentInfo } from "../model/payment.model.js";
import { Rating } from "../model/rating.model.js";
import { Service } from "../model/service.model.js";
import { User } from "../model/user.model.js";
import ProviderAcceptance from "../model/providerAcceptance.model.js";
import { TrainingModule } from "../model/trainingModule.model.js";
import { Notification } from "../model/notification.model.js";
import { WashHistory } from "../model/WashHistory.model.js";
import { PlatformSetting } from "../model/platformSetting.model.js";
import { Payout } from "../model/payout.model.js";
import { sendEmail } from "../utils/sendEmail.js";
import { broadcast, emitToUser } from "../socket/socket.js";
import { recordActivity } from "../utils/activityLog.util.js";
import { notifyUser } from "../utils/fcm.util.js";
import {
  LATER_DEFAULT_DURATION_MIN,
  applyLaterAcceptance,
  computeSlotsForDate,
  isWithinScheduleLondon,
  londonDayRangeUtc,
  refundLaterBookingInFull,
  scheduleForDate,
  serviceDurationMin,
} from "../utils/laterBooking.util.js";
import {
  isProviderAvailableNow,
  normalizeAvailability,
} from "../utils/availability.util.js";
import { syncProviderCompletedJobs } from "../utils/completedJobs.util.js";
import catchAsync from "../utils/catch.Async.js";
import {
  ensureProviderServices,
  toPlainServices,
} from "../utils/defaultServices.util.js";
import {
  providerBusyStatuses,
  refreshProviderBusyState,
} from "../utils/providerBusy.util.js";
import sendResponse from "../utils/sendResponse.js";
import {
  captureAuthorisation,
  dismissSearchPopup,
  expireSearchRoundIfNeeded,
  findEligibleProviders,
  isSearchBooking,
  providerSummary,
} from "../utils/searchBooking.util.js";

const WASHER_POLICY_VERSION = "2026-06-03";

/**
 * Render (aur aksar reverse proxies) ke peeche req.ip proxy ka IP deta hai,
 * asal client ka nahi. X-Forwarded-For header mein asal IP hota hai (jo
 * multiple proxies ho to comma se separated list ka pehla wala).
 */
const getRequestIp = (req) => {
  const forwarded = req.headers["x-forwarded-for"];
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  return req.socket?.remoteAddress || req.ip || "";
};

const approximateLocation = (location) => {
  const coordinates = location?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) return location;

  const round = (value) => Math.round(Number(value) * 1000) / 1000;
  return {
    type: location.type || "Point",
    coordinates: [round(coordinates[0]), round(coordinates[1])],
  };
};

const hasAcceptedWasherPolicies = (washer) =>
  Boolean(
    washer?.policyAcceptance?.safetyGuidelinesAccepted &&
      washer?.policyAcceptance?.washerAgreementAccepted
  );

const assertWasherPoliciesAccepted = (washer) => {
  if (!hasAcceptedWasherPolicies(washer)) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Please accept the Owvo Safety Guidelines and Washer Agreement before continuing."
    );
  }
};

const assertWasherAdminApproved = (washer) => {
  if (washer?.adminVerification?.status !== "approved") {
    const status = washer?.adminVerification?.status || "not_submitted";
    const message =
      status === "pending"
        ? "Your documents are currently under review. You can go online once OWVO verification is complete."
        : status === "rejected"
          ? "Your OWVO provider verification was not approved. Please update your documents or contact support."
          : "Please complete your OWVO provider verification documents. You can go online once admin approval is complete.";

    throw new AppError(
      httpStatus.FORBIDDEN,
      message
    );
  }

  if (["suspended", "banned"].includes(washer?.enforcement?.status)) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Your OWVO provider account is restricted. Please contact support."
    );
  }
};

const toWasherSocketPayload = (washer) => ({
  _id: washer._id.toString(),
  name: washer.name,
  photo: washer.photo,
  phoneNumber: washer.phoneNumber,
  location: washer.location,
  latitude: washer.location?.coordinates?.[1],
  longitude: washer.location?.coordinates?.[0],
});

const toServiceSocketPayload = (service) => {
  if (!service) return null;
  return {
    _id: service._id?.toString(),
    title: service.title,
    price: service.price,
    serviceType: service.serviceType,
    carSize: service.carSize,
    carName: service.carName,
    carModel: service.carModel,
  };
};

const toVehicleSocketPayload = (booking) => {
  const vehicle = booking.vehicle;
  if (
    vehicle &&
    typeof vehicle === "object" &&
    (vehicle.registrationNo || vehicle.make || vehicle.model || vehicle.size)
  ) {
    return {
      _id: vehicle._id?.toString(),
      registrationNo: vehicle.registrationNo,
      make: vehicle.make,
      model: vehicle.model,
      year: vehicle.year,
      size: vehicle.size,
      image: vehicle.image,
    };
  }

  if (booking.vehicleSnapshot) {
    return {
      _id: booking.vehicle?.toString?.(),
      ...booking.vehicleSnapshot,
    };
  }

  return null;
};

const toCustomerSocketPayload = (customer) => {
  if (!customer) return null;

  return {
    _id: customer._id?.toString(),
    name: customer.name,
    email: customer.email,
    phoneNumber: customer.phoneNumber,
    phone: customer.phoneNumber,
    photo: customer.photo,
    location: customer.location,
    residentialAddress: customer.residentialAddress,
    providerAddress: customer.providerAddress,
    averageRating: customer.customerRatingAverage || 0,
    totalRatings: customer.customerRatingCount || 0,
  };
};

export const getAllWashers = catchAsync(async (req, res) => {
  const washers = await User.find({ role: "provider" }).select(
    "_id name photo isOnline isBusy dailyWashLimit location preferredServices customerRatingAverage customerRatingCount"
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Washers retrieved successfully",
    data: washers,
  });
});

export const getWasherStatus = catchAsync(async (req, res) => {
  const washer = await User.findById(req.user._id).select(
    "dailyWashLimit isOnline isBusy availability location policyAcceptance"
  );

  if (!washer) {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Washer status fetched",
    data: washer,
  });
});

export const getWasherPolicyStatus = catchAsync(async (req, res) => {
  const washer = await User.findById(req.user._id).select(
    "role policyAcceptance"
  );

  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Washer policy status fetched",
    data: {
      policyAcceptance: washer.policyAcceptance,
      allAccepted: hasAcceptedWasherPolicies(washer),
    },
  });
});

export const acceptWasherPolicies = catchAsync(async (req, res) => {
  const washer = await User.findById(req.user._id);

  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  const {
    safetyGuidelinesAccepted,
    washerAgreementAccepted,
    termsConditionsAccepted,
    privacyPolicyAccepted,
    marketplaceRulesAccepted,
    independentContractorAgreementAccepted,
    device,
    appVersion,
  } = req.body || {};
  const now = new Date();
  const ipAddress = getRequestIp(req);

  washer.policyAcceptance = washer.policyAcceptance || {};
  washer.policyAcceptance.version = WASHER_POLICY_VERSION;

  // Har flag: request body mein jo naam aata hai, policyAcceptance mein
  // jo field set hoti hai, aur audit log mein jo "type" jata hai.
  const flagMap = [
    { input: safetyGuidelinesAccepted, field: "safetyGuidelines", type: "safety_guidelines" },
    { input: washerAgreementAccepted, field: "washerAgreement", type: "washer_agreement" },
    { input: termsConditionsAccepted, field: "termsConditions", type: "terms_conditions" },
    { input: privacyPolicyAccepted, field: "privacyPolicy", type: "privacy_policy" },
    { input: marketplaceRulesAccepted, field: "marketplaceRules", type: "marketplace_rules" },
    {
      input: independentContractorAgreementAccepted,
      field: "independentContractorAgreement",
      type: "independent_contractor_agreement",
    },
  ];

  // Har acceptance ka ek alag audit record banate hain, taake purani
  // history bhi mehfooz rahe (sirf abhi ka status nahi).
  const auditEntries = [];

  for (const { input, field, type } of flagMap) {
    if (input !== true) continue;

    washer.policyAcceptance[`${field}Accepted`] = true;
    washer.policyAcceptance[`${field}AcceptedAt`] = now;
    auditEntries.push({
      provider: washer._id,
      type,
      version: WASHER_POLICY_VERSION,
      acceptedAt: now,
      device: device || "",
      appVersion: appVersion || "",
      ipAddress,
    });
  }

  await washer.save();

  if (auditEntries.length > 0) {
    // Audit trail save na ho paye to bhi acceptance khud fail nahi honi
    // chahiye — is liye alag try/catch mein rakha hai.
    try {
      await ProviderAcceptance.insertMany(auditEntries);
    } catch (err) {
      console.error("Failed to write acceptance audit log:", err);
    }
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Washer policies updated",
    data: {
      policyAcceptance: washer.policyAcceptance,
      allAccepted: hasAcceptedWasherPolicies(washer),
    },
  });
});

/**
 * POST /washers/training/complete
 * Body: { moduleId, percentWatched, device, appVersion }
 * Provider Academy mein ek module poora dekhne par Flutter isay call
 * karta hai (TrainingProgressService.syncToServer).
 */
export const submitTrainingCompletion = catchAsync(async (req, res) => {
  if (req.user?.role !== "provider") {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Only providers can submit training completion"
    );
  }

  const { moduleId, percentWatched, device, appVersion } = req.body || {};

  if (!moduleId || typeof moduleId !== "string") {
    throw new AppError(httpStatus.BAD_REQUEST, "moduleId is required");
  }

  // Module ka ABHI ka trainingVersion save kar dete hain — agar admin
  // baad mein content significantly badal kar version bump kare, ye
  // record hamesha bataega "provider ne kis version ke tahat complete
  // kiya tha".
  const module = await TrainingModule.findById(moduleId).select(
    "trainingVersion"
  );

  const record = await ProviderAcceptance.create({
    provider: req.user._id,
    type: "training_module",
    moduleId,
    percentWatched:
      typeof percentWatched === "number" ? percentWatched : 100,
    version: module?.trainingVersion || "",
    acceptedAt: new Date(),
    device: device || "",
    appVersion: appVersion || "",
    ipAddress: getRequestIp(req),
  });

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Training completion recorded",
    data: record,
  });
});

export const getWasherAvailability = catchAsync(async (req, res) => {
  const washer = await User.findById(req.user._id).select("availability role");

  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Availability fetched successfully",
    data: washer.availability || normalizeAvailability(),
  });
});

export const updateWasherAvailability = catchAsync(async (req, res) => {
  const washer = await User.findById(req.user._id);

  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  washer.availability = normalizeAvailability(req.body);

  if (washer.isOnline && !isProviderAvailableNow(washer)) {
    washer.isOnline = false;
  }

  await washer.save();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Availability updated successfully",
    data: washer.availability,
  });
});

export const goOnline = catchAsync(async (req, res) => {
  const washer = await User.findById(req.user._id);

  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  assertWasherPoliciesAccepted(washer);
  assertWasherAdminApproved(washer);

  if (!isProviderAvailableNow(washer)) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You are outside your saved availability. Set 24/7 active or update today's hours."
    );
  }

  if (washer.dailyWashLimit <= 0) {
    throw new AppError(httpStatus.BAD_REQUEST, "Daily wash limit completed");
  }

  await refreshProviderBusyState(washer);
  washer.isOnline = true;
  await washer.save();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Washer is online",
  });
});

export const goOffline = catchAsync(async (req, res) => {
  const washer = await User.findById(req.user._id);

  if (!washer) {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  washer.isOnline = false;
  washer.isBusy = false;
  await washer.save();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Washer is offline",
  });
});

export const acceptBooking = catchAsync(async (req, res) => {
  const washer = await User.findById(req.user._id);
  const { status, cancellationReason } = req.body || {};
  const normalizedCancellationReason =
    typeof cancellationReason === "string"
      ? cancellationReason.trim().slice(0, 280)
      : "";
  const providerCancellationMessage = normalizedCancellationReason
    ? `Your booking has been cancelled by the provider. Reason: ${normalizedCancellationReason}`
    : "Your booking has been cancelled by the provider.";

  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  assertWasherPoliciesAccepted(washer);
  assertWasherAdminApproved(washer);

  // Service Areas: provider booking tabhi accept kar sakta hai jab us ke
  // wash address ka postcode kisi ACTIVE area me ho.
  if (status === "accepted" && !(await isProviderCovered(washer))) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Bookings aren't open in your area yet. Your wash address postcode is not in an active service area."
    );
  }

  const statusMessages = {
    accepted: "Your booking has been accepted!",
    ongoing: "Your car wash has started!",
    completed: "Your car wash is complete! Please rate your experience.",
    cancelled: providerCancellationMessage,
    arrived: "The User has arrived at your location.",
  };

  if (!statusMessages[status]) {
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid booking status");
  }

  const booking = await Booking.findById(req.params.bookingId)
    .populate(
      "user",
      "_id name email phoneNumber photo location residentialAddress providerAddress customerRatingAverage customerRatingCount"
    )
    .populate("service", "_id title price serviceType durationMinutes carSize carName carModel")
    .populate("vehicle", "registrationNo make model year size image isDefault");

  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, "Booking not found");
  }

  // ── Uber-style searching booking: pehla accept jeet-ta hai ──────────
  // Provider abhi null hai, is liye aam provider-match wala check yahan
  // nahi lagta. Accept ATOMIC hai: sirf wohi provider jeetega jis ki
  // update pehle lage aur round abhi zinda ho; baaqi sab ko saaf
  // "no longer available" milega. Jeet par card hold capture / wallet
  // debit usi lamhe hota hai.
  if (isSearchBooking(booking) || !booking.provider) {
    if (status !== "accepted") {
      throw new AppError(
        httpStatus.CONFLICT,
        "This booking is no longer available."
      );
    }
    const live = await expireSearchRoundIfNeeded(booking);
    if (live.status !== "searching") {
      throw new AppError(
        httpStatus.CONFLICT,
        "This booking is no longer available."
      );
    }
    if (live.bookingType !== "later" && washer.dailyWashLimit <= 0) {
      washer.isOnline = false;
      await washer.save();
      throw new AppError(httpStatus.BAD_REQUEST, "Wash limit completed");
    }
    // Eligibility dobara check — broadcast ke baad provider busy/offline
    // ho gaya ho ya service band kar di ho to accept nahi hoga.
    const { eligible } = await findEligibleProviders(live);
    const mine = eligible.find(
      (entry) => entry.provider._id.toString() === washer._id.toString()
    );
    if (!mine) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        "You are not eligible for this booking right now."
      );
    }
    const now = new Date();
    const accepted = await Booking.findOneAndUpdate(
      {
        _id: live._id,
        status: "searching",
        searchExpiresAt: { $gt: now },
      },
      {
        $set: {
          status: "accepted",
          provider: washer._id,
          // Booking ab jeetne walay provider ki service copy se jurti
          // hai (qeemat catalog wali hi rehti hai).
          service: mine.serviceCopyId,
          paymentDeadline: null,
        },
        $push: {
          statusHistory: {
            status: "accepted",
            at: now,
            by: "provider",
            note: `Accepted in search round ${live.searchRound || 1}`,
          },
        },
      },
      { new: true }
    );
    if (!accepted) {
      throw new AppError(
        httpStatus.CONFLICT,
        "This booking is no longer available."
      );
    }

    // Hold capture / wallet debit. Fail ho jaye to bhi accept qaim
    // rehta hai — payment "capture_failed" mark ho kar admin ko alert
    // jata hai (utils/searchBooking.util.js dekho).
    const capture = await captureAuthorisation(accepted);
    await refreshProviderBusyState(washer);

    const washerPayload = toWasherSocketPayload(washer);
    const summary = await providerSummary(washer);
    const servicePayload = {
      ...toServiceSocketPayload(booking.service),
      _id: mine.serviceCopyId.toString(),
    };
    const vehiclePayload = toVehicleSocketPayload(booking);
    const customerPayload = toCustomerSocketPayload(booking.user);
    const bookingUserId =
      booking.user?._id?.toString?.() || booking.user?.toString();

    // Baaqi providers ka popup band karo.
    dismissSearchPopup(accepted, {
      exceptProviderId: washer._id,
      message: "This booking was taken by another provider.",
    });

    const acceptedPayload = {
      bookingId: accepted._id.toString(),
      status: "accepted",
      searchRound: accepted.searchRound,
      paymentStatus: accepted.payment?.status,
      washer: washerPayload,
      provider: summary,
      washerId: washer._id.toString(),
      providerId: washer._id.toString(),
      providerLatitude: washer.location?.coordinates?.[1],
      providerLongitude: washer.location?.coordinates?.[0],
      service: servicePayload,
      serviceId: servicePayload?._id,
      vehicle: vehiclePayload,
      vehicleId: vehiclePayload?._id,
      price: accepted.price,
      finalPrice: accepted.finalPrice,
      discount: accepted.discountPrice,
      currency: accepted.currency,
      bookingType: accepted.bookingType || "now",
      scheduledAt: accepted.scheduledAt || null,
      message: "Your booking has been accepted!",
    };
    emitToUser(bookingUserId, "booking_status_update", acceptedPayload);
    emitToUser(bookingUserId, "booking_accepted", {
      ...acceptedPayload,
      message: "Your booking has been accepted! The washer is on the way.",
    });
    notifyUser(bookingUserId, {
      title: "Booking accepted!",
      body:
        accepted.bookingType === "later"
          ? `${washer.name || "Your washer"} accepted your scheduled wash.`
          : `${washer.name || "Your washer"} is on the way.`,
      data: { type: "booking_accepted", bookingId: accepted._id.toString() },
    });

    broadcast("admin_booking_status_updated", {
      bookingId: accepted._id.toString(),
      status: "accepted",
      searchRound: accepted.searchRound,
      paymentStatus: accepted.payment?.status,
      providerId: washer._id.toString(),
      userId: bookingUserId,
      updatedAt: accepted.updatedAt,
    });
    recordActivity({
      req,
      action: "booking.accepted",
      entityType: "booking",
      entityId: accepted._id,
      metadata: {
        bookingId: accepted._id.toString(),
        actor: "Washer",
        status: "accepted",
        searchRound: accepted.searchRound,
        paymentCaptured: Boolean(capture.ok),
      },
    });

    return sendResponse(res, {
      statusCode: httpStatus.OK,
      success: true,
      message: "Booking accepted",
      data: {
        booking: accepted,
        paymentStatus: accepted.payment?.status,
        user: customerPayload,
      },
    });
  }

  if (status !== "cancelled" && washer.dailyWashLimit <= 0) {
    washer.isOnline = false;
    await washer.save();
    throw new AppError(httpStatus.BAD_REQUEST, "Wash limit completed");
  }

  if (booking.provider.toString() !== washer._id.toString()) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You cannot update this booking"
    );
  }

  // Adaigi ke baghair wash shuru/mukammal NAHI ho sakta — provider
  // kisi bhi screen se unpaid booking ko aagay na barha sake.
  // (£0 wali booking — maslan 100% coupon — is se mustasna hai.)
  if (
    (status === "ongoing" || status === "completed") &&
    booking.payment?.status !== "paid" &&
    Number(booking.finalPrice || 0) > 0
  ) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Customer has not paid for this booking yet"
    );
  }

  const activeBooking = await refreshProviderBusyState(washer);
  if (
    providerBusyStatuses.includes(status) &&
    activeBooking &&
    activeBooking._id.toString() !== booking._id.toString()
  ) {
    throw new AppError(httpStatus.BAD_REQUEST, "Washer is currently busy");
  }
  // ✅ Real-time notifications based on status change
  const washerPayload = toWasherSocketPayload(washer);
  const servicePayload = toServiceSocketPayload(booking.service);
  const vehiclePayload = toVehicleSocketPayload(booking);
  const customerPayload = toCustomerSocketPayload(booking.user);
  const bookingUserId =
    booking.user?._id?.toString?.() || booking.user?.toString();
  const bookingProviderId =
    booking.provider?._id?.toString?.() || booking.provider?.toString();

  if (status === "completed" || status === "arrived") {
    if (status === "completed") {
      washer.dailyWashLimit -= 1;
    }

    emitToUser(bookingUserId, "booking_status_update", {
      bookingId: booking._id,
      status,
      washer: washerPayload,
      washerId: washer._id.toString(),
      provider: washer._id.toString(),
      providerLatitude: washer.location?.coordinates?.[1],
      providerLongitude: washer.location?.coordinates?.[0],
      service: servicePayload,
      serviceId: servicePayload?._id,
      vehicle: vehiclePayload,
      vehicleId: vehiclePayload?._id,
      price: booking.price,
      finalPrice: booking.finalPrice,
      discount: booking.discountPrice,
      currency: booking.currency,
      arrivedAt: booking.arrivedAt,
      washEndsAt: booking.washEndsAt,
      message: statusMessages[status],
    });
    emitToUser(bookingProviderId, "booking_status_update", {
      bookingId: booking._id,
      status,
      user: customerPayload,
      userId: bookingUserId,
      washer: washerPayload,
      washerId: washer._id.toString(),
      provider: washer._id.toString(),
      service: servicePayload,
      serviceId: servicePayload?._id,
      vehicle: vehiclePayload,
      vehicleId: vehiclePayload?._id,
      price: booking.price,
      finalPrice: booking.finalPrice,
      discount: booking.discountPrice,
      currency: booking.currency,
      arrivedAt: booking.arrivedAt,
      washEndsAt: booking.washEndsAt,
      message:
        status === "completed"
          ? "Booking marked as completed."
          : statusMessages[status],
    });
  } else {
    emitToUser(bookingUserId, "booking_status_update", {
      bookingId: booking._id,
      status,
      washer: washerPayload,
      washerId: washer._id.toString(),
      provider: washer._id.toString(),
      providerLatitude: washer.location?.coordinates?.[1],
      providerLongitude: washer.location?.coordinates?.[0],
      service: servicePayload,
      serviceId: servicePayload?._id,
      vehicle: vehiclePayload,
      vehicleId: vehiclePayload?._id,
      price: booking.price,
      finalPrice: booking.finalPrice,
      discount: booking.discountPrice,
      currency: booking.currency,
      arrivedAt: booking.arrivedAt,
      washEndsAt: booking.washEndsAt,
      message: statusMessages[status],
      cancellationReason:
        status === "cancelled" ? normalizedCancellationReason : undefined,
      cancelledBy: status === "cancelled" ? "provider" : undefined,
    });
  }

  booking.status = status;
  if (status === "cancelled") {
    booking.cancellationReason = normalizedCancellationReason;
    booking.cancelledBy = "provider";
    booking.cancelledAt = new Date();
  }
  if (status === "arrived" && !booking.arrivedAt) {
    booking.arrivedAt = new Date();
  }
  // Live Journey: wash shuru hote hi asal timer + pehla stage.
  // washEndsAt ab arrival par nahi, wash START par banta hai
  // (service ki asal muddat ke hisaab se).
  if (status === "ongoing" && !booking.washStartedAt) {
    booking.washStartedAt = new Date();
    booking.washStage = "rinsing";
    booking.washEndsAt = new Date(
      booking.washStartedAt.getTime() +
        serviceDurationMin(booking.service) * 60 * 1000
    );
  }
  await booking.save();

  // Book for Later: accept par payment deadline + customer ko Pay
  // Now ki اطلاع.
  if (booking.bookingType === "later" && status === "accepted") {
    await applyLaterAcceptance(booking);
  }
  // Provider cancel kare aur booking paid ho to mukammal refund
  // khud bakhud — Later aur paid Wash Now dono par (Customer
  // Agreement Part B §16 / Provider Agreement §7). Pehle ye sirf
  // Later par tha; Wash Now ka captured payment reh jata tha.
  // Authorisation hold (abhi capture nahi) par refund helper khud
  // kuch nahi karta (payment.status "paid" shart hai) aur double
  // refund ki hifazat helper ke andar hai.
  if (status === "cancelled") {
    await refundLaterBookingInFull(booking, {
      reason:
        booking.bookingType === "later"
          ? "Provider cancelled a scheduled booking"
          : "Provider cancelled the booking",
      initiatedBy: "provider",
      decidedBy: washer._id,
    });
  }

  recordActivity({
    req,
    action: `booking.${status}`,
    entityType: "booking",
    entityId: booking._id,
    metadata: { bookingId: booking._id.toString(), actor: "Washer", status },
  });
  await refreshProviderBusyState(washer);
  if (washer.isModified()) {
    await washer.save();
  }
  const providerCompletedJobs =
    status === "completed"
      ? await syncProviderCompletedJobs(bookingProviderId)
      : null;

  broadcast("admin_booking_status_updated", {
    bookingId: booking._id.toString(),
    status,
    providerId: bookingProviderId,
    userId: bookingUserId,
    completedJobs: providerCompletedJobs,
    cancellationReason: booking.cancellationReason,
    cancelledBy: booking.cancelledBy,
    cancelledAt: booking.cancelledAt,
    updatedAt: booking.updatedAt,
  });
  // ✅ Notify user their booking was accepted and wash has started
  if (status === "accepted" || status === "ongoing") {
    emitToUser(bookingUserId, "booking_accepted", {
      bookingId: booking._id,
      washer: washerPayload,
      washerId: washer._id.toString(),
      provider: washer._id.toString(),
      status,
      service: servicePayload,
      serviceId: servicePayload?._id,
      vehicle: vehiclePayload,
      vehicleId: vehiclePayload?._id,
      price: booking.price,
      finalPrice: booking.finalPrice,
      discount: booking.discountPrice,
      currency: booking.currency,
      arrivedAt: booking.arrivedAt,
      washEndsAt: booking.washEndsAt,
      washStartedAt: booking.washStartedAt,
      washStage: booking.washStage,
      message: "Your booking has been accepted! The washer is on the way.",
    });
  }

  // 🔔 Push: booking status changes → customer
  const pushMessages = {
    accepted: {
      title: "Booking accepted!",
      body: `${washer.name || "Your washer"} is on the way.`,
    },
    arrived: {
      title: "Your washer has arrived",
      body: `${washer.name || "Your washer"} is at your location.`,
    },
    ongoing: {
      title: "Wash started!",
      body: "Your car wash has started.",
    },
    completed: {
      title: "Wash complete!",
      body: "Your car wash is complete. Please rate your experience.",
    },
    cancelled: {
      title: "Booking cancelled",
      body: providerCancellationMessage,
    },
  };
  const push = pushMessages[status];
  if (push) {
    notifyUser(bookingUserId, {
      title: push.title,
      body: push.body,
      data: { type: `booking_${status}`, bookingId: booking._id.toString() },
    });
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Car wash started",
  });
});

/**
 * POST /api/v1/washers/decline/:bookingId
 * Provider declines an incoming (pending) booking request.
 * Customer gets a socket event + push notification.
 */
// Add these to controller/washer.controller.js
// Add imports: saveBookingForLater, unsaveBookingForLater where other functions are imported

// POST /washers/save/:bookingId - Save booking for later
export const saveBookingForLater = catchAsync(async (req, res) => {
  const washer = await User.findById(req.user._id);

  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  const booking = await Booking.findById(req.params.bookingId);

  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, "Booking not found");
  }

  if (booking.provider?.toString() !== washer._id.toString()) {
    throw new AppError(httpStatus.FORBIDDEN, "You cannot update this booking");
  }

  booking.savedForLater = true;
  await booking.save();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Booking saved for later",
    data: { savedForLater: true },
  });
});

// POST /washers/unsave/:bookingId - Remove booking from saved
export const unsaveBookingForLater = catchAsync(async (req, res) => {
  const washer = await User.findById(req.user._id);

  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  const booking = await Booking.findById(req.params.bookingId);

  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, "Booking not found");
  }

  if (booking.provider?.toString() !== washer._id.toString()) {
    throw new AppError(httpStatus.FORBIDDEN, "You cannot update this booking");
  }

  booking.savedForLater = false;
  await booking.save();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Booking removed from saved",
    data: { savedForLater: false },
  });
});

// Add to controller/washer.controller.js
// Make sure these are imported: Payout, Booking, paymentInfo, mongoose,
// getPlatformSettingsDoc, netProviderShare, recordActivity

// POST /washers/wallet/cashout - Provider requests immediate payout
export const requestCashOut = catchAsync(async (req, res) => {
  const providerId = req.user._id;

  if (req.user?.role !== "provider") {
    throw new AppError(httpStatus.FORBIDDEN, "Only providers can cash out");
  }

  // Multi-bank: cashout ke waqt bank account chuna ja sakta hai
  // (bankAccountId). Na bheja jaye to default verified account.
  // Verified account lazmi hai — legacy bankDetails walay purane
  // providers ka account migration se verified/default ban jata
  // hai, is liye woh rukte nahi; jis ke paas verified account hi
  // nahi, usay pehle add+verify karna hoga (paisa unverified
  // account par kabhi nahi).
  const provider = await User.findById(providerId);
  if (!provider) {
    throw new AppError(httpStatus.NOT_FOUND, "Provider not found");
  }
  await ensureBankAccounts(provider);
  const requestedBankAccountId = req.body?.bankAccountId || null;
  let payoutBankAccount = null;
  if (requestedBankAccountId) {
    payoutBankAccount = (provider.bankAccounts || []).find(
      (a) => String(a._id) === String(requestedBankAccountId)
    );
    if (!payoutBankAccount || payoutBankAccount.status !== "verified") {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Please select a verified bank account for this cash out."
      );
    }
  } else {
    payoutBankAccount = defaultVerifiedBankAccount(provider);
  }
  if (!payoutBankAccount) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Add and verify a bank account before cashing out"
    );
  }

  // Pehle se ek booking payout chal raha ho to dusra nahi banta
  // (bonus payouts is check se bahar hain — un ka hisaab alag hai).
  const existingPending = await Payout.findOne({
    provider: providerId,
    status: { $in: ["pending", "processing"] },
    source: { $ne: "bonus" },
  });

  if (existingPending) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "You already have a payout in progress"
    );
  }

  // Unified hisaab (snapshot + tips − refunds − dispute holds −
  // pehle ke payouts) — money.util se, admin ke hisaab jaisa hi.
  const balances = await computeProviderBalances(providerId);

  if (balances.available <= 0) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "No available balance to cash out"
    );
  }

  // Kaun si bookings ki earning is payout me ja rahi hai — record
  // ke liye (refund reversal ka faisla isi se hota hai). Dispute
  // par ruki (held) bookings is me shamil nahi hotin.
  const unpaidRows = await getUnpaidBookingEarnings(providerId);

  let payout = await Payout.create({
    provider: providerId,
    amount: balances.available,
    currency: "GBP",
    status: "pending",
    payoutDate: new Date(),
    source: "booking",
    bankAccountId: payoutBankAccount._id,
    bankSnapshot: bankSnapshotForPayout(payoutBankAccount),
    bookingIds: unpaidRows
      .filter((row) => !row.held)
      .map((row) => row.bookingId),
    attempts: [
      {
        action: "cashout_requested",
        result: "pending",
        note: "Provider requested cash out from the app.",
      },
    ],
  });

  // Automatic mumkin ho (Connect tayyar + settings on) to isi waqt
  // transfer ki koshish; warna payout admin ki queue me rahe ga.
  const attempt = await attemptPayoutTransfer(payout);
  payout = attempt.payout;

  recordActivity({
    req,
    action: "payout.requested",
    entityType: "payout",
    entityId: payout._id,
    metadata: {
      payoutId: payout._id.toString(),
      amount: payout.amount,
      actor: "Provider",
      bankAccountId: payoutBankAccount._id.toString(),
      bankName: payout.bankSnapshot?.bankName || "",
      accountNumberMasked: payout.bankSnapshot?.accountNumberMasked || "",
    },
  });

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Cash out requested successfully",
    data: {
      payoutId: payout._id,
      amount: payout.amount,
      status: payout.status,
      mode: payout.mode,
      bankAccountId: payout.bankAccountId,
      bankSnapshot: payout.bankSnapshot,
    },
  });
});



export const declineBooking = catchAsync(async (req, res) => {
  const washer = await User.findById(req.user._id);

  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  const booking = await Booking.findById(req.params.bookingId).populate(
    "user",
    "_id name"
  );

  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, "Booking not found");
  }

  if (isSearchBooking(booking)) {
    await Booking.updateOne(
      { _id: booking._id },
      { $addToSet: { searchDeclinedBy: washer._id } }
    );
    return sendResponse(res, {
      statusCode: httpStatus.OK,
      success: true,
      message: "Booking request dismissed",
    });
  }

  if (booking.provider?.toString() !== washer._id.toString()) {
    throw new AppError(httpStatus.FORBIDDEN, "You cannot update this booking");
  }

  if (booking.status !== "pending") {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Only pending bookings can be declined"
    );
  }

  booking.status = "declined";
  booking.cancelledBy = "provider";
  booking.cancelledAt = new Date();
  await booking.save();
  recordActivity({
    req,
    action: "booking.declined",
    entityType: "booking",
    entityId: booking._id,
    metadata: { bookingId: booking._id.toString(), actor: "Washer" },
  });

  const bookingUserId =
    booking.user?._id?.toString?.() || booking.user?.toString();

  // ✅ Real-time: tell the customer the request was declined
  emitToUser(bookingUserId, "booking_declined", {
    bookingId: booking._id.toString(),
    status: "declined",
    washerId: washer._id.toString(),
    washerName: washer.name,
    message: "The washer declined your booking request.",
  });

  // 🔔 Push: declined by provider → customer (socket alone won't reach a closed app)
  notifyUser(bookingUserId, {
    title: "Booking declined",
    body: `${washer.name || "The washer"} declined your booking request. Please choose another washer.`,
    data: { type: "booking_declined", bookingId: booking._id.toString() },
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Booking declined",
  });
});

export const completeWash = catchAsync(async (req, res) => {
  const booking = await Booking.findById(req.params.bookingId);

  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, "Booking not found");
  }

  if (booking.provider.toString() !== req.user._id.toString()) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You cannot update this booking"
    );
  }

  // Duplicate completion ki hifazat: pehle se mukammal booking par
  // dobara snapshot / WashHistory / earnings NAHI bante — maujooda
  // halat ka kamyab jawab wapas jata hai.
  if (booking.status === "completed") {
    return sendResponse(res, {
      statusCode: httpStatus.OK,
      success: true,
      message: "Wash already completed",
      data: { bookingId: booking._id, status: "completed" },
    });
  }
  if (booking.status !== "ongoing") {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Only an in-progress wash can be completed"
    );
  }

  // Adaigi ke baghair wash mukammal NAHI ho sakta.
  if (
    booking.payment?.status !== "paid" &&
    Number(booking.finalPrice || 0) > 0
  ) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Customer has not paid for this booking yet"
    );
  }

  booking.status = "completed";
  booking.washStage = null;
  // Commission snapshot — complete hone ke lamhe ka rate pakka.
  await applyCommissionSnapshot(booking);
  await booking.save();

  const washer = await User.findById(req.user._id);

  await refreshProviderBusyState(washer);

  // Job complete → wapas online (agar daily limit bachi ho)
  if (washer.dailyWashLimit <= 0) {
    washer.isOnline = false;
  } else {
    washer.isOnline = true;
  }

  await washer.save();
  const providerCompletedJobs = await syncProviderCompletedJobs(booking.provider);

  broadcast("admin_booking_status_updated", {
    bookingId: booking._id.toString(),
    status: "completed",
    providerId: booking.provider.toString(),
    userId: booking.user.toString(),
    completedJobs: providerCompletedJobs,
    updatedAt: booking.updatedAt,
  });

  await WashHistory.create({
    washer: washer._id,
    booking: booking._id,
  });

  // ✅ Notify user the wash is complete
  emitToUser(booking.user.toString(), "wash_completed", {
    bookingId: booking._id,
    status: "completed",
    price: booking.price,
    finalPrice: booking.finalPrice,
    discount: booking.discountPrice,
    message: "Your car wash is complete! Please rate your experience.",
  });

  // 🔔 Push: wash mukammal → customer (app band ho to bhi khabar mile)
  notifyUser(booking.user.toString(), {
    title: "Wash Completed!",
    body: "Your vehicle is ready.",
    data: { type: "wash_completed", bookingId: booking._id.toString() },
  });

  // ✅ Notify washer (confirmation on their side)
  emitToUser(washer._id.toString(), "wash_completed_confirm", {
    bookingId: booking._id,
    status: "completed",
    price: booking.price,
    finalPrice: booking.finalPrice,
    discount: booking.discountPrice,
    message: "Wash marked as completed successfully.",
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Wash completed successfully",
  });
});

// Live Journey: provider wash ka stage aage badhata hai
// (rinsing -> washing -> drying). Tartib ki hifazat server par hai —
// peeche ya chhalang nahi; wahi stage dobara bhejna kamyab no-op hai.
// Stage tabdeeli par push NAHI (shor na ho), sirf socket live update.
export const advanceWashStage = catchAsync(async (req, res) => {
  const STAGES = ["rinsing", "washing", "drying"];
  const { stage } = req.body || {};

  if (!STAGES.includes(stage)) {
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid wash stage");
  }

  const booking = await Booking.findById(req.params.bookingId);
  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, "Booking not found");
  }
  if (booking.provider.toString() !== req.user._id.toString()) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You cannot update this booking"
    );
  }
  if (booking.status !== "ongoing") {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Wash is not in progress"
    );
  }

  // Adaigi ke baghair wash ke marhale (stages) bhi aagay NAHI
  // barh sakte (£0 wali booking mustasna).
  if (
    booking.payment?.status !== "paid" &&
    Number(booking.finalPrice || 0) > 0
  ) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Customer has not paid for this booking yet"
    );
  }

  const current = booking.washStage || "rinsing";
  if (stage !== current) {
    if (STAGES.indexOf(stage) !== STAGES.indexOf(current) + 1) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Wash stages must advance in order (Rinsing, Washing, Drying)"
      );
    }
    booking.washStage = stage;
    await booking.save();
  }

  const payload = {
    bookingId: booking._id,
    status: booking.status,
    washStage: booking.washStage,
    washStartedAt: booking.washStartedAt,
    washEndsAt: booking.washEndsAt,
    arrivedAt: booking.arrivedAt,
    message:
      stage === "drying"
        ? "Your wash is almost done — drying stage."
        : "Your wash is in progress.",
  };
  emitToUser(booking.user.toString(), "booking_status_update", payload);
  emitToUser(booking.provider.toString(), "booking_status_update", payload);
  broadcast("admin_booking_status_updated", {
    bookingId: booking._id.toString(),
    status: booking.status,
    washStage: booking.washStage,
    providerId: booking.provider.toString(),
    userId: booking.user.toString(),
    updatedAt: booking.updatedAt,
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Wash stage updated",
    data: { bookingId: booking._id, washStage: booking.washStage },
  });
});


export const getWasherDetails = catchAsync(async (req, res) => {
  const { washerId } = req.params;
  const userId = req.user?._id;

  if (!mongoose.Types.ObjectId.isValid(washerId)) {
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid washerId");
  }

  const washer = await User.findById(washerId).select(
    "fullName name role isOnline isBusy avatar photo profileImage"
  );

  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  const page = Math.max(parseInt(req.query.page || "1", 10), 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit || "10", 10), 1), 50);
  const skip = (page - 1) * limit;

  // ✅ Rating summary (adjust field name if your schema uses `washer` instead of `provider`)
  const ratingAgg = await Rating.aggregate([
    { $match: { provider: new mongoose.Types.ObjectId(washerId) } },
    {
      $group: {
        _id: "$provider",
        avgRating: { $avg: "$rating" },
        ratingCount: { $sum: 1 },
      },
    },
  ]);

  const avgRating = ratingAgg[0]?.avgRating ?? 0;
  const ratingCount = ratingAgg[0]?.ratingCount ?? 0;
  const recentReviews = await Rating.find({
    provider: new mongoose.Types.ObjectId(washerId),
  })
    .populate("user", "name photo")
    .sort({ createdAt: -1 })
    .limit(5)
    .lean();

  // ✅ Correct: filter by user inside DB + correct total + pagination
  const result = await WashHistory.aggregate([
    { $match: { washer: new mongoose.Types.ObjectId(washerId) } },
    {
      $lookup: {
        from: "bookings",
        localField: "booking",
        foreignField: "_id",
        as: "booking",
      },
    },
    { $unwind: "$booking" },
    { $match: { "booking.user": new mongoose.Types.ObjectId(userId) } },
    { $sort: { createdAt: -1 } },
    {
      $facet: {
        data: [
          { $skip: skip },
          { $limit: limit },
          {
            $lookup: {
              from: "services",
              localField: "booking.service",
              foreignField: "_id",
              as: "service",
            },
          },
          { $unwind: { path: "$service", preserveNullAndEmptyArrays: true } },
          {
            $project: {
              _id: 0,
              washHistoryId: "$_id",
              bookingId: "$booking._id",
              addressLine: { $ifNull: ["$booking.address.addressLine", ""] },
              bookingDate: "$booking.bookingDate",
              serviceName: { $ifNull: ["$service.title", "Service"] },
              status: "$booking.status",
              price: "$booking.finalPrice",
              currency: { $ifNull: ["$booking.currency", "GBP"] },
            },
          },
        ],
        total: [{ $count: "count" }],
      },
    },
  ]);

  const rows = result?.[0]?.data || [];
  const total = result?.[0]?.total?.[0]?.count || 0;

  // ✅ Figma labels: "Sep 5" + "5:32 PM"
  const toDateLabel = (d) =>
    d
      ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(
          new Date(d)
        )
      : "";
  const toTimeLabel = (d) =>
    d
      ? new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(
          new Date(d)
        )
      : "";

  const history = rows.map((r) => ({
    bookingId: r.bookingId,
    addressLine: r.addressLine,
    dateLabel: toDateLabel(r.bookingDate),
    timeLabel: toTimeLabel(r.bookingDate),
    price: r.price ?? 0,
    currency: r.currency || "GBP",
    status: r.status,
    serviceName: r.serviceName || "Service",
  }));

  const latestBooking = history[0] || null;

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Washer details fetched successfully",
    data: {
      washer: {
        _id: washer._id,
        name: washer.fullName || washer.name,
        isOnline: washer.isOnline,
        isBusy: washer.isBusy,
        avatar: washer.avatar || washer.photo || washer.profileImage || null,
        avgRating: Number(avgRating.toFixed(1)),
        ratingCount,
      },
      recentReviews: recentReviews.map((review) => ({
        _id: review._id,
        rating: review.rating,
        review: review.review,
        createdAt: review.createdAt,
        user: review.user
          ? {
              _id: review.user._id,
              name: review.user.name,
              photo: review.user.photo,
            }
          : null,
      })),
      latestBooking,
      history,
      meta: { page, limit, total },
    },
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PREFERRED SERVICES  (provider only)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/v1/washers/preferred-services
 * Returns the logged-in washer's preferred service list.
 */
export const getPreferredServices = catchAsync(async (req, res) => {
  const washer = await User.findById(req.user._id).populate(
    "preferredServices",
    "catalogKey title price serviceType carSize carName carModel description isActive"
  );

  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Preferred services fetched",
    data: washer.preferredServices,
  });
});

/**
 * POST /api/v1/washers/preferred-services
 * Body: { serviceId }
 * Adds a service to the washer's preferred list (no duplicates).
 */
export const addPreferredService = catchAsync(async (req, res) => {
  const { serviceId } = req.body;

  if (!serviceId) {
    throw new AppError(httpStatus.BAD_REQUEST, "serviceId is required");
  }

  if (!mongoose.Types.ObjectId.isValid(serviceId)) {
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid serviceId");
  }

  const service = await Service.findById(serviceId);
  if (!service) {
    throw new AppError(httpStatus.NOT_FOUND, "Service not found");
  }

  const washer = await User.findById(req.user._id);
  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  // Prevent duplicates
  const alreadyAdded = washer.preferredServices.some(
    (id) => id.toString() === serviceId.toString()
  );
  if (alreadyAdded) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Service is already in your preferred list"
    );
  }

  washer.preferredServices.push(serviceId);
  await washer.save();
  await washer.populate(
    "preferredServices",
    "catalogKey title price serviceType carSize carName carModel description isActive"
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Preferred service added",
    data: washer.preferredServices,
  });
});

/**
 * DELETE /api/v1/washers/preferred-services/:serviceId
 * Removes a service from the washer's preferred list.
 */
export const removePreferredService = catchAsync(async (req, res) => {
  const { serviceId } = req.params;

  if (!mongoose.Types.ObjectId.isValid(serviceId)) {
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid serviceId");
  }

  const washer = await User.findById(req.user._id);
  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  washer.preferredServices = washer.preferredServices.filter(
    (id) => id.toString() !== serviceId.toString()
  );
  await washer.save();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Preferred service removed",
    data: washer.preferredServices,
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// LOCATION  (provider only)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * PATCH /api/v1/washers/location
 * Body: { latitude, longitude }
 * Updates the washer's current GPS location (GeoJSON Point).
 * Should be called by the provider app whenever their position changes,
 * or at minimum when going online.
 */
export const updateWasherLocation = catchAsync(async (req, res) => {
  if (req.user?.role !== "provider") {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Only providers can update washer location"
    );
  }

  const {
    latitude,
    longitude,
    streetAddress,
    city,
    country,
    postcode,
    addressLine,
  } = req.body;

  if (latitude === undefined || longitude === undefined) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "latitude and longitude are required"
    );
  }

  const lat = parseFloat(latitude);
  const lng = parseFloat(longitude);

  if (Number.isNaN(lat) || Number.isNaN(lng)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "latitude and longitude must be valid numbers"
    );
  }

  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "latitude must be -90 to 90 and longitude must be -180 to 180"
    );
  }

  const update = {
    location: {
      type: "Point",
      coordinates: [lng, lat], // MongoDB GeoJSON: [longitude, latitude]
    },
  };

  if (streetAddress !== undefined) {
    update["providerAddress.streetAddress"] = streetAddress;
  }
  if (city !== undefined) update["providerAddress.city"] = city;
  if (country !== undefined) update["providerAddress.country"] = country;
  if (postcode !== undefined) update["providerAddress.postcode"] = postcode;
  if (addressLine !== undefined) {
    update.residentialAddress = addressLine;
    update.serviceArea = addressLine;
  }

  const washer = await User.findByIdAndUpdate(
    req.user._id,
    { $set: update },
    {
      new: true,
      select: "location providerAddress residentialAddress serviceArea isOnline isBusy",
    }
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Location updated successfully",
    data: {
      location: washer.location,
      providerAddress: washer.providerAddress,
      residentialAddress: washer.residentialAddress,
      serviceArea: washer.serviceArea,
    },
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// NEARBY WASHERS  (public / user-facing)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/v1/washers/nearby
 * Query params:
 *   latitude   {number} required  – user's current latitude
 *   longitude  {number} required  – user's current longitude
 *   radius     {number} optional  – max distance in metres (default 5000 = 5 km)
 *   serviceId  {string} optional  – filter to washers who have this service in
 *                                    their preferredServices list
 *
 * Uses MongoDB $nearSphere with a 2dsphere index to return online washers
 * sorted by distance (nearest first).
 */
export const getNearbyWashers = catchAsync(async (req, res) => {
  const { latitude, longitude, radius = 5000, serviceId } = req.query;

  if (!latitude || !longitude) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "latitude and longitude query params are required"
    );
  }

  const lat = parseFloat(latitude);
  const lng = parseFloat(longitude);
  const maxDistance = parseInt(radius, 10);

  if (Number.isNaN(lat) || Number.isNaN(lng)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "latitude and longitude must be valid numbers"
    );
  }

  // Book for Later: mode=later par band/offline providers bhi
  // aate hain — un ka agla khula din hi asal maloomat hai.
  const forLater = req.query.mode === "later";
  // Build query — $nearSphere handles the geo-distance filter
  const query = {
    role: "provider",
    ...(forLater ? {} : { isOnline: true }),
    "adminVerification.status": "approved",
    "enforcement.status": { $nin: ["suspended", "banned"] },
    "policyAcceptance.safetyGuidelinesAccepted": true,
    "policyAcceptance.washerAgreementAccepted": true,
    location: {
      $nearSphere: {
        $geometry: {
          type: "Point",
          coordinates: [lng, lat], // MongoDB: [longitude, latitude]
        },
        $maxDistance: maxDistance,
      },
    },
  };

  // Optionally narrow to washers who have the requested service
  if (serviceId) {
    if (!mongoose.Types.ObjectId.isValid(serviceId)) {
      throw new AppError(httpStatus.BAD_REQUEST, "Invalid serviceId");
    }
    query.preferredServices = new mongoose.Types.ObjectId(serviceId);
  }

  const washers = await User.find(query)
    .select(
      "_id name photo isOnline isBusy dailyWashLimit location preferredServices availability providerAddress.postcode serviceLocationAddress.postcode providerType"
    )
    .populate(
      "preferredServices",
      "catalogKey title price serviceType carSize carName carModel description isActive"
    );
  let availableWashers = washers.filter((washer) =>
    forLater ? true : isProviderAvailableNow(washer)
  );

  // Book for Later (redesign): atDate/atTime diye jayen to sirf woh
  // providers rakho jin ke paas us London date ke us waqt ka slot
  // asal me khali hai (slots wala engine hi dobara istemal hota hai —
  // working hours, takraar aur din ki hadd sab is me shamil hain).
  if (forLater && req.query.atDate && req.query.atTime) {
    const atDate = req.query.atDate.toString();
    const atTime = req.query.atTime.toString();
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(atDate) ||
      !/^\d{2}:\d{2}$/.test(atTime)
    ) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "atDate (YYYY-MM-DD) and atTime (HH:MM) must be valid"
      );
    }
    const checks = await Promise.all(
      availableWashers.map(async (washer) => {
        try {
          const data = await computeSlotsForDate(
            washer,
            atDate,
            LATER_DEFAULT_DURATION_MIN
          );
          if (data.closed) return null;
          const hit = data.slots.some(
            (slot) => slot.available && slot.label === atTime
          );
          return hit ? washer : null;
        } catch (_) {
          return null;
        }
      })
    );
    availableWashers = checks.filter(Boolean);
  }
  await Promise.all(
    availableWashers.map((washer) => refreshProviderBusyState(washer))
  );
  const providerIds = availableWashers.map((washer) => washer._id);
  const providerIdsWithServiceRecords = new Set(
    (
      await Service.distinct("provider", {
        provider: { $in: providerIds },
      })
    ).map((providerId) => providerId.toString())
  );
  const unconfiguredProviderIds = providerIds.filter(
    (providerId) => !providerIdsWithServiceRecords.has(providerId.toString())
  );
  await Promise.all(
    unconfiguredProviderIds.map((providerId) =>
      ensureProviderServices(providerId)
    )
  );

  const providerServices = await Service.find({
    provider: { $in: providerIds },
    isActive: true,
    catalogKey: { $exists: true, $ne: null },
  })
    .select("provider catalogKey title price serviceType carSize carName carModel description isActive")
    .sort({ price: 1 });
  const servicesByProviderId = new Map();
  providerServices.forEach((service) => {
    const providerId = service.provider.toString();
    if (!servicesByProviderId.has(providerId)) {
      servicesByProviderId.set(providerId, []);
    }
    servicesByProviderId.get(providerId).push(service);
  });

  const ratingStats = await Rating.aggregate([
    { $match: { provider: { $in: providerIds } } },
    {
      $group: {
        _id: "$provider",
        averageRating: { $avg: "$rating" },
        totalRatings: { $sum: 1 },
      },
    },
  ]);
  const ratingsByProviderId = new Map(
    ratingStats.map((stat) => [
      stat._id.toString(),
      {
        averageRating: Number(stat.averageRating.toFixed(1)),
        totalRatings: stat.totalRatings,
      },
    ])
  );
  // Service Areas: jab areas configure hon to sirf ACTIVE area walay
  // providers hi bookable nazar aate hain (coverage provider ke approved
  // wash address ke postcode se check hoti hai).
  const saState = await getServiceAreaState();
  if (saState.restricted) {
    availableWashers = availableWashers.filter((washer) =>
      coverageForPostcode(saState, providerPostcodeOf(washer)).covered
    );
  }

  const washersWithServices = availableWashers.map((washer) => {
    const washerData = washer.toObject();
    const providerId = washerData._id.toString();
    const preferredServices = toPlainServices(
      servicesByProviderId.get(providerId) || []
    );
    const rating = ratingsByProviderId.get(providerId) || {
      averageRating: null,
      totalRatings: 0,
    };

    return {
      _id: washerData._id,
      name: washerData.name,
      photo: washerData.photo,
      isOnline: washerData.isOnline,
      isBusy: washerData.isBusy,
      availability: washerData.availability || null,
      openNow: isWithinScheduleLondon(washerData, new Date()),
      dailyWashLimit: washerData.dailyWashLimit,
      location: approximateLocation(washerData.location),
      preferredServices,
      averageRating: rating.averageRating,
      totalRatings: rating.totalRatings,
      providerAddress: washerData.providerAddress,
      serviceLocationAddress: washerData.serviceLocationAddress,
      providerType: washerData.providerType || "driveway",
    };
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Nearby washers fetched",
    data: washersWithServices,
    meta: {
      serviceAreaRestricted: saState.restricted,
      searchedAreaActive: req.query.postcode
        ? coverageForPostcode(saState, req.query.postcode).covered
        : null,
    },
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PROVIDER INCOME  (provider only)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/v1/washers/income/today
 * Returns the provider's earnings for the current day (today only).
 * Query params:
 *   washerId (optional) - filter by specific provider (admin only)
 *   userId (optional)   - filter by specific customer/user
 */
export const getDayIncomeProvider = catchAsync(async (req, res) => {
  let providerId = req.user._id;
  const { washerId, userId } = req.query;

  // If washerId is provided, only admin can access other providers' data
  if (washerId) {
    if (req.user?.role !== "admin") {
      throw new AppError(httpStatus.FORBIDDEN, "Only admin can view other providers' income.");
    }
    if (!mongoose.Types.ObjectId.isValid(washerId)) {
      throw new AppError(httpStatus.BAD_REQUEST, "Invalid washerId");
    }
    providerId = washerId;
  } else if (req.user?.role !== "provider" && req.user?.role !== "admin") {
    throw new AppError(httpStatus.FORBIDDEN, "Access denied. Provider or Admin only.");
  }

  // Get start and end of today (UTC)
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  
  const tomorrow = new Date(today);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);

  // Build query filter
  const filter = {
    provider: providerId,
    status: "completed",
    completedAt: {
      $gte: today,
      $lt: tomorrow,
    },
  };

  if (userId) {
    if (!mongoose.Types.ObjectId.isValid(userId)) {
      throw new AppError(httpStatus.BAD_REQUEST, "Invalid userId");
    }
    filter.user = userId;
  }

  // Query completed bookings for this provider on today's date
  const bookings = await Booking.find(filter).select("user finalPrice discountPrice price createdAt completedAt");

  // Calculate totals
  const totalIncome = bookings.reduce((sum, booking) => sum + (booking.finalPrice || 0), 0);
  const totalDiscount = bookings.reduce((sum, booking) => sum + (booking.discountPrice || 0), 0);
  const totalOriginal = bookings.reduce((sum, booking) => sum + (booking.price || 0), 0);
  const bookingCount = bookings.length;

  // Get tips earned today
  const bookingIds = bookings.map((booking) => booking._id);
  const tipsToday = await paymentInfo.find({
    type: "tips",
    paymentStatus: "complete",
    $or: [
      { providerId },
      { bookingId: { $in: bookingIds } },
    ],
    createdAt: {
      $gte: today,
      $lt: tomorrow,
    },
  });

  const totalTipsToday = tipsToday.reduce((sum, tip) => sum + (tip.price || 0), 0);
  
  // Include tips in total income
  const totalIncomeWithTips = totalIncome + totalTipsToday;

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Today's income fetched successfully",
    data: {
      date: today.toISOString().split("T")[0],
      totalIncome: totalIncomeWithTips,
      totalOriginal,
      totalDiscount,
      totalTipsToday,
      bookingCount,
      bookings: bookings.map((b) => ({
        bookingId: b._id,
        userId: b.user,
        originalPrice: b.price,
        discount: b.discountPrice,
        finalPrice: b.finalPrice,
        completedAt: b.completedAt,
      })),
    },
  });
});

/**
 * GET /api/v1/washers/income/weekly
 * Returns the provider's earnings for the current week (Monday to Sunday).
 * Query params:
 *   washerId (optional) - filter by specific provider (admin only)
 *   userId (optional)   - filter by specific customer/user
 */
export const getWeeklyIncomeProvider = catchAsync(async (req, res) => {
  let providerId = req.user._id;
  const { washerId, userId } = req.query;

  // If washerId is provided, only admin can access other providers' data
  if (washerId) {
    if (req.user?.role !== "admin") {
      throw new AppError(httpStatus.FORBIDDEN, "Only admin can view other providers' income.");
    }
    if (!mongoose.Types.ObjectId.isValid(washerId)) {
      throw new AppError(httpStatus.BAD_REQUEST, "Invalid washerId");
    }
    providerId = washerId;
  } else if (req.user?.role !== "provider" && req.user?.role !== "admin") {
    throw new AppError(httpStatus.FORBIDDEN, "Access denied. Provider or Admin only.");
  }

  // Get current date
  const now = new Date();
  const currentDay = now.getUTCDay(); // 0 = Sunday, 1 = Monday, ..., 6 = Saturday

  // Calculate start of week (Monday)
  const startOfWeek = new Date(now);
  startOfWeek.setUTCDate(now.getUTCDate() - (currentDay === 0 ? 6 : currentDay - 1));
  startOfWeek.setUTCHours(0, 0, 0, 0);

  // Calculate end of week (Sunday) - 7 days from start
  const endOfWeek = new Date(startOfWeek);
  endOfWeek.setUTCDate(startOfWeek.getUTCDate() + 7);

  // Build query filter
  const filter = {
    provider: providerId,
    status: "completed",
    completedAt: {
      $gte: startOfWeek,
      $lt: endOfWeek,
    },
  };

  if (userId) {
    if (!mongoose.Types.ObjectId.isValid(userId)) {
      throw new AppError(httpStatus.BAD_REQUEST, "Invalid userId");
    }
    filter.user = userId;
  }

  // Query completed bookings for this provider in the current week
  const bookings = await Booking.find(filter).select("user finalPrice discountPrice price createdAt completedAt");

  // Calculate totals
  const totalIncome = bookings.reduce((sum, booking) => sum + (booking.finalPrice || 0), 0);
  const totalDiscount = bookings.reduce((sum, booking) => sum + (booking.discountPrice || 0), 0);
  const totalOriginal = bookings.reduce((sum, booking) => sum + (booking.price || 0), 0);
  const bookingCount = bookings.length;

  // Get tips earned this week
  const bookingIds = bookings.map((booking) => booking._id);
  const tipsThisWeek = await paymentInfo.find({
    type: "tips",
    paymentStatus: "complete",
    $or: [
      { providerId },
      { bookingId: { $in: bookingIds } },
    ],
    createdAt: {
      $gte: startOfWeek,
      $lt: endOfWeek,
    },
  });

  const totalTipsWeekly = tipsThisWeek.reduce((sum, tip) => sum + (tip.price || 0), 0);
  
  // Include tips in total income
  const totalIncomeWithTips = totalIncome + totalTipsWeekly;

  // Group by day for detailed breakdown with all bookings per day
  const dailyBreakdown = {};
  bookings.forEach((booking) => {
    const dayStr = new Date(booking.completedAt).toISOString().split("T")[0];
    if (!dailyBreakdown[dayStr]) {
      dailyBreakdown[dayStr] = {
        date: dayStr,
        count: 0,
        income: 0,
        discount: 0,
        original: 0,
        bookings: [],
      };
    }
    dailyBreakdown[dayStr].count += 1;
    dailyBreakdown[dayStr].income += booking.finalPrice || 0;
    dailyBreakdown[dayStr].discount += booking.discountPrice || 0;
    dailyBreakdown[dayStr].original += booking.price || 0;
    dailyBreakdown[dayStr].bookings.push({
      bookingId: booking._id,
      userId: booking.user,
      originalPrice: booking.price,
      discount: booking.discountPrice,
      finalPrice: booking.finalPrice,
      completedAt: booking.completedAt,
    });
  });

  // Convert to array sorted by date
  const dailyBreakdownArray = Object.values(dailyBreakdown).sort(
    (a, b) => new Date(a.date) - new Date(b.date)
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Weekly income fetched successfully",
    data: {
      weekStart: startOfWeek.toISOString().split("T")[0],
      weekEnd: new Date(endOfWeek.getTime() - 1).toISOString().split("T")[0],
      totalIncome: totalIncomeWithTips,
      totalOriginal,
      totalDiscount,
      totalTipsWeekly,
      bookingCount,
      dailyBreakdown: dailyBreakdownArray,
    },
  });
});
/**
 * GET /washers/training/modules
 * Provider Academy ki maujooda list — admin jo bhi upload/reorder/mandatory
 * kare, ye endpoint hamesha taaza data deta hai. Har module ke sath ye bhi
 * bata deta hai ke YE provider isay complete kar chuka hai ya nahi (aur
 * agar admin ne training reset ki ho to us tareekh ke baad ka hi ginte hain).
 */
export const getTrainingModules = catchAsync(async (req, res) => {
  const provider = await User.findById(req.user._id).select("trainingResetAt");

  const modules = await TrainingModule.find({ isActive: true, audience: { $ne: "customer" } })
    .sort({ order: 1 })
    .lean();

  const completionQuery = {
    provider: req.user._id,
    type: "training_module",
  };
  if (provider?.trainingResetAt) {
    completionQuery.createdAt = { $gte: provider.trainingResetAt };
  }

  const completions = await ProviderAcceptance.find(completionQuery)
    .select("moduleId")
    .lean();
  const completedModuleIds = new Set(completions.map((c) => c.moduleId));

  const result = modules.map((m) => ({
    _id: m._id,
    title: m.title,
    description: m.description || "",
    topics: m.topics,
    videoUrl: m.videoUrl,
    durationSeconds: m.durationSeconds,
    order: m.order,
    isMandatory: m.isMandatory,
    isCompleted: completedModuleIds.has(m._id.toString()),
  }));

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Training modules fetched",
    data: result,
  });
});

/**
 * POST /washers/verify-postcode
 * Body: { postcode }
 * UK postcode ko validate karta hai aur uski city/county/coordinates
 * wapas deta hai — provider address form khud-ba-khud check/fill kar
 * sakta hai. postcodes.io use kiya hai (Google Maps ki jagah): ye free,
 * open UK postcode dataset hai, koi API key ya billing setup nahi chahiye.
 */
export const verifyPostcode = catchAsync(async (req, res) => {
  const { postcode } = req.body || {};

  if (!postcode || typeof postcode !== "string" || !postcode.trim()) {
    throw new AppError(httpStatus.BAD_REQUEST, "postcode is required");
  }

  const cleaned = postcode.trim().replace(/\s+/g, "");

  let response;
  try {
    response = await fetch(
      `https://api.postcodes.io/postcodes/${encodeURIComponent(cleaned)}`
    );
  } catch (err) {
    throw new AppError(
      httpStatus.SERVICE_UNAVAILABLE,
      "Could not reach the postcode lookup service. Please try again."
    );
  }

  if (response.status === 404) {
    sendResponse(res, {
      statusCode: httpStatus.OK,
      success: true,
      message: "Postcode not found",
      data: { valid: false },
    });
    return;
  }

  if (!response.ok) {
    throw new AppError(
      httpStatus.SERVICE_UNAVAILABLE,
      "Postcode lookup failed. Please try again."
    );
  }

  const payload = await response.json();
  const result = payload?.result;

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Postcode verified",
    data: {
      valid: true,
      postcode: result?.postcode,
      city: result?.admin_district || result?.parish || "",
      county: result?.admin_county || result?.region || "",
      country: result?.country || "England",
      latitude: result?.latitude,
      longitude: result?.longitude,
    },
  });
});

/**
 * GET /washers/notifications
 * Provider ki apni notifications — jaise admin ke bheje huye reminders.
 * Newest pehle. unreadCount bhi deta hai taake badge dikha sakein.
 */
export const getMyNotifications = catchAsync(async (req, res) => {
  const notifications = await Notification.find({ recipient: req.user._id })
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();

  const unreadCount = await Notification.countDocuments({
    recipient: req.user._id,
    isRead: false,
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Notifications fetched",
    data: { notifications, unreadCount },
  });
});

/**
 * PATCH /washers/notifications/read-all
 * Provider notification tab kholte hi call hota hai — sab read mark ho
 * jati hain, badge saaf ho jata hai.
 */
export const markAllNotificationsRead = catchAsync(async (req, res) => {
  await Notification.updateMany(
    { recipient: req.user._id, isRead: false },
    { $set: { isRead: true } }
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Notifications marked as read",
    data: null,
  });
});

// ════════════════════════════════════════════════════════════════════════
// WALLET — provider ki apni earnings, payouts, aur booking-level breakdown.
// ════════════════════════════════════════════════════════════════════════

const asMoney = (amount) => Math.round((Number(amount) || 0) * 100) / 100;

const getPlatformSettingsDoc = async () =>
  PlatformSetting.findOneAndUpdate(
    { key: "global" },
    { $setOnInsert: { key: "global" } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

/**
 * Ek booking ki gross value se provider ka net (commission minus) hissa
 * nikalta hai. Sab wallet endpoints yehi ek jagah se rate leti hain —
 * admin jab chahe Settings se rate badle, sab khud update ho jata hai.
 */
const getStripe = () =>
  new Stripe(process.env.STRIPE_SECRET_KEY, {
    apiVersion: process.env.STRIPE_API_VERSION || "2025-11-17.clover",
  });

const netProviderShare = (grossAmount, commissionRate) =>
  asMoney(grossAmount * (1 - commissionRate));

/**
 * GET /washers/wallet/summary
 * Available balance, pending balance, lifetime earnings, this week, today,
 * tips, commission rate, aur total jobs — sab NET (commission minus) hain.
 */
export const getWalletSummary = catchAsync(async (req, res) => {
  const providerId = req.user._id;
  // Bank account last 4 digits for display
  const provider = await User.findById(providerId).select("bankDetails").lean();
  const accountNumber = provider?.bankDetails?.accountNumber || "";
  const bankLast4 = accountNumber.length >= 4 ? accountNumber.slice(-4) : "";
  const bankName = provider?.bankDetails?.bankName || "";

  // Saara lifetime hisaab ab ek hi jagah se (money.util) — commission
  // snapshot par, tips shamil, refund reversals aur dispute holds
  // ghata kar. Admin page aur dashboard bhi yahi hisaab parhte hain.
  const balances = await computeProviderBalances(providerId);

  // Is hafte / aaj ki earnings — snapshot-aware per-booking nets.
  const now = new Date();
  const todayStart = new Date(now);
  todayStart.setUTCHours(0, 0, 0, 0);
  const currentDay = now.getUTCDay();
  const weekStart = new Date(now);
  weekStart.setUTCDate(now.getUTCDate() - (currentDay === 0 ? 6 : currentDay - 1));
  weekStart.setUTCHours(0, 0, 0, 0);

  const periodNet = async (from) => {
    const rows = await Booking.find({
      provider: providerId,
      status: "completed",
      completedAt: { $gte: from },
    })
      .select("finalPrice price providerNetAmount")
      .lean();
    return asMoney(
      rows.reduce(
        (sum, booking) => sum + bookingNetAmount(booking, balances.commissionRate),
        0
      )
    );
  };
  const [weekNet, todayNet] = await Promise.all([
    periodNet(weekStart),
    periodNet(todayStart),
  ]);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Wallet summary fetched",
    data: {
      availableBalance: balances.available,
      pendingBalance: balances.allocated,
      lifetimeEarnings: asMoney(balances.net + balances.tips),
      thisWeekEarnings: weekNet,
      todayEarnings: todayNet,
      totalTips: balances.tips,
      commissionRate: balances.commissionRate,
      totalJobsCompleted: balances.jobsCompleted,
      heldAmount: balances.heldAmount,
      totalPaidOut: balances.paidOut,
      bankLast4,
      bankName,
    },
  });
});

/**
 * GET /washers/wallet/payouts
 * Provider ki apni payout history — Payout collection se, jo admin
 * banata hai. Sabse pehla "pending"/"processing" record hi "next payout"
 * hai — koi fixed schedule nahi manaya gaya, jo asal mein bana hai wohi
 * dikhaya jata hai.
 */
export const getWalletPayouts = catchAsync(async (req, res) => {
  const providerId = req.user._id;

  const payouts = await Payout.find({ provider: providerId })
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();

  const nextPayout =
    payouts.find((p) => ["pending", "processing"].includes(p.status)) || null;
  const lastPaidPayout = payouts.find((p) => p.status === "paid") || null;

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Payout history fetched",
    data: {
      payouts,
      nextPayout: nextPayout
        ? { date: nextPayout.payoutDate, status: nextPayout.status, amount: nextPayout.amount }
        : null,
      lastPayout: lastPaidPayout
        ? { date: lastPaidPayout.paidAt, amount: lastPaidPayout.amount }
        : null,
    },
  });
});

/**
 * GET /washers/wallet/earnings?period=today|week|month|custom&from=&to=
 * Har booking ka poora breakdown — service, gross price, provider ka
 * hissa, OWVO commission, tip, tareekh.
 */
export const getWalletEarnings = catchAsync(async (req, res) => {
  const providerId = req.user._id;
  const { period = "week", from, to } = req.query;

  const settings = await getPlatformSettingsDoc();
  const commissionRate = Number(settings.commissionRate) || 0.25;

  const now = new Date();
  let rangeStart;
  let rangeEnd = now;

  if (period === "today") {
    rangeStart = new Date(now);
    rangeStart.setUTCHours(0, 0, 0, 0);
  } else if (period === "month") {
    rangeStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  } else if (period === "custom") {
    if (!from || !to) {
      throw new AppError(httpStatus.BAD_REQUEST, "from and to are required for a custom range");
    }
    rangeStart = new Date(from);
    rangeEnd = new Date(to);
    if (isNaN(rangeStart.getTime()) || isNaN(rangeEnd.getTime())) {
      throw new AppError(httpStatus.BAD_REQUEST, "Invalid from/to date");
    }
  } else {
    // default: this week (Monday-based, matches the rest of the app)
    const currentDay = now.getUTCDay();
    rangeStart = new Date(now);
    rangeStart.setUTCDate(now.getUTCDate() - (currentDay === 0 ? 6 : currentDay - 1));
    rangeStart.setUTCHours(0, 0, 0, 0);
  }

  const bookings = await Booking.find({
    provider: providerId,
    status: "completed",
    completedAt: { $gte: rangeStart, $lte: rangeEnd },
  })
    .populate("service", "title")
    .sort({ completedAt: -1 })
    .lean();

  const bookingIds = bookings.map((b) => b._id);
  const tips = await paymentInfo
    .find({
      type: "tips",
      paymentStatus: "complete",
      bookingId: { $in: bookingIds },
    })
    .lean();
  const tipByBooking = new Map(tips.map((t) => [String(t.bookingId), t.price || 0]));

  const rows = bookings.map((booking) => {
    const gross = booking.finalPrice || 0;
    // Snapshot ho to wohi hisaab jo booking complete hone par laga tha.
    const hasSnapshot =
      booking.providerNetAmount !== null &&
      booking.providerNetAmount !== undefined;
    const commissionAmount = hasSnapshot
      ? asMoney(booking.commissionAmount)
      : asMoney(gross * (booking.commissionRate ?? commissionRate));
    const providerEarning = hasSnapshot
      ? asMoney(booking.providerNetAmount)
      : asMoney(gross - commissionAmount);
    const tip = asMoney(tipByBooking.get(String(booking._id)) || 0);

    return {
      bookingId: booking._id,
      serviceName: booking.service?.title || "Service",
      servicePrice: gross,
      providerEarning,
      commissionAmount,
      tip,
      completedAt: booking.completedAt,
      // Completed booking ka matlab hai payment pehle hi settle ho chuka
      // hai (booking flow payment-first hai) — koi alag paymentStatus
      // field Booking model mein nahi hai.
      paymentStatus: "paid",
    };
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Earnings breakdown fetched",
    data: {
      period,
      from: rangeStart,
      to: rangeEnd,
      commissionRate,
      rows,
    },
  });
});

/**
 * GET /washers/wallet/statement.pdf?type=earnings|payout|tax
 *     &period=today|week|month|custom&from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * Provider ki apni statement PDF (streamed). Hisaab bilkul wohi jo
 * GET /washers/wallet/earnings ka hai: completed bookings, finalPrice
 * gross, booking par stamped commission snapshot (na ho to maujooda
 * platform rate), tips paymentInfo se. Us ke upar asal Refund ledger
 * (earning reversals), EarningAdjustment (bonus/deduction) aur Payout
 * records shamil hain — koi dummy figure nahi, khaali period par £0.00.
 */
export const getWalletStatementPdf = catchAsync(async (req, res) => {
  if (req.user?.role !== "provider") {
    throw new AppError(httpStatus.FORBIDDEN, "Provider only");
  }
  const providerId = req.user._id;
  const type = (req.query.type || "earnings").toString();
  const period = (req.query.period || "week").toString();
  const { from, to } = req.query;

  if (!["earnings", "payout", "tax"].includes(type)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "type must be earnings, payout or tax"
    );
  }
  if (!["today", "week", "month", "custom"].includes(period)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "period must be today, week, month or custom"
    );
  }

  // Range bilkul getWalletEarnings jaisa (UTC): today = aaj 00:00 UTC se
  // ab tak, week = Monday 00:00 UTC se, month = mahine ki 1 tareekh se.
  const now = new Date();
  let rangeStart;
  let rangeEnd = now;
  let periodLabel;

  if (period === "today") {
    rangeStart = new Date(now);
    rangeStart.setUTCHours(0, 0, 0, 0);
    periodLabel = "Today";
  } else if (period === "month") {
    rangeStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    periodLabel = "This Month";
  } else if (period === "custom") {
    if (!from || !to) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "from and to are required for a custom range"
      );
    }
    rangeStart = new Date(from);
    rangeEnd = new Date(to);
    if (isNaN(rangeStart.getTime()) || isNaN(rangeEnd.getTime())) {
      throw new AppError(httpStatus.BAD_REQUEST, "Invalid from/to date");
    }
    // Sirf tareekh (YYYY-MM-DD) di ho to "to" wala din poora shamil hai —
    // warna us din ki washes statement se ghayb ho jati.
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(to).trim())) {
      rangeEnd.setUTCHours(23, 59, 59, 999);
    }
    if (rangeStart > rangeEnd) {
      throw new AppError(httpStatus.BAD_REQUEST, "from must be before to");
    }
    if (rangeEnd - rangeStart > 5 * 366 * 24 * 60 * 60 * 1000) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Custom range cannot be longer than 5 years"
      );
    }
    periodLabel = "Custom Period";
  } else {
    const currentDay = now.getUTCDay();
    rangeStart = new Date(now);
    rangeStart.setUTCDate(now.getUTCDate() - (currentDay === 0 ? 6 : currentDay - 1));
    rangeStart.setUTCHours(0, 0, 0, 0);
    periodLabel = "This Week";
  }

  const provider = await User.findById(providerId).select(
    "name email role providerAddress serviceLocationAddress residentialAddress bankAccounts bankDetails"
  );
  if (!provider) {
    throw new AppError(httpStatus.NOT_FOUND, "Provider not found");
  }
  // Legacy single bankDetails ko multi-bank shakal me laa kar default
  // verified account pakka kar lo (cashout wala hi rasta).
  await ensureBankAccounts(provider);
  const defaultBank = defaultVerifiedBankAccount(provider);
  const bankLabel = defaultBank
    ? [
        defaultBank.bankName || "Bank",
        maskBankAccountNumber(defaultBank),
        maskBankSortCode(defaultBank)
          ? `Sort code ${maskBankSortCode(defaultBank)}`
          : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : "No verified bank account on file";

  const settings = await getPlatformSettingsDoc();
  const commissionRate = Number(settings.commissionRate) || 0.25;

  const [bookings, refunds, adjustments, payouts] = await Promise.all([
    Booking.find({
      provider: providerId,
      status: "completed",
      completedAt: { $gte: rangeStart, $lte: rangeEnd },
    })
      .populate("service", "title")
      .sort({ completedAt: 1 })
      .lean(),
    // Refund ledger hi sach hai (money.util bhi yehi parhta hai) —
    // booking.refund purana summary hai, alag se ginne par double count hoga.
    Refund.find({
      provider: providerId,
      status: "refunded",
      $or: [
        { refundedAt: { $gte: rangeStart, $lte: rangeEnd } },
        {
          refundedAt: null,
          createdAt: { $gte: rangeStart, $lte: rangeEnd },
        },
      ],
    })
      .sort({ refundedAt: 1, createdAt: 1 })
      .lean(),
    EarningAdjustment.find({
      provider: providerId,
      createdAt: { $gte: rangeStart, $lte: rangeEnd },
    })
      .sort({ createdAt: 1 })
      .lean(),
    Payout.find({
      provider: providerId,
      $or: [
        { paidAt: { $gte: rangeStart, $lte: rangeEnd } },
        { payoutDate: { $gte: rangeStart, $lte: rangeEnd } },
        { createdAt: { $gte: rangeStart, $lte: rangeEnd } },
      ],
    })
      .sort({ createdAt: 1 })
      .lean(),
  ]);

  const bookingIds = bookings.map((b) => b._id);
  const tips = await paymentInfo
    .find({
      type: "tips",
      paymentStatus: "complete",
      bookingId: { $in: bookingIds },
    })
    .lean();
  const tipByBooking = new Map(tips.map((t) => [String(t.bookingId), t.price || 0]));

  // Har booking ka hisaab getWalletEarnings se lafz-ba-lafz wohi.
  let grossTotal = 0;
  let commissionTotal = 0;
  let tipsTotal = 0;
  let providerEarningsTotal = 0;
  const rows = bookings.map((booking) => {
    const gross = booking.finalPrice || 0;
    const hasSnapshot =
      booking.providerNetAmount !== null &&
      booking.providerNetAmount !== undefined;
    const commissionAmount = hasSnapshot
      ? asMoney(booking.commissionAmount)
      : asMoney(gross * (booking.commissionRate ?? commissionRate));
    const providerEarning = hasSnapshot
      ? asMoney(booking.providerNetAmount)
      : asMoney(gross - commissionAmount);
    const tip = asMoney(tipByBooking.get(String(booking._id)) || 0);
    // Stamped rate: booking par likha ho to wohi, warna snapshot
    // amount se nikala hua asal rate, warna maujooda platform rate.
    const stampedRate =
      booking.commissionRate !== null && booking.commissionRate !== undefined
        ? booking.commissionRate
        : hasSnapshot && gross > 0
          ? commissionAmount / gross
          : commissionRate;

    grossTotal = asMoney(grossTotal + gross);
    commissionTotal = asMoney(commissionTotal + commissionAmount);
    tipsTotal = asMoney(tipsTotal + tip);
    providerEarningsTotal = asMoney(providerEarningsTotal + providerEarning);

    return {
      date: booking.completedAt,
      serviceName: booking.service?.title || "Service",
      price: asMoney(gross),
      commissionRate: stampedRate,
      commissionAmount,
      tip,
      net: asMoney(providerEarning + tip),
      providerEarning,
    };
  });

  const refundRows = refunds.map((refund) => ({
    date: refund.refundedAt || refund.createdAt,
    amount: asMoney(refund.amount),
    // Provider ki kamai se asal katauti sirf earning reversal hai.
    reversalAmount: ["reversed", "adjusted"].includes(
      refund.earningReversal?.status
    )
      ? asMoney(refund.earningReversal?.amount || 0)
      : 0,
    reason: refund.reason || refund.reasonCategory || "",
  }));
  const refundReversalTotal = asMoney(
    refundRows.reduce((sum, r) => sum + r.reversalAmount, 0)
  );
  const refundedToCustomers = asMoney(
    refundRows.reduce((sum, r) => sum + r.amount, 0)
  );

  const adjustmentRows = adjustments.map((adj) => ({
    date: adj.createdAt,
    type: adj.type,
    amount: asMoney(adj.amount),
    reason: adj.reason || "",
  }));
  const adjustmentsNet = asMoney(
    adjustmentRows.reduce(
      (sum, a) => sum + (a.type === "deduction" ? -a.amount : a.amount),
      0
    )
  );

  const netEarnings = asMoney(
    providerEarningsTotal + tipsTotal - refundReversalTotal + adjustmentsNet
  );

  // Payout ki asal tareekh: paidAt, warna payoutDate, warna createdAt.
  const payoutRows = payouts
    .map((payout) => ({
      date: payout.paidAt || payout.payoutDate || payout.createdAt,
      amount: asMoney(payout.amount),
      status: payout.status || "pending",
      bankLabel: [
        payout.bankSnapshot?.bankName || "",
        payout.bankSnapshot?.accountNumberMasked || "",
        payout.bankSnapshot?.sortCodeMasked
          ? `Sort code ${payout.bankSnapshot.sortCodeMasked}`
          : "",
      ]
        .filter(Boolean)
        .join(" · "),
    }))
    .filter((p) => p.date >= rangeStart && p.date <= rangeEnd)
    .sort((a, b) => new Date(a.date) - new Date(b.date))
    .map((p) => ({
      ...p,
      status: p.status.charAt(0).toUpperCase() + p.status.slice(1),
    }));
  const paidPayouts = payoutRows.filter((p) => p.status === "Paid");
  const pendingPayouts = payoutRows.filter((p) =>
    ["Pending", "Processing"].includes(p.status)
  );

  // Tax: range ke har mahine ka total, khaali mahina bhi £0.00 ke saath.
  const months = [];
  if (type === "tax") {
    const cursor = new Date(
      Date.UTC(rangeStart.getUTCFullYear(), rangeStart.getUTCMonth(), 1)
    );
    const lastMonth = new Date(
      Date.UTC(rangeEnd.getUTCFullYear(), rangeEnd.getUTCMonth(), 1)
    );
    while (cursor <= lastMonth) {
      months.push({
        key: `${cursor.getUTCFullYear()}-${cursor.getUTCMonth()}`,
        label: cursor.toLocaleDateString("en-GB", {
          month: "long",
          year: "numeric",
          timeZone: "UTC",
        }),
        washes: 0,
        gross: 0,
        commission: 0,
        tips: 0,
        net: 0,
      });
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    const monthByKey = new Map(months.map((m) => [m.key, m]));
    for (const row of rows) {
      const completed = new Date(row.date);
      const month = monthByKey.get(
        `${completed.getUTCFullYear()}-${completed.getUTCMonth()}`
      );
      if (!month) continue;
      month.washes += 1;
      month.gross = asMoney(month.gross + row.price);
      month.commission = asMoney(month.commission + row.commissionAmount);
      month.tips = asMoney(month.tips + row.tip);
      month.net = asMoney(month.net + row.net);
    }
  }

  const pa = provider.providerAddress || {};
  const sa = provider.serviceLocationAddress || {};
  const addressLines = pa.streetAddress
    ? [
        pa.streetAddress,
        [pa.city, pa.postcode].filter(Boolean).join(" "),
        pa.country || "",
      ].filter(Boolean)
    : sa.streetAddress
      ? [sa.streetAddress, [sa.city, sa.postcode].filter(Boolean).join(" ")].filter(Boolean)
      : provider.residentialAddress
        ? [provider.residentialAddress]
        : ["Address not on file"];

  const titles = {
    earnings: "Earnings Statement",
    payout: "Payout Statement",
    tax: "Tax Summary Statement",
  };
  const stamp = (d) => d.toISOString().slice(0, 10).replace(/-/g, "");
  const filename = `owvo-${type}-statement-${stamp(rangeStart)}-${stamp(rangeEnd)}.pdf`;

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Cache-Control", "no-store");

  await renderStatementPdf(
    {
      type,
      title: titles[type],
      periodLabel,
      rangeStart,
      rangeEnd,
      generatedAt: now,
      provider: {
        name: provider.name || "Provider",
        addressLines,
        // User model me koi provider code field nahi hai — asal ID hi hai.
        id: String(provider._id),
        email: provider.email || "",
      },
      summary: {
        completedWashes: rows.length,
        gross: grossTotal,
        commission: commissionTotal,
        tips: tipsTotal,
        providerEarnings: providerEarningsTotal,
        refundReversalTotal,
        refundCount: refundRows.length,
        refundedToCustomers,
        adjustmentsNet,
        adjustmentCount: adjustmentRows.length,
        netEarnings,
        payoutsPaidTotal: asMoney(
          paidPayouts.reduce((sum, p) => sum + p.amount, 0)
        ),
        payoutsPaidCount: paidPayouts.length,
        payoutsPendingTotal: asMoney(
          pendingPayouts.reduce((sum, p) => sum + p.amount, 0)
        ),
        payoutsPendingCount: pendingPayouts.length,
        bankLabel,
      },
      rows,
      refunds: refundRows,
      adjustments: adjustmentRows,
      payouts: payoutRows,
      months,
    },
    res
  );
});

/**
 * POST /washers/wallet/email-statement
 * Body: { period: "today" | "week" | "month" }
 * Aaj ke, is hafte ke, ya is mahine ke earnings ka statement provider ke
 * apne registered email par bhejta hai. Wahi commission-split calculation
 * use karta hai jo /wallet/earnings mein hai — dono hamesha match karenge.
 */
export const emailWalletStatement = catchAsync(async (req, res) => {
  const providerId = req.user._id;
  const period = (req.body?.period || "month").toString();

  const provider = await User.findById(providerId).select("name email");
  if (!provider?.email) {
    throw new AppError(httpStatus.BAD_REQUEST, "No email address on file for this account");
  }

  const settings = await getPlatformSettingsDoc();
  const commissionRate = Number(settings.commissionRate) || 0.25;

  const now = new Date();
  let rangeStart;
  let periodLabel;
  if (period === "today") {
    rangeStart = new Date(now);
    rangeStart.setUTCHours(0, 0, 0, 0);
    periodLabel = "Today";
  } else if (period === "week") {
    const currentDay = now.getUTCDay();
    rangeStart = new Date(now);
    rangeStart.setUTCDate(now.getUTCDate() - (currentDay === 0 ? 6 : currentDay - 1));
    rangeStart.setUTCHours(0, 0, 0, 0);
    periodLabel = "This Week";
  } else {
    rangeStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    periodLabel = "This Month";
  }

  const bookings = await Booking.find({
    provider: providerId,
    status: "completed",
    completedAt: { $gte: rangeStart, $lte: now },
  })
    .populate("service", "title")
    .sort({ completedAt: -1 })
    .lean();

  let grossTotal = 0;
  let netTotal = 0;
  const rowsHtml = bookings
    .map((booking) => {
      const gross = booking.finalPrice || 0;
      const hasSnapshot =
        booking.providerNetAmount !== null &&
        booking.providerNetAmount !== undefined;
      const commission = hasSnapshot
        ? asMoney(booking.commissionAmount)
        : asMoney(gross * (booking.commissionRate ?? commissionRate));
      const net = hasSnapshot
        ? asMoney(booking.providerNetAmount)
        : asMoney(gross - commission);
      grossTotal += gross;
      netTotal += net;
      const dateLabel = booking.completedAt
        ? new Date(booking.completedAt).toLocaleDateString("en-GB")
        : "-";
      return `<tr>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;">${dateLabel}</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;">${booking.service?.title || "Service"}</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:right;">£${gross.toFixed(2)}</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:right;">-£${commission.toFixed(2)}</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:right;">£${net.toFixed(2)}</td>
      </tr>`;
    })
    .join("");

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;">
      <h2 style="color:#0b1420;">OWVO Earnings Statement — ${periodLabel}</h2>
      <p style="color:#636363;">Hi ${provider.name || "there"}, here is your earnings summary for ${periodLabel.toLowerCase()}.</p>
      <table style="width:100%;border-collapse:collapse;margin-top:16px;font-size:14px;">
        <thead>
          <tr style="background:#f3f4f6;">
            <th style="padding:8px;text-align:left;">Date</th>
            <th style="padding:8px;text-align:left;">Service</th>
            <th style="padding:8px;text-align:right;">Price</th>
            <th style="padding:8px;text-align:right;">OWVO Commission</th>
            <th style="padding:8px;text-align:right;">Your Earning</th>
          </tr>
        </thead>
        <tbody>${rowsHtml || '<tr><td colspan="5" style="padding:12px;color:#9ca3af;">No completed washes in this period.</td></tr>'}</tbody>
      </table>
      <p style="margin-top:18px;font-size:15px;">
        <strong>Total earned: £${asMoney(netTotal).toFixed(2)}</strong>
        (from £${asMoney(grossTotal).toFixed(2)} gross, ${bookings.length} job${bookings.length === 1 ? "" : "s"})
      </p>
      <p style="color:#9ca3af;font-size:12px;margin-top:24px;">This is an automated statement from OWVO.</p>
    </div>
  `;

  await sendEmail(provider.email, `OWVO Earnings Statement — ${periodLabel}`, html);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Statement emailed",
    data: { email: provider.email, jobCount: bookings.length },
  });
});

/**
 * GET /washers/connect/status — Stripe Connect (automatic payouts)
 * ki halat. Account bana ho to Stripe se taza halat bhi sync hoti
 * hai, taake app dobara khulte hi sahi status dikhe.
 */
export const getConnectStatus = catchAsync(async (req, res) => {
  const provider = await User.findById(req.user._id).select(
    "stripeConnect payoutMode"
  );
  let connect = provider?.stripeConnect || {};
  if (connect.accountId) {
    try {
      const account = await getStripe().accounts.retrieve(connect.accountId);
      provider.stripeConnect.payoutsEnabled = !!account.payouts_enabled;
      provider.stripeConnect.onboardingComplete = !!(
        account.details_submitted && account.payouts_enabled
      );
      await provider.save();
      connect = provider.stripeConnect;
    } catch (error) {
      console.error("Connect status sync failed:", error?.message || error);
    }
  }
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Connect status fetched",
    data: {
      accountId: connect.accountId || "",
      connected: !!connect.accountId,
      payoutsEnabled: !!connect.payoutsEnabled,
      onboardingComplete: !!connect.onboardingComplete,
      payoutMode: provider?.payoutMode || "auto",
    },
  });
});

/**
 * POST /washers/connect/onboarding — Stripe ka hosted setup page.
 * Pehli dafa provider ka Connect account banta hai; link har dafa
 * naya banta hai (links expire hote hain). Bank aur ID ki tafseel
 * provider Stripe par deta hai — hum kuch store nahi karte,
 * verification bhi Stripe ki hoti hai.
 */
export const createConnectOnboarding = catchAsync(async (req, res) => {
  if (req.user?.role !== "provider") {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Only providers can set up payouts"
    );
  }
  const provider = await User.findById(req.user._id);
  if (!provider.stripeConnect?.accountId) {
    const account = await getStripe().accounts.create({
      type: "express",
      country: "GB",
      email: provider.email,
      business_type: "individual",
      capabilities: { transfers: { requested: true } },
    });
    provider.stripeConnect.accountId = account.id;
    await provider.save();
  }
  const link = await getStripe().accountLinks.create({
    account: provider.stripeConnect.accountId,
    refresh_url:
      process.env.CONNECT_ONBOARDING_REFRESH_URL ||
      "https://owvo-dashboard.netlify.app/",
    return_url:
      process.env.CONNECT_ONBOARDING_RETURN_URL ||
      "https://owvo-dashboard.netlify.app/",
    type: "account_onboarding",
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Onboarding link created",
    data: { url: link.url, expiresAt: link.expires_at },
  });
});

export const getWasherSlots = catchAsync(async (req, res) => {
  const date = (req.query.date || "").toString();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "date query param is required (YYYY-MM-DD)"
    );
  }
  const washer = await User.findById(req.params.id).select(
    "role availability"
  );
  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Provider not found");
  }
  const durationMin = Math.min(
    Math.max(parseInt(req.query.durationMin, 10) || 60, 15),
    240
  );
  const data = await computeSlotsForDate(washer, date, durationMin);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Slots fetched",
    data,
  });
});

/**
 * GET /api/v1/washers/me/schedule?date=YYYY-MM-DD
 * Provider ke Reservations screen ke "My Schedule" view ke liye:
 * us London din ke working-hours slots, har slot ke sath halat
 * (available / booked / past) aur booked slot par booking ka khulasa.
 */
export const getMySchedule = catchAsync(async (req, res) => {
  if (req.user?.role !== "provider") {
    throw new AppError(httpStatus.FORBIDDEN, "Provider only");
  }
  const date = (req.query.date || "").toString();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "date query param is required (YYYY-MM-DD)"
    );
  }
  const provider = await User.findById(req.user._id).select("availability");
  if (!provider) {
    throw new AppError(httpStatus.NOT_FOUND, "Provider not found");
  }
  const schedule = scheduleForDate(provider, date);
  if (!schedule.enabled) {
    return sendResponse(res, {
      statusCode: httpStatus.OK,
      success: true,
      message: "Schedule fetched",
      data: { date, closed: true, slots: [] },
    });
  }

  const { startUtc, endUtc, offsetMs } = londonDayRangeUtc(date);
  const dayStart = new Date(startUtc);
  const dayEnd = new Date(endUtc);
  const bookings = await Booking.find({
    provider: req.user._id,
    status: { $in: ["pending", "accepted", "arrived", "ongoing"] },
    $or: [
      { scheduledAt: { $gte: dayStart, $lt: dayEnd } },
      { bookingDate: { $gte: dayStart, $lt: dayEnd } },
    ],
  })
    .populate("user", "name")
    .populate("service", "title durationMinutes serviceType")
    .lean();
  const busy = bookings.map((booking) => {
    const start = new Date(booking.scheduledAt || booking.bookingDate).getTime();
    return {
      start,
      end: start + serviceDurationMin(booking.service) * 60000,
      booking,
    };
  });

  const toMinutes = (value, fallback) => {
    const [h, m] = (value || "").toString().split(":").map(Number);
    if (Number.isFinite(h) && Number.isFinite(m)) return h * 60 + m;
    const [fh, fm] = fallback.split(":").map(Number);
    return fh * 60 + fm;
  };
  const startMin = toMinutes(schedule.startTime, "08:00");
  const endMin = toMinutes(schedule.endTime, "17:30");
  const segments =
    startMin === endMin
      ? [[0, 24 * 60]]
      : endMin > startMin
        ? [[startMin, endMin]]
        : [
            [startMin, 24 * 60],
            [0, endMin],
          ];

  const now = Date.now();
  const slots = [];
  for (const [segStart, segEnd] of segments) {
    for (let minute = segStart; minute < segEnd; minute += 30) {
      const hh = String(Math.floor(minute / 60)).padStart(2, "0");
      const mm = String(minute % 60).padStart(2, "0");
      const slotStart = Date.parse(`${date}T${hh}:${mm}:00Z`) - offsetMs;
      const slotEnd = slotStart + 30 * 60000;
      const hit = busy.find(
        (b) => slotStart < b.end && b.start < slotEnd
      );
      const slot = {
        start: new Date(slotStart).toISOString(),
        label: `${hh}:${mm}`,
        state: hit ? "booked" : slotEnd <= now ? "past" : "available",
      };
      if (hit) {
        const b = hit.booking;
        const snap = b.vehicleSnapshot || {};
        const vehicleLabel = [snap.make, snap.model]
          .filter(Boolean)
          .join(" ")
          .trim();
        slot.booking = {
          id: b._id.toString(),
          customerName: b.user?.name || "Customer",
          serviceTitle: b.service?.title || "Wash",
          status: b.status,
          bookingType: b.bookingType || "now",
          price: b.finalPrice ?? b.price ?? 0,
          vehicleLabel,
          vehicleYear: snap.year || null,
          registrationNo: snap.registrationNo || "",
          vehicleImage: snap.image || "",
        };
      }
      slots.push(slot);
    }
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Schedule fetched",
    data: { date, closed: false, slots },
  });
});
