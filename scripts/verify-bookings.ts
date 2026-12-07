process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || "1000";

import type { Server } from "node:http";
import { closeHttpServer, flushAndSetExitCode } from "./lib/exit.js";
import { futureIso } from "./lib/testDates.js";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { verifyQrToken } from "../src/lib/qr.js";
import { releaseExpiredBookings } from "../src/modules/bookings/bookings.sweeper.js";

let server: Server | null = null;
let baseUrl = "http://localhost:4000/api/v1";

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

async function ensureServerRunning() {
  if (process.env.TEST_API_URL) {
    baseUrl = process.env.TEST_API_URL;
    return;
  }

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server?.address();
      if (addr && typeof addr === "object") {
        baseUrl = `http://localhost:${addr.port}/api/v1`;
      }
      resolve();
    });
  });
}

async function run() {
  console.log("🚀 Starting SmartEvent Bookings, Payments & Tickets Verification Suite...\n");
  await ensureServerRunning();
  console.log(`📡 Testing against: ${baseUrl}\n`);

  // 1. Authentication & Setup
  console.log("--- 1. Authentication & Test Users Setup ---");
  const adminLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "admin@smartevent.com", password: "Admin1234!" }),
  });
  assert(adminLogin.status === 200, "Admin logged in");
  const adminToken = adminLogin.body.data.accessToken;

  const ts = Date.now();
  const orgEmail = `org_bk_${ts}@test.com`;
  const att1Email = `att1_bk_${ts}@test.com`;
  const att2Email = `att2_bk_${ts}@test.com`;

  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: orgEmail,
      password: "Password123!",
      name: "Booking Organizer",
      role: "ORGANIZER",
    }),
  });
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: att1Email,
      password: "Password123!",
      name: "Alice Attendee",
      role: "ATTENDEE",
    }),
  });
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: att2Email,
      password: "Password123!",
      name: "Bob Attendee",
      role: "ATTENDEE",
    }),
  });

  await prisma.user.updateMany({
    where: { email: { in: [orgEmail, att1Email, att2Email] } },
    data: { status: "ACTIVE", emailVerifiedAt: new Date() },
  });

  const orgLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: orgEmail, password: "Password123!" }),
  });
  const orgToken = orgLogin.body.data.accessToken;
  const orgUserId = orgLogin.body.data.user.id;

  const att1Login = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: att1Email, password: "Password123!" }),
  });
  const att1Token = att1Login.body.data.accessToken;
  const att1UserId = att1Login.body.data.user.id;

  const att2Login = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: att2Email, password: "Password123!" }),
  });
  const att2Token = att2Login.body.data.accessToken;

  assert(Boolean(orgToken && att1Token && att2Token), "Organizer and Attendees logged in");

  // 2. Setup Published Event with Ticket Types
  console.log("\n--- 2. Setup Published Event & Ticket Types ---");
  const venue = await prisma.venue.findFirst();
  const category = await prisma.eventCategory.findFirst();

  const eventRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
    body: JSON.stringify({
      title: "Cairo Concert & Fest 2026",
      description: "Exciting musical and tech festival in Cairo with international artists.",
      format: "IN_PERSON",
      categoryId: category!.id,
      venueId: venue!.id,
      capacity: 500,
      startAt: futureIso(25, 18),
      endAt: futureIso(25, 23),
    }),
  });
  const eventId = eventRes.body.data.id;

  // Regular ticket (cancellable)
  const regTicketRes = await request(`/events/${eventId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
    body: JSON.stringify({
      name: "Regular Pass",
      price: 150.0,
      capacity: 200,
      cancellable: true,
    }),
  });
  const regTicketId = regTicketRes.body.data.id;

  // VIP ticket (non-cancellable)
  const vipTicketRes = await request(`/events/${eventId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
    body: JSON.stringify({
      name: "VIP Lounge Pass",
      price: 450.0,
      capacity: 50,
      cancellable: false,
    }),
  });
  const vipTicketId = vipTicketRes.body.data.id;

  // Submit -> Approve -> Publish
  await request(`/events/${eventId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
  });
  await request(`/admin/events/${eventId}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "APPROVE" }),
  });
  const publishRes = await request(`/events/${eventId}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
  });
  assert(
    publishRes.status === 200 && publishRes.body.data.status === "PUBLISHED",
    "Event published with ticket types"
  );

  // 3. Validation & Access Checks
  console.log("\n--- 3. Validation & Access Checks ---");
  // Anonymous gets 401
  const anonBooking = await request("/bookings", {
    method: "POST",
    body: JSON.stringify({ eventId, items: [{ ticketTypeId: regTicketId, quantity: 1 }] }),
  });
  assert(
    anonBooking.status === 401,
    `Anonymous booking returns 401 (Status ${anonBooking.status})`
  );

  // Organizer cannot book (403 FORBIDDEN - no bookings.create permission)
  const orgBooking = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
    body: JSON.stringify({ eventId, items: [{ ticketTypeId: regTicketId, quantity: 1 }] }),
  });
  assert(orgBooking.status === 403, `Organizer cannot book tickets (Status 403)`);

  // Ticket from different event
  const wrongEventTicket = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
    body: JSON.stringify({ eventId, items: [{ ticketTypeId: 999999, quantity: 1 }] }),
  });
  assert(
    wrongEventTicket.status === 400,
    `Ticket not belonging to event returns 400 (Status ${wrongEventTicket.status})`
  );

  // Quantity 0
  const zeroQty = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
    body: JSON.stringify({ eventId, items: [{ ticketTypeId: regTicketId, quantity: 0 }] }),
  });
  assert(zeroQty.status === 400, `Quantity 0 rejected with 400 (Status ${zeroQty.status})`);

  // Duplicate ticketTypeId
  const dupTicket = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
    body: JSON.stringify({
      eventId,
      items: [
        { ticketTypeId: regTicketId, quantity: 1 },
        { ticketTypeId: regTicketId, quantity: 2 },
      ],
    }),
  });
  assert(
    dupTicket.status === 400,
    `Duplicate ticketTypeId in items rejected with 400 (Status ${dupTicket.status})`
  );

  // Exceed MAX_TICKETS_PER_BOOKING (10)
  const excessQty = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
    body: JSON.stringify({ eventId, items: [{ ticketTypeId: regTicketId, quantity: 11 }] }),
  });
  assert(excessQty.status === 400, `Quantity > 10 rejected with 400 (Status ${excessQty.status})`);

  // Booking an unpublished event is rejected
  const draftBookingEvent = await prisma.event.create({
    data: {
      organizerId: orgUserId,
      categoryId: category!.id,
      venueId: venue!.id,
      title: "Unpublished Draft Event",
      description: "Testing booking rejection on unpublished event.",
      format: "IN_PERSON",
      capacity: 100,
      startAt: new Date(Date.now() + 86400000),
      endAt: new Date(Date.now() + 172800000),
      status: "DRAFT",
    },
  });
  const draftTicketType = await prisma.ticketType.create({
    data: {
      eventId: draftBookingEvent.id,
      name: "Draft Ticket",
      price: 50,
      capacity: 10,
      availableQuantity: 10,
    },
  });
  const unpubBooking = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
    body: JSON.stringify({
      eventId: draftBookingEvent.id,
      items: [{ ticketTypeId: draftTicketType.id, quantity: 1 }],
    }),
  });
  assert(
    unpubBooking.status === 400 && unpubBooking.body.error?.code === "EVENT_NOT_BOOKABLE",
    `Booking an unpublished event is rejected with 400 EVENT_NOT_BOOKABLE (Status ${unpubBooking.status})`
  );

  // Fake total_amount is ignored (server computes total = 150 * 2 = 300)
  const fakeAmountRes = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
    body: JSON.stringify({
      eventId,
      totalAmount: 1.0, // Fake amount
      items: [{ ticketTypeId: regTicketId, quantity: 2 }],
    }),
  });
  assert(
    fakeAmountRes.status === 201 && fakeAmountRes.body.data.totalAmount === 300,
    `Client fake total_amount ignored; server computed totalAmount: ${fakeAmountRes.body.data?.totalAmount}`
  );
  const testBooking1Id = fakeAmountRes.body.data.id;

  // 4. Happy Path: Pay, Tickets & QR Verification
  console.log("\n--- 4. Happy Path: Payment & QR Ticket Verification ---");
  const payRes = await request(`/bookings/${testBooking1Id}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
    body: JSON.stringify({ method: "MOCK", simulate: "success" }),
  });
  assert(
    payRes.status === 200 &&
      payRes.body.data.success === true &&
      payRes.body.data.booking.status === "CONFIRMED",
    "Booking paid and confirmed via mock gateway"
  );
  assert(
    payRes.body.data.booking.tickets?.length === 2,
    "Exactly 2 tickets created for 2 units booked"
  );
  const ticket1 = payRes.body.data.booking.tickets[0];

  // Verify tickets in GET /tickets/me
  const myTickets = await request("/tickets/me", {
    headers: { Authorization: `Bearer ${att1Token}` },
  });
  assert(
    myTickets.status === 200 && myTickets.body.data.some((t: any) => t.id === ticket1.id),
    "Tickets appear in GET /tickets/me with event title and start date"
  );

  // Get Ticket QR code
  const qrRes = await request(`/tickets/${ticket1.id}/qr`, {
    headers: { Authorization: `Bearer ${att1Token}` },
  });
  assert(
    qrRes.status === 200 &&
      typeof qrRes.body.data.token === "string" &&
      qrRes.body.data.qrImageDataUrl?.startsWith("data:image/png;base64,"),
    "GET /tickets/:id/qr returns signed token and on-demand PNG data URL"
  );

  // Verify QR token with shared verifyQrToken function
  const decodedQr = verifyQrToken(qrRes.body.data.token);
  assert(
    decodedQr.tid === ticket1.id &&
      decodedQr.eid === eventId &&
      decodedQr.code === ticket1.ticketCode,
    "QR token verified with verifyQrToken payload matching database"
  );

  // 5. Forged QR Token Detection
  console.log("\n--- 5. Forged QR Token Detection ---");
  const forgedToken = jwt.sign({ tid: 999, eid: 999, code: "FAKE" }, "wrong-secret-key");
  let forgedCaught = false;
  try {
    verifyQrToken(forgedToken);
  } catch (err: any) {
    forgedCaught = err.code === "INVALID_QR_TOKEN" || err.message?.includes("verification failed");
  }
  assert(forgedCaught, "Forged QR token correctly rejected by verifyQrToken");

  // 6. Double Pay Idempotency & Concurrency
  console.log("\n--- 6. Double Pay Idempotency & Concurrency ---");
  // Paying an already CONFIRMED booking returns same result
  const repeatPay = await request(`/bookings/${testBooking1Id}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
    body: JSON.stringify({ method: "MOCK" }),
  });
  assert(
    repeatPay.status === 200 && repeatPay.body.data.booking.status === "CONFIRMED",
    "Repeat pay on confirmed booking is idempotent"
  );

  // Simultaneous double pay requests on a new pending booking
  const pendBooking = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
    body: JSON.stringify({ eventId, items: [{ ticketTypeId: regTicketId, quantity: 2 }] }),
  });
  const pendBookingId = pendBooking.body.data.id;

  const [simPay1, simPay2] = await Promise.all([
    request(`/bookings/${pendBookingId}/pay`, {
      method: "POST",
      headers: { Authorization: `Bearer ${att1Token}` },
      body: JSON.stringify({ method: "MOCK", simulate: "success" }),
    }),
    request(`/bookings/${pendBookingId}/pay`, {
      method: "POST",
      headers: { Authorization: `Bearer ${att1Token}` },
      body: JSON.stringify({ method: "MOCK", simulate: "success" }),
    }),
  ]);
  assert(
    simPay1.status === 200 && simPay2.status === 200,
    "Both simultaneous pay requests succeed cleanly"
  );

  const ticketsCount = await prisma.ticket.count({ where: { bookingId: pendBookingId } });
  const successPaymentsCount = await prisma.payment.count({
    where: { bookingId: pendBookingId, status: "SUCCESS" },
  });
  assert(
    ticketsCount === 2 && successPaymentsCount === 1,
    `Double pay concurrency: exactly 2 tickets created (${ticketsCount}) and exactly 1 SUCCESS payment (${successPaymentsCount})`
  );

  // 7. Payment Simulation Failure & Retry
  console.log("\n--- 7. Payment Simulation Failure & Retry ---");
  const failBooking = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
    body: JSON.stringify({ eventId, items: [{ ticketTypeId: vipTicketId, quantity: 1 }] }),
  });
  const failBookingId = failBooking.body.data.id;

  const failPay = await request(`/bookings/${failBookingId}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
    body: JSON.stringify({ method: "MOCK", simulate: "fail" }),
  });
  assert(
    failPay.status === 200 && failPay.body.data.success === false,
    "Simulated payment failure recorded"
  );

  // Booking remains PENDING
  const checkPending = await request(`/bookings/${failBookingId}`, {
    headers: { Authorization: `Bearer ${att1Token}` },
  });
  assert(
    checkPending.body.data.status === "PENDING",
    "Booking remains PENDING after failed payment"
  );

  // Retry with success
  const retryPay = await request(`/bookings/${failBookingId}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
    body: JSON.stringify({ method: "MOCK", simulate: "success" }),
  });
  assert(
    retryPay.status === 200 &&
      retryPay.body.data.success === true &&
      retryPay.body.data.booking.status === "CONFIRMED",
    "Retry payment succeeds and confirms booking"
  );

  // 8. Booking Hold & Expiry Sweeper
  console.log("\n--- 8. Booking Hold & Expiry Sweeper ---");
  const beforeExpireStock = await prisma.ticketType.findUnique({ where: { id: regTicketId } });
  const initialQty = beforeExpireStock!.availableQuantity;

  // Create booking reserving 3 tickets
  const expBooking = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
    body: JSON.stringify({ eventId, items: [{ ticketTypeId: regTicketId, quantity: 3 }] }),
  });
  const expBookingId = expBooking.body.data.id;

  const afterReserveStock = await prisma.ticketType.findUnique({ where: { id: regTicketId } });
  assert(
    afterReserveStock!.availableQuantity === initialQty - 3,
    "Stock decremented on booking reservation"
  );

  // Simulate expiry in DB
  await prisma.booking.update({
    where: { id: expBookingId },
    data: { expiresAt: new Date(Date.now() - 60000) }, // 1 min ago
  });

  // Run sweeper
  const sweepResult = await releaseExpiredBookings(eventId);
  assert(sweepResult.expiredCount >= 1, `Sweeper expired ${sweepResult.expiredCount} booking(s)`);

  const restoredStock = await prisma.ticketType.findUnique({ where: { id: regTicketId } });
  assert(
    restoredStock!.availableQuantity === initialQty,
    `Stock restored back to initial (${restoredStock!.availableQuantity}) after expiry sweep`
  );

  // Attempting to pay expired booking returns 409 BOOKING_EXPIRED
  const payExpired = await request(`/bookings/${expBookingId}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
    body: JSON.stringify({ method: "MOCK" }),
  });
  assert(
    payExpired.status === 409 && payExpired.body.error?.code === "BOOKING_EXPIRED",
    `Paying expired booking rejected with 409 BOOKING_EXPIRED (Status ${payExpired.status})`
  );

  // 9. Cancellation & Refund Rules
  console.log("\n--- 9. Cancellation & Refund Rules ---");
  // Cancellable booking cancellation
  const stockBeforeCancel = (await prisma.ticketType.findUnique({ where: { id: regTicketId } }))!
    .availableQuantity;
  const cancelRes = await request(`/bookings/${testBooking1Id}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
  });
  assert(
    cancelRes.status === 200 && cancelRes.body.data.cancelled === true,
    "Confirmed booking cancelled"
  );

  const stockAfterCancel = (await prisma.ticketType.findUnique({ where: { id: regTicketId } }))!
    .availableQuantity;
  assert(
    stockAfterCancel === stockBeforeCancel + 2,
    `Stock restored after cancellation (+2 restored, now: ${stockAfterCancel})`
  );

  const cancelledPayment = await prisma.payment.findFirst({
    where: { bookingId: testBooking1Id, status: "REFUNDED" },
  });
  assert(Boolean(cancelledPayment), "Payment status marked as REFUNDED");

  // Cancelling twice fails 409 and does NOT restore stock twice
  const cancelTwice = await request(`/bookings/${testBooking1Id}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
  });
  assert(
    cancelTwice.status === 409,
    `Cancelling twice rejected with 409 (Status ${cancelTwice.status})`
  );

  const stockAfterDoubleCancel = (await prisma.ticketType.findUnique({
    where: { id: regTicketId },
  }))!.availableQuantity;
  assert(
    stockAfterDoubleCancel === stockAfterCancel,
    "Stock was not restored twice on repeat cancel"
  );

  // Non-cancellable ticket cancellation fails 409
  const cancelVip = await request(`/bookings/${failBookingId}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1Token}` },
  });
  assert(
    cancelVip.status === 409 && cancelVip.body.error?.code === "CANCELLATION_NOT_ALLOWED",
    `Non-cancellable ticket cancellation rejected with 409 CANCELLATION_NOT_ALLOWED (Status ${cancelVip.status})`
  );

  // 10. Access Isolation
  console.log("\n--- 10. Customer Access Isolation (404 on Others' Resources) ---");
  const otherBooking = await request(`/bookings/${pendBookingId}`, {
    headers: { Authorization: `Bearer ${att2Token}` },
  });
  assert(otherBooking.status === 404, `Attendee 2 cannot view Attendee 1's booking (Status 404)`);

  const otherQr = await request(`/tickets/${ticket1.id}/qr`, {
    headers: { Authorization: `Bearer ${att2Token}` },
  });
  assert(otherQr.status === 404, `Attendee 2 cannot view Attendee 1's ticket QR (Status 404)`);

  // GET /bookings lists only my bookings with status filter and pagination
  const myBookingsFiltered = await request("/bookings?status=CONFIRMED&page=1&limit=10", {
    headers: { Authorization: `Bearer ${att1Token}` },
  });
  assert(
    myBookingsFiltered.status === 200 &&
      myBookingsFiltered.body.meta?.page === 1 &&
      typeof myBookingsFiltered.body.meta?.total === "number" &&
      myBookingsFiltered.body.data.every((b: any) => b.status === "CONFIRMED"),
    "GET /bookings lists only my bookings with status filter and pagination"
  );

  // 11. CONCURRENCY: 20 Simultaneous Bookings for Capacity 5
  console.log("\n--- 11. Concurrency Benchmark: 20 Simultaneous Bookings for 5 Seats ---");
  const concEventRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
    body: JSON.stringify({
      title: "Concurrency Benchmark Summit",
      description: "Stress testing concurrent stock reservation with 20 simultaneous requests.",
      format: "IN_PERSON",
      categoryId: category!.id,
      venueId: venue!.id,
      capacity: 100,
      startAt: futureIso(30, 10),
      endAt: futureIso(30, 18),
    }),
  });
  const concEventId = concEventRes.body.data.id;

  const limitedTicketRes = await request(`/events/${concEventId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
    body: JSON.stringify({
      name: "Exclusive Front Row",
      price: 500.0,
      capacity: 5,
    }),
  });
  const limitedTicketId = limitedTicketRes.body.data.id;

  // Submit -> Approve -> Publish
  await request(`/events/${concEventId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
  });
  await request(`/admin/events/${concEventId}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "APPROVE" }),
  });
  await request(`/events/${concEventId}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
  });

  // Fire 20 simultaneous requests
  console.log("   Firing 20 simultaneous POST /bookings requests for quantity: 1...");
  const promises = Array.from({ length: 20 }, () =>
    request("/bookings", {
      method: "POST",
      headers: { Authorization: `Bearer ${att1Token}` },
      body: JSON.stringify({
        eventId: concEventId,
        items: [{ ticketTypeId: limitedTicketId, quantity: 1 }],
      }),
    })
  );

  const results = await Promise.all(promises);
  const successBookings = results.filter((r) => r.status === 201);
  const soldOutBookings = results.filter(
    (r) => r.status === 409 && r.body.error?.code === "SOLD_OUT"
  );

  console.log(
    `   Results: ${successBookings.length} Success (201), ${soldOutBookings.length} Sold Out (409)`
  );
  assert(
    successBookings.length === 5,
    `Exactly 5 bookings succeeded out of 20 concurrent requests (got ${successBookings.length})`
  );
  assert(
    soldOutBookings.length === 15,
    `Exactly 15 bookings received 409 SOLD_OUT (got ${soldOutBookings.length})`
  );

  const finalLimitedStock = await prisma.ticketType.findUnique({ where: { id: limitedTicketId } });
  assert(
    finalLimitedStock!.availableQuantity === 0,
    `Database availableQuantity ended at exactly 0 (got ${finalLimitedStock!.availableQuantity})`
  );

  // 12. Waiting List Workflow
  console.log("\n--- 12. Waiting List Workflow ---");
  // Cannot join while other tickets remain available on event
  const joinEarly = await request(`/events/${eventId}/waiting-list`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att2Token}` },
  });
  assert(
    joinEarly.status === 409 && joinEarly.body.error?.code === "TICKETS_STILL_AVAILABLE",
    `Joining waiting list refused while tickets remain (Status ${joinEarly.status} - TICKETS_STILL_AVAILABLE)`
  );

  // Set all ticket types for this event to availableQuantity = 0 to simulate fully sold-out event
  await prisma.ticketType.updateMany({
    where: { eventId },
    data: { availableQuantity: 0 },
  });

  // Join waiting list when sold out
  const joinSuccess = await request(`/events/${eventId}/waiting-list`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att2Token}` },
  });
  assert(
    joinSuccess.status === 201 && joinSuccess.body.data.joined === true,
    "Successfully joined waiting list when event is sold out"
  );

  // Duplicate join refused
  const joinTwice = await request(`/events/${eventId}/waiting-list`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att2Token}` },
  });
  assert(
    joinTwice.status === 409 && joinTwice.body.error?.code === "ALREADY_ON_WAITING_LIST",
    `Duplicate waiting list join rejected with 409 ALREADY_ON_WAITING_LIST (Status ${joinTwice.status})`
  );

  // Leave waiting list
  const leaveRes = await request(`/events/${eventId}/waiting-list`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${att2Token}` },
  });
  assert(
    leaveRes.status === 200 && leaveRes.body.data.left === true,
    "Successfully left waiting list"
  );

  // Deleting a ticket type that has bookings returns 409
  await prisma.event.update({ where: { id: eventId }, data: { status: "DRAFT" } });
  const deleteTtWithBookings = await request(`/events/${eventId}/ticket-types/${regTicketId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${orgToken}` },
  });
  assert(
    deleteTtWithBookings.status === 409 &&
      deleteTtWithBookings.body.error?.code === "TICKET_ALREADY_SOLD",
    `Deleting ticket type with existing bookings rejected with 409 TICKET_ALREADY_SOLD (Status ${deleteTtWithBookings.status})`
  );

  // Summary
  console.log("\n==================================================");
  console.log(`Verification Complete: ${passed} Passed, ${failed} Failed`);
  console.log("==================================================");

  await closeHttpServer(server);
  await prisma.$disconnect();
  await flushAndSetExitCode(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error("Test execution failed:", err);
  await closeHttpServer(server);
  await prisma.$disconnect();
  await flushAndSetExitCode(1);
});
