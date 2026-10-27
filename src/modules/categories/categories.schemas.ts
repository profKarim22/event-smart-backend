import { z } from "zod";

export const createCategorySchema = z.object({
  name: z.string().trim().min(2).max(100),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(100)
    .regex(/^[a-z0-9-]+$/, "Slug must contain only lowercase alphanumeric characters and hyphens"),
  icon: z.string().trim().max(100).optional().nullable(),
});

export type CreateCategoryInput = z.infer<typeof createCategorySchema>;

export const updateCategorySchema = createCategorySchema.partial().refine(
  (data) => Object.keys(data).length > 0,
  { message: "At least one field is required for update" }
);

export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;

export const venuesQuerySchema = z.object({
  city: z.string().trim().min(1).optional(),
});

export type VenuesQuery = z.infer<typeof venuesQuerySchema>;
