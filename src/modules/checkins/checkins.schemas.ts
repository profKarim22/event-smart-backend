import { z } from "zod";
import { paginationSchema } from "../../common/pagination.js";

export const verifyCheckinSchema = z.object({
  token: z.string().min(1, "QR token is required"),
  gateNumber: z.string().max(20, "Gate number cannot exceed 20 characters").optional(),
});

export type VerifyCheckinInput = z.infer<typeof verifyCheckinSchema>;

export const listCheckinsQuerySchema = paginationSchema;
export type ListCheckinsQuery = z.infer<typeof listCheckinsQuerySchema>;
