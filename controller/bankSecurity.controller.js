import crypto from "crypto";
import httpStatus from "http-status";
import jwt from "jsonwebtoken";
import AppError from "../errors/AppError.js";
import { SecurityCode } from "../model/securityCode.model.js";
import { User } from "../model/user.model.js";
import catchAsync from "../utils/catch.Async.js";
import { sendEmail } from "../utils/sendEmail.js";
import sendResponse from "../utils/sendResponse.js";
import {
  checkVerifySmsCode,
  isSmsConfigured,
  isTwilioVerifyConfigured,
  sendSms,
  sendVerifySmsCode,
} from "../utils/sendSms.js";

// Bank-change security verification: before a provider can change their
// payout bank account, a 6-digit code is sent to the phone/email already
// on their account. A correct code earns a short-lived security token,
// which submitBankChangeRequest (user.controller.js) then requires.
//
// The code is only ever sent to the destination on the user record —
// never to an address/number supplied in the request — and only its
// hash is stored. The code itself is never returned in any response.
// SMS codes are issued and checked by Twilio Verify when it is
// configured (this server never sees the code); email codes — and
// legacy SMS, when only an Auth Token/from-number are configured —
// use the hashed local flow below.

const PURPOSE = "bank_change";
const CODE_TTL_SECONDS = 600; // 10 minutes
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_SENDS_PER_HOUR = 5;
const MAX_VERIFY_ATTEMPTS = 5;
const SECURITY_TOKEN_TTL_SECONDS = 900; // 15 minutes

/** "+447700900123" -> "••••0123" */
export const maskPhone = (value) => {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length < 4) return "";
  return `••••${digits.slice(-4)}`;
};

/** "ahmed@example.com" -> "a•••@example.com" */
export const maskEmail = (value) => {
  const email = String(value || "").trim();
  const atIndex = email.indexOf("@");
  if (atIndex < 1) return "";
  return `${email[0]}•••@${email.slice(atIndex + 1)}`;
};

/**
 * Which channels this provider can receive a code on, with masked
 * destinations for display. Shared by GET /bank/security/options and
 * the securityOptions block in GET /bank (user.controller.js).
 */
export const buildBankSecurityOptions = (user) => {
  const phone = String(user?.phoneNumber || "").trim();
  const email = String(user?.email || "").trim();
  const smsConfigured = isSmsConfigured();

  return {
    sms: {
      available: Boolean(phone) && smsConfigured,
      masked: maskPhone(phone),
      ...(phone && !smsConfigured
        ? { reason: "SMS is not configured yet" }
        : !phone
          ? { reason: "No phone number on your account" }
          : {}),
    },
    email: {
      available: Boolean(email),
      masked: maskEmail(email),
      ...(!email ? { reason: "No email address on your account" } : {}),
    },
  };
};

const hashCode = (userId, code) =>
  crypto
    .createHash("sha256")
    .update(`${userId}:${PURPOSE}:${code}`)
    .digest("hex");

const loadProvider = async (req) => {
  const user = await User.findById(req.user._id).select(
    "role email phoneNumber bankDetails"
  );
  if (!user) throw new AppError(httpStatus.NOT_FOUND, "User not found");
  if (user.role !== "provider") {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Only providers can change bank details"
    );
  }
  return user;
};

/** GET /user/bank/security/options */
export const getBankSecurityOptions = catchAsync(async (req, res) => {
  const user = await loadProvider(req);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Bank security options fetched",
    data: buildBankSecurityOptions(user),
  });
});

/**
 * POST /user/bank/security/send-code
 * Body: { channel: "sms" | "email", last4: "1234" }
 * last4 = last four digits of the CURRENT bank account (checked
 * server-side whenever an account already exists).
 */
export const sendBankSecurityCode = catchAsync(async (req, res) => {
  const user = await loadProvider(req);
  const { channel, last4 } = req.body || {};

  if (!["sms", "email"].includes(channel)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Choose how to receive your code: sms or email"
    );
  }

  // Multi-bank add/delete: code to the registered phone/email is the
  // verification, no confirm-last-4 step (app sends last4: ""). The
  // legacy change flow still sends last4 and is checked here, and
  // change-request submission re-checks it server-side regardless.
  const currentAccountNumber = user.bankDetails?.accountNumber;
  if (currentAccountNumber && String(last4 || "").replace(/\D/g, "")) {
    const expectedLast4 = String(currentAccountNumber).slice(-4);
    if (String(last4).replace(/\D/g, "") !== expectedLast4) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "The last four digits do not match your current bank account."
      );
    }
  }

  // Destination comes from the account record only.
  const options = buildBankSecurityOptions(user);
  if (!options[channel].available) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      channel === "sms" && user.phoneNumber && !isSmsConfigured()
        ? "SMS is not configured yet. Please use email verification."
        : channel === "sms"
          ? "No phone number on your account. Please use email verification."
          : "No email address on your account."
    );
  }
  const destination =
    channel === "sms" ? String(user.phoneNumber).trim() : String(user.email).trim();
  const maskedDestination = options[channel].masked;

  const now = new Date();

  // Resend cooldown: one code per minute per user.
  const latest = await SecurityCode.findOne({ user: user._id, purpose: PURPOSE })
    .sort({ createdAt: -1 })
    .select("lastSentAt");
  if (latest?.lastSentAt) {
    const elapsedSeconds = (now.getTime() - latest.lastSentAt.getTime()) / 1000;
    if (elapsedSeconds < RESEND_COOLDOWN_SECONDS) {
      const waitSeconds = Math.ceil(RESEND_COOLDOWN_SECONDS - elapsedSeconds);
      throw new AppError(
        httpStatus.TOO_MANY_REQUESTS,
        `Please wait ${waitSeconds} seconds before requesting another code.`
      );
    }
  }

  // Hourly cap across both channels.
  const sendsLastHour = await SecurityCode.countDocuments({
    user: user._id,
    purpose: PURPOSE,
    lastSentAt: { $gte: new Date(now.getTime() - 60 * 60 * 1000) },
  });
  if (sendsLastHour >= MAX_SENDS_PER_HOUR) {
    throw new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      "Too many codes requested. Please try again in an hour."
    );
  }

  // SMS via Twilio Verify: Twilio generates and owns the code, so
  // there is no local code to hash. Email (and legacy SMS) generate
  // the code here and store only its hash.
  const useTwilioVerify = channel === "sms" && isTwilioVerifyConfigured();
  const code = useTwilioVerify
    ? null
    : String(crypto.randomInt(0, 1000000)).padStart(6, "0");

  // Any earlier unconsumed code stops working the moment a new one is sent.
  await SecurityCode.updateMany(
    { user: user._id, purpose: PURPOSE, consumedAt: null },
    { $set: { consumedAt: now } }
  );

  const record = await SecurityCode.create({
    user: user._id,
    purpose: PURPOSE,
    channel,
    provider: useTwilioVerify ? "twilio_verify" : "local",
    codeHash: code ? hashCode(user._id, code) : null,
    expiresAt: new Date(now.getTime() + CODE_TTL_SECONDS * 1000),
    attempts: 0,
    lastSentAt: now,
    consumedAt: null,
  });

  try {
    if (useTwilioVerify) {
      await sendVerifySmsCode(destination);
    } else if (channel === "sms") {
      await sendSms(
        destination,
        `Your OWVO security code is ${code}. It expires in 10 minutes. Never share this code with anyone.`
      );
    } else {
      await sendEmail(
        destination,
        "Your OWVO security code",
        `<div style="font-family: Arial, sans-serif; max-width: 480px; margin: auto; padding: 24px;">
          <h2 style="margin: 0 0 12px;">OWVO security code</h2>
          <p style="font-size: 15px; color: #374151;">Use this code to confirm your bank detail change:</p>
          <p style="font-size: 32px; font-weight: bold; letter-spacing: 6px; margin: 20px 0;">${code}</p>
          <p style="font-size: 14px; color: #6b7280;">This code expires in 10 minutes. If you did not request it, ignore this email and do not share the code with anyone.</p>
        </div>`
      );
    }
  } catch (error) {
    // Nothing was delivered, so the stored code must not stay usable and
    // the provider should be free to retry (e.g. on the other channel)
    // straight away instead of hitting the cooldown.
    await SecurityCode.deleteOne({ _id: record._id });
    if (error instanceof AppError) throw error;
    throw new AppError(
      httpStatus.BAD_GATEWAY,
      channel === "sms"
        ? "SMS could not be sent. Please try email verification instead."
        : "Email could not be sent. Please try again."
    );
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: `Security code sent by ${channel === "sms" ? "SMS" : "email"}`,
    data: {
      channel,
      maskedDestination,
      expiresInSeconds: CODE_TTL_SECONDS,
      resendAfterSeconds: RESEND_COOLDOWN_SECONDS,
    },
  });
});

/**
 * POST /user/bank/security/verify-code
 * Body: { code: "123456" }
 * Returns a 15-minute security token for submitBankChangeRequest.
 */
export const verifyBankSecurityCode = catchAsync(async (req, res) => {
  const user = await loadProvider(req);
  const code = String(req.body?.code || "").replace(/\D/g, "");

  if (code.length !== 6) {
    throw new AppError(httpStatus.BAD_REQUEST, "Enter the 6-digit code");
  }

  const record = await SecurityCode.findOne({
    user: user._id,
    purpose: PURPOSE,
    consumedAt: null,
    expiresAt: { $gt: new Date() },
  }).sort({ createdAt: -1 });

  if (!record) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "This code has expired. Please request a new one."
    );
  }

  if (record.attempts >= MAX_VERIFY_ATTEMPTS) {
    throw new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      "Too many incorrect attempts. Please request a new code."
    );
  }

  let matched;
  if (record.provider === "twilio_verify") {
    // Twilio issued this SMS code, so Twilio checks it — against the
    // phone number on the account, never a number from the request.
    // A Twilio-side failure throws (502/429) and does not burn one of
    // the provider's attempts; only a definite "not approved" counts.
    matched = await checkVerifySmsCode(user.phoneNumber, code);
  } else {
    const expected = Buffer.from(record.codeHash || "", "hex");
    const provided = Buffer.from(hashCode(user._id, code), "hex");
    matched =
      expected.length === provided.length &&
      crypto.timingSafeEqual(expected, provided);
  }

  if (!matched) {
    record.attempts += 1;
    await record.save();
    throw new AppError(httpStatus.BAD_REQUEST, "Incorrect code");
  }

  record.consumedAt = new Date();
  await record.save();

  const secret = process.env.JWT_ACCESS_SECRET?.trim();
  if (!secret) {
    throw new AppError(
      httpStatus.INTERNAL_SERVER_ERROR,
      "Security verification is not configured. Please contact support."
    );
  }

  // Deliberately NOT an access token: no _id claim (the auth middleware
  // looks the user up by _id, so this cannot be used to call the API),
  // and type/purpose pin it to this one action for 15 minutes.
  const securityToken = jwt.sign(
    { sub: String(user._id), purpose: PURPOSE, type: "bank_security" },
    secret,
    { expiresIn: SECURITY_TOKEN_TTL_SECONDS }
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Security verification complete",
    data: {
      securityToken,
      expiresInSeconds: SECURITY_TOKEN_TTL_SECONDS,
    },
  });
});

/**
 * Used by submitBankChangeRequest: throws unless `token` is a live
 * bank-security token issued to this user.
 */
export const verifyBankSecurityToken = (token, userId) => {
  if (!token || typeof token !== "string") {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Please complete security verification"
    );
  }

  const secret = process.env.JWT_ACCESS_SECRET?.trim();
  if (!secret) {
    throw new AppError(
      httpStatus.INTERNAL_SERVER_ERROR,
      "Security verification is not configured. Please contact support."
    );
  }

  let decoded;
  try {
    decoded = jwt.verify(token, secret);
  } catch (error) {
    throw new AppError(
      httpStatus.UNAUTHORIZED,
      "Security verification has expired. Please verify again."
    );
  }

  if (
    decoded?.type !== "bank_security" ||
    decoded?.purpose !== PURPOSE ||
    String(decoded?.sub || "") !== String(userId)
  ) {
    throw new AppError(
      httpStatus.UNAUTHORIZED,
      "Security verification has expired. Please verify again."
    );
  }

  return decoded;
};
