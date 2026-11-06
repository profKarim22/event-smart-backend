import { Router } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { authenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import { verifyTicketCheckin } from "./checkins.controller.js";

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

export const checkinsRouter = Router();

checkinsRouter.post(
  "/verify",
  authenticate,
  requirePermission("checkins.verify"),
  checkinRateLimiter,
  verifyTicketCheckin
);
