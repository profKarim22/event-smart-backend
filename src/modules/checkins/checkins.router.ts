import { Router } from "express";
import rateLimit from "express-rate-limit";
import { authenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import { verifyTicketCheckin } from "./checkins.controller.js";

export const CHECKIN_RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
export const CHECKIN_RATE_LIMIT_MAX = 120; // 120 requests per minute per user

export const checkinRateLimiter = rateLimit({
  windowMs: CHECKIN_RATE_LIMIT_WINDOW_MS,
  max: CHECKIN_RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => (req.user?.id ? `user_${req.user.id}` : req.ip || "unknown"),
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
