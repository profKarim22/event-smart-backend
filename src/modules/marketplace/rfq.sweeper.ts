import { prisma } from "../../lib/prisma.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";

export interface RfqSweepResult {
  expiredRfqsCount: number;
  expiredQuotationsCount: number;
}

/**
 * Sweeper to automatically transition OPEN RFQs past their quotation deadline to EXPIRED,
 * and mark their PENDING quotations as EXPIRED.
 * Uses conditional atomic updates.
 */
export async function runRfqExpirySweep(now: Date = new Date()): Promise<RfqSweepResult> {
  // Find RFQs about to expire for notification
  const expiringRfqs = await prisma.serviceRequest.findMany({
    where: {
      status: "OPEN",
      quotationDeadline: { lte: now },
    },
    select: { id: true, title: true, organizerId: true },
  });

  // 1. Mark OPEN RFQs past quotation_deadline as EXPIRED
  const rfqResult = await prisma.serviceRequest.updateMany({
    where: {
      status: "OPEN",
      quotationDeadline: { lte: now },
    },
    data: {
      status: "EXPIRED",
    },
  });

  // 2. Mark any PENDING quotations of EXPIRED RFQs as EXPIRED
  const quotesResult = await prisma.quotation.updateMany({
    where: {
      status: "PENDING",
      request: {
        status: "EXPIRED",
      },
    },
    data: {
      status: "EXPIRED",
    },
  });

  // Notify organizers about their expired RFQs
  for (const rfq of expiringRfqs) {
    notificationsService
      .notify(rfq.organizerId, {
        type: NotificationType.RFQ_EXPIRED,
        ...notificationTemplates.rfqExpiredOrganizer(rfq.title, rfq.id),
      })
      .catch(() => {});
  }

  return {
    expiredRfqsCount: rfqResult.count,
    expiredQuotationsCount: quotesResult.count,
  };
}

export function startRfqExpirySweeper() {
  setInterval(async () => {
    try {
      await runRfqExpirySweep();
    } catch (err) {
      console.error("[Sweeper] Error in RFQ expiry sweep:", err);
    }
  }, 60 * 1000).unref();
}
