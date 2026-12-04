import crypto from "crypto";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { Prisma } from "../../generated/prisma/client.js";
import { aiClient } from "./aiClient.js";
import { suggestLogisticsFallback } from "./fallback/logistics.js";
import { scoreVendorMatch } from "./fallback/vendorScoring.js";
import type {
  ChatInput,
  ConversationsQuery,
  LogisticsSuggestInput,
} from "./ai.schemas.js";
import type {
  NlpChatSlots,
  NlpChatMessage,
  RecommendCandidate,
  LogisticsServiceItem,
  RfqVendorCandidate,
} from "./ai.contract.js";

function stripHtml(str: string): string {
  if (!str) return "";
  return str.replace(/<[^>]*>?/gm, "").trim();
}

function presentEventCard(e: {
  id: number;
  title: string;
  description: string;
  format: string;
  startAt: Date;
  endAt: Date;
  coverImagePath: string | null;
  category: { id: number; name: string; slug: string };
  venue: { id: number; name: string; city: string } | null;
  ticketTypes: { price: Prisma.Decimal | number }[];
}) {
  const prices = e.ticketTypes.map((t) => Number(t.price));
  const minTicketPrice = prices.length > 0 ? Math.min(...prices) : null;
  return {
    id: e.id,
    title: e.title,
    description: e.description,
    format: e.format,
    startAt: e.startAt,
    endAt: e.endAt,
    coverImagePath: e.coverImagePath,
    category: {
      id: e.category.id,
      name: e.category.name,
      slug: e.category.slug,
    },
    venue: e.venue
      ? {
          id: e.venue.id,
          name: e.venue.name,
          city: e.venue.city,
        }
      : null,
    minTicketPrice,
  };
}

export class AiService {
  // ===========================================================================
  // 1. Natural Language Event Discovery (Chat)
  // ===========================================================================

  public async chat(customerId: number, input: ChatInput, stubMode?: string) {
    const cleanMessage = stripHtml(input.message);
    if (!cleanMessage) {
      throw new AppError(400, "BAD_REQUEST", "Message cannot be empty");
    }

    // 1. Resolve conversation session
    let conversation;
    if (input.sessionId) {
      conversation = await prisma.aiConversation.findUnique({
        where: { sessionId: input.sessionId },
      });

      if (conversation) {
        if (conversation.customerId !== customerId) {
          // A sessionId owned by another customer returns 404 and creates nothing
          throw new AppError(404, "NOT_FOUND", "Conversation not found");
        }
      } else {
        // Create new conversation with requested sessionId
        conversation = await prisma.aiConversation.create({
          data: {
            customerId,
            sessionId: input.sessionId,
            status: "ACTIVE",
          },
        });
      }
    } else {
      // Generate new sessionId
      const newSessionId = crypto.randomUUID();
      conversation = await prisma.aiConversation.create({
        data: {
          customerId,
          sessionId: newSessionId,
          status: "ACTIVE",
        },
      });
    }

    // 2. Persist the user message
    await prisma.aiMessage.create({
      data: {
        conversationId: conversation.id,
        sender: "USER",
        messageText: cleanMessage,
      },
    });

    // 3. Load previous messages for context (last 10 messages)
    const prevMessages = await prisma.aiMessage.findMany({
      where: { conversationId: conversation.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 11, // includes user message just added
    });
    // Reverse to chronological order and exclude the latest user message from history
    prevMessages.reverse();
    const historyMessages = prevMessages.slice(0, -1).slice(-10);

    const history: NlpChatMessage[] = historyMessages.map((m) => ({
      sender: m.sender === "USER" ? ("user" as const) : ("assistant" as const),
      text: m.messageText,
    }));

    // Extract current slots from latest assistant message with slots (if any)
    const lastAssistantWithSlots = [...historyMessages]
      .reverse()
      .find(
        (m) =>
          m.sender === "ASSISTANT" &&
          m.extractedSlotsJson &&
          typeof m.extractedSlotsJson === "object" &&
          !("fallback" in (m.extractedSlotsJson as Record<string, unknown>))
      );

    const currentSlots: NlpChatSlots = (lastAssistantWithSlots?.extractedSlotsJson as NlpChatSlots) || {};

    // 4. Reference taxonomy
    const categories = (
      await prisma.eventCategory.findMany({ select: { slug: true } })
    ).map((c) => c.slug);
    const venues = await prisma.venue.findMany({ select: { city: true }, distinct: ["city"] });
    const cities = Array.from(
      new Set(["Cairo", "Alexandria", "Giza", "Mansoura", "Aswan", "Luxor", ...venues.map((v) => v.city)])
    );

    // 5. Try calling AI service with graceful fallback
    try {
      const nlpRes = await aiClient.postNlpChat(
        {
          message: cleanMessage,
          language: "auto",
          history,
          currentSlots,
          reference: { categories, cities },
        },
        stubMode
      );

      // Golden Rule: Validate, clamp and sanitize AI output
      const cleanReply = stripHtml(nlpRes.reply);
      const validatedSlots: NlpChatSlots = {};

      if (nlpRes.slots.category && categories.includes(nlpRes.slots.category.toLowerCase())) {
        validatedSlots.category = nlpRes.slots.category.toLowerCase();
      }
      if (nlpRes.slots.city && typeof nlpRes.slots.city === "string") {
        validatedSlots.city = stripHtml(nlpRes.slots.city).slice(0, 100);
      }
      if (nlpRes.slots.format && ["IN_PERSON", "ONLINE", "HYBRID"].includes(nlpRes.slots.format)) {
        validatedSlots.format = nlpRes.slots.format;
      }
      if (typeof nlpRes.slots.maxBudget === "number" && nlpRes.slots.maxBudget >= 0) {
        validatedSlots.maxBudget = Math.min(nlpRes.slots.maxBudget, 1000000);
      }
      if (nlpRes.slots.dateFrom && typeof nlpRes.slots.dateFrom === "string") {
        const d = new Date(nlpRes.slots.dateFrom);
        if (!isNaN(d.getTime())) validatedSlots.dateFrom = d.toISOString();
      }
      if (nlpRes.slots.dateTo && typeof nlpRes.slots.dateTo === "string") {
        const d = new Date(nlpRes.slots.dateTo);
        if (!isNaN(d.getTime())) validatedSlots.dateTo = d.toISOString();
      }

      // Persist assistant response
      await prisma.aiMessage.create({
        data: {
          conversationId: conversation.id,
          sender: "ASSISTANT",
          messageText: cleanReply,
          extractedSlotsJson: validatedSlots as Prisma.InputJsonValue,
        },
      });

      // Update conversation timestamp
      await prisma.aiConversation.update({
        where: { id: conversation.id },
        data: { updatedAt: new Date() },
      });

      // Execute backend event search using validated slots
      const matchingEvents = await this.searchEventsBySlots(validatedSlots);

      return {
        sessionId: conversation.sessionId,
        reply: cleanReply,
        slots: validatedSlots,
        events: matchingEvents,
        source: "AI" as const,
        degraded: false,
      };
    } catch (_err) {
      // FALLBACK: AI service down, breaker open, timeout, or invalid response
      aiClient.recordFallback();

      const isArabic = /[\u0600-\u06FF]/.test(cleanMessage);
      const fallbackReply = isArabic
        ? "وجدت لك هذه الفعاليات المتاحة التي قد تناسب بحثك."
        : "Here are available events matching your search.";

      // Keyword search over title and description
      const matchingEvents = await this.searchEventsByKeywords(cleanMessage, categories, cities);

      // Persist fallback assistant message
      await prisma.aiMessage.create({
        data: {
          conversationId: conversation.id,
          sender: "ASSISTANT",
          messageText: fallbackReply,
          extractedSlotsJson: { fallback: true },
        },
      });

      await prisma.aiConversation.update({
        where: { id: conversation.id },
        data: { updatedAt: new Date() },
      });

      return {
        sessionId: conversation.sessionId,
        reply: fallbackReply,
        slots: {},
        events: matchingEvents,
        source: "FALLBACK" as const,
        degraded: true,
      };
    }
  }

  private async searchEventsBySlots(slots: NlpChatSlots) {
    const where: Prisma.EventWhereInput = {
      status: "PUBLISHED",
    };

    if (slots.category) {
      where.category = { slug: slots.category };
    }
    if (slots.city) {
      where.venue = { city: { contains: slots.city } };
    }
    if (slots.format) {
      where.format = slots.format;
    }
    if (slots.dateFrom) {
      where.startAt = { gte: new Date(slots.dateFrom) };
    }
    if (slots.dateTo) {
      where.startAt = { ...(where.startAt as object), lte: new Date(slots.dateTo) };
    }
    if (typeof slots.maxBudget === "number") {
      where.ticketTypes = {
        some: {
          price: { lte: new Prisma.Decimal(slots.maxBudget) },
        },
      };
    }

    const events = await prisma.event.findMany({
      where,
      take: 5,
      orderBy: [{ startAt: "asc" }, { id: "asc" }],
      include: {
        category: { select: { id: true, name: true, slug: true } },
        venue: { select: { id: true, name: true, city: true } },
        ticketTypes: { select: { price: true } },
      },
    });

    return events.map(presentEventCard);
  }

  private async searchEventsByKeywords(
    message: string,
    categories: string[],
    cities: string[]
  ) {
    const tokens = message
      .toLowerCase()
      .split(/\s+/)
      .map((t) => t.replace(/[^\w\u0600-\u06FF]/g, ""))
      .filter((t) => t.length > 2);

    const matchedCategory = categories.find((c) => tokens.includes(c.toLowerCase()));
    const matchedCity = cities.find((c) => tokens.includes(c.toLowerCase()));

    const where: Prisma.EventWhereInput = {
      status: "PUBLISHED",
    };

    const orClauses: Prisma.EventWhereInput[] = [];

    if (matchedCategory) {
      orClauses.push({ category: { slug: matchedCategory } });
    }
    if (matchedCity) {
      orClauses.push({ venue: { city: { contains: matchedCity } } });
    }

    for (const token of tokens.slice(0, 3)) {
      orClauses.push({ title: { contains: token } });
      orClauses.push({ description: { contains: token } });
    }

    if (orClauses.length > 0) {
      where.OR = orClauses;
    }

    const events = await prisma.event.findMany({
      where,
      take: 5,
      orderBy: [{ startAt: "asc" }, { id: "asc" }],
      include: {
        category: { select: { id: true, name: true, slug: true } },
        venue: { select: { id: true, name: true, city: true } },
        ticketTypes: { select: { price: true } },
      },
    });

    return events.map(presentEventCard);
  }

  // ===========================================================================
  // Conversation Management
  // ===========================================================================

  public async listConversations(customerId: number, query: ConversationsQuery) {
    const { page, limit } = query;
    const skip = (page - 1) * limit;

    const [items, total] = await Promise.all([
      prisma.aiConversation.findMany({
        where: { customerId },
        skip,
        take: limit,
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        include: {
          _count: { select: { messages: true } },
        },
      }),
      prisma.aiConversation.count({ where: { customerId } }),
    ]);

    return {
      items: items.map((c) => ({
        id: c.id,
        sessionId: c.sessionId,
        status: c.status,
        messageCount: c._count.messages,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  public async getConversation(customerId: number, idOrSession: string) {
    const isNumeric = /^\d+$/.test(idOrSession);
    const conversation = await prisma.aiConversation.findFirst({
      where: isNumeric
        ? { id: Number(idOrSession), customerId }
        : { sessionId: idOrSession, customerId },
      include: {
        messages: {
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        },
      },
    });

    if (!conversation) {
      throw new AppError(404, "NOT_FOUND", "Conversation not found");
    }

    return {
      id: conversation.id,
      sessionId: conversation.sessionId,
      status: conversation.status,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      messages: conversation.messages.map((m) => ({
        id: m.id,
        sender: m.sender,
        messageText: m.messageText,
        extractedSlotsJson: m.extractedSlotsJson,
        createdAt: m.createdAt,
      })),
    };
  }

  public async closeConversation(customerId: number, idOrSession: string) {
    const isNumeric = /^\d+$/.test(idOrSession);
    const conversation = await prisma.aiConversation.findFirst({
      where: isNumeric
        ? { id: Number(idOrSession), customerId }
        : { sessionId: idOrSession, customerId },
    });

    if (!conversation) {
      throw new AppError(404, "NOT_FOUND", "Conversation not found");
    }

    const updated = await prisma.aiConversation.update({
      where: { id: conversation.id },
      data: { status: "CLOSED" },
    });

    return {
      id: updated.id,
      sessionId: updated.sessionId,
      status: updated.status,
      updatedAt: updated.updatedAt,
    };
  }

  public async deleteConversation(customerId: number, idOrSession: string) {
    const isNumeric = /^\d+$/.test(idOrSession);
    const conversation = await prisma.aiConversation.findFirst({
      where: isNumeric
        ? { id: Number(idOrSession), customerId }
        : { sessionId: idOrSession, customerId },
    });

    if (!conversation) {
      throw new AppError(404, "NOT_FOUND", "Conversation not found");
    }

    await prisma.aiConversation.delete({
      where: { id: conversation.id },
    });

    return { success: true };
  }

  // ===========================================================================
  // 2. Hybrid Personalized Recommendations
  // ===========================================================================

  public async getRecommendations(customerId: number, limit: number, stubMode?: string) {
    // 1. Cache check: If user got recommendations in the last 10 minutes, return them
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
    const cachedRecommendations = await prisma.aiRecommendation.findMany({
      where: {
        customerId,
        source: "HYBRID_V1",
        createdAt: { gte: tenMinutesAgo },
      },
      orderBy: [{ score: "desc" }, { id: "desc" }],
      take: limit,
      include: {
        event: {
          include: {
            category: { select: { id: true, name: true, slug: true } },
            venue: { select: { id: true, name: true, city: true } },
            ticketTypes: { select: { price: true } },
          },
        },
      },
    });

    if (cachedRecommendations.length > 0) {
      return {
        events: cachedRecommendations.map((r) => ({
          ...presentEventCard(r.event),
          score: Number(r.score),
          reasons: r.reasonsJson,
        })),
        source: "HYBRID_V1" as const,
      };
    }

    // 2. Build history features from customer's bookings, favorites and reviews
    const [bookings, favorites, reviews] = await Promise.all([
      prisma.booking.findMany({
        where: { customerId, status: { not: "CANCELLED" } },
        select: { eventId: true },
      }),
      prisma.favorite.findMany({
        where: { customerId },
        select: { eventId: true },
      }),
      prisma.review.findMany({
        where: { authorId: customerId, eventId: { not: null } },
        select: { eventId: true, ratingOverall: true },
      }),
    ]);

    const bookedEventIds = Array.from(new Set(bookings.map((b) => b.eventId)));
    const favoriteEventIds = favorites.map((f) => f.eventId);
    const ratedEvents = reviews
      .filter((r) => r.eventId !== null)
      .map((r) => ({ eventId: r.eventId!, rating: r.ratingOverall }));

    // Extract category and city frequencies
    const interactedIds = Array.from(new Set([...bookedEventIds, ...favoriteEventIds]));
    const interactedEvents = await prisma.event.findMany({
      where: { id: { in: interactedIds.length > 0 ? interactedIds : [-1] } },
      include: { category: true, venue: true },
    });

    const categoryCounts: Record<string, number> = {};
    const cityCounts: Record<string, number> = {};

    for (const ev of interactedEvents) {
      if (ev.category?.slug) {
        categoryCounts[ev.category.slug] = (categoryCounts[ev.category.slug] || 0) + 1;
      }
      const city = ev.venue?.city;
      if (city) {
        cityCounts[city] = (cityCounts[city] || 0) + 1;
      }
    }

    // 3. Build candidate events (publicly visible, upcoming, not already booked by user, max 100)
    const candidates = await prisma.event.findMany({
      where: {
        status: "PUBLISHED",
        startAt: { gte: new Date() },
        id: { notIn: bookedEventIds.length > 0 ? bookedEventIds : [-1] },
      },
      orderBy: [{ startAt: "asc" }, { id: "asc" }],
      take: 100,
      include: {
        category: { select: { id: true, name: true, slug: true } },
        venue: { select: { id: true, name: true, city: true } },
        ticketTypes: { select: { price: true } },
        analytics: true,
        reviews: { select: { ratingOverall: true } },
      },
    });

    if (candidates.length === 0) {
      return { events: [], source: "HYBRID_V1" as const };
    }

    const candidateMap = new Map(candidates.map((c) => [c.id, c]));

    const candidatePayloads: RecommendCandidate[] = candidates.map((c) => {
      const prices = c.ticketTypes.map((t) => Number(t.price));
      const minPrice = prices.length > 0 ? Math.min(...prices) : 0;
      const ratings = c.reviews.map((r) => r.ratingOverall);
      const ratingAverage =
        ratings.length > 0
          ? Number((ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(2))
          : null;

      return {
        eventId: c.id,
        categorySlug: c.category.slug,
        city: c.venue?.city || "Cairo",
        startAt: c.startAt.toISOString(),
        minPrice,
        popularity: {
          bookings: c.analytics?.bookingsCount ?? 0,
          views: c.analytics?.viewsCount ?? 0,
          ratingAverage,
          reviewsCount: ratings.length,
        },
      };
    });

    // 4. Try calling AI service
    try {
      const aiRes = await aiClient.postRecommendHybrid(
        {
          customerId,
          history: {
            categoryCounts,
            cityCounts,
            favoriteEventIds,
            ratedEvents,
            bookedEventIds,
          },
          candidates: candidatePayloads,
          limit,
        },
        stubMode
      );

      // Golden Rule: Drop items not in candidate set, clamp scores
      const validItems = aiRes.items
        .filter((item) => candidateMap.has(item.eventId))
        .map((item) => ({
          eventId: item.eventId,
          score: Math.max(0, Math.min(1, item.score)),
          reasons: item.reasons,
        }));

      // Replace existing HYBRID_V1 recommendations in a single transaction
      await prisma.$transaction([
        prisma.aiRecommendation.deleteMany({
          where: { customerId, source: "HYBRID_V1" },
        }),
        prisma.aiRecommendation.createMany({
          data: validItems.map((item) => ({
            customerId,
            eventId: item.eventId,
            score: new Prisma.Decimal(item.score.toFixed(4)),
            reasonsJson: item.reasons as Prisma.InputJsonValue,
            source: "HYBRID_V1",
          })),
        }),
      ]);

      const events = validItems.slice(0, limit).map((item) => {
        const ev = candidateMap.get(item.eventId)!;
        return {
          ...presentEventCard(ev),
          score: item.score,
          reasons: item.reasons,
        };
      });

      return { events, source: "HYBRID_V1" as const };
    } catch (_err) {
      // Fallback: popularity (bookings_count then views_count) + matching category/city
      aiClient.recordFallback();

      const sortedCandidates = [...candidates].sort((a, b) => {
        const aBookings = a.analytics?.bookingsCount ?? 0;
        const bBookings = b.analytics?.bookingsCount ?? 0;
        if (bBookings !== aBookings) return bBookings - aBookings;

        const aViews = a.analytics?.viewsCount ?? 0;
        const bViews = b.analytics?.viewsCount ?? 0;
        return bViews - aViews;
      });

      const events = sortedCandidates.slice(0, limit).map((ev) => ({
        ...presentEventCard(ev),
        score: 0.5,
        reasons: [{ code: "POPULAR_FALLBACK", weight: 0.5 }],
      }));

      // Fallback is NOT persisted
      return { events, source: "FALLBACK" as const };
    }
  }

  // ===========================================================================
  // 3. Logistics Planner
  // ===========================================================================

  public async suggestLogistics(organizerId: number, input: LogisticsSuggestInput, stubMode?: string) {
    // 1. Verify event ownership
    const event = await prisma.event.findUnique({
      where: { id: input.eventId },
      include: {
        category: true,
        venue: true,
        ticketTypes: true,
      },
    });

    if (!event || event.organizerId !== organizerId) {
      throw new AppError(404, "NOT_FOUND", "Event not found");
    }

    // 2. Fetch service taxonomy
    const services = await prisma.service.findMany({
      include: { category: true },
    });
    const serviceMap = new Map(services.map((s) => [s.id, s]));

    const serviceTaxonomy: LogisticsServiceItem[] = services.map((s) => ({
      id: s.id,
      name: s.name,
      categoryName: s.category.name,
    }));

    const capacity =
      event.capacity ||
      event.ticketTypes.reduce((acc, t) => acc + t.capacity, 0) ||
      100;

    const durationHours = Math.max(
      1,
      Number(((event.endAt.getTime() - event.startAt.getTime()) / (1000 * 60 * 60)).toFixed(1))
    );

    const eventPayload = {
      category: event.category.name,
      format: event.format,
      capacity,
      durationHours,
      city: event.venue?.city || "Cairo",
      venueCapacity: event.venue?.capacity ?? undefined,
    };

    // 3. Try calling AI service with fallback
    try {
      const aiRes = await aiClient.postLogisticsSuggest(
        {
          event: eventPayload,
          estimatedBudget: input.estimatedBudget,
          services: serviceTaxonomy,
        },
        stubMode
      );

      // Golden Rule: Drop unknown serviceIds, clamp quantity 0..1000, cost >= 0
      const validSuggestions = aiRes.suggestions
        .filter((s) => serviceMap.has(s.serviceId))
        .map((s) => {
          const sRecord = serviceMap.get(s.serviceId)!;
          return {
            serviceId: s.serviceId,
            serviceName: sRecord.name,
            categoryName: sRecord.category.name,
            priority: s.priority,
            quantity: Math.max(0, Math.min(1000, Math.floor(s.quantity))),
            estimatedCost: s.estimatedCost ? Math.max(0, s.estimatedCost) : undefined,
            rationale: stripHtml(s.rationale),
          };
        });

      const estimatedTotal =
        aiRes.estimatedTotal ??
        validSuggestions.reduce((acc, s) => acc + (s.estimatedCost || 0), 0);

      // Nothing is persisted and no RFQ is created
      return {
        suggestions: validSuggestions,
        estimatedTotal,
        source: "AI" as const,
      };
    } catch (_err) {
      aiClient.recordFallback();

      const fallbackRes = suggestLogisticsFallback({
        event: eventPayload,
        estimatedBudget: input.estimatedBudget,
        services: serviceTaxonomy,
      });

      const suggestions = fallbackRes.suggestions.map((s) => {
        const sRecord = serviceMap.get(s.serviceId)!;
        return {
          serviceId: s.serviceId,
          serviceName: sRecord.name,
          categoryName: sRecord.category.name,
          priority: s.priority,
          quantity: s.quantity,
          estimatedCost: s.estimatedCost,
          rationale: s.rationale,
        };
      });

      return {
        suggestions,
        estimatedTotal: fallbackRes.estimatedTotal,
        source: "FALLBACK" as const,
      };
    }
  }

  // ===========================================================================
  // 4. RFQ Vendor Matching
  // ===========================================================================

  public async matchVendorsForRfq(organizerId: number, rfqId: number, stubMode?: string) {
    // 1. Verify RFQ ownership and OPEN status
    const rfq = await prisma.serviceRequest.findUnique({
      where: { id: rfqId },
      include: {
        event: { include: { venue: true } },
        service: true,
      },
    });

    if (!rfq || rfq.organizerId !== organizerId) {
      throw new AppError(404, "NOT_FOUND", "RFQ not found");
    }

    if (rfq.status !== "OPEN") {
      throw new AppError(409, "CONFLICT", "RFQ must be OPEN to get vendor matches");
    }

    // 2. Candidates are ONLY VERIFIED companies with RFQ's service in catalog
    const candidateServices = await prisma.companyService.findMany({
      where: {
        serviceId: rfq.serviceId,
        company: { verificationStatus: "VERIFIED" },
      },
      include: {
        company: true,
      },
    });

    if (candidateServices.length === 0) {
      return { matches: [], source: "AI" as const };
    }

    const candidateMap = new Map(candidateServices.map((cs) => [cs.companyId, cs]));

    // Build features for candidate vendors
    const vendorCandidates: RfqVendorCandidate[] = await Promise.all(
      candidateServices.map(async (cs) => {
        const comp = cs.company;

        // Check busy on date: ACCEPTED or IN_PROGRESS order within 1 day of executionDate
        const executionDate = rfq.executionDate;
        const oneDayMs = 24 * 60 * 60 * 1000;
        const dateMin = new Date(executionDate.getTime() - oneDayMs);
        const dateMax = new Date(executionDate.getTime() + oneDayMs);

        const busyOrders = await prisma.serviceOrder.count({
          where: {
            status: { in: ["ACCEPTED", "IN_PROGRESS"] },
            contract: {
              quotation: {
                companyId: comp.userId,
                request: {
                  executionDate: { gte: dateMin, lte: dateMax },
                },
              },
            },
          },
        });

        // Reviews and rating
        const reviews = await prisma.review.findMany({
          where: { companyId: comp.userId },
          select: { ratingOverall: true },
        });

        const completedOrders = await prisma.serviceOrder.count({
          where: {
            status: "COMPLETED",
            contract: {
              quotation: {
                companyId: comp.userId,
              },
            },
          },
        });

        const ratings = reviews.map((r) => r.ratingOverall);
        const ratingAverage =
          ratings.length > 0
            ? Number((ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(2))
            : null;

        const pricing = cs.pricingReference ? Number(cs.pricingReference) : undefined;
        const validPricing = pricing && !isNaN(pricing) ? pricing : undefined;

        return {
          companyId: comp.userId,
          servicesMatch: true,
          city: comp.location,
          busyOnDate: busyOrders > 0,
          ratingAverage,
          reviewsCount: ratings.length,
          completedOrders,
          pricingReference: validPricing,
        };
      })
    );

    const rfqPayload = {
      serviceId: rfq.serviceId,
      city: rfq.event.venue?.city || "Cairo",
      executionDate: rfq.executionDate.toISOString(),
      estimatedBudget: rfq.estimatedBudget ? Number(rfq.estimatedBudget) : undefined,
    };

    // 3. Try calling AI service with fallback
    try {
      const aiRes = await aiClient.postRfqMatch(
        {
          rfq: rfqPayload,
          vendors: vendorCandidates,
        },
        stubMode
      );

      // Golden Rule: Candidate set enforcement — drop any vendor not in candidate set!
      const validMatches = aiRes.matches
        .filter((m) => candidateMap.has(m.companyId))
        .map((m) => {
          const cs = candidateMap.get(m.companyId)!;
          return {
            companyId: m.companyId,
            companyName: cs.company.companyName,
            contactPerson: cs.company.contactPerson,
            location: cs.company.location,
            score: Math.max(0, Math.min(100, Number(m.score.toFixed(1)))),
            breakdown: m.breakdown,
          };
        });

      return {
        matches: validMatches,
        source: "AI" as const,
      };
    } catch (_err) {
      aiClient.recordFallback();

      const scored = vendorCandidates.map((v) => scoreVendorMatch(rfqPayload, v));
      scored.sort((a, b) => b.score - a.score);

      const matches = scored.map((m) => {
        const cs = candidateMap.get(m.companyId)!;
        return {
          companyId: m.companyId,
          companyName: cs.company.companyName,
          contactPerson: cs.company.contactPerson,
          location: cs.company.location,
          score: m.score,
          breakdown: m.breakdown,
        };
      });

      return {
        matches,
        source: "FALLBACK" as const,
      };
    }
  }
}

export const aiService = new AiService();
