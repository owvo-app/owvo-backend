import jwt from "jsonwebtoken";

const buckets = new Map();

export const securityHeaders = (req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "geolocation=(), camera=(), microphone=()");
  res.setHeader("Cross-Origin-Resource-Policy", "same-site");
  next();
};

// Rate limit redesign (additive, purani app bhi chalegi):
// - Login shuda user ki bucket us ke apne account par hai, IP par nahi —
//   aik hi ghar/WiFi ke do phones aik dusre ki limit nahi khate.
// - Polling wali GET requests (provider job check, search status, lists)
//   alag bari bucket me hain, asal kaam wali limit nahi bharti.
// - Login/register/password wale raste pehle jaisay sakht hain (IP par).
// - Stripe webhook kabhi block nahi hota.
const AUTH_PATH = /\/auth\/(login|register|forget|forgot-password|verify|refresh)/;
const POLLING_GET = [
  /\/bookings\/provider-bookings/,
  /\/bookings\/[^/]+\/search-state/,
  /\/washers\/(wallet|provider-bookings)/,
  /\/services(\?|$)/,
  /\/washers\/nearby/,
  /\/notifications/,
];

const userIdOf = (req) => {
  try {
    const header = req.headers.authorization || "";
    if (!header.startsWith("Bearer ")) return null;
    const decoded = jwt.verify(
      header.slice(7),
      process.env.JWT_ACCESS_SECRET
    );
    return decoded?._id || decoded?.id || decoded?.userId || null;
  } catch (_) {
    return null;
  }
};

const ipOf = (req) =>
  req.ip || req.headers["x-forwarded-for"] || "unknown";

export const simpleRateLimit = ({
  windowMs = 15 * 60 * 1000,
  max = 300,
  message = "Too many requests. Please try again later.",
} = {}) => {
  return (req, res, next) => {
    const path = req.originalUrl || req.url || "";
    if (path.includes("/payment/webhook/")) return next();

    const isAuth = req.method !== "GET" && AUTH_PATH.test(path);
    const isPolling =
      req.method === "GET" && POLLING_GET.some((re) => re.test(path));
    const userId = isAuth ? null : userIdOf(req);

    // Auth: sakht, IP par. Polling: alag bari bucket. Baqi login-shuda
    // user: apni bucket, bari limit. Bina login: IP, pehle se bari.
    const limit = isAuth ? 60 : isPolling ? 6000 : userId ? 3000 : 900;
    const key = isAuth
      ? `auth:${ipOf(req)}`
      : isPolling
        ? `poll:${userId || ipOf(req)}`
        : userId
          ? `user:${userId}`
          : `ip:${ipOf(req)}`;

    const now = Date.now();
    if (buckets.size > 10000) {
      for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
    }
    const bucket = buckets.get(key) || { count: 0, resetAt: now + windowMs };
    if (bucket.resetAt <= now) {
      bucket.count = 0;
      bucket.resetAt = now + windowMs;
    }
    bucket.count += 1;
    buckets.set(key, bucket);

    if (bucket.count > limit) {
      res.status(429).json({
        success: false,
        message,
        errorSources: [{ path: "", message }],
      });
      return;
    }

    res.setHeader("RateLimit-Limit", String(limit));
    res.setHeader(
      "RateLimit-Remaining",
      String(Math.max(limit - bucket.count, 0))
    );
    res.setHeader("RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));
    next();
  };
};
