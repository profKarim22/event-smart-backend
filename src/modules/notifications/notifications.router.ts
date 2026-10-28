import { Router } from "express";
import { authenticate } from "../../common/middleware/authenticate.js";
import {
  getNotifications,
  getUnreadNotificationCount,
  markNotificationRead,
  markAllNotificationsRead,
  deleteNotification,
  getNotificationPreferences,
  updateNotificationPreferences,
} from "./notifications.controller.js";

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
