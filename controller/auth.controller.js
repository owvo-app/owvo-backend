import httpStatus from "http-status";
import AppError from "../errors/AppError.js";
import {
  createToken,
  getAccessTokenExpiresIn,
  getRefreshTokenExpiresIn,
  verifyToken,
} from "../utils/authToken.js";
import catchAsync from "../utils/catch.Async.js";
import { generateOTP } from "../utils/common.Method.js";
import { recordActivity } from "../utils/activityLog.util.js";
import { sendEmail } from "../utils/sendEmail.js";
import sendResponse from "../utils/sendResponse.js";
import { User } from "./../model/user.model.js";
import {
  audienceForRole,
  getPolicyRequestIp,
  normalizePolicyDocumentsInput,
  recordCookieConsent,
  recordPolicyAcceptances,
} from "./policy.controller.js";
import { POLICY_TYPES_BY_AUDIENCE } from "../model/policyDocument.model.js";
import { serializeBankAccounts } from "../utils/bankAccounts.util.js";


const generateVerificationCode = () => {
  return Math.floor(1000 + Math.random() * 9000);
};

const normalizeEmail = (email) => email?.toString().trim().toLowerCase();

const getSafeUser = (user) => {
  const userObj = user.toObject ? user.toObject() : { ...user };
  delete userObj.password;
  delete userObj.refreshToken;
  delete userObj.password_reset_token;
  // Asal account number/sort code login response me kabhi nahi —
  // sirf masked shakal (multi-bank accounts bhi serialized).
  if (userObj.bankDetails) {
    const bd = userObj.bankDetails;
    const digits = String(bd.accountNumber || "").replace(/\D/g, "");
    const sort = String(bd.sortCode || "").replace(/\D/g, "");
    userObj.bankDetails = {
      ...bd,
      accountNumber: undefined,
      sortCode: undefined,
      accountNumberMasked: digits ? `${digits.slice(0, 4)} ••••` : "",
      sortCodeMasked: sort.length === 6 ? `••-••-${sort.slice(4)}` : "",
    };
    delete userObj.bankDetails.accountNumber;
    delete userObj.bankDetails.sortCode;
  }
  userObj.bankAccounts = serializeBankAccounts(user);
  return userObj;
};

const getAuthResponseData = (user, accessToken, refreshToken) => ({
  user: getSafeUser(user),
  accessToken,
  refreshToken,
  role: user.role,
  _id: user._id,
});

const MAX_FAILED_LOGIN_ATTEMPTS = 5;
const LOGIN_LOCK_WINDOW_MS = 15 * 60 * 1000;
const loginAttemptStore = new Map();

const getLoginAttempt = (email) => {
  const attempt = loginAttemptStore.get(email);
  if (!attempt) return { count: 0, firstFailedAt: Date.now() };

  if (Date.now() - attempt.firstFailedAt > LOGIN_LOCK_WINDOW_MS) {
    loginAttemptStore.delete(email);
    return { count: 0, firstFailedAt: Date.now() };
  }

  return attempt;
};

const assertLoginNotLocked = (email) => {
  const attempt = getLoginAttempt(email);
  if (attempt.count >= MAX_FAILED_LOGIN_ATTEMPTS) {
    throw new AppError(
      429,
      "Too many failed login attempts. Please try again after 15 minutes."
    );
  }
};

const recordFailedLogin = (email) => {
  const attempt = getLoginAttempt(email);
  loginAttemptStore.set(email, {
    count: attempt.count + 1,
    firstFailedAt: attempt.firstFailedAt || Date.now(),
  });
};

const clearFailedLogin = (email) => {
  loginAttemptStore.delete(email);
};

export const register = catchAsync(async (req, res) => {
  const {
    email,
    password,
    confirmPassword,
    role,
    firstName,
    lastName,
    name,
    phoneNumber,
    // Policies phase (2026-12-29): optional — purana app ye na bheje
    // to registration waisa hi chalta hai. Naya app checkbox tick par
    // { documents: [{type, version}], version, device, appVersion }
    // aur alag se cookieConsent bhejta hai.
    policyAcceptance,
    cookieConsent,
  } = req.body;
  const normalizedEmail = normalizeEmail(email);
  const normalizedFirstName = firstName?.toString().trim() || "";
  const normalizedLastName = lastName?.toString().trim() || "";
  const normalizedName =
    name?.toString().trim() ||
    [normalizedFirstName, normalizedLastName].filter(Boolean).join(" ");

 
  if (!normalizedEmail || !password || !confirmPassword) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Please fill in all required fields"
    );
  }

  if (password !== confirmPassword) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Password and confirm password do not match"
    );
  }

 
  const checkUser = await User.findOne({ email: normalizedEmail });
  if (checkUser) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Email already exists, please try another email"
    );
  }

  
  const allowedRoles = ["user", "provider"];
  const assignedRole = allowedRoles.includes(role) ? role : "user";

  // Policy documents user banne se PEHLE validate — ghalat type par
  // account ban kar acceptance gum nahi hona chahiye.
  const policyDocuments = normalizePolicyDocumentsInput(
    policyAcceptance?.documents,
    policyAcceptance?.version || ""
  );
  const policyAudience = audienceForRole(assignedRole);
  for (const { type } of policyDocuments) {
    if (!POLICY_TYPES_BY_AUDIENCE[policyAudience].includes(type)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `Unknown policy document '${type}' for ${policyAudience} registration`
      );
    }
  }

  
  const user = new User({
    email: normalizedEmail,
    password,
    role: assignedRole,
    name: normalizedName,
    // Create-account board par phone number bhi hai — bheja jaye to
    // save ho, na bheja jaye to purana behaviour (baad mein profile se).
    ...(phoneNumber?.toString().trim()
      ? { phoneNumber: phoneNumber.toString().trim() }
      : {}),
    verificationInfo: { token: "", verified: true },
  });

  
  const jwtPayload = {
    _id: user._id,
    email: user.email,
    role: user.role,
  };

  
  const accessToken = createToken(
    jwtPayload,
    process.env.JWT_ACCESS_SECRET,
    getAccessTokenExpiresIn()
  );

  const refreshToken = createToken(
    jwtPayload,
    process.env.JWT_REFRESH_SECRET,
    getRefreshTokenExpiresIn()
  );

  user.refreshToken = refreshToken;
  await user.save();

  // Acceptance + cookie consent user banne ke baad record hote hain.
  // Record fail ho jaye to registration nahi rukti (account ban chuka
  // hai) — app GET /policies/my-status se check karke POST
  // /policies/accept se dobara bhej sakti hai.
  let policyRecorded = false;
  if (policyDocuments.length > 0) {
    try {
      await recordPolicyAcceptances(user, policyDocuments, {
        device: policyAcceptance?.device || "",
        appVersion: policyAcceptance?.appVersion || "",
        ipAddress: getPolicyRequestIp(req),
        source: "registration",
      });
      policyRecorded = true;
    } catch (err) {
      console.error("Failed to record registration policy acceptance:", err);
    }
  }
  if (cookieConsent && typeof cookieConsent === "object") {
    try {
      await recordCookieConsent(
        user,
        { ...cookieConsent, source: cookieConsent.source || "registration" },
        { ipAddress: getPolicyRequestIp(req) }
      );
    } catch (err) {
      console.error("Failed to record registration cookie consent:", err);
    }
  }

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "User registered successfully",
    data: {
      ...getAuthResponseData(user, accessToken, refreshToken),
      policyRecorded,
    },
  });
});


export const login = catchAsync(async (req, res) => {
  const { email, password } = req.body;
  const normalizedEmail = normalizeEmail(email);

  if (!normalizedEmail || !password) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Email and password are required"
    );
  }

  assertLoginNotLocked(normalizedEmail);

  const user = await User.isUserExistsByEmail(normalizedEmail);
  if (!user) {
    recordFailedLogin(normalizedEmail);
    throw new AppError(httpStatus.NOT_FOUND, "User not found");
  }
  if (normalizeEmail(user.email) !== normalizedEmail) {
    throw new AppError(
      httpStatus.INTERNAL_SERVER_ERROR,
      "Authenticated account does not match requested email"
    );
  }
  if (!user.password || !(await User.isPasswordMatched(password, user.password))) {
    recordFailedLogin(normalizedEmail);
    throw new AppError(httpStatus.FORBIDDEN, "Password is not correct");
  }
  clearFailedLogin(normalizedEmail);
  // Customers redesign: deactivated/deleted account login nahi kar sakta
  // (protect wali hi pabandi login par bhi), aur suspended/banned customer
  // ko wajah ke sath saaf message milta hai.
  if (user.accountStatus === "disabled" || user.isDeleted) {
    throw new AppError(httpStatus.FORBIDDEN, "Account access has been disabled");
  }
  if (
    user.role === "user" &&
    ["suspended", "banned"].includes(user.enforcement?.status)
  ) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      user.enforcement?.reason
        ? `Your account has been suspended: ${user.enforcement.reason}`
        : "Your account has been suspended. Please contact support."
    );
  }
  if (!(await User.isOTPVerified(user._id))) {
    const otp = generateOTP();
    const jwtPayloadOTP = {
      otp: otp,
    };

    const otptoken = createToken(
      jwtPayloadOTP,
      process.env.OTP_SECRET,
      process.env.OTP_EXPIRE
    );
    user.verificationInfo.token = otptoken;
    await user.save();
    await sendEmail(user.email, "Registerd Account", `Your OTP is ${otp}`);

    return sendResponse(res, {
      statusCode: httpStatus.FORBIDDEN,
      success: false,
      message: "OTP is not verified, please verify your OTP",
      data: { email: user.email },
    });
  }
  const jwtPayload = {
    _id: user._id,
    email: user.email,
    role: user.role,
  };
  const accessToken = createToken(
    jwtPayload,
    process.env.JWT_ACCESS_SECRET,
    getAccessTokenExpiresIn()
  );

  const refreshToken = createToken(
    jwtPayload,
    process.env.JWT_REFRESH_SECRET,
    getRefreshTokenExpiresIn()
  );

  user.refreshToken = refreshToken;
  await user.save();

  if (["admin", "staff"].includes(user.role)) {
    await User.updateOne(
      { _id: user._id },
      { $set: { lastLoginAt: new Date() } }
    );
    await recordActivity({
      req: { ...req, user },
      action: "dashboard.login",
      entityType: "user",
      entityId: user._id,
      metadata: { email: user.email, role: user.role },
    });
  }

  res.cookie("refreshToken", refreshToken, {
    secure: true,
    httpOnly: true,
    sameSite: "none",
    maxAge: 1000 * 60 * 60 * 24 * 365,
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "User Logged in successfully",
    data: getAuthResponseData(user, accessToken, refreshToken),
  });
});

export const forgetPassword = catchAsync(async (req, res) => {
  const { email } = req.body;
  const normalizedEmail = normalizeEmail(email);

  const user = await User.isUserExistsByEmail(normalizedEmail);
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found");
  }

  const otp = generateOTP();
  const otpPayload = { otp };
  const otpToken = createToken(
    otpPayload,
    process.env.OTP_SECRET,
    process.env.OTP_EXPIRE
  );

  user.password_reset_token = otpToken;
  await user.save();

  await sendEmail(user.email, "Reset Password", `Your OTP is ${otp}`);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "OTP sent to your email successfully",
    data: null,
  });
});

export const resetPassword = catchAsync(async (req, res) => {
  const { email, otp, password } = req.body;
  const normalizedEmail = normalizeEmail(email);

  const user = await User.isUserExistsByEmail(normalizedEmail);
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found");
  }

  if (!user.password_reset_token) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Password reset token is invalid or expired"
    );
  }

  let decoded;
  try {
    decoded = verifyToken(user.password_reset_token, process.env.OTP_SECRET);
  } catch (err) {
    throw new AppError(httpStatus.BAD_REQUEST, "OTP expired or invalid");
  }

  if (decoded.otp != otp) {
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid OTP");
  }

  user.password = password;
  user.password_reset_token = undefined;
  await user.save();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Password reset successfully",
    data: null,
  });
});

export const verifyOTP = catchAsync(async (req, res, next) => {
  const { email, otp } = req.body;
  const normalizedEmail = normalizeEmail(email);

  if (!normalizedEmail || !otp) {
    return next(new AppError(400, "Email and OTP are required"));
  }

  const user = await User.findOne({ email: normalizedEmail });
  if (!user) {
    return next(new AppError(404, "User not found"));
  }

  if (
    !user.resetPasswordOTP ||
    !user.resetPasswordOTPExpiry ||
    user.resetPasswordOTP != otp ||
    user.resetPasswordOTPExpiry < Date.now()
  ) {
    return next(new AppError(400, "Invalid or expired OTP"));
  }

  user.resetPasswordOTP = undefined;
  user.resetPasswordOTPExpiry = undefined;
  user.isEmailVerified = true;
  await user.save();

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "OTP verified successfully",
    data: { email: normalizedEmail },
  });
});


export const changePassword = catchAsync(async (req, res) => {
  const { oldPassword, newPassword } = req.body;
  if (!oldPassword || !newPassword) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Old password and new password are required"
    );
  }
  if (oldPassword === newPassword) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Old password and new password cannot be same"
    );
  }
  if (newPassword.toString().length < 6) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "New password must be at least 6 characters"
    );
  }

  // The password field is select:false — load it explicitly, the same
  // way the login flow does.
  const user = await User.findById({ _id: req.user?._id }).select("+password");

  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found");
  }

  // SECURITY: the current password must be proven before a new one is
  // set. Without this check, anyone holding a logged-in session could
  // take over the account without knowing the password.
  const matched = user.password
    ? await User.isPasswordMatched(oldPassword, user.password)
    : false;
  if (!matched) {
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
    message: "Password changed",
    data: "",
  });
});

export const refreshToken = catchAsync(async (req, res) => {
  const { refreshToken } = req.body;

  if (!refreshToken) {
    throw new AppError(400, "Refresh token is required");
  }

  const decoded = verifyToken(refreshToken, process.env.JWT_REFRESH_SECRET);
  const user = await User.findById(decoded._id);
  if (!user || user.refreshToken !== refreshToken) {
    throw new AppError(401, "Invalid refresh token");
  }
  const jwtPayload = {
    _id: user._id,
    email: user.email,
    role: user.role,
  };

  const accessToken = createToken(
    jwtPayload,
    process.env.JWT_ACCESS_SECRET,
    getAccessTokenExpiresIn()
  );

  const refreshToken1 = createToken(
    jwtPayload,
    process.env.JWT_REFRESH_SECRET,
    getRefreshTokenExpiresIn()
  );
  user.refreshToken = refreshToken1;
  await user.save();

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "Token refreshed successfully",
    data: getAuthResponseData(user, accessToken, refreshToken1),
  });
});

export const logout = catchAsync(async (req, res) => {
  const user = req.user?._id;
  const user1 = await User.findByIdAndUpdate(
    user,
    { refreshToken: "" },
    { new: true }
  );

  if (user1 && ["admin", "staff"].includes(user1.role)) {
    await recordActivity({
      req: { ...req, user: user1 },
      action: "dashboard.logout",
      entityType: "user",
      entityId: user1._id,
      metadata: { email: user1.email, role: user1.role },
    });
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Logged out successfully",
    data: "",
  });
});

export const resendOTP = catchAsync(async (req, res) => {
  const { email } = req.body;
  const normalizedEmail = normalizeEmail(email);

  if (!normalizedEmail) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Email is required"
    );
  }

  const user = await User.findOne({ email: normalizedEmail });
  if (!user) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "User not found"
    );
  }

  if (user.verificationInfo?.verified === true) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "User is already verified"
    );
  }

  const otp = generateOTP();

  const otpPayload = {
    otp,
  };

  const otpToken = createToken(
    otpPayload,
    process.env.OTP_SECRET,
    process.env.OTP_EXPIRE
  );

  user.verificationInfo.token = otpToken;
  await user.save();

  await sendEmail(
    user.email,
    "OTP Verification",
    `Your OTP is ${otp}`
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "OTP resent successfully",
    data: {
      email: user.email,
    },
  });
});


