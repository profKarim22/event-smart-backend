import { z } from "zod";
import { paginationSchema } from "../../common/pagination.js";

export const organizerEventBookingsQuerySchema = paginationSchema.extend({
  status: z.enum(["PENDING", "CONFIRMED", "CANCELLED", "EXPIRED", "COMPLETED"]).optional(),
  search: z.string().trim().min(1).max(100).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  format: z.enum(["json", "csv"]).default("json"),
});

export type OrganizerEventBookingsQuery = z.infer<typeof organizerEventBookingsQuerySchema>;
