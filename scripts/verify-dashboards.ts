process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || "1000";

import type { Server } from "node:http";
import { closeHttpServer, flushAndSetExitCode } from "./lib/exit.js";
import { futureIso } from "./lib/testDates.js";
import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { refreshEventAnalytics } from "../src/modules/analytics/analytics.service.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    passed++;
    console.log(`  ✅ PASS: ${message}`);
  } else {
    failed++;
    console.error(`  ❌ FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
}

let server: Server | null = null;
let baseUrl = "";

async function request(
  path: string,
  options: RequestInit = {}
): Promise<{ status: number; body: any }> {
  const url = `${baseUrl}${path}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...((options.headers as Record<string, string>) || {}),
  };
  const res = await fetch(url, { ...options, headers });
  let body: any = null;
  const text = await res.text();
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

async function run() {
  console.log("==================================================");
  console.log("SmartEvent - Analytics & Dashboards Verification Suite");
  console.log("==================================================");

  // Start ephemeral server
  server = app.listen(0);
  await new Promise<void>((resolve) => {
    server!.on("listening", () => {
      const addr = server!.address();
      const port = typeof addr === "object" && addr ? addr.port : 4000;
      baseUrl = `http://localhost:${port}/api/v1`;
      resolve();
    });
  });

  console.log(`Testing against: ${baseUrl}\n`);
  const ts = Date.now();

  // Helper to register & activate user
  async function registerUser(
    role: "ATTENDEE" | "ORGANIZER" | "VENDOR",
    tag: string,
    customName?: string
  ) {
    const email = `${tag}_${ts}@test.com`;
    const password = "Password123!";
    const name = customName || `${tag} User`;

    await request("/auth/register", {
      method: "POST",
      body: JSON.stringify({ email, password, name, role }),
    });

    await prisma.user.update({
      where: { email },
      data: { status: "ACTIVE", emailVerifiedAt: new Date() },
    });

    const loginRes = await request("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });

    return {
      userId: loginRes.body.data.user.id,
      token: loginRes.body.data.accessToken,
      email,
      name,
    };
  }

  // Admin login
  const adminLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "admin@smartevent.com", password: "Admin1234!" }),
  });
  const adminToken = adminLogin.body.data.accessToken;

  // Setup roles
  const org1 = await registerUser("ORGANIZER", `org1_${ts}`, "Organizer One");
  const org2 = await registerUser("ORGANIZER", `org2_${ts}`, "Organizer Two");
  const att1 = await registerUser("ATTENDEE", `att1_${ts}`, "Alice Attendee");
  const att2 = await registerUser("ATTENDEE", `att2_${ts}`, "Bob Attendee");
  const att3 = await registerUser("ATTENDEE", `att3_${ts}`, "Charlie Attendee");
  const venVerified = await registerUser("VENDOR", `ven_ver_${ts}`, "Verified Vendor");
  const venUnverified = await registerUser("VENDOR", `ven_unver_${ts}`, "Pending Vendor");

  // Configure vendor companies
  await prisma.executionCompany.upsert({
    where: { userId: venVerified.userId },
    create: {
      userId: venVerified.userId,
      companyName: `Apex Pro AV ${ts}`,
      contactPerson: "Dave Apex",
      location: "Cairo, Egypt",
      verificationStatus: "VERIFIED",
    },
    update: {
      companyName: `Apex Pro AV ${ts}`,
      verificationStatus: "VERIFIED",
    },
  });

  await prisma.executionCompany.upsert({
    where: { userId: venUnverified.userId },
    create: {
      userId: venUnverified.userId,
      companyName: `Draft Stage ${ts}`,
      contactPerson: "Eva Draft",
      location: "Giza, Egypt",
      verificationStatus: "PENDING",
    },
    update: {
      verificationStatus: "PENDING",
    },
  });

  const cat = await prisma.eventCategory.findFirstOrThrow();
  const srvCat = await prisma.serviceCategory.findFirstOrThrow();
  const srv = await prisma.service.findFirstOrThrow({ where: { categoryId: srvCat.id } });

  // Add service to verified vendor's catalog
  await prisma.companyService.upsert({
    where: { companyId_serviceId: { companyId: venVerified.userId, serviceId: srv.id } },
    create: {
      companyId: venVerified.userId,
      serviceId: srv.id,
      isAvailable: true,
      pricingReference: "1500",
    },
    update: { isAvailable: true },
  });

  // Helper to create an event
  async function makeEvent(
    orgToken: string,
    title: string,
    status: "DRAFT" | "PUBLISHED" | "ACTIVE",
    startAt = futureIso(30, 10),
    endAt = futureIso(60, 18)
  ) {
    const res = await request("/events", {
      method: "POST",
      headers: { Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({
        title,
        description: "Analytics test event description",
        categoryId: cat.id,
        format: "ONLINE",
        capacity: 100,
        startAt,
        endAt,
      }),
    });
    const evId = res.body.data.id;

    if (status !== "DRAFT") {
      await request(`/events/${evId}/ticket-types`, {
        method: "POST",
        headers: { Authorization: `Bearer ${orgToken}` },
        body: JSON.stringify({
          name: "Standard Pass",
          price: 25.0,
          capacity: 100,
          cancellable: true,
        }),
      });

      await request(`/events/${evId}/submit`, {
        method: "POST",
        headers: { Authorization: `Bearer ${orgToken}` },
      });
      await request(`/admin/events/${evId}/review`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ decision: "APPROVE" }),
      });
      await request(`/events/${evId}/publish`, {
        method: "POST",
        headers: { Authorization: `Bearer ${orgToken}` },
      });

      if (status === "ACTIVE") {
        await prisma.event.update({
          where: { id: evId },
          data: { status: "ACTIVE" },
        });
      }
    }

    return evId;
  }

  // ---------------------------------------------------------------------------
  // 1. Role Access Control & Authorization Matrix
  // ---------------------------------------------------------------------------
  console.log("\n--- 1. Role Access Control & Authorization Matrix ---");

  const rbacEvId = await makeEvent(org1.token, `RBAC Event ${ts}`, "PUBLISHED");

  // GET /organizer/dashboard
  const anonOrgDash = await request("/organizer/dashboard");
  assert(anonOrgDash.status === 401, "Anonymous GET /organizer/dashboard returns 401");

  const attOrgDash = await request("/organizer/dashboard", {
    headers: { Authorization: `Bearer ${att1.token}` },
  });
  assert(attOrgDash.status === 403, "Attendee GET /organizer/dashboard returns 403");

  const venOrgDash = await request("/organizer/dashboard", {
    headers: { Authorization: `Bearer ${venVerified.token}` },
  });
  assert(venOrgDash.status === 403, "Vendor GET /organizer/dashboard returns 403");

  const okOrgDash = await request("/organizer/dashboard", {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  assert(okOrgDash.status === 200, "Organizer GET /organizer/dashboard returns 200");

  // GET /organizer/events/:id/analytics
  const anonEvAnalytics = await request(`/organizer/events/${rbacEvId}/analytics`);
  assert(
    anonEvAnalytics.status === 401,
    "Anonymous GET /organizer/events/:id/analytics returns 401"
  );

  const attEvAnalytics = await request(`/organizer/events/${rbacEvId}/analytics`, {
    headers: { Authorization: `Bearer ${att1.token}` },
  });
  assert(attEvAnalytics.status === 403, "Attendee GET /organizer/events/:id/analytics returns 403");

  const otherOrgEvAnalytics = await request(`/organizer/events/${rbacEvId}/analytics`, {
    headers: { Authorization: `Bearer ${org2.token}` },
  });
  assert(
    otherOrgEvAnalytics.status === 404,
    "Non-owner organizer GET /organizer/events/:id/analytics returns 404"
  );

  const ownerEvAnalytics = await request(`/organizer/events/${rbacEvId}/analytics`, {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  assert(
    ownerEvAnalytics.status === 200,
    "Owner organizer GET /organizer/events/:id/analytics returns 200"
  );

  // GET /vendor/dashboard
  const anonVenDash = await request("/vendor/dashboard");
  assert(anonVenDash.status === 401, "Anonymous GET /vendor/dashboard returns 401");

  const attVenDash = await request("/vendor/dashboard", {
    headers: { Authorization: `Bearer ${att1.token}` },
  });
  assert(attVenDash.status === 403, "Attendee GET /vendor/dashboard returns 403");

  const unverVenDash = await request("/vendor/dashboard", {
    headers: { Authorization: `Bearer ${venUnverified.token}` },
  });
  assert(unverVenDash.status === 200, "Unverified vendor GET /vendor/dashboard returns 200");
  assert(
    unverVenDash.body.data.kycStatus === "PENDING",
    "Unverified vendor dashboard shows kycStatus PENDING"
  );
  assert(
    unverVenDash.body.data.matchingOpenRfqs === 0,
    "Unverified vendor dashboard shows 0 matching RFQs"
  );

  const verVenDash = await request("/vendor/dashboard", {
    headers: { Authorization: `Bearer ${venVerified.token}` },
  });
  assert(verVenDash.status === 200, "Verified vendor GET /vendor/dashboard returns 200");

  // GET /admin/analytics
  const anonAdminAnalytics = await request("/admin/analytics");
  assert(anonAdminAnalytics.status === 401, "Anonymous GET /admin/analytics returns 401");

  const attAdminAnalytics = await request("/admin/analytics", {
    headers: { Authorization: `Bearer ${att1.token}` },
  });
  assert(attAdminAnalytics.status === 403, "Attendee GET /admin/analytics returns 403");

  const orgAdminAnalytics = await request("/admin/analytics", {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  assert(orgAdminAnalytics.status === 403, "Organizer GET /admin/analytics returns 403");

  const venAdminAnalytics = await request("/admin/analytics", {
    headers: { Authorization: `Bearer ${venVerified.token}` },
  });
  assert(venAdminAnalytics.status === 403, "Vendor GET /admin/analytics returns 403");

  const okAdminAnalytics = await request("/admin/analytics", {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(okAdminAnalytics.status === 200, "Admin GET /admin/analytics returns 200");

  // ---------------------------------------------------------------------------
  // 2. View Counting Concurrency & Ownership Rules
  // ---------------------------------------------------------------------------
  console.log("\n--- 2. View Counting Concurrency & Ownership Rules ---");

  // Create a draft event
  const draftEvId = await makeEvent(org1.token, `Draft Views Event ${ts}`, "DRAFT");

  // DRAFT event public GET returns 404 (or 403) and does NOT increment views
  const draftGet = await request(`/events/${draftEvId}`);
  assert(draftGet.status === 404, "Public GET on DRAFT event returns 404");

  const draftViewsCount = await prisma.eventAnalytics.findUnique({
    where: { eventId: draftEvId },
  });
  assert(
    !draftViewsCount || draftViewsCount.viewsCount === 0,
    "Views count not incremented on DRAFT event"
  );

  // Now publish an event for view tracking
  const viewEvId = await makeEvent(org1.token, `Public Views Event ${ts}`, "PUBLISHED");

  // Owner view adds 0 views
  await request(`/events/${viewEvId}`, {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  // Admin view adds 0 views
  await request(`/events/${viewEvId}`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });

  // 20 simultaneous public GETs
  console.log("   Firing 20 simultaneous public GET /events/:id requests...");
  const viewPromises = Array.from({ length: 20 }, () => request(`/events/${viewEvId}`));
  const viewResults = await Promise.all(viewPromises);

  const all200 = viewResults.every((r) => r.status === 200);
  assert(all200, "All 20 simultaneous public GET /events/:id returned 200");

  // Wait 100ms for async view increment promises to settle
  await new Promise((resolve) => setTimeout(resolve, 100));

  const finalViews = await prisma.eventAnalytics.findUnique({
    where: { eventId: viewEvId },
  });
  assert(
    finalViews?.viewsCount === 20,
    `20 simultaneous public GETs incremented views to exactly 20 (got ${finalViews?.viewsCount})`
  );

  // ---------------------------------------------------------------------------
  // 3. Deterministic Data Setup for Dashboards
  // ---------------------------------------------------------------------------
  console.log("\n--- 3. Deterministic Data Setup for Dashboards ---");

  // org1 Event 1: ACTIVE event with VIP and Free ticket types
  const ev1Res = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      title: `Org1 Active Summit ${ts}`,
      description: "Active summit for analytics",
      categoryId: cat.id,
      format: "ONLINE",
      capacity: 100,
      startAt: futureIso(20, 10),
      endAt: futureIso(50, 18),
    }),
  });
  const ev1Id = ev1Res.body.data.id;

  const vipTtRes = await request(`/events/${ev1Id}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      name: "VIP Pass",
      price: 50.0,
      capacity: 50,
      cancellable: true,
    }),
  });
  const vipTtId = vipTtRes.body.data.id;

  const freeTtRes = await request(`/events/${ev1Id}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      name: "Free Pass",
      price: 0.0,
      capacity: 50,
      cancellable: true,
    }),
  });
  const freeTtId = freeTtRes.body.data.id;

  // Publish ev1
  await request(`/events/${ev1Id}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  await request(`/admin/events/${ev1Id}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "APPROVE" }),
  });
  await request(`/events/${ev1Id}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
  });

  // Transition ev1 to ACTIVE with active time window where check-in is open (within 120m before start)
  // and cancellation is also allowed (startAt is in the future)
  await prisma.event.update({
    where: { id: ev1Id },
    data: {
      status: "ACTIVE",
      startAt: new Date(Date.now() + 30 * 60000), // starts in 30m (check-in opens 120m before)
      endAt: new Date(Date.now() + 180 * 60000), // ends in 3h
    },
  });

  // org1 Event 2: PUBLISHED event
  const ev2Res = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      title: `Org1 Published Expo ${ts}`,
      description: "Published expo for analytics",
      categoryId: cat.id,
      format: "ONLINE",
      capacity: 100,
      startAt: futureIso(30, 10),
      endAt: futureIso(60, 18),
    }),
  });
  const ev2Id = ev2Res.body.data.id;

  await request(`/events/${ev2Id}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      name: "Expo Pass",
      price: 20.0,
      capacity: 100,
      cancellable: true,
    }),
  });
  await request(`/events/${ev2Id}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  await request(`/admin/events/${ev2Id}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "APPROVE" }),
  });
  await request(`/events/${ev2Id}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
  });

  // org2 Event: PUBLISHED event (for data isolation check)
  const org2EvId = await makeEvent(org2.token, `Org2 Exclusive Meet ${ts}`, "PUBLISHED");

  // Helper to create booking and optional pay
  async function makeBooking(attToken: string, eventId: number, ticketTypeId: number) {
    const res = await request("/bookings", {
      method: "POST",
      headers: { Authorization: `Bearer ${attToken}` },
      body: JSON.stringify({
        eventId,
        items: [{ ticketTypeId, quantity: 1 }],
      }),
    });
    return res.body.data;
  }

  // Booking 1: att1 buys 1 VIP Pass ($50), pays successfully, checks in
  const b1 = await makeBooking(att1.token, ev1Id, vipTtId);
  await request(`/bookings/${b1.id}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
    body: JSON.stringify({ simulate: "success" }),
  });
  const t1 = await prisma.ticket.findFirstOrThrow({
    where: { bookingId: b1.id },
    include: { qrTicket: true },
  });
  const checkinRes = await request("/checkins/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ token: t1.qrTicket!.token, gateNumber: "Gate-VIP" }),
  });
  assert(checkinRes.status === 200, "Booking 1 ticket checked in successfully");

  // Booking 2: att2 buys 1 VIP Pass ($50), pays successfully (no check-in)
  const b2 = await makeBooking(att2.token, ev1Id, vipTtId);
  await request(`/bookings/${b2.id}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att2.token}` },
    body: JSON.stringify({ simulate: "success" }),
  });

  // Booking 3: att3 buys 1 Free Pass ($0), pays 0 to confirm (no check-in)
  const b3 = await makeBooking(att3.token, ev1Id, freeTtId);
  await request(`/bookings/${b3.id}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att3.token}` },
    body: JSON.stringify({ simulate: "success" }),
  });

  // Booking 4: att2 buys 1 VIP Pass ($50), pays, then cancels and gets REFUNDED
  const b4 = await makeBooking(att2.token, ev1Id, vipTtId);
  await request(`/bookings/${b4.id}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att2.token}` },
    body: JSON.stringify({ simulate: "success" }),
  });
  const b4CancelRes = await request(`/bookings/${b4.id}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att2.token}` },
  });
  assert(b4CancelRes.status === 200, "Booking 4 cancelled and refunded");

  // Booking 5: att1 books 1 VIP Pass, stays unpaid, cancelled
  const b5 = await makeBooking(att1.token, ev1Id, vipTtId);
  const b5CancelRes = await request(`/bookings/${b5.id}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
  });
  assert(b5CancelRes.status === 200, "Booking 5 unpaid cancelled");

  // Booking 6: att3 books 1 VIP Pass, stays unpaid and PENDING
  const b6 = await makeBooking(att3.token, ev1Id, vipTtId);
  assert(b6.status === "PENDING", "Booking 6 remains PENDING");

  // ---------------------------------------------------------------------------
  // 4. Verify refreshEventAnalytics Cycle
  // ---------------------------------------------------------------------------
  console.log("\n--- 4. Verify refreshEventAnalytics Cycle ---");

  // Re-run refreshEventAnalytics to ensure exact DB consistency
  await refreshEventAnalytics(ev1Id);

  const ev1Analytics = await prisma.eventAnalytics.findUniqueOrThrow({
    where: { eventId: ev1Id },
  });

  assert(
    ev1Analytics.bookingsCount === 3,
    `event_analytics bookingsCount is 3 (got ${ev1Analytics.bookingsCount})`
  );
  assert(
    ev1Analytics.checkedInCount === 1,
    `event_analytics checkedInCount is 1 (got ${ev1Analytics.checkedInCount})`
  );
  assert(
    Number(ev1Analytics.revenue) === 100.0,
    `event_analytics revenue is 100.00 (got ${Number(ev1Analytics.revenue)})`
  );

  // Event cancellation cascade test on a separate event
  const cascadeEvId = await makeEvent(org1.token, `Cascade Analytics Event ${ts}`, "PUBLISHED");
  const cascadeBooking = await makeBooking(
    att1.token,
    cascadeEvId,
    (await prisma.ticketType.findFirstOrThrow({ where: { eventId: cascadeEvId } })).id
  );
  await request(`/bookings/${cascadeBooking.id}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
    body: JSON.stringify({ simulate: "success" }),
  });

  // Cancel the event
  await request(`/events/${cascadeEvId}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ reason: "Testing cascade analytics recomputation" }),
  });

  const cascadeAnalytics = await prisma.eventAnalytics.findUnique({
    where: { eventId: cascadeEvId },
  });
  // After event cancellation, all bookings are cancelled, so active bookingsCount = 0 and revenue = 0
  assert(
    cascadeAnalytics?.bookingsCount === 0 && Number(cascadeAnalytics?.revenue || 0) === 0,
    "Event cancellation cascade recomputes event_analytics cache (0 active bookings, 0 revenue)"
  );

  // ---------------------------------------------------------------------------
  // 5. Organizer Dashboard & Isolation
  // ---------------------------------------------------------------------------
  console.log("\n--- 5. Organizer Dashboard & Isolation ---");

  const org1DashRes = await request("/organizer/dashboard", {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  assert(org1DashRes.status === 200, "GET /organizer/dashboard returns 200");
  const org1Dash = org1DashRes.body.data;

  assert(org1Dash.eventsByStatus.ACTIVE >= 1, "Organizer dashboard has ACTIVE events");
  assert(org1Dash.eventsByStatus.PUBLISHED >= 1, "Organizer dashboard has PUBLISHED events");
  assert(
    org1Dash.ticketsSold >= 3,
    `Organizer dashboard ticketsSold includes ev1 tickets (got ${org1Dash.ticketsSold})`
  );
  assert(
    org1Dash.revenue >= 100.0,
    `Organizer dashboard revenue includes ev1 revenue (got ${org1Dash.revenue})`
  );
  assert(
    org1Dash.checkedInTotal >= 1,
    `Organizer dashboard checkedInTotal includes ev1 checkins (got ${org1Dash.checkedInTotal})`
  );
  assert(
    org1Dash.attendanceRate > 0,
    `Organizer dashboard attendanceRate is positive (got ${org1Dash.attendanceRate})`
  );

  // Verify live attendance for ACTIVE event
  const liveEv1 = org1Dash.liveAttendance.find((e: any) => e.eventId === ev1Id);
  assert(liveEv1 !== undefined, "Live attendance contains active event ev1");
  assert(liveEv1.checkedIn === 1, "Live attendance checkedIn count is 1");
  assert(liveEv1.capacity === 100, "Live attendance capacity is 100");

  // Verify top events ordering (sorted by revenue descending)
  assert(Array.isArray(org1Dash.topEvents), "topEvents is an array");
  for (let i = 0; i < org1Dash.topEvents.length - 1; i++) {
    assert(
      org1Dash.topEvents[i].revenue >= org1Dash.topEvents[i + 1].revenue,
      "topEvents array is sorted by revenue descending"
    );
  }

  // Data isolation: org2 dashboard must NOT contain org1 events, tickets or revenue
  const org2DashRes = await request("/organizer/dashboard", {
    headers: { Authorization: `Bearer ${org2.token}` },
  });
  const org2Dash = org2DashRes.body.data;

  assert(
    !org2Dash.liveAttendance.some((e: any) => e.eventId === ev1Id),
    "Data Isolation: Org1 active event does NOT appear in Org2 liveAttendance"
  );
  assert(
    !org2Dash.topEvents.some((e: any) => e.eventId === ev1Id || e.eventId === ev2Id),
    "Data Isolation: Org1 events do NOT appear in Org2 topEvents"
  );
  assert(org2Dash.revenue === 0, "Data Isolation: Org2 has 0 revenue");

  // ---------------------------------------------------------------------------
  // 6. Organizer Event Analytics
  // ---------------------------------------------------------------------------
  console.log("\n--- 6. Organizer Event Analytics ---");

  const ev1AnalyticsRes = await request(`/organizer/events/${ev1Id}/analytics`, {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  assert(ev1AnalyticsRes.status === 200, "GET /organizer/events/:id/analytics returns 200");
  const ev1Data = ev1AnalyticsRes.body.data;

  assert(ev1Data.bookings === 3, `Event analytics bookings count is 3 (got ${ev1Data.bookings})`);
  assert(ev1Data.revenue === 100.0, `Event analytics revenue is 100.00 (got ${ev1Data.revenue})`);
  assert(
    ev1Data.checkedIn === 1,
    `Event analytics checkedIn count is 1 (got ${ev1Data.checkedIn})`
  );
  assert(
    ev1Data.attendanceRate === 0.33,
    `Event analytics attendance rate is 0.33 (got ${ev1Data.attendanceRate})`
  );

  // Tickets sold by type
  assert(Array.isArray(ev1Data.ticketsSoldByType), "ticketsSoldByType is an array");
  const vipStats = ev1Data.ticketsSoldByType.find((t: any) => t.id === vipTtId);
  const freeStats = ev1Data.ticketsSoldByType.find((t: any) => t.id === freeTtId);
  assert(vipStats?.sold === 2, `VIP Pass sold count is 2 (got ${vipStats?.sold})`);
  assert(vipStats?.capacity === 50, `VIP Pass capacity is 50 (got ${vipStats?.capacity})`);
  assert(freeStats?.sold === 1, `Free Pass sold count is 1 (got ${freeStats?.sold})`);
  assert(freeStats?.capacity === 50, `Free Pass capacity is 50 (got ${freeStats?.capacity})`);

  // Sales by day (last 30 days UTC)
  assert(Array.isArray(ev1Data.salesByDay), "salesByDay is an array");
  assert(
    ev1Data.salesByDay.length === 30,
    `salesByDay contains exactly 30 calendar days (got ${ev1Data.salesByDay.length})`
  );
  const todayUtc = new Date().toISOString().split("T")[0];
  const todaySales = ev1Data.salesByDay.find((d: any) => d.date === todayUtc);
  assert(todaySales !== undefined, "Today's date is present in salesByDay");
  assert(
    todaySales.revenue === 100.0,
    `Today's revenue in salesByDay is 100.00 (got ${todaySales.revenue})`
  );
  assert(
    todaySales.ticketsSold === 3,
    `Today's tickets sold in salesByDay is 3 (got ${todaySales.ticketsSold})`
  );

  // ---------------------------------------------------------------------------
  // 7. Vendor Dashboard Metrics & Win Rate
  // ---------------------------------------------------------------------------
  console.log("\n--- 7. Vendor Dashboard Metrics & Win Rate ---");

  // Setup RFQ 1 & quotation for venVerified
  const rfq1Res = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId: ev2Id,
      serviceId: srv.id,
      title: `Vendor Analytics RFQ 1 ${ts}`,
      requirementsText: "Requirement text for RFQ 1 vendor analytics test",
      executionDate: futureIso(45, 12),
      quotationDeadline: futureIso(35, 12),
    }),
  });
  const rfq1Id = rfq1Res.body.data.id;

  const q1Res = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${venVerified.token}` },
    body: JSON.stringify({
      requestId: rfq1Id,
      proposedPrice: 1500,
      scopeOfWork: "Full audiovisual equipment setup and execution",
      deliveryDays: 2,
    }),
  });
  const q1Id = q1Res.body.data.id;

  // Award RFQ 1 to venVerified
  const award1Res = await request(`/rfq/${rfq1Id}/select-vendor`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ quotationId: q1Id }),
  });
  const order1Id = award1Res.body.data.order.id;

  // Progress and complete order 1
  await prisma.serviceOrder.update({
    where: { id: order1Id },
    data: { status: "COMPLETED" },
  });

  // Setup RFQ 2 & quotation that gets REJECTED for venVerified
  const rfq2Res = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId: ev2Id,
      serviceId: srv.id,
      title: `Vendor Analytics RFQ 2 ${ts}`,
      requirementsText: "Requirement text for RFQ 2 vendor analytics test",
      executionDate: futureIso(50, 12),
      quotationDeadline: futureIso(40, 12),
    }),
  });
  const rfq2Id = rfq2Res.body.data.id;

  const q2Res = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${venVerified.token}` },
    body: JSON.stringify({
      requestId: rfq2Id,
      proposedPrice: 2200,
      scopeOfWork: "Secondary setup proposal",
      deliveryDays: 3,
    }),
  });
  const q2Id = q2Res.body.data.id;

  // Mark quotation 2 as REJECTED directly to establish winRate = 1 / (1 + 1) = 0.50
  await prisma.quotation.update({
    where: { id: q2Id },
    data: { status: "REJECTED" },
  });

  // Fetch verified vendor dashboard
  const venDashRes = await request("/vendor/dashboard", {
    headers: { Authorization: `Bearer ${venVerified.token}` },
  });
  assert(venDashRes.status === 200, "GET /vendor/dashboard returns 200 for verified vendor");
  const venData = venDashRes.body.data;

  assert(venData.kycStatus === "VERIFIED", "Vendor kycStatus is VERIFIED");
  assert(venData.winRate === 0.5, `Vendor winRate is 0.50 (got ${venData.winRate})`);
  assert(
    venData.completedRevenue === 1500.0,
    `Vendor completedRevenue is 1500.00 (got ${venData.completedRevenue})`
  );
  assert(
    venData.serviceOrdersByStatus.COMPLETED >= 1,
    "Vendor service orders contains COMPLETED status"
  );
  assert(venData.quotationsByStatus.ACCEPTED >= 1, "Vendor quotations contains ACCEPTED status");
  assert(venData.quotationsByStatus.REJECTED >= 1, "Vendor quotations contains REJECTED status");

  // ---------------------------------------------------------------------------
  // 8. Admin Analytics & Platform-wide Health
  // ---------------------------------------------------------------------------
  console.log("\n--- 8. Admin Analytics & Platform-wide Health ---");

  const adminAnalyticsRes = await request("/admin/analytics", {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(adminAnalyticsRes.status === 200, "GET /admin/analytics returns 200");
  const adminData = adminAnalyticsRes.body.data;

  // Validate usersByRole against direct DB query
  const dbUsersTotal = await prisma.user.count();
  const reportedUsersTotal = Object.values(adminData.usersByRole as Record<string, number>).reduce(
    (a, b) => a + b,
    0
  );
  assert(
    reportedUsersTotal === dbUsersTotal,
    `Admin analytics usersByRole total matches direct DB count (${reportedUsersTotal} == ${dbUsersTotal})`
  );

  // Validate eventsByStatus against direct DB query
  const dbEventsTotal = await prisma.event.count();
  const reportedEventsTotal = Object.values(
    adminData.eventsByStatus as Record<string, number>
  ).reduce((a, b) => a + b, 0);
  assert(
    reportedEventsTotal === dbEventsTotal,
    `Admin analytics eventsByStatus total matches direct DB count (${reportedEventsTotal} == ${dbEventsTotal})`
  );

  // Validate verifiedCompanies and pendingKyc
  const dbVerified = await prisma.executionCompany.count({
    where: { verificationStatus: "VERIFIED" },
  });
  const dbPending = await prisma.executionCompany.count({
    where: { verificationStatus: "PENDING" },
  });
  assert(
    adminData.verifiedCompanies === dbVerified,
    `Admin verifiedCompanies matches DB (${adminData.verifiedCompanies} == ${dbVerified})`
  );
  assert(
    adminData.pendingKyc === dbPending,
    `Admin pendingKyc matches DB (${adminData.pendingKyc} == ${dbPending})`
  );

  // Validate ticketsSold
  const dbTicketsSold = await prisma.ticket.count({ where: { status: { not: "CANCELLED" } } });
  assert(
    adminData.ticketsSold === dbTicketsSold,
    `Admin ticketsSold matches DB active tickets (${adminData.ticketsSold} == ${dbTicketsSold})`
  );

  // Validate grossRevenue
  const dbPaymentsAgg = await prisma.payment.aggregate({
    where: { status: "SUCCESS" },
    _sum: { amount: true },
  });
  const dbGrossRev = Number((dbPaymentsAgg._sum.amount ?? 0).toFixed(2));
  assert(
    adminData.grossRevenue === dbGrossRev,
    `Admin grossRevenue matches DB successful payments (${adminData.grossRevenue} == ${dbGrossRev})`
  );

  // Validate last30Days trend arrays
  assert(Array.isArray(adminData.last30Days.newUsersByDay), "newUsersByDay is an array");
  assert(adminData.last30Days.newUsersByDay.length === 30, "newUsersByDay length is exactly 30");
  assert(Array.isArray(adminData.last30Days.bookingsByDay), "bookingsByDay is an array");
  assert(adminData.last30Days.bookingsByDay.length === 30, "bookingsByDay length is exactly 30");

  // Validate system health metrics
  const health = adminData.health;
  assert(
    typeof health.uptimeSeconds === "number" && health.uptimeSeconds >= 0,
    "Health uptimeSeconds is numeric and >= 0"
  );
  assert(
    typeof health.memoryMb === "number" && health.memoryMb > 0,
    "Health memoryMb is numeric and > 0"
  );
  assert(
    typeof health.dbPingMs === "number" && health.dbPingMs >= 0,
    "Health dbPingMs is numeric and >= 0"
  );
  assert(
    typeof health.requests.total === "number" && health.requests.total > 0,
    "Health requests.total is numeric and > 0"
  );
  assert(
    typeof health.requests.byStatusClass["2xx"] === "number" &&
      health.requests.byStatusClass["2xx"] > 0,
    "Health 2xx requests count is > 0"
  );

  // ---------------------------------------------------------------------------
  // 9. Organizer Event Bookings List & CSV Export (GET /organizer/events/:id/bookings)
  // ---------------------------------------------------------------------------
  console.log("\n--- 9. Organizer Event Bookings List & CSV Export ---");

  // Access control: owner -> 200, other organizer -> 404, attendee -> 403
  const ownerBookingsRes = await request(`/organizer/events/${ev1Id}/bookings?page=1&limit=2`, {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  assert(
    ownerBookingsRes.status === 200,
    "GET /organizer/events/:id/bookings returns 200 for owner"
  );
  assert(
    ownerBookingsRes.body.meta &&
      ownerBookingsRes.body.meta.page === 1 &&
      ownerBookingsRes.body.meta.limit === 2 &&
      ownerBookingsRes.body.meta.total === 6,
    `Pagination meta matches DB total (got total=${ownerBookingsRes.body.meta?.total}, expected 6)`
  );
  assert(
    ownerBookingsRes.body.data.every((b: any) => b.email === undefined && b.phone === undefined),
    "Organizer bookings list never exposes customer email or phone"
  );

  const otherOrgBookingsRes = await request(`/organizer/events/${ev1Id}/bookings`, {
    headers: { Authorization: `Bearer ${org2.token}` },
  });
  assert(
    otherOrgBookingsRes.status === 404,
    "Other organizer GET /organizer/events/:id/bookings returns 404"
  );

  const attBookingsRes = await request(`/organizer/events/${ev1Id}/bookings`, {
    headers: { Authorization: `Bearer ${att1.token}` },
  });
  assert(attBookingsRes.status === 403, "Attendee GET /organizer/events/:id/bookings returns 403");

  // Status filter
  const confirmedOnlyRes = await request(`/organizer/events/${ev1Id}/bookings?status=CONFIRMED`, {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  assert(
    confirmedOnlyRes.status === 200 &&
      confirmedOnlyRes.body.meta.total === 3 &&
      confirmedOnlyRes.body.data.every((b: any) => b.bookingStatus === "CONFIRMED"),
    "Status filter CONFIRMED returns exact 3 confirmed bookings"
  );

  // Create Arabic-named attendee and formula-injection-named attendee on ev1
  const arabicUser = await prisma.user.findUniqueOrThrow({ where: { id: att1.userId } });
  const prevAtt1Name = arabicUser.name;
  await prisma.user.update({ where: { id: att1.userId }, data: { name: "أحمد محمد" } });
  const prevAtt2Name = (await prisma.user.findUniqueOrThrow({ where: { id: att2.userId } })).name;
  await prisma.user.update({ where: { id: att2.userId }, data: { name: "=CMD('calc')" } });

  // Search by customer name
  const searchArabicRes = await request(
    `/organizer/events/${ev1Id}/bookings?search=${encodeURIComponent("أحمد")}`,
    { headers: { Authorization: `Bearer ${org1.token}` } }
  );
  assert(
    searchArabicRes.status === 200 &&
      searchArabicRes.body.meta.total === 2 &&
      searchArabicRes.body.data.every((b: any) => b.customerName.includes("أحمد")),
    "Search by Arabic customer name filters accurately"
  );

  // CSV export check (BOM, headers, Arabic row, formula neutralization)
  const csvRawRes = await fetch(`${baseUrl}/organizer/events/${ev1Id}/bookings?format=csv`, {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  const csvBuf = Buffer.from(await csvRawRes.arrayBuffer());
  const csvText = csvBuf.subarray(3).toString("utf-8");
  assert(csvRawRes.status === 200, "GET /organizer/events/:id/bookings?format=csv returns 200");
  assert(
    (csvRawRes.headers.get("content-type") || "").includes("text/csv") &&
      (csvRawRes.headers.get("content-disposition") || "").includes(`event-${ev1Id}-bookings.csv`),
    "CSV response sets text/csv and safe Content-Disposition filename"
  );
  assert(
    csvBuf[0] === 0xef &&
      csvBuf[1] === 0xbb &&
      csvBuf[2] === 0xbf &&
      csvText.startsWith(
        "bookingId,customerName,ticketCountByType,totalAmount,paymentStatus,bookingStatus,createdAt"
      ),
    "CSV starts with UTF-8 BOM and expected header row"
  );
  assert(csvText.includes("أحمد محمد"), "CSV contains Arabic customer name intact");
  assert(
    csvText.includes("'=CMD('calc')"),
    "CSV neutralizes customer name starting with '=' using leading apostrophe"
  );

  // Restore attendee names
  await prisma.user.update({ where: { id: att1.userId }, data: { name: prevAtt1Name } });
  await prisma.user.update({ where: { id: att2.userId }, data: { name: prevAtt2Name } });

  // Event with zero bookings (JSON & CSV)
  const emptyJsonRes = await request(`/organizer/events/${ev2Id}/bookings`, {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  assert(
    emptyJsonRes.status === 200 &&
      emptyJsonRes.body.data.length === 0 &&
      emptyJsonRes.body.meta.total === 0,
    "Event with zero bookings returns empty array and total=0"
  );
  const emptyCsvRes = await fetch(`${baseUrl}/organizer/events/${ev2Id}/bookings?format=csv`, {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  const emptyCsvText = await emptyCsvRes.text();
  assert(
    emptyCsvRes.status === 200 && emptyCsvText.trim().split(/\r?\n/).length === 1,
    "Event with zero bookings CSV returns header row only"
  );

  console.log("\n==================================================");
  console.log(`Verification Complete: ${passed} Passed, ${failed} Failed`);
  console.log("==================================================");

  await closeHttpServer(server);
  await prisma.$disconnect();
  await flushAndSetExitCode(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error("FATAL in verify-dashboards:", err);
  await closeHttpServer(server);
  await prisma.$disconnect();
  await flushAndSetExitCode(1);
});
