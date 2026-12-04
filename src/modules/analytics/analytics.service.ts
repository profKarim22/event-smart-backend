import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { Prisma } from "../../generated/prisma/client.js";
import { reviewsService, presentReview } from "../reviews/reviews.service.js";
import { getRequestMetrics } from "./analytics.middleware.js";
import { aiClient } from "../ai/aiClient.js";
import { toSkipTake } from "../../common/pagination.js";
import type { OrganizerEventBookingsQuery } from "./analytics.schemas.js";

function escapeCsvCell(val: unknown): string {
  let str = String(val ?? "");
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    str = `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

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
    const allOrganizerEvents = await prisma.event.findMany({
      where: { organizerId },
      select: {
        id: true,
        title: true,
        startAt: true,
        status: true,
        capacity: true,
        analytics: { select: { viewsCount: true } },
      },
    });

    // 1. Events by status
    const eventsByStatus: Record<string, number> = {};
    for (const ev of allOrganizerEvents) {
      eventsByStatus[ev.status] = (eventsByStatus[ev.status] ?? 0) + 1;
    }

    const eventIds = allOrganizerEvents.map((e) => e.id);

    const [
      ticketsSold,
      bookingGroups,
      checkinRows,
      revenueRows,
      openRfqs,
      quotationsAwaitingDecision,
      activeServiceOrders,
    ] = await Promise.all([
      // 2. Tickets sold (all active tickets across confirmed/completed bookings of this organizer)
      eventIds.length > 0
        ? prisma.ticket.count({
            where: {
              booking: {
                eventId: { in: eventIds },
                status: { in: ["CONFIRMED", "COMPLETED"] },
              },
              status: { not: "CANCELLED" },
            },
          })
        : Promise.resolve(0),
      // Per-event confirmed/completed booking counts
      eventIds.length > 0
        ? prisma.booking.groupBy({
            by: ["eventId"],
            where: {
              eventId: { in: eventIds },
              status: { in: ["CONFIRMED", "COMPLETED"] },
            },
            _count: { id: true },
          })
        : Promise.resolve([]),
      // Per-event check-in counts (via ticket -> booking.event_id)
      eventIds.length > 0
        ? prisma.$queryRaw<Array<{ eventId: number; cnt: bigint | number }>>`
            SELECT b.event_id AS eventId, COUNT(c.id) AS cnt
            FROM checkins c
            INNER JOIN tickets t ON t.id = c.ticket_id
            INNER JOIN bookings b ON b.id = t.booking_id
            WHERE b.event_id IN (${Prisma.join(eventIds)})
            GROUP BY b.event_id
          `
        : Promise.resolve([]),
      // Per-event SUCCESS payment revenue
      eventIds.length > 0
        ? prisma.$queryRaw<Array<{ eventId: number; rev: Prisma.Decimal | number | string | null }>>`
            SELECT b.event_id AS eventId, SUM(p.amount) AS rev
            FROM payments p
            INNER JOIN bookings b ON b.id = p.booking_id
            WHERE b.event_id IN (${Prisma.join(eventIds)}) AND p.status = 'SUCCESS'
            GROUP BY b.event_id
          `
        : Promise.resolve([]),
      // 6. Marketplace pipeline counts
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

    const bookingCountMap = new Map<number, number>();
    for (const g of bookingGroups) {
      bookingCountMap.set(g.eventId, g._count.id);
    }

    const checkinCountMap = new Map<number, number>();
    let checkedInTotal = 0;
    for (const r of checkinRows) {
      const c = Number(r.cnt);
      checkinCountMap.set(Number(r.eventId), c);
      checkedInTotal += c;
    }

    const revenueMap = new Map<number, number>();
    let totalRevenue = 0;
    for (const r of revenueRows) {
      const rev = Number(r.rev ?? 0);
      revenueMap.set(Number(r.eventId), Number(rev.toFixed(2)));
      totalRevenue += rev;
    }

    // 3. Revenue (sum of SUCCESS payments for organizer's events)
    const revenue = Number(totalRevenue.toFixed(2));

    // 5. Attendance rate
    const attendanceRate = ticketsSold > 0 ? Number((checkedInTotal / ticketsSold).toFixed(2)) : 0;

    // 7. Upcoming events (next 5 by start date)
    const upcomingEvents = allOrganizerEvents
      .filter((ev) => ev.status === "PUBLISHED" || ev.status === "ACTIVE")
      .sort((a, b) => a.startAt.getTime() - b.startAt.getTime())
      .slice(0, 5)
      .map((ev) => ({
        id: ev.id,
        title: ev.title,
        startAt: ev.startAt,
        status: ev.status,
        capacity: ev.capacity,
      }));

    // 8. Live attendance for each ACTIVE event
    const liveAttendance = allOrganizerEvents
      .filter((ev) => ev.status === "ACTIVE")
      .map((ev) => ({
        eventId: ev.id,
        title: ev.title,
        checkedIn: checkinCountMap.get(ev.id) ?? 0,
        capacity: ev.capacity,
      }));

    // 9. Top 5 events by revenue
    const eventStats = allOrganizerEvents.map((ev) => ({
      eventId: ev.id,
      title: ev.title,
      views: ev.analytics?.viewsCount ?? 0,
      bookings: bookingCountMap.get(ev.id) ?? 0,
      revenue: revenueMap.get(ev.id) ?? 0,
      checkedIn: checkinCountMap.get(ev.id) ?? 0,
    }));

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

    const days30 = getLast30DaysUtc();
    const startDate = new Date(`${days30[0]}T00:00:00.000Z`);
    const ticketTypeIds = event.ticketTypes.map((t) => t.id);

    const [
      bookingsCount,
      checkedIn,
      revAgg,
      ticketsSoldGroups,
      salesRevRows,
      salesQtyRows,
      reviews,
    ] = await Promise.all([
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
      ticketTypeIds.length > 0
        ? prisma.ticket.groupBy({
            by: ["ticketTypeId"],
            where: {
              ticketTypeId: { in: ticketTypeIds },
              status: { not: "CANCELLED" },
              booking: { status: { in: ["CONFIRMED", "COMPLETED"] } },
            },
            _count: { id: true },
          })
        : Promise.resolve([]),
      prisma.$queryRaw<Array<{ d: string; rev: Prisma.Decimal | number | string | null }>>`
        SELECT DATE_FORMAT(p.created_at, '%Y-%m-%d') AS d, SUM(p.amount) AS rev
        FROM payments p
        INNER JOIN bookings b ON b.id = p.booking_id
        WHERE b.event_id = ${eventId} AND p.status = 'SUCCESS' AND p.created_at >= ${startDate}
        GROUP BY d
      `,
      prisma.$queryRaw<Array<{ d: string; qty: bigint | number | string | null }>>`
        SELECT DATE_FORMAT(p.created_at, '%Y-%m-%d') AS d, COALESCE(SUM(bi.quantity), 0) AS qty
        FROM payments p
        INNER JOIN bookings b ON b.id = p.booking_id
        INNER JOIN booking_items bi ON bi.booking_id = b.id
        WHERE b.event_id = ${eventId} AND p.status = 'SUCCESS' AND p.created_at >= ${startDate}
        GROUP BY d
      `,
      reviewsService.getEventRatingSummary(eventId),
    ]);

    const revenue = Number((revAgg._sum.amount ?? 0).toFixed(2));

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
    const dayMap = new Map<string, { revenue: number; ticketsSold: number }>();
    for (const d of days30) {
      dayMap.set(d, { revenue: 0, ticketsSold: 0 });
    }

    for (const r of salesRevRows) {
      const entry = dayMap.get(r.d);
      if (entry) {
        entry.revenue = Number(r.rev ?? 0);
      }
    }

    for (const r of salesQtyRows) {
      const entry = dayMap.get(r.d);
      if (entry) {
        entry.ticketsSold = Number(r.qty ?? 0);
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
   * Organizer Event Bookings List & CSV Export (owner or admin).
   * Never returns customer email or phone.
   */
  async getOrganizerEventBookings(
    eventId: number,
    actorId: number,
    actorRole: string,
    query: OrganizerEventBookingsQuery
  ) {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, organizerId: true },
    });

    if (!event || (event.organizerId !== actorId && actorRole !== "ADMIN")) {
      throw new AppError(404, "EVENT_NOT_FOUND", "Event not found");
    }

    const searchText = query.search || query.q;
    const where: Prisma.BookingWhereInput = {
      eventId,
      ...(query.status && { status: query.status }),
      ...(searchText && {
        customer: {
          user: {
            name: { contains: searchText },
          },
        },
      }),
    };

    const isCsv = query.format === "csv";
    const [rows, total] = await Promise.all([
      prisma.booking.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        ...(isCsv ? { skip: 0, take: 10000 } : toSkipTake(query)),
        select: {
          id: true,
          totalAmount: true,
          status: true,
          createdAt: true,
          customer: {
            select: {
              user: { select: { name: true } },
            },
          },
          items: {
            select: {
              quantity: true,
              ticketType: { select: { name: true } },
            },
          },
          payments: {
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: 1,
            select: { status: true },
          },
        },
      }),
      isCsv ? Promise.resolve(0) : prisma.booking.count({ where }),
    ]);

    const items = rows.map((b) => {
      const ticketCountByType: Record<string, number> = {};
      for (const it of b.items) {
        const name = it.ticketType.name;
        ticketCountByType[name] = (ticketCountByType[name] ?? 0) + it.quantity;
      }
      return {
        bookingId: b.id,
        customerName: b.customer.user.name,
        ticketCountByType,
        totalAmount: Number(b.totalAmount),
        paymentStatus: b.payments[0]?.status ?? "NONE",
        bookingStatus: b.status,
        createdAt: b.createdAt,
      };
    });

    if (isCsv) {
      const header = [
        "bookingId",
        "customerName",
        "ticketCountByType",
        "totalAmount",
        "paymentStatus",
        "bookingStatus",
        "createdAt",
      ].join(",");
      const csvRows = items.map((row) => {
        const typeSummary = Object.entries(row.ticketCountByType)
          .map(([k, v]) => `${k}:${v}`)
          .join("; ");
        return [
          escapeCsvCell(row.bookingId),
          escapeCsvCell(row.customerName),
          escapeCsvCell(typeSummary),
          escapeCsvCell(row.totalAmount.toFixed(2)),
          escapeCsvCell(row.paymentStatus),
          escapeCsvCell(row.bookingStatus),
          escapeCsvCell(row.createdAt.toISOString()),
        ].join(",");
      });
      return {
        csv: "\uFEFF" + [header, ...csvRows].join("\r\n"),
      };
    }

    return {
      items,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
      },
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
