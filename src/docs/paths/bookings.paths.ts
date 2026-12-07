import { CHECKIN_LIMIT, PAY_LIMIT, op, pathParam } from "../openapi.helpers.js";
import {
  createSpeakerSchema,
  updateSpeakerSchema,
} from "../../modules/speakers/speakers.schemas.js";
import {
  createBookingSchema,
  listBookingsQuerySchema,
  listTicketsQuerySchema,
  payBookingSchema,
} from "../../modules/bookings/bookings.schemas.js";
import { verifyCheckinSchema } from "../../modules/checkins/checkins.schemas.js";

export const bookingsPaths: Record<string, any> = {
      // Speakers
      "/api/v1/speakers": {
        post: op({
          tag: "Speakers",
          summary: "Create speaker profile",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.create",
          body: createSpeakerSchema,
          successStatus: 201,
        }),
      },
      "/api/v1/speakers/{id}": {
        patch: op({
          tag: "Speakers",
          summary: "Update speaker profile",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.update",
          params: [pathParam("id")],
          body: updateSpeakerSchema,
        }),
        delete: op({
          tag: "Speakers",
          summary: "Delete speaker profile",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.delete",
          params: [pathParam("id")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/organizer/speakers": {
        get: op({
          tag: "Speakers",
          summary: "List organizer's speakers",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.create",
        }),
      },

      // Bookings & Tickets
      "/api/v1/bookings": {
        post: op({
          tag: "Bookings",
          summary: "Create pending booking and reserve tickets",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.create",
          body: createBookingSchema,
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
        get: op({
          tag: "Bookings",
          summary: "List current customer's bookings",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.view_own",
          query: listBookingsQuerySchema,
        }),
      },
      "/api/v1/bookings/{id}": {
        get: op({
          tag: "Bookings",
          summary: "Get booking details",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.view_own",
          params: [pathParam("id")],
        }),
      },
      "/api/v1/bookings/{id}/pay": {
        post: op({
          tag: "Bookings",
          summary: "Pay for pending booking (MockGateway)",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.create",
          params: [pathParam("id")],
          body: payBookingSchema,
          rateLimit: PAY_LIMIT,
          errors: [400, 401, 403, 404, 409, 429],
        }),
      },
      "/api/v1/bookings/{id}/cancel": {
        post: op({
          tag: "Bookings",
          summary: "Cancel booking and refund if paid",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.cancel_own",
          params: [pathParam("id")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/tickets/me": {
        get: op({
          tag: "Bookings",
          summary: "List current customer's tickets",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.tickets.view",
          query: listTicketsQuerySchema,
        }),
      },
      "/api/v1/tickets/{id}/qr": {
        get: op({
          tag: "Bookings",
          summary: "Get signed QR payload for ticket",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.tickets.view",
          params: [pathParam("id")],
        }),
      },

      // Check-ins
      "/api/v1/checkins/verify": {
        post: op({
          tag: "Check-ins",
          summary: "Verify signed QR ticket and check in attendee",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "checkins.verify",
          body: verifyCheckinSchema,
          rateLimit: CHECKIN_LIMIT,
          errors: [400, 401, 403, 404, 409, 429],
        }),
      },

};
