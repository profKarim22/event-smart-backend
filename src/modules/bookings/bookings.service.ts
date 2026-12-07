import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { toSkipTake, type PageMeta } from "../../common/pagination.js";
import { env } from "../../config/env.js";
import { Prisma } from "../../generated/prisma/client.js";
import { signQrToken, generateQrDataUrl } from "../../lib/qr.js";
import { releaseExpiredBookings } from "./bookings.sweeper.js";
import type {
  CreateBookingInput,
  ListBookingsQuery,
  ListTicketsQuery,
} from "./bookings.schemas.js";

export function presentBooking(b: any) {
  return {
    id: b.id,
    customerId: b.customerId,
    eventId: b.eventId,
    totalAmount: Number(b.totalAmount),
    status: b.status,
    expiresAt: b.expiresAt,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
    event: b.event
      ? {
          id: b.event.id,
          title: b.event.title,
          startAt: b.event.startAt,
          endAt: b.event.endAt,
          format: b.event.format,
        }
      : undefined,
    items: b.items?.map((i: any) => ({
      id: i.id,
      ticketTypeId: i.ticketTypeId,
      quantity: i.quantity,
      unitPrice: Number(i.unitPrice),
      ticketTypeName: i.ticketType?.name,
    })),
    payments: b.payments?.map((p: any) => ({
      id: p.id,
      amount: Number(p.amount),
      provider: p.provider,
      providerReference: p.providerReference,
      status: p.status,
      paidAt: p.paidAt,
      createdAt: p.createdAt,
    })),
    tickets: b.tickets?.map((t: any) => ({
      id: t.id,
      ticketCode: t.ticketCode,
      status: t.status,
      ticketTypeId: t.ticketTypeId,
    })),
  };
}

export class BookingsService {
  /**
   * Creates a booking and atomically reserves inventory via conditional updates.
   * If any ticket type lacks available quantity, rolls back and returns 409 SOLD_OUT.
   */
  async createBooking(customerId: number, input: CreateBookingInput) {
    // 1. Refresh expired stock for this event first
    await releaseExpiredBookings(input.eventId);

    // 2. Validate customer profile
    const customer = await prisma.customer.findUnique({ where: { userId: customerId } });
    if (!customer) {
      throw new AppError(
        403,
        "CUSTOMER_PROFILE_REQUIRED",
        "Only customer/attendee accounts can create bookings"
      );
    }

    // 3. Validate event
    const event = await prisma.event.findUnique({
      where: { id: input.eventId },
      include: { ticketTypes: true },
    });
    if (!event) {
      throw new AppError(404, "EVENT_NOT_FOUND", "Event not found");
    }

    if (event.status !== "PUBLISHED" && event.status !== "ACTIVE") {
      throw new AppError(
        400,
        "EVENT_NOT_BOOKABLE",
        "Tickets can only be booked for published or active events"
      );
    }

    if (event.endAt <= new Date()) {
      throw new AppError(
        400,
        "EVENT_ENDED",
        "Cannot book tickets for an event that has already ended"
      );
    }

    // 4. Validate that all ticket types belong to this event
    const ticketTypeMap = new Map<number, (typeof event.ticketTypes)[0]>();
    for (const tt of event.ticketTypes) {
      ticketTypeMap.set(tt.id, tt);
    }

    for (const item of input.items) {
      const tt = ticketTypeMap.get(item.ticketTypeId);
      if (!tt) {
        throw new AppError(
          400,
          "INVALID_TICKET_TYPE",
          `Ticket type ${item.ticketTypeId} does not belong to event ${input.eventId}`
        );
      }
    }

    // 5. Compute server-side total amount (snapshot unit prices)
    let totalAmount = new Prisma.Decimal(0);
    for (const item of input.items) {
      const tt = ticketTypeMap.get(item.ticketTypeId)!;
      const subtotal = tt.price.mul(item.quantity);
      totalAmount = totalAmount.add(subtotal);
    }

    // 6. Atomically reserve inventory inside a single transaction
    return prisma.$transaction(async (tx) => {
      for (const item of input.items) {
        const res = await tx.ticketType.updateMany({
          where: {
            id: item.ticketTypeId,
            availableQuantity: { gte: item.quantity },
          },
          data: {
            availableQuantity: { decrement: item.quantity },
          },
        });

        if (res.count !== 1) {
          const tt = ticketTypeMap.get(item.ticketTypeId)!;
          throw new AppError(
            409,
            "SOLD_OUT",
            `Ticket type "${tt.name}" is sold out or does not have enough tickets available`
          );
        }
      }

      const expiresAt = new Date(Date.now() + env.BOOKING_HOLD_MINUTES * 60 * 1000);

      const booking = await tx.booking.create({
        data: {
          customerId,
          eventId: input.eventId,
          totalAmount,
          status: "PENDING",
          expiresAt,
          items: {
            create: input.items.map((i) => ({
              ticketTypeId: i.ticketTypeId,
              quantity: i.quantity,
              unitPrice: ticketTypeMap.get(i.ticketTypeId)!.price,
            })),
          },
        },
        include: {
          items: {
            include: {
              ticketType: { select: { id: true, name: true, price: true, cancellable: true } },
            },
          },
          event: {
            select: { id: true, title: true, startAt: true, endAt: true, format: true },
          },
        },
      });

      return presentBooking(booking);
    });
  }

  async listOwn(customerId: number, query: ListBookingsQuery) {
    const where: Prisma.BookingWhereInput = {
      customerId,
      ...(query.status && { status: query.status }),
    };

    const [rows, total] = await Promise.all([
      prisma.booking.findMany({
        where,
        include: {
          items: {
            include: {
              ticketType: { select: { id: true, name: true, price: true, cancellable: true } },
            },
          },
          event: {
            select: { id: true, title: true, startAt: true, endAt: true, format: true },
          },
          payments: {
            select: { id: true, amount: true, provider: true, status: true, paidAt: true },
          },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        ...toSkipTake(query),
      }),
      prisma.booking.count({ where }),
    ]);

    const meta: PageMeta = { page: query.page, limit: query.limit, total };
    return { items: rows.map(presentBooking), meta };
  }

  async getById(customerId: number, id: number) {
    const booking = await prisma.booking.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            ticketType: { select: { id: true, name: true, price: true, cancellable: true } },
          },
        },
        event: {
          select: { id: true, title: true, startAt: true, endAt: true, format: true },
        },
        payments: true,
        tickets: {
          include: {
            qrTicket: true,
          },
        },
      },
    });

    if (!booking || booking.customerId !== customerId) {
      throw new AppError(404, "BOOKING_NOT_FOUND", "Booking not found");
    }

    return presentBooking(booking);
  }

  /**
   * List tickets owned by the current customer.
   */
  async listMyTickets(customerId: number, query: ListTicketsQuery) {
    const where: Prisma.TicketWhereInput = {
      booking: { customerId },
      ...(query.status && { status: query.status }),
    };

    const [rows, total] = await Promise.all([
      prisma.ticket.findMany({
        where,
        include: {
          booking: {
            select: {
              id: true,
              event: {
                select: { id: true, title: true, startAt: true, endAt: true },
              },
            },
          },
          ticketType: {
            select: { id: true, name: true, price: true },
          },
        },
        orderBy: [{ id: "desc" }],
        ...toSkipTake(query),
      }),
      prisma.ticket.count({ where }),
    ]);

    const items = rows.map((t) => ({
      id: t.id,
      bookingId: t.bookingId,
      ticketCode: t.ticketCode,
      status: t.status,
      eventTitle: t.booking.event.title,
      eventStartAt: t.booking.event.startAt,
      ticketTypeName: t.ticketType.name,
      price: Number(t.ticketType.price),
    }));

    const meta: PageMeta = { page: query.page, limit: query.limit, total };
    return { items, meta };
  }

  /**
   * Get ticket QR code data URL. Only owner can view, only for CONFIRMED tickets.
   */
  async getTicketQr(customerId: number, ticketId: number) {
    const ticket = await prisma.ticket.findUnique({
      where: { id: ticketId },
      include: {
        booking: true,
        qrTicket: true,
      },
    });

    if (!ticket || ticket.booking.customerId !== customerId) {
      throw new AppError(404, "TICKET_NOT_FOUND", "Ticket not found");
    }

    if (ticket.status !== "CONFIRMED") {
      throw new AppError(
        400,
        "TICKET_NOT_CONFIRMED",
        "QR code is only available for confirmed tickets"
      );
    }

    let token = ticket.qrTicket?.token;
    if (!token) {
      token = signQrToken({
        tid: ticket.id,
        eid: ticket.booking.eventId,
        code: ticket.ticketCode,
      });
      await prisma.qrTicket.create({
        data: {
          ticketId: ticket.id,
          token,
        },
      });
    }

    const qrImageDataUrl = await generateQrDataUrl(token);

    return {
      ticketCode: ticket.ticketCode,
      token,
      qrImageDataUrl,
    };
  }
}

export const bookingsService = new BookingsService();
