import type { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import type {
  createDisputeSchema,
  queryDisputesSchema,
  resolveDisputeSchema,
} from "./disputes.schemas.js";
import {
  validateDisputeTransition,
  type DisputeStatusType,
} from "./disputes.stateMachine.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";

export async function createDispute(
  reporterId: number,
  data: z.infer<typeof createDisputeSchema>
) {
  let bookingId: number | null = data.bookingId ?? null;
  let serviceOrderId: number | null = data.serviceOrderId ?? null;
  let contractId: number | null = data.contractId ?? null;
  const counterpartyIds = new Set<number>();

  if (bookingId !== null) {
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { event: { select: { organizerId: true } } },
    });
    if (!booking) {
      throw new AppError(404, "BOOKING_NOT_FOUND", "Booking not found");
    }
    const isCustomer = booking.customerId === reporterId;
    const isOrganizer = booking.event.organizerId === reporterId;
    if (!isCustomer && !isOrganizer) {
      throw new AppError(403, "FORBIDDEN", "You are not a party to this booking");
    }
    if (isCustomer) counterpartyIds.add(booking.event.organizerId);
    if (isOrganizer) counterpartyIds.add(booking.customerId);
  }

  if (serviceOrderId !== null) {
    const order = await prisma.serviceOrder.findUnique({
      where: { id: serviceOrderId },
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
    if (!order) {
      throw new AppError(404, "ORDER_NOT_FOUND", "Service order not found");
    }
    const organizerId = order.contract.quotation.request.organizerId;
    const vendorId = order.contract.quotation.companyId;
    if (reporterId !== organizerId && reporterId !== vendorId) {
      throw new AppError(403, "FORBIDDEN", "You are not a party to this service order");
    }
    contractId = order.contractId;
    counterpartyIds.add(reporterId === organizerId ? vendorId : organizerId);
  } else if (contractId !== null) {
    const contract = await prisma.contract.findUnique({
      where: { id: contractId },
      include: {
        quotation: {
          include: {
            request: { select: { organizerId: true } },
          },
        },
      },
    });
    if (!contract) {
      throw new AppError(404, "CONTRACT_NOT_FOUND", "Contract not found");
    }
    const organizerId = contract.quotation.request.organizerId;
    const vendorId = contract.quotation.companyId;
    if (reporterId !== organizerId && reporterId !== vendorId) {
      throw new AppError(403, "FORBIDDEN", "You are not a party to this contract");
    }
    counterpartyIds.add(reporterId === organizerId ? vendorId : organizerId);
  }

  // Prevent duplicate active dispute by same reporter on the same target
  const existing = await prisma.dispute.findFirst({
    where: {
      reporterId,
      status: { in: ["OPEN", "UNDER_REVIEW"] },
      ...(bookingId !== null ? { bookingId } : {}),
      ...(serviceOrderId !== null ? { serviceOrderId } : {}),
      ...(serviceOrderId === null && contractId !== null ? { contractId } : {}),
    },
  });
  if (existing) {
    throw new AppError(
      409,
      "DUPLICATE_DISPUTE",
      "An active dispute already exists for this item"
    );
  }

  const created = await prisma.$transaction(async (tx) => {
    const dispute = await tx.dispute.create({
      data: {
        reporterId,
        bookingId,
        serviceOrderId,
        contractId,
        reason: data.reason,
        description: data.description,
        status: "OPEN",
      },
    });

    if (contractId !== null) {
      await tx.contract.updateMany({
        where: { id: contractId, status: "ACTIVE" },
        data: { status: "DISPUTED" },
      });
    }

    return dispute;
  });

  // Notify counterparty & admins after commit (never rolls back dispute)
  const payload = {
    type: NotificationType.DISPUTE_OPENED,
    ...notificationTemplates.disputeOpened(created.id, created.reason),
  };
  for (const uid of counterpartyIds) {
    if (uid !== reporterId) {
      await notificationsService.notify(uid, payload).catch(() => {});
    }
  }
  const admins = await prisma.user.findMany({
    where: { role: { name: "ADMIN" }, status: "ACTIVE" },
    select: { id: true },
  });
  for (const admin of admins) {
    if (admin.id !== reporterId) {
      await notificationsService.notify(admin.id, payload).catch(() => {});
    }
  }

  return created;
}

export async function listMyDisputes(
  userId: number,
  query: z.infer<typeof queryDisputesSchema>
) {
  const skip = (query.page - 1) * query.limit;
  const where = {
    reporterId: userId,
    ...(query.status ? { status: query.status } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.dispute.findMany({
      where,
      skip,
      take: query.limit,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
    prisma.dispute.count({ where }),
  ]);

  return {
    items,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

export async function getDisputeById(
  userId: number,
  userRole: string,
  disputeId: number
) {
  const dispute = await prisma.dispute.findUnique({
    where: { id: disputeId },
    include: {
      reporter: { select: { id: true, name: true, email: true } },
      resolver: { select: { id: true, name: true, email: true } },
      booking: {
        select: {
          id: true,
          customerId: true,
          event: { select: { id: true, title: true, organizerId: true } },
        },
      },
      serviceOrder: {
        select: {
          id: true,
          orderNumber: true,
          status: true,
        },
      },
      contract: {
        select: {
          id: true,
          status: true,
          quotation: {
            select: {
              companyId: true,
              request: { select: { organizerId: true } },
            },
          },
        },
      },
    },
  });

  if (!dispute) {
    throw new AppError(404, "DISPUTE_NOT_FOUND", "Dispute not found");
  }

  const isAdmin = userRole === "ADMIN";
  const isReporter = dispute.reporterId === userId;
  const isBookingParty =
    dispute.booking &&
    (dispute.booking.customerId === userId ||
      dispute.booking.event.organizerId === userId);
  const isContractParty =
    dispute.contract &&
    (dispute.contract.quotation.companyId === userId ||
      dispute.contract.quotation.request.organizerId === userId);

  if (!isAdmin && !isReporter && !isBookingParty && !isContractParty) {
    throw new AppError(403, "FORBIDDEN", "You do not have access to this dispute");
  }

  return dispute;
}

export async function adminListDisputes(
  query: z.infer<typeof queryDisputesSchema>
) {
  const skip = (query.page - 1) * query.limit;
  const where = {
    ...(query.status ? { status: query.status } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.dispute.findMany({
      where,
      skip,
      take: query.limit,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: {
        reporter: { select: { id: true, name: true, email: true } },
      },
    }),
    prisma.dispute.count({ where }),
  ]);

  return {
    items,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

export async function adminResolveDispute(
  adminId: number,
  disputeId: number,
  data: z.infer<typeof resolveDisputeSchema>
) {
  const dispute = await prisma.dispute.findUnique({
    where: { id: disputeId },
    include: {
      booking: { select: { customerId: true, event: { select: { organizerId: true } } } },
      contract: {
        select: {
          id: true,
          status: true,
          quotation: {
            select: { companyId: true, request: { select: { organizerId: true } } },
          },
        },
      },
    },
  });

  if (!dispute) {
    throw new AppError(404, "DISPUTE_NOT_FOUND", "Dispute not found");
  }

  validateDisputeTransition(
    dispute.status as DisputeStatusType,
    data.status as DisputeStatusType
  );

  const isTerminal = data.status === "RESOLVED" || data.status === "DISMISSED";

  const updated = await prisma.$transaction(async (tx) => {
    const res = await tx.dispute.update({
      where: { id: disputeId },
      data: {
        status: data.status,
        resolutionNotes: data.resolutionNotes ?? dispute.resolutionNotes,
        resolvedById: isTerminal ? adminId : null,
        resolvedAt: isTerminal ? new Date() : null,
      },
    });

    if (
      data.status === "DISMISSED" &&
      dispute.contractId !== null &&
      dispute.contract?.status === "DISPUTED"
    ) {
      await tx.contract.updateMany({
        where: { id: dispute.contractId, status: "DISPUTED" },
        data: { status: "ACTIVE" },
      });
    }

    return res;
  });

  const recipients = new Set<number>([dispute.reporterId]);
  if (dispute.booking) {
    recipients.add(dispute.booking.customerId);
    recipients.add(dispute.booking.event.organizerId);
  }
  if (dispute.contract) {
    recipients.add(dispute.contract.quotation.companyId);
    recipients.add(dispute.contract.quotation.request.organizerId);
  }

  const payload = {
    type: NotificationType.DISPUTE_UPDATED,
    ...notificationTemplates.disputeUpdated(
      updated.id,
      updated.status,
      updated.resolutionNotes
    ),
  };
  for (const uid of recipients) {
    await notificationsService.notify(uid, payload).catch(() => {});
  }

  return updated;
}
