import express from "express";
import {
  acceptPolicies,
  getMyCookieConsent,
  getMyPolicyStatus,
  getPolicies,
  getPolicyDocument,
  saveCookieConsent,
} from "../controller/policy.controller.js";
import { protect } from "../middleware/auth.middleware.js";

const router = express.Router();

// Public documents — registration screen par login se pehle links
// khulne chahiyein, is liye in par protect nahi hai.
router.get("/", getPolicies);

// Authenticated — "/my-status" aur "/cookie-consent" ko
// "/:audience/:type" se pehle rakha hai.
router.post("/accept", protect, acceptPolicies);
router.get("/my-status", protect, getMyPolicyStatus);
router.post("/cookie-consent", protect, saveCookieConsent);
router.get("/cookie-consent/me", protect, getMyCookieConsent);

router.get("/:audience/:type", getPolicyDocument);

export default router;
