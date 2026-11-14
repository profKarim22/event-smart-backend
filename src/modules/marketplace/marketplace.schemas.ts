import { z } from "zod";
import { paginationSchema } from "../../common/pagination.js";

export const adminCompaniesQuerySchema = paginationSchema.extend({
  status: z.enum(["PENDING", "VERIFIED", "REJECTED", "REVISION_REQUESTED"]).default("PENDING"),
});

export type AdminCompaniesQuery = z.infer<typeof adminCompaniesQuerySchema>;

export const publicCompaniesQuerySchema = paginationSchema.extend({
  serviceId: z.coerce.number().int().positive().optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  location: z.string().trim().min(1).optional(),
  search: z.string().trim().min(1).optional(),
});

export type PublicCompaniesQuery = z.infer<typeof publicCompaniesQuerySchema>;

export const kycReviewSchema = z
  .object({
    decision: z.enum(["VERIFIED", "REJECTED", "REVISION_REQUESTED"]),
    reason: z.string().trim().optional(),
  })
  .refine(
    (data) => {
      if (data.decision === "REJECTED" || data.decision === "REVISION_REQUESTED") {
        return !!data.reason && data.reason.length > 0;
      }
      return true;
    },
    {
      message: "Reason is required for REJECTED and REVISION_REQUESTED",
      path: ["reason"],
    }
  );

export type KycReviewInput = z.infer<typeof kycReviewSchema>;

export const createServiceCategorySchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters"),
  icon: z.string().trim().optional().nullable(),
});

export type CreateServiceCategoryInput = z.infer<typeof createServiceCategorySchema>;

export const updateServiceCategorySchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").optional(),
  icon: z.string().trim().optional().nullable(),
});

export type UpdateServiceCategoryInput = z.infer<typeof updateServiceCategorySchema>;

export const createServiceSchema = z.object({
  categoryId: z.coerce.number().int().positive(),
  name: z.string().trim().min(2, "Name must be at least 2 characters"),
  description: z.string().trim().optional().nullable(),
});

export type CreateServiceInput = z.infer<typeof createServiceSchema>;

export const updateServiceSchema = z.object({
  categoryId: z.coerce.number().int().positive().optional(),
  name: z.string().trim().min(2, "Name must be at least 2 characters").optional(),
  description: z.string().trim().optional().nullable(),
});

export type UpdateServiceInput = z.infer<typeof updateServiceSchema>;

export const addCompanyServiceSchema = z.object({
  serviceId: z.coerce.number().int().positive(),
  pricingReference: z.string().trim().max(255).optional().nullable(),
  description: z.string().trim().optional().nullable(),
  isAvailable: z.boolean().optional().default(true),
});

export type AddCompanyServiceInput = z.infer<typeof addCompanyServiceSchema>;

export const updateCompanyServiceSchema = z.object({
  pricingReference: z.string().trim().max(255).optional().nullable(),
  description: z.string().trim().optional().nullable(),
  isAvailable: z.boolean().optional(),
});

export type UpdateCompanyServiceInput = z.infer<typeof updateCompanyServiceSchema>;
