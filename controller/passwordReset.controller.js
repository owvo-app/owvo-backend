import crypto from "crypto";
import httpStatus from "http-status";
import AppError from "../errors/AppError.js";
import catchAsync from "../utils/catch.Async.js";
import sendResponse from "../utils/sendResponse.js";
import { createToken, verifyToken } from "../utils/authToken.js";
import { sendEmail } from "../utils/sendEmail.js";
import {
  checkVerifySmsCode,
  isSmsConfigured,
  isTwilioVerifyConfigured,
  sendSms,
  sendVerifySmsCode,
  toE164,
} from "../utils/sendSms.js";
import { User } from "../model/user.model.js";
import { recordActivity } from "../utils/activityLog.util.js";
import { SecurityCode } from "../model/securityCode.model.js";

// Forgot-password flow (client board, 29 Dec 2026) — customers and
// providers. Replaces the old incoherent OTP path for password reset:
// the legacy /auth/forget stored a JWT-wrapped OTP while /auth/verify
// checked a different field, so the steps never agreed, accounts were
// enumerable ("User not found"), and there were no attempt limits.
//
//   POST /auth/forgot-password/send    { channel, identifier }
//   POST /auth/forgot-password/verify  { channel, identifier, code }
//     -> { resetToken } (15 minutes, single purpose)
//   POST /auth/forgot-password/reset   { resetToken, newPassword }
//
// Email codes are generated here and stored only as a SHA-256 hash.
// SMS codes are issued/checked by Twilio Verify (credentials already
// in Render env); the legacy Messages path is a fallback. Send always
// answers the same generic message whether or not the account exists,
// so the endpoint cannot be used to enumerate registered emails/phones.

const PURPOSE = "password_reset";
const CODE_TTL_SECONDS = 600; // 10 minutes
const RESEND_COOLDOWN_SECONDS = 30; // board: Resend code in 00:30
const MAX_SENDS_PER_HOUR = 5;
const MAX_VERIFY_ATTEMPTS = 5;
const RESET_TOKEN_TTL = "15m";
const GENERIC_SEND_MESSAGE =
  "If an account matches those details, a 6-digit code has been sent.";

const hashCode = (userId, code) =>
  crypto
    .createHash("sha256")
    .update(`${userId}:${PURPOSE}:${code}`)
    .digest("hex");

const normalizeEmail = (value) => value?.toString().trim().toLowerCase();

// Stored phone numbers may be national ("07700900123"), international
// ("+447700900123") or spaced — match every equivalent form.
const phoneVariants = (value) => {
  const e164 = toE164(value);
  if (!e164) return [];
  const national = e164.startsWith("+44") ? `0${e164.slice(3)}` : e164;
  return [...new Set([String(value).trim(), e164, national, e164.slice(1)])];
};

const findAccount = async (channel, identifier) => {
  const query =
    channel === "email"
      ? { email: normalizeEmail(identifier) }
      : { phoneNumber: { $in: phoneVariants(identifier) } };
  const user = await User.findOne(query);
  // Board scope is customers + providers; admin/staff reset through
  // the dashboard, never through this public flow.
  if (!user || !["user", "provider"].includes(user.role)) return null;
  return user;
};

const parseChannelAndIdentifier = (body) => {
  const channel = body?.channel?.toString().trim().toLowerCase();
  const identifier = body?.identifier?.toString().trim();
  if (!["email", "sms"].includes(channel) || !identifier) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Please choose email or SMS and enter your registered details."
    );
  }
  if (channel === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Please enter a valid email address."
    );
  }
  if (channel === "sms" && toE164(identifier).length < 10) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Please enter a valid mobile number."
    );
  }
  return { channel, identifier };
};

// Issue a fresh email reset code for a known account (shared by the
// public forgot-password flow and the admin provider reset). Applies
// the same cooldown/hourly limits; throws AppError when limited.
const issueEmailResetCode = async (user) => {
  const now = new Date();
  const recent = await SecurityCode.find({
    user: user._id,
    purpose: PURPOSE,
    lastSentAt: { $gte: new Date(now.getTime() - 60 * 60 * 1000) },
  }).sort({ lastSentAt: -1 });

  if (
    recent[0] &&
    now.getTime() - recent[0].lastSentAt.getTime() <
      RESEND_COOLDOWN_SECONDS * 1000
  ) {
    throw new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      "Please wait a minute before requesting another code."
    );
  }
  if (recent.length >= MAX_SENDS_PER_HOUR) {
    throw new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      "Too many codes requested. Please try again later."
    );
  }

  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");

  // Send first, record after: a failed send must not burn the cooldown.
  await sendEmail(
    user.email,
    "OWVO password reset code",
    `<p>Your OWVO password reset code is <strong>${code}</strong>.</p>` +
      `<p>It expires in 10 minutes. If you did not request this, ` +
      `you can ignore this email — your password will not change.</p>`
  );

  // A newer code replaces any older unconsumed one.
  await SecurityCode.updateMany(
    { user: user._id, purpose: PURPOSE, consumedAt: null },
    { consumedAt: now }
  );
  await SecurityCode.create({
    user: user._id,
    purpose: PURPOSE,
    channel: "email",
    provider: "local",
    codeHash: hashCode(user._id, code),
    expiresAt: new Date(now.getTime() + CODE_TTL_SECONDS * 1000),
    attempts: 0,
    lastSentAt: now,
  });
};

export const sendPasswordResetCode = catchAsync(async (req, res) => {
  const { channel, identifier } = parseChannelAndIdentifier(req.body);

  if (channel === "sms" && !isSmsConfigured()) {
    throw new AppError(
      httpStatus.SERVICE_UNAVAILABLE,
      "SMS is not available right now. Please use email instead."
    );
  }

  const user = await findAccount(channel, identifier);

  // No matching account: answer exactly as a successful send would.
  if (!user) {
    return sendResponse(res, {
      statusCode: httpStatus.OK,
      success: true,
      message: GENERIC_SEND_MESSAGE,
      data: { channel },
    });
  }

  if (channel === "email") {
    await issueEmailResetCode(user);
  } else {
    const now = new Date();
    const recent = await SecurityCode.find({
      user: user._id,
      purpose: PURPOSE,
      lastSentAt: { $gte: new Date(now.getTime() - 60 * 60 * 1000) },
    }).sort({ lastSentAt: -1 });

    if (
      recent[0] &&
      now.getTime() - recent[0].lastSentAt.getTime() <
        RESEND_COOLDOWN_SECONDS * 1000
    ) {
      throw new AppError(
        httpStatus.TOO_MANY_REQUESTS,
        "Please wait a minute before requesting another code."
      );
    }
    if (recent.length >= MAX_SENDS_PER_HOUR) {
      throw new AppError(
        httpStatus.TOO_MANY_REQUESTS,
        "Too many codes requested. Please try again later."
      );
    }

    const useTwilioVerify = isTwilioVerifyConfigured();
    const code = useTwilioVerify
      ? null
      : String(crypto.randomInt(0, 1000000)).padStart(6, "0");

    // Send first, record after: a failed send must not burn the cooldown.
    if (useTwilioVerify) {
      await sendVerifySmsCode(user.phoneNumber);
    } else {
      await sendSms(
        user.phoneNumber,
        `Your OWVO password reset code is ${code}. It expires in 10 minutes.`
      );
    }

    // A newer code replaces any older unconsumed one.
    await SecurityCode.updateMany(
      { user: user._id, purpose: PURPOSE, consumedAt: null },
      { consumedAt: now }
    );
    await SecurityCode.create({
      user: user._id,
      purpose: PURPOSE,
      channel,
      provider: useTwilioVerify ? "twilio_verify" : "local",
      codeHash: code ? hashCode(user._id, code) : null,
      expiresAt: new Date(now.getTime() + CODE_TTL_SECONDS * 1000),
      attempts: 0,
      lastSentAt: now,
    });
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: GENERIC_SEND_MESSAGE,
    data: { channel },
  });
});

export const verifyPasswordResetCode = catchAsync(async (req, res) => {
  const { channel, identifier } = parseChannelAndIdentifier(req.body);
  const code = req.body?.code?.toString().trim();
  if (!/^\d{6}$/.test(code || "")) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Please enter the 6-digit code."
    );
  }

  const invalid = () =>
    new AppError(
      httpStatus.BAD_REQUEST,
      "That code is incorrect or has expired. Please request a new code."
    );

  const user = await findAccount(channel, identifier);
  if (!user) throw invalid();

  const record = await SecurityCode.findOne({
    user: user._id,
    purpose: PURPOSE,
    channel,
    consumedAt: null,
    expiresAt: { $gt: new Date() },
  }).sort({ createdAt: -1 });
  if (!record) throw invalid();

  if (record.attempts >= MAX_VERIFY_ATTEMPTS) {
    throw new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      "Too many incorrect attempts. Please request a new code."
    );
  }

  let approved;
  if (record.provider === "twilio_verify") {
    // A Twilio-side failure throws without burning an attempt; only a
    // definite "not approved" counts against the limit.
    approved = await checkVerifySmsCode(user.phoneNumber, code);
  } else {
    const expected = Buffer.from(record.codeHash || "", "hex");
    const actual = Buffer.from(hashCode(user._id, code), "hex");
    approved =
      expected.length === actual.length &&
      crypto.timingSafeEqual(expected, actual);
  }

  if (!approved) {
    record.attempts += 1;
    await record.save();
    throw invalid();
  }

  record.consumedAt = new Date();
  await record.save();

  const secret = process.env.JWT_ACCESS_SECRET?.trim();
  if (!secret) {
    throw new AppError(
      httpStatus.INTERNAL_SERVER_ERROR,
      "Password reset is not available right now. Please try again later."
    );
  }

  // No _id claim and a distinct type, so this can never be used as an
  // access token; it only authorises the reset call below.
  const resetToken = createToken(
    { sub: String(user._id), purpose: PURPOSE, type: "password_reset" },
    secret,
    RESET_TOKEN_TTL
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Code verified.",
    data: { resetToken },
  });
});

export const resetPasswordWithToken = catchAsync(async (req, res) => {
  const resetToken = req.body?.resetToken?.toString().trim();
  const newPassword = req.body?.newPassword?.toString();
  if (!resetToken || !newPassword) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Please enter a new password."
    );
  }
  if (newPassword.length < 6) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "New password must be at least 6 characters."
    );
  }

  const secret = process.env.JWT_ACCESS_SECRET?.trim();
  let decoded;
  try {
    decoded = verifyToken(resetToken, secret);
  } catch (error) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "This reset session has expired. Please request a new code."
    );
  }
  if (decoded?.type !== "password_reset" || decoded?.purpose !== PURPOSE) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "This reset session has expired. Please request a new code."
    );
  }

  const user = await User.findById(decoded.sub);
  if (!user || !["user", "provider"].includes(user.role)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "This reset session has expired. Please request a new code."
    );
  }

  // Pre-save hook bcrypt-hashes the password. Clearing refreshToken
  // signs out existing sessions; legacy reset fields are wiped too.
  user.password = newPassword;
  user.refreshToken = "";
  user.password_reset_token = undefined;
  user.resetPasswordOTP = undefined;
  user.resetPasswordOTPExpiry = undefined;
  await user.save();

  await SecurityCode.updateMany(
    { user: user._id, purpose: PURPOSE, consumedAt: null },
    { consumedAt: new Date() }
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Password reset successfully.",
    data: null,
  });
});

// POST /admin/providers/:id/reset-password — admin triggers the same
// 6-digit email code as the app Forgot Password flow; the provider
// verifies it in the app (Log In -> Forgot password -> Email) and
// sets a new password there. Mirrors the customer reset option.
export const sendProviderResetPassword = catchAsync(async (req, res) => {
  const provider = await User.findById(req.params.id).catch(() => null);
  if (!provider || provider.role !== "provider") {
    throw new AppError(httpStatus.NOT_FOUND, "Provider not found.");
  }
  if (!provider.email) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "This provider has no email address on file."
    );
  }

  await issueEmailResetCode(provider);

  await recordActivity({
    req,
    action: "provider.reset_password_sent",
    entityType: "user",
    entityId: provider._id,
    metadata: { email: provider.email },
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Password reset code sent to the provider's email",
    data: { providerId: provider._id },
  });
});
