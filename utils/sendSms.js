import httpStatus from "http-status";
import AppError from "../errors/AppError.js";

// Twilio SMS via its REST APIs (no SDK dependency — Node's global fetch).
// Credentials are read at call time so configuring them on the host
// (Render env vars) takes effect without a code change. Two setups are
// supported, checked in this order:
//
// 1. Twilio Verify (preferred — what the client supplied): Twilio
//    generates, sends and checks the 6-digit code itself, so no code
//    ever passes through or is stored by this server.
//      TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID, TWILIO_API_KEY_SECRET,
//      TWILIO_VERIFY_SERVICE_SID
// 2. Legacy Messages API fallback: we generate the code and send it as
//    a plain SMS from a purchased number.
//      TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER
const getTwilioConfig = () => ({
  accountSid: process.env.TWILIO_ACCOUNT_SID?.trim(),
  apiKeySid: process.env.TWILIO_API_KEY_SID?.trim(),
  apiKeySecret: process.env.TWILIO_API_KEY_SECRET?.trim(),
  verifyServiceSid: process.env.TWILIO_VERIFY_SERVICE_SID?.trim(),
  authToken: process.env.TWILIO_AUTH_TOKEN?.trim(),
  fromNumber: process.env.TWILIO_FROM_NUMBER?.trim(),
});

export const isTwilioVerifyConfigured = () => {
  const { accountSid, apiKeySid, apiKeySecret, verifyServiceSid } =
    getTwilioConfig();
  return Boolean(accountSid && apiKeySid && apiKeySecret && verifyServiceSid);
};

const isLegacySmsConfigured = () => {
  const { accountSid, authToken, fromNumber } = getTwilioConfig();
  return Boolean(accountSid && authToken && fromNumber);
};

export const isSmsConfigured = () =>
  isTwilioVerifyConfigured() || isLegacySmsConfigured();

/**
 * Twilio requires E.164 ("+447700900123"). Stored UK numbers may be in
 * national format ("07700900123") — normalise those; anything already
 * international is passed through with spaces/punctuation removed.
 */
export const toE164 = (value) => {
  const raw = String(value || "").trim();
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  if (raw.startsWith("+")) return `+${digits}`;
  if (digits.startsWith("00")) return `+${digits.slice(2)}`;
  if (digits.startsWith("0")) return `+44${digits.slice(1)}`;
  if (digits.startsWith("44")) return `+${digits}`;
  return `+${digits}`;
};

const twilioError = async (response, fallbackMessage) => {
  // Surface Twilio's own error code and message when there is one
  // (e.g. an invalid destination number, or a compliance block) so
  // the exact cause can be identified in the Twilio console — but
  // never the credentials or the full destination number.
  let detail = "";
  let code = null;
  try {
    const payload = await response.json();
    if (payload?.code != null) code = payload.code;
    if (payload?.message) detail = ` ${String(payload.message).slice(0, 200)}`;
  } catch (error) {
    // Non-JSON error body — the generic message below is enough.
  }
  console.error(
    `[twilio] request failed: code=${code ?? "unknown"} httpStatus=${response.status} message=${detail.trim() || "(no message)"}`
  );
  const codePart =
    code != null
      ? ` (Twilio error ${code}, HTTP ${response.status})`
      : ` (HTTP ${response.status})`;
  return new AppError(
    response.status === 429
      ? httpStatus.TOO_MANY_REQUESTS
      : httpStatus.BAD_GATEWAY,
    `${fallbackMessage.replace(/\.$/, "")}${codePart}.${detail} Please try email verification instead.`
  );
};

const verifyRequest = async (path, params) => {
  const { apiKeySid, apiKeySecret, verifyServiceSid } = getTwilioConfig();

  let response;
  try {
    response = await fetch(
      `https://verify.twilio.com/v2/Services/${verifyServiceSid}/${path}`,
      {
        method: "POST",
        headers: {
          // API Key SID/Secret authenticate the account named by
          // TWILIO_ACCOUNT_SID — no Auth Token is involved.
          Authorization: `Basic ${Buffer.from(
            `${apiKeySid}:${apiKeySecret}`
          ).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(params),
      }
    );
  } catch (error) {
    throw new AppError(
      httpStatus.BAD_GATEWAY,
      "SMS could not be sent. Please try email verification instead."
    );
  }
  return response;
};

/**
 * Ask Twilio Verify to SMS a 6-digit code to `to`. Twilio owns the
 * code; this server never sees or stores it.
 */
export const sendVerifySmsCode = async (to) => {
  if (!isTwilioVerifyConfigured()) {
    throw new AppError(
      httpStatus.SERVICE_UNAVAILABLE,
      "SMS is not configured yet. Please use email verification."
    );
  }

  const response = await verifyRequest("Verifications", {
    To: toE164(to),
    Channel: "sms",
  });

  if (!response.ok) {
    throw await twilioError(response, "SMS could not be sent.");
  }

  return response.json().catch(() => null);
};

/**
 * Check a code the provider typed against Twilio Verify.
 * Returns true only when Twilio reports the verification approved.
 * A 404 from Twilio means the verification no longer exists (expired,
 * already approved, or too many attempts) — that is a wrong/expired
 * code from the provider's point of view, not a server failure, so it
 * returns false rather than throwing.
 */
export const checkVerifySmsCode = async (to, code) => {
  if (!isTwilioVerifyConfigured()) {
    throw new AppError(
      httpStatus.SERVICE_UNAVAILABLE,
      "SMS verification is not available. Please request a new code by email."
    );
  }

  const response = await verifyRequest("VerificationCheck", {
    To: toE164(to),
    Code: String(code || ""),
  });

  if (response.status === 404) return false;
  if (!response.ok) {
    throw await twilioError(response, "The code could not be checked.");
  }

  const payload = await response.json().catch(() => null);
  return payload?.status === "approved";
};

/** Legacy path: send a server-generated code as a plain SMS. */
export const sendSms = async (to, body) => {
  const { accountSid, authToken, fromNumber } = getTwilioConfig();

  if (!accountSid || !authToken || !fromNumber) {
    throw new AppError(
      httpStatus.SERVICE_UNAVAILABLE,
      "SMS is not configured yet. Please use email verification."
    );
  }

  let response;
  try {
    response = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(
            `${accountSid}:${authToken}`
          ).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          To: toE164(to),
          From: fromNumber,
          Body: body,
        }),
      }
    );
  } catch (error) {
    throw new AppError(
      httpStatus.BAD_GATEWAY,
      "SMS could not be sent. Please try email verification instead."
    );
  }

  if (!response.ok) {
    throw await twilioError(response, "SMS could not be sent.");
  }

  return response.json().catch(() => null);
};
