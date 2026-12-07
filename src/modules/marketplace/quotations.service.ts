import { prisma } from "../../lib/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../common/errors.js";
import type {
  createQuotationSchema,
  updateQuotationSchema,
  queryQuotationsSchema,
} from "./rfq.schemas.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";
import type { AuthenticatedUser } from "./rfq.service.js";
import type { z } from "zod";

export async function submitQuotation(
  vendorUserId: number,
  data: z.infer<typeof createQuotationSchema>
) {
  // Verified vendor only
  const company = await prisma.executionCompany.findUnique({
    where: { userId: vendorUserId },
  });
  if (!company || company.verificationStatus !== "VERIFIED") {
    throw new AppError(
      403,
      "COMPANY_NOT_VERIFIED",
      "Company KYC must be VERIFIED to submit quotations"
    );
  }

  const rfq = await prisma.serviceRequest.findUnique({
    where: { id: data.requestId },
  });
  if (!rfq) {
    throw new AppError(404, "RFQ_NOT_FOUND", "RFQ not found");
  }

  if (rfq.status !== "OPEN") {
    throw new AppError(
      409,
      "RFQ_NOT_OPEN",
      `RFQ is currently ${rfq.status}, not OPEN for quotations`
    );
  }

  if (new Date(rfq.quotationDeadline) <= new Date()) {
    throw new AppError(409, "RFQ_DEADLINE_PASSED", "Quotation deadline for this RFQ has passed");
  }

  // Vendor's catalog must contain RFQ's service
  const catalogItem = await prisma.companyService.findFirst({
    where: { companyId: vendorUserId, serviceId: rfq.serviceId, isAvailable: true },
  });
  if (!catalogItem) {
    throw new AppError(
      400,
      "SERVICE_NOT_IN_CATALOG",
      "Vendor does not offer the requested service in their catalog"
    );
  }

  try {
    const createdQuotation = await prisma.quotation.create({
      data: {
        requestId: data.requestId,
        companyId: vendorUserId,
        proposedPrice: data.proposedPrice,
        scopeOfWork: data.scopeOfWork,
        deliveryDays: data.deliveryDays,
        terms: data.terms || null,
        deliverablesJson: data.deliverables ?? null,
        status: "PENDING",
      },
      include: {
        company: {
          select: { companyName: true, location: true },
        },
      },
    });

    if (rfq.organizerId !== vendorUserId) {
      await notificationsService
        .notify(rfq.organizerId, {
          type: NotificationType.QUOTATION_SUBMITTED,
          ...notificationTemplates.quotationSubmittedOrganizer(
            rfq.title,
            rfq.id,
            createdQuotation.company.companyName
          ),
        })
        .catch(() => {});
    }

    return createdQuotation;
  } catch (err: unknown) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new AppError(
        409,
        "ALREADY_QUOTED",
        "Company has already submitted a quotation for this request"
      );
    }
    throw err;
  }
}

export async function updateQuotation(
  id: number,
  vendorUserId: number,
  data: z.infer<typeof updateQuotationSchema>
) {
  const quote = await prisma.quotation.findFirst({
    where: { id, companyId: vendorUserId },
    include: { request: true },
  });
  if (!quote) {
    throw new AppError(404, "QUOTATION_NOT_FOUND", "Quotation not found");
  }

  if (quote.status !== "PENDING") {
    throw new AppError(409, "QUOTATION_NOT_EDITABLE", "Only PENDING quotations can be modified");
  }

  if (quote.request.status !== "OPEN") {
    throw new AppError(409, "RFQ_NOT_OPEN", "RFQ is no longer OPEN");
  }

  if (new Date(quote.request.quotationDeadline) <= new Date()) {
    throw new AppError(409, "RFQ_DEADLINE_PASSED", "Quotation deadline for this RFQ has passed");
  }

  return prisma.quotation.update({
    where: { id },
    data: {
      proposedPrice: data.proposedPrice !== undefined ? data.proposedPrice : undefined,
      scopeOfWork: data.scopeOfWork ?? undefined,
      deliveryDays: data.deliveryDays ?? undefined,
      terms: data.terms !== undefined ? data.terms : undefined,
      deliverablesJson: data.deliverables !== undefined ? data.deliverables : undefined,
    },
  });
}

export async function withdrawQuotation(id: number, vendorUserId: number) {
  const res = await prisma.quotation.updateMany({
    where: { id, companyId: vendorUserId, status: "PENDING" },
    data: { status: "WITHDRAWN" },
  });

  if (res.count === 0) {
    const quote = await prisma.quotation.findFirst({ where: { id, companyId: vendorUserId } });
    if (!quote) {
      throw new AppError(404, "QUOTATION_NOT_FOUND", "Quotation not found");
    }
    throw new AppError(
      409,
      "INVALID_STATE_TRANSITION",
      `Only PENDING quotations can be withdrawn (current: ${quote.status})`
    );
  }

  return prisma.quotation.findUniqueOrThrow({ where: { id } });
}

export async function listMyQuotations(
  vendorUserId: number,
  query: z.infer<typeof queryQuotationsSchema>
) {
  const skip = (query.page - 1) * query.limit;
  const take = query.limit;

  const where: Prisma.QuotationWhereInput = { companyId: vendorUserId };
  if (query.status) where.status = query.status;

  const [total, items] = await Promise.all([
    prisma.quotation.count({ where }),
    prisma.quotation.findMany({
      where,
      skip,
      take,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: {
        request: {
          select: {
            id: true,
            title: true,
            status: true,
            executionDate: true,
            quotationDeadline: true,
            event: { select: { id: true, title: true } },
          },
        },
      },
    }),
  ]);

  return {
    items,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

export async function getRfqQuotationsComparison(
  rfqId: number,
  user: AuthenticatedUser,
  sort: "price" | "deliveryDays" | "rating" = "price"
) {
  const rfq = await prisma.serviceRequest.findUnique({
    where: { id: rfqId },
    select: { id: true, title: true, status: true, organizerId: true },
  });

  if (!rfq) {
    throw new AppError(404, "RFQ_NOT_FOUND", "RFQ not found");
  }

  if (user.role !== "ADMIN" && rfq.organizerId !== user.id) {
    throw new AppError(404, "RFQ_NOT_FOUND", "RFQ not found");
  }

  const rawQuotations = await prisma.quotation.findMany({
    where: {
      requestId: rfqId,
      status: { not: "WITHDRAWN" },
    },
    include: {
      company: {
        select: {
          companyName: true,
          location: true,
          verificationStatus: true,
        },
      },
    },
  });

  // Aggregate ratings for companies in quotations
  const companyIds = Array.from(new Set(rawQuotations.map((q) => q.companyId)));
  const reviewAggs =
    companyIds.length > 0
      ? await prisma.review.groupBy({
          by: ["companyId"],
          where: { companyId: { in: companyIds } },
          _avg: { ratingOverall: true },
          _count: { id: true },
        })
      : [];

  const ratingMap = new Map<number, { ratingAverage: number | null; reviewsCount: number }>();
  for (const agg of reviewAggs) {
    if (agg.companyId != null) {
      ratingMap.set(agg.companyId, {
        ratingAverage:
          agg._avg.ratingOverall != null ? Number(agg._avg.ratingOverall.toFixed(1)) : null,
        reviewsCount: agg._count.id,
      });
    }
  }

  let minPrice = Infinity;
  let minDays = Infinity;

  for (const q of rawQuotations) {
    const p = Number(q.proposedPrice);
    if (p < minPrice) minPrice = p;
    if (q.deliveryDays < minDays) minDays = q.deliveryDays;
  }

  const items = rawQuotations.map((q) => {
    const p = Number(q.proposedPrice);
    const ratingInfo = ratingMap.get(q.companyId) || { ratingAverage: null, reviewsCount: 0 };
    return {
      id: q.id,
      proposedPrice: p,
      deliveryDays: q.deliveryDays,
      scopeOfWork: q.scopeOfWork,
      terms: q.terms,
      deliverables: q.deliverablesJson,
      status: q.status,
      company: {
        name: q.company.companyName,
        location: q.company.location,
        verified: q.company.verificationStatus === "VERIFIED",
      },
      ratingAverage: ratingInfo.ratingAverage,
      reviewsCount: ratingInfo.reviewsCount,
      isCheapest: minPrice !== Infinity && p === minPrice,
      isFastest: minDays !== Infinity && q.deliveryDays === minDays,
      createdAt: q.createdAt,
    };
  });

  if (sort === "deliveryDays") {
    items.sort((a, b) => a.deliveryDays - b.deliveryDays);
  } else if (sort === "rating") {
    items.sort((a, b) => {
      const rateA = a.ratingAverage ?? 0;
      const rateB = b.ratingAverage ?? 0;
      if (rateB !== rateA) return rateB - rateA;
      return a.proposedPrice - b.proposedPrice;
    });
  } else {
    items.sort((a, b) => a.proposedPrice - b.proposedPrice);
  }

  return {
    rfq: {
      id: rfq.id,
      title: rfq.title,
      status: rfq.status,
    },
    quotations: items,
    meta: {
      total: items.length,
      cheapestPrice: minPrice === Infinity ? null : minPrice,
      fastestDeliveryDays: minDays === Infinity ? null : minDays,
    },
  };
}

// ===========================================================================
// 3. Awarding Logic
// ===========================================================================
