import { Router } from "express";
import { authenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import {
  getOrganizerDashboard,
  getOrganizerEventAnalytics,
  getVendorDashboard,
  getAdminAnalytics,
} from "./analytics.controller.js";

/**
 * Organizer Analytics Router.
 * Mounted at: /api/v1/organizer
 */
export const organizerAnalyticsRouter = Router();

organizerAnalyticsRouter.get(
  "/dashboard",
  authenticate,
  requirePermission("events.analytics.view"),
  getOrganizerDashboard
);

organizerAnalyticsRouter.get(
  "/events/:id/analytics",
  authenticate,
  requirePermission("events.analytics.view"),
  getOrganizerEventAnalytics
);

/**
 * Vendor Dashboard Router.
 * Mounted at: /api/v1/vendor
 */
export const vendorAnalyticsRouter = Router();

vendorAnalyticsRouter.get(
  "/dashboard",
  authenticate,
  requirePermission("catalog.view"),
  getVendorDashboard
);

/**
 * Admin Analytics Router.
 * Mounted at: /api/v1/admin
 */
export const adminAnalyticsRouter = Router();

adminAnalyticsRouter.get(
  "/analytics",
  authenticate,
  requirePermission("admin.dashboard.view"),
  getAdminAnalytics
);

