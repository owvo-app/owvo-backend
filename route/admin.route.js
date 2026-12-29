import express from "express";
import { sendProviderResetPassword } from "../controller/passwordReset.controller.js";
import {
  adminCreatePolicy,
  adminGetCookieConsents,
  adminGetPolicies,
  adminGetPolicyAcceptances,
  adminPublishPolicy,
  adminUpdatePolicy,
} from "../controller/policy.controller.js";
import {
  getAdminTickets,
  getAdminTicketById,
  updateAdminTicket,
  adminReplyToTicket,
  createAdminTicket,
  getTicketAssignees,
  getAdminUserBookings,
  resolveTicketOutcome,
} from "../controller/ticket.controller.js";

import {
  createOpportunity,
  getAdminOpportunities,
  updateOpportunity,
  deleteOpportunity,
  getAllProgress,
  getBonusPayouts,
  approvePayout,
} from "../controller/opportunity.controller.js";


import {
  createAdminPayout,
  getAdminTransactions,
  getAdminTransactionDetail,
  createAdminTransactionNote,
  getAdminTransactionNotes,
  getAdminRefunds,
  decideAdminRefund,
  processAdminRefund,
  retryAdminPayout,
  payAdminPayoutManually,
  getAdminReconciliation,
  createAdminCommissionWithdrawal,
  createStaffAccount,
  deleteStaffAccount,
  disableStaffAccount,
  getActivityLogs,
  getAdminBookingById,
  getAdminBookings,
  exportAdminBookings,
  getAdminBookingMessages,
  sendAdminBookingMessage,
  getAdminBookingNotes,
  createAdminBookingNote,
  deleteAdminBookingNote,
  getAdminBookingDispute,
  createAdminBookingDispute,
  refundAdminBooking,
  sendAdminBookingNotification,
  createAdminBooking,
  getAdminEarnings,
  exportAdminEarningsCsv,
  getEarningAdjustments,
  createEarningAdjustment,
  holdBookingEarning,
  releaseBookingEarning,
  getAdminMe,
  getAdminNotifications,
  getAdminPayments,
  getAdminPayouts,
  getAdminCommissionWithdrawals,
  getAdminReportPhoto,
  getAdminReports,
  getAdminServicesPricing,
  getDashboardOverview,
  getDashboardRevenue,
  getDashboardSettings,
  sendSettingsTestAlertEmail,
  getAllCustomers,
  getAdminCustomerDetail,
  createAdminCustomer,
  updateAdminCustomerProfile,
  updateCustomerEnforcement,
  deleteAdminCustomer,
  getCustomerNotes,
  addCustomerNote,
  deleteCustomerNote,
  sendCustomerMessage,
  sendCustomerResetPassword,
  getProviderVerificationQueue,
  getRecentBookings,
  getStaffAccounts,
  getUpcomingBookings,
  getTrackingLive,
  getTrackingBookingStats,
  getAllUsers,
  getAllProviders,
  getProviderAcceptanceHistory,
  resetProviderPolicyAcceptance,
  getAllTrainingModules,
  getBankChangeRequests,
  approveBankChangeRequest,
  rejectBankChangeRequest,
  createTrainingModule,
  updateTrainingModule,
  replaceTrainingModuleVideo,
  reorderTrainingModules,
  deactivateTrainingModule,
  getTrainingCompletionOverview,
  resetProviderTraining,
  updateProviderVerificationDetails,
  getExpiringInsurance,
  sendVerificationReminder,
  changeUserRole,
  deleteUser,
  updateAdminBookingStatus,
  updateAdminPayoutStatus,
  updateAdminReportStatus,
  updateAdminCatalogService,
  createAdminCatalogService,
  deleteAdminCatalogService,
  updateAdminProviderService,
  updateAdminMe,
  updateDashboardSettings,
  updateProviderDailyWashLimit,
  updateProviderEnforcement,
  getAdminProviderDetail,
  deleteAdminProvider,
  createAdminProvider,
  getProviderNotes,
  addProviderNote,
  deleteProviderNote,
  sendProviderMessage,
  updateAdminProviderProfile,
  updateProviderVerification,
  updateStaffAccount,
  updateUserAccountStatus,
} from "../controller/admin.controller.js";
import { getAdminServiceAreas, createAdminServiceArea, updateAdminServiceArea, deleteAdminServiceArea, checkAdminServiceAreaCoverage } from "../controller/serviceArea.controller.js";
import {
  createStaffAccountV2,
  createStaffNote,
  deleteStaffNote,
  getStaffAccountsV2,
  getStaffActivity,
  getStaffMeta,
  getStaffNotes,
  resetStaffPassword,
  updateStaffAccountV2,
  uploadStaffPhoto,
} from "../controller/staff.controller.js";
import { getActivityLogsPaged } from "../controller/systemLog.controller.js";
import { getAdminNotificationsFeed } from "../controller/notificationFeed.controller.js";
import { protect, isAdmin, isDashboardUser, hasDashboardMenu, hasDashboardMenuAny } from "../middleware/auth.middleware.js";
import {
  getAnalyticsOverview,
  getAnalyticsTrend,
  getAnalyticsBookings,
  getAnalyticsRevenue,
  getAnalyticsProviders,
  getAnalyticsCustomers,
  getAnalyticsServices,
  getAnalyticsFinancial,
  generateAnalyticsReport,
  listAnalyticsReports,
  downloadAnalyticsReport,
  previewAnalyticsReport,
  renameAnalyticsReport,
  duplicateAnalyticsReport,
  deleteAnalyticsReport,
  exportAnalyticsTab,
} from "../controller/analytics.controller.js";
import { uploadVideo } from "../middleware/uploadVideo.middleware.js";
import { upload } from "../middleware/upload.middleware.js";
import {
  downloadAdminDataRequestExport,
  getAdminDataRequests,
  updateAdminDataRequest,
} from "../controller/dataRequest.controller.js";
import {
  getAdminAddons,
  createAdminAddon,
  updateAdminAddon,
  deleteAdminAddon,
} from "../controller/addon.controller.js";

const router = express.Router();

router.get("/me", protect, isDashboardUser, getAdminMe);
router.patch("/me", protect, isDashboardUser, updateAdminMe);

router.get("/dashboard/overview", protect, hasDashboardMenu("dashboard"), getDashboardOverview);
router.get("/dashboard/revenue", protect, hasDashboardMenu("dashboard"), getDashboardRevenue);
router.get("/dashboard/recent-bookings", protect, hasDashboardMenu("dashboard"), getRecentBookings);
router.get("/dashboard/upcoming-bookings", protect, hasDashboardMenu("dashboard"), getUpcomingBookings);
router.get("/tracking/live", protect, hasDashboardMenu("tracking"), getTrackingLive);
router.get("/tracking/booking-stats", protect, hasDashboardMenu("tracking"), getTrackingBookingStats);
router.post("/bookings", protect, hasDashboardMenu("bookings"), createAdminBooking);


router.get("/bookings", protect, hasDashboardMenu("bookings"), getAdminBookings);
router.get("/bookings/export", protect, hasDashboardMenu("bookings"), exportAdminBookings);
router.get("/bookings/:id", protect, hasDashboardMenu("bookings"), getAdminBookingById);
router.patch("/bookings/:id/status", protect, hasDashboardMenu("bookings"), updateAdminBookingStatus);
router.get("/bookings/:id/messages", protect, hasDashboardMenu("bookings"), getAdminBookingMessages);
router.post("/bookings/:id/messages", protect, hasDashboardMenu("bookings"), sendAdminBookingMessage);
router.get("/bookings/:id/notes", protect, hasDashboardMenu("bookings"), getAdminBookingNotes);
router.post("/bookings/:id/notes", protect, hasDashboardMenu("bookings"), createAdminBookingNote);
router.delete("/bookings/:id/notes/:noteId", protect, hasDashboardMenu("bookings"), deleteAdminBookingNote);
router.get("/bookings/:id/dispute", protect, hasDashboardMenu("bookings"), getAdminBookingDispute);
router.post("/bookings/:id/dispute", protect, hasDashboardMenu("bookings"), createAdminBookingDispute);
router.post("/bookings/:id/refund", protect, isAdmin, refundAdminBooking);
router.post("/bookings/:id/notify", protect, hasDashboardMenu("bookings"), sendAdminBookingNotification);

router.get("/reports", protect, hasDashboardMenu("reports"), getAdminReports);
const ticketGuard = [protect, hasDashboardMenuAny(["support", "reports"])];
router.get("/tickets", ...ticketGuard, getAdminTickets);
router.post("/tickets", ...ticketGuard, createAdminTicket);
router.get("/tickets/assignees", ...ticketGuard, getTicketAssignees);
router.get("/tickets/user-bookings", ...ticketGuard, getAdminUserBookings);
router.get("/tickets/:id", ...ticketGuard, getAdminTicketById);
router.patch("/tickets/:id", ...ticketGuard, updateAdminTicket);
router.post("/tickets/:id/messages", ...ticketGuard, upload.single("document"), adminReplyToTicket);
router.post("/tickets/:id/outcome", ...ticketGuard, resolveTicketOutcome);

router.post("/opportunities", protect, hasDashboardMenu("washers"), createOpportunity);
router.get("/opportunities", protect, hasDashboardMenu("washers"), getAdminOpportunities);
router.patch("/opportunities/:id", protect, hasDashboardMenu("washers"), updateOpportunity);
router.delete("/opportunities/:id", protect, hasDashboardMenu("washers"), deleteOpportunity);
router.get("/opportunities/progress", protect, hasDashboardMenu("washers"), getAllProgress);
router.get("/opportunities/payouts", protect, hasDashboardMenu("washers"), getBonusPayouts);
router.patch("/opportunities/payouts/:id", protect, hasDashboardMenu("washers"), approvePayout);


router.get("/reports/:reportId/photo", protect, hasDashboardMenu("reports"), getAdminReportPhoto);
router.patch("/reports/:reportId/status", protect, isAdmin, updateAdminReportStatus);
router.get("/services-pricing", protect, hasDashboardMenu("reports"), getAdminServicesPricing);
router.post("/services-pricing/catalog", protect, isAdmin, createAdminCatalogService);
router.patch("/services-pricing/catalog/:serviceId", protect, isAdmin, updateAdminCatalogService);
router.delete("/services-pricing/catalog/:serviceId", protect, isAdmin, deleteAdminCatalogService);
router.patch("/services-pricing/providers/:providerId/services/:serviceId", protect, isAdmin, updateAdminProviderService);
router.patch("/services-pricing/providers/:providerId/daily-wash-limit", protect, isAdmin, updateProviderDailyWashLimit);

router.get("/addons", protect, hasDashboardMenu("reports"), getAdminAddons);
router.post("/addons", protect, isAdmin, createAdminAddon);
router.patch("/addons/:addonId", protect, isAdmin, updateAdminAddon);
router.delete("/addons/:addonId", protect, isAdmin, deleteAdminAddon);

router.get("/payments", protect, hasDashboardMenu("payouts-payments"), getAdminPayments);
router.get("/earnings", protect, hasDashboardMenu("earnings"), getAdminEarnings);
router.get("/earnings/export", protect, hasDashboardMenu("earnings"), exportAdminEarningsCsv);

// ─── Reports & Analytics (menu: reports) ───
const repGuard = [protect, hasDashboardMenu("reports")];
router.get("/analytics/overview", ...repGuard, getAnalyticsOverview);
router.get("/analytics/trend", ...repGuard, getAnalyticsTrend);
router.get("/analytics/bookings", ...repGuard, getAnalyticsBookings);
router.get("/analytics/revenue", ...repGuard, getAnalyticsRevenue);
router.get("/analytics/providers", ...repGuard, getAnalyticsProviders);
router.get("/analytics/customers", ...repGuard, getAnalyticsCustomers);
router.get("/analytics/services", ...repGuard, getAnalyticsServices);
router.get("/analytics/financial", ...repGuard, getAnalyticsFinancial);
router.get("/analytics/export", ...repGuard, exportAnalyticsTab);
router.post("/analytics/reports/generate", ...repGuard, generateAnalyticsReport);
router.get("/analytics/reports", ...repGuard, listAnalyticsReports);
router.get("/analytics/reports/:id/download", ...repGuard, downloadAnalyticsReport);
router.get("/analytics/reports/:id/preview", ...repGuard, previewAnalyticsReport);
router.patch("/analytics/reports/:id", ...repGuard, renameAnalyticsReport);
router.post("/analytics/reports/:id/duplicate", ...repGuard, duplicateAnalyticsReport);
router.delete("/analytics/reports/:id", protect, hasDashboardMenu("reports"), isAdmin, deleteAnalyticsReport);
router.get("/earnings/adjustments", protect, hasDashboardMenu("earnings"), getEarningAdjustments);
router.post("/earnings/adjustments", protect, isAdmin, createEarningAdjustment);
router.post("/bookings/:id/hold-earnings", protect, isAdmin, holdBookingEarning);
router.post("/bookings/:id/release-hold", protect, isAdmin, releaseBookingEarning);
router.get("/payouts", protect, hasDashboardMenu("payouts-payments"), getAdminPayouts);
router.post("/payouts", protect, isAdmin, createAdminPayout);
router.patch("/payouts/:payoutId/status", protect, isAdmin, updateAdminPayoutStatus);

// Payments & Refunds — unified (Payments phase)
router.get("/transactions", protect, hasDashboardMenu("payouts-payments"), getAdminTransactions);
router.get("/transactions/:sourceType/:id", protect, hasDashboardMenu("payouts-payments"), getAdminTransactionDetail);
router.get("/transactions/:sourceType/:id/notes", protect, hasDashboardMenu("payouts-payments"), getAdminTransactionNotes);
router.post("/transactions/notes", protect, hasDashboardMenu("payouts-payments"), createAdminTransactionNote);
router.get("/refunds", protect, hasDashboardMenu("payouts-payments"), getAdminRefunds);
router.post("/refunds/:id/decide", protect, isAdmin, decideAdminRefund);
router.post("/refunds/:id/process", protect, isAdmin, processAdminRefund);
router.post("/payouts/:id/retry", protect, isAdmin, retryAdminPayout);
router.post("/payouts/:id/pay-manually", protect, isAdmin, payAdminPayoutManually);
router.get("/reconciliation", protect, hasDashboardMenu("payouts-payments"), getAdminReconciliation);
router.get("/commission-withdrawals", protect, hasDashboardMenu("payouts-payments"), getAdminCommissionWithdrawals);
router.post("/commission-withdrawals", protect, isAdmin, createAdminCommissionWithdrawal);

router.get("/notifications", protect, hasDashboardMenu("notifications"), getAdminNotificationsFeed);
router.get("/settings", protect, hasDashboardMenu("settings"), getDashboardSettings);
router.patch("/settings", protect, isAdmin, updateDashboardSettings);
router.post("/settings/test-alert-email", protect, isAdmin, sendSettingsTestAlertEmail);
// Service Areas (Settings tab) — list/check kisi bhi settings-menu wale
// ke liye; add/edit/activate/delete sirf admin.
router.get("/service-areas/check", protect, hasDashboardMenu("settings"), checkAdminServiceAreaCoverage);
router.get("/service-areas", protect, hasDashboardMenu("settings"), getAdminServiceAreas);
router.post("/service-areas", protect, isAdmin, createAdminServiceArea);
router.patch("/service-areas/:areaId", protect, isAdmin, updateAdminServiceArea);
router.delete("/service-areas/:areaId", protect, isAdmin, deleteAdminServiceArea);

router.get("/staff/meta", protect, isAdmin, getStaffMeta);
router.get("/staff", protect, isAdmin, getStaffAccountsV2);
router.post("/staff", protect, isAdmin, createStaffAccountV2);
router.post("/staff/photo", protect, isAdmin, upload.single("photo"), uploadStaffPhoto);
router.patch("/staff/:staffId", protect, isAdmin, updateStaffAccountV2);
router.post("/staff/:staffId/reset-password", protect, isAdmin, resetStaffPassword);
router.get("/staff/:staffId/activity", protect, isAdmin, getStaffActivity);
router.get("/staff/:staffId/notes", protect, isAdmin, getStaffNotes);
router.post("/staff/:staffId/notes", protect, isAdmin, createStaffNote);
router.delete("/staff/:staffId/notes/:noteId", protect, isAdmin, deleteStaffNote);
router.patch("/staff/:staffId/disable", protect, isAdmin, disableStaffAccount);
router.delete("/staff/:staffId", protect, isAdmin, deleteStaffAccount);

router.get("/activity-logs", protect, hasDashboardMenu("system-logs"), getActivityLogsPaged);
router.get("/data-requests", protect, hasDashboardMenu("data-requests"), getAdminDataRequests);
router.patch("/data-requests/:requestId", protect, isAdmin, updateAdminDataRequest);
router.get("/data-requests/:requestId/export", protect, isAdmin, downloadAdminDataRequestExport);

router.get("/provider-verifications", protect, hasDashboardMenu("provider-verification"), getProviderVerificationQueue);
router.patch("/providers/:providerId/verification", protect, isAdmin, updateProviderVerification);
router.patch("/providers/:providerId/enforcement", protect, isAdmin, updateProviderEnforcement);

router.get("/users", protect, isAdmin, getAllUsers);
router.get("/customers", protect, hasDashboardMenu("customers"), getAllCustomers);
router.post("/customers", protect, isAdmin, createAdminCustomer);
router.get("/customers/:id", protect, hasDashboardMenu("customers"), getAdminCustomerDetail);
router.patch("/customers/:id/profile", protect, hasDashboardMenu("customers"), updateAdminCustomerProfile);
router.patch("/customers/:id/enforcement", protect, isAdmin, updateCustomerEnforcement);
router.delete("/customers/:id", protect, isAdmin, deleteAdminCustomer);
router.get("/customers/:id/notes", protect, hasDashboardMenu("customers"), getCustomerNotes);
router.post("/customers/:id/notes", protect, hasDashboardMenu("customers"), addCustomerNote);
router.delete("/customers/:id/notes/:noteId", protect, hasDashboardMenu("customers"), deleteCustomerNote);
router.post("/customers/:id/message", protect, hasDashboardMenu("customers"), sendCustomerMessage);
router.post("/customers/:id/reset-password", protect, hasDashboardMenu("customers"), sendCustomerResetPassword);
router.patch("/users/:userId/status", protect, isAdmin, updateUserAccountStatus);
router.patch("/users/:userId/role", protect, isAdmin, changeUserRole);
router.delete("/users/:userId", protect, isAdmin, deleteUser);
router.get("/providers", protect, hasDashboardMenu("washers"), getAllProviders);
router.post("/providers/:id/reset-password", protect, hasDashboardMenu("washers"), sendProviderResetPassword);
router.get(
  "/providers/:id/acceptance-history",
  protect,
  hasDashboardMenu("washers"),
  getProviderAcceptanceHistory
);
router.patch(
  "/providers/:id/policy-acceptance/reset",
  protect,
  hasDashboardMenu("washers"),
  resetProviderPolicyAcceptance
);

// ─── Bank Verifications ───────────────────────────────────────────────────
router.get(
  "/bank-verifications",
  protect,
  hasDashboardMenu("payouts-payments"),
  getBankChangeRequests
);
router.post(
  "/bank-verifications/:id/approve",
  protect,
  hasDashboardMenu("payouts-payments"),
  approveBankChangeRequest
);
router.post(
  "/bank-verifications/:id/reject",
  protect,
  hasDashboardMenu("payouts-payments"),
  rejectBankChangeRequest
);

// ─── Training Modules (Provider Academy) ──────────────────────────────────
router.get(
  "/training-modules",
  protect,
  hasDashboardMenu("washers"),
  getAllTrainingModules
);
router.post(
  "/training-modules",
  protect,
  hasDashboardMenu("washers"),
  uploadVideo.single("video"),
  createTrainingModule
);
router.patch(
  "/training-modules/reorder",
  protect,
  hasDashboardMenu("washers"),
  reorderTrainingModules
);
router.get(
  "/training-modules/completion-overview",
  protect,
  hasDashboardMenu("washers"),
  getTrainingCompletionOverview
);
router.patch(
  "/training-modules/:id",
  protect,
  hasDashboardMenu("washers"),
  updateTrainingModule
);
router.patch(
  "/training-modules/:id/replace-video",
  protect,
  hasDashboardMenu("washers"),
  uploadVideo.single("video"),
  replaceTrainingModuleVideo
);
router.delete(
  "/training-modules/:id",
  protect,
  hasDashboardMenu("washers"),
  deactivateTrainingModule
);
router.patch(
  "/providers/:id/training/reset",
  protect,
  hasDashboardMenu("washers"),
  resetProviderTraining
);

// ─── Provider Verification — extra fields ─────────────────────────────────
router.patch(
  "/providers/:id/verification-details",
  protect,
  hasDashboardMenu("washers"),
  updateProviderVerificationDetails
);
router.get(
  "/providers/insurance-expiring",
  protect,
  hasDashboardMenu("washers"),
  getExpiringInsurance
);
router.get("/providers/:id", protect, hasDashboardMenu("washers"), getAdminProviderDetail);
router.delete("/providers/:id", protect, isAdmin, deleteAdminProvider);
router.post("/providers", protect, isAdmin, createAdminProvider);
router.get("/providers/:id/notes", protect, hasDashboardMenu("washers"), getProviderNotes);
router.post("/providers/:id/notes", protect, hasDashboardMenu("washers"), addProviderNote);
router.delete("/providers/:id/notes/:noteId", protect, hasDashboardMenu("washers"), deleteProviderNote);
router.post("/providers/:id/message", protect, hasDashboardMenu("washers"), sendProviderMessage);
router.patch("/providers/:id/profile", protect, hasDashboardMenu("washers"), updateAdminProviderProfile);
router.post(
  "/providers/:id/send-verification-reminder",
  protect,
  hasDashboardMenu("washers"),
  sendVerificationReminder
);

// ─── Policies & Acceptance Records (2026-12-29) ──────────────────────────
// Menu key "policies" — staff ko sirf tab access jab admin ne ye menu
// diya ho; super admin hamesha.
router.get("/policies", protect, hasDashboardMenu("policies"), adminGetPolicies);
router.post("/policies", protect, hasDashboardMenu("policies"), adminCreatePolicy);
router.put("/policies/:id", protect, hasDashboardMenu("policies"), adminUpdatePolicy);
router.post(
  "/policies/:id/publish",
  protect,
  hasDashboardMenu("policies"),
  adminPublishPolicy
);
router.get(
  "/policies/acceptances",
  protect,
  hasDashboardMenu("policies"),
  adminGetPolicyAcceptances
);
router.get(
  "/policies/cookie-consents",
  protect,
  hasDashboardMenu("policies"),
  adminGetCookieConsents
);

export default router;