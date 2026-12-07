import type { Prisma } from "../../generated/prisma/client.js";

export function presentEventCard(e: {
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
