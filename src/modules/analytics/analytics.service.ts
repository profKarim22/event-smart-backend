import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { Prisma } from "../../generated/prisma/client.js";
import { reviewsService, presentReview } from "../reviews/reviews.service.js";
import { getRequestMetrics } from "./analytics.middleware.js";
import { aiClient } from "../ai/aiClient.js";

/**
 * Generates an array of YYYY-MM-DD strings for the last 30 calendar days in UTC.
 */
function getLast30DaysUtc(): string[] {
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
   * Organizer Dashboard: own data only.
   */
  async getOrganizerDashboard(organizerId: number) {
    // 1. Events by status
    const eventsStatusGroups = await prisma.event.groupBy({
      by: ["status"],
      where: { organizerId },
      _count: { id: true },
    });
    const eventsByStatus: Record<string, number> = {};
    for (const g of eventsStatusGroups) {
      eventsByStatus[g.status] = g._count.id;
    }

    // 2. Tickets sold (all active tickets across confirmed/completed bookings of this organizer)
    const ticketsSold = await prisma.ticket.count({
      where: {
        booking: {
          event: { organizerId },
          status: { in: ["CONFIRMED", "COMPLETED"] },
        },
        status: { not: "CANCELLED" },
      },
    });

    // 3. Revenue (sum of SUCCESS payments for organizer's events)
    const paymentsAgg = await prisma.payment.aggregate({
      where: {
        booking: {
          event: { organizerId },
        },
        status: "SUCCESS",
      },
      _sum: { amount: true },
    });
    const revenue = Number((paymentsAgg._sum.amount ?? 0).toFixed(2));

    // 4. Checked-in total
    const checkedInTotal = await prisma.checkin.count({
      where: {
        ticket: {
          booking: {
            event: { organizerId },
          },
        },
      },
    });

    // 5. Attendance rate
    const attendanceRate = ticketsSold > 0 ? Number((checkedInTotal / ticketsSold).toFixed(2)) : 0;

    // 6. Marketplace pipeline counts
    const [openRfqs, quotationsAwaitingDecision, activeServiceOrders] = await Promise.all([
      prisma.serviceRequest.count({
        where: { organizerId, status: "OPEN" },
      }),
      prisma.quotation.count({
        where: {
          request: { organizerId },
          status: "PENDING",
        },
      }),
      prisma.serviceOrder.count({
        where: {
          contract: { quotation: { request: { organizerId } } },
          status: { in: ["PENDING", "ACCEPTED", "IN_PROGRESS"] },
        },
      }),
    ]);

    // 7. Upcoming events (next 5 by start date)
    const upcomingEvents = await prisma.event.findMany({
      where: {
        organizerId,
        status: { in: ["PUBLISHED", "ACTIVE"] },
      },
      orderBy: { startAt: "asc" },
      take: 5,
      select: {
        id: true,
        title: true,
        startAt: true,
        status: true,
        capacity: true,
      },
    });

    // 8. Live attendance for each ACTIVE event
    const activeEvents = await prisma.event.findMany({
      where: { organizerId, status: "ACTIVE" },
      select: { id: true, title: true, capacity: true },
    });

    const liveAttendance = await Promise.all(
      activeEvents.map(async (ev) => {
        const checkedIn = await prisma.checkin.count({
          where: {
            ticket: {
              booking: { eventId: ev.id },
            },
          },
        });
        return {
          eventId: ev.id,
          title: ev.title,
          checkedIn,
          capacity: ev.capacity,
        };
      })
    );

    // 9. Top 5 events by revenue
    const allOrganizerEvents = await prisma.event.findMany({
      where: { organizerId },
      select: {
        id: true,
        title: true,
        status: true,
        analytics: { select: { viewsCount: true } },
      },
    });

    const eventStats = await Promise.all(
      allOrganizerEvents.map(async (ev) => {
        const [bookingsCount, checkedIn, revAgg] = await Promise.all([
          prisma.booking.count({
            where: { eventId: ev.id, status: { in: ["CONFIRMED", "COMPLETED"] } },
          }),
          prisma.checkin.count({
            where: { ticket: { booking: { eventId: ev.id } } },
          }),
          prisma.payment.aggregate({
            where: { booking: { eventId: ev.id }, status: "SUCCESS" },
            _sum: { amount: true },
          }),
        ]);

        const evRev = Number((revAgg._sum.amount ?? 0).toFixed(2));
        return {
          eventId: ev.id,
          title: ev.title,
          views: ev.analytics?.viewsCount ?? 0,
          bookings: bookingsCount,
          revenue: evRev,
          checkedIn,
        };
      })
    );

    eventStats.sort((a, b) => b.revenue - a.revenue);
    const topEvents = eventStats.slice(0, 5);

    return {
      eventsByStatus,
      ticketsSold,
      revenue,
      checkedInTotal,
      attendanceRate,
      openRfqs,
      quotationsAwaitingDecision,
      activeServiceOrders,
      upcomingEvents,
      liveAttendance,
      topEvents,
    };
  }

  /**
   * Organizer Event Analytics: owner only.
   */
  async getOrganizerEventAnalytics(eventId: number, organizerId: number) {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      include: {
        analytics: true,
        ticketTypes: true,
      },
    });

    if (!event || event.organizerId !== organizerId) {
      throw new AppError(404, "EVENT_NOT_FOUND", "Event not found");
    }

    const [bookingsCount, checkedIn, revAgg] = await Promise.all([
      prisma.booking.count({
        where: { eventId, status: { in: ["CONFIRMED", "COMPLETED"] } },
      }),
      prisma.checkin.count({
        where: { ticket: { booking: { eventId } } },
      }),
      prisma.payment.aggregate({
        where: { booking: { eventId }, status: "SUCCESS" },
        _sum: { amount: true },
      }),
    ]);

    const revenue = Number((revAgg._sum.amount ?? 0).toFixed(2));

    // Tickets sold by type (active tickets across confirmed/completed bookings)
    const ticketsSoldGroups = await prisma.ticket.groupBy({
      by: ["ticketTypeId"],
      where: {
        ticketTypeId: { in: event.ticketTypes.map((t) => t.id) },
        status: { not: "CANCELLED" },
        booking: { status: { in: ["CONFIRMED", "COMPLETED"] } },
      },
      _count: { id: true },
    });
    const soldMap = new Map(ticketsSoldGroups.map((g) => [g.ticketTypeId, g._count.id]));

    const ticketsSoldByType = event.ticketTypes.map((t) => ({
      id: t.id,
      name: t.name,
      sold: soldMap.get(t.id) ?? 0,
      capacity: t.capacity,
    }));

    const totalSold = ticketsSoldByType.reduce((sum, t) => sum + t.sold, 0);
    const attendanceRate = totalSold > 0 ? Number((checkedIn / totalSold).toFixed(2)) : 0;

    // Sales by day (last 30 days UTC, zero-filled)
    const days30 = getLast30DaysUtc();
    const startDate = new Date(`${days30[0]}T00:00:00.000Z`);

    const recentPayments = await prisma.payment.findMany({
      where: {
        booking: { eventId },
        status: "SUCCESS",
        createdAt: { gte: startDate },
      },
      select: {
        amount: true,
        createdAt: true,
        booking: {
          select: {
            items: { select: { quantity: true } },
          },
        },
      },
    });

    const dayMap = new Map<string, { revenue: number; ticketsSold: number }>();
    for (const d of days30) {
      dayMap.set(d, { revenue: 0, ticketsSold: 0 });
    }

    for (const p of recentPayments) {
      const dateKey = p.createdAt.toISOString().split("T")[0];
      const entry = dayMap.get(dateKey);
      if (entry) {
        entry.revenue += Number(p.amount);
        const qty = p.booking.items.reduce((s, it) => s + it.quantity, 0);
        entry.ticketsSold += qty;
      }
    }

    const salesByDay = days30.map((d) => {
      const val = dayMap.get(d)!;
      return {
        date: d,
        revenue: Number(val.revenue.toFixed(2)),
        ticketsSold: val.ticketsSold,
      };
    });

    // Reviews summary
    const reviews = await reviewsService.getEventRatingSummary(eventId);

    return {
      views: event.analytics?.viewsCount ?? 0,
      bookings: bookingsCount,
      ticketsSoldByType,
      revenue,
      checkedIn,
      attendanceRate,
      salesByDay,
      reviews,
    };
  }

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

    // Matching open RFQs for verified vendor's catalog
    const vendorServices = await prisma.companyService.findMany({
      where: { companyId: vendorUserId, isAvailable: true },
      select: { serviceId: true },
    });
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

    // Quotations by status
    const quoteStatusGroups = await prisma.quotation.groupBy({
      by: ["status"],
      where: { companyId: vendorUserId },
      _count: { id: true },
    });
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
    const orderStatusGroups = await prisma.serviceOrder.groupBy({
      by: ["status"],
      where: { contract: { quotation: { companyId: vendorUserId } } },
      _count: { id: true },
    });
    const serviceOrdersByStatus: Record<string, number> = {};
    for (const g of orderStatusGroups) {
      serviceOrdersByStatus[g.status] = g._count.id;
    }

    // Active orders
    const activeOrders = await prisma.serviceOrder.count({
      where: {
        contract: { quotation: { companyId: vendorUserId } },
        status: { in: ["PENDING", "ACCEPTED", "IN_PROGRESS"] },
      },
    });

    // Completed revenue: sum of accepted quotation price over COMPLETED orders
    const completedOrders = await prisma.serviceOrder.findMany({
      where: {
        contract: { quotation: { companyId: vendorUserId } },
        status: "COMPLETED",
      },
      include: {
        contract: {
          include: { quotation: { select: { proposedPrice: true } } },
        },
      },
    });

    const completedRevenue = Number(
      completedOrders
        .reduce((sum, o) => sum + Number(o.contract.quotation.proposedPrice), 0)
        .toFixed(2)
    );

    // Rating summary and recent reviews
    const ratingSummary = await reviewsService.getCompanyRatingSummary(vendorUserId);
    const recentReviewsRows = await prisma.review.findMany({
      where: { companyId: vendorUserId },
      orderBy: { createdAt: "desc" },
      take: 3,
      include: { author: { select: { name: true } } },
    });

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
    // 1. Users by role (join with role name)
    const roles = await prisma.role.findMany({ select: { id: true, name: true } });
    const roleIdToName = new Map(roles.map((r) => [r.id, r.name]));

    const usersRoleGroups = await prisma.user.groupBy({
      by: ["roleId"],
      _count: { id: true },
    });
    const usersByRole: Record<string, number> = {};
    for (const g of usersRoleGroups) {
      const roleName = roleIdToName.get(g.roleId) || String(g.roleId);
      usersByRole[roleName] = g._count.id;
    }

    // 2. Users by status
    const userStatusGroups = await prisma.user.groupBy({
      by: ["status"],
      _count: { id: true },
    });
    const usersByStatus: Record<string, number> = {};
    for (const g of userStatusGroups) {
      usersByStatus[g.status] = g._count.id;
    }

    // 3. Events by status
    const eventStatusGroups = await prisma.event.groupBy({
      by: ["status"],
      _count: { id: true },
    });
    const eventsByStatus: Record<string, number> = {};
    for (const g of eventStatusGroups) {
      eventsByStatus[g.status] = g._count.id;
    }

    // 4. Verified companies & pending KYC
    const [verifiedCompanies, pendingKyc] = await Promise.all([
      prisma.executionCompany.count({ where: { verificationStatus: "VERIFIED" } }),
      prisma.executionCompany.count({ where: { verificationStatus: "PENDING" } }),
    ]);

    // 5. Bookings by status
    const bookingStatusGroups = await prisma.booking.groupBy({
      by: ["status"],
      _count: { id: true },
    });
    const bookingsByStatus: Record<string, number> = {};
    for (const g of bookingStatusGroups) {
      bookingsByStatus[g.status] = g._count.id;
    }

    // 6. Tickets sold & gross revenue
    const [ticketsSold, paymentsAgg] = await Promise.all([
      prisma.ticket.count({ where: { status: { not: "CANCELLED" } } }),
      prisma.payment.aggregate({
        where: { status: "SUCCESS" },
        _sum: { amount: true },
      }),
    ]);
    const grossRevenue = Number((paymentsAgg._sum.amount ?? 0).toFixed(2));

    // 7. RFQs by status & Service Orders by status
    const [rfqStatusGroups, orderStatusGroups] = await Promise.all([
      prisma.serviceRequest.groupBy({
        by: ["status"],
        _count: { id: true },
      }),
      prisma.serviceOrder.groupBy({
        by: ["status"],
        _count: { id: true },
      }),
    ]);

    const rfqsByStatus: Record<string, number> = {};
    for (const g of rfqStatusGroups) {
      rfqsByStatus[g.status] = g._count.id;
    }

    const serviceOrdersByStatus: Record<string, number> = {};
    for (const g of orderStatusGroups) {
      serviceOrdersByStatus[g.status] = g._count.id;
    }

    // 8. Last 30 days (new users & bookings by day)
    const days30 = getLast30DaysUtc();
    const startDate = new Date(`${days30[0]}T00:00:00.000Z`);

    const [recentUsers, recentBookings] = await Promise.all([
      prisma.user.findMany({
        where: { createdAt: { gte: startDate } },
        select: { createdAt: true },
      }),
      prisma.booking.findMany({
        where: { createdAt: { gte: startDate } },
        select: { createdAt: true },
      }),
    ]);

    const userDayCount = new Map<string, number>();
    const bookingDayCount = new Map<string, number>();
    for (const d of days30) {
      userDayCount.set(d, 0);
      bookingDayCount.set(d, 0);
    }

    for (const u of recentUsers) {
      const d = u.createdAt.toISOString().split("T")[0];
      if (userDayCount.has(d)) userDayCount.set(d, userDayCount.get(d)! + 1);
    }

    for (const b of recentBookings) {
      const d = b.createdAt.toISOString().split("T")[0];
      if (bookingDayCount.has(d)) bookingDayCount.set(d, bookingDayCount.get(d)! + 1);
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
