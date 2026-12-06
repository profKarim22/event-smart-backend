import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { toSkipTake, type PageMeta } from "../../common/pagination.js";
import { roleHasPermission } from "../../common/middleware/rbac.js";
import type { AuthenticatedUser } from "../../common/middleware/authenticate.js";
import { Prisma, type EventFormat, type EventStatus } from "../../generated/prisma/client.js";
import { env } from "../../config/env.js";
import { searchExternalWithIsolation } from "./external/externalSearch.js";
import {
  assertEventEditable,
  assertEventPatchable,
  assertEventContentEditable,
  assertTransition,
  LIMITED_EDITABLE_STATUSES,
  PUBLIC_LIST_STATUSES,
  PUBLIC_DETAIL_STATUSES,
} from "./events.stateMachine.js";
import type {
  CreateEventInput,
  UpdateEventInput,
  PublicEventsQuery,
  StatusListQuery,
  ReviewEventInput,
} from "./events.schemas.js";
import type {
  CreateScheduleInput,
  UpdateScheduleInput,
  CreateSponsorInput,
  UpdateSponsorInput,
  CreateTicketTypeInput,
  UpdateTicketTypeInput,
} from "./events.content.schemas.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";
import { refreshEventAnalytics } from "../analytics/analytics.service.js";

/** Base fields returned for every event (no internal-only data). */
const eventBaseSelect = {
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
    select: { id: true, name: true, address: true, city: true, latitude: true, longitude: true, capacity: true },
  },
  organizer: { select: { userId: true, organizationName: true } },
} satisfies Prisma.EventSelect;

/** Detailed event select including schedules, speakers, sponsors, and ticket types. */
const eventDetailSelect = {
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

const listEventSelect = {
  ...eventBaseSelect,
  ticketTypes: { select: { price: true } },
} satisfies Prisma.EventSelect;

type EventBaseRow = Prisma.EventGetPayload<{ select: typeof eventBaseSelect }>;
type EventDetailRow = Prisma.EventGetPayload<{ select: typeof eventDetailSelect }>;
type EventListRow = Prisma.EventGetPayload<{ select: typeof listEventSelect }>;

function presentBase(e: EventBaseRow) {
  const { organizer, organizerId: _organizerId, ...rest } = e;
  return { ...rest, organizer: { id: organizer.userId, name: organizer.organizationName } };
}

function presentDetail(e: EventDetailRow) {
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

function presentList(e: EventListRow) {
  const { ticketTypes, ...rest } = e;
  const base = presentBase(rest as EventBaseRow);
  const prices = ticketTypes.map((t) => Number(t.price));
  const minTicketPrice = prices.length > 0 ? Math.min(...prices) : null;
  return {
    ...base,
    minTicketPrice,
  };
}

const notFound = () => new AppError(404, "EVENT_NOT_FOUND", "Event not found");

export class EventsService {
  // ---------------------------------------------------------------------------
  // Public discovery
  // ---------------------------------------------------------------------------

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
    const ratingAverage = reviewStats._avg.ratingOverall != null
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

  // ---------------------------------------------------------------------------
  // Organizer management
  // ---------------------------------------------------------------------------

  async create(userId: number, input: CreateEventInput) {
    const organizer = await prisma.organizer.findUnique({ where: { userId } });
    if (!organizer) {
      throw new AppError(403, "ORGANIZER_PROFILE_REQUIRED", "Only organizer accounts can create events");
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

  /**
   * Enforces event ownership and editability.
   * If the event was REJECTED, automatically resets it to DRAFT and clears rejectionReason.
   */
  async prepareEventForWrite(
    userId: number,
    eventId: number,
    mode: "full" | "content" | "patch" = "full",
    patchFields: string[] = []
  ) {
    const event = await this.findOwned(userId, eventId);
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

  private async notifyConfirmedAttendeesOfUpdate(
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

  async update(userId: number, id: number, input: UpdateEventInput) {
    const providedFields = Object.keys(input).filter(
      (k) => (input as Record<string, unknown>)[k] !== undefined
    );
    const current = await this.prepareEventForWrite(userId, id, "patch", providedFields);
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
    if (result.count === 0) throw this.concurrentChange();

    if (
      current.status === "PUBLISHED" &&
      input.endAt !== undefined &&
      input.endAt.getTime() !== current.endAt.getTime()
    ) {
      await this.notifyConfirmedAttendeesOfUpdate(id, current.title, userId, ["endAt"]);
    }

    return this.getOwned(userId, id);
  }

  async submit(userId: number, id: number) {
    const event = await this.findOwned(userId, id);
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
    const event = await this.findOwned(userId, id);
    assertTransition(event.status, "PUBLISHED");
    await this.transition(id, event.status, "PUBLISHED", { publishedAt: new Date() }, userId);
    return this.getOwned(userId, id);
  }

  async cancel(userId: number, id: number, reason: string, isAdmin = false) {
    const event = isAdmin
      ? await prisma.event.findUnique({ where: { id } })
      : await this.findOwned(userId, id);
    if (!event) {
      throw new AppError(404, "EVENT_NOT_FOUND", "Event not found");
    }
    assertTransition(event.status, "CANCELLED");

    const result = await prisma.$transaction(async (tx) => {
      // 1. Conditional event status change
      const updateRes = await tx.event.updateMany({
        where: { id, status: event.status, ...(isAdmin ? {} : { organizerId: userId }) },
        data: { status: "CANCELLED", cancellationReason: reason, cancelledById: userId },
      });
      if (updateRes.count === 0) {
        throw this.concurrentChange();
      }

      // 2. Identify bookings with USED tickets if event was ACTIVE
      let untouchedBookingIds: number[] = [];
      if (event.status === "ACTIVE") {
        const usedBookings = await tx.booking.findMany({
          where: {
            eventId: id,
            tickets: {
              some: {
                status: "USED",
              },
            },
          },
          select: { id: true },
        });
        untouchedBookingIds = usedBookings.map((b) => b.id);
      }
      const bookingsLeftUntouched = untouchedBookingIds.length;

      // 3. Cancel PENDING bookings of that event
      const pendingRes = await tx.booking.updateMany({
        where: {
          eventId: id,
          status: "PENDING",
        },
        data: { status: "CANCELLED" },
      });

      // 4. Cancel CONFIRMED bookings (excluding untouched ones)
      const confirmedToCancel = await tx.booking.findMany({
        where: {
          eventId: id,
          status: "CONFIRMED",
          ...(untouchedBookingIds.length > 0 && { id: { notIn: untouchedBookingIds } }),
        },
        select: { id: true },
      });
      const confirmedIds = confirmedToCancel.map((b) => b.id);

      let ticketsCancelled = 0;
      let paymentsRefunded = 0;

      if (confirmedIds.length > 0) {
        // Cancel tickets of those bookings
        const tickRes = await tx.ticket.updateMany({
          where: {
            bookingId: { in: confirmedIds },
            status: { in: ["RESERVED", "CONFIRMED"] },
          },
          data: { status: "CANCELLED" },
        });
        ticketsCancelled = tickRes.count;

        // Refund SUCCESS payments of those bookings
        const payRes = await tx.payment.updateMany({
          where: {
            bookingId: { in: confirmedIds },
            status: "SUCCESS",
          },
          data: { status: "REFUNDED" },
        });
        paymentsRefunded = payRes.count;

        // Set bookings to CANCELLED
        await tx.booking.updateMany({
          where: { id: { in: confirmedIds } },
          data: { status: "CANCELLED" },
        });
      }

      // 5. Cancel WAITING and NOTIFIED waiting list entries
      await tx.waitingListEntry.updateMany({
        where: {
          eventId: id,
          status: { in: ["WAITING", "NOTIFIED"] },
        },
        data: { status: "CANCELLED" },
      });

      // 6. Marketplace cascade: RFQs, quotations, contracts, service orders
      // (a) Find OPEN RFQs of this event
      const openRfqs = await tx.serviceRequest.findMany({
        where: { eventId: id, status: "OPEN" },
        select: { id: true },
      });
      const openRfqIds = openRfqs.map((r) => r.id);

      let rfqsClosed = 0;
      let quotationsRejected = 0;
      let affectedQuotingVendorIds: number[] = [];

      if (openRfqIds.length > 0) {
        const pendingQuotes = await tx.quotation.findMany({
          where: { requestId: { in: openRfqIds }, status: "PENDING" },
          select: { companyId: true },
        });
        affectedQuotingVendorIds = pendingQuotes.map((q) => q.companyId);

        const rfqUpdateRes = await tx.serviceRequest.updateMany({
          where: { id: { in: openRfqIds }, status: "OPEN" },
          data: { status: "CLOSED" },
        });
        rfqsClosed = rfqUpdateRes.count;

        const quoteUpdateRes = await tx.quotation.updateMany({
          where: { requestId: { in: openRfqIds }, status: "PENDING" },
          data: { status: "REJECTED" },
        });
        quotationsRejected = quoteUpdateRes.count;
      }

      // (b) For AWARDED RFQs:
      const awardedRfqs = await tx.serviceRequest.findMany({
        where: { eventId: id, status: "AWARDED" },
        select: { id: true },
      });
      const awardedRfqIds = awardedRfqs.map((r) => r.id);

      let contractsCancelled = 0;
      let ordersCancelled = 0;
      let ordersLeftInProgress = 0;
      let affectedContractVendorIds: number[] = [];

      if (awardedRfqIds.length > 0) {
        const cancellableOrders = await tx.serviceOrder.findMany({
          where: {
            contract: {
              quotation: {
                requestId: { in: awardedRfqIds },
              },
              status: "ACTIVE",
            },
            status: { in: ["PENDING", "ACCEPTED"] },
          },
          select: {
            id: true,
            contractId: true,
            contract: {
              select: {
                quotation: {
                  select: { companyId: true },
                },
              },
            },
          },
        });

        const cancellableOrderIds = cancellableOrders.map((o) => o.id);
        const cancellableContractIds = Array.from(
          new Set(cancellableOrders.map((o) => o.contractId))
        );
        affectedContractVendorIds = cancellableOrders.map(
          (o) => o.contract.quotation.companyId
        );

        ordersLeftInProgress = await tx.serviceOrder.count({
          where: {
            contract: {
              quotation: {
                requestId: { in: awardedRfqIds },
              },
            },
            status: "IN_PROGRESS",
          },
        });

        if (cancellableOrderIds.length > 0) {
          const orderUpdateRes = await tx.serviceOrder.updateMany({
            where: {
              id: { in: cancellableOrderIds },
              status: { in: ["PENDING", "ACCEPTED"] },
            },
            data: { status: "CANCELLED" },
          });
          ordersCancelled = orderUpdateRes.count;

          const contractUpdateRes = await tx.contract.updateMany({
            where: {
              id: { in: cancellableContractIds },
              status: "ACTIVE",
            },
            data: { status: "CANCELLED" },
          });
          contractsCancelled = contractUpdateRes.count;
        }
      }

      const affectedVendorUserIds = Array.from(
        new Set([...affectedQuotingVendorIds, ...affectedContractVendorIds])
      );

      // Collect cancelled booking customer IDs and waiting list user IDs for notifications
      const cancelledBookingCustomerIds = confirmedToCancel.length > 0
        ? (await tx.booking.findMany({
            where: { id: { in: confirmedIds } },
            select: { customerId: true },
          })).map((b) => b.customerId)
        : [];

      const cancelledWaitingListUserIds = (
        await tx.waitingListEntry.findMany({
          where: { eventId: id },
          select: { customerId: true },
        })
      ).map((w) => w.customerId);

      const bookingsCancelled = pendingRes.count + confirmedIds.length;

      const updatedEvent = await tx.event.findUniqueOrThrow({
        where: { id },
        select: eventDetailSelect,
      });

      return {
        event: presentDetail(updatedEvent),
        summary: {
          bookingsCancelled,
          ticketsCancelled,
          paymentsRefunded,
          bookingsLeftUntouched,
          rfqsClosed,
          quotationsRejected,
          contractsCancelled,
          ordersCancelled,
          ordersLeftInProgress,
          affectedVendorUserIds,
          cancelledBookingCustomerIds,
          cancelledWaitingListUserIds,
        },
      };
    });

    // Notify attendees (cancelled bookings & waiting list entries)
    const attendeeUserIds = Array.from(
      new Set([
        ...result.summary.cancelledBookingCustomerIds,
        ...result.summary.cancelledWaitingListUserIds,
      ])
    ).filter((uid) => uid !== userId);

    if (attendeeUserIds.length > 0) {
      await notificationsService
        .notifyMany(attendeeUserIds, {
          type: NotificationType.EVENT_CANCELLED,
          ...notificationTemplates.eventCancelledAttendee(result.event.title, reason),
        })
        .catch(() => {});
    }

    // Notify affected vendors
    const vendorUserIds = result.summary.affectedVendorUserIds.filter((vid) => vid !== userId);
    if (vendorUserIds.length > 0) {
      await notificationsService
        .notifyMany(vendorUserIds, {
          type: NotificationType.EVENT_CANCELLED,
          ...notificationTemplates.eventCancelledVendor(result.event.title, reason),
        })
        .catch(() => {});
    }

    // When an admin cancels another organizer's event, also notify the organizer
    if (isAdmin && event.organizerId !== userId) {
      await notificationsService
        .notify(event.organizerId, {
          type: NotificationType.EVENT_CANCELLED,
          title: "Event Cancelled by Admin",
          message: `Your event "${result.event.title}" was cancelled by an administrator. Reason: ${reason}`,
          actionUrl: `/organizer/events/${id}`,
        })
        .catch(() => {});
    }

    await refreshEventAnalytics(id).catch(() => {});

    return result;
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
  // Schedules
  // ---------------------------------------------------------------------------

  async createSchedule(userId: number, eventId: number, input: CreateScheduleInput) {
    const event = await this.prepareEventForWrite(userId, eventId, "content");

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
      await this.notifyConfirmedAttendeesOfUpdate(eventId, event.title, userId, ["schedule"]);
    }

    return created;
  }

  async updateSchedule(
    userId: number,
    eventId: number,
    scheduleId: number,
    input: UpdateScheduleInput
  ) {
    const event = await this.prepareEventForWrite(userId, eventId, "content");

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
      await this.notifyConfirmedAttendeesOfUpdate(eventId, event.title, userId, ["schedule"]);
    }

    return updated;
  }

  async deleteSchedule(userId: number, eventId: number, scheduleId: number) {
    const event = await this.prepareEventForWrite(userId, eventId, "content");

    const existing = await prisma.eventSchedule.findFirst({
      where: { id: scheduleId, eventId },
    });
    if (!existing) {
      throw new AppError(404, "SCHEDULE_NOT_FOUND", "Schedule not found");
    }

    await prisma.eventSchedule.delete({ where: { id: scheduleId } });

    if (event.status === "PUBLISHED") {
      await this.notifyConfirmedAttendeesOfUpdate(eventId, event.title, userId, ["schedule"]);
    }

    return { deleted: true };
  }

  // ---------------------------------------------------------------------------
  // Speakers linking
  // ---------------------------------------------------------------------------

  async linkSpeaker(userId: number, eventId: number, speakerId: number) {
    await this.prepareEventForWrite(userId, eventId, "content");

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
    await this.prepareEventForWrite(userId, eventId, "content");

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
    await this.prepareEventForWrite(userId, eventId, "content");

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
    await this.prepareEventForWrite(userId, eventId, "content");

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
    await this.prepareEventForWrite(userId, eventId, "content");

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
    const event = await this.prepareEventForWrite(userId, eventId);

    const existingName = await prisma.ticketType.findUnique({
      where: { eventId_name: { eventId, name: input.name } },
    });
    if (existingName) {
      throw new AppError(409, "TICKET_NAME_EXISTS", `Ticket type "${input.name}" already exists for this event`);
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
    const event = await this.prepareEventForWrite(userId, eventId);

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
        throw new AppError(409, "TICKET_NAME_EXISTS", `Ticket type "${input.name}" already exists for this event`);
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
    await this.prepareEventForWrite(userId, eventId);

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
      throw new AppError(409, "TICKET_ALREADY_SOLD", "Cannot delete ticket type with existing bookings");
    }

    await prisma.ticketType.delete({ where: { id: ticketTypeId } });
    return { deleted: true };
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
    const event = await prisma.event.findUnique({ where: { id }, select: { id: true, status: true } });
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

  private async findOwned(userId: number, id: number) {
    const event = await prisma.event.findFirst({
      where: { id, organizerId: userId },
    });
    if (!event) throw notFound();
    return event;
  }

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
    if (result.count === 0) throw this.concurrentChange();
  }

  private concurrentChange() {
    return new AppError(
      409,
      "CONCURRENT_MODIFICATION",
      "The event was modified concurrently. Please reload and try again."
    );
  }
}

export const eventsService = new EventsService();
