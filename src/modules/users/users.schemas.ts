import { z } from "zod";
import { paginationSchema } from "../../common/pagination.js";
import { passwordSchema } from "../auth/auth.schemas.js";

export const updateMeSchema = z
  .object({
    name: z.string().trim().min(2, "Name must be at least 2 characters").optional(),
    phone: z.string().trim().optional().nullable(),

    // Attendee (Customer) profile fields
    preferencesJson: z.unknown().optional(),
    preferences_json: z.unknown().optional(),
    city: z.string().trim().optional().nullable(),

    // Organizer profile fields
    organizationName: z.string().trim().min(2).optional(),
    organization_name: z.string().trim().min(2).optional(),
    bio: z.string().trim().optional().nullable(),
    website: z.string().trim().url().optional().nullable(),
    logoPath: z.string().trim().optional().nullable(),
    logo_path: z.string().trim().optional().nullable(),

    // Vendor (ExecutionCompany) profile fields
    companyName: z.string().trim().min(2).optional(),
    company_name: z.string().trim().min(2).optional(),
    contactPerson: z.string().trim().min(2).optional(),
    contact_person: z.string().trim().min(2).optional(),
    location: z.string().trim().min(1).optional(),
    serviceAreasJson: z.unknown().optional(),
    service_areas_json: z.unknown().optional(),
    commercialRegisterPath: z.string().trim().optional().nullable(),
    commercial_register_path: z.string().trim().optional().nullable(),
    taxCardPath: z.string().trim().optional().nullable(),
    tax_card_path: z.string().trim().optional().nullable(),
  })
  .strict();

export type UpdateMeInput = z.infer<typeof updateMeSchema>;

export const adminUsersQuerySchema = paginationSchema.extend({
  role: z.enum(["ADMIN", "ORGANIZER", "ATTENDEE", "VENDOR"]).optional(),
  status: z.enum(["ACTIVE", "SUSPENDED", "PENDING_VERIFICATION"]).optional(),
  q: z.string().trim().optional(),
});

export type AdminUsersQuery = z.infer<typeof adminUsersQuerySchema>;

export const updateUserStatusSchema = z.object({
  status: z.enum(["ACTIVE", "SUSPENDED"]),
  reason: z.string().trim().optional(),
});

export type UpdateUserStatusInput = z.infer<typeof updateUserStatusSchema>;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Current password is required"),
    newPassword: passwordSchema,
  })
  .strict()
  .refine((data) => data.newPassword !== data.currentPassword, {
    message: "New password must differ from current password",
    path: ["newPassword"],
  });

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const adminCreateUserSchema = z
  .object({
    name: z.string().trim().min(2, "Name must be at least 2 characters").max(120),
    email: z.string().trim().email("Valid email is required").max(255),
    phone: z.string().trim().min(5).max(30).optional(),
    role: z.enum(["ATTENDEE", "ORGANIZER", "VENDOR", "ADMIN"]),
    password: passwordSchema.optional(),
  })
  .strict();

export type AdminCreateUserInput = z.infer<typeof adminCreateUserSchema>;

