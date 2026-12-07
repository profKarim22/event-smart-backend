import { Router } from "express";
import { authenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import { broadcastRateLimiter } from "../../common/middleware/rateLimiter.js";
import {
  getNotifications,
  getUnreadNotificationCount,
  markNotificationRead,
  markAllNotificationsRead,
  deleteNotification,
  broadcastNotification,
} from "./notifications.controller.js";

export const notificationsRouter = Router();

notificationsRouter.use(authenticate);
notificationsRouter.get("/", getNotifications);
notificationsRouter.get("/unread-count", getUnreadNotificationCount);
notificationsRouter.patch("/:id/read", markNotificationRead);
notificationsRouter.post("/read-all", markAllNotificationsRead);
notificationsRouter.delete("/:id", deleteNotification);

export const adminNotificationsRouter = Router();

adminNotificationsRouter.post(
  "/broadcast",
  authenticate,
  requirePermission("admin.users.manage"),
  broadcastRateLimiter,
  broadcastNotification
);
