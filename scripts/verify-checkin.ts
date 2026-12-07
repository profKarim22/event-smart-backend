process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || "1000";

import type { Server } from "node:http";
import { closeHttpServer, flushAndSetExitCode } from "./lib/exit.js";
import { io as ioClient } from "socket.io-client";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { env } from "../src/config/env.js";
import { initSocketServer } from "../src/realtime/socket.js";
import { runEventLifecycleSweep } from "../src/modules/events/events.sweeper.js";

let server: Server | null = null;
let baseUrl = "http://localhost:4000/api/v1";
let socketUrl = "http://localhost:4000";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    failed++;
  }
}

async function request(path: string, options: RequestInit = {}) {
  const url = `${baseUrl}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, body: json };
}

let io: ReturnType<typeof initSocketServer> | null = null;

async function ensureServerRunning() {
  if (process.env.TEST_API_URL) {
    baseUrl = process.env.TEST_API_URL;
    socketUrl = process.env.TEST_SOCKET_URL || "http://localhost:4000";
    return;
  }

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      io = initSocketServer(server!);
      const addr = server?.address();
      if (addr && typeof addr === "object") {
        baseUrl = `http://localhost:${addr.port}/api/v1`;
        socketUrl = `http://localhost:${addr.port}`;
      }
      resolve();
    });
  });
}

async function run() {
  console.log("🚀 Starting SmartEvent QR Check-in & Real-Time Attendance Verification Suite...\n");
  await ensureServerRunning();
  console.log(`📡 Testing against: ${baseUrl}`);
  console.log(`🔌 Socket.IO endpoint: ${socketUrl}/realtime\n`);

  // 1. Setup Test Users
  console.log("--- 1. Test Users Setup ---");
  const ts = Date.now();
  const org1Email = `org1_chk_${ts}@test.com`;
  const org2Email = `org2_chk_${ts}@test.com`;
  const attEmail = `att_chk_${ts}@test.com`;

  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: org1Email,
      password: "Password123!",
      name: "Alice Organizer",
      role: "ORGANIZER",
    }),
  });
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: org2Email,
      password: "Password123!",
      name: "Bob Other Organizer",
      role: "ORGANIZER",
    }),
  });
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: attEmail,
      password: "Password123!",
      name: "Charlie Attendee",
      role: "ATTENDEE",
    }),
  });

  await prisma.user.updateMany({
    where: { email: { in: [org1Email, org2Email, attEmail] } },
    data: { status: "ACTIVE", emailVerifiedAt: new Date() },
  });

  const org1Login = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: org1Email, password: "Password123!" }),
  });
  const org1Token = org1Login.body.data.accessToken;
  const org1UserId = org1Login.body.data.user.id;

  const org2Login = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: org2Email, password: "Password123!" }),
  });
  const org2Token = org2Login.body.data.accessToken;

  const attLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: attEmail, password: "Password123!" }),
  });
  const attToken = attLogin.body.data.accessToken;

  const adminLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "admin@smartevent.com", password: "Admin1234!" }),
  });
  const adminToken = adminLogin.body.data.accessToken;

  assert(
    Boolean(org1Token && org2Token && attToken && adminToken),
    "Organizer 1, Organizer 2, Attendee, and Admin authenticated"
  );

  // 2. Setup Events and Tickets
  console.log("\n--- 2. Setup Event & Confirmed Tickets ---");
  const venue = await prisma.venue.findFirst();
  const category = await prisma.eventCategory.findFirst();

  // Event 1: Currently ACTIVE (started 30 mins ago, ends in 2 hours)
  const activeEvent = await prisma.event.create({
    data: {
      organizerId: org1UserId,
      categoryId: category!.id,
      venueId: venue!.id,
      title: "Tech Summit Active 2026",
      description: "Live conference for check-in testing.",
      format: "IN_PERSON",
      capacity: 100,
      startAt: new Date(Date.now() - 30 * 60000), // started 30m ago
      endAt: new Date(Date.now() + 120 * 60000), // ends in 2h
      status: "ACTIVE",
    },
  });

  const vipTicketType = await prisma.ticketType.create({
    data: {
      eventId: activeEvent.id,
      name: "VIP Pass",
      price: 250,
      capacity: 50,
      availableQuantity: 50,
      cancellable: true,
    },
  });

  // Attendee books 3 VIP tickets and pays
  const bookingRes = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({
      eventId: activeEvent.id,
      items: [{ ticketTypeId: vipTicketType.id, quantity: 3 }],
    }),
  });
  const bookingId = bookingRes.body.data.id;

  const payRes = await request(`/bookings/${bookingId}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({ method: "MOCK" }),
  });
  assert(
    payRes.status === 200 && payRes.body.data.booking.status === "CONFIRMED",
    "Booking confirmed with 3 tickets"
  );

  const tickets = await prisma.ticket.findMany({
    where: { bookingId },
    include: { qrTicket: true, ticketType: true },
    orderBy: { id: "asc" },
  });
  assert(tickets.length === 3, "Found 3 confirmed tickets with QR tokens in DB");

  const ticket1 = tickets[0];
  const ticket1Token = ticket1.qrTicket!.token;

  // 3. Happy Path Check-in
  console.log("\n--- 3. Happy Path: Check-in Verification ---");
  const checkin1Res = await request("/checkins/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ token: ticket1Token, gateNumber: "Gate-1A" }),
  });
  assert(
    checkin1Res.status === 200 &&
      checkin1Res.body.data.valid === true &&
      checkin1Res.body.data.ticket.ticketCode === ticket1.ticketCode &&
      checkin1Res.body.data.attendeeName === "Charlie Attendee" &&
      checkin1Res.body.data.checkedInCount === 1 &&
      checkin1Res.body.data.capacity === 100,
    `Happy path check-in successful (attendee: ${checkin1Res.body.data?.attendeeName}, count: ${checkin1Res.body.data?.checkedInCount})`
  );

  const dbTicket1 = await prisma.ticket.findUnique({ where: { id: ticket1.id } });
  assert(dbTicket1?.status === "USED", "Ticket status marked as USED in database");

  // Initial Attendance Stats & History Endpoints
  const attendanceRes = await request(`/organizer/events/${activeEvent.id}/attendance`, {
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(
    attendanceRes.status === 200 &&
      attendanceRes.body.data.checkedInCount === 1 &&
      attendanceRes.body.data.ticketsSold === 3 &&
      attendanceRes.body.data.capacity === 100,
    `GET /organizer/events/:id/attendance accurate (checkedIn: ${attendanceRes.body.data.checkedInCount}, sold: ${attendanceRes.body.data.ticketsSold})`
  );

  const checkinsListRes = await request(`/organizer/events/${activeEvent.id}/checkins`, {
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(
    checkinsListRes.status === 200 &&
      checkinsListRes.body.data.length === 1 &&
      checkinsListRes.body.data[0].gateNumber === "Gate-1A",
    "GET /organizer/events/:id/checkins lists latest check-in record"
  );

  // 4. Replay Protection (ALREADY_USED)
  console.log("\n--- 4. Replay Protection: Re-scanning Already Used Ticket ---");
  const replayRes = await request("/checkins/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ token: ticket1Token, gateNumber: "Gate-1B" }),
  });
  assert(
    replayRes.status === 400 &&
      replayRes.body.success === false &&
      replayRes.body.error?.code === "ALREADY_USED" &&
      replayRes.body.data?.valid === false &&
      replayRes.body.data?.reason === "ALREADY_USED" &&
      Boolean(replayRes.body.data?.firstCheckedInAt),
    `Replay scan rejected with 400 ALREADY_USED and includes firstCheckedInAt (${replayRes.body.data?.firstCheckedInAt})`
  );

  // 5. Concurrency: 10 Simultaneous Scans of the Same Ticket
  console.log("\n--- 5. Concurrency Benchmark: 10 Simultaneous Scans of Same Token ---");
  const ticket2 = tickets[1];
  const ticket2Token = ticket2.qrTicket!.token;

  console.log("   Firing 10 simultaneous POST /checkins/verify requests on ticket 2...");
  const scanPromises = Array.from({ length: 10 }, () =>
    request("/checkins/verify", {
      method: "POST",
      headers: { Authorization: `Bearer ${org1Token}` },
      body: JSON.stringify({ token: ticket2Token, gateNumber: "Gate-Concurrent" }),
    })
  );
  const scanResults = await Promise.all(scanPromises);

  const successScans = scanResults.filter((r) => r.status === 200 && r.body.data?.valid === true);
  const alreadyUsedScans = scanResults.filter(
    (r) => r.status === 400 && r.body.error?.code === "ALREADY_USED" && r.body.data?.valid === false
  );
  const checkinCountInDb = await prisma.checkin.count({ where: { ticketId: ticket2.id } });

  console.log(
    `   Concurrent scan results: ${successScans.length} Success, ${alreadyUsedScans.length} ALREADY_USED`
  );
  assert(successScans.length === 1, `Exactly 1 scan succeeded (got ${successScans.length})`);
  assert(
    alreadyUsedScans.length === 9,
    `Exactly 9 scans received ALREADY_USED (got ${alreadyUsedScans.length})`
  );
  assert(
    checkinCountInDb === 1,
    `Exactly 1 row created in checkins table in database (got ${checkinCountInDb})`
  );

  // 6. Forged Token Detections
  console.log("\n--- 6. Forged QR Token Detection ---");
  // A. Valid JWT shape but signed with wrong secret
  const forgedSecretToken = jwt.sign(
    { tid: ticket1.id, eid: activeEvent.id, code: ticket1.ticketCode },
    "wrong-forged-secret-12345"
  );
  const forgedRes1 = await request("/checkins/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ token: forgedSecretToken }),
  });
  assert(
    forgedRes1.status === 400 &&
      forgedRes1.body.error?.code === "FORGED" &&
      forgedRes1.body.data?.valid === false &&
      forgedRes1.body.data?.reason === "FORGED",
    "Token signed with wrong secret rejected with 400 FORGED"
  );

  // B. Token signature valid, but payload does not match stored qr_tickets row
  const mismatchToken = jwt.sign(
    { tid: ticket1.id, eid: activeEvent.id, code: "SE-MISMATCH99" },
    env.QR_SIGNING_SECRET
  );
  const forgedRes2 = await request("/checkins/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ token: mismatchToken }),
  });
  assert(
    forgedRes2.status === 400 &&
      forgedRes2.body.error?.code === "FORGED" &&
      forgedRes2.body.data?.reason === "FORGED",
    "Token not matching stored qr_tickets row rejected with 400 FORGED"
  );

  // 7. Status Checks: Cancelled, Not Open Yet, Expired
  console.log("\n--- 7. Status Checks: CANCELLED, NOT_OPEN_YET, EXPIRED ---");

  // A. Cancelled ticket
  const ticket3 = tickets[2];
  await prisma.ticket.update({ where: { id: ticket3.id }, data: { status: "CANCELLED" } });
  const cancelledScanRes = await request("/checkins/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ token: ticket3.qrTicket!.token }),
  });
  assert(
    cancelledScanRes.status === 400 &&
      cancelledScanRes.body.error?.code === "CANCELLED" &&
      cancelledScanRes.body.data?.reason === "CANCELLED",
    "Cancelled ticket rejected with 400 CANCELLED"
  );

  // B. Event Not Open Yet (> 120 minutes before startAt)
  const futureEvent = await prisma.event.create({
    data: {
      organizerId: org1UserId,
      categoryId: category!.id,
      venueId: venue!.id,
      title: "Future Expo 2027",
      description: "Opens in 24 hours.",
      format: "IN_PERSON",
      capacity: 50,
      startAt: new Date(Date.now() + 24 * 3600000), // 24h in future
      endAt: new Date(Date.now() + 30 * 3600000),
      status: "PUBLISHED",
    },
  });
  const futureTicketType = await prisma.ticketType.create({
    data: {
      eventId: futureEvent.id,
      name: "Early Pass",
      price: 100,
      capacity: 20,
      availableQuantity: 20,
    },
  });
  const futBookRes = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({
      eventId: futureEvent.id,
      items: [{ ticketTypeId: futureTicketType.id, quantity: 1 }],
    }),
  });
  const futBookingId = futBookRes.body.data.id;
  await request(`/bookings/${futBookingId}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({ method: "MOCK" }),
  });
  const futTicket = await prisma.ticket.findFirst({
    where: { bookingId: futBookingId },
    include: { qrTicket: true },
  });

  const notOpenRes = await request("/checkins/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ token: futTicket!.qrTicket!.token }),
  });
  assert(
    notOpenRes.status === 400 &&
      notOpenRes.body.error?.code === "NOT_OPEN_YET" &&
      notOpenRes.body.data?.reason === "NOT_OPEN_YET",
    "Ticket of event starting in 24h rejected with 400 NOT_OPEN_YET"
  );

  // C. Event Expired / Completed
  await prisma.event.update({
    where: { id: futureEvent.id },
    data: {
      status: "ACTIVE",
      startAt: new Date(Date.now() - 7200000),
      endAt: new Date(Date.now() - 3600000), // ended 1h ago
    },
  });
  await runEventLifecycleSweep(); // sweeper transitions ACTIVE -> COMPLETED

  const expiredScanRes = await request("/checkins/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ token: futTicket!.qrTicket!.token }),
  });
  assert(
    expiredScanRes.status === 400 &&
      expiredScanRes.body.error?.code === "EXPIRED" &&
      expiredScanRes.body.data?.reason === "EXPIRED",
    "Ticket of completed event rejected with 400 EXPIRED"
  );

  // 8. Authorization Checks
  console.log("\n--- 8. Access & Authorization Checks ---");
  // Fresh ticket for auth tests
  const authEvent = await prisma.event.create({
    data: {
      organizerId: org1UserId,
      categoryId: category!.id,
      venueId: venue!.id,
      title: "Auth Testing Event",
      description: "Testing role checks.",
      format: "IN_PERSON",
      capacity: 50,
      startAt: new Date(Date.now() - 60000),
      endAt: new Date(Date.now() + 3600000),
      status: "ACTIVE",
    },
  });
  const authTicketType = await prisma.ticketType.create({
    data: {
      eventId: authEvent.id,
      name: "Auth Ticket",
      price: 50,
      capacity: 10,
      availableQuantity: 10,
    },
  });
  const authBook = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({
      eventId: authEvent.id,
      items: [{ ticketTypeId: authTicketType.id, quantity: 2 }],
    }),
  });
  await request(`/bookings/${authBook.body.data.id}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({ method: "MOCK" }),
  });
  const authTickets = await prisma.ticket.findMany({
    where: { bookingId: authBook.body.data.id },
    include: { qrTicket: true },
  });

  // Anonymous -> 401
  const anonCheckin = await request("/checkins/verify", {
    method: "POST",
    body: JSON.stringify({ token: authTickets[0].qrTicket!.token }),
  });
  assert(anonCheckin.status === 401, "Anonymous verify rejected with 401 (Status 401)");

  // Attendee -> 403 (does not have checkins.verify permission)
  const attCheckin = await request("/checkins/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({ token: authTickets[0].qrTicket!.token }),
  });
  assert(attCheckin.status === 403, "Attendee cannot verify check-in (Status 403)");

  // Different Organizer -> 403 NOT_YOUR_EVENT
  const otherOrgCheckin = await request("/checkins/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${org2Token}` },
    body: JSON.stringify({ token: authTickets[0].qrTicket!.token }),
  });
  assert(
    otherOrgCheckin.status === 403 &&
      otherOrgCheckin.body.error?.code === "NOT_YOUR_EVENT" &&
      otherOrgCheckin.body.data?.reason === "NOT_YOUR_EVENT",
    "Organizer who does not own event rejected with 403 NOT_YOUR_EVENT"
  );

  // Admin -> Succeeds
  const adminCheckin = await request("/checkins/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ token: authTickets[0].qrTicket!.token, gateNumber: "Admin-Gate" }),
  });
  assert(
    adminCheckin.status === 200 && adminCheckin.body.data.valid === true,
    "Admin check-in succeeded"
  );

  // Owner Organizer -> Succeeds
  const ownerCheckin = await request("/checkins/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ token: authTickets[1].qrTicket!.token, gateNumber: "Owner-Gate" }),
  });
  assert(
    ownerCheckin.status === 200 && ownerCheckin.body.data.valid === true,
    "Owner organizer check-in succeeded"
  );

  // 9. Performance Benchmark (NFR-04): 50 Distinct Successful Check-ins & 50 Replays
  console.log(
    "\n--- 9. Performance Benchmark: 50 Distinct Successful Check-ins & 50 Replays (NFR-04) ---"
  );

  // Create an event with capacity 100 and a ticket type with 60 capacity
  const benchEvent = await prisma.event.create({
    data: {
      organizerId: org1UserId,
      categoryId: category!.id,
      venueId: venue!.id,
      title: "Benchmark Timing Event 2026",
      description: "Measuring latency of 50 distinct check-ins and 50 replays.",
      format: "IN_PERSON",
      capacity: 100,
      startAt: new Date(Date.now() - 60000),
      endAt: new Date(Date.now() + 7200000),
      status: "ACTIVE",
    },
  });
  const benchTicketType = await prisma.ticketType.create({
    data: {
      eventId: benchEvent.id,
      name: "Bench Pass",
      price: 10,
      capacity: 60,
      availableQuantity: 60,
    },
  });

  // Book 50 tickets (5 bookings of 10)
  const distinctTokens: string[] = [];
  for (let b = 0; b < 5; b++) {
    const bRes = await request("/bookings", {
      method: "POST",
      headers: { Authorization: `Bearer ${attToken}` },
      body: JSON.stringify({
        eventId: benchEvent.id,
        items: [{ ticketTypeId: benchTicketType.id, quantity: 10 }],
      }),
    });
    const bId = bRes.body.data.id;
    await request(`/bookings/${bId}/pay`, {
      method: "POST",
      headers: { Authorization: `Bearer ${attToken}` },
      body: JSON.stringify({ method: "MOCK" }),
    });
    const bTickets = await prisma.ticket.findMany({
      where: { bookingId: bId },
      include: { qrTicket: true },
      orderBy: { id: "asc" },
    });
    for (const t of bTickets) {
      if (t.qrTicket?.token) {
        distinctTokens.push(t.qrTicket.token);
      }
    }
  }
  assert(distinctTokens.length === 50, `Prepared 50 distinct confirmed tickets for benchmarking`);

  // Part 9A: 50 Distinct SUCCESSFUL Check-ins
  const successTimes: number[] = [];
  let successfulScansCount = 0;
  for (let i = 0; i < 50; i++) {
    const tStart = performance.now();
    const res = await request("/checkins/verify", {
      method: "POST",
      headers: { Authorization: `Bearer ${org1Token}` },
      body: JSON.stringify({ token: distinctTokens[i], gateNumber: `Gate-${i % 4}` }),
    });
    const tEnd = performance.now();
    successTimes.push(tEnd - tStart);
    if (res.status === 200 && res.body.data?.valid === true) {
      successfulScansCount++;
    }
  }

  successTimes.sort((a, b) => a - b);
  const minSuccess = successTimes[0].toFixed(2);
  const maxSuccess = successTimes[successTimes.length - 1].toFixed(2);
  const avgSuccess = (successTimes.reduce((s, t) => s + t, 0) / successTimes.length).toFixed(2);
  const p95Success = successTimes[Math.floor(successTimes.length * 0.95)].toFixed(2);

  console.log(`   50 Distinct Successful Check-ins Timing:`);
  console.log(`   - Min:  ${minSuccess} ms`);
  console.log(`   - Avg:  ${avgSuccess} ms`);
  console.log(`   - P95:  ${p95Success} ms`);
  console.log(`   - Max:  ${maxSuccess} ms`);

  assert(
    successfulScansCount === 50 && Number(p95Success) < 1000,
    `50 distinct successful check-ins executed: P95 is ${p95Success} ms (target < 1000 ms, PASS)`
  );

  // Part 9B: 50 REPLAY Check-ins on the same 50 used tickets
  const replayTimes: number[] = [];
  let replayRejectionsCount = 0;
  for (let i = 0; i < 50; i++) {
    const tStart = performance.now();
    const res = await request("/checkins/verify", {
      method: "POST",
      headers: { Authorization: `Bearer ${org1Token}` },
      body: JSON.stringify({ token: distinctTokens[i], gateNumber: `Gate-Replay` }),
    });
    const tEnd = performance.now();
    replayTimes.push(tEnd - tStart);
    if (res.status === 400 && res.body.error?.code === "ALREADY_USED") {
      replayRejectionsCount++;
    }
  }

  replayTimes.sort((a, b) => a - b);
  const minReplay = replayTimes[0].toFixed(2);
  const maxReplay = replayTimes[replayTimes.length - 1].toFixed(2);
  const avgReplay = (replayTimes.reduce((s, t) => s + t, 0) / replayTimes.length).toFixed(2);
  const p95Replay = replayTimes[Math.floor(replayTimes.length * 0.95)].toFixed(2);

  console.log(`   50 Replay Check-ins Timing:`);
  console.log(`   - Min:  ${minReplay} ms`);
  console.log(`   - Avg:  ${avgReplay} ms`);
  console.log(`   - P95:  ${p95Replay} ms`);
  console.log(`   - Max:  ${maxReplay} ms`);

  assert(
    replayRejectionsCount === 50 && Number(p95Replay) < 1000,
    `50 replay check-ins rejected with ALREADY_USED: P95 is ${p95Replay} ms (target < 1000 ms, PASS)`
  );

  // 10. Real-time Attendance Updates with Socket.IO
  console.log("\n--- 10. Real-time Attendance Updates with Socket.IO ---");

  // A. Connection without token rejected
  await new Promise<void>((resolve) => {
    const unauthClient = ioClient(socketUrl, {
      path: "/realtime",
      transports: ["websocket"],
      reconnection: false,
    });
    unauthClient.on("connect_error", (err) => {
      assert(err.message.includes("token"), `Connection without token rejected (${err.message})`);
      unauthClient.disconnect();
      resolve();
    });
  });

  // B. Attendee cannot join event room
  await new Promise<void>((resolve) => {
    const attSocket = ioClient(socketUrl, {
      path: "/realtime",
      auth: { token: attToken },
      transports: ["websocket"],
      reconnection: false,
    });
    attSocket.on("connect", () => {
      attSocket.emit("join_event", { eventId: activeEvent.id }, (ack: any) => {
        assert(ack.success === false, "Attendee cannot join event room (forbidden)");
        attSocket.disconnect();
        resolve();
      });
    });
  });

  // C. Different organizer cannot join event room
  await new Promise<void>((resolve) => {
    const org2Socket = ioClient(socketUrl, {
      path: "/realtime",
      auth: { token: org2Token },
      transports: ["websocket"],
      reconnection: false,
    });
    org2Socket.on("connect", () => {
      org2Socket.emit("join_event", { eventId: activeEvent.id }, (ack: any) => {
        assert(ack.success === false, "Different organizer cannot join event room (forbidden)");
        org2Socket.disconnect();
        resolve();
      });
    });
  });

  // D. Owner organizer joins room and receives real-time attendance_update on check-in
  const ownerSocket = ioClient(socketUrl, {
    path: "/realtime",
    auth: { token: org1Token },
    transports: ["websocket"],
    reconnection: false,
  });

  await new Promise<void>((resolve) => {
    ownerSocket.on("connect", () => {
      ownerSocket.emit("join_event", { eventId: activeEvent.id }, (ack: any) => {
        assert(ack.success === true, "Owner organizer successfully joined event room");
        resolve();
      });
    });
  });

  // Prepare a fresh ticket on activeEvent
  const rtBookRes = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({
      eventId: activeEvent.id,
      items: [{ ticketTypeId: vipTicketType.id, quantity: 1 }],
    }),
  });
  await request(`/bookings/${rtBookRes.body.data.id}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({ method: "MOCK" }),
  });
  const rtTicket = await prisma.ticket.findFirst({
    where: { bookingId: rtBookRes.body.data.id },
    include: { qrTicket: true },
  });

  let receivedPayload: any = null;
  ownerSocket.on("attendance_update", (data) => {
    receivedPayload = data;
  });

  // Verify ticket over HTTP
  const scanRtRes = await request("/checkins/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ token: rtTicket!.qrTicket!.token, gateNumber: "Gate-RT" }),
  });
  assert(scanRtRes.status === 200, "Ticket checked in over HTTP");

  // Wait up to 2 seconds for WebSocket event
  const waitStart = Date.now();
  while (!receivedPayload && Date.now() - waitStart < 2000) {
    await new Promise((r) => setTimeout(r, 50));
  }

  assert(
    receivedPayload &&
      receivedPayload.eventId === activeEvent.id &&
      receivedPayload.checkedInCount >= 3 &&
      receivedPayload.totalCapacity === 100,
    `attendance_update arrived in real time via Socket.IO within 2s (checkedInCount: ${receivedPayload?.checkedInCount}, capacity: ${receivedPayload?.totalCapacity})`
  );

  ownerSocket.disconnect();

  // Summary
  console.log("\n==================================================");
  console.log(`Verification Complete: ${passed} Passed, ${failed} Failed`);
  console.log("==================================================");

  if (io) io.close();
  await closeHttpServer(server);
  await prisma.$disconnect();
  await flushAndSetExitCode(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error("Test execution failed:", err);
  if (io) io.close();
  await closeHttpServer(server);
  await prisma.$disconnect();
  await flushAndSetExitCode(1);
});
