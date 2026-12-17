import express from "express";
import {
  createBooking,
  getSingleBooking,
  getUserBookings,
  getProviderBookings,
  updateBookingStatus,
  cancelBooking,
  rebookBooking,
  updateCustomerLocation,
  createSearchBooking,
  startSearchBooking,
  retrySearchBooking,
  cancelSearchBookingEndpoint,
  getSearchStatus,
} from "../controller/booking.controller.js";

import { protect } from "../middleware/auth.middleware.js";

const router = express.Router();

router.post("/", protect, createBooking);
// Uber-style searching flow — "/search" ko "/:id" se pehle rakha hai.
router.post("/search", protect, createSearchBooking);
router.post("/:id/search/start", protect, startSearchBooking);
router.post("/:id/search/retry", protect, retrySearchBooking);
router.post("/:id/search/cancel", protect, cancelSearchBookingEndpoint);
router.get("/:id/search-status", protect, getSearchStatus);
router.get("/my-bookings", protect, getUserBookings);
router.get("/provider-bookings", protect, getProviderBookings);
router.post("/:id/rebook", protect, rebookBooking);
router.patch("/:id/status", protect, updateBookingStatus);
router.patch("/:id/cancel", protect, cancelBooking);
router.patch("/:id/customer-location", protect, updateCustomerLocation);
router.get("/:id", protect, getSingleBooking);


export default router;
