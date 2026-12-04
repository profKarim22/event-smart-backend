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

function stripHtml(text: string): string {
  return text.replace(/<[^>]*>/g, "").trim();
}

export async function createDispute(
  reporterId: number,
  data: z.infer<typeof createDisputeSchema>
) {
  const cleanReason = stripHtml(data.reason);
  const cleanDescription = stripHtml(data.description);
  if (cleanReason.length < 5) {
    throw new AppError(400, "VALIDATION_ERROR", "Reason must be at least 5 non-HTML characters");
  }
  if (cleanDescription.length < 10) {
    throw new AppError(400, "VALIDATION_ERROR", "Description must be at least 10 non-HTML characters");
  }

  let bookingId: number | null = data.bookingId ?? null;
  let serviceOrderId: number | null = data.serviceOrderId ?? null;
  let contractId: number | null = data.contractId ?? null;
  const counterpartyIds = new Set<number>();

  if (bookingId !== null) {
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { event: { select: { organizerId: true } } },
    });
    if (!booking || (booking.customerId !== reporterId && booking.event.organizerId !== reporterId)) {
      throw new AppError(404, "BOOKING_NOT_FOUND", "Booking not found");
    }
    if (booking.customerId === reporterId) counterpartyIds.add(booking.event.organizerId);
    if (booking.event.organizerId === reporterId) counterpartyIds.add(booking.customerId);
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
      throw new AppError(404, "ORDER_NOT_FOUND", "Service order not found");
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
      throw new AppError(404, "CONTRACT_NOT_FOUND", "Contract not found");
    }
    counterpartyIds.add(reporterId === organizerId ? vendorId : organizerId);
  }

  // Enforce maximum 5 OPEN disputes per user
  const openCount = await prisma.dispute.count({
    where: { reporterId, status: "OPEN" },
  });
  if (openCount >= 5) {
    throw new AppError(
      409,
      "MAX_OPEN_DISPUTES_EXCEEDED",
      "You already have the maximum of 5 open disputes"
    );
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
        reason: cleanReason,
        description: cleanDescription,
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
  const cleanNotes =
    data.resolutionNotes !== undefined
      ? stripHtml(data.resolutionNotes)
      : dispute.resolutionNotes;
  if (isTerminal && (!cleanNotes || cleanNotes.length < 3)) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "resolutionNotes (at least 3 non-HTML characters) is required when closing a dispute"
    );
  }

  const updated = await prisma.$transaction(async (tx) => {
    const updateRes = await tx.dispute.updateMany({
      where: { id: disputeId, status: dispute.status },
      data: {
        status: data.status,
        resolutionNotes: cleanNotes,
        resolvedById: isTerminal ? adminId : null,
        resolvedAt: isTerminal ? new Date() : null,
      },
    });
    if (updateRes.count !== 1) {
      throw new AppError(
        409,
        "INVALID_DISPUTE_TRANSITION",
        "Dispute status was concurrently modified"
      );
    }

    const res = await tx.dispute.findUniqueOrThrow({ where: { id: disputeId } });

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
    if (uid !== adminId) {
      await notificationsService.notify(uid, payload).catch(() => {});
    }
  }

  return updated;
}
