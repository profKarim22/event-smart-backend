import { Router } from "express";
import { authenticate, optionalAuthenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import {
  listPublicEvents,
  getEventById,
  createEvent,
  updateEvent,
  submitEvent,
  publishEvent,
  cancelEvent,
  listOrganizerEvents,
  listAdminEvents,
  reviewEvent,
} from "./events.controller.js";

/**
 * Public discovery & organizer management router.
 * Mounted at: /api/v1/events
 */
export const eventsRouter = Router();

// Public discovery
eventsRouter.get("/", listPublicEvents);
eventsRouter.get("/:id", optionalAuthenticate, getEventById);

// Organizer management
eventsRouter.post("/", authenticate, requirePermission("events.create"), createEvent);
eventsRouter.patch("/:id", authenticate, requirePermission("events.update"), updateEvent);
eventsRouter.post("/:id/submit", authenticate, requirePermission("events.submit"), submitEvent);
eventsRouter.post("/:id/publish", authenticate, requirePermission("events.update"), publishEvent);
eventsRouter.post("/:id/cancel", authenticate, requirePermission("events.delete"), cancelEvent);

/**
 * Organizer events list router.
 * Mounted at: /api/v1/organizer/events
 */
export const organizerEventsRouter = Router();
organizerEventsRouter.get("/", authenticate, requirePermission("events.create"), listOrganizerEvents);

/**
 * Admin review & moderation router.
 * Mounted at: /api/v1/admin/events
 */
export const adminEventsRouter = Router();
adminEventsRouter.use(authenticate, requirePermission("events.approve"));
adminEventsRouter.get("/", listAdminEvents);
adminEventsRouter.post("/:id/review", reviewEvent);
