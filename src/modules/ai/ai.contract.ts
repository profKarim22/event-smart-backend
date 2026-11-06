import { z } from "zod";

/**
 * Shared Headers for AI Internal Contract.
 */
export const AI_INTERNAL_KEY_HEADER = "x-internal-key";
export const AI_REQUEST_ID_HEADER = "x-request-id";
export const AI_STUB_MODE_HEADER = "x-stub-mode";

/**
 * Standard AI Error Body.
 */
export const aiErrorResponseSchema = z.object({
  error: z.object({
    code: z.string().max(100),
    message: z.string().max(1000),
    details: z.any().optional(),
  }),
});
export type AiErrorResponse = z.infer<typeof aiErrorResponseSchema>;

// =============================================================================
// 1. POST /nlp/chat
// =============================================================================

export const nlpChatSlotSchema = z.object({
  category: z.string().max(100).optional(),
  city: z.string().max(100).optional(),
  dateFrom: z.string().max(50).optional(),
  dateTo: z.string().max(50).optional(),
  maxBudget: z.number().min(0).optional(),
  format: z.enum(["IN_PERSON", "ONLINE", "HYBRID"]).optional(),
});
export type NlpChatSlots = z.infer<typeof nlpChatSlotSchema>;

export const nlpChatMessageSchema = z.object({
  sender: z.enum(["user", "assistant"]),
  text: z.string().max(1000),
});
export type NlpChatMessage = z.infer<typeof nlpChatMessageSchema>;

export const nlpChatRequestSchema = z.object({
  message: z.string().trim().min(1).max(1000),
  language: z.enum(["ar", "en", "auto"]).optional().default("auto"),
  history: z.array(nlpChatMessageSchema).max(10).default([]),
  currentSlots: nlpChatSlotSchema.optional().default({}),
  reference: z.object({
    categories: z.array(z.string().max(100)).max(50),
    cities: z.array(z.string().max(100)).max(50),
  }),
});
export type NlpChatRequest = z.infer<typeof nlpChatRequestSchema>;

export const nlpChatResponseSchema = z.object({
  reply: z.string().max(1000),
  slots: nlpChatSlotSchema,
  intent: z.enum(["SEARCH", "SMALLTALK", "UNKNOWN"]),
});
export type NlpChatResponse = z.infer<typeof nlpChatResponseSchema>;

// =============================================================================
// 2. POST /recommend/hybrid
// =============================================================================

export const recommendCandidateSchema = z.object({
  eventId: z.number().int().positive(),
  categorySlug: z.string().max(100),
  city: z.string().max(100),
  startAt: z.string().max(50),
  minPrice: z.number().min(0),
  popularity: z.object({
    bookings: z.number().int().min(0),
    views: z.number().int().min(0),
    ratingAverage: z.number().min(0).max(5).nullable(),
    reviewsCount: z.number().int().min(0),
  }),
});
export type RecommendCandidate = z.infer<typeof recommendCandidateSchema>;

export const recommendHybridRequestSchema = z.object({
  customerId: z.number().int().positive(),
  history: z.object({
    categoryCounts: z.record(z.string(), z.number().int().min(0)),
    cityCounts: z.record(z.string(), z.number().int().min(0)),
    favoriteEventIds: z.array(z.number().int().positive()).max(100),
    ratedEvents: z
      .array(
        z.object({
          eventId: z.number().int().positive(),
          rating: z.number().min(1).max(5),
        })
      )
      .max(100),
    bookedEventIds: z.array(z.number().int().positive()).max(100),
  }),
  candidates: z.array(recommendCandidateSchema).max(100),
  limit: z.number().int().positive().max(50).default(10),
});
export type RecommendHybridRequest = z.infer<typeof recommendHybridRequestSchema>;

export const recommendReasonSchema = z.object({
  code: z.string().max(100),
  weight: z.number().min(0).max(1),
});
export type RecommendReason = z.infer<typeof recommendReasonSchema>;

export const recommendItemSchema = z.object({
  eventId: z.number().int().positive(),
  score: z.number().min(0).max(1),
  reasons: z.array(recommendReasonSchema).max(50),
});
export type RecommendItem = z.infer<typeof recommendItemSchema>;

export const recommendHybridResponseSchema = z.object({
  items: z.array(recommendItemSchema).max(50),
});
export type RecommendHybridResponse = z.infer<typeof recommendHybridResponseSchema>;

// =============================================================================
// 3. POST /logistics/suggest
// =============================================================================

export const logisticsServiceItemSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().max(200),
  categoryName: z.string().max(200),
});
export type LogisticsServiceItem = z.infer<typeof logisticsServiceItemSchema>;

export const logisticsSuggestRequestSchema = z.object({
  event: z.object({
    category: z.string().max(100),
    format: z.string().max(50),
    capacity: z.number().int().min(0),
    durationHours: z.number().min(0),
    city: z.string().max(100),
    venueCapacity: z.number().int().min(0).optional(),
  }),
  estimatedBudget: z.number().min(0).optional(),
  services: z.array(logisticsServiceItemSchema).max(100),
});
export type LogisticsSuggestRequest = z.infer<typeof logisticsSuggestRequestSchema>;

export const logisticsSuggestionItemSchema = z.object({
  serviceId: z.number().int().positive(),
  priority: z.enum(["HIGH", "MEDIUM", "LOW"]),
  quantity: z.number().int().min(0).max(1000),
  estimatedCost: z.number().min(0).optional(),
  rationale: z.string().max(1000),
});
export type LogisticsSuggestionItem = z.infer<typeof logisticsSuggestionItemSchema>;

export const logisticsSuggestResponseSchema = z.object({
  suggestions: z.array(logisticsSuggestionItemSchema).max(50),
  estimatedTotal: z.number().min(0).optional(),
});
export type LogisticsSuggestResponse = z.infer<typeof logisticsSuggestResponseSchema>;

// =============================================================================
// 4. POST /rfq/match
// =============================================================================

export const rfqVendorCandidateSchema = z.object({
  companyId: z.number().int().positive(),
  servicesMatch: z.boolean(),
  city: z.string().max(100),
  busyOnDate: z.boolean(),
  ratingAverage: z.number().min(0).max(5).nullable(),
  reviewsCount: z.number().int().min(0),
  completedOrders: z.number().int().min(0),
  pricingReference: z.number().min(0).optional(),
});
export type RfqVendorCandidate = z.infer<typeof rfqVendorCandidateSchema>;

export const rfqMatchRequestSchema = z.object({
  rfq: z.object({
    serviceId: z.number().int().positive(),
    city: z.string().max(100),
    executionDate: z.string().max(50),
    estimatedBudget: z.number().min(0).optional(),
  }),
  vendors: z.array(rfqVendorCandidateSchema).max(100),
});
export type RfqMatchRequest = z.infer<typeof rfqMatchRequestSchema>;

export const rfqVendorMatchItemSchema = z.object({
  companyId: z.number().int().positive(),
  score: z.number().min(0).max(100),
  breakdown: z.object({
    servicesMatch: z.number().min(0).max(30),
    locationProximity: z.number().min(0).max(20),
    availability: z.number().min(0).max(15),
    rating: z.number().min(0).max(15),
    experience: z.number().min(0).max(10),
    estimatedCost: z.number().min(0).max(10),
  }),
});
export type RfqVendorMatchItem = z.infer<typeof rfqVendorMatchItemSchema>;

export const rfqMatchResponseSchema = z.object({
  matches: z.array(rfqVendorMatchItemSchema).max(50),
});
export type RfqMatchResponse = z.infer<typeof rfqMatchResponseSchema>;
