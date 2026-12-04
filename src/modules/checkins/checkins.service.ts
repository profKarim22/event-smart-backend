import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { env } from "../../config/env.js";
import { verifyQrToken, type QrTokenPayload } from "../../lib/qr.js";
import { emitAttendanceUpdate } from "../../realtime/socket.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";
import { refreshEventAnalytics } from "../analytics/analytics.service.js";
import type { AuthenticatedUser } from "../../common/middleware/authenticate.js";
import type { VerifyCheckinInput, ListCheckinsQuery } from "./checkins.schemas.ts";
import { toSkipTake, type PageMeta } from "../../common/pagination.js";

function checkinFail(reason: string, message: string, extra?: Record<string, any>): AppError {
  return new AppError(400, reason, message, {
    valid: false,
    reason,
    ...extra,
  });
}

export interface VerifySuccessResult {
  valid: true;
  ticket: {
    id: number;
    ticketCode: string;
    ticketTypeName: string;
  };
  attendeeName: string;
  checkedInCount: number;
  capacity: number;
}

export interface AttendanceStats {
  checkedInCount: number;
  ticketsSold: number;
  capacity: number;
}

export class CheckinsService {
  /**
   * Verifies and checks in a ticket via signed QR token.
   * Atomic, replay-protected, real-time emitted.
   */
  async verifyTicket(
    user: AuthenticatedUser,
    input: VerifyCheckinInput
  ): Promise<VerifySuccessResult> {
    // 1. Verify token signature with shared lib
    let payload: QrTokenPayload;
    try {
      payload = verifyQrToken(input.token);
    } catch {
      throw checkinFail("FORGED", "Invalid or forged QR token signature");
    }

    // Load ticket, token, event, attendee
    const ticket = await prisma.ticket.findUnique({
      where: { id: payload.tid },
      include: {
        qrTicket: true,
        ticketType: true,
        booking: {
          include: {
            customer: {
              include: {
                user: {
                  select: { name: true, email: true },
                },
              },
            },
            event: {
              select: {
                id: true,
                title: true,
                organizerId: true,
                status: true,
                startAt: true,
                endAt: true,
                capacity: true,
              },
            },
          },
        },
        checkin: true,
      },
    });

    if (
      !ticket ||
      !ticket.qrTicket ||
      ticket.qrTicket.token !== input.token ||
      ticket.ticketCode !== payload.code
    ) {
      throw checkinFail("FORGED", "QR token does not match any issued ticket");
    }

    // Organizer ownership or admin authorization
    const event = ticket.booking.event;
    const isOwner = user.id === event.organizerId;
    const isAdmin = user.role === "ADMIN";

    if (!isOwner && !isAdmin) {
      throw new AppError(
        403,
        "NOT_YOUR_EVENT",
        "You are not authorized to check in tickets for this event",
        { valid: false, reason: "NOT_YOUR_EVENT" }
      );
    }

    // 2. Status checks in order
    // Ticket CANCELLED: reason CANCELLED
    if (ticket.status === "CANCELLED") {
      throw checkinFail("CANCELLED", "This ticket has been cancelled");
    }

    // Ticket already USED: reason ALREADY_USED
    if (ticket.status === "USED") {
      const firstCheckedInAt = ticket.checkin?.checkedInAt
        ? ticket.checkin.checkedInAt.toISOString()
        : new Date().toISOString();
      throw checkinFail(
        "ALREADY_USED",
        `Ticket was already used at ${firstCheckedInAt}`,
        { firstCheckedInAt }
      );
    }

    // Event COMPLETED/CANCELLED or past end_at: reason EXPIRED
    const now = new Date();
    if (event.status === "COMPLETED" || event.status === "CANCELLED" || event.endAt < now) {
      throw checkinFail("EXPIRED", "The event for this ticket has ended or expired");
    }

    // Event not PUBLISHED/ACTIVE, or more than CHECKIN_OPENS_BEFORE_MINUTES before start_at: reason NOT_OPEN_YET
    const checkinOpensAt = new Date(
      event.startAt.getTime() - env.CHECKIN_OPENS_BEFORE_MINUTES * 60000
    );
    if (
      (event.status !== "PUBLISHED" && event.status !== "ACTIVE") ||
      now < checkinOpensAt
    ) {
      throw checkinFail(
        "NOT_OPEN_YET",
        `Check-in has not opened yet. Check-in opens at ${checkinOpensAt.toISOString()}`
      );
    }

    // 3. Atomic marking in ONE transaction
    let checkinResult: {
      ticketId: number;
      checkedInCount: number;
    };

    try {
      checkinResult = await prisma.$transaction(async (tx) => {
        // Atomic conditional status update
        const updateRes = await tx.ticket.updateMany({
          where: {
            id: ticket.id,
            status: "CONFIRMED",
          },
          data: {
            status: "USED",
          },
        });

        if (updateRes.count !== 1) {
          const existingCheckin = await tx.checkin.findUnique({
            where: { ticketId: ticket.id },
          });
          const firstTime =
            existingCheckin?.checkedInAt?.toISOString() || new Date().toISOString();
          throw checkinFail("ALREADY_USED", `Ticket was already used at ${firstTime}`, {
            firstCheckedInAt: firstTime,
          });
        }

        // Create checkins row
        await tx.checkin.create({
          data: {
            ticketId: ticket.id,
            eventId: event.id,
            checkedInBy: user.id,
            gateNumber: input.gateNumber ?? null,
          },
        });

        const count = await tx.checkin.count({
          where: { eventId: event.id },
        });

        return {
          ticketId: ticket.id,
          checkedInCount: count,
        };
      });
    } catch (err: any) {
      // Map unique constraint violation on ticket_id to ALREADY_USED (never 500)
      if (err.code === "P2002" || err.message?.includes("Unique constraint failed")) {
        const existingCheckin = await prisma.checkin.findUnique({
          where: { ticketId: ticket.id },
        });
        const firstTime =
          existingCheckin?.checkedInAt?.toISOString() || new Date().toISOString();
        throw checkinFail("ALREADY_USED", `Ticket was already used at ${firstTime}`, {
          firstCheckedInAt: firstTime,
        });
      }
      throw err;
    }

    // 4. Real-time emit AFTER transaction commits
    emitAttendanceUpdate(event.id, {
      eventId: event.id,
      checkedInCount: checkinResult.checkedInCount,
      totalCapacity: event.capacity,
    });

    // Refresh analytics cache after successful check-in
    await refreshEventAnalytics(event.id).catch(() => {});

    // Notify attendee about successful check-in
    if (ticket.booking.customerId !== user.id) {
      await notificationsService
        .notify(ticket.booking.customerId, {
          type: NotificationType.CHECKIN_SUCCESSFUL,
          ...notificationTemplates.checkinSuccessful(event.title, ticket.ticketCode),
        })
        .catch(() => {});
    }

    return {
      valid: true,
      ticket: {
        id: ticket.id,
        ticketCode: ticket.ticketCode,
        ticketTypeName: ticket.ticketType.name,
      },
      attendeeName: ticket.booking.customer.user.name,
      checkedInCount: checkinResult.checkedInCount,
      capacity: event.capacity,
    };
  }

  /**
   * Returns attendance statistics for an event.
   * Only the event organizer or admin can access (404 otherwise).
   */
  async getAttendance(user: AuthenticatedUser, eventId: number): Promise<AttendanceStats> {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, organizerId: true, capacity: true },
    });

    if (!event || (event.organizerId !== user.id && user.role !== "ADMIN")) {
      throw new AppError(404, "NOT_FOUND", "Event not found");
    }

    const [checkedInCount, ticketsSold] = await Promise.all([
      prisma.checkin.count({ where: { eventId } }),
      prisma.ticket.count({
        where: {
          booking: { eventId },
          status: { in: ["CONFIRMED", "USED"] },
        },
      }),
    ]);

    return {
      checkedInCount,
      ticketsSold,
      capacity: event.capacity,
    };
  }

  /**
   * Lists checkins for an event (paginated, newest first).
   * Only the event organizer or admin can access (404 otherwise).
   */
  async listCheckins(
    user: AuthenticatedUser,
    eventId: number,
    query: ListCheckinsQuery
  ): Promise<{ items: any[]; meta: PageMeta }> {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, organizerId: true },
    });

    if (!event || (event.organizerId !== user.id && user.role !== "ADMIN")) {
      throw new AppError(404, "NOT_FOUND", "Event not found");
    }

    const [rows, total] = await Promise.all([
      prisma.checkin.findMany({
        where: { eventId },
        orderBy: [{ checkedInAt: "desc" }, { id: "desc" }],
        include: {
          ticket: {
            select: {
              id: true,
              ticketCode: true,
              ticketType: { select: { name: true } },
              booking: {
                select: {
                  customer: {
                    select: {
                      user: { select: { id: true, name: true, email: true } },
                    },
                  },
                },
              },
            },
          },
          checkedBy: {
            select: { id: true, name: true, email: true },
          },
        },
        ...toSkipTake(query),
      }),
      prisma.checkin.count({ where: { eventId } }),
    ]);

    const items = rows.map((r) => ({
      id: r.id,
      ticketId: r.ticketId,
      ticketCode: r.ticket.ticketCode,
      ticketTypeName: r.ticket.ticketType.name,
      attendeeName: r.ticket.booking.customer.user.name,
      attendeeEmail: r.ticket.booking.customer.user.email,
      gateNumber: r.gateNumber,
      checkedInAt: r.checkedInAt,
      checkedInBy: {
        id: r.checkedBy.id,
        name: r.checkedBy.name,
        email: r.checkedBy.email,
      },
    }));

    return {
      items,
      meta: { page: query.page, limit: query.limit, total },
    };
  }
}

export const checkinsService = new CheckinsService();
