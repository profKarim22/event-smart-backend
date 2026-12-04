import crypto from "node:crypto";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import swaggerUi from "swagger-ui-express";
import { env } from "./config/env.js";
import { buildOpenApiSpec } from "./docs/openapi.js";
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
import {
  notificationsRouter,
  adminNotificationsRouter,
} from "./modules/notifications/notifications.router.js";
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
import { disputesRouter, adminDisputesRouter } from "./modules/disputes/disputes.router.js";

export const app = express();

app.set("trust proxy", env.TRUST_PROXY);

// Attach X-Request-Id to every response and every error body
app.use((req, res, next) => {
  const incoming = req.headers["x-request-id"];
  const requestId =
    typeof incoming === "string" && /^[a-zA-Z0-9._-]{1,64}$/.test(incoming)
      ? incoming
      : crypto.randomUUID();
  (req as any).requestId = requestId;
  res.setHeader("X-Request-Id", requestId);

  const origJson = res.json.bind(res);
  res.json = (body: any) => {
    if (
      body &&
      typeof body === "object" &&
      body.success === false &&
      body.error &&
      typeof body.error === "object"
    ) {
      if (!body.requestId) body.requestId = requestId;
      if (!body.error.requestId) body.error.requestId = requestId;
    }
    return origJson(body);
  };

  next();
});

app.use(helmet());
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) {
        callback(null, false);
        return;
      }
      const rawOrigins =
        process.env.CORS_ORIGINS !== undefined
          ? process.env.CORS_ORIGINS
          : env.CORS_ORIGINS;
      const allowlist = rawOrigins
        .split(",")
        .map((o) => o.trim())
        .filter((o) => o.length > 0 && o !== "*");
      if (allowlist.includes(origin)) {
        callback(null, origin);
      } else {
        callback(null, false);
      }
    },
    credentials: true,
  })
);
morgan.token("url", (req) => {
  const rawUrl = (req as any).originalUrl || req.url || "";
  return rawUrl.replace(/([?&]token=)([^&\s]+)/gi, "$1[REDACTED]");
});
app.use(morgan("dev"));
app.use(express.json({ limit: "100kb" }));
app.use(requestMetricsMiddleware);

const api = express.Router();

function mountApi(prefix: string, router: express.Router) {
  if (prefix) {
    api.use(prefix, router);
  } else {
    api.use(router);
  }
  const stack = (api as any).stack;
  if (Array.isArray(stack) && stack.length > 0) {
    stack[stack.length - 1].__mountPath = prefix;
  }
}

api.get("/health", (_req, res) => {
  res.json(ok({ status: "up" }));
});

// Auth & Users routes
mountApi("/auth", authRouter);
mountApi("/users", usersRouter);
mountApi("/admin/users", adminUsersRouter);

// Categories & Venues routes
mountApi("", publicCategoriesRouter);
mountApi("/admin/categories", adminCategoriesRouter);

// Events routes
mountApi("/events", eventsRouter);
mountApi("/organizer/events", organizerEventsRouter);
mountApi("/admin/events", adminEventsRouter);

// Speakers routes
mountApi("/speakers", speakersRouter);
mountApi("/organizer/speakers", organizerSpeakersRouter);

// Bookings & Tickets routes
mountApi("/bookings", bookingsRouter);
mountApi("/tickets", ticketsRouter);

// Checkins routes
mountApi("/checkins", checkinsRouter);

// Marketplace, KYC & Catalog routes
mountApi("/companies", companiesRouter);
mountApi("/admin/companies", adminCompaniesRouter);
mountApi("/service-categories", publicServiceCategoriesRouter);
mountApi("/services", publicServicesRouter);
mountApi("/admin/service-categories", adminServiceCategoriesRouter);
mountApi("/admin/services", adminServicesRouter);

// Marketplace RFQs, Quotations & Service Orders routes
mountApi("/rfq", rfqRouter);
mountApi("/quotations", quotationsRouter);
mountApi("/service-orders", serviceOrdersRouter);

// Notifications routes
mountApi("/notifications", notificationsRouter);
mountApi("/admin/notifications", adminNotificationsRouter);

// Reviews routes
mountApi("/reviews", reviewsRouter);
mountApi("/admin/reviews", adminReviewsRouter);
mountApi("/vendor/reviews", vendorReviewsRouter);

// Favorites routes
mountApi("/favorites", favoritesRouter);

// AI routes
mountApi("/ai", aiRouter);

// Disputes routes
mountApi("/disputes", disputesRouter);
mountApi("/admin/disputes", adminDisputesRouter);

// Dashboards & Analytics routes
mountApi("/organizer", organizerAnalyticsRouter);
mountApi("/vendor", vendorAnalyticsRouter);
mountApi("/admin", adminAnalyticsRouter);

// Test/Demonstration RBAC route requiring specific permission slug
api.get("/admin/ping", authenticate, requirePermission("admin.users.manage"), (req, res) => {
  res.json(ok({ ping: "pong", user: req.user }));
});

if (env.NODE_ENV !== "production" || env.API_DOCS_ENABLED) {
  const openApiSpec = buildOpenApiSpec();
  app.get("/api/docs.json", (_req, res) => {
    res.json(openApiSpec);
  });
  app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(openApiSpec));
}

app.use("/api/v1", api);
const rootRouterStack = (app as any).router?.stack ?? (app as any)._router?.stack;
if (Array.isArray(rootRouterStack) && rootRouterStack.length > 0) {
  rootRouterStack[rootRouterStack.length - 1].__mountPath = "/api/v1";
}

app.use(notFound);
app.use(errorHandler);
