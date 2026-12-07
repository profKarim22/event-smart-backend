import crypto from "crypto";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { Prisma } from "../../generated/prisma/client.js";
import { aiClient } from "./aiClient.js";
import { stripHtmlLoose as stripHtml } from "../../common/sanitize.js";
import type { ChatInput, ConversationsQuery } from "./ai.schemas.js";
import type { NlpChatSlots, NlpChatMessage } from "./ai.contract.js";
import { presentEventCard } from "./ai.presenters.js";

export class AiChatService {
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

    const currentSlots: NlpChatSlots =
      (lastAssistantWithSlots?.extractedSlotsJson as NlpChatSlots) || {};

    // 4. Reference taxonomy
    const categories = (await prisma.eventCategory.findMany({ select: { slug: true } })).map(
      (c) => c.slug
    );
    const venues = await prisma.venue.findMany({ select: { city: true }, distinct: ["city"] });
    const cities = Array.from(
      new Set([
        "Cairo",
        "Alexandria",
        "Giza",
        "Mansoura",
        "Aswan",
        "Luxor",
        ...venues.map((v) => v.city),
      ])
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

  private async searchEventsByKeywords(message: string, categories: string[], cities: string[]) {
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
}

export const aiChatService = new AiChatService();
