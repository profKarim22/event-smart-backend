import type { RequestHandler } from "express";
import { notificationsService } from "./notifications.service.js";
import {
  queryNotificationsSchema,
  notificationIdParamSchema,
  updateNotificationPreferencesSchema,
  broadcastNotificationSchema,
} from "./notifications.schemas.js";
import { ok } from "../../common/response.js";
import { AppError } from "../../common/errors.js";

export const getNotifications: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const query = queryNotificationsSchema.parse(req.query);
    const { items, meta } = await notificationsService.list(req.user.id, query);
    res.json(ok(items, meta));
  } catch (err) {
    next(err);
  }
};

export const getUnreadNotificationCount: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const result = await notificationsService.getUnreadCount(req.user.id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const markNotificationRead: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = notificationIdParamSchema.parse(req.params);
    const result = await notificationsService.markAsRead(req.user.id, id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const markAllNotificationsRead: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const result = await notificationsService.markAllAsRead(req.user.id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const deleteNotification: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = notificationIdParamSchema.parse(req.params);
    const result = await notificationsService.delete(req.user.id, id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const getNotificationPreferences: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const result = await notificationsService.getPreferences(req.user.id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const updateNotificationPreferences: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const input = updateNotificationPreferencesSchema.parse(req.body);
    const result = await notificationsService.updatePreferences(req.user.id, input);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const broadcastNotification: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const input = broadcastNotificationSchema.parse(req.body);
    const result = await notificationsService.broadcast(req.user.id, input);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};
