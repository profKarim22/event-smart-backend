import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { ok } from "./common/response.js";
import { notFound } from "./common/middleware/notFound.js";
import { errorHandler } from "./common/middleware/errorHandler.js";
import { authenticate } from "./common/middleware/authenticate.js";
import { requirePermission } from "./common/middleware/rbac.js";
import { authRouter } from "./modules/auth/auth.router.js";
import { usersRouter, adminUsersRouter } from "./modules/users/users.router.js";
import {
  publicCategoriesRouter,
  adminCategoriesRouter,
} from "./modules/categories/categories.router.js";
import {
  eventsRouter,
  organizerEventsRouter,
  adminEventsRouter,
} from "./modules/events/events.router.js";
import {
  speakersRouter,
  organizerSpeakersRouter,
} from "./modules/speakers/speakers.router.js";
import {
  bookingsRouter,
  ticketsRouter,
} from "./modules/bookings/bookings.router.js";
import { checkinsRouter } from "./modules/checkins/checkins.router.js";
import {
  companiesRouter,
  adminCompaniesRouter,
  publicServiceCategoriesRouter,
  publicServicesRouter,
  adminServiceCategoriesRouter,
  adminServicesRouter,
} from "./modules/marketplace/marketplace.router.js";
import {
  rfqRouter,
  quotationsRouter,
  serviceOrdersRouter,
} from "./modules/marketplace/rfq.router.js";
import { notificationsRouter } from "./modules/notifications/notifications.router.js";
import {
  reviewsRouter,
  adminReviewsRouter,
  vendorReviewsRouter,
} from "./modules/reviews/reviews.router.js";
import { favoritesRouter } from "./modules/favorites/favorites.router.js";
import { requestMetricsMiddleware } from "./modules/analytics/analytics.middleware.js";
import {
  organizerAnalyticsRouter,
  vendorAnalyticsRouter,
  adminAnalyticsRouter,
} from "./modules/analytics/analytics.router.js";
import { aiRouter } from "./modules/ai/ai.router.js";

export const app = express();

app.use(helmet());
app.use(cors());
app.use(morgan("dev"));
app.use(express.json());
app.use(requestMetricsMiddleware);

const api = express.Router();

api.get("/health", (_req, res) => {
  res.json(ok({ status: "up" }));
});

// Auth & Users routes
api.use("/auth", authRouter);
api.use("/users", usersRouter);
api.use("/admin/users", adminUsersRouter);

// Categories & Venues routes
api.use(publicCategoriesRouter);
api.use("/admin/categories", adminCategoriesRouter);

// Events routes
api.use("/events", eventsRouter);
api.use("/organizer/events", organizerEventsRouter);
api.use("/admin/events", adminEventsRouter);

// Speakers routes
api.use("/speakers", speakersRouter);
api.use("/organizer/speakers", organizerSpeakersRouter);

// Bookings & Tickets routes
api.use("/bookings", bookingsRouter);
api.use("/tickets", ticketsRouter);

// Checkins routes
api.use("/checkins", checkinsRouter);

// Marketplace, KYC & Catalog routes
api.use("/companies", companiesRouter);
api.use("/admin/companies", adminCompaniesRouter);
api.use("/service-categories", publicServiceCategoriesRouter);
api.use("/services", publicServicesRouter);
api.use("/admin/service-categories", adminServiceCategoriesRouter);
api.use("/admin/services", adminServicesRouter);

// Marketplace RFQs, Quotations & Service Orders routes
api.use("/rfq", rfqRouter);
api.use("/quotations", quotationsRouter);
api.use("/service-orders", serviceOrdersRouter);

// Notifications routes
api.use("/notifications", notificationsRouter);

// Reviews routes
api.use("/reviews", reviewsRouter);
api.use("/admin/reviews", adminReviewsRouter);
api.use("/vendor/reviews", vendorReviewsRouter);

// Favorites routes
api.use("/favorites", favoritesRouter);

// AI routes
api.use("/ai", aiRouter);

// Dashboards & Analytics routes
api.use("/organizer", organizerAnalyticsRouter);
api.use("/vendor", vendorAnalyticsRouter);
api.use("/admin", adminAnalyticsRouter);

// Test/Demonstration RBAC route requiring specific permission slug
api.get("/admin/ping", authenticate, requirePermission("admin.users.manage"), (req, res) => {
  res.json(ok({ ping: "pong", user: req.user }));
});


app.use("/api/v1", api);

app.use(notFound);
app.use(errorHandler);
