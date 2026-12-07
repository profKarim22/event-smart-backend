import { prisma } from "../../lib/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { aiClient } from "./aiClient.js";
import type { RecommendCandidate } from "./ai.contract.js";
import { presentEventCard } from "./ai.presenters.js";

export class AiRecommendationsService {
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

}

export const aiRecommendationsService = new AiRecommendationsService();
