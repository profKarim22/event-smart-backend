import { z } from "zod";
import { env } from "../../config/env.js";
import { paginationSchema } from "../../common/pagination.js";

const BOOKING_STATUSES = ["PENDING", "CONFIRMED", "CANCELLED", "EXPIRED", "COMPLETED"] as const;
const TICKET_STATUSES = ["RESERVED", "CONFIRMED", "USED", "CANCELLED"] as const;

export const bookingItemInputSchema = z.object({
  ticketTypeId: z.coerce
    .number()
    .int()
    .positive({ message: "ticketTypeId must be a positive integer" }),
  quantity: z.coerce.number().int().min(1, { message: "quantity must be at least 1" }),
});

export const createBookingSchema = z
  .object({
    eventId: z.coerce.number().int().positive({ message: "eventId must be a positive integer" }),
    items: z
      .array(bookingItemInputSchema)
      .min(1, { message: "items must contain at least one ticket type" }),
    totalAmount: z.any().optional(), // ignored, computed on server
  })
  .refine(
    (v) => {
      const ids = v.items.map((i) => i.ticketTypeId);
      return new Set(ids).size === ids.length;
    },
    { message: "Duplicate ticketTypeId in booking items is not allowed", path: ["items"] }
  )
  .refine(
    (v) => {
      const totalQuantity = v.items.reduce((sum, item) => sum + item.quantity, 0);
      return totalQuantity <= env.MAX_TICKETS_PER_BOOKING;
    },
    {
      message: `Total quantity cannot exceed maximum allowed per booking (${env.MAX_TICKETS_PER_BOOKING})`,
      path: ["items"],
    }
  );

export type CreateBookingInput = z.infer<typeof createBookingSchema>;

export const payBookingSchema = z
  .object({
    method: z.enum(["MOCK", "STRIPE"]).default("MOCK"),
    simulate: z.enum(["success", "fail"]).optional(),
  })
  .strict()
  .refine((v) => v.simulate !== "fail" || env.NODE_ENV !== "production", {
    message: "Simulate failure is only allowed outside production environment",
    path: ["simulate"],
  });

export type PayBookingInput = z.infer<typeof payBookingSchema>;

export const listBookingsQuerySchema = paginationSchema.extend({
  status: z.enum(BOOKING_STATUSES).optional(),
});

export type ListBookingsQuery = z.infer<typeof listBookingsQuerySchema>;

export const listTicketsQuerySchema = paginationSchema.extend({
  status: z.enum(TICKET_STATUSES).optional(),
});

export type ListTicketsQuery = z.infer<typeof listTicketsQuerySchema>;
