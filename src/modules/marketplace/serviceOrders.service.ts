import crypto from "node:crypto";
import { prisma } from "../../lib/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../common/errors.js";
import type {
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
import type { AuthenticatedUser } from "./rfq.service.js";
import type { z } from "zod";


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

  const where: Prisma.ServiceOrderWhereInput = {};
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
    const updateData: Prisma.ServiceOrderUpdateInput = { status: targetStatus };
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

