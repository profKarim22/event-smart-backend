import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";

export class WaitingListService {
  /**
   * Join event waiting list when all ticket types are sold out.
   */
  async join(customerId: number, eventId: number) {
    const customer = await prisma.customer.findUnique({ where: { userId: customerId } });
    if (!customer) {
      throw new AppError(
        403,
        "CUSTOMER_PROFILE_REQUIRED",
        "Only attendee accounts can join waiting lists"
      );
    }

    const event = await prisma.event.findUnique({
      where: { id: eventId },
      include: { ticketTypes: true },
    });
    if (!event) {
      throw new AppError(404, "EVENT_NOT_FOUND", "Event not found");
    }

    if (event.status !== "PUBLISHED" && event.status !== "ACTIVE") {
      throw new AppError(
        400,
        "EVENT_NOT_ACTIVE",
        "Can only join waiting list for published or active events"
      );
    }

    if (event.endAt <= new Date()) {
      throw new AppError(
        400,
        "EVENT_ENDED",
        "Cannot join waiting list for an event that has already ended"
      );
    }

    if (event.ticketTypes.length === 0) {
      throw new AppError(400, "NO_TICKETS_CONFIGURED", "Event has no ticket types configured");
    }

    // Every ticket type must have availableQuantity = 0
    const availableTicketsCount = await prisma.ticketType.count({
      where: {
        eventId,
        availableQuantity: { gt: 0 },
      },
    });

    if (availableTicketsCount > 0) {
      throw new AppError(
        409,
        "TICKETS_STILL_AVAILABLE",
        "Cannot join waiting list while tickets are still available for purchase"
      );
    }

    const existing = await prisma.waitingListEntry.findUnique({
      where: {
        eventId_customerId: { eventId, customerId },
      },
    });

    if (existing && existing.status === "WAITING") {
      throw new AppError(
        409,
        "ALREADY_ON_WAITING_LIST",
        "You are already on the waiting list for this event"
      );
    }

    const entry = await prisma.waitingListEntry.upsert({
      where: { eventId_customerId: { eventId, customerId } },
      update: { status: "WAITING", createdAt: new Date() },
      create: { eventId, customerId, status: "WAITING" },
    });

    return {
      joined: true,
      entry: {
        id: entry.id,
        eventId: entry.eventId,
        status: entry.status,
        createdAt: entry.createdAt,
      },
    };
  }

  /**
   * Leave event waiting list.
   */
  async leave(customerId: number, eventId: number) {
    const existing = await prisma.waitingListEntry.findUnique({
      where: {
        eventId_customerId: { eventId, customerId },
      },
    });

    if (!existing || existing.status !== "WAITING") {
      return { left: false, message: "Not on active waiting list" };
    }

    await prisma.waitingListEntry.update({
      where: { eventId_customerId: { eventId, customerId } },
      data: { status: "CANCELLED" },
    });

    return { left: true };
  }
}

export const waitingListService = new WaitingListService();
