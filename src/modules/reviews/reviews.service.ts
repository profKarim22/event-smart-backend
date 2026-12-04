import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { toSkipTake, type PageMeta } from "../../common/pagination.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";
import type { AuthenticatedUser } from "../../common/middleware/authenticate.js";
import type {
  CreateEventReviewInput,
  CreateCompanyReviewInput,
  UpdateReviewInput,
  ListReviewsQuery,
} from "./reviews.schemas.js";

/**
 * Format author display name:
 * First name only plus initial of last name if there is one; never email or phone.
 */
export function formatAuthorDisplayName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "Anonymous";
  if (parts.length === 1) return parts[0];
  const first = parts[0];
  const lastInitial = parts[parts.length - 1][0].toUpperCase();
  return `${first} ${lastInitial}.`;
}

export function presentReview(r: {
  id: number;
  authorId: number;
  eventId: number | null;
  companyId: number | null;
  serviceOrderId: number | null;
  ratingOverall: number;
  qualityScore: number | null;
  communicationScore: number | null;
  valueScore: number | null;
  comment: string | null;
  createdAt: Date;
  updatedAt: Date;
  author?: { name: string } | null;
}) {
  return {
    id: r.id,
    author: {
      displayName: formatAuthorDisplayName(r.author?.name || ""),
    },
    eventId: r.eventId,
    companyId: r.companyId,
    serviceOrderId: r.serviceOrderId,
    ratingOverall: r.ratingOverall,
    qualityScore: r.qualityScore,
    communicationScore: r.communicationScore,
    valueScore: r.valueScore,
    comment: r.comment,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export class ReviewsService {
  /**
   * Attendee writes a review for a completed event they checked into.
   */
  async createEventReview(eventId: number, authorId: number, input: CreateEventReviewInput) {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, title: true, status: true, organizerId: true },
    });

    if (!event) {
      throw new AppError(404, "EVENT_NOT_FOUND", "Event not found");
    }

    if (event.status !== "COMPLETED") {
      throw new AppError(
        403,
        "NOT_ELIGIBLE_TO_REVIEW",
        "Event is not completed",
        { reason: "EVENT_NOT_COMPLETED" }
      );
    }

    // Verify attendee has at least one ticket with status USED for this event
    const usedTicket = await prisma.ticket.findFirst({
      where: {
        booking: {
          eventId,
          customerId: authorId,
        },
        status: "USED",
      },
    });

    if (!usedTicket) {
      throw new AppError(
        403,
        "NOT_ELIGIBLE_TO_REVIEW",
        "You must have checked in with a used ticket to review this event",
        { reason: "NO_CHECKIN" }
      );
    }

    // Check if already reviewed
    const existing = await prisma.review.findUnique({
      where: {
        authorId_eventId: { authorId, eventId },
      },
    });

    if (existing) {
      throw new AppError(409, "ALREADY_REVIEWED", "You have already reviewed this event");
    }

    try {
      const review = await prisma.review.create({
        data: {
          authorId,
          eventId,
          companyId: null,
          serviceOrderId: null,
          ratingOverall: input.ratingOverall,
          qualityScore: input.qualityScore ?? null,
          communicationScore: input.communicationScore ?? null,
          valueScore: input.valueScore ?? null,
          comment: input.comment ?? null,
        },
        include: {
          author: { select: { name: true } },
        },
      });

      // Notify organizer
      await notificationsService
        .notify(event.organizerId, {
          type: NotificationType.EVENT_REVIEW_SUBMITTED,
          ...notificationTemplates.eventReviewSubmitted(event.title, input.ratingOverall),
          actionUrl: `/events/${eventId}`,
        })
        .catch((err) => {
          console.error("[Reviews] Failed to notify organizer of new event review:", err);
        });

      return presentReview(review);
    } catch (err: any) {
      if (err.code === "P2002") {
        throw new AppError(409, "ALREADY_REVIEWED", "You have already reviewed this event");
      }
      throw err;
    }
  }

  /**
   * Organizer writes a review for a completed vendor service order.
   */
  async createCompanyReview(companyId: number, authorId: number, input: CreateCompanyReviewInput) {
    const company = await prisma.executionCompany.findUnique({
      where: { userId: companyId },
      select: { userId: true, companyName: true },
    });

    if (!company) {
      throw new AppError(404, "COMPANY_NOT_FOUND", "Company not found");
    }

    const order = await prisma.serviceOrder.findUnique({
      where: { id: input.serviceOrderId },
      include: {
        contract: {
          include: {
            quotation: {
              include: {
                request: { select: { organizerId: true } },
              },
            },
          },
        },
      },
    });

    if (
      !order ||
      order.status !== "COMPLETED" ||
      order.contract.quotation.request.organizerId !== authorId ||
      order.contract.quotation.companyId !== companyId
    ) {
      throw new AppError(
        403,
        "NOT_ELIGIBLE_TO_REVIEW",
        "Not eligible to review this service order"
      );
    }

    // Check if already reviewed for this service order
    const existing = await prisma.review.findUnique({
      where: { serviceOrderId: input.serviceOrderId },
    });

    if (existing) {
      throw new AppError(409, "ALREADY_REVIEWED", "This service order has already been reviewed");
    }

    try {
      const review = await prisma.review.create({
        data: {
          authorId,
          eventId: null,
          companyId,
          serviceOrderId: input.serviceOrderId,
          ratingOverall: input.ratingOverall,
          qualityScore: input.qualityScore,
          communicationScore: input.communicationScore,
          valueScore: input.valueScore,
          comment: input.comment ?? null,
        },
        include: {
          author: { select: { name: true } },
        },
      });

      // Notify vendor
      await notificationsService
        .notify(companyId, {
          type: NotificationType.VENDOR_REVIEW_SUBMITTED,
          ...notificationTemplates.vendorReviewSubmitted(order.orderNumber, input.ratingOverall),
          actionUrl: `/service-orders/${order.id}`,
        })
        .catch((err) => {
          console.error("[Reviews] Failed to notify vendor of new vendor review:", err);
        });

      return presentReview(review);
    } catch (err: any) {
      if (err.code === "P2002") {
        throw new AppError(409, "ALREADY_REVIEWED", "This service order has already been reviewed");
      }
      throw err;
    }
  }

  /**
   * Edit own review (author only; 404 for others).
   */
  async updateReview(id: number, authorId: number, input: UpdateReviewInput) {
    const review = await prisma.review.findUnique({
      where: { id },
      include: { author: { select: { name: true } } },
    });

    if (!review || review.authorId !== authorId) {
      throw new AppError(404, "REVIEW_NOT_FOUND", "Review not found");
    }

    const updated = await prisma.review.update({
      where: { id },
      data: {
        ...(input.ratingOverall !== undefined && { ratingOverall: input.ratingOverall }),
        ...(input.qualityScore !== undefined && { qualityScore: input.qualityScore }),
        ...(input.communicationScore !== undefined && { communicationScore: input.communicationScore }),
        ...(input.valueScore !== undefined && { valueScore: input.valueScore }),
        ...(input.comment !== undefined && { comment: input.comment }),
      },
      include: { author: { select: { name: true } } },
    });

    return presentReview(updated);
  }

  /**
   * Delete own review (author only; 404 for others).
   */
  async deleteReview(id: number, authorId: number) {
    const review = await prisma.review.findUnique({
      where: { id },
    });

    if (!review || review.authorId !== authorId) {
      throw new AppError(404, "REVIEW_NOT_FOUND", "Review not found");
    }

    await prisma.review.delete({ where: { id } });
    return { success: true };
  }

  /**
   * Admin delete review (moderation).
   */
  async deleteReviewAdmin(id: number) {
    const review = await prisma.review.findUnique({
      where: { id },
    });

    if (!review) {
      throw new AppError(404, "REVIEW_NOT_FOUND", "Review not found");
    }

    await prisma.review.delete({ where: { id } });
    return { success: true };
  }

  /**
   * Public list of reviews for an event (paginated, newest first).
   */
  async listEventReviews(eventId: number, query: ListReviewsQuery, viewer?: AuthenticatedUser) {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, status: true, organizerId: true },
    });

    if (!event) {
      throw new AppError(404, "EVENT_NOT_FOUND", "Event not found");
    }

    if (!["PUBLISHED", "ACTIVE", "COMPLETED"].includes(event.status)) {
      const isOwner = viewer && viewer.id === event.organizerId;
      const isAdmin = viewer && viewer.role === "ADMIN";
      if (!isOwner && !isAdmin) {
        throw new AppError(404, "EVENT_NOT_FOUND", "Event not found");
      }
    }

    const where = { eventId };
    const [rows, total] = await Promise.all([
      prisma.review.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        include: { author: { select: { name: true } } },
        ...toSkipTake(query),
      }),
      prisma.review.count({ where }),
    ]);

    const meta: PageMeta = { page: query.page, limit: query.limit, total };
    return { items: rows.map(presentReview), meta };
  }

  /**
   * Public list of reviews for a company (paginated, newest first).
   * Visible publicly only if company is VERIFIED; otherwise owner and admin only.
   */
  async listCompanyReviews(companyId: number, query: ListReviewsQuery, viewer?: AuthenticatedUser) {
    const company = await prisma.executionCompany.findUnique({
      where: { userId: companyId },
      select: { userId: true, verificationStatus: true },
    });

    if (!company) {
      throw new AppError(404, "COMPANY_NOT_FOUND", "Company not found");
    }

    const isOwner = viewer && viewer.id === companyId;
    const isAdmin = viewer && viewer.role === "ADMIN";
    if (company.verificationStatus !== "VERIFIED" && !isOwner && !isAdmin) {
      throw new AppError(404, "COMPANY_NOT_FOUND", "Company not found");
    }

    const where = { companyId };
    const [rows, total] = await Promise.all([
      prisma.review.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        include: { author: { select: { name: true } } },
        ...toSkipTake(query),
      }),
      prisma.review.count({ where }),
    ]);

    const meta: PageMeta = { page: query.page, limit: query.limit, total };
    return { items: rows.map(presentReview), meta };
  }

  /**
   * Vendor's own review feed.
   */
  async listVendorOwnReviews(vendorUserId: number, query: ListReviewsQuery) {
    const company = await prisma.executionCompany.findUnique({
      where: { userId: vendorUserId },
      select: { userId: true },
    });

    if (!company) {
      throw new AppError(403, "VENDOR_REQUIRED", "Only vendors can view their review feed");
    }

    const where = { companyId: vendorUserId };
    const [rows, total] = await Promise.all([
      prisma.review.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        include: { author: { select: { name: true } } },
        ...toSkipTake(query),
      }),
      prisma.review.count({ where }),
    ]);

    const meta: PageMeta = { page: query.page, limit: query.limit, total };
    return { items: rows.map(presentReview), meta };
  }

  /**
   * Aggregate rating average (1 decimal) and count for an event.
   */
  async getEventRatingSummary(eventId: number) {
    const stats = await prisma.review.aggregate({
      where: { eventId },
      _avg: { ratingOverall: true },
      _count: { id: true },
    });

    return {
      ratingAverage: stats._avg.ratingOverall != null ? Number(stats._avg.ratingOverall.toFixed(1)) : null,
      reviewsCount: stats._count.id,
    };
  }

  /**
   * Aggregate rating average (1 decimal) and count for a vendor company.
   */
  async getCompanyRatingSummary(companyId: number) {
    const stats = await prisma.review.aggregate({
      where: { companyId },
      _avg: { ratingOverall: true },
      _count: { id: true },
    });

    return {
      ratingAverage: stats._avg.ratingOverall != null ? Number(stats._avg.ratingOverall.toFixed(1)) : null,
      reviewsCount: stats._count.id,
    };
  }
}

export const reviewsService = new ReviewsService();
