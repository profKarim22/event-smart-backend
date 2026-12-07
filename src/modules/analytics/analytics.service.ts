import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { Prisma } from "../../generated/prisma/client.js";
import { reviewsService } from "../reviews/reviews.service.js";
import { presentReview } from "../reviews/reviews.presenters.js";
import { getRequestMetrics } from "./analytics.middleware.js";
import { aiClient } from "../ai/aiClient.js";

export function getLast30DaysUtc(): string[] {
  const days: string[] = [];
  const now = new Date();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    days.push(d.toISOString().split("T")[0]);
  }
  return days;
}

/**
 * Recomputes event_analytics cache from source tables:
 * - revenue = sum of payments with status SUCCESS for that event's bookings (REFUNDED excluded automatically)
 * - bookings_count = bookings in CONFIRMED or COMPLETED
 * - checked_in_count = rows in checkins for that event
 * Views count is preserved.
 */
export async function refreshEventAnalytics(eventId: number): Promise<void> {
  const [bookingsCount, checkedInCount, paymentsAgg] = await Promise.all([
    // bookings in CONFIRMED or COMPLETED
    prisma.booking.count({
      where: {
        eventId,
        status: { in: ["CONFIRMED", "COMPLETED"] },
      },
    }),
    // rows in checkins for that event
    prisma.checkin.count({
      where: {
        ticket: {
          booking: { eventId },
        },
      },
    }),
    // sum of payments with status SUCCESS for that event's bookings
    prisma.payment.aggregate({
      where: {
        booking: { eventId },
        status: "SUCCESS",
      },
      _sum: { amount: true },
    }),
  ]);

  const revenue = paymentsAgg._sum.amount ?? new Prisma.Decimal(0);

  await prisma.eventAnalytics.upsert({
    where: { eventId },
    create: {
      eventId,
      viewsCount: 0,
      bookingsCount,
      checkedInCount,
      revenue,
    },
    update: {
      bookingsCount,
      checkedInCount,
      revenue,
    },
  });
}

export class AnalyticsService {
  /**
   * Vendor Dashboard: verified or unverified.
   */
  async getVendorDashboard(vendorUserId: number) {
    const company = await prisma.executionCompany.findUnique({
      where: { userId: vendorUserId },
      select: { userId: true, verificationStatus: true },
    });

    if (!company) {
      throw new AppError(403, "VENDOR_REQUIRED", "Only vendors have a dashboard");
    }

    // Unverified gets kycStatus and empty pipeline
    if (company.verificationStatus !== "VERIFIED") {
      return {
        kycStatus: company.verificationStatus,
        matchingOpenRfqs: 0,
        quotationsByStatus: {},
        winRate: 0,
        serviceOrdersByStatus: {},
        activeOrders: 0,
        completedRevenue: 0,
        ratingAverage: null,
        reviewsCount: 0,
        recentReviews: [],
      };
    }

    // Matching open RFQs, quotations, service orders, completed revenue, and reviews in parallel
    const [
      vendorServices,
      quoteStatusGroups,
      orderStatusGroups,
      completedOrders,
      ratingSummary,
      recentReviewsRows,
    ] = await Promise.all([
      prisma.companyService.findMany({
        where: { companyId: vendorUserId, isAvailable: true },
        select: { serviceId: true },
      }),
      prisma.quotation.groupBy({
        by: ["status"],
        where: { companyId: vendorUserId },
        _count: { id: true },
      }),
      prisma.serviceOrder.groupBy({
        by: ["status"],
        where: { contract: { quotation: { companyId: vendorUserId } } },
        _count: { id: true },
      }),
      prisma.serviceOrder.findMany({
        where: {
          contract: { quotation: { companyId: vendorUserId } },
          status: "COMPLETED",
        },
        include: {
          contract: {
            include: { quotation: { select: { proposedPrice: true } } },
          },
        },
      }),
      reviewsService.getCompanyRatingSummary(vendorUserId),
      prisma.review.findMany({
        where: { companyId: vendorUserId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 3,
        include: { author: { select: { name: true } } },
      }),
    ]);

    const serviceIds = vendorServices.map((s) => s.serviceId);

    const matchingOpenRfqs =
      serviceIds.length > 0
        ? await prisma.serviceRequest.count({
            where: {
              serviceId: { in: serviceIds },
              status: "OPEN",
            },
          })
        : 0;

    const quotationsByStatus: Record<string, number> = {};
    let acceptedQuotes = 0;
    let rejectedQuotes = 0;

    for (const g of quoteStatusGroups) {
      quotationsByStatus[g.status] = g._count.id;
      if (g.status === "ACCEPTED") acceptedQuotes = g._count.id;
      if (g.status === "REJECTED") rejectedQuotes = g._count.id;
    }

    // Win rate: accepted / (accepted + rejected)
    const decided = acceptedQuotes + rejectedQuotes;
    const winRate = decided > 0 ? Number((acceptedQuotes / decided).toFixed(2)) : 0;

    // Service orders by status
    const serviceOrdersByStatus: Record<string, number> = {};
    for (const g of orderStatusGroups) {
      serviceOrdersByStatus[g.status] = g._count.id;
    }

    // Active orders
    const activeOrders =
      (serviceOrdersByStatus["PENDING"] ?? 0) +
      (serviceOrdersByStatus["ACCEPTED"] ?? 0) +
      (serviceOrdersByStatus["IN_PROGRESS"] ?? 0);

    const completedRevenue = Number(
      completedOrders
        .reduce((sum, o) => sum + Number(o.contract.quotation.proposedPrice), 0)
        .toFixed(2)
    );

    const recentReviews = recentReviewsRows.map(presentReview);

    return {
      kycStatus: company.verificationStatus,
      matchingOpenRfqs,
      quotationsByStatus,
      winRate,
      serviceOrdersByStatus,
      activeOrders,
      completedRevenue,
      ratingAverage: ratingSummary.ratingAverage,
      reviewsCount: ratingSummary.reviewsCount,
      recentReviews,
    };
  }

  /**
   * Admin Analytics: platform-wide KPIs, aggregates & health.
   */
  async getAdminAnalytics() {
    const days30 = getLast30DaysUtc();
    const startDate = new Date(`${days30[0]}T00:00:00.000Z`);

    const [
      roles,
      usersRoleGroups,
      userStatusGroups,
      eventStatusGroups,
      companyVerificationGroups,
      bookingStatusGroups,
      ticketStatusGroups,
      paymentsAgg,
      rfqStatusGroups,
      orderStatusGroups,
      userDayRows,
      bookingDayRows,
    ] = await Promise.all([
      prisma.role.findMany({ select: { id: true, name: true } }),
      prisma.user.groupBy({
        by: ["roleId"],
        _count: { id: true },
      }),
      prisma.user.groupBy({
        by: ["status"],
        _count: { id: true },
      }),
      prisma.event.groupBy({
        by: ["status"],
        _count: { id: true },
      }),
      prisma.executionCompany.groupBy({
        by: ["verificationStatus"],
        _count: { userId: true },
      }),
      prisma.booking.groupBy({
        by: ["status"],
        _count: { id: true },
      }),
      prisma.ticket.groupBy({
        by: ["status"],
        _count: { id: true },
      }),
      prisma.payment.aggregate({
        where: { status: "SUCCESS" },
        _sum: { amount: true },
      }),
      prisma.serviceRequest.groupBy({
        by: ["status"],
        _count: { id: true },
      }),
      prisma.serviceOrder.groupBy({
        by: ["status"],
        _count: { id: true },
      }),
      prisma.$queryRaw<Array<{ d: string; cnt: bigint | number }>>`
        SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS d, COUNT(*) AS cnt
        FROM users
        WHERE created_at >= ${startDate}
        GROUP BY d
      `,
      prisma.$queryRaw<Array<{ d: string; cnt: bigint | number }>>`
        SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS d, COUNT(*) AS cnt
        FROM bookings
        WHERE created_at >= ${startDate}
        GROUP BY d
      `,
    ]);

    // 1. Users by role (join with role name)
    const roleIdToName = new Map(roles.map((r) => [r.id, r.name]));
    const usersByRole: Record<string, number> = {};
    for (const g of usersRoleGroups) {
      const roleName = roleIdToName.get(g.roleId) || String(g.roleId);
      usersByRole[roleName] = g._count.id;
    }

    // 2. Users by status
    const usersByStatus: Record<string, number> = {};
    for (const g of userStatusGroups) {
      usersByStatus[g.status] = g._count.id;
    }

    // 3. Events by status
    const eventsByStatus: Record<string, number> = {};
    for (const g of eventStatusGroups) {
      eventsByStatus[g.status] = g._count.id;
    }

    // 4. Verified companies & pending KYC
    let verifiedCompanies = 0;
    let pendingKyc = 0;
    for (const g of companyVerificationGroups) {
      if (g.verificationStatus === "VERIFIED") verifiedCompanies = g._count.userId;
      if (g.verificationStatus === "PENDING") pendingKyc = g._count.userId;
    }

    // 5. Bookings by status
    const bookingsByStatus: Record<string, number> = {};
    for (const g of bookingStatusGroups) {
      bookingsByStatus[g.status] = g._count.id;
    }

    // 6. Tickets sold & gross revenue
    let ticketsSold = 0;
    for (const g of ticketStatusGroups) {
      if (g.status !== "CANCELLED") ticketsSold += g._count.id;
    }
    const grossRevenue = Number((paymentsAgg._sum.amount ?? 0).toFixed(2));

    // 7. RFQs by status & Service Orders by status
    const rfqsByStatus: Record<string, number> = {};
    for (const g of rfqStatusGroups) {
      rfqsByStatus[g.status] = g._count.id;
    }

    const serviceOrdersByStatus: Record<string, number> = {};
    for (const g of orderStatusGroups) {
      serviceOrdersByStatus[g.status] = g._count.id;
    }

    // 8. Last 30 days (new users & bookings by day)
    const userDayCount = new Map<string, number>();
    const bookingDayCount = new Map<string, number>();
    for (const d of days30) {
      userDayCount.set(d, 0);
      bookingDayCount.set(d, 0);
    }

    for (const r of userDayRows) {
      if (userDayCount.has(r.d)) userDayCount.set(r.d, Number(r.cnt));
    }

    for (const r of bookingDayRows) {
      if (bookingDayCount.has(r.d)) bookingDayCount.set(r.d, Number(r.cnt));
    }

    const newUsersByDay = days30.map((d) => ({ date: d, count: userDayCount.get(d)! }));
    const bookingsByDay = days30.map((d) => ({ date: d, count: bookingDayCount.get(d)! }));

    // 9. Health & System Metrics
    const dbPingStart = Date.now();
    await prisma.$queryRaw`SELECT 1`;
    const dbPingMs = Date.now() - dbPingStart;

    const health = {
      uptimeSeconds: Math.floor(process.uptime()),
      memoryMb: Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(2)),
      dbPingMs,
      requests: getRequestMetrics(),
      ai: aiClient.getMetrics(),
    };

    return {
      usersByRole,
      usersByStatus,
      eventsByStatus,
      verifiedCompanies,
      pendingKyc,
      bookingsByStatus,
      ticketsSold,
      grossRevenue,
      rfqsByStatus,
      serviceOrdersByStatus,
      last30Days: {
        newUsersByDay,
        bookingsByDay,
      },
      health,
    };
  }
}

export const analyticsService = new AnalyticsService();

