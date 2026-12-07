import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import type {
  CreateScheduleInput,
  UpdateScheduleInput,
  CreateSponsorInput,
  UpdateSponsorInput,
  CreateTicketTypeInput,
  UpdateTicketTypeInput,
} from "./events.content.schemas.js";
import { notifyConfirmedAttendeesOfUpdate, prepareEventForWrite } from "./events.presenters.js";

export class EventsContentService {
  // ---------------------------------------------------------------------------
  // Schedules
  // ---------------------------------------------------------------------------

  async createSchedule(userId: number, eventId: number, input: CreateScheduleInput) {
    const event = await prepareEventForWrite(userId, eventId, "content");

    if (input.startAt < event.startAt || input.endAt > event.endAt) {
      throw new AppError(
        400,
        "SCHEDULE_OUTSIDE_EVENT_DATES",
        "Schedule session must fall within event startAt and endAt"
      );
    }

    const created = await prisma.eventSchedule.create({
      data: {
        eventId,
        title: input.title,
        startAt: input.startAt,
        endAt: input.endAt,
        locationRoom: input.locationRoom ?? null,
      },
    });

    if (event.status === "PUBLISHED") {
      await notifyConfirmedAttendeesOfUpdate(eventId, event.title, userId, ["schedule"]);
    }

    return created;
  }

  async updateSchedule(
    userId: number,
    eventId: number,
    scheduleId: number,
    input: UpdateScheduleInput
  ) {
    const event = await prepareEventForWrite(userId, eventId, "content");

    const existing = await prisma.eventSchedule.findFirst({
      where: { id: scheduleId, eventId },
    });
    if (!existing) {
      throw new AppError(404, "SCHEDULE_NOT_FOUND", "Schedule not found");
    }

    const merged = {
      startAt: input.startAt ?? existing.startAt,
      endAt: input.endAt ?? existing.endAt,
    };

    if (merged.endAt <= merged.startAt) {
      throw new AppError(400, "VALIDATION_ERROR", "endAt must be after startAt");
    }

    if (merged.startAt < event.startAt || merged.endAt > event.endAt) {
      throw new AppError(
        400,
        "SCHEDULE_OUTSIDE_EVENT_DATES",
        "Schedule session must fall within event startAt and endAt"
      );
    }

    const updated = await prisma.eventSchedule.update({
      where: { id: scheduleId },
      data: {
        title: input.title !== undefined ? input.title : existing.title,
        startAt: merged.startAt,
        endAt: merged.endAt,
        locationRoom: input.locationRoom !== undefined ? input.locationRoom : existing.locationRoom,
      },
    });

    if (event.status === "PUBLISHED") {
      await notifyConfirmedAttendeesOfUpdate(eventId, event.title, userId, ["schedule"]);
    }

    return updated;
  }

  async deleteSchedule(userId: number, eventId: number, scheduleId: number) {
    const event = await prepareEventForWrite(userId, eventId, "content");

    const existing = await prisma.eventSchedule.findFirst({
      where: { id: scheduleId, eventId },
    });
    if (!existing) {
      throw new AppError(404, "SCHEDULE_NOT_FOUND", "Schedule not found");
    }

    await prisma.eventSchedule.delete({ where: { id: scheduleId } });

    if (event.status === "PUBLISHED") {
      await notifyConfirmedAttendeesOfUpdate(eventId, event.title, userId, ["schedule"]);
    }

    return { deleted: true };
  }

  // ---------------------------------------------------------------------------
  // Speakers linking
  // ---------------------------------------------------------------------------

  async linkSpeaker(userId: number, eventId: number, speakerId: number) {
    await prepareEventForWrite(userId, eventId, "content");

    const speaker = await prisma.speaker.findFirst({
      where: { id: speakerId, organizerId: userId },
    });
    if (!speaker) {
      throw new AppError(404, "SPEAKER_NOT_FOUND", "Speaker not found or not owned by you");
    }

    const existing = await prisma.eventSpeaker.findUnique({
      where: { eventId_speakerId: { eventId, speakerId } },
    });
    if (existing) {
      throw new AppError(409, "ALREADY_LINKED", "Speaker is already linked to this event");
    }

    await prisma.eventSpeaker.create({
      data: { eventId, speakerId },
    });

    return { linked: true, speakerId };
  }

  async unlinkSpeaker(userId: number, eventId: number, speakerId: number) {
    await prepareEventForWrite(userId, eventId, "content");

    const existing = await prisma.eventSpeaker.findUnique({
      where: { eventId_speakerId: { eventId, speakerId } },
    });
    if (!existing) {
      throw new AppError(404, "SPEAKER_NOT_LINKED", "Speaker is not linked to this event");
    }

    await prisma.eventSpeaker.delete({
      where: { eventId_speakerId: { eventId, speakerId } },
    });

    return { unlinked: true, speakerId };
  }

  // ---------------------------------------------------------------------------
  // Sponsors
  // ---------------------------------------------------------------------------

  async createSponsor(userId: number, eventId: number, input: CreateSponsorInput) {
    await prepareEventForWrite(userId, eventId, "content");

    return prisma.sponsor.create({
      data: {
        eventId,
        name: input.name,
        logoPath: input.logoPath ?? null,
        tier: input.tier ?? null,
      },
    });
  }

  async updateSponsor(
    userId: number,
    eventId: number,
    sponsorId: number,
    input: UpdateSponsorInput
  ) {
    await prepareEventForWrite(userId, eventId, "content");

    const existing = await prisma.sponsor.findFirst({
      where: { id: sponsorId, eventId },
    });
    if (!existing) {
      throw new AppError(404, "SPONSOR_NOT_FOUND", "Sponsor not found");
    }

    return prisma.sponsor.update({
      where: { id: sponsorId },
      data: {
        name: input.name !== undefined ? input.name : existing.name,
        logoPath: input.logoPath !== undefined ? input.logoPath : existing.logoPath,
        tier: input.tier !== undefined ? input.tier : existing.tier,
      },
    });
  }

  async deleteSponsor(userId: number, eventId: number, sponsorId: number) {
    await prepareEventForWrite(userId, eventId, "content");

    const existing = await prisma.sponsor.findFirst({
      where: { id: sponsorId, eventId },
    });
    if (!existing) {
      throw new AppError(404, "SPONSOR_NOT_FOUND", "Sponsor not found");
    }

    await prisma.sponsor.delete({ where: { id: sponsorId } });
    return { deleted: true };
  }

  // ---------------------------------------------------------------------------
  // Ticket Types
  // ---------------------------------------------------------------------------

  async createTicketType(userId: number, eventId: number, input: CreateTicketTypeInput) {
    const event = await prepareEventForWrite(userId, eventId);

    const existingName = await prisma.ticketType.findUnique({
      where: { eventId_name: { eventId, name: input.name } },
    });
    if (existingName) {
      throw new AppError(
        409,
        "TICKET_NAME_EXISTS",
        `Ticket type "${input.name}" already exists for this event`
      );
    }

    const currentSum = await prisma.ticketType.aggregate({
      where: { eventId },
      _sum: { capacity: true },
    });
    const totalCap = (currentSum._sum.capacity ?? 0) + input.capacity;
    if (totalCap > event.capacity) {
      throw new AppError(
        409,
        "TICKET_CAPACITY_EXCEEDS_EVENT",
        `Total ticket capacity (${totalCap}) exceeds event capacity (${event.capacity})`
      );
    }

    const ticketType = await prisma.ticketType.create({
      data: {
        eventId,
        name: input.name,
        price: input.price,
        capacity: input.capacity,
        availableQuantity: input.capacity,
        cancellable: input.cancellable ?? true,
      },
    });

    return {
      ...ticketType,
      price: Number(ticketType.price),
    };
  }

  async updateTicketType(
    userId: number,
    eventId: number,
    ticketTypeId: number,
    input: UpdateTicketTypeInput
  ) {
    const event = await prepareEventForWrite(userId, eventId);

    const existing = await prisma.ticketType.findFirst({
      where: { id: ticketTypeId, eventId },
    });
    if (!existing) {
      throw new AppError(404, "TICKET_TYPE_NOT_FOUND", "Ticket type not found");
    }

    if (input.name !== undefined && input.name !== existing.name) {
      const existingName = await prisma.ticketType.findUnique({
        where: { eventId_name: { eventId, name: input.name } },
      });
      if (existingName) {
        throw new AppError(
          409,
          "TICKET_NAME_EXISTS",
          `Ticket type "${input.name}" already exists for this event`
        );
      }
    }

    let newCapacity = existing.capacity;
    let newAvailable = existing.availableQuantity;

    if (input.capacity !== undefined) {
      const sold = existing.capacity - existing.availableQuantity;
      if (input.capacity < sold) {
        throw new AppError(
          400,
          "TICKET_CAPACITY_BELOW_SOLD",
          `New capacity (${input.capacity}) cannot be less than sold quantity (${sold})`
        );
      }

      const sumOthers = await prisma.ticketType.aggregate({
        where: { eventId, id: { not: ticketTypeId } },
        _sum: { capacity: true },
      });
      const totalCap = (sumOthers._sum.capacity ?? 0) + input.capacity;
      if (totalCap > event.capacity) {
        throw new AppError(
          409,
          "TICKET_CAPACITY_EXCEEDS_EVENT",
          `Total ticket capacity (${totalCap}) exceeds event capacity (${event.capacity})`
        );
      }

      newCapacity = input.capacity;
      newAvailable = input.capacity - sold;
    }

    const updated = await prisma.ticketType.update({
      where: { id: ticketTypeId },
      data: {
        name: input.name !== undefined ? input.name : existing.name,
        price: input.price !== undefined ? input.price : existing.price,
        capacity: newCapacity,
        availableQuantity: newAvailable,
        cancellable: input.cancellable !== undefined ? input.cancellable : existing.cancellable,
      },
    });

    return {
      ...updated,
      price: Number(updated.price),
    };
  }

  async deleteTicketType(userId: number, eventId: number, ticketTypeId: number) {
    await prepareEventForWrite(userId, eventId);

    const existing = await prisma.ticketType.findFirst({
      where: { id: ticketTypeId, eventId },
    });
    if (!existing) {
      throw new AppError(404, "TICKET_TYPE_NOT_FOUND", "Ticket type not found");
    }

    if (existing.capacity !== existing.availableQuantity) {
      throw new AppError(409, "TICKET_ALREADY_SOLD", "Cannot delete ticket type with sold tickets");
    }

    const bookingItemCount = await prisma.bookingItem.count({ where: { ticketTypeId } });
    if (bookingItemCount > 0) {
      throw new AppError(
        409,
        "TICKET_ALREADY_SOLD",
        "Cannot delete ticket type with existing bookings"
      );
    }

    await prisma.ticketType.delete({ where: { id: ticketTypeId } });
    return { deleted: true };
  }
}

export const eventsContentService = new EventsContentService();
