import express from "express";
import {
  changePassword,
  forgetPassword,
  login,
  logout,
  refreshToken,
  register,
  resetPassword,
  verifyOTP,
  resendOTP,
} from "../controller/auth.controller.js";
import { protect } from "../middleware/auth.middleware.js";
import {
  resetPasswordWithToken,
  sendPasswordResetCode,
  verifyPasswordResetCode,
} from "../controller/passwordReset.controller.js";

const router = express.Router();

router.post("/register", register);
router.post("/login", login);
router.post("/verify", verifyOTP);
router.post("/forget", forgetPassword);
router.post("/reset-password", resetPassword);
router.post("/change-password", protect, changePassword);
router.post("/refresh-token", refreshToken);
router.post("/logout", protect, logout);
router.post("/resend-otp", resendOTP);
// Forgot-password flow (29 Dec 2026 board): email/SMS 6-digit code,
// verify for a short-lived reset token, then set the new password.
router.post("/forgot-password/send", sendPasswordResetCode);
router.post("/forgot-password/verify", verifyPasswordResetCode);
router.post("/forgot-password/reset", resetPasswordWithToken);


export default router;