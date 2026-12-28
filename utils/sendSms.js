import httpStatus from "http-status";
import AppError from "../errors/AppError.js";

// Twilio SMS via its REST API (no SDK dependency — Node's global fetch).
// Credentials are read at call time so configuring them on the host
// (Render env vars) takes effect without a code change:
//   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER
const getTwilioConfig = () => ({
  accountSid: process.env.TWILIO_ACCOUNT_SID?.trim(),
  authToken: process.env.TWILIO_AUTH_TOKEN?.trim(),
  fromNumber: process.env.TWILIO_FROM_NUMBER?.trim(),
});

export const isSmsConfigured = () => {
  const { accountSid, authToken, fromNumber } = getTwilioConfig();
  return Boolean(accountSid && authToken && fromNumber);
};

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
        body: new URLSearchParams({ To: to, From: fromNumber, Body: body }),
      }
    );
  } catch (error) {
    throw new AppError(
      httpStatus.BAD_GATEWAY,
      "SMS could not be sent. Please try email verification instead."
    );
  }

  if (!response.ok) {
    // Surface Twilio's own error message when there is one (e.g. an
    // invalid destination number) — but never the credentials.
    let detail = "";
    try {
      const payload = await response.json();
      if (payload?.message) detail = ` ${String(payload.message).slice(0, 200)}`;
    } catch (error) {
      // Non-JSON error body — the generic message below is enough.
    }
    throw new AppError(
      httpStatus.BAD_GATEWAY,
      `SMS could not be sent.${detail} Please try email verification instead.`
    );
  }

  return response.json().catch(() => null);
};
