import { z } from "zod";
import { paginationSchema } from "../../common/pagination.js";

const FORMATS = ["IN_PERSON", "ONLINE", "HYBRID"] as const;
const STATUSES = [
  "DRAFT",
  "PENDING_APPROVAL",
  "APPROVED",
  "REJECTED",
  "PUBLISHED",
  "ACTIVE",
  "COMPLETED",
  "CANCELLED",
] as const;

const eventFields = {
  title: z.string().trim().min(3).max(255),
  description: z.string().trim().min(10),
  categoryId: z.coerce.number().int().positive(),
  venueId: z.coerce.number().int().positive().nullable().optional(),
  format: z.enum(FORMATS),
  coverImagePath: z.string().trim().max(500).nullable().optional(),
  capacity: z.coerce.number().int().positive({ message: "capacity must be greater than 0" }),
  startAt: z.coerce.date(),
  endAt: z.coerce.date(),
};

export const createEventSchema = z
  .object(eventFields)
  .strict()
  .refine((v) => v.endAt > v.startAt, { message: "endAt must be after startAt", path: ["endAt"] })
  .refine((v) => v.format === "ONLINE" || v.venueId != null, {
    message: "venueId is required for IN_PERSON and HYBRID events",
    path: ["venueId"],
  });

export type CreateEventInput = z.infer<typeof createEventSchema>;

// Cross-field rules for PATCH are checked in the service against the merged (existing + patch) values.
export const updateEventSchema = z
  .object(eventFields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "At least one field is required" });

export type UpdateEventInput = z.infer<typeof updateEventSchema>;

export const cancelEventSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(3, "reason is required")
    .max(500, "reason must be at most 500 characters"),
});

export const reviewEventSchema = z
  .object({
    decision: z.enum(["APPROVE", "REJECT"]),
    reason: z.string().trim().optional(),
  })
  .refine((v) => v.decision === "APPROVE" || (v.reason && v.reason.length >= 3), {
    message: "reason is required when rejecting",
    path: ["reason"],
  });

export type ReviewEventInput = z.infer<typeof reviewEventSchema>;

export const publicEventsQuerySchema = paginationSchema.extend({
  category: z.string().trim().min(1).optional(),
  city: z.string().trim().min(1).optional(),
  format: z.enum(FORMATS).optional(),
  dateFrom: z.coerce.date().optional(),
  dateTo: z.coerce.date().optional(),
  q: z.string().trim().min(1).max(100).optional(),
  search: z.string().trim().min(1).max(100).optional(),
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
});

export type PublicEventsQuery = z.infer<typeof publicEventsQuerySchema>;

export const statusListQuerySchema = paginationSchema.extend({
  status: z.enum(STATUSES).optional(),
});

export type StatusListQuery = z.infer<typeof statusListQuerySchema>;
