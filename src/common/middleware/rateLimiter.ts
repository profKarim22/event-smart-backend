import { rateLimit } from "express-rate-limit";
import { fail } from "../response.js";

export const AUTH_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const AUTH_RATE_LIMIT_MAX = 10; // 10 attempts per IP per 15 minutes window default in production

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
