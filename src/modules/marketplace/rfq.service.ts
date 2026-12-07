import { prisma } from "../../lib/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../common/errors.js";
import type { AuthenticatedUser } from "../../common/middleware/authenticate.js";
import type { createRfqSchema, updateRfqSchema, queryRfqSchema } from "./rfq.schemas.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";
import type { z } from "zod";

export type { AuthenticatedUser };

// ===========================================================================
// 1. RFQ (Service Request) Logic
// ===========================================================================

export async function createRfq(organizerId: number, data: z.infer<typeof createRfqSchema>) {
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
    throw new AppError(
      400,
      "INVALID_QUOTATION_DEADLINE",
      "Quotation deadline must be in the future"
    );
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
  const vendorUserIds = matchingVendors.map((m) => m.companyId).filter((id) => id !== organizerId);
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

export async function listRfqs(user: AuthenticatedUser, query: z.infer<typeof queryRfqSchema>) {
  const skip = (query.page - 1) * query.limit;
  const take = query.limit;

  let where: Prisma.ServiceRequestWhereInput = {};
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
      throw new AppError(403, "COMPANY_NOT_VERIFIED", "Company KYC must be VERIFIED to view RFQs");
    }

    // Available services from vendor catalog
    const catalogItems = await prisma.companyService.findMany({
      where: { companyId: user.id, isAvailable: true },
      select: { serviceId: true },
    });
    const catalogServiceIds = catalogItems.map((c) => c.serviceId);

    const vendorScope: Prisma.ServiceRequestWhereInput = {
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
    const { quotations: _quotations, _count, ...rest } = rfq;
    return {
      ...rest,
      quotationsCount: _count.quotations,
    };
  }

  if (user.role === "ORGANIZER") {
    if (rfq.organizerId !== user.id) {
      throw new AppError(404, "RFQ_NOT_FOUND", "RFQ not found");
    }
    const { quotations: _quotations, _count, ...rest } = rfq;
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
      throw new AppError(
        400,
        "INVALID_QUOTATION_DEADLINE",
        "Quotation deadline must be in the future"
      );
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
    throw new AppError(
      409,
      "INVALID_STATE_TRANSITION",
      `Cannot close an RFQ in status ${rfq.status}`
    );
  }

  return prisma.serviceRequest.findUniqueOrThrow({ where: { id } });
}

// ===========================================================================
// 2. Quotation Logic
// ===========================================================================
