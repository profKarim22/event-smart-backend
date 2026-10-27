import { z } from "zod";

export const updateMeSchema = z
  .object({
    name: z.string().trim().min(2, "Name must be at least 2 characters").optional(),
    phone: z.string().trim().optional().nullable(),

    // Attendee (Customer) profile fields
    preferencesJson: z.unknown().optional(),
    city: z.string().trim().optional().nullable(),

    // Organizer profile fields
    organizationName: z.string().trim().min(2).optional(),
    bio: z.string().trim().optional().nullable(),
    website: z.string().trim().url().optional().nullable(),
    logoPath: z.string().trim().optional().nullable(),

    // Vendor (ExecutionCompany) profile fields
    companyName: z.string().trim().min(2).optional(),
    contactPerson: z.string().trim().min(2).optional(),
    location: z.string().trim().min(1).optional(),
    serviceAreasJson: z.unknown().optional(),
    commercialRegisterPath: z.string().trim().optional().nullable(),
    taxCardPath: z.string().trim().optional().nullable(),
  })
  .strict(); // Rejects unrecognized or disallowed fields like email, role, status, password

export type UpdateMeInput = z.infer<typeof updateMeSchema>;
