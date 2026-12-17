import cron from "node-cron";
import { sweepSearchBookings } from "../utils/searchBooking.util.js";

// Uber-style searching ki hifazati sweep — har minute:
// 1) 30s round guzar gaya aur koi accept nahi hua → "no_provider"
//    (customer ki app band ho tab bhi, taake provider popup aur admin
//    ki haalat hamesha sach ho).
// 2) 15 minute se zyada searching/no_provider me atki booking →
//    auto-cancel + card hold release. Customer ka paisa hold me
//    kabhi phansa nahi rehta.
// 3) Cancelled booking ka hold release pehle fail hua tha → dobara
//    koshish.
// Asal logic utils/searchBooking.util.js ke sweepSearchBookings me hai;
// endpoints par lazy check bhi wohi functions chalate hain, is liye
// cron sirf peeche ki hifazat hai, asal raasta nahi.
export const searchBookingCron = () => {
  cron.schedule("* * * * *", async () => {
    try {
      await sweepSearchBookings();
    } catch (error) {
      console.error("searchBookingCron error:", error?.message || error);
    }
  });
};
