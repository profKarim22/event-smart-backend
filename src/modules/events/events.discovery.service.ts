import { prisma } from "../../lib/prisma.js";
import { toSkipTake, type PageMeta } from "../../common/pagination.js";
import { roleHasPermission } from "../../common/middleware/rbac.js";
import type { AuthenticatedUser } from "../../common/middleware/authenticate.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { env } from "../../config/env.js";
import { searchExternalWithIsolation } from "./external/externalSearch.js";
import { PUBLIC_LIST_STATUSES, PUBLIC_DETAIL_STATUSES } from "./events.stateMachine.js";
import type { PublicEventsQuery } from "./events.schemas.js";
import {
  eventDetailSelect,
  listEventSelect,
  notFound,
  presentDetail,
  presentList,
} from "./events.presenters.js";

export class EventsDiscoveryService {
  async listPublic(query: PublicEventsQuery) {
    const searchText = query.search || query.q;

    const where: Prisma.EventWhereInput = {
      status: { in: [...PUBLIC_LIST_STATUSES] },
      ...(query.category && { category: { slug: query.category } }),
      ...(query.city && { venue: { city: query.city } }),
      ...(query.format && { format: query.format }),
      // Date range = overlap: the event is (partly) within [dateFrom, dateTo].
      ...(query.dateFrom && { endAt: { gte: query.dateFrom } }),
      ...(query.dateTo && { startAt: { lte: query.dateTo } }),
      ...(searchText && {
        OR: [{ title: { contains: searchText } }, { description: { contains: searchText } }],
      }),
      ...(query.minPrice !== undefined || query.maxPrice !== undefined
        ? {
            ticketTypes: {
              some: {
                price: {
                  ...(query.minPrice !== undefined && { gte: query.minPrice }),
                  ...(query.maxPrice !== undefined && { lte: query.maxPrice }),
                },
              },
            },
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      prisma.event.findMany({
        where,
        select: listEventSelect,
        orderBy: [{ startAt: "asc" }, { id: "asc" }],
        ...toSkipTake(query),
      }),
      prisma.event.count({ where }),
    ]);

    const externalEnabled =
      process.env.EXTERNAL_SEARCH_ENABLED !== undefined
        ? process.env.EXTERNAL_SEARCH_ENABLED.toLowerCase() === "true" ||
          process.env.EXTERNAL_SEARCH_ENABLED === "1"
        : env.EXTERNAL_SEARCH_ENABLED;
    const minResults = process.env.EXTERNAL_SEARCH_MIN_RESULTS
      ? Number(process.env.EXTERNAL_SEARCH_MIN_RESULTS)
      : env.EXTERNAL_SEARCH_MIN_RESULTS;
    const timeoutMs = process.env.EXTERNAL_SEARCH_TIMEOUT_MS
      ? Number(process.env.EXTERNAL_SEARCH_TIMEOUT_MS)
      : env.EXTERNAL_SEARCH_TIMEOUT_MS;

    const meta: PageMeta = { page: query.page, limit: query.limit, total };
    if (externalEnabled && searchText && total < minResults) {
      const externalResults = await searchExternalWithIsolation(
        { q: searchText, city: query.city, category: query.category },
        timeoutMs
      );
      if (externalResults.length > 0) {
        meta.externalResults = externalResults;
      }
    }

    return { items: rows.map(presentList), meta };
  }

  /**
   * Public for PUBLISHED/ACTIVE/COMPLETED. Other statuses are visible only to the owning organizer
   * or a user with `events.approve` (admin); everyone else gets 404.
   */
  async getById(id: number, viewer?: AuthenticatedUser) {
    const event = await prisma.event.findUnique({ where: { id }, select: eventDetailSelect });
    if (!event) throw notFound();

    if (!PUBLIC_DETAIL_STATUSES.includes(event.status)) {
      const isOwner = viewer?.id === event.organizerId;
      const isReviewer = viewer ? await roleHasPermission(viewer.role, "events.approve") : false;
      if (!isOwner && !isReviewer) throw notFound();
    }

    const detail = presentDetail(event);

    // Rating summary (Part A)
    const reviewStats = await prisma.review.aggregate({
      where: { eventId: id },
      _avg: { ratingOverall: true },
      _count: { id: true },
    });
    const ratingAverage =
      reviewStats._avg.ratingOverall != null
        ? Number(reviewStats._avg.ratingOverall.toFixed(1))
        : null;
    const reviewsCount = reviewStats._count.id;

    // Optional isFavorite (Part B): for authenticated attendee only
    let isFavorite: boolean | undefined = undefined;
    if (viewer && viewer.role === "ATTENDEE") {
      const fav = await prisma.favorite.findUnique({
        where: {
          customerId_eventId: { customerId: viewer.id, eventId: id },
        },
      });
      isFavorite = fav !== null;
    }

    // Atomic views_count increment (Part C):
    // public view of GET /events/:id (only events in PUBLISHED or ACTIVE, and not when the viewer is owner or admin)
    const isPublicStatus = ["PUBLISHED", "ACTIVE"].includes(event.status);
    const isOwnerOrAdmin = viewer && (viewer.id === event.organizerId || viewer.role === "ADMIN");
    if (isPublicStatus && !isOwnerOrAdmin) {
      prisma.eventAnalytics
        .upsert({
          where: { eventId: id },
          create: { eventId: id, viewsCount: 1 },
          update: { viewsCount: { increment: 1 } },
        })
        .catch(async (err) => {
          if (err.code === "P2002") {
            await prisma.eventAnalytics
              .update({
                where: { eventId: id },
                data: { viewsCount: { increment: 1 } },
              })
              .catch(() => {});
          } else {
            console.error(`[Analytics] Failed to increment views_count for event ${id}:`, err);
          }
        });
    }

    const shareUrl = PUBLIC_DETAIL_STATUSES.includes(event.status)
      ? new URL(
          `events/${event.id}`,
          `${(process.env.FRONTEND_URL || env.FRONTEND_URL).replace(/\/+$/, "")}/`
        ).toString()
      : undefined;

    return {
      ...detail,
      ratingAverage,
      reviewsCount,
      ...(isFavorite !== undefined && { isFavorite }),
      ...(shareUrl !== undefined && { shareUrl }),
    };
  }
}

export const eventsDiscoveryService = new EventsDiscoveryService();
