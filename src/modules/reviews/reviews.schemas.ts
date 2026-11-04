import { z } from "zod";

export const createEventReviewSchema = z
  .object({
    ratingOverall: z.coerce
      .number()
      .int()
      .min(1, "Rating must be between 1 and 5")
      .max(5, "Rating must be between 1 and 5"),
    qualityScore: z.coerce.number().int().min(1).max(5).optional(),
    communicationScore: z.coerce.number().int().min(1).max(5).optional(),
    valueScore: z.coerce.number().int().min(1).max(5).optional(),
    comment: z.string().max(2000, "Comment cannot exceed 2000 characters").optional(),
  })
  .strict();

export const createCompanyReviewSchema = z
  .object({
    serviceOrderId: z.coerce.number().int().positive("Valid serviceOrderId is required"),
    ratingOverall: z.coerce
      .number()
      .int()
      .min(1, "Rating must be between 1 and 5")
      .max(5, "Rating must be between 1 and 5"),
    qualityScore: z.coerce
      .number()
      .int()
      .min(1, "qualityScore must be between 1 and 5")
      .max(5, "qualityScore must be between 1 and 5"),
    communicationScore: z.coerce
      .number()
      .int()
      .min(1, "communicationScore must be between 1 and 5")
      .max(5, "communicationScore must be between 1 and 5"),
    valueScore: z.coerce
      .number()
      .int()
      .min(1, "valueScore must be between 1 and 5")
      .max(5, "valueScore must be between 1 and 5"),
    comment: z.string().max(2000, "Comment cannot exceed 2000 characters").optional(),
  })
  .strict();

export const updateReviewSchema = z
  .object({
    ratingOverall: z.coerce.number().int().min(1).max(5).optional(),
    qualityScore: z.coerce.number().int().min(1).max(5).optional(),
    communicationScore: z.coerce.number().int().min(1).max(5).optional(),
    valueScore: z.coerce.number().int().min(1).max(5).optional(),
    comment: z.string().max(2000, "Comment cannot exceed 2000 characters").optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, "At least one field must be provided to update");

export const listReviewsQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
});

export type CreateEventReviewInput = z.infer<typeof createEventReviewSchema>;
export type CreateCompanyReviewInput = z.infer<typeof createCompanyReviewSchema>;
export type UpdateReviewInput = z.infer<typeof updateReviewSchema>;
export type ListReviewsQuery = z.infer<typeof listReviewsQuerySchema>;

