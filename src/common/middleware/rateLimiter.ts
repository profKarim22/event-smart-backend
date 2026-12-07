import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { fail } from "../response.js";

// ============================================================================
// NFR-02 Rate Limiting Policies
// ============================================================================

// 1. Auth Rate Limiting (10 requests per 15 minutes per IP)
export const AUTH_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const AUTH_RATE_LIMIT_MAX = 10; // 10 attempts per IP default in production

export const authRateLimiter = rateLimit({
  windowMs: AUTH_RATE_LIMIT_WINDOW_MS,
  limit: () =>
    process.env.AUTH_RATE_LIMIT_MAX
      ? Number(process.env.AUTH_RATE_LIMIT_MAX)
      : AUTH_RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res
      .status(429)
      .json(
        fail(
          "RATE_LIMIT_EXCEEDED",
          "Too many requests from this IP, please try again after 15 minutes"
        )
      );
  },
});

// 2. Payment Rate Limiting (10 requests per minute per user)
export const PAYMENT_RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
export const PAYMENT_RATE_LIMIT_MAX = 10; // 10 attempts per user per minute default

export const paymentRateLimiter = rateLimit({
  windowMs: PAYMENT_RATE_LIMIT_WINDOW_MS,
  limit: () =>
    process.env.PAYMENT_RATE_LIMIT_MAX
      ? Number(process.env.PAYMENT_RATE_LIMIT_MAX)
      : PAYMENT_RATE_LIMIT_MAX,
  keyGenerator: (req) =>
    (req as { user?: { id?: number } }).user?.id
      ? `user_${(req as { user?: { id?: number } }).user!.id}`
      : ipKeyGenerator(req.ip || "127.0.0.1"),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res
      .status(429)
      .json(
        fail(
          "RATE_LIMIT_EXCEEDED",
          "Payment rate limit exceeded. Please try again later."
        )
      );
  },
});

// 3. Search Rate Limiting (120 requests per minute per IP when `q` parameter is present)
export const SEARCH_RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
export const SEARCH_RATE_LIMIT_MAX = 120; // 120 requests per IP per minute default

export const searchRateLimiter = rateLimit({
  windowMs: SEARCH_RATE_LIMIT_WINDOW_MS,
  skip: (req) => !req.query.q,
  limit: () =>
    process.env.SEARCH_RATE_LIMIT_MAX
      ? Number(process.env.SEARCH_RATE_LIMIT_MAX)
      : SEARCH_RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res
      .status(429)
      .json(
        fail(
          "RATE_LIMIT_EXCEEDED",
          "Search rate limit exceeded. Please try again later."
        )
      );
  },
});

// 4. AI Chat Rate Limiting (20 requests per minute per user)
export const CHAT_RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
export const CHAT_RATE_LIMIT_MAX = 20; // 20 requests per user per minute default

export const chatRateLimiter = rateLimit({
  windowMs: CHAT_RATE_LIMIT_WINDOW_MS,
  limit: () =>
    process.env.CHAT_RATE_LIMIT_MAX
      ? Number(process.env.CHAT_RATE_LIMIT_MAX)
      : CHAT_RATE_LIMIT_MAX,
  keyGenerator: (req) =>
    (req as { user?: { id?: number } }).user?.id
      ? `user_${(req as { user?: { id?: number } }).user!.id}`
      : ipKeyGenerator(req.ip || "127.0.0.1"),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res
      .status(429)
      .json(
        fail(
          "RATE_LIMIT_EXCEEDED",
          "Chat rate limit exceeded. Please try again later."
        )
      );
  },
});

// 5. Dispute Creation Rate Limiting (10 requests per 15 minutes per user)
export const DISPUTES_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const DISPUTES_RATE_LIMIT_MAX = 10;

export const disputesRateLimiter = rateLimit({
  windowMs: DISPUTES_RATE_LIMIT_WINDOW_MS,
  limit: () =>
    process.env.DISPUTES_RATE_LIMIT_MAX
      ? Number(process.env.DISPUTES_RATE_LIMIT_MAX)
      : DISPUTES_RATE_LIMIT_MAX,
  keyGenerator: (req) =>
    (req as { user?: { id?: number } }).user?.id
      ? `user_${(req as { user?: { id?: number } }).user!.id}`
      : ipKeyGenerator(req.ip || "127.0.0.1"),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res
      .status(429)
      .json(
        fail(
          "RATE_LIMIT_EXCEEDED",
          "Dispute creation rate limit exceeded. Please try again later."
        )
      );
  },
});

// 6. Venue Creation Rate Limiting (20 requests per hour per user)
export const VENUE_CREATE_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
export const VENUE_CREATE_RATE_LIMIT_MAX = 20;

export const venueCreateRateLimiter = rateLimit({
  windowMs: VENUE_CREATE_RATE_LIMIT_WINDOW_MS,
  limit: () =>
    process.env.VENUE_CREATE_RATE_LIMIT_MAX
      ? Number(process.env.VENUE_CREATE_RATE_LIMIT_MAX)
      : VENUE_CREATE_RATE_LIMIT_MAX,
  keyGenerator: (req) =>
    (req as { user?: { id?: number } }).user?.id
      ? `user_${(req as { user?: { id?: number } }).user!.id}`
      : ipKeyGenerator(req.ip || "127.0.0.1"),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res
      .status(429)
      .json(
        fail(
          "RATE_LIMIT_EXCEEDED",
          "Venue creation rate limit exceeded. Please try again later."
        )
      );
  },
});

// 7. Resend Verification Email Rate Limiting (5 requests per hour per email)
export const RESEND_VERIFICATION_EMAIL_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
export const RESEND_VERIFICATION_EMAIL_RATE_LIMIT_MAX = 5;

export const resendVerificationEmailRateLimiter = rateLimit({
  windowMs: RESEND_VERIFICATION_EMAIL_RATE_LIMIT_WINDOW_MS,
  limit: () =>
    process.env.RESEND_VERIFICATION_EMAIL_LIMIT_MAX
      ? Number(process.env.RESEND_VERIFICATION_EMAIL_LIMIT_MAX)
      : RESEND_VERIFICATION_EMAIL_RATE_LIMIT_MAX,
  keyGenerator: (req) => {
    const email =
      typeof (req.body as { email?: unknown } | undefined)?.email === "string"
        ? (req.body as { email: string }).email.trim().toLowerCase()
        : "";
    return email ? `resend_email_${email}` : ipKeyGenerator(req.ip || "127.0.0.1");
  },
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res
      .status(429)
      .json(
        fail(
          "RATE_LIMIT_EXCEEDED",
          "Too many verification email requests for this address. Please try again later."
        )
      );
  },
});

// 8. Check-in Rate Limiting (120 requests per minute per user)
export const CHECKIN_RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
export const CHECKIN_RATE_LIMIT_MAX = 120; // 120 requests per minute per user

export const checkinRateLimiter = rateLimit({
  windowMs: CHECKIN_RATE_LIMIT_WINDOW_MS,
  limit: () =>
    process.env.CHECKIN_RATE_LIMIT_MAX
      ? Number(process.env.CHECKIN_RATE_LIMIT_MAX)
      : CHECKIN_RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) =>
    req.user?.id ? `user_${req.user.id}` : ipKeyGenerator(req.ip || "127.0.0.1"),
  message: {
    success: false,
    data: null,
    error: {
      code: "TOO_MANY_REQUESTS",
      message: "Check-in rate limit exceeded. Please slow down.",
    },
  },
});

// 9. Admin Broadcast Rate Limiting (5 broadcasts per hour per admin)
export const BROADCAST_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour
export const BROADCAST_RATE_LIMIT_MAX = 5; // 5 broadcasts per hour per admin

export const broadcastRateLimiter = rateLimit({
  windowMs: BROADCAST_RATE_LIMIT_WINDOW_MS,
  max: () =>
    process.env.BROADCAST_RATE_LIMIT_MAX
      ? Number(process.env.BROADCAST_RATE_LIMIT_MAX)
      : BROADCAST_RATE_LIMIT_MAX,
  keyGenerator: (req) =>
    req.user ? `user:${req.user.id}` : ipKeyGenerator(req.ip || "127.0.0.1"),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res
      .status(429)
      .json(
        fail(
          "RATE_LIMIT_EXCEEDED",
          "Too many broadcast requests. Please wait before sending another broadcast."
        )
      );
  },
});
