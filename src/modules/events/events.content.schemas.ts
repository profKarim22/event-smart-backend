import { z } from "zod";
import { idParamSchema } from "../../common/pagination.js";

// ---------------------------------------------------------------------------
// Schedules
// ---------------------------------------------------------------------------
export const createScheduleSchema = z
  .object({
    title: z.string().trim().min(3).max(255),
    startAt: z.coerce.date(),
    endAt: z.coerce.date(),
    locationRoom: z.string().trim().max(100).nullable().optional(),
  })
  .strict()
  .refine((v) => v.endAt > v.startAt, { message: "endAt must be after startAt", path: ["endAt"] });

export type CreateScheduleInput = z.infer<typeof createScheduleSchema>;

export const updateScheduleSchema = z
  .object({
    title: z.string().trim().min(3).max(255).optional(),
    startAt: z.coerce.date().optional(),
    endAt: z.coerce.date().optional(),
    locationRoom: z.string().trim().max(100).nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "At least one field is required" });

export type UpdateScheduleInput = z.infer<typeof updateScheduleSchema>;

export const scheduleParamSchema = idParamSchema.extend({
  scheduleId: z.coerce.number().int().positive(),
});

// ---------------------------------------------------------------------------
// Sponsors
// ---------------------------------------------------------------------------
export const createSponsorSchema = z
  .object({
    name: z.string().trim().min(2).max(150),
    logoPath: z.string().trim().max(500).nullable().optional(),
    tier: z.string().trim().max(50).nullable().optional(),
  })
  .strict();

export type CreateSponsorInput = z.infer<typeof createSponsorSchema>;

export const updateSponsorSchema = z
  .object({
    name: z.string().trim().min(2).max(150).optional(),
    logoPath: z.string().trim().max(500).nullable().optional(),
    tier: z.string().trim().max(50).nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "At least one field is required" });

export type UpdateSponsorInput = z.infer<typeof updateSponsorSchema>;

export const sponsorParamSchema = idParamSchema.extend({
  sponsorId: z.coerce.number().int().positive(),
});

// ---------------------------------------------------------------------------
// Ticket Types
// ---------------------------------------------------------------------------
export const createTicketTypeSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    price: z.coerce.number().min(0, "price must be greater than or equal to 0"),
    capacity: z.coerce.number().int().positive("capacity must be greater than 0"),
    cancellable: z.boolean().optional(),
  })
  .strict();

export type CreateTicketTypeInput = z.infer<typeof createTicketTypeSchema>;

export const updateTicketTypeSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    price: z.coerce.number().min(0, "price must be greater than or equal to 0").optional(),
    capacity: z.coerce.number().int().positive("capacity must be greater than 0").optional(),
    cancellable: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "At least one field is required" });

export type UpdateTicketTypeInput = z.infer<typeof updateTicketTypeSchema>;

export const ticketTypeParamSchema = idParamSchema.extend({
  ticketTypeId: z.coerce.number().int().positive(),
});
