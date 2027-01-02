import httpStatus from "http-status";
import mongoose from "mongoose";
import AppError from "../errors/AppError.js";
import { Addon } from "../model/addon.model.js";
import { Booking } from "../model/booking.model.js";
import {
  applyCommissionSnapshot,
  getCurrentCommissionRate,
} from "../utils/money.util.js";
import { Coupon } from "../model/coupon.model.js";
import { Receipt } from "../model/receipt.model.js";
import { Service } from "../model/service.model.js";
import { User } from "../model/user.model.js";
import { Vehicle } from "../model/vehicle.model.js";
import { broadcast, emitToUser } from "../socket/socket.js";
import { recordActivity } from "../utils/activityLog.util.js";
import { isProviderCovered } from "../utils/serviceArea.util.js";
import { notifyUser } from "../utils/fcm.util.js";
import { isProviderAvailableNow } from "../utils/availability.util.js";
import {
  LATER_FREE_CANCEL_MIN,
  LATER_MAX_ADVANCE_DAYS,
  LATER_MIN_ADVANCE_MIN,
  LATER_RESPONSE_CUTOFF_MIN,
  countDayBookings,
  dailyBookingCap,
  formatLondonDateTime,
  hasSlotConflict,
  isWithinScheduleLondon,
  refundLaterBookingInFull,
  serviceDurationMin,
} from "../utils/laterBooking.util.js";
import { syncProviderCompletedJobs } from "../utils/completedJobs.util.js";
import catchAsync from "../utils/catch.Async.js";
import { refreshProviderBusyState } from "../utils/providerBusy.util.js";
import { getTrafficEta } from "../utils/eta.util.js";
import sendResponse from "../utils/sendResponse.js";
import Stripe from "stripe";
import { paymentInfo } from "../model/payment.model.js";
import { Wallet } from "../model/wallet.model.js";
import {
  SEARCH_ROUND_SECONDS,
  asMoney,
  broadcastSearchRound,
  cancelSearchBooking,
  expireSearchRoundIfNeeded,
  isSearchBooking,
  providerSummary,
  resolveCatalogService,
  verifyAuthorisation,
} from "../utils/searchBooking.util.js";

const getStripe = () =>
  new Stripe(process.env.STRIPE_SECRET_KEY, {
    apiVersion: process.env.STRIPE_API_VERSION || "2025-11-17.clover",
  });

// Policies phase (2026-12-29): customer ki early-commencement
// darkhwast (14-day period ke andar service shuru karna — Customer
// Agreement Part E). Optional hai: purana app na bheje to requested
// false record hota hai, booking nahi rukti.
const normalizeEarlyCommencement = (input) => {
  if (!input || typeof input !== "object") {
    return { requested: false, policyVersion: "", requestedAt: null };
  }
  const requested = input.requested === true;
  return {
    requested,
    policyVersion: String(input.policyVersion || "").trim().slice(0, 50),
    requestedAt: requested ? new Date() : null,
  };
};
import { updateProgressOnBookingComplete } from "./opportunity.controller.js";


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

const toAdminBookingPayload = (booking, extras = {}) => ({
  bookingId: booking._id?.toString(),
  status: booking.status,
  userId: booking.user?._id?.toString?.() || booking.user?.toString?.(),
  providerId: booking.provider?._id?.toString?.() || booking.provider?.toString?.(),
  serviceId: booking.service?._id?.toString?.() || booking.service?.toString?.(),
  price: booking.finalPrice,
  currency: booking.currency,
  bookingDate: booking.bookingDate,
  createdAt: booking.createdAt,
  updatedAt: booking.updatedAt,
  ...extras,
});


export const createBooking = catchAsync(async (req, res) => {
  const userId = req.user._id;

  const {
    provider,
    service,
    couponCode,
    addonIds,
    address,
    bookingDate,
    payment,
    postalCode,
    vehicle,
    vehicleId,
    bookingType,
    earlyCommencement,
  } = req.body;

  const isLater = bookingType === "later";

  if (
    !provider ||
    !service ||
    !address ||
    !bookingDate
  ) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Missing required booking fields",
    );
  }

  const washer = await User.findById(provider);

  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }

  // Service Areas: provider ka wash postcode ACTIVE area me na ho to
  // booking nahi banti (customer ko saaf wajah milti hai).
  if (!(await isProviderCovered(washer))) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "This provider is not taking bookings in their area right now."
    );
  }

  // Later booking: provider ka abhi online/busy hona shart NAHI —
  // sirf tay shuda waqt ka schedule, advance window, rozana hadd
  // aur slot ka takrao check hota hai.
  let scheduledDate = null;
  if (isLater) {
    scheduledDate = new Date(bookingDate);
    if (Number.isNaN(scheduledDate.getTime())) {
      throw new AppError(httpStatus.BAD_REQUEST, "Invalid booking date");
    }
    const nowMs = Date.now();
    if (scheduledDate.getTime() < nowMs + LATER_MIN_ADVANCE_MIN * 60000) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Later bookings must be at least 2 hours ahead"
      );
    }
    if (
      scheduledDate.getTime() >
      nowMs + LATER_MAX_ADVANCE_DAYS * 24 * 60 * 60000
    ) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Later bookings can be made up to 30 days ahead"
      );
    }
    if (!isWithinScheduleLondon(washer, scheduledDate)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "The provider is not available at that time"
      );
    }
    const londonDay = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/London",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(scheduledDate);
    const dayCount = await countDayBookings(provider, londonDay);
    if (dayCount >= (await dailyBookingCap(washer))) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "This provider is fully booked that day"
      );
    }
  } else {
    if (!washer.isOnline) {
      throw new AppError(httpStatus.BAD_REQUEST, "Washer is offline");
    }

    const activeBooking = await refreshProviderBusyState(washer);
    if (activeBooking) {
      throw new AppError(httpStatus.BAD_REQUEST, "Washer is currently busy");
    }

    if (!isProviderAvailableNow(washer, new Date(bookingDate))) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Washer is outside their saved availability"
      );
    }

    if (washer.dailyWashLimit <= 0) {
      throw new AppError(httpStatus.BAD_REQUEST, "Washer daily limit completed");
    }
  }

  const bookedService = await Service.findOne({
    _id: service,
    isActive: true,
    catalogKey: { $exists: true, $ne: null },
  })
    .select("_id provider catalogKey title price serviceType carSize carName carModel description")
    .lean();

  if (!bookedService) {
    throw new AppError(httpStatus.NOT_FOUND, "Service not found");
  }

  if (
    bookedService.provider &&
    bookedService.provider.toString() !== provider.toString()
  ) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Selected service does not belong to this provider"
    );
  }

  if (isLater) {
    // Slot ka asal takrao — service ki muddat ke sath. Do customers
    // ko ek hi waqt kabhi confirm nahi hota.
    const durationMin = serviceDurationMin(bookedService);
    if (
      await hasSlotConflict(provider, scheduledDate, durationMin)
    ) {
      throw new AppError(
        httpStatus.CONFLICT,
        "That time has just been taken — please choose another time"
      );
    }
  }

  if (payment?.method && payment.method !== "online") {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Owvo bookings support in-app online payments only"
    );
  }

  const price = Number(bookedService.price);
  if (!Number.isFinite(price) || price <= 0) {
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid service price");
  }

  // Add-ons are priced server-side from the DB — client prices are never trusted.
  let selectedAddons = [];
  let addonsTotal = 0;

  if (addonIds !== undefined && addonIds !== null) {
    if (!Array.isArray(addonIds)) {
      throw new AppError(httpStatus.BAD_REQUEST, "addonIds must be an array");
    }

    const uniqueAddonIds = [
      ...new Set(addonIds.map((id) => id?.toString()).filter(Boolean)),
    ];

    if (uniqueAddonIds.some((id) => !mongoose.Types.ObjectId.isValid(id))) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "One or more selected add-ons are not available"
      );
    }

    if (uniqueAddonIds.length > 0) {
      selectedAddons = await Addon.find({
        _id: { $in: uniqueAddonIds },
        isActive: true,
      })
        .select("_id name price")
        .lean();

      if (selectedAddons.length !== uniqueAddonIds.length) {
        throw new AppError(
          httpStatus.BAD_REQUEST,
          "One or more selected add-ons are not available"
        );
      }

      addonsTotal =
        Math.round(
          selectedAddons.reduce((sum, addon) => sum + Number(addon.price), 0) *
            100
        ) / 100;
    }
  }

  const subtotal = price + addonsTotal;

  let discountPrice = 0;
  let finalPrice = subtotal;
  let appliedCoupon = null;

  
  let normalizedPostalCode = (postalCode || "")
    .toString()
    .toUpperCase()
    .trim();

  // Kuch app versions postalCode khali bhejti hain jab ke wohi postcode
  // address ki line me maujood hota hai — wahan se nikaal lo, taake
  // purani apps par bhi booking na ruke.
  if (!normalizedPostalCode) {
    const line = (address?.addressLine || "").toString();
    const match = line.match(/\b([A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})\b/i);
    if (match) {
      const compact = match[1].replace(/\s+/g, "").toUpperCase();
      normalizedPostalCode = `${compact.slice(0, -3)} ${compact.slice(-3)}`;
    }
  }

  if (!normalizedPostalCode) {
    throw new AppError(httpStatus.BAD_REQUEST, "postalCode is required");
  }

  const requestedVehicleId = vehicleId || vehicle;
  let bookingVehicle = null;

  if (requestedVehicleId) {
    bookingVehicle = await Vehicle.findOne({
      _id: requestedVehicleId,
      user: userId,
    }).lean();

    if (!bookingVehicle) {
      throw new AppError(httpStatus.NOT_FOUND, "Vehicle not found");
    }
  } else {
    bookingVehicle =
      (await Vehicle.findOne({ user: userId, isDefault: true }).lean()) ||
      (await Vehicle.findOne({ user: userId }).sort({ createdAt: -1 }).lean());
  }

  const vehicleSnapshot = bookingVehicle
    ? {
        registrationNo: bookingVehicle.registrationNo || "",
        make: bookingVehicle.make || "",
        model: bookingVehicle.model || "",
        year: bookingVehicle.year,
        size: bookingVehicle.size || "",
        image: bookingVehicle.image || "",
      }
    : undefined;

  if (couponCode) {
    const coupon = await Coupon.findOne({
      couponCode: couponCode.toUpperCase(),
      isActive: true,
    });

    if (!coupon) {
      throw new AppError(httpStatus.BAD_REQUEST, "Invalid coupon code");
    }

    if (coupon.expiresAt && coupon.expiresAt < new Date()) {
      throw new AppError(httpStatus.BAD_REQUEST, "Coupon has expired");
    }

    const isAllowed = coupon.allowedPostalCodes.includes(normalizedPostalCode);

    if (!isAllowed) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Coupon is not available in your area",
      );
    }

    discountPrice = (subtotal * coupon.discountPercentage) / 100;
    finalPrice = subtotal - discountPrice;
    if (finalPrice < 0) finalPrice = 0;

    appliedCoupon = coupon._id;
  }

  // Commission ka rate booking ke BANNE ke waqt fix kar do — is ke
  // baad admin rate badle bhi to is booking ka hisaab nahi badlega.
  const commissionRateAtCreation = await getCurrentCommissionRate();

  const booking = await Booking.create({
    user: userId,
    provider,
    service,
    price,
    commissionRate: commissionRateAtCreation,
    addons: selectedAddons.map((addon) => ({
      addon: addon._id,
      name: addon.name,
      price: addon.price,
    })),
    addonsTotal,
    vehicle: bookingVehicle?._id || null,
    vehicleSnapshot,
    coupon: appliedCoupon,
    discountPrice,
    finalPrice,
    address,
    bookingDate,
    postalCode: normalizedPostalCode,
    currency: "GBP",
    payment: {
      method: "online",
      status: "pending",
    },
    status: "pending",
    earlyCommencement: normalizeEarlyCommencement(earlyCommencement),
    bookingType: isLater ? "later" : "now",
    scheduledAt: isLater ? scheduledDate : null,
    requestExpiresAt: isLater
      ? new Date(scheduledDate.getTime() - LATER_RESPONSE_CUTOFF_MIN * 60000)
      : null,
    statusHistory: [
      {
        status: "pending",
        at: new Date(),
        by: "user",
        note: isLater ? "Later booking requested" : "Booking requested",
      },
    ],
  });

  // ✅ Real-time: notify the washer about the new incoming booking request
  const customer = await User.findById(userId)
    .select(
      "_id name email phoneNumber photo location residentialAddress providerAddress customerRatingAverage customerRatingCount"
    )
    .lean();

  const customerPayload = customer
    ? {
        ...customer,
        _id: customer._id.toString(),
        phone: customer.phoneNumber,
        averageRating: customer.customerRatingAverage || 0,
        totalRatings: customer.customerRatingCount || 0,
      }
    : { _id: userId.toString() };

  const servicePayload = bookedService
    ? {
        ...bookedService,
        _id: bookedService._id.toString(),
      }
    : service;

  const vehiclePayload = bookingVehicle
    ? {
        _id: bookingVehicle._id.toString(),
        ...vehicleSnapshot,
      }
    : null;

  emitToUser(provider.toString(), "new_booking_request", {
    _id: booking._id.toString(),
    bookingId: booking._id.toString(),
    user: customerPayload,
    userId: userId.toString(),
    service: servicePayload,
    serviceId: service.toString(),
    serviceType: bookedService?.serviceType,
    vehicle: vehiclePayload,
    vehicleId: vehiclePayload?._id,
    vehicleType: vehiclePayload?.size,
    carType: vehiclePayload
      ? [vehiclePayload.make, vehiclePayload.model, vehiclePayload.size]
          .filter(Boolean)
          .join(" ")
      : undefined,
    address,
    customerLocation: {
      type: "Point",
      coordinates: [address.longitude, address.latitude],
    },
    bookingDate,
    bookingType: booking.bookingType || "now",
    scheduledAt: booking.scheduledAt || null,
    price: booking.price,
    finalPrice: booking.finalPrice,
    discount: booking.discountPrice,
    addons: (booking.addons || []).map((a) => ({
      name: a.name,
      price: a.price,
    })),
    addonsTotal: booking.addonsTotal || 0,
    currency: booking.currency,
    payment: booking.payment,
    message: "You have a new booking request!",
  });

  // 🔔 Push: new booking request → provider
  notifyUser(provider.toString(), {
    title: isLater ? "New later booking request!" : "New booking request!",
    body: isLater
      ? `${customerPayload.name || "A customer"} requested ${bookedService?.title || "a wash"} for ${formatLondonDateTime(scheduledDate)} — £${booking.finalPrice}`
      : `${customerPayload.name || "A customer"} requested ${bookedService?.title || "a wash"} — £${booking.finalPrice}`,
    data: {
      type: "new_booking_request",
      bookingId: booking._id.toString(),
      // Now wali darkhwast par client wali job alert awaz (loop wala
      // Uber-style alert); Later wali par aam default awaz hi jati hai.
      jobAlert: isLater ? "" : "1",
    },
  });

  broadcast("admin_booking_created", toAdminBookingPayload(booking, {
    customer: customerPayload,
    service: servicePayload,
    vehicle: vehiclePayload,
  }));

  recordActivity({
    req,
    action: "booking.created",
    entityType: "booking",
    entityId: booking._id,
    metadata: {
      bookingId: booking._id.toString(),
      service: servicePayload?.title || "",
      finalPrice: finalPrice,
    },
  });

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Booking created successfully",
    data: booking,
  });
});

export const getSingleBooking = catchAsync(async (req, res) => {
  const { id } = req.params;

  const booking = await Booking.findById(id)
    .populate("user", "name email phoneNumber photo location residentialAddress providerAddress")
    .populate("provider", "name fullName email phoneNumber photo location providerAddress residentialAddress serviceLocationAddress providerType serviceArea")
    .populate("service", "title price serviceType carSize carName carModel")
    .populate("vehicle", "registrationNo make model year size image isDefault");

  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, "Booking not found");
  }

  const isOwner = String(booking.user?._id) === String(req.user._id);
  const isProvider = String(booking.provider?._id) === String(req.user._id);
  const isAdmin = req.user?.role === "admin";

  if (!isOwner && !isProvider && !isAdmin) {
    throw new AppError(httpStatus.FORBIDDEN, "Access denied");
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    data: booking,
  });
});

export const getUserBookings = catchAsync(async (req, res) => {
  const userId = req.user._id;
  const {providerId} = req.query;
const filter = { user: userId };

if (providerId) {
  filter.provider = providerId;
}

const bookings = await Booking.find(filter)
    .populate("provider", "_id name email role photo")
    .populate("service", "_id title price serviceType carSize carName carModel")
    .populate("vehicle", "registrationNo make model year size image isDefault")
    .sort({ createdAt: -1 }); 

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    data: bookings,
  });
});


export const getProviderBookings = catchAsync(async (req, res) => {
  const providerId = req.user._id;

  if (req.user?.role !== "provider" && req.user?.role !== "admin") {
    throw new AppError(httpStatus.FORBIDDEN, "Access denied");
  }

  const bookings = await Booking.find({ provider: providerId })
    .populate(
      "user",
      "name email phoneNumber photo location residentialAddress providerAddress customerRatingAverage customerRatingCount"
    )
    .populate("service", "title price serviceType carSize carName carModel")
    .populate("vehicle", "registrationNo make model year size image isDefault")
    .sort({ createdAt: -1 });

  // Searching recovery (sirf nayi app maange to — purani app ko bilkul
  // pehle jaisa jawab milta hai): woh searching bookings jin me is
  // provider ko notify kiya gaya tha aur round abhi baqi hai, taake
  // socket miss ho jaye to polling se popup aa jaye.
  if (req.query.includeSearching === "1") {
    const searching = await Booking.find({
      status: "searching",
      searchNotifiedProviders: providerId,
      searchDeclinedBy: { $ne: providerId },
      searchExpiresAt: { $gt: new Date() },
    })
      .populate(
        "user",
        "name email phoneNumber photo location residentialAddress providerAddress customerRatingAverage customerRatingCount"
      )
      .populate("service", "title price serviceType carSize carName carModel")
      .populate("vehicle", "registrationNo make model year size image isDefault")
      .sort({ createdAt: -1 });
    const seen = new Set(bookings.map((b) => b._id.toString()));
    for (const b of searching) {
      if (!seen.has(b._id.toString())) bookings.unshift(b);
    }
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    data: bookings,
  });
});

export const updateBookingStatus = catchAsync(async (req, res) => {
  const { id } = req.params;
  const { status, cancellationReason } = req.body;

  const allowedStatus = [
    "pending",
    "accepted",
    "arrived",
    "ongoing",
    "completed",
    "cancelled",
  ];

  if (!allowedStatus.includes(status)) {
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid booking status");
  }

  const booking = await Booking.findById(id);
  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, "Booking not found");
  }

  // Searching booking ka provider abhi hai hi nahi — yeh endpoint usay
  // accepted/arrived nahi kar sakta. Cancel bhi search wale raaste se
  // hoga taake card hold release ho jaye.
  if (isSearchBooking(booking)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "This booking is still searching for a provider"
    );
  }

  const isProvider = String(booking.provider) === String(req.user._id);
  const isOwner = String(booking.user) === String(req.user._id);
  const isAdmin = req.user?.role === "admin";

  if (status === "arrived") {
    const canMarkArrived = isOwner || isProvider || isAdmin;
    const canArriveFromStatus = ["accepted", "ongoing"].includes(booking.status);
    if (!canMarkArrived) {
      throw new AppError(httpStatus.FORBIDDEN, "Access denied");
    }
    if (!canArriveFromStatus && !isAdmin) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Booking cannot be marked arrived from its current status"
      );
    }
    // Safar/arrival adaigi ke BAAD hai — unpaid booking par
    // customer "arrived" nahi ho sakta (£0 wali booking mustasna).
    if (
      booking.payment?.status !== "paid" &&
      Number(booking.finalPrice || 0) > 0 &&
      !isAdmin
    ) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Customer has not paid for this booking yet"
      );
    }
  } else if (!isProvider && !isAdmin) {
    throw new AppError(httpStatus.FORBIDDEN, "Access denied");
  }

  // Adaigi ke baghair wash shuru/mukammal NAHI ho sakta.
  if (
    (status === "ongoing" || status === "completed") &&
    booking.payment?.status !== "paid" &&
    Number(booking.finalPrice || 0) > 0 &&
    !isAdmin
  ) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Customer has not paid for this booking yet"
    );
  }

  booking.status = status;
  if (status === "cancelled") {
    booking.cancelledBy = isProvider ? "provider" : "admin";
    booking.cancelledAt = new Date();
    if (typeof cancellationReason === "string" && cancellationReason.trim()) {
      booking.cancellationReason = cancellationReason.trim().slice(0, 280);
    }
  }
  if (status === "completed") {
    // Commission snapshot — complete hone ke lamhe ka rate pakka.
    await applyCommissionSnapshot(booking);
  }
  if (status === "arrived" && !booking.arrivedAt) {
    booking.arrivedAt = new Date();
    booking.washEndsAt = new Date(booking.arrivedAt.getTime() + 30 * 60 * 1000);
  }
  booking.statusHistory = [
    ...(booking.statusHistory || []),
    {
      status,
      at: new Date(),
      by: isProvider ? "provider" : isOwner ? "user" : "admin",
    },
  ];
  await booking.save();
  await refreshProviderBusyState(booking.provider);

  // Policies phase (2026-12-29): provider/admin is raaste se paid
  // booking cancel kare to mukammal refund khud bakhud (Customer
  // Agreement Part B §16) — Later aur paid Wash Now dono. Double
  // refund ki hifazat helper ke andar hai; unpaid/authorised par
  // helper kuch nahi karta.
  if (status === "cancelled") {
    await refundLaterBookingInFull(booking, {
      reason: isProvider
        ? "Provider cancelled the booking"
        : "Booking cancelled by OWVO",
      initiatedBy: isProvider ? "provider" : "admin",
      decidedBy: req.user._id,
    });
  }

  // System logs me booking event
  const actorLabel = isProvider ? "Washer" : isOwner ? "Customer" : "Admin";
  recordActivity({
    req,
    action: `booking.${status}`,
    entityType: "booking",
    entityId: booking._id,
    metadata: {
      bookingId: booking._id.toString(),
      status,
      actor: actorLabel,
    },
  });
  await booking.populate([
    {
      path: "user",
      select:
        "_id name email phoneNumber photo location residentialAddress providerAddress customerRatingAverage customerRatingCount",
    },
    {
      path: "service",
      select: "_id title price serviceType carSize carName carModel",
    },
    {
      path: "vehicle",
      select: "registrationNo make model year size image isDefault",
    },
  ]);

  const bookingUserId =
    booking.user?._id?.toString?.() || booking.user?.toString();
  const bookingProviderId =
    booking.provider?._id?.toString?.() || booking.provider?.toString();
  const providerCompletedJobs =
    status === "completed"
      ? await syncProviderCompletedJobs(bookingProviderId)
      : null;
      if (status === "completed") await updateProgressOnBookingComplete(bookingProviderId, booking);
  const customerPayload = toCustomerSocketPayload(booking.user);
  const servicePayload = booking.service
    ? {
        _id: booking.service._id?.toString(),
        title: booking.service.title,
        price: booking.service.price,
        serviceType: booking.service.serviceType,
        carSize: booking.service.carSize,
        carName: booking.service.carName,
        carModel: booking.service.carModel,
      }
    : null;
  const vehiclePayload = booking.vehicle
    ? {
        _id: booking.vehicle._id?.toString(),
        registrationNo: booking.vehicle.registrationNo,
        make: booking.vehicle.make,
        model: booking.vehicle.model,
        year: booking.vehicle.year,
        size: booking.vehicle.size,
        image: booking.vehicle.image,
      }
    : booking.vehicleSnapshot || null;

  // ✅ Real-time notifications based on status change
  const statusMessages = {
    accepted: "Your booking has been accepted!",
    ongoing:  "Your car wash has started!",
    completed:"Your car wash is complete! Please rate your experience.",
    cancelled:"Your booking has been cancelled.",
    arrived:"The user has arrived at the washer location.",
  };

  if (status === "completed") {
    // Notify both user and provider
    emitToUser(bookingUserId, "booking_status_update", {
      bookingId: booking._id,
      status,
      price: booking.finalPrice,
      service: servicePayload,
      serviceId: servicePayload?._id,
      vehicle: vehiclePayload,
      vehicleId: vehiclePayload?._id,
      currency: booking.currency,
      arrivedAt: booking.arrivedAt,
      washEndsAt: booking.washEndsAt,
      message: statusMessages[status],
    });
    emitToUser(bookingProviderId, "booking_status_update", {
      bookingId: booking._id,
      status,
      price: booking.finalPrice,
      user: customerPayload,
      userId: bookingUserId,
      service: servicePayload,
      serviceId: servicePayload?._id,
      vehicle: vehiclePayload,
      vehicleId: vehiclePayload?._id,
      currency: booking.currency,
      arrivedAt: booking.arrivedAt,
      washEndsAt: booking.washEndsAt,
      message: "Booking marked as completed.",
    });
  } else if (status === "arrived") {
    emitToUser(bookingProviderId, "booking_status_update", {
      bookingId: booking._id,
      status,
      price: booking.finalPrice,
      user: customerPayload,
      userId: bookingUserId,
      service: servicePayload,
      serviceId: servicePayload?._id,
      vehicle: vehiclePayload,
      vehicleId: vehiclePayload?._id,
      currency: booking.currency,
      arrivedAt: booking.arrivedAt,
      washEndsAt: booking.washEndsAt,
      message: statusMessages[status],
    });
    emitToUser(bookingUserId, "booking_status_update", {
      bookingId: booking._id,
      status,
      price: booking.finalPrice,
      service: servicePayload,
      serviceId: servicePayload?._id,
      vehicle: vehiclePayload,
      vehicleId: vehiclePayload?._id,
      currency: booking.currency,
      arrivedAt: booking.arrivedAt,
      washEndsAt: booking.washEndsAt,
      message: "You have arrived. The washer has been notified.",
    });
  } else if (statusMessages[status]) {
    // Notify the user only
    emitToUser(bookingUserId, "booking_status_update", {
      bookingId: booking._id,
      status,
      price: booking.finalPrice,
      service: servicePayload,
      serviceId: servicePayload?._id,
      vehicle: vehiclePayload,
      vehicleId: vehiclePayload?._id,
      currency: booking.currency,
      arrivedAt: booking.arrivedAt,
      washEndsAt: booking.washEndsAt,
      message: statusMessages[status],
    });
  }

  broadcast("admin_booking_status_updated", {
    bookingId: booking._id.toString(),
    status,
    providerId: bookingProviderId,
    userId: bookingUserId,
    completedJobs: providerCompletedJobs,
    updatedAt: booking.updatedAt,
  });
  // ✅ Auto create / update receipt when completed
  if (status === "completed") {
    const subtotal = booking.price;                 // original price
    const discount = booking.discountPrice || 0;    // coupon discount
    const tax = 0;                                  // set your logic if you have tax
    const total = booking.finalPrice;               // final amount user pays

    // simple unique receipt number
    const receiptNo = `RCPT-${booking._id.toString().slice(-6).toUpperCase()}`;

    await Receipt.findOneAndUpdate(
      { booking: booking._id }, // ✅ unique per booking
      {
        booking: booking._id,
        user: bookingUserId,
        provider: bookingProviderId,
        service: booking.service?._id || booking.service,
        subtotal,
        discount,
        tax,
        total,
        currency: "GBP",
        receiptNo,
        issuedAt: new Date(),
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Booking status updated",
    data: booking,
  });
});

/**
 * PATCH /api/v1/bookings/:id/customer-location
 * Customer apni live GPS location share karta hai jab washer ke driveway
 * ki taraf travel kar raha ho. Backend traffic-aware ETA + distance
 * calculate karke washer + admin ko socket par push karta hai.
 * Sirf booking ka owner (customer) ya admin call kar sakta hai.
 */
export const updateCustomerLocation = catchAsync(async (req, res) => {
  const { id } = req.params;
  const { latitude, longitude } = req.body;

  if (
    typeof latitude !== "number" ||
    typeof longitude !== "number" ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  ) {
    throw new AppError(httpStatus.BAD_REQUEST, "Valid latitude/longitude required");
  }

  const booking = await Booking.findById(id).populate("provider", "_id name");
  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, "Booking not found");
  }

  const isOwner = String(booking.user) === String(req.user._id);
  const isAdmin = req.user?.role === "admin";
  if (!isOwner && !isAdmin) {
    throw new AppError(httpStatus.FORBIDDEN, "Access denied");
  }

  // Sirf active bookings par location share ho (travelling phase)
  if (!["accepted", "arrived", "ongoing"].includes(booking.status)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Location can only be shared for active bookings"
    );
  }

  booking.customerLocation = {
    latitude,
    longitude,
    updatedAt: new Date(),
  };

  // Washer ka driveway — provider ki fixed service location
  const provider = await User.findById(booking.provider?._id || booking.provider).select(
    "location"
  );
  const destLat = provider?.location?.coordinates?.[1];
  const destLng = provider?.location?.coordinates?.[0];

  // Google traffic-aware ETA + distance (miles)
  const { etaMinutes, distanceMiles } = await getTrafficEta(
    latitude,
    longitude,
    destLat,
    destLng
  );
  booking.customerEtaMinutes = etaMinutes;
  booking.customerDistanceMiles = distanceMiles;
  await booking.save();

  const payload = {
    bookingId: booking._id.toString(),
    latitude,
    longitude,
    etaMinutes,
    distanceMiles,
    updatedAt: booking.customerLocation.updatedAt,
  };

  // Washer ko live — apne customer ka safar + ETA dekhe
  const providerId = String(booking.provider?._id || booking.provider);
  emitToUser(providerId, "customer_location_updated", payload);

  // Admin dashboard (Live Tracking) ko live
  broadcast("admin_customer_location_updated", {
    ...payload,
    providerId,
    userId: String(booking.user),
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Customer location updated",
    data: payload,
  });
});

export const cancelBooking = catchAsync(async (req, res) => {
  const { id } = req.params;
  const userId = req.user._id;

  const booking = await Booking.findOne({ _id: id, user: userId });

  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, "Booking not found");
  }

  if (booking.status === "completed") {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Completed booking cannot be cancelled",
    );
  }

  // Searching / no-provider booking: hold release wala raasta.
  if (isSearchBooking(booking)) {
    const cancelled = await cancelSearchBooking(booking, {
      by: "user",
      reason:
        typeof req.body?.reason === "string" ? req.body.reason.trim() : "",
      req,
    });
    return sendResponse(res, {
      statusCode: httpStatus.OK,
      success: true,
      message: "Booking cancelled successfully",
      data: cancelled,
    });
  }

  // Later booking: paid ho aur waqt 60 minute se qareeb ho to app
  // se cancel band hai — support se rabta (document D-L6).
  if (booking.bookingType === "later" && booking.payment?.status === "paid") {
    const startMs = new Date(
      booking.scheduledAt || booking.bookingDate
    ).getTime();
    if (Date.now() > startMs - LATER_FREE_CANCEL_MIN * 60000) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        Date.now() >= startMs
          ? "This booking can no longer be cancelled in the app because its scheduled time has passed. Please contact support."
          : "This booking starts in less than an hour and can no longer be cancelled in the app. Please contact support."
      );
    }
  }

  booking.status = "cancelled";
  booking.cancelledBy = "user";
  booking.cancelledAt = new Date();
  if (typeof req.body?.reason === "string" && req.body.reason.trim()) {
    booking.cancellationReason = req.body.reason.trim();
  }
  booking.statusHistory = [
    ...(booking.statusHistory || []),
    {
      status: "cancelled",
      at: new Date(),
      by: "user",
      note: booking.cancellationReason || "",
    },
  ];
  await booking.save();
  await refreshProviderBusyState(booking.provider);

  // Later booking paid thi to mukammal refund asal raaste par
  // (unpaid par yeh khud no-op hai).
  if (booking.bookingType === "later") {
    await refundLaterBookingInFull(booking, {
      reason: "Customer cancelled a scheduled booking",
      initiatedBy: "customer",
      decidedBy: userId,
    });
  }

  // ✅ Real-time: notify the washer that the booking was cancelled
  // (cancel package: wajah bhi sath jati hai taake provider ko pata chale)
  if (booking.provider) {
    emitToUser(booking.provider.toString(), "booking_cancelled", {
      bookingId: booking._id,
      status: "cancelled",
      reason: booking.cancellationReason || "",
      cancellationReason: booking.cancellationReason || "",
      cancelledBy: "user",
      message: booking.cancellationReason
        ? `A booking has been cancelled by the user. Reason: ${booking.cancellationReason}`
        : "A booking has been cancelled by the user.",
    });

    // 🔔 Push: cancelled by customer → provider
    notifyUser(booking.provider.toString(), {
      title: "Booking cancelled",
      body: booking.cancellationReason
        ? `A booking was cancelled by the customer. Reason: ${booking.cancellationReason}`
        : "A booking was cancelled by the customer.",
      data: { type: "booking_cancelled", bookingId: booking._id.toString() },
    });
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Booking cancelled successfully",
    data: booking,
  });
});

export const rebookBooking = catchAsync(async (req, res) => {
  const { id } = req.params;
  const userId = req.user._id;

  const prev = await Booking.findById(id);
  if (!prev) throw new AppError(httpStatus.NOT_FOUND, "Booking not found");

  if (String(prev.user) !== String(userId)) {
    throw new AppError(httpStatus.FORBIDDEN, "Access denied");
  }

  // SECURITY FIX (2026-10-06): `payment` intentionally NOT taken from req.body.
  // The client previously dictated the payment object, so bookings could be
  // marked "paid" without Stripe. Server sets payment like createBooking does.
  const { bookingDate, address, postalCode, couponCode, earlyCommencement } =
    req.body;

  const provider = prev.provider;
  const service = prev.service;

  // Searching booking jo kabhi accept hi nahi hui, us ka provider hai
  // hi nahi — rebook ke liye provider chahiye.
  if (!provider) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "This booking has no provider to rebook with"
    );
  }

  const washer = await User.findById(provider);
  if (!washer || washer.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Washer not found");
  }
  if (!washer.isOnline) {
    throw new AppError(httpStatus.BAD_REQUEST, "Washer is offline");
  }
  const activeBooking = await refreshProviderBusyState(washer);
  if (activeBooking) {
    throw new AppError(httpStatus.BAD_REQUEST, "Washer is currently busy");
  }
  if (!isProviderAvailableNow(washer, new Date(bookingDate ?? prev.bookingDate))) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Washer is outside their saved availability"
    );
  }
  if (washer.dailyWashLimit <= 0) {
    throw new AppError(httpStatus.BAD_REQUEST, "Washer daily limit completed");
  }

  const currentService = await Service.findOne({
    _id: service,
    isActive: true,
    catalogKey: { $exists: true, $ne: null },
  })
    .select("_id provider price")
    .lean();

  if (!currentService) {
    throw new AppError(httpStatus.BAD_REQUEST, "Service is no longer available");
  }

  if (
    currentService.provider &&
    currentService.provider.toString() !== provider.toString()
  ) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Selected service does not belong to this provider"
    );
  }

  const price = Number(currentService.price);
  if (!Number.isFinite(price) || price <= 0) {
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid service price");
  }

  const finalAddress = address ?? prev.address;
  const finalBookingDate = bookingDate ?? prev.bookingDate;
  const finalPostalCode = (postalCode ?? prev.postalCode)?.toUpperCase().trim();

  if (!finalAddress || !finalBookingDate || !finalPostalCode) {
    throw new AppError(httpStatus.BAD_REQUEST, "Missing required rebook fields");
  }

  let discountPrice = 0;
  let finalPrice = price;
  let appliedCoupon = null;

  if (couponCode) {
    const coupon = await Coupon.findOne({
      couponCode: couponCode.toUpperCase(),
      isActive: true,
    });

    if (!coupon) {
      throw new AppError(httpStatus.BAD_REQUEST, "Invalid coupon code");
    }

    if (coupon.expiresAt && coupon.expiresAt < new Date()) {
      throw new AppError(httpStatus.BAD_REQUEST, "Coupon has expired");
    }

    const isAllowed = coupon.allowedPostalCodes.includes(finalPostalCode);
    if (!isAllowed) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Coupon is not available in your area"
      );
    }

    discountPrice = (price * coupon.discountPercentage) / 100;
    finalPrice = price - discountPrice;
    if (finalPrice < 0) finalPrice = 0;

    appliedCoupon = coupon._id;
  }

  // 1) Create new booking (rebook = NAYI booking, rate aaj ka fix)
  const createdBooking = await Booking.create({
    user: userId,
    provider,
    service,
    price,
    commissionRate: await getCurrentCommissionRate(),
    vehicle: prev.vehicle || null,
    vehicleSnapshot: prev.vehicleSnapshot,
    coupon: appliedCoupon,
    discountPrice,
    finalPrice,
    address: finalAddress,
    bookingDate: finalBookingDate,
    postalCode: finalPostalCode,
    // SECURITY FIX (2026-10-06): server-set payment — never trust the client.
    // Matches createBooking. Mark paid only via Stripe webhook after capture.
    payment: { method: "online", status: "pending" },
    currency: prev.currency || "GBP",
    status: "pending",
    earlyCommencement: normalizeEarlyCommencement(earlyCommencement),
  });

  broadcast("admin_booking_created", toAdminBookingPayload(createdBooking));

  // 2) Return only what the Figma page needs (trim + populate)
  const booking = await Booking.findById(createdBooking._id)
    .select(
      "provider service bookingDate address price discountPrice finalPrice status createdAt"
    )
    .populate("provider", "_id name avatar")
    .populate("service", "_id title");

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Booking rebooked successfully",
    data: booking,
  });
});

// ─── Uber-style searching flow ───────────────────────────────────────────────
// POST /bookings/search            — booking + card hold / wallet check
// POST /bookings/:id/search/start  — hold verify + round 1 broadcast
// POST /bookings/:id/search/retry  — Try Again, agla 30s round
// POST /bookings/:id/search/cancel — cancel + hold release
// GET  /bookings/:id/search-status — searching screen ki haalat
// Asal logic utils/searchBooking.util.js me hai.

const searchStatePayload = async (booking) => ({
  bookingId: booking._id.toString(),
  status: booking.status,
  searchRound: booking.searchRound || 0,
  searchExpiresAt: booking.searchExpiresAt || null,
  provider: booking.provider
    ? await providerSummary(
        await User.findById(booking.provider)
          .select(
            "_id name photo phoneNumber location providerAddress serviceLocationAddress providerType"
          )
          .lean()
      )
    : null,
  paymentStatus: booking.payment?.status || "pending",
  bookingType: booking.bookingType || "now",
  scheduledAt: booking.scheduledAt || null,
  finalPrice: booking.finalPrice,
  currency: booking.currency || "GBP",
});

const ownSearchBooking = async (req) => {
  const booking = await Booking.findById(req.params.id);
  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, "Booking not found");
  }
  const isOwner = String(booking.user) === String(req.user._id);
  const isProvider =
    booking.provider && String(booking.provider) === String(req.user._id);
  const isAdmin = req.user?.role === "admin";
  if (!isOwner && !isProvider && !isAdmin) {
    throw new AppError(httpStatus.FORBIDDEN, "Access denied");
  }
  return { booking, isOwner, isAdmin };
};

export const createSearchBooking = catchAsync(async (req, res) => {
  const userId = req.user._id;
  const {
    service,
    serviceId,
    couponCode,
    coupon,
    addonIds,
    addons,
    address,
    bookingDate,
    postalCode,
    vehicle,
    vehicleId,
    bookingType,
    scheduledAt,
    paymentMethod,
    payment,
    providerType,
    vehicleSize,
    earlyCommencement,
  } = req.body || {};

  const isLater = bookingType === "later";
  const method =
    paymentMethod === "wallet" || payment?.method === "wallet"
      ? "wallet"
      : "card";
  const requestedServiceId = serviceId || service;
  const requestedAddonIds =
    addonIds ||
    (Array.isArray(addons)
      ? addons.map((a) => a?.addon || a?._id || a).filter(Boolean)
      : undefined);
  const requestedCouponCode = couponCode || coupon;

  if (!requestedServiceId || !address) {
    throw new AppError(httpStatus.BAD_REQUEST, "Missing required booking fields");
  }
  if (
    !address.addressLine ||
    !Number.isFinite(Number(address.latitude)) ||
    !Number.isFinite(Number(address.longitude))
  ) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "A valid address with latitude and longitude is required"
    );
  }

  // Ek waqt me ek hi search — warna do card holds lag jayenge.
  // Lekin purani atki hui search (customer payment sheet / Finding
  // screen se peeche hat gaya, hold laga hi nahi, ya round khatam hue
  // dair ho gayi) nayi booking ko 15 minute tak nahi rok sakti:
  // aisi stale search khud cancel (hold release) karke aage barho.
  // Jo search asal me chal rahi hai (hold laga hai + round zinda hai,
  // ya abhi-abhi No Providers par khari hai) us par 409 ke sath usi
  // booking ki haalat wapas do taake app use resume kar le, dead-end
  // error na dikhaye.
  const existingFound = await Booking.findOne({
    user: userId,
    status: { $in: ["searching", "no_provider"] },
  }).sort({ createdAt: -1 });
  if (existingFound) {
    const existingSearch = await expireSearchRoundIfNeeded(existingFound);
    if (existingSearch && ["searching", "no_provider"].includes(existingSearch.status)) {
      const nowMs = Date.now();
      const roundLive =
        existingSearch.status === "searching" &&
        existingSearch.searchExpiresAt &&
        new Date(existingSearch.searchExpiresAt).getTime() > nowMs;
      const idleMs =
        nowMs - new Date(existingSearch.updatedAt || existingSearch.createdAt).getTime();

      // Hold asal me laga hai ya nahi? Card par status "pending" ka
      // matlab sheet confirm nahi hui thi — lekin sheet confirm hokar
      // start se pehle ruk jane par Stripe par hold maujood hota hai,
      // is liye pending card ko Stripe se verify karke faisla karo.
      // Wallet / £0 create par hi "authorised" hote hain.
      let authorised = existingSearch.payment?.status === "authorised";
      let verifyFailed = false;
      if (!authorised && existingSearch.payment?.status === "pending") {
        try {
          const verification = await verifyAuthorisation(existingSearch);
          authorised = Boolean(verification.ok);
        } catch (_) {
          // Stripe se jawab nahi aya — hold ki haalat maloom nahi,
          // aisi booking cancel mat karo; resume ka raasta do.
          verifyFailed = true;
        }
      }

      const stale =
        !verifyFailed &&
        !roundLive &&
        (!authorised || idleMs > 2 * 60 * 1000);
      if (stale) {
        await cancelSearchBooking(existingSearch, {
          by: "system",
          reason:
            "Previous unfinished search replaced by a new booking — authorisation released",
          req,
        });
      } else {
        return sendResponse(res, {
          statusCode: httpStatus.CONFLICT,
          success: false,
          message:
            "You already have a booking search in progress. Please finish or cancel it first.",
          data: {
            ...(await searchStatePayload(existingSearch)),
            existingSearch: true,
          },
        });
      }
    }
  }

  let scheduledDate = null;
  if (isLater) {
    scheduledDate = new Date(scheduledAt || bookingDate);
    if (Number.isNaN(scheduledDate.getTime())) {
      throw new AppError(httpStatus.BAD_REQUEST, "Invalid booking date");
    }
    const nowMs = Date.now();
    if (scheduledDate.getTime() < nowMs + LATER_MIN_ADVANCE_MIN * 60000) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Later bookings must be at least 2 hours ahead"
      );
    }
    if (scheduledDate.getTime() > nowMs + LATER_MAX_ADVANCE_DAYS * 24 * 60 * 60000) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Later bookings can be made up to 30 days ahead"
      );
    }
  }

  // Qeemat hamesha admin catalog wali service se — client ki bheji
  // qeemat kabhi nahi mani jati (createBooking jaisa hi usool).
  const resolved = await resolveCatalogService(requestedServiceId);
  if (!resolved) {
    throw new AppError(httpStatus.NOT_FOUND, "Service not found");
  }
  const bookedService = resolved.catalog;
  const price = Number(bookedService.price);
  if (!Number.isFinite(price) || price <= 0) {
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid service price");
  }

  let selectedAddons = [];
  let addonsTotal = 0;
  if (requestedAddonIds !== undefined && requestedAddonIds !== null) {
    if (!Array.isArray(requestedAddonIds)) {
      throw new AppError(httpStatus.BAD_REQUEST, "addonIds must be an array");
    }
    const uniqueAddonIds = [
      ...new Set(requestedAddonIds.map((id) => id?.toString()).filter(Boolean)),
    ];
    if (uniqueAddonIds.some((id) => !mongoose.Types.ObjectId.isValid(id))) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "One or more selected add-ons are not available"
      );
    }
    if (uniqueAddonIds.length > 0) {
      selectedAddons = await Addon.find({
        _id: { $in: uniqueAddonIds },
        isActive: true,
      })
        .select("_id name price")
        .lean();
      if (selectedAddons.length !== uniqueAddonIds.length) {
        throw new AppError(
          httpStatus.BAD_REQUEST,
          "One or more selected add-ons are not available"
        );
      }
      addonsTotal = asMoney(
        selectedAddons.reduce((sum, addon) => sum + Number(addon.price), 0)
      );
    }
  }
  const subtotal = asMoney(price + addonsTotal);

  let normalizedPostalCode = (postalCode || "").toString().toUpperCase().trim();
  if (!normalizedPostalCode) {
    const match = (address.addressLine || "")
      .toString()
      .match(/\b([A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})\b/i);
    if (match) {
      const compact = match[1].replace(/\s+/g, "").toUpperCase();
      normalizedPostalCode = `${compact.slice(0, -3)} ${compact.slice(-3)}`;
    }
  }
  if (!normalizedPostalCode) {
    throw new AppError(httpStatus.BAD_REQUEST, "postalCode is required");
  }

  const requestedVehicleId = vehicleId || vehicle;
  let bookingVehicle = null;
  if (requestedVehicleId) {
    bookingVehicle = await Vehicle.findOne({
      _id: requestedVehicleId,
      user: userId,
    }).lean();
    if (!bookingVehicle) {
      throw new AppError(httpStatus.NOT_FOUND, "Vehicle not found");
    }
  } else {
    bookingVehicle =
      (await Vehicle.findOne({ user: userId, isDefault: true }).lean()) ||
      (await Vehicle.findOne({ user: userId }).sort({ createdAt: -1 }).lean());
  }
  const vehicleSnapshot = bookingVehicle
    ? {
        registrationNo: bookingVehicle.registrationNo || "",
        make: bookingVehicle.make || "",
        model: bookingVehicle.model || "",
        year: bookingVehicle.year,
        // Simplified flow: customer ka chuna size record ho,
        // warna vehicle par saved size.
        size:
          typeof vehicleSize === "string" && vehicleSize.trim()
            ? vehicleSize.trim().slice(0, 40)
            : bookingVehicle.size || "",
        image: bookingVehicle.image || "",
      }
    : typeof vehicleSize === "string" && vehicleSize.trim()
      ? { size: vehicleSize.trim().slice(0, 40) }
      : undefined;

  let discountPrice = 0;
  let finalPrice = subtotal;
  let appliedCoupon = null;
  if (requestedCouponCode) {
    const couponDoc = await Coupon.findOne({
      couponCode: requestedCouponCode.toString().toUpperCase(),
      isActive: true,
    });
    if (!couponDoc) {
      throw new AppError(httpStatus.BAD_REQUEST, "Invalid coupon code");
    }
    if (couponDoc.expiresAt && couponDoc.expiresAt < new Date()) {
      throw new AppError(httpStatus.BAD_REQUEST, "Coupon has expired");
    }
    if (!couponDoc.allowedPostalCodes.includes(normalizedPostalCode)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Coupon is not available in your area"
      );
    }
    discountPrice = asMoney((subtotal * couponDoc.discountPercentage) / 100);
    finalPrice = asMoney(Math.max(0, subtotal - discountPrice));
    appliedCoupon = couponDoc._id;
  }

  // Wallet: abhi sirf balance check hai, debit accept par hoga.
  if (method === "wallet" && finalPrice > 0) {
    const wallet = await Wallet.findOne({ user: userId }).lean();
    if (asMoney(wallet?.balance || 0) < finalPrice) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Insufficient wallet balance for this booking."
      );
    }
  }

  const booking = await Booking.create({
    user: userId,
    provider: null,
    requestedProviderType:
      providerType === "driveway" || providerType === "local"
        ? providerType
        : null,
    service: bookedService._id,
    price,
    commissionRate: await getCurrentCommissionRate(),
    addons: selectedAddons.map((addon) => ({
      addon: addon._id,
      name: addon.name,
      price: addon.price,
    })),
    addonsTotal,
    vehicle: bookingVehicle?._id || null,
    vehicleSnapshot,
    coupon: appliedCoupon,
    discountPrice,
    finalPrice,
    address: {
      addressLine: address.addressLine,
      latitude: Number(address.latitude),
      longitude: Number(address.longitude),
    },
    bookingDate: isLater ? scheduledDate : bookingDate ? new Date(bookingDate) : new Date(),
    postalCode: normalizedPostalCode,
    currency: "GBP",
    payment: {
      method: method === "wallet" ? "wallet" : "online",
      // Card hold sheet confirm honay par lagta hai — start par verify
      // hota hai. Wallet / £0 par abhi se "authorised" hai.
      status: method === "wallet" || finalPrice <= 0 ? "authorised" : "pending",
      authorisationMethod: method,
      authorisedAt:
        method === "wallet" || finalPrice <= 0 ? new Date() : null,
      walletAmount: 0,
      cardAmount: 0,
    },
    status: "searching",
    earlyCommencement: normalizeEarlyCommencement(earlyCommencement),
    searchRound: 0,
    searchExpiresAt: null,
    bookingType: isLater ? "later" : "now",
    scheduledAt: isLater ? scheduledDate : null,
    statusHistory: [
      {
        status: "searching",
        at: new Date(),
        by: "user",
        note: isLater
          ? "Later booking created — authorising payment"
          : "Booking created — authorising payment",
      },
    ],
  });

  let clientSecret = null;
  let paymentIntentId = null;
  if (method === "card" && finalPrice > 0) {
    try {
      const paymentIntent = await getStripe().paymentIntents.create({
        amount: Math.round(finalPrice * 100),
        currency: "gbp",
        // HOLD: paisa abhi nahi katega. Provider accept kare to capture,
        // na kare / cancel ho to yehi intent cancel (release) ho jata hai.
        capture_method: "manual",
        automatic_payment_methods: { enabled: true },
        metadata: {
          userId: userId.toString(),
          bookingId: booking._id.toString(),
          providerId: "",
          type: "booking",
          owvoSearch: "1",
          bookingType: booking.bookingType,
          walletAmount: "0",
          cardAmount: String(finalPrice),
        },
        description: `owvo booking ${booking._id}`,
      });
      clientSecret = paymentIntent.client_secret;
      paymentIntentId = paymentIntent.id;
      booking.payment.paymentIntentId = paymentIntent.id;
      booking.payment.trxId = paymentIntent.id;
      await booking.save();
      await paymentInfo.create({
        userId,
        bookingId: booking._id,
        providerId: null,
        price: finalPrice,
        currency: "GBP",
        transactionId: paymentIntent.id,
        paymentStatus: "pending",
        status: "pending",
        paymentMethod: "card",
        type: "booking",
        walletAmount: 0,
        cardAmount: finalPrice,
      });
    } catch (stripeError) {
      // Hold ban hi nahi paya — adhoori booking peeche na chhoro.
      await Booking.findByIdAndDelete(booking._id).catch(() => null);
      throw new AppError(
        httpStatus.BAD_GATEWAY,
        "Could not start card authorisation. Please try again."
      );
    }
  }

  broadcast("admin_booking_created", toAdminBookingPayload(booking));
  recordActivity({
    req,
    action: "booking.search_created",
    entityType: "booking",
    entityId: booking._id,
    metadata: {
      bookingId: booking._id.toString(),
      service: bookedService.title || "",
      finalPrice,
      paymentMethod: method,
      bookingType: booking.bookingType,
    },
  });

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Booking created — authorise payment to start searching",
    data: {
      booking,
      payment: {
        clientSecret,
        paymentIntentId,
        amount: finalPrice,
        method,
      },
    },
  });
});

// Round shuru karna (start = round 1, retry = agla round) — hold pehle
// verify hota hai, phir atomic update se round khulta hai aur eligible
// providers ko broadcast jata hai.
const beginSearchRound = async (req, res, { isRetry }) => {
  const { booking: found, isOwner } = await ownSearchBooking(req);
  if (!isOwner) {
    throw new AppError(httpStatus.FORBIDDEN, "Access denied");
  }
  let booking = await expireSearchRoundIfNeeded(found);

  if (booking.status === "accepted") {
    // Pehle hi accept ho chuki — mojooda haalat hi jawab hai.
    return sendResponse(res, {
      statusCode: httpStatus.OK,
      success: true,
      message: "Booking already accepted",
      data: await searchStatePayload(booking),
    });
  }
  if (booking.status === "cancelled") {
    throw new AppError(httpStatus.BAD_REQUEST, "This booking has been cancelled");
  }
  if (booking.status === "searching" && (booking.searchRound || 0) >= 1) {
    // Round pehle se chal raha hai (app dobara khuli / double tap) —
    // naya round mat kholo, mojooda haalat wapas do.
    return sendResponse(res, {
      statusCode: httpStatus.OK,
      success: true,
      message: "Search already in progress",
      data: await searchStatePayload(booking),
    });
  }
  if (!isRetry && booking.status === "no_provider") {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "No provider was found in the last round. Please try again."
    );
  }
  if (isRetry && booking.status !== "no_provider") {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "This booking is not waiting for another search round"
    );
  }

  const verification = await verifyAuthorisation(booking);
  if (!verification.ok) {
    throw new AppError(
      httpStatus.PAYMENT_REQUIRED,
      verification.method === "wallet"
        ? "Insufficient wallet balance for this booking."
        : "Card authorisation has not been completed. Please confirm payment first."
    );
  }

  const now = new Date();
  const nextRound = (booking.searchRound || 0) + 1;
  const updated = await Booking.findOneAndUpdate(
    {
      _id: booking._id,
      status: isRetry ? "no_provider" : "searching",
      searchRound: booking.searchRound || 0,
    },
    {
      $set: {
        status: "searching",
        searchRound: nextRound,
        searchExpiresAt: new Date(now.getTime() + SEARCH_ROUND_SECONDS * 1000),
      },
      $push: {
        statusHistory: {
          status: "searching",
          at: now,
          by: "user",
          note: `Search round ${nextRound} started`,
        },
      },
    },
    { new: true }
  );
  if (!updated) {
    // Usi lamhe haalat badal gayi (accept/cancel/doosra tap) — taza do.
    const fresh = await Booking.findById(booking._id);
    return sendResponse(res, {
      statusCode: httpStatus.OK,
      success: true,
      message: "Search state updated",
      data: await searchStatePayload(fresh),
    });
  }

  const { notifiedCount, diagnostics } = await broadcastSearchRound(updated);
  recordActivity({
    req,
    action: isRetry ? "booking.search_retry" : "booking.search_started",
    entityType: "booking",
    entityId: updated._id,
    metadata: {
      bookingId: updated._id.toString(),
      searchRound: updated.searchRound,
      notifiedProviders: notifiedCount,
      eligibility: diagnostics || null,
    },
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Searching for a provider",
    data: {
      ...(await searchStatePayload(updated)),
      notifiedProviders: notifiedCount,
    },
  });
};

export const startSearchBooking = catchAsync(async (req, res) =>
  beginSearchRound(req, res, { isRetry: false })
);

export const retrySearchBooking = catchAsync(async (req, res) =>
  beginSearchRound(req, res, { isRetry: true })
);

export const cancelSearchBookingEndpoint = catchAsync(async (req, res) => {
  const { booking: found, isOwner } = await ownSearchBooking(req);
  if (!isOwner) {
    throw new AppError(httpStatus.FORBIDDEN, "Access denied");
  }
  const booking = await expireSearchRoundIfNeeded(found);
  if (booking.status === "cancelled") {
    return sendResponse(res, {
      statusCode: httpStatus.OK,
      success: true,
      message: "Booking already cancelled",
      data: await searchStatePayload(booking),
    });
  }
  if (!isSearchBooking(booking)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "This booking has already been accepted and cannot be cancelled from search"
    );
  }
  const cancelled = await cancelSearchBooking(booking, {
    by: "user",
    reason: typeof req.body?.reason === "string" ? req.body.reason.trim() : "",
    req,
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Booking cancelled — you have not been charged",
    data: await searchStatePayload(cancelled),
  });
});

export const getSearchStatus = catchAsync(async (req, res) => {
  const { booking: found } = await ownSearchBooking(req);
  const booking = await expireSearchRoundIfNeeded(found);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Search status fetched",
    data: await searchStatePayload(booking),
  });
});
