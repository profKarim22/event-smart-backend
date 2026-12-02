import { Router } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { authenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import { fail } from "../../common/response.js";
import {
  getNotifications,
  getUnreadNotificationCount,
  markNotificationRead,
  markAllNotificationsRead,
  deleteNotification,
  getNotificationPreferences,
  updateNotificationPreferences,
  broadcastNotification,
} from "./notifications.controller.js";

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

export const notificationsRouter = Router();

notificationsRouter.use(authenticate);
notificationsRouter.get("/", getNotifications);
notificationsRouter.get("/unread-count", getUnreadNotificationCount);
notificationsRouter.patch("/:id/read", markNotificationRead);
notificationsRouter.post("/read-all", markAllNotificationsRead);
notificationsRouter.delete("/:id", deleteNotification);

export const notificationPreferencesRouter = Router();

notificationPreferencesRouter.use(authenticate);
notificationPreferencesRouter.get("/", getNotificationPreferences);
notificationPreferencesRouter.patch("/", updateNotificationPreferences);

export const adminNotificationsRouter = Router();

adminNotificationsRouter.post(
  "/broadcast",
  authenticate,
  requirePermission("admin.users.manage"),
  broadcastRateLimiter,
  broadcastNotification
);
