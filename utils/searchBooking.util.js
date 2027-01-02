import Stripe from "stripe";
import { Booking } from "../model/booking.model.js";
import { paymentInfo } from "../model/payment.model.js";
import { Rating } from "../model/rating.model.js";
import { Service } from "../model/service.model.js";
import { User } from "../model/user.model.js";
import { Wallet } from "../model/wallet.model.js";
import { WalletTransaction } from "../model/walletTransaction.model.js";
import { broadcast, emitToUser } from "../socket/socket.js";
import { recordActivity } from "./activityLog.util.js";
import { sendAdminAlert } from "./adminAlert.util.js";
import { isProviderAvailableNow } from "./availability.util.js";
import { ensureProviderServices } from "./defaultServices.util.js";
import { notifyUser } from "./fcm.util.js";
import {
  countDayBookings,
  dailyBookingCap,
  formatLondonDateTime,
  hasSlotConflict,
  isWithinScheduleLondon,
  serviceDurationMin,
} from "./laterBooking.util.js";
import { refreshProviderBusyState } from "./providerBusy.util.js";
import {
  coverageForPostcode,
  getServiceAreaState,
  providerPostcodeOf,
} from "./serviceArea.util.js";

// ─── Uber-style searching flow (client board, 18 Dec) ────────────────────────
// Customer pehle Book & Pay karta hai: card par Stripe authorisation HOLD
// (manual-capture PaymentIntent — paisa kata NAHI), wallet par sirf balance
// check. Phir 30-second ke rounds me qareebi eligible providers ko request
// jati hai; pehla accept jeet-ta hai aur usi lamhe hold CAPTURE (card) ya
// wallet DEBIT hota hai. Koi accept na kare / customer cancel kare to hold
// RELEASE ho jata hai — customer se kabhi charge nahi hota, refund ka
// intezaar bhi nahi. Yeh file usi flow ka saara shared logic rakhti hai;
// controllers sirf HTTP ki parat hain.

export const SEARCH_ROUND_SECONDS = 30;
export const SEARCH_ABANDON_MINUTES = 15;
// Nearby washers wala hi daira (getNearbyWashers ka default 5 km).
export const SEARCH_RADIUS_METRES =
  Number(process.env.SEARCH_RADIUS_METRES) || 5000;

const getStripe = () =>
  new Stripe(process.env.STRIPE_SECRET_KEY, {
    apiVersion: process.env.STRIPE_API_VERSION || "2025-11-17.clover",
  });

export const asMoney = (value) =>
  Math.round((Number(value) || 0) * 100) / 100;

export const isSearchBooking = (booking) =>
  Boolean(booking) &&
  (booking.status === "searching" || booking.status === "no_provider");

// Provider ka wash (service) address — serviceLocationAddress pehle,
// warna providerAddress. Customer ko yehi address dikhta hai.
export const washAddressOf = (provider) => {
  const service = provider?.serviceLocationAddress || {};
  const home = provider?.providerAddress || {};
  const streetAddress = service.streetAddress || home.streetAddress || "";
  const city = service.city || home.city || "";
  const postcode = service.postcode || home.postcode || "";
  return {
    streetAddress,
    city,
    postcode,
    fullAddress: [streetAddress, city, postcode].filter(Boolean).join(", "),
  };
};

// Accepted provider ka woh khulasa jo customer ki searching/accepted
// screen ko chahiye (photo, naam, rating, wash address, type, location).
export const providerSummary = async (provider) => {
  if (!provider) return null;
  const doc =
    typeof provider.toObject === "function" ? provider.toObject() : provider;
  let averageRating = 0;
  let totalRatings = 0;
  try {
    const agg = await Rating.aggregate([
      { $match: { provider: doc._id } },
      { $group: { _id: "$provider", avg: { $avg: "$rating" }, count: { $sum: 1 } } },
    ]);
    if (agg[0]) {
      averageRating = Math.round(agg[0].avg * 10) / 10;
      totalRatings = agg[0].count;
    }
  } catch (_) {
    /* rating na mile to 0 — screen imaandaar khaali haalat dikhayegi */
  }
  const washAddress = washAddressOf(doc);
  return {
    _id: doc._id?.toString(),
    name: doc.name || "",
    fullName: doc.name || "",
    photo: doc.photo || "",
    phoneNumber: doc.phoneNumber || "",
    providerType: doc.providerType || "driveway",
    location: doc.location || null,
    providerAddress: doc.providerAddress || null,
    serviceLocationAddress: doc.serviceLocationAddress || null,
    washAddress,
    address: washAddress.fullAddress,
    averageRating,
    rating: averageRating,
    totalRatings,
  };
};

// Chuni hui service ko admin catalog wali service par resolve karo.
// App catalog wali id bhi bhej sakti hai aur kisi provider ki copy ki id
// bhi (service-first flow) — dono surat me asal qeemat catalog (admin)
// wali hi lagti hai, aur catalog band (isActive false) ho to null.
export const resolveCatalogService = async (serviceId) => {
  const chosen = await Service.findOne({
    _id: serviceId,
    catalogKey: { $exists: true, $ne: null },
  }).lean();
  if (!chosen) return null;
  if (!chosen.provider) {
    return chosen.isActive ? { chosen, catalog: chosen } : null;
  }
  const catalog = await Service.findOne({
    catalogKey: chosen.catalogKey,
    provider: null,
  }).lean();
  if (!catalog || !catalog.isActive) return null;
  return { chosen, catalog };
};

// ─── Eligibility ─────────────────────────────────────────────────────────────
// Nearby washers wali hi shartein: online, admin-approved, policy qabool,
// enforcement saaf, active service area, chuni service provider ke pas
// ACTIVE, busy nahi (Later busy rule samet), rozana hadd baqi. Later par
// is ke ilawa tay waqt ka schedule, slot takrao aur us din ki hadd.
// Radius bhi nearby wala hi (5 km) — Try Again par daira nahi barhta
// (client ka khula sawal; barhana ho to SEARCH_RADIUS_METRES badlo).
export const findEligibleProviders = async (booking) => {
  const diagnostics = { notifiedCount: 0 };
  const service = await Service.findById(booking.service)
    .select("_id catalogKey title price serviceType durationMinutes")
    .lean();
  if (!service?.catalogKey) {
    diagnostics.reason = "service_not_found";
    return { service, eligible: [], diagnostics };
  }

  const lat = Number(booking.address?.latitude);
  const lng = Number(booking.address?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    diagnostics.reason = "booking_location_missing";
    return { service, eligible: [], diagnostics };
  }
  // Gate-by-gate ginati sirf diagnostics ke liye (admin activity + log).
  // Koi gate nahi badla — eligibility pehle jaisi hi hai.
  try {
    const [online, approved, policy] = await Promise.all([
      User.countDocuments({ role: "provider", isOnline: true }),
      User.countDocuments({
        role: "provider",
        isOnline: true,
        "adminVerification.status": "approved",
      }),
      User.countDocuments({
        role: "provider",
        isOnline: true,
        "adminVerification.status": "approved",
        "enforcement.status": { $nin: ["suspended", "banned"] },
        "policyAcceptance.safetyGuidelinesAccepted": true,
        "policyAcceptance.washerAgreementAccepted": true,
      }),
    ]);
    diagnostics.onlineProviders = online;
    diagnostics.approvedOnline = approved;
    diagnostics.policyAcceptedOnline = policy;
  } catch (_) { /* diagnostics fail ho to search nahi rukta */ }

  const washers = await User.find({
    role: "provider",
    isOnline: true,
    "adminVerification.status": "approved",
    "enforcement.status": { $nin: ["suspended", "banned"] },
    "policyAcceptance.safetyGuidelinesAccepted": true,
    "policyAcceptance.washerAgreementAccepted": true,
    location: {
      $nearSphere: {
        $geometry: { type: "Point", coordinates: [lng, lat] },
        $maxDistance: SEARCH_RADIUS_METRES,
      },
    },
  }).select(
    "_id name photo phoneNumber isOnline isBusy dailyWashLimit location availability providerAddress serviceLocationAddress providerType"
  );

  // Simplified flow: Driveway/Local choice — sirf usi type ke
  // providers. providerType na ho to driveway mana jata hai
  // (app ka purana rule). requestedProviderType null = sab.
  diagnostics.withinRadius = washers.length;
  const typeFiltered =
    booking.requestedProviderType === "driveway" ||
    booking.requestedProviderType === "local"
      ? washers.filter(
          (w) =>
            (w.providerType === "local" ? "local" : "driveway") ===
            booking.requestedProviderType
        )
      : washers;

  const declined = new Set(
    (booking.searchDeclinedBy || []).map((id) => id.toString())
  );
  diagnostics.typeMatched = typeFiltered.length;
  let candidates = typeFiltered.filter((w) => !declined.has(w._id.toString()));
  diagnostics.notDeclined = candidates.length;

  // Service Areas: sirf ACTIVE area walay providers (nearby jaisa hi).
  const saState = await getServiceAreaState();
  if (saState.restricted) {
    candidates = candidates.filter(
      (w) => coverageForPostcode(saState, providerPostcodeOf(w)).covered
    );
  }
  diagnostics.inServiceArea = candidates.length;
  if (!candidates.length) {
    diagnostics.reason = "none_in_service_area_or_earlier_gate";
    return { service, eligible: [], diagnostics };
  }

  // Jin providers ki service copies kabhi bani hi nahi, un ki pehle bana
  // lo (nearby endpoint bhi yehi karta hai) — warna woh hamesha bahar
  // reh jate. Provider ki apni band ki hui service band hi rehti hai.
  const candidateIds = candidates.map((w) => w._id);
  const withRecords = new Set(
    (await Service.distinct("provider", { provider: { $in: candidateIds } })).map(
      (id) => id.toString()
    )
  );
  await Promise.all(
    candidateIds
      .filter((id) => !withRecords.has(id.toString()))
      .map((id) => ensureProviderServices(id).catch(() => null))
  );

  // Chuni service provider ke pas ACTIVE ho — yehi asal "offers" check hai.
  const copies = await Service.find({
    catalogKey: service.catalogKey,
    provider: { $in: candidateIds },
    isActive: true,
  })
    .select("_id provider")
    .lean();
  const copyByProvider = new Map(
    copies.map((copy) => [copy.provider.toString(), copy._id])
  );
  candidates = candidates.filter((w) => copyByProvider.has(w._id.toString()));
  diagnostics.offersService = candidates.length;

  const isLater = booking.bookingType === "later";
  const when = isLater
    ? new Date(booking.scheduledAt || booking.bookingDate)
    : new Date(booking.bookingDate || Date.now());

  const checks = await Promise.all(
    candidates.map(async (washer) => {
      try {
        if (isLater) {
          if (!isWithinScheduleLondon(washer, when)) return null;
          const londonDay = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Europe/London",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          }).format(when);
          const [dayCount, cap, conflict] = await Promise.all([
            countDayBookings(washer._id, londonDay),
            dailyBookingCap(washer),
            hasSlotConflict(washer._id, when, serviceDurationMin(service)),
          ]);
          if (dayCount >= cap || conflict) return null;
        } else {
          if (!isProviderAvailableNow(washer, when)) return null;
          if (washer.dailyWashLimit <= 0) return null;
          const activeBooking = await refreshProviderBusyState(washer);
          if (activeBooking) return null;
        }
        return {
          provider: washer,
          serviceCopyId: copyByProvider.get(washer._id.toString()),
        };
      } catch (_) {
        return null;
      }
    })
  );

  const eligible = checks.filter(Boolean);
  diagnostics.availableNotBusyWithinLimit = eligible.length;
  diagnostics.notifiedCount = eligible.length;
  if (!eligible.length) diagnostics.reason = "none_available_or_earlier_gate";
  return { service, eligible, diagnostics };
};

// ─── Broadcast ───────────────────────────────────────────────────────────────
// Har eligible provider ko wohi "new_booking_request" socket event + FCM
// job alert jo aaj ki Now booking par jata hai, searching ke extra fields
// (searchRound / searchExpiresAt) ke sath — provider app 30s ka timer
// inhi se chalati hai.
export const broadcastSearchRound = async (booking) => {
  const { service, eligible, diagnostics } =
    await findEligibleProviders(booking);
  // Har round ki wajah log me — "job kyun nahi gaya" foran pata chale.
  console.log(
    "[search] booking=%s round=%s notified=%s diagnostics=%s",
    booking._id?.toString(),
    booking.searchRound,
    eligible.length,
    JSON.stringify(diagnostics || {})
  );

  const customer = await User.findById(booking.user)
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
    : { _id: booking.user.toString() };

  const servicePayload = service
    ? { ...service, _id: service._id.toString() }
    : { _id: booking.service.toString() };
  const vehiclePayload = booking.vehicleSnapshot?.registrationNo
    ? { _id: booking.vehicle?.toString() || null, ...booking.vehicleSnapshot }
    : null;
  const isLater = booking.bookingType === "later";

  const payload = {
    _id: booking._id.toString(),
    bookingId: booking._id.toString(),
    status: "searching",
    searchRound: booking.searchRound,
    searchExpiresAt: booking.searchExpiresAt,
    user: customerPayload,
    userId: booking.user.toString(),
    service: servicePayload,
    serviceId: booking.service.toString(),
    serviceType: service?.serviceType,
    vehicle: vehiclePayload,
    vehicleId: vehiclePayload?._id,
    vehicleType: vehiclePayload?.size,
    carType: vehiclePayload
      ? [vehiclePayload.make, vehiclePayload.model, vehiclePayload.size]
          .filter(Boolean)
          .join(" ")
      : undefined,
    address: booking.address,
    customerLocation: {
      type: "Point",
      coordinates: [booking.address.longitude, booking.address.latitude],
    },
    bookingDate: booking.bookingDate,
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
  };

  for (const { provider } of eligible) {
    emitToUser(provider._id.toString(), "new_booking_request", payload);
    notifyUser(provider._id.toString(), {
      title: isLater ? "New later booking request!" : "New booking request!",
      body: isLater
        ? `${customerPayload.name || "A customer"} requested ${service?.title || "a wash"} for ${formatLondonDateTime(booking.scheduledAt || booking.bookingDate)} — £${booking.finalPrice}. You have 30 seconds to accept.`
        : `${customerPayload.name || "A customer"} requested ${service?.title || "a wash"} — £${booking.finalPrice}. You have 30 seconds to accept.`,
      data: {
        type: "new_booking_request",
        bookingId: booking._id.toString(),
        // Searching round sirf 30s ka hai — Later par bhi job-alert awaz,
        // warna provider waqt par jawab hi nahi de payega.
        jobAlert: "1",
        searchRound: String(booking.searchRound || 1),
        searchExpiresAt: booking.searchExpiresAt
          ? new Date(booking.searchExpiresAt).toISOString()
          : "",
      },
    });
  }

  const notifiedIds = eligible.map(({ provider }) => provider._id);
  await Booking.updateOne(
    { _id: booking._id },
    { $set: { searchNotifiedProviders: notifiedIds } }
  );
  booking.searchNotifiedProviders = notifiedIds;

  broadcast("admin_booking_status_updated", {
    bookingId: booking._id.toString(),
    status: booking.status,
    searchRound: booking.searchRound,
    paymentStatus: booking.payment?.status,
    providerId: null,
    userId: booking.user.toString(),
    updatedAt: new Date(),
  });

  return { notifiedCount: eligible.length, eligible, diagnostics };
};

// Providers ke popup band karna — wohi "booking_cancelled" event jo aaj
// customer-cancel par jata hai (provider app isay pehle se samajhti hai).
export const dismissSearchPopup = (booking, { exceptProviderId, message } = {}) => {
  const except = exceptProviderId?.toString();
  for (const providerId of booking.searchNotifiedProviders || []) {
    if (except && providerId.toString() === except) continue;
    emitToUser(providerId.toString(), "booking_cancelled", {
      bookingId: booking._id.toString(),
      status: booking.status,
      searchRound: booking.searchRound,
      message: message || "This booking is no longer available.",
    });
  }
};

// ─── Authorisation hold: verify / capture / release ─────────────────────────

const paymentIntentIdOf = (booking) =>
  booking.payment?.paymentIntentId || booking.payment?.trxId || "";

// Round shuru karne se pehle tasdeeq: card hold asal me laga hai
// (requires_capture) ya wallet me paisa maujood hai. £0 booking
// (100% coupon) par hold ki zaroorat hi nahi.
export const verifyAuthorisation = async (booking) => {
  const amount = asMoney(booking.finalPrice);
  if (amount <= 0) return { ok: true, method: booking.payment?.authorisationMethod || "card" };

  if (booking.payment?.authorisationMethod === "wallet") {
    const wallet = await Wallet.findOne({ user: booking.user }).lean();
    const balance = asMoney(wallet?.balance || 0);
    return balance >= amount
      ? { ok: true, method: "wallet", balance }
      : { ok: false, method: "wallet", balance, reason: "insufficient_wallet" };
  }

  const piId = paymentIntentIdOf(booking);
  if (!piId) return { ok: false, method: "card", reason: "missing_payment_intent" };
  const pi = await getStripe().paymentIntents.retrieve(piId);
  if (pi.status === "requires_capture") {
    if (booking.payment.status !== "authorised") {
      booking.payment.status = "authorised";
      booking.payment.authorisedAt = booking.payment.authorisedAt || new Date();
      await booking.save();
    }
    return { ok: true, method: "card", stripeStatus: pi.status };
  }
  if (pi.status === "succeeded") {
    // Hold pehle hi capture ho chuka (maslan webhook pehle aa gaya).
    return { ok: true, method: "card", stripeStatus: pi.status, alreadyCaptured: true };
  }
  return { ok: false, method: "card", stripeStatus: pi.status, reason: "not_authorised" };
};

// Accept jeetne par hold ko asal adaigi banana. Yeh kabhi throw nahi
// karta: capture fail ho jaye to booking accepted hi rehti hai, payment
// "capture_failed" mark hota hai aur admin ko activity + email alert
// jata hai — paisa baad me admin sambhal sakta hai, customer ka safar
// nahi rukta. (PAYGATE phir bhi arrived/ongoing par paid mangta hai,
// is liye capture_failed booking aage nahi barhegi jab tak admin theek
// na kare — yehi mehfooz raasta hai.)
export const captureAuthorisation = async (booking) => {
  const amount = asMoney(booking.finalPrice);
  try {
    if (amount <= 0) {
      booking.payment.status = "paid";
      booking.payment.capturedAt = new Date();
      await booking.save();
      return { ok: true, method: booking.payment.authorisationMethod || "card" };
    }

    if (booking.payment?.authorisationMethod === "wallet") {
      const debited = await Wallet.findOneAndUpdate(
        { user: booking.user, balance: { $gte: amount } },
        { $inc: { balance: -amount } },
        { new: true }
      );
      if (!debited) throw new Error("Insufficient wallet balance at capture");
      const walletTxn = await WalletTransaction.create({
        wallet: debited._id,
        user: booking.user,
        type: "payment",
        amount: -amount,
        balanceAfter: debited.balance,
        booking: booking._id,
        status: "complete",
        note: "Searching booking accepted — wallet debited",
      });
      await paymentInfo.create({
        userId: booking.user,
        bookingId: booking._id,
        providerId: booking.provider,
        price: amount,
        currency: booking.currency || "GBP",
        transactionId: walletTxn.txnNumber,
        paymentStatus: "complete",
        status: "success",
        paymentMethod: "wallet",
        type: "booking",
        walletAmount: amount,
        cardAmount: 0,
      });
      booking.payment.method = "wallet";
      booking.payment.status = "paid";
      booking.payment.trxId = walletTxn.txnNumber;
      booking.payment.walletAmount = amount;
      booking.payment.cardAmount = 0;
      booking.payment.capturedAt = new Date();
      await booking.save();
      return { ok: true, method: "wallet" };
    }

    const piId = paymentIntentIdOf(booking);
    if (!piId) throw new Error("No PaymentIntent to capture");
    const stripe = getStripe();
    let pi = await stripe.paymentIntents.retrieve(piId);
    if (pi.status === "requires_capture") {
      pi = await stripe.paymentIntents.capture(piId);
    }
    if (pi.status !== "succeeded") {
      throw new Error(`PaymentIntent capture ended in status ${pi.status}`);
    }
    await paymentInfo.findOneAndUpdate(
      { transactionId: piId },
      {
        $set: {
          providerId: booking.provider,
          paymentStatus: "complete",
          status: "success",
          paymentMethod: pi.payment_method_types?.[0] || "card",
          walletAmount: 0,
          cardAmount: amount,
        },
      }
    );
    booking.payment.method = "online";
    booking.payment.status = "paid";
    booking.payment.trxId = piId;
    booking.payment.walletAmount = 0;
    booking.payment.cardAmount = amount;
    booking.payment.capturedAt = new Date();
    await booking.save();
    return { ok: true, method: "card" };
  } catch (error) {
    console.error(
      `Search booking ${booking._id} capture failed:`,
      error?.message || error
    );
    try {
      booking.payment.status = "capture_failed";
      booking.payment.captureError = (error?.message || "Capture failed").slice(0, 500);
      await booking.save();
    } catch (_) {
      /* booking save bhi fail ho to neeche wale alerts phir bhi jayen */
    }
    recordActivity({
      action: "booking.payment_capture_failed",
      entityType: "booking",
      entityId: booking._id,
      metadata: {
        bookingId: booking._id.toString(),
        providerId: booking.provider?.toString() || null,
        amount,
        error: error?.message || "Capture failed",
      },
    });
    sendAdminAlert(
      "payment_capture_failed",
      "Booking payment capture failed",
      `A searching booking (${booking._id}) was accepted but its payment of £${amount.toFixed(2)} could not be captured.\n\nReason: ${error?.message || "Unknown"}\n\nOpen the admin panel (Bookings) to review this booking before the wash starts.`
    );
    broadcast("admin_booking_status_updated", {
      bookingId: booking._id.toString(),
      status: booking.status,
      paymentStatus: "capture_failed",
      providerId: booking.provider?.toString() || null,
      userId: booking.user.toString(),
      updatedAt: new Date(),
    });
    return { ok: false, error: error?.message || "Capture failed" };
  }
};

// Hold chorna — customer se kuch kata hi nahi tha, is liye koi Refund
// record NAHI banta (admin ki refunds list me jhooti entry nahi jati).
// Wallet par to debit hua hi nahi tha, sirf status mark hota hai.
// Stripe cancel fail ho to status "authorised" hi rehta hai taake sweep
// dobara koshish kare — paisa hold me phansa na rahe.
export const releaseAuthorisation = async (booking) => {
  const amount = asMoney(booking.finalPrice);
  if (booking.payment?.status === "released" || booking.payment?.status === "refunded") {
    return { ok: true, released: true, alreadyReleased: true };
  }
  try {
    if (
      amount > 0 &&
      booking.payment?.authorisationMethod === "wallet" &&
      booking.payment?.status === "paid"
    ) {
      const wallet = await Wallet.findOneAndUpdate(
        { user: booking.user },
        { $setOnInsert: { user: booking.user } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
      const credited = await Wallet.findByIdAndUpdate(
        wallet._id,
        { $inc: { balance: amount } },
        { new: true }
      );
      await WalletTransaction.create({
        wallet: wallet._id,
        user: booking.user,
        type: "refund_credit",
        amount,
        balanceAfter: credited.balance,
        booking: booking._id,
        status: "complete",
        note: "Search cancelled — wallet payment returned",
      });
      booking.payment.status = "refunded";
      booking.payment.releasedAt = new Date();
      await booking.save();
      return { ok: true, released: true, refunded: true };
    }
    if (amount > 0 && booking.payment?.authorisationMethod !== "wallet") {
      const piId = paymentIntentIdOf(booking);
      if (piId) {
        const stripe = getStripe();
        const pi = await stripe.paymentIntents.retrieve(piId);
        if (
          ["requires_capture", "requires_payment_method", "requires_confirmation", "requires_action"].includes(pi.status)
        ) {
          await stripe.paymentIntents.cancel(piId);
        } else if (pi.status === "succeeded") {
          // Kisi payment method ne hold ke bajaye paisa foran kaat
          // liya tha — ab release mumkin nahi, mukammal refund hi
          // raasta hai taake customer ka paisa phansa na rahe.
          const refund = await stripe.refunds.create({
            payment_intent: piId,
            amount: Math.round(amount * 100),
          });
          await paymentInfo.findOneAndUpdate(
            { transactionId: piId },
            { $set: { paymentStatus: "released", status: "released" } }
          );
          booking.payment.status = "refunded";
          booking.payment.releasedAt = new Date();
          booking.refund = {
            ...(booking.refund?.toObject?.() || booking.refund || {}),
            status: "refunded",
            amount,
            refundId: refund.id,
            reason: "Search cancelled — payment refunded in full",
            at: new Date(),
          };
          await booking.save();
          return { ok: true, released: true, refunded: true };
        }
        await paymentInfo.findOneAndUpdate(
          { transactionId: piId },
          { $set: { paymentStatus: "released", status: "released" } }
        );
      }
    }
    booking.payment.status = "released";
    booking.payment.releasedAt = new Date();
    await booking.save();
    return { ok: true, released: true };
  } catch (error) {
    console.error(
      `Search booking ${booking._id} hold release failed:`,
      error?.message || error
    );
    try {
      booking.payment.captureError = `Release failed: ${(error?.message || "").slice(0, 400)}`;
      await booking.save();
    } catch (_) {}
    return { ok: false, released: false, error: error?.message };
  }
};

// ─── Round expiry + cancel (lazy check aur sweep dono yahi istemal karte hain) ─

// 30s guzar gaye aur koi accept nahi hua → "no_provider" (Try Again ka
// intezaar). Atomic update: usi lamhe koi provider accept kar le to
// woh jeet-ta hai, yeh update khaali reh jata hai.
export const expireSearchRoundIfNeeded = async (booking) => {
  if (
    !booking ||
    booking.status !== "searching" ||
    !booking.searchExpiresAt ||
    new Date(booking.searchExpiresAt).getTime() > Date.now()
  ) {
    return booking;
  }
  const now = new Date();
  const updated = await Booking.findOneAndUpdate(
    { _id: booking._id, status: "searching", searchExpiresAt: { $lte: now } },
    {
      $set: { status: "no_provider" },
      $push: {
        statusHistory: {
          status: "no_provider",
          at: now,
          by: "system",
          note: `Search round ${booking.searchRound || 1} expired with no provider`,
        },
      },
    },
    { new: true }
  );
  if (!updated) {
    // Kisi ne usi lamhe accept/cancel kar liya — taza haalat wapas do.
    return (await Booking.findById(booking._id)) || booking;
  }
  dismissSearchPopup(updated, {
    message: "This booking request has expired.",
  });
  emitToUser(updated.user.toString(), "booking_status_update", {
    bookingId: updated._id.toString(),
    status: "no_provider",
    searchRound: updated.searchRound,
    searchExpiresAt: updated.searchExpiresAt,
    paymentStatus: updated.payment?.status,
    message: "No provider available right now. You can try again — you have not been charged.",
  });
  broadcast("admin_booking_status_updated", {
    bookingId: updated._id.toString(),
    status: "no_provider",
    searchRound: updated.searchRound,
    paymentStatus: updated.payment?.status,
    providerId: null,
    userId: updated.user.toString(),
    updatedAt: now,
  });
  return updated;
};

// Searching / no_provider booking cancel + hold release. Customer khud
// kare, admin kare ya 15-minute wali sweep — raasta ek hi hai. Pehle se
// cancelled ho to wohi haalat wapas (idempotent).
export const cancelSearchBooking = async (
  booking,
  { by = "user", reason = "", req } = {}
) => {
  const now = new Date();
  const cancelledBy = by === "admin" ? "admin" : by === "system" ? "system" : "user";
  const updated = await Booking.findOneAndUpdate(
    { _id: booking._id, status: { $in: ["searching", "no_provider"] } },
    {
      $set: {
        status: "cancelled",
        cancelledBy,
        cancelledAt: now,
        cancellationReason: reason || booking.cancellationReason || "",
      },
      $push: {
        statusHistory: {
          status: "cancelled",
          at: now,
          by: cancelledBy,
          note: reason || "Search cancelled — authorisation released",
        },
      },
    },
    { new: true }
  );
  if (!updated) {
    return (await Booking.findById(booking._id)) || booking;
  }

  const release = await releaseAuthorisation(updated);
  dismissSearchPopup(updated, {
    message: "This booking has been cancelled by the customer.",
  });
  if (cancelledBy !== "user") {
    notifyUser(updated.user.toString(), {
      title: "Booking cancelled",
      body: "Your booking search was cancelled. You have not been charged — any card hold has been released.",
      data: { type: "booking_cancelled", bookingId: updated._id.toString() },
    });
  }
  emitToUser(updated.user.toString(), "booking_status_update", {
    bookingId: updated._id.toString(),
    status: "cancelled",
    searchRound: updated.searchRound,
    paymentStatus: updated.payment?.status,
    message: "Your booking has been cancelled. You have not been charged.",
  });
  broadcast("admin_booking_status_updated", {
    bookingId: updated._id.toString(),
    status: "cancelled",
    searchRound: updated.searchRound,
    paymentStatus: updated.payment?.status,
    providerId: null,
    userId: updated.user.toString(),
    updatedAt: now,
  });
  recordActivity({
    req,
    action: "booking.search_cancelled",
    entityType: "booking",
    entityId: updated._id,
    metadata: {
      bookingId: updated._id.toString(),
      cancelledBy,
      searchRound: updated.searchRound,
      holdReleased: Boolean(release.released),
      reason: reason || undefined,
    },
  });
  return updated;
};

// ─── Safety sweep (cron/searchBooking.cron.js har minute chalata hai) ───────
// 1) Expired rounds → no_provider (app band ho tab bhi).
// 2) 15 minute se zyada searching/no_provider me atki booking (customer
//    Try Again dabaye baghair chala gaya, ya payment sheet par hi ruk
//    gaya) → auto-cancel + hold release. Paisa kabhi phansa na rahe.
// 3) Cancelled booking par hold release pehle fail hua tha → dobara.
export const sweepSearchBookings = async () => {
  const now = new Date();

  const expired = await Booking.find({
    status: "searching",
    searchExpiresAt: { $ne: null, $lte: now },
  }).limit(100);
  for (const booking of expired) {
    await expireSearchRoundIfNeeded(booking).catch((e) =>
      console.error("Search sweep expiry failed:", e?.message || e)
    );
  }

  const abandonBefore = new Date(now.getTime() - SEARCH_ABANDON_MINUTES * 60000);
  const abandoned = await Booking.find({
    status: { $in: ["searching", "no_provider"] },
    updatedAt: { $lt: abandonBefore },
  }).limit(100);
  for (const booking of abandoned) {
    await cancelSearchBooking(booking, {
      by: "system",
      reason: "Search abandoned — authorisation released automatically",
    }).catch((e) =>
      console.error("Search sweep abandon-cancel failed:", e?.message || e)
    );
  }

  const stuckHolds = await Booking.find({
    status: "cancelled",
    "payment.status": "authorised",
  }).limit(50);
  for (const booking of stuckHolds) {
    await releaseAuthorisation(booking).catch((e) =>
      console.error("Search sweep hold release failed:", e?.message || e)
    );
  }

  return {
    expired: expired.length,
    abandoned: abandoned.length,
    stuckHolds: stuckHolds.length,
  };
};
