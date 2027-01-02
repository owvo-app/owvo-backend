import express from "express";
import {
  changePassword,
  getBankDetails,
  getBankAccounts,
  addBankAccount,
  deleteBankAccount,
  setDefaultBankAccount,
  submitBankChangeRequest,
  getBankChangeStatus,
  getProfile,
  removeFcmToken,
  saveFcmToken,
  updateBankDetails,
  updateIdentityInfo,
  updateProfile,
  uploadIdentityIdFile,
  getUserActivity,
  getCustomerTrainingModules
} from "../controller/user.controller.js";
import {
  createDataRequest,
  deleteMyAccount,
  getMyDataRequests,
} from "../controller/dataRequest.controller.js";
import {
  getBankSecurityOptions,
  sendBankSecurityCode,
  verifyBankSecurityCode,
} from "../controller/bankSecurity.controller.js";

import { protect } from "../middleware/auth.middleware.js";
import { getServiceAreaCoverage, joinServiceAreaWaitlist, getMyServiceAreaStatus } from "../controller/serviceArea.controller.js";
import { upload } from "../middleware/upload.middleware.js"; 

const router = express.Router();

const groupUploadedFilesByField = (req, res, next) => {
  if (Array.isArray(req.files)) {
    req.files = req.files.reduce((groupedFiles, file) => {
      if (!groupedFiles[file.fieldname]) groupedFiles[file.fieldname] = [];
      groupedFiles[file.fieldname].push(file);
      return groupedFiles;
    }, {});
  }

  next();
};
router.get("/profile", protect, getProfile);
router.get("/training/modules", protect, getCustomerTrainingModules);
// Service Areas (app-side): coverage check + notify-me waitlist.
router.get("/service-areas/coverage", protect, getServiceAreaCoverage);
router.post("/service-areas/notify-me", protect, joinServiceAreaWaitlist);
router.get("/service-areas/my-status", protect, getMyServiceAreaStatus);
router.put(
  "/profile",
  protect,
  upload.any(),
  groupUploadedFilesByField,
  updateProfile
);
router.put("/identity",protect,upload.array("idFiles", 5),updateIdentityInfo);
router.put("/password", protect, changePassword);
router.put("/identity/upload-id",protect,upload.array("idFile", 5),uploadIdentityIdFile);
router.get("/bank", protect, getBankDetails);
router.put("/bank", protect, updateBankDetails);
router.post(
  "/bank/change-request",
  protect,
  upload.single("document"),
  submitBankChangeRequest
);
router.get("/bank/change-request/status", protect, getBankChangeStatus);
// Multi-bank accounts. POST multipart hai (statement "document" field),
// securityToken body me lazmi; DELETE ke body me bhi securityToken.
router.get("/bank/accounts", protect, getBankAccounts);
router.post(
  "/bank/accounts",
  protect,
  upload.single("document"),
  addBankAccount
);
router.delete("/bank/accounts/:id", protect, deleteBankAccount);
router.patch("/bank/accounts/:id/default", protect, setDefaultBankAccount);
// Bank-change security code (SMS/email) — token from verify-code is
// required by POST /bank/change-request when changing an account.
router.get("/bank/security/options", protect, getBankSecurityOptions);
router.post("/bank/security/send-code", protect, sendBankSecurityCode);
router.post("/bank/security/verify-code", protect, verifyBankSecurityCode);
router.get("/activity", protect, getUserActivity);
router.post("/fcm-token", protect, saveFcmToken);
router.delete("/fcm-token", protect, removeFcmToken);
router.post("/data-requests", protect, createDataRequest);
router.get("/data-requests", protect, getMyDataRequests);
router.delete("/account", protect, deleteMyAccount);


export default router;



