import { z } from "zod";

export const createDisputeSchema = z
  .object({
    bookingId: z.coerce.number().int().positive().optional(),
    serviceOrderId: z.coerce.number().int().positive().optional(),
    contractId: z.coerce.number().int().positive().optional(),
    reason: z.string().trim().min(5, "Reason must be at least 5 characters").max(255),
    description: z.string().trim().min(10, "Description must be at least 10 characters").max(5000),
  })
  .refine(
    (d) =>
      [d.bookingId, d.serviceOrderId, d.contractId].filter((v) => v !== undefined).length === 1,
    { message: "Exactly one of bookingId, serviceOrderId, or contractId is required" }
  );

export const queryDisputesSchema = z.object({
  status: z.enum(["OPEN", "UNDER_REVIEW", "RESOLVED", "DISMISSED"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const resolveDisputeSchema = z
  .object({
    status: z.enum(["UNDER_REVIEW", "RESOLVED", "DISMISSED"]),
    resolutionNotes: z.string().trim().min(3).max(5000).optional(),
  })
  .refine(
    (d) =>
      (d.status !== "RESOLVED" && d.status !== "DISMISSED") ||
      (typeof d.resolutionNotes === "string" && d.resolutionNotes.trim().length >= 3),
    { message: "resolutionNotes (at least 3 characters) is required when closing a dispute" }
  );
