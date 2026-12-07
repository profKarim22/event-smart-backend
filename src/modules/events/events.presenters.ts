import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  assertEventEditable,
  assertEventPatchable,
  assertEventContentEditable,
} from "./events.stateMachine.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";

/** Base fields returned for every event (no internal-only data). */
export const eventBaseSelect = {
  id: true,
  title: true,
  description: true,
  format: true,
  coverImagePath: true,
  capacity: true,
  startAt: true,
  endAt: true,
  status: true,
  rejectionReason: true,
  cancellationReason: true,
  cancelledById: true,
  publishedAt: true,
  createdAt: true,
  updatedAt: true,
  organizerId: true,
  category: { select: { id: true, name: true, slug: true, icon: true } },
  venue: {
    select: {
      id: true,
      name: true,
      address: true,
      city: true,
      latitude: true,
      longitude: true,
      capacity: true,
    },
  },
  organizer: { select: { userId: true, organizationName: true } },
} satisfies Prisma.EventSelect;

/** Detailed event select including schedules, speakers, sponsors, and ticket types. */
export const eventDetailSelect = {
  ...eventBaseSelect,
  schedules: {
    select: { id: true, title: true, startAt: true, endAt: true, locationRoom: true },
    orderBy: [{ startAt: "asc" }, { id: "asc" }],
  },
  speakers: {
    select: {
      speaker: {
        select: {
          id: true,
          name: true,
          bio: true,
          photoPath: true,
          cvPath: true,
          linkedinUrl: true,
        },
      },
    },
    orderBy: { speakerId: "asc" },
  },
  sponsors: {
    select: { id: true, name: true, logoPath: true, tier: true },
    orderBy: { id: "asc" },
  },
  ticketTypes: {
    select: {
      id: true,
      name: true,
      price: true,
      capacity: true,
      availableQuantity: true,
      cancellable: true,
    },
    orderBy: [{ price: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.EventSelect;

export const listEventSelect = {
  ...eventBaseSelect,
  ticketTypes: { select: { price: true } },
} satisfies Prisma.EventSelect;

type EventBaseRow = Prisma.EventGetPayload<{ select: typeof eventBaseSelect }>;
type EventDetailRow = Prisma.EventGetPayload<{ select: typeof eventDetailSelect }>;
type EventListRow = Prisma.EventGetPayload<{ select: typeof listEventSelect }>;

export function presentBase(e: EventBaseRow) {
  const { organizer, organizerId: _organizerId, ...rest } = e;
  return { ...rest, organizer: { id: organizer.userId, name: organizer.organizationName } };
}

export function presentDetail(e: EventDetailRow) {
  const base = presentBase(e);
  return {
    ...base,
    schedules: e.schedules,
    speakers: e.speakers.map((s) => s.speaker),
    sponsors: e.sponsors,
    ticketTypes: e.ticketTypes.map((t) => ({
      id: t.id,
      name: t.name,
      price: Number(t.price),
      capacity: t.capacity,
      availableQuantity: t.availableQuantity,
      cancellable: t.cancellable,
    })),
  };
}

export function presentList(e: EventListRow) {
  const { ticketTypes, ...rest } = e;
  const base = presentBase(rest as EventBaseRow);
  const prices = ticketTypes.map((t) => Number(t.price));
  const minTicketPrice = prices.length > 0 ? Math.min(...prices) : null;
  return {
    ...base,
    minTicketPrice,
  };
}

export const notFound = () => new AppError(404, "EVENT_NOT_FOUND", "Event not found");

export async function findOwnedEvent(userId: number, id: number) {
  const event = await prisma.event.findFirst({
    where: { id, organizerId: userId },
  });
  if (!event) throw notFound();
  return event;
}

export async function prepareEventForWrite(
  userId: number,
  eventId: number,
  mode: "full" | "content" | "patch" = "full",
  patchFields: string[] = []
) {
  const event = await findOwnedEvent(userId, eventId);
  if (mode === "patch") {
    assertEventPatchable(event.status, patchFields);
  } else if (mode === "content") {
    assertEventContentEditable(event.status, "schedule");
  } else {
    assertEventEditable(event.status);
  }

  if (event.status === "REJECTED") {
    await prisma.event.update({
      where: { id: eventId },
      data: { status: "DRAFT", rejectionReason: null },
    });
    event.status = "DRAFT";
    event.rejectionReason = null;
  }

  return event;
}

export async function notifyConfirmedAttendeesOfUpdate(
  eventId: number,
  eventTitle: string,
  actorUserId: number,
  changedFields: string[]
) {
  const confirmedBookings = await prisma.booking.findMany({
    where: { eventId, status: "CONFIRMED" },
    select: { customerId: true },
    distinct: ["customerId"],
  });
  const recipientIds = confirmedBookings
    .map((b) => b.customerId)
    .filter((uid) => uid !== actorUserId);
  if (recipientIds.length > 0) {
    await notificationsService
      .notifyMany(recipientIds, {
        type: NotificationType.EVENT_UPDATED,
        ...notificationTemplates.eventUpdatedAttendees(eventTitle, eventId, changedFields),
      })
      .catch((err) => {
        console.error(`[EventsService] Failed to notify attendees of event update:`, err);
      });
  }
}

export function concurrentEventModification() {
  return new AppError(
    409,
    "CONCURRENT_MODIFICATION",
    "The event was modified concurrently. Please reload and try again."
  );
}
