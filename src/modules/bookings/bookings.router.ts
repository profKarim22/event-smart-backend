import { Router } from "express";
import { authenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import { paymentRateLimiter } from "../../common/middleware/rateLimiter.js";
import {
  createBooking,
  listBookings,
  getBookingById,
  payBooking,
  cancelBooking,
  listMyTickets,
  getTicketQr,
} from "./bookings.controller.js";

/**
 * Bookings router.
 * Mounted at: /api/v1/bookings
 */
export const bookingsRouter = Router();
bookingsRouter.use(authenticate);

bookingsRouter.post("/", requirePermission("bookings.create"), createBooking);
bookingsRouter.get("/", requirePermission("bookings.view_own"), listBookings);
bookingsRouter.get("/:id", requirePermission("bookings.view_own"), getBookingById);
bookingsRouter.post(
  "/:id/pay",
  requirePermission("bookings.create"),
  paymentRateLimiter,
  payBooking
);
bookingsRouter.post("/:id/cancel", requirePermission("bookings.cancel_own"), cancelBooking);

/**
 * Tickets router.
 * Mounted at: /api/v1/tickets
 */
export const ticketsRouter = Router();
ticketsRouter.use(authenticate, requirePermission("bookings.tickets.view"));

ticketsRouter.get("/me", listMyTickets);
ticketsRouter.get("/:id/qr", getTicketQr);
