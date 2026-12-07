import { z } from "zod";

export const chatInputSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, "Message cannot be empty")
    .max(1000, "Message cannot exceed 1000 characters"),
  sessionId: z.string().uuid("sessionId must be a valid UUID").optional(),
});
export type ChatInput = z.infer<typeof chatInputSchema>;

export const conversationsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});
export type ConversationsQuery = z.infer<typeof conversationsQuerySchema>;

export const recommendationsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(20).default(10),
});
export type RecommendationsQuery = z.infer<typeof recommendationsQuerySchema>;

export const logisticsSuggestInputSchema = z.object({
  eventId: z.number().int().positive("eventId must be a positive integer"),
  estimatedBudget: z.number().min(0, "estimatedBudget must be non-negative").optional(),
});
export type LogisticsSuggestInput = z.infer<typeof logisticsSuggestInputSchema>;
