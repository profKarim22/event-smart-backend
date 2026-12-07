import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { toSkipTake } from "../../common/pagination.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { type EventFormat, type EventStatus } from "../../generated/prisma/client.js";
import { assertTransition, LIMITED_EDITABLE_STATUSES } from "./events.stateMachine.js";
import type {
  CreateEventInput,
  UpdateEventInput,
  StatusListQuery,
  ReviewEventInput,
} from "./events.schemas.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";
import {
  concurrentEventModification,
  eventDetailSelect,
  findOwnedEvent,
  listEventSelect,
  notFound,
  notifyConfirmedAttendeesOfUpdate,
  prepareEventForWrite,
  presentDetail,
  presentList,
} from "./events.presenters.js";

export class EventsService {
  // ---------------------------------------------------------------------------
  // Organizer management
  // ---------------------------------------------------------------------------

  async create(userId: number, input: CreateEventInput) {
    const organizer = await prisma.organizer.findUnique({ where: { userId } });
    if (!organizer) {
      throw new AppError(
        403,
        "ORGANIZER_PROFILE_REQUIRED",
        "Only organizer accounts can create events"
      );
    }

    await this.assertReferences(input.categoryId, input.venueId ?? null, input.format);

    const event = await prisma.event.create({
      data: {
        organizerId: userId,
        categoryId: input.categoryId,
        venueId: input.venueId ?? null,
        title: input.title,
        description: input.description,
        format: input.format,
        coverImagePath: input.coverImagePath ?? null,
        capacity: input.capacity,
        startAt: input.startAt,
        endAt: input.endAt,
        status: "DRAFT",
      },
      select: eventDetailSelect,
    });
    return presentDetail(event);
  }

  async update(userId: number, id: number, input: UpdateEventInput) {
    const providedFields = Object.keys(input).filter(
      (k) => (input as Record<string, unknown>)[k] !== undefined
    );
    const current = await prepareEventForWrite(userId, id, "patch", providedFields);
    const isLimited = LIMITED_EDITABLE_STATUSES.includes(current.status);

    const merged = {
      categoryId: input.categoryId ?? current.categoryId,
      venueId: input.venueId !== undefined ? input.venueId : current.venueId,
      format: input.format ?? current.format,
      startAt: input.startAt ?? current.startAt,
      endAt: input.endAt ?? current.endAt,
    };
    if (merged.endAt <= merged.startAt) {
      throw new AppError(400, "VALIDATION_ERROR", "endAt: endAt must be after startAt");
    }

    if (isLimited) {
      if (input.endAt !== undefined) {
        if (input.endAt <= current.endAt) {
          throw new AppError(
            409,
            "INVALID_EVENT_EDIT",
            "endAt must be strictly later than the current endAt for approved/published events"
          );
        }
        const outsideSession = await prisma.eventSchedule.findFirst({
          where: {
            eventId: id,
            OR: [{ startAt: { lt: current.startAt } }, { endAt: { gt: input.endAt } }],
          },
          select: { id: true },
        });
        if (outsideSession) {
          throw new AppError(
            409,
            "SCHEDULE_OUTSIDE_EVENT_DATES",
            "Existing schedule sessions would fall outside the updated event dates"
          );
        }
      }
      if (input.capacity !== undefined) {
        const ticketTypes = await prisma.ticketType.findMany({
          where: { eventId: id },
          select: { capacity: true, availableQuantity: true },
        });
        const totalSold = ticketTypes.reduce(
          (sum, t) => sum + Math.max(0, t.capacity - t.availableQuantity),
          0
        );
        if (input.capacity < totalSold) {
          throw new AppError(
            409,
            "CAPACITY_BELOW_SOLD",
            `Event capacity (${input.capacity}) cannot be below tickets already sold (${totalSold})`
          );
        }
        if (input.capacity < current.capacity) {
          throw new AppError(
            409,
            "INVALID_EVENT_EDIT",
            `Event capacity (${input.capacity}) cannot be lowered below current capacity (${current.capacity}) after approval`
          );
        }
      }
    } else {
      await this.assertReferences(merged.categoryId, merged.venueId, merged.format);
    }

    if (input.capacity !== undefined) {
      const ticketSum = await prisma.ticketType.aggregate({
        where: { eventId: id },
        _sum: { capacity: true },
      });
      const totalTicketCap = ticketSum._sum.capacity ?? 0;
      if (input.capacity < totalTicketCap) {
        throw new AppError(
          409,
          "TICKET_CAPACITY_EXCEEDS_EVENT",
          `Event capacity (${input.capacity}) cannot be less than total ticket capacity (${totalTicketCap})`
        );
      }
    }

    const result = await prisma.event.updateMany({
      where: { id, organizerId: userId, status: current.status },
      data: {
        ...input,
        updatedAt: new Date(),
      },
    });
    if (result.count === 0) throw concurrentEventModification();

    if (
      current.status === "PUBLISHED" &&
      input.endAt !== undefined &&
      input.endAt.getTime() !== current.endAt.getTime()
    ) {
      await notifyConfirmedAttendeesOfUpdate(id, current.title, userId, ["endAt"]);
    }

    return this.getOwned(userId, id);
  }

  async submit(userId: number, id: number) {
    const event = await findOwnedEvent(userId, id);
    assertTransition(event.status, "PENDING_APPROVAL");

    // Re-validate completeness before sending to review.
    const problems: string[] = [];
    if (!event.title.trim()) problems.push("title is required");
    if (!event.description.trim()) problems.push("description is required");
    if (event.startAt <= new Date()) problems.push("startAt must be in the future");
    if (event.endAt <= event.startAt) problems.push("endAt must be after startAt");
    if (event.capacity <= 0) problems.push("capacity must be greater than 0");

    const ticketCount = await prisma.ticketType.count({ where: { eventId: id } });
    if (ticketCount === 0) {
      problems.push("Event must have at least one ticket type before submission");
    }

    if (problems.length) {
      throw new AppError(400, "EVENT_INCOMPLETE", problems.join("; "));
    }
    await this.assertReferences(event.categoryId, event.venueId, event.format);

    await this.transition(id, event.status, "PENDING_APPROVAL", {}, userId);

    // Notify admins of new event pending approval
    const admins = await prisma.user.findMany({
      where: { role: { name: "ADMIN" }, status: { not: "SUSPENDED" } },
      select: { id: true },
    });
    const adminIds = admins.map((a) => a.id).filter((aid) => aid !== userId);
    if (adminIds.length > 0) {
      await notificationsService
        .notifyMany(adminIds, {
          type: NotificationType.EVENT_SUBMITTED,
          ...notificationTemplates.eventSubmittedAdmin(event.title, event.id),
        })
        .catch(() => {});
    }

    return this.getOwned(userId, id);
  }

  async publish(userId: number, id: number) {
    const event = await findOwnedEvent(userId, id);
    assertTransition(event.status, "PUBLISHED");
    await this.transition(id, event.status, "PUBLISHED", { publishedAt: new Date() }, userId);
    return this.getOwned(userId, id);
  }

  async listOwn(userId: number, query: StatusListQuery) {
    const where: Prisma.EventWhereInput = {
      organizerId: userId,
      ...(query.status && { status: query.status }),
    };
    const [rows, total] = await Promise.all([
      prisma.event.findMany({
        where,
        select: listEventSelect,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        ...toSkipTake(query),
      }),
      prisma.event.count({ where }),
    ]);
    return { items: rows.map(presentList), meta: { page: query.page, limit: query.limit, total } };
  }

  // ---------------------------------------------------------------------------
  // Admin review
  // ---------------------------------------------------------------------------

  async adminList(query: StatusListQuery) {
    const where: Prisma.EventWhereInput = { status: query.status ?? "PENDING_APPROVAL" };
    const [rows, total] = await Promise.all([
      prisma.event.findMany({
        where,
        select: listEventSelect,
        orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
        ...toSkipTake(query),
      }),
      prisma.event.count({ where }),
    ]);
    return { items: rows.map(presentList), meta: { page: query.page, limit: query.limit, total } };
  }

  async review(id: number, input: ReviewEventInput) {
    const event = await prisma.event.findUnique({
      where: { id },
      select: { id: true, status: true },
    });
    if (!event) throw notFound();

    if (input.decision === "APPROVE") {
      assertTransition(event.status, "APPROVED");
      await this.transition(id, event.status, "APPROVED", { rejectionReason: null });
    } else {
      assertTransition(event.status, "REJECTED");
      await this.transition(id, event.status, "REJECTED", { rejectionReason: input.reason! });
    }

    const updated = await prisma.event.findUnique({ where: { id }, select: eventDetailSelect });
    const detail = presentDetail(updated!);

    if (input.decision === "APPROVE") {
      await notificationsService
        .notify(updated!.organizerId, {
          type: NotificationType.EVENT_APPROVED,
          ...notificationTemplates.eventApprovedOrganizer(detail.title, detail.id),
        })
        .catch(() => {});
    } else {
      await notificationsService
        .notify(updated!.organizerId, {
          type: NotificationType.EVENT_REJECTED,
          ...notificationTemplates.eventRejectedOrganizer(detail.title, input.reason),
        })
        .catch(() => {});
    }

    return detail;
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  async getOwned(userId: number, id: number) {
    const event = await prisma.event.findFirst({
      where: { id, organizerId: userId },
      select: eventDetailSelect,
    });
    if (!event) throw notFound();
    return presentDetail(event);
  }

  private async assertReferences(categoryId: number, venueId: number | null, format: EventFormat) {
    const category = await prisma.eventCategory.findUnique({ where: { id: categoryId } });
    if (!category) throw new AppError(400, "INVALID_CATEGORY", "Category does not exist");

    if (format === "ONLINE") {
      if (venueId != null) {
        throw new AppError(400, "INVALID_VENUE", "Online events must not have a venueId");
      }
    } else {
      if (venueId == null) {
        throw new AppError(400, "INVALID_VENUE", "In-person and hybrid events require a venueId");
      }
      const venue = await prisma.venue.findUnique({ where: { id: venueId } });
      if (!venue) throw new AppError(400, "INVALID_VENUE", "Venue does not exist");
    }
  }

  private async transition(
    id: number,
    expectedCurrentStatus: EventStatus,
    newStatus: EventStatus,
    patch: Prisma.EventUpdateInput = {},
    organizerId?: number
  ) {
    const result = await prisma.event.updateMany({
      where: {
        id,
        status: expectedCurrentStatus,
        ...(organizerId !== undefined && { organizerId }),
      },
      data: {
        status: newStatus,
        ...patch,
      },
    });
    if (result.count === 0) throw concurrentEventModification();
  }
}

export const eventsService = new EventsService();
