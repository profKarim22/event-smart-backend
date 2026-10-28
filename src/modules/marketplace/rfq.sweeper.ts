import { prisma } from "../../lib/prisma.js";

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
