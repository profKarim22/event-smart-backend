import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { toSkipTake, type PageMeta } from "../../common/pagination.js";
import { roleHasPermission } from "../../common/middleware/rbac.js";
import type { AuthenticatedUser } from "../../common/middleware/authenticate.js";
import { Prisma, type EventFormat, type EventStatus } from "../../generated/prisma/client.js";
import { assertTransition, isEditable, PUBLIC_STATUSES } from "./events.stateMachine.js";
import type {
  CreateEventInput,
  UpdateEventInput,
  PublicEventsQuery,
  StatusListQuery,
  ReviewEventInput,
} from "./events.schemas.js";

/** Fields returned for every event (no internal-only data). */
const eventSelect = {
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

type EventRow = Prisma.EventGetPayload<{ select: typeof eventSelect }>;

function present(e: EventRow) {
  const { organizer, organizerId: _organizerId, ...rest } = e;
  return { ...rest, organizer: { id: organizer.userId, name: organizer.organizationName } };
}

const notFound = () => new AppError(404, "EVENT_NOT_FOUND", "Event not found");

export class EventsService {
  // ---------------------------------------------------------------------------
  // Public discovery
  // ---------------------------------------------------------------------------

  async listPublic(query: PublicEventsQuery) {
    const where: Prisma.EventWhereInput = {
      status: { in: [...PUBLIC_STATUSES] },
      ...(query.category && { category: { slug: query.category } }),
      ...(query.city && { venue: { city: query.city } }),
      ...(query.format && { format: query.format }),
      // Date range = overlap: the event is (partly) within [dateFrom, dateTo].
      ...(query.dateFrom && { endAt: { gte: query.dateFrom } }),
      ...(query.dateTo && { startAt: { lte: query.dateTo } }),
      ...(query.q && {
        OR: [{ title: { contains: query.q } }, { description: { contains: query.q } }],
      }),
      // TODO(step: tickets): price filter via ticket types.
    };

    const [rows, total] = await Promise.all([
      prisma.event.findMany({
        where,
        select: eventSelect,
        orderBy: [{ startAt: "asc" }, { id: "asc" }],
        ...toSkipTake(query),
      }),
      prisma.event.count({ where }),
    ]);

    const meta: PageMeta = { page: query.page, limit: query.limit, total };
    return { items: rows.map(present), meta };
  }

  /**
   * Public for PUBLISHED/ACTIVE. Other statuses are visible only to the owning organizer
   * or a user with `events.approve` (admin); everyone else gets 404.
   */
  async getById(id: number, viewer?: AuthenticatedUser) {
    const event = await prisma.event.findUnique({ where: { id }, select: eventSelect });
    if (!event) throw notFound();

    if (!PUBLIC_STATUSES.includes(event.status)) {
      const isOwner = viewer?.id === event.organizerId;
      const isReviewer = viewer ? await roleHasPermission(viewer.role, "events.approve") : false;
      if (!isOwner && !isReviewer) throw notFound();
    }
    return present(event);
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
      select: eventSelect,
    });
    return present(event);
  }

  async update(userId: number, id: number, input: UpdateEventInput) {
    const current = await this.findOwned(userId, id);

    if (!isEditable(current.status)) {
      throw new AppError(
        409,
        "EVENT_NOT_EDITABLE",
        `Events can only be edited in DRAFT or REJECTED status (current: ${current.status})`
      );
    }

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
    await this.assertReferences(merged.categoryId, merged.venueId, merged.format);

    // Editing a REJECTED event moves it back to DRAFT and clears the rejection reason.
    const reopening = current.status === "REJECTED";
    if (reopening) assertTransition("REJECTED", "DRAFT");

    const result = await prisma.event.updateMany({
      where: { id, organizerId: userId, status: current.status },
      data: {
        ...input,
        ...(reopening && { status: "DRAFT", rejectionReason: null }),
      },
    });
    if (result.count === 0) throw this.concurrentChange();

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
    if (problems.length) {
      throw new AppError(400, "EVENT_INCOMPLETE", problems.join("; "));
    }
    await this.assertReferences(event.categoryId, event.venueId, event.format);

    await this.transition(id, event.status, "PENDING_APPROVAL", {}, userId);
    return this.getOwned(userId, id);
  }

  async publish(userId: number, id: number) {
    const event = await this.findOwned(userId, id);
    assertTransition(event.status, "PUBLISHED");
    await this.transition(id, event.status, "PUBLISHED", { publishedAt: new Date() }, userId);
    return this.getOwned(userId, id);
  }

  async cancel(userId: number, id: number, reason: string) {
    const event = await this.findOwned(userId, id);
    assertTransition(event.status, "CANCELLED");
    await this.transition(id, event.status, "CANCELLED", { cancellationReason: reason }, userId);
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
        select: eventSelect,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        ...toSkipTake(query),
      }),
      prisma.event.count({ where }),
    ]);
    return { items: rows.map(present), meta: { page: query.page, limit: query.limit, total } };
  }

  // ---------------------------------------------------------------------------
  // Admin review
  // ---------------------------------------------------------------------------

  async adminList(query: StatusListQuery) {
    const where: Prisma.EventWhereInput = { status: query.status ?? "PENDING_APPROVAL" };
    const [rows, total] = await Promise.all([
      prisma.event.findMany({
        where,
        select: eventSelect,
        orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
        ...toSkipTake(query),
      }),
      prisma.event.count({ where }),
    ]);
    return { items: rows.map(present), meta: { page: query.page, limit: query.limit, total } };
  }

  async review(id: number, input: ReviewEventInput) {
    const event = await prisma.event.findUnique({ where: { id }, select: { id: true, status: true } });
    if (!event) throw notFound();

    const to: EventStatus = input.decision === "APPROVE" ? "APPROVED" : "REJECTED";
    assertTransition(event.status, to);
    await this.transition(id, event.status, to, {
      rejectionReason: to === "REJECTED" ? input.reason! : null,
    });

    const updated = await prisma.event.findUniqueOrThrow({ where: { id }, select: eventSelect });
    return present(updated);
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  /** Loads an event owned by `userId`; anything else (missing or not owned) is 404. */
  private async findOwned(userId: number, id: number) {
    const event = await prisma.event.findFirst({ where: { id, organizerId: userId } });
    if (!event) throw notFound();
    return event;
  }

  private async getOwned(userId: number, id: number) {
    const event = await prisma.event.findFirst({ where: { id, organizerId: userId }, select: eventSelect });
    if (!event) throw notFound();
    return present(event);
  }

  /**
   * Applies a status change only if the row is still in `from` (optimistic concurrency).
   * Prevents two concurrent requests from both applying a transition.
   */
  private async transition(
    id: number,
    from: EventStatus,
    to: EventStatus,
    data: Prisma.EventUpdateManyMutationInput,
    organizerId?: number
  ) {
    const result = await prisma.event.updateMany({
      where: { id, status: from, ...(organizerId !== undefined && { organizerId }) },
      data: { ...data, status: to },
    });
    if (result.count === 0) throw this.concurrentChange();
  }

  private concurrentChange() {
    return new AppError(409, "INVALID_STATE_TRANSITION", "Event status changed concurrently; reload and retry");
  }

  /** Category must exist; venue rules depend on the format. */
  private async assertReferences(categoryId: number, venueId: number | null, format: EventFormat) {
    const category = await prisma.eventCategory.findUnique({ where: { id: categoryId }, select: { id: true } });
    if (!category) throw new AppError(400, "CATEGORY_NOT_FOUND", `Category ${categoryId} does not exist`);

    if (format === "ONLINE") {
      if (venueId != null) {
        throw new AppError(400, "VALIDATION_ERROR", "venueId: ONLINE events must not have a venue");
      }
      return;
    }

    if (venueId == null) {
      throw new AppError(400, "VALIDATION_ERROR", "venueId: venueId is required for IN_PERSON and HYBRID events");
    }
    const venue = await prisma.venue.findUnique({ where: { id: venueId }, select: { id: true } });
    if (!venue) throw new AppError(400, "VENUE_NOT_FOUND", `Venue ${venueId} does not exist`);
  }
}

export const eventsService = new EventsService();
