import { z } from "zod";
import { idParamSchema } from "../../common/pagination.js";

export const speakerFields = {
  name: z.string().trim().min(2).max(150),
  bio: z.string().trim().nullable().optional(),
  photoPath: z.string().trim().max(500).nullable().optional(),
  cvPath: z.string().trim().max(500).nullable().optional(),
  linkedinUrl: z.string().trim().url().max(255).nullable().optional(),
};

export const createSpeakerSchema = z.object(speakerFields).strict();
export type CreateSpeakerInput = z.infer<typeof createSpeakerSchema>;

export const updateSpeakerSchema = z
  .object(speakerFields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "At least one field is required" });
export type UpdateSpeakerInput = z.infer<typeof updateSpeakerSchema>;

export const linkSpeakerSchema = z.object({
  speakerId: z.coerce.number().int().positive(),
});

export const speakerParamSchema = idParamSchema.extend({
  speakerId: z.coerce.number().int().positive(),
});
