import { Router } from "express";
import { authenticate, optionalAuthenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import { searchRateLimiter } from "../../common/middleware/rateLimiter.js";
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
import {
  createSchedule,
  updateSchedule,
  deleteSchedule,
  linkSpeaker,
  unlinkSpeaker,
  createSponsor,
  updateSponsor,
  deleteSponsor,
  createTicketType,
  updateTicketType,
  deleteTicketType,
} from "./events.content.controller.js";
import { joinWaitingList, leaveWaitingList } from "../bookings/bookings.controller.js";
import { postEventReview, getEventReviews } from "../reviews/reviews.controller.js";
import { postFavorite, deleteFavorite } from "../favorites/favorites.controller.js";
import {
  getOrganizerEventAnalytics,
  getOrganizerEventBookings,
} from "../analytics/analytics.controller.js";

/**
 * Public discovery & organizer management router.
 * Mounted at: /api/v1/events
 */
export const eventsRouter = Router();

// Public discovery
eventsRouter.get("/", searchRateLimiter, listPublicEvents);
eventsRouter.get("/:id", optionalAuthenticate, getEventById);

// Reviews
eventsRouter.post(
  "/:id/reviews",
  authenticate,
  requirePermission("reviews.create"),
  postEventReview
);
eventsRouter.get("/:id/reviews", optionalAuthenticate, getEventReviews);

// Favorites
eventsRouter.post(
  "/:id/favorite",
  authenticate,
  requirePermission("bookings.create"),
  postFavorite
);
eventsRouter.delete(
  "/:id/favorite",
  authenticate,
  requirePermission("bookings.create"),
  deleteFavorite
);

// Organizer event lifecycle management
eventsRouter.post("/", authenticate, requirePermission("events.create"), createEvent);
eventsRouter.patch("/:id", authenticate, requirePermission("events.update"), updateEvent);
eventsRouter.post("/:id/submit", authenticate, requirePermission("events.submit"), submitEvent);
eventsRouter.post("/:id/publish", authenticate, requirePermission("events.update"), publishEvent);
eventsRouter.post("/:id/cancel", authenticate, requirePermission("events.delete"), cancelEvent);

// Schedules
eventsRouter.post(
  "/:id/schedules",
  authenticate,
  requirePermission("events.update"),
  createSchedule
);
eventsRouter.patch(
  "/:id/schedules/:scheduleId",
  authenticate,
  requirePermission("events.update"),
  updateSchedule
);
eventsRouter.delete(
  "/:id/schedules/:scheduleId",
  authenticate,
  requirePermission("events.update"),
  deleteSchedule
);

// Speakers (linking / unlinking to event)
eventsRouter.post("/:id/speakers", authenticate, requirePermission("events.update"), linkSpeaker);
eventsRouter.delete(
  "/:id/speakers/:speakerId",
  authenticate,
  requirePermission("events.update"),
  unlinkSpeaker
);

// Sponsors
eventsRouter.post("/:id/sponsors", authenticate, requirePermission("events.update"), createSponsor);
eventsRouter.patch(
  "/:id/sponsors/:sponsorId",
  authenticate,
  requirePermission("events.update"),
  updateSponsor
);
eventsRouter.delete(
  "/:id/sponsors/:sponsorId",
  authenticate,
  requirePermission("events.update"),
  deleteSponsor
);

// Ticket Types
eventsRouter.post(
  "/:id/ticket-types",
  authenticate,
  requirePermission("events.update"),
  createTicketType
);
eventsRouter.patch(
  "/:id/ticket-types/:ticketTypeId",
  authenticate,
  requirePermission("events.update"),
  updateTicketType
);
eventsRouter.delete(
  "/:id/ticket-types/:ticketTypeId",
  authenticate,
  requirePermission("events.update"),
  deleteTicketType
);

// Waiting List
eventsRouter.post(
  "/:id/waiting-list",
  authenticate,
  requirePermission("bookings.create"),
  joinWaitingList
);
eventsRouter.delete(
  "/:id/waiting-list",
  authenticate,
  requirePermission("bookings.create"),
  leaveWaitingList
);

import { getEventAttendance, listEventCheckins } from "../checkins/checkins.controller.js";

/**
 * Organizer events list router.
 * Mounted at: /api/v1/organizer/events
 */
export const organizerEventsRouter = Router();
organizerEventsRouter.get(
  "/",
  authenticate,
  requirePermission("events.create"),
  listOrganizerEvents
);
organizerEventsRouter.get(
  "/:id/attendance",
  authenticate,
  requirePermission("checkins.view"),
  getEventAttendance
);
organizerEventsRouter.get(
  "/:id/checkins",
  authenticate,
  requirePermission("checkins.view"),
  listEventCheckins
);
organizerEventsRouter.get(
  "/:id/analytics",
  authenticate,
  requirePermission("events.analytics.view"),
  getOrganizerEventAnalytics
);
organizerEventsRouter.get(
  "/:id/bookings",
  authenticate,
  requirePermission("events.analytics.view"),
  getOrganizerEventBookings
);

/**
 * Admin review & moderation router.
 * Mounted at: /api/v1/admin/events
 */
export const adminEventsRouter = Router();
adminEventsRouter.use(authenticate, requirePermission("events.approve"));
adminEventsRouter.get("/", listAdminEvents);
adminEventsRouter.post("/:id/review", reviewEvent);
