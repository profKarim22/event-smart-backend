import { Router } from "express";
import { authenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import { getMe, updateMe, getAdminUsers, patchUserStatus } from "./users.controller.js";
import {
  getNotificationPreferences,
  updateNotificationPreferences,
} from "../notifications/notifications.controller.js";

export const usersRouter = Router();

usersRouter.use(authenticate);

usersRouter.get("/me", getMe);
usersRouter.patch("/me", updateMe);
usersRouter.get("/me/notification-preferences", getNotificationPreferences);
usersRouter.patch("/me/notification-preferences", updateNotificationPreferences);

export const adminUsersRouter = Router();

adminUsersRouter.use(authenticate, requirePermission("admin.users.manage"));

adminUsersRouter.get("/", getAdminUsers);
adminUsersRouter.patch("/:id/status", patchUserStatus);

