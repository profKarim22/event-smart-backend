import type { RequestHandler } from "express";
import { ok } from "../../common/response.js";
import { AppError } from "../../common/errors.js";
import { idParamSchema } from "../../common/pagination.js";
import { analyticsService } from "./analytics.service.js";

export const getOrganizerDashboard: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const data = await analyticsService.getOrganizerDashboard(req.user.id);
    res.json(ok(data));
  } catch (err) {
    next(err);
  }
};

export const getOrganizerEventAnalytics: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const data = await analyticsService.getOrganizerEventAnalytics(id, req.user.id);
    res.json(ok(data));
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

