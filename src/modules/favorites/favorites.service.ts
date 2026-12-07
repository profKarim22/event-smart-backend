import { prisma } from "../../lib/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../common/errors.js";
import { toSkipTake, type PageMeta } from "../../common/pagination.js";
import type { ListFavoritesQuery } from "./favorites.schemas.js";

const PUBLIC_FAVORITE_STATUSES = ["PUBLISHED", "ACTIVE", "COMPLETED"];

export class FavoritesService {
  /**
   * Idempotent add to favorites.
   * Allowed only for publicly visible events (PUBLISHED, ACTIVE or COMPLETED); otherwise 404.
   */
  async addFavorite(customerId: number, eventId: number) {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, status: true },
    });

    if (!event || !PUBLIC_FAVORITE_STATUSES.includes(event.status)) {
      throw new AppError(404, "EVENT_NOT_FOUND", "Event not found");
    }

    // Upsert to handle concurrency and idempotency cleanly
    try {
      await prisma.favorite.upsert({
        where: {
          customerId_eventId: { customerId, eventId },
        },
        create: {
          customerId,
          eventId,
        },
        update: {},
      });
    } catch (err: unknown) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        // Concurrently inserted by another in-flight request: treat as success
        return { success: true, isFavorite: true };
      }
      throw err;
    }

    return { success: true, isFavorite: true };
  }

  /**
   * Idempotent remove from favorites.
   */
  async removeFavorite(customerId: number, eventId: number) {
    await prisma.favorite.deleteMany({
      where: { customerId, eventId },
    });

    return { success: true, isFavorite: false };
  }

  /**
   * List favorite events for attendee (paginated, newest first).
   */
  async listFavorites(customerId: number, query: ListFavoritesQuery) {
    const where = { customerId };

    const [rows, total] = await Promise.all([
      prisma.favorite.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { eventId: "desc" }],
        include: {
          event: {
            select: {
              id: true,
              title: true,
              startAt: true,
              coverImagePath: true,
              status: true,
              venue: { select: { city: true } },
              ticketTypes: {
                select: {
                  price: true,
                  capacity: true,
                  availableQuantity: true,
                },
              },
            },
          },
        },
        ...toSkipTake(query),
      }),
      prisma.favorite.count({ where }),
    ]);

    const items = rows.map((f) => {
      const e = f.event;
      let minPrice: number | null = null;
      let hasAvailableTickets = false;

      for (const t of e.ticketTypes) {
        const p = Number(t.price);
        if (minPrice === null || p < minPrice) {
          minPrice = p;
        }
        if (t.availableQuantity > 0) {
          hasAvailableTickets = true;
        }
      }

      const isAvailable =
        hasAvailableTickets && (e.status === "PUBLISHED" || e.status === "ACTIVE");

      return {
        eventId: e.id,
        title: e.title,
        startDate: e.startAt,
        venueCity: e.venue?.city ?? null,
        coverImage: e.coverImagePath,
        status: e.status,
        minTicketPrice: minPrice,
        isAvailable,
        createdAt: f.createdAt,
      };
    });

    const meta: PageMeta = { page: query.page, limit: query.limit, total };
    return { items, meta };
  }
}

export const favoritesService = new FavoritesService();
