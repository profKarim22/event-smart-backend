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

export const updateCategorySchema = createCategorySchema
  .partial()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field is required for update",
  });

export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;

export const venuesQuerySchema = z.object({
  city: z.string().trim().min(1).optional(),
});

export type VenuesQuery = z.infer<typeof venuesQuerySchema>;

export const createVenueSchema = z
  .object({
    name: z.string().trim().min(2, "Venue name must be 2..200 chars").max(200),
    address: z.string().trim().min(2, "Venue address must be 2..255 chars").max(255),
    city: z.string().trim().min(2, "City must be 2..100 chars").max(100),
    capacity: z.coerce.number().int().positive().max(1_000_000).optional(),
    latitude: z.coerce.number().min(-90).max(90).optional(),
    longitude: z.coerce.number().min(-180).max(180).optional(),
  })
  .strict()
  .refine(
    (d) =>
      (d.latitude === undefined && d.longitude === undefined) ||
      (d.latitude !== undefined && d.longitude !== undefined),
    { message: "latitude and longitude must be provided together or both omitted" }
  );

export type CreateVenueInput = z.infer<typeof createVenueSchema>;
