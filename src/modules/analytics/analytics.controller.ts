import type { RequestHandler } from "express";
import { ok } from "../../common/response.js";
import { AppError } from "../../common/errors.js";
import { idParamSchema } from "../../common/pagination.js";
import { analyticsService } from "./analytics.service.js";
import { organizerAnalyticsService } from "./analytics.organizer.service.js";
import { organizerEventBookingsQuerySchema } from "./analytics.schemas.js";

export const getOrganizerDashboard: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const data = await organizerAnalyticsService.getOrganizerDashboard(req.user.id);
    res.json(ok(data));
  } catch (err) {
    next(err);
  }
};

export const getOrganizerEventAnalytics: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const data = await organizerAnalyticsService.getOrganizerEventAnalytics(id, req.user.id);
    res.json(ok(data));
  } catch (err) {
    next(err);
  }
};

export const getOrganizerEventBookings: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const query = organizerEventBookingsQuerySchema.parse(req.query);
    const result = await organizerAnalyticsService.getOrganizerEventBookings(
      id,
      req.user.id,
      req.user.role,
      query
    );
    if ("csv" in result) {
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="event-${id}-bookings.csv"`);
      res.status(200).send(result.csv);
      return;
    }
    res.json(ok(result.items, result.meta));
  } catch (err) {
    next(err);
  }
};

export const getVendorDashboard: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const data = await analyticsService.getVendorDashboard(req.user.id);
    res.json(ok(data));
  } catch (err) {
    next(err);
  }
};

export const getAdminAnalytics: RequestHandler = async (_req, res, next) => {
  try {
    const data = await analyticsService.getAdminAnalytics();
    res.json(ok(data));
  } catch (err) {
    next(err);
  }
};

