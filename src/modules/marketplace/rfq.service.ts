import crypto from "node:crypto";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import type {
  createRfqSchema,
  updateRfqSchema,
  queryRfqSchema,
  createQuotationSchema,
  updateQuotationSchema,
  queryQuotationsSchema,
  selectVendorSchema,
  queryServiceOrdersSchema,
} from "./rfq.schemas.js";
import {
  validateServiceOrderTransition,
  type ServiceOrderStatusType,
} from "./serviceOrders.stateMachine.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";
import type { z } from "zod";

export interface AuthenticatedUser {
  id: number;
  email: string;
  role: string;
  status: string;
}

// ===========================================================================
// 1. RFQ (Service Request) Logic
// ===========================================================================

export async function createRfq(
  organizerId: number,
  data: z.infer<typeof createRfqSchema>
) {
  // 1. Event must belong to organizer and not be CANCELLED or COMPLETED
  const event = await prisma.event.findFirst({
    where: { id: data.eventId, organizerId },
  });
  if (!event) {
    throw new AppError(404, "EVENT_NOT_FOUND", "Event not found or does not belong to you");
  }
  if (event.status === "CANCELLED" || event.status === "COMPLETED") {
    throw new AppError(400, "EVENT_INACTIVE", `Cannot create an RFQ for a ${event.status} event`);
  }

  // 2. Service must exist in taxonomy
  const service = await prisma.service.findUnique({
    where: { id: data.serviceId },
  });
  if (!service) {
    throw new AppError(404, "SERVICE_NOT_FOUND", "Service does not exist");
  }

  // 3. Date rules
  const now = new Date();
  const execDate = new Date(data.executionDate);
  const deadlineDate = new Date(data.quotationDeadline);

  if (execDate <= now) {
    throw new AppError(400, "INVALID_EXECUTION_DATE", "Execution date must be in the future");
  }
  if (execDate > new Date(event.endAt)) {
    throw new AppError(
      400,
      "EXECUTION_AFTER_EVENT_END",
      "Execution date cannot be after the event's end date"
    );
  }
  if (deadlineDate <= now) {
    throw new AppError(400, "INVALID_QUOTATION_DEADLINE", "Quotation deadline must be in the future");
  }
  if (deadlineDate >= execDate) {
    throw new AppError(
      400,
      "DEADLINE_AFTER_EXECUTION",
      "Quotation deadline must be strictly before the execution date"
    );
  }

  const rfq = await prisma.serviceRequest.create({
    data: {
      organizerId,
      eventId: data.eventId,
      serviceId: data.serviceId,
      title: data.title,
      requirementsText: data.requirementsText,
      estimatedBudget: data.estimatedBudget !== undefined ? data.estimatedBudget : null,
      executionDate: execDate,
      quotationDeadline: deadlineDate,
      status: "OPEN",
    },
    include: {
      event: { select: { id: true, title: true } },
      service: { select: { id: true, name: true } },
    },
  });

  // Notify verified vendors whose catalog offers this service
  const matchingVendors = await prisma.companyService.findMany({
    where: {
      serviceId: data.serviceId,
      isAvailable: true,
      company: {
        verificationStatus: "VERIFIED",
        user: { status: { not: "SUSPENDED" } },
      },
    },
    select: { companyId: true },
  });
  const vendorUserIds = matchingVendors
    .map((m) => m.companyId)
    .filter((id) => id !== organizerId);
  if (vendorUserIds.length > 0) {
    await notificationsService
      .notifyMany(vendorUserIds, {
        type: NotificationType.RFQ_CREATED,
        ...notificationTemplates.rfqCreatedVendor(rfq.title, rfq.id),
      })
      .catch(() => {});
  }

  return rfq;
}

export async function listRfqs(
  user: AuthenticatedUser,
  query: z.infer<typeof queryRfqSchema>
) {
  const skip = (query.page - 1) * query.limit;
  const take = query.limit;

  let where: any = {};
  let includeQuotationsCount = false;

  if (user.role === "ORGANIZER") {
    where.organizerId = user.id;
    if (query.status) where.status = query.status;
    includeQuotationsCount = true;
  } else if (user.role === "VENDOR") {
    // Verified vendor only
    const company = await prisma.executionCompany.findUnique({
      where: { userId: user.id },
    });
    if (!company || company.verificationStatus !== "VERIFIED") {
      throw new AppError(
        403,
        "COMPANY_NOT_VERIFIED",
        "Company KYC must be VERIFIED to view RFQs"
      );
    }

    // Available services from vendor catalog
    const catalogItems = await prisma.companyService.findMany({
      where: { companyId: user.id, isAvailable: true },
      select: { serviceId: true },
    });
    const catalogServiceIds = catalogItems.map((c) => c.serviceId);

    const vendorScope: any = {
      OR: [
        {
          status: "OPEN",
          serviceId: { in: catalogServiceIds },
        },
        {
          quotations: {
            some: { companyId: user.id },
          },
        },
      ],
    };

    if (query.status) {
      where = { AND: [vendorScope, { status: query.status }] };
    } else {
      where = vendorScope;
    }
    // Never include quotationsCount for vendor
    includeQuotationsCount = false;
  } else if (user.role === "ADMIN") {
    if (query.status) where.status = query.status;
    includeQuotationsCount = true;
  } else {
    throw new AppError(403, "FORBIDDEN", "You do not have permission to view RFQs");
  }

  const [total, items] = await Promise.all([
    prisma.serviceRequest.count({ where }),
    prisma.serviceRequest.findMany({
      where,
      skip,
      take,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: {
        event: { select: { id: true, title: true } },
        service: { select: { id: true, name: true } },
        _count: { select: { quotations: true } },
      },
    }),
  ]);

  const mappedItems = items.map((item) => {
    const { _count, ...rest } = item;
    if (includeQuotationsCount) {
      return {
        ...rest,
        quotationsCount: _count.quotations,
      };
    }
    return rest;
  });

  return {
    items: mappedItems,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

export async function getRfqById(id: number, user: AuthenticatedUser) {
  const rfq = await prisma.serviceRequest.findUnique({
    where: { id },
    include: {
      event: { select: { id: true, title: true, status: true, endAt: true } },
      service: { select: { id: true, name: true } },
      organizer: { select: { userId: true, organizationName: true } },
      _count: { select: { quotations: true } },
      quotations: {
        where: { companyId: user.id },
        select: {
          id: true,
          proposedPrice: true,
          scopeOfWork: true,
          deliveryDays: true,
          terms: true,
          deliverablesJson: true,
          status: true,
          createdAt: true,
        },
      },
    },
  });

  if (!rfq) {
    throw new AppError(404, "RFQ_NOT_FOUND", "RFQ not found");
  }

  // Authorization check
  if (user.role === "ADMIN") {
    const { quotations, _count, ...rest } = rfq;
    return {
      ...rest,
      quotationsCount: _count.quotations,
    };
  }

  if (user.role === "ORGANIZER") {
    if (rfq.organizerId !== user.id) {
      throw new AppError(404, "RFQ_NOT_FOUND", "RFQ not found");
    }
    const { quotations, _count, ...rest } = rfq;
    return {
      ...rest,
      quotationsCount: _count.quotations,
    };
  }

  if (user.role === "VENDOR") {
    const company = await prisma.executionCompany.findUnique({
      where: { userId: user.id },
    });
    if (!company || company.verificationStatus !== "VERIFIED") {
      throw new AppError(403, "COMPANY_NOT_VERIFIED", "Company must be VERIFIED to view RFQs");
    }

    const inCatalog = await prisma.companyService.findFirst({
      where: { companyId: user.id, serviceId: rfq.serviceId, isAvailable: true },
    });
    const hasQuoted = rfq.quotations.length > 0;

    if (!inCatalog && !hasQuoted) {
      throw new AppError(404, "RFQ_NOT_FOUND", "RFQ not found or service not in your catalog");
    }

    const { _count, quotations, ...rest } = rfq;
    return {
      ...rest,
      myQuotation: quotations[0] || null,
    };
  }

  throw new AppError(403, "FORBIDDEN", "Forbidden");
}

export async function updateRfq(
  id: number,
  organizerId: number,
  data: z.infer<typeof updateRfqSchema>
) {
  const rfq = await prisma.serviceRequest.findFirst({
    where: { id, organizerId },
    include: {
      event: { select: { id: true, endAt: true } },
      _count: { select: { quotations: true } },
    },
  });

  if (!rfq) {
    throw new AppError(404, "RFQ_NOT_FOUND", "RFQ not found or does not belong to you");
  }

  if (rfq.status !== "OPEN" || rfq._count.quotations > 0) {
    throw new AppError(
      409,
      "RFQ_NOT_EDITABLE",
      "Cannot edit an RFQ that is not OPEN or already has quotations"
    );
  }

  const now = new Date();
  const execDate = data.executionDate ? new Date(data.executionDate) : rfq.executionDate;
  const deadlineDate = data.quotationDeadline
    ? new Date(data.quotationDeadline)
    : rfq.quotationDeadline;

  if (data.executionDate) {
    if (execDate <= now) {
      throw new AppError(400, "INVALID_EXECUTION_DATE", "Execution date must be in the future");
    }
    if (execDate > new Date(rfq.event.endAt)) {
      throw new AppError(
        400,
        "EXECUTION_AFTER_EVENT_END",
        "Execution date cannot be after the event's end date"
      );
    }
  }

  if (data.quotationDeadline) {
    if (deadlineDate <= now) {
      throw new AppError(400, "INVALID_QUOTATION_DEADLINE", "Quotation deadline must be in the future");
    }
  }

  if (deadlineDate >= execDate) {
    throw new AppError(
      400,
      "DEADLINE_AFTER_EXECUTION",
      "Quotation deadline must be strictly before execution date"
    );
  }

  return prisma.serviceRequest.update({
    where: { id },
    data: {
      title: data.title ?? undefined,
      requirementsText: data.requirementsText ?? undefined,
      estimatedBudget: data.estimatedBudget !== undefined ? data.estimatedBudget : undefined,
      executionDate: data.executionDate ? execDate : undefined,
      quotationDeadline: data.quotationDeadline ? deadlineDate : undefined,
    },
  });
}

export async function closeRfq(id: number, organizerId: number) {
  const result = await prisma.serviceRequest.updateMany({
    where: { id, organizerId, status: "OPEN" },
    data: { status: "CLOSED" },
  });

  if (result.count === 0) {
    const rfq = await prisma.serviceRequest.findFirst({ where: { id, organizerId } });
    if (!rfq) {
      throw new AppError(404, "RFQ_NOT_FOUND", "RFQ not found or does not belong to you");
    }
    throw new AppError(409, "INVALID_STATE_TRANSITION", `Cannot close an RFQ in status ${rfq.status}`);
  }

  return prisma.serviceRequest.findUniqueOrThrow({ where: { id } });
}

// ===========================================================================
// 2. Quotation Logic
// ===========================================================================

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
    throw new AppError(409, "RFQ_NOT_OPEN", `RFQ is currently ${rfq.status}, not OPEN for quotations`);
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
  } catch (err: any) {
    if (err.code === "P2002") {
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

  const where: any = { companyId: vendorUserId };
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
  const reviewAggs = companyIds.length > 0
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
        ratingAverage: agg._avg.ratingOverall != null ? Number(agg._avg.ratingOverall.toFixed(1)) : null,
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

export async function selectVendor(
  rfqId: number,
  organizerId: number,
  data: z.infer<typeof selectVendorSchema>
) {
  const awardResult = await prisma.$transaction(async (tx) => {
    // 1. Conditional update on RFQ (OPEN or CLOSED -> AWARDED)
    const rfqUpdate = await tx.serviceRequest.updateMany({
      where: {
        id: rfqId,
        organizerId,
        status: { in: ["OPEN", "CLOSED"] },
      },
      data: { status: "AWARDED" },
    });

    if (rfqUpdate.count === 0) {
      const existingRfq = await tx.serviceRequest.findFirst({ where: { id: rfqId, organizerId } });
      if (!existingRfq) {
        throw new AppError(404, "RFQ_NOT_FOUND", "RFQ not found or does not belong to you");
      }
      throw new AppError(
        409,
        "RFQ_NOT_AWARDABLE",
        `RFQ is in status ${existingRfq.status} and cannot be awarded`
      );
    }

    // 2. Conditional update on Chosen Quotation (PENDING -> ACCEPTED)
    const quoteUpdate = await tx.quotation.updateMany({
      where: {
        id: data.quotationId,
        requestId: rfqId,
        status: "PENDING",
      },
      data: { status: "ACCEPTED" },
    });

    if (quoteUpdate.count === 0) {
      const existingQuote = await tx.quotation.findFirst({
        where: { id: data.quotationId, requestId: rfqId },
      });
      if (!existingQuote) {
        throw new AppError(404, "QUOTATION_NOT_FOUND", "Quotation does not belong to this RFQ");
      }
      throw new AppError(
        409,
        "INVALID_QUOTATION",
        `Quotation is in status ${existingQuote.status} and cannot be selected`
      );
    }

    // 3. Every other PENDING quotation of this RFQ -> REJECTED
    await tx.quotation.updateMany({
      where: {
        requestId: rfqId,
        id: { not: data.quotationId },
        status: "PENDING",
      },
      data: { status: "REJECTED" },
    });

    // 4. Fetch chosen quotation terms
    const chosenQuote = await tx.quotation.findUniqueOrThrow({
      where: { id: data.quotationId },
    });
    const finalTerms = data.termsText?.trim() || chosenQuote.terms || chosenQuote.scopeOfWork;

    // 5. Create Contract (ACTIVE)
    const contract = await tx.contract.create({
      data: {
        quotationId: data.quotationId,
        termsText: finalTerms,
        status: "ACTIVE",
      },
    });

    // 6. Generate orderNumber: SO- followed by 8 uppercase alphanumerics from crypto
    const orderNumber = `SO-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

    // 7. Create ServiceOrder (PENDING)
    const order = await tx.serviceOrder.create({
      data: {
        contractId: contract.id,
        orderNumber,
        status: "PENDING",
      },
    });

    const updatedRfq = await tx.serviceRequest.findUniqueOrThrow({
      where: { id: rfqId },
    });

    return {
      rfq: updatedRfq,
      contract,
      order,
      winningVendorId: chosenQuote.companyId,
    };
  });

  // Notify winning vendor
  if (awardResult.winningVendorId !== organizerId) {
    await notificationsService
      .notify(awardResult.winningVendorId, {
        type: NotificationType.CONTRACT_AWARDED,
        ...notificationTemplates.contractAwardedVendor(
          awardResult.rfq.title,
          awardResult.order.orderNumber
        ),
      })
      .catch(() => {});
  }

  // Notify other rejected quoting vendors
  const otherQuotes = await prisma.quotation.findMany({
    where: {
      requestId: rfqId,
      companyId: { not: awardResult.winningVendorId },
    },
    select: { companyId: true },
  });
  const otherVendorIds = Array.from(
    new Set(otherQuotes.map((q) => q.companyId).filter((id) => id !== organizerId))
  );
  if (otherVendorIds.length > 0) {
    await notificationsService
      .notifyMany(otherVendorIds, {
        type: NotificationType.QUOTATION_REJECTED,
        ...notificationTemplates.quotationRejectedVendor(awardResult.rfq.title),
      })
      .catch(() => {});
  }

  return {
    rfq: awardResult.rfq,
    contract: awardResult.contract,
    order: awardResult.order,
  };
}

// ===========================================================================
// 4. Service Orders Logic
// ===========================================================================

export async function listServiceOrders(
  user: AuthenticatedUser,
  query: z.infer<typeof queryServiceOrdersSchema>
) {
  const skip = (query.page - 1) * query.limit;
  const take = query.limit;

  let where: any = {};
  if (query.status) where.status = query.status;

  if (user.role === "ORGANIZER") {
    where.contract = {
      quotation: {
        request: { organizerId: user.id },
      },
    };
  } else if (user.role === "VENDOR") {
    where.contract = {
      quotation: {
        companyId: user.id,
      },
    };
  } else if (user.role === "ADMIN") {
    // Admin sees all
  } else {
    throw new AppError(403, "FORBIDDEN", "Forbidden");
  }

  const [total, items] = await Promise.all([
    prisma.serviceOrder.count({ where }),
    prisma.serviceOrder.findMany({
      where,
      skip,
      take,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: {
        contract: {
          include: {
            quotation: {
              include: {
                request: {
                  select: {
                    id: true,
                    title: true,
                    organizer: { select: { organizationName: true } },
                    event: { select: { id: true, title: true } },
                  },
                },
                company: { select: { companyName: true, location: true } },
              },
            },
          },
        },
      },
    }),
  ]);

  const mapped = items.map((order) => {
    const q = order.contract.quotation;
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      completionDate: order.completionDate,
      createdAt: order.createdAt,
      contractId: order.contractId,
      contractStatus: order.contract.status,
      rfqTitle: q.request.title,
      eventTitle: q.request.event.title,
      vendorName: q.company.companyName,
      organizerName: q.request.organizer.organizationName,
      proposedPrice: Number(q.proposedPrice),
      deliveryDays: q.deliveryDays,
    };
  });

  return {
    items: mapped,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

export async function getServiceOrderById(id: number, user: AuthenticatedUser) {
  const order = await prisma.serviceOrder.findUnique({
    where: { id },
    include: {
      contract: {
        include: {
          quotation: {
            include: {
              request: {
                include: {
                  organizer: { select: { organizationName: true } },
                  event: { select: { id: true, title: true } },
                },
              },
              company: { select: { companyName: true, location: true } },
            },
          },
        },
      },
    },
  });

  if (!order) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Service order not found");
  }

  const q = order.contract.quotation;
  const isOrganizer = q.request.organizerId === user.id;
  const isVendor = q.companyId === user.id;
  const isAdmin = user.role === "ADMIN";

  if (!isOrganizer && !isVendor && !isAdmin) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Service order not found");
  }

  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    completionDate: order.completionDate,
    createdAt: order.createdAt,
    contract: {
      id: order.contract.id,
      status: order.contract.status,
      termsText: order.contract.termsText,
    },
    quotation: {
      id: q.id,
      proposedPrice: Number(q.proposedPrice),
      deliveryDays: q.deliveryDays,
      scopeOfWork: q.scopeOfWork,
      terms: q.terms,
    },
    rfq: {
      id: q.request.id,
      title: q.request.title,
    },
    event: {
      id: q.request.event.id,
      title: q.request.event.title,
    },
    party: isVendor
      ? { role: "ORGANIZER", name: q.request.organizer.organizationName }
      : { role: "VENDOR", name: q.company.companyName, location: q.company.location },
  };
}

export async function updateServiceOrderStatus(
  id: number,
  user: AuthenticatedUser,
  targetStatus: ServiceOrderStatusType
) {
  const order = await prisma.serviceOrder.findUnique({
    where: { id },
    include: {
      contract: {
        include: {
          quotation: {
            include: {
              request: true,
            },
          },
        },
      },
    },
  });

  if (!order) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Service order not found");
  }

  const q = order.contract.quotation;
  let actorRole: "ORGANIZER" | "VENDOR" | "ADMIN";

  if (user.role === "ADMIN") {
    actorRole = "ADMIN";
  } else if (q.request.organizerId === user.id) {
    actorRole = "ORGANIZER";
  } else if (q.companyId === user.id) {
    actorRole = "VENDOR";
  } else {
    throw new AppError(404, "ORDER_NOT_FOUND", "Service order not found");
  }

  // Validate state machine transition & role permission
  validateServiceOrderTransition(order.status, targetStatus, actorRole);

  const updatedOrder = await prisma.$transaction(async (tx) => {
    const updateData: any = { status: targetStatus };
    if (targetStatus === "COMPLETED") {
      updateData.completionDate = new Date();
    }

    const res = await tx.serviceOrder.updateMany({
      where: { id, status: order.status },
      data: updateData,
    });

    if (res.count === 0) {
      throw new AppError(409, "CONCURRENT_CONFLICT", "Service order status was updated concurrently");
    }

    // On COMPLETED: Contract becomes FULFILLED
    if (targetStatus === "COMPLETED") {
      await tx.contract.update({
        where: { id: order.contractId },
        data: { status: "FULFILLED" },
      });
    }

    // On CANCELLED: Contract becomes CANCELLED
    if (targetStatus === "CANCELLED") {
      await tx.contract.update({
        where: { id: order.contractId },
        data: { status: "CANCELLED" },
      });
    }

    return tx.serviceOrder.findUniqueOrThrow({
      where: { id },
      include: {
        contract: true,
      },
    });
  });

  // Notify other party
  const targetUserIds: number[] = [];
  if (actorRole === "ORGANIZER") {
    targetUserIds.push(q.companyId);
  } else if (actorRole === "VENDOR") {
    targetUserIds.push(q.request.organizerId);
  } else {
    targetUserIds.push(q.companyId, q.request.organizerId);
  }
  const filteredTargetIds = Array.from(new Set(targetUserIds)).filter((tid) => tid !== user.id);
  if (filteredTargetIds.length > 0) {
    await notificationsService
      .notifyMany(filteredTargetIds, {
        type: NotificationType.ORDER_STATUS_CHANGED,
        ...notificationTemplates.orderStatusChanged(
          order.orderNumber,
          targetStatus,
          actorRole
        ),
      })
      .catch(() => {});
  }

  return updatedOrder;
}
