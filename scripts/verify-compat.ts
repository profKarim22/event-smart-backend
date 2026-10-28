process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || "1000";

import type { Server } from "node:http";
import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

let server: Server | null = null;
let baseUrl = "http://localhost:4000/api/v1";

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
  try {
    const res = await fetch("http://localhost:4000/api/v1/health");
    if (res.ok) {
      baseUrl = "http://localhost:4000/api/v1";
      return;
    }
  } catch {
    // Port 4000 not reachable, start app dynamically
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

async function main() {
  await ensureServerRunning();
  console.log("==================================================");
  console.log("MariaDB Specific Compatibility Verification Suite");
  console.log(`Testing against: ${baseUrl}`);
  console.log("==================================================\n");

  const ts = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  // -------------------------------------------------------------------------
  // 1. JSON Columns Check
  // -------------------------------------------------------------------------
  console.log(">>> CHECK 1: JSON Columns (Customer preferencesJson & Vendor service_areas_json)");

  // 1a. Customer preferencesJson
  const custEmail = `cust_json_${ts}@test.com`;
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: custEmail,
      password: "Password123!",
      name: "Customer Json Test",
      role: "ATTENDEE",
    }),
  });
  const custDb = await prisma.user.findUnique({ where: { email: custEmail } });
  await prisma.user.update({
    where: { id: custDb!.id },
    data: { status: "ACTIVE", emailVerifiedAt: new Date() },
  });

  const custLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: custEmail, password: "Password123!" }),
  });
  const custToken = custLogin.body.data.accessToken;

  await request("/users/me", {
    method: "PATCH",
    headers: { Authorization: `Bearer ${custToken}` },
    body: JSON.stringify({
      preferencesJson: { theme: "dark", categories: ["music", "tech"] },
    }),
  });

  const getCust = await request("/users/me", {
    headers: { Authorization: `Bearer ${custToken}` },
  });

  const returnedCustPref = getCust.body.data.profile.preferencesJson;
  const isCustJsonObj =
    typeof returnedCustPref === "object" &&
    returnedCustPref !== null &&
    !Array.isArray(returnedCustPref) &&
    returnedCustPref.theme === "dark" &&
    Array.isArray(returnedCustPref.categories) &&
    returnedCustPref.categories[0] === "music" &&
    returnedCustPref.categories[1] === "tech";

  console.log("Customer preferencesJson Raw Returned:", JSON.stringify(returnedCustPref));
  console.log("Type of preferencesJson:", typeof returnedCustPref);
  console.log("Is real object (not string):", isCustJsonObj);

  // 1b. Vendor service_areas_json
  const vendorEmail = `vendor_json_${ts}@test.com`;
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: vendorEmail,
      password: "Password123!",
      name: "Vendor Json Test",
      role: "VENDOR",
    }),
  });
  const vendorDb = await prisma.user.findUnique({ where: { email: vendorEmail } });
  await prisma.user.update({
    where: { id: vendorDb!.id },
    data: { status: "ACTIVE", emailVerifiedAt: new Date() },
  });

  const vendorLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: vendorEmail, password: "Password123!" }),
  });
  const vendorToken = vendorLogin.body.data.accessToken;

  await request("/users/me", {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendorToken}` },
    body: JSON.stringify({
      company_name: "Vendor JSON Logistics",
      service_areas_json: ["Cairo", "Giza", "Alexandria"],
    }),
  });

  const getVendor = await request("/users/me", {
    headers: { Authorization: `Bearer ${vendorToken}` },
  });

  const returnedVendorAreas = getVendor.body.data.profile.serviceAreasJson;
  const isVendorJsonArray =
    Array.isArray(returnedVendorAreas) &&
    returnedVendorAreas.length === 3 &&
    returnedVendorAreas[0] === "Cairo";

  console.log("Vendor serviceAreasJson Raw Returned:", JSON.stringify(returnedVendorAreas));
  console.log("Is real Array object (not string):", isVendorJsonArray);

  if (isCustJsonObj && isVendorJsonArray) {
    console.log("✅ JSON Columns Status: OK\n");
  } else {
    console.error("❌ JSON Columns Status: PROBLEM\n");
  }

  // -------------------------------------------------------------------------
  // 2. Decimal Check (Ticket price 100.50, Booking total 201.00)
  // -------------------------------------------------------------------------
  console.log(">>> CHECK 2: Decimal (100.50 ticket price, 2 x 100.50 = 201.00 booking total)");

  // Organizer setup
  const orgEmail = `org_dec_${ts}@test.com`;
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: orgEmail,
      password: "Password123!",
      name: "Org Decimal Test",
      role: "ORGANIZER",
    }),
  });
  const orgDb = await prisma.user.findUnique({ where: { email: orgEmail } });
  await prisma.user.update({
    where: { id: orgDb!.id },
    data: { status: "ACTIVE", emailVerifiedAt: new Date() },
  });
  const orgLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: orgEmail, password: "Password123!" }),
  });
  const orgToken = orgLogin.body.data.accessToken;

  // Create event & ticket type
  const eventRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
    body: JSON.stringify({
      categoryId: 1,
      title: `Decimal Precision Event ${ts}`,
      description: "Testing exact decimal storage and calculations",
      format: "ONLINE",
      startAt: "2027-09-01T10:00:00.000Z",
      endAt: "2027-09-01T18:00:00.000Z",
      capacity: 100,
    }),
  });
  const eventId = eventRes.body.data.id;

  const ticketTypeRes = await request(`/events/${eventId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
    body: JSON.stringify({
      name: "Standard Decimal Ticket",
      price: 100.50,
      capacity: 50,
    }),
  });
  const ticketTypeId = ticketTypeRes.body.data.id;
  const returnedPrice = ticketTypeRes.body.data.price;

  // Submit event
  await request(`/events/${eventId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
  });

  const adminEmail = process.env.ADMIN_EMAIL || "admin@smartevent.com";
  const adminPassword = process.env.ADMIN_PASSWORD || "Admin1234!";
  const adminLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  });
  const adminToken = adminLogin.body.data.accessToken;

  await request(`/admin/events/${eventId}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "APPROVE" }),
  });

  await request(`/events/${eventId}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
  });

  // Customer books 2 tickets (2 * 100.50 = 201.00)
  const bookingRes = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${custToken}` },
    body: JSON.stringify({
      eventId,
      items: [{ ticketTypeId, quantity: 2 }],
    }),
  });
  const returnedTotal = bookingRes.body.data.totalAmount;

  // Query database directly for raw column values
  const dbTicketType = await prisma.ticketType.findUnique({ where: { id: ticketTypeId } });
  const dbBooking = await prisma.booking.findUnique({ where: { id: bookingRes.body.data.id } });

  console.log("Ticket Type Price in API response:", returnedPrice);
  console.log("Ticket Type Price in Database:", dbTicketType?.price.toString());
  console.log("Booking Total in API response:", returnedTotal);
  console.log("Booking Total in Database:", dbBooking?.totalAmount.toString());

  const decimalExact =
    Number(returnedPrice) === 100.5 &&
    dbTicketType?.price.toNumber() === 100.5 &&
    Number(returnedTotal) === 201 &&
    dbBooking?.totalAmount.toNumber() === 201;

  if (decimalExact) {
    console.log("✅ Decimal Precision Status: OK\n");
  } else {
    console.error("❌ Decimal Precision Status: PROBLEM\n");
  }

  // -------------------------------------------------------------------------
  // 3. Dates Round-trip Check (Explicit UTC ISO string preservation)
  // -------------------------------------------------------------------------
  console.log(">>> CHECK 3: Dates (Explicit UTC ISO string round-trip without timezone drift)");

  const explicitStartUtc = "2027-11-20T14:30:00.000Z";
  const explicitEndUtc = "2027-11-20T20:45:00.000Z";

  const dateEventRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
    body: JSON.stringify({
      categoryId: 1,
      title: `Date Precision Event ${ts}`,
      description: "Testing UTC date ISO preservation",
      format: "ONLINE",
      startAt: explicitStartUtc,
      endAt: explicitEndUtc,
      capacity: 50,
    }),
  });
  const dateEventId = dateEventRes.body.data.id;

  const getDateEvent = await request(`/events/${dateEventId}`, {
    headers: { Authorization: `Bearer ${orgToken}` },
  });

  const returnedStart = new Date(getDateEvent.body.data.startAt).toISOString();
  const returnedEnd = new Date(getDateEvent.body.data.endAt).toISOString();

  console.log("Input StartAt UTC:   ", explicitStartUtc);
  console.log("Returned StartAt UTC:", returnedStart);
  console.log("Input EndAt UTC:     ", explicitEndUtc);
  console.log("Returned EndAt UTC:  ", returnedEnd);

  const datesMatch = returnedStart === explicitStartUtc && returnedEnd === explicitEndUtc;
  if (datesMatch) {
    console.log("✅ Dates Round-trip Status: OK\n");
  } else {
    console.error("❌ Dates Round-trip Status: PROBLEM\n");
  }

  // -------------------------------------------------------------------------
  // 4. Concurrency: 20-Concurrent-Bookings & 10-Concurrent-Scans
  // -------------------------------------------------------------------------
  console.log(">>> CHECK 4: Concurrency (20 concurrent bookings for 5 seats & 10 concurrent scans)");

  // 4a. 20 concurrent bookings for 5 seats
  const concEventRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
    body: JSON.stringify({
      categoryId: 1,
      title: `Concurrency Event ${ts}`,
      description: "20 concurrent requests for 5 seats",
      format: "ONLINE",
      startAt: "2027-12-01T10:00:00.000Z",
      endAt: "2027-12-01T18:00:00.000Z",
      capacity: 5,
    }),
  });
  const concEventId = concEventRes.body.data.id;

  const concTicketRes = await request(`/events/${concEventId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${orgToken}` },
    body: JSON.stringify({
      name: "Limited Ticket",
      price: 10,
      capacity: 5,
    }),
  });
  const concTicketTypeId = concTicketRes.body.data.id;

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

  console.log("Firing 20 simultaneous booking requests using attendee token...");
  const bookingPromises = Array.from({ length: 20 }, () =>
    request("/bookings", {
      method: "POST",
      headers: { Authorization: `Bearer ${custToken}` },
      body: JSON.stringify({
        eventId: concEventId,
        items: [{ ticketTypeId: concTicketTypeId, quantity: 1 }],
      }),
    })
  );

  const bookingResults = await Promise.all(bookingPromises);
  const successBookings = bookingResults.filter((r) => r.status === 201).length;
  const soldOutBookings = bookingResults.filter(
    (r) => r.status === 409 && r.body.error?.code === "SOLD_OUT"
  ).length;

  const dbConcTicket = await prisma.ticketType.findUnique({ where: { id: concTicketTypeId } });
  console.log(`Concurrent Booking Results: ${successBookings} Succeeded (201), ${soldOutBookings} Sold Out (409)`);
  console.log(`Database availableQuantity: ${dbConcTicket?.availableQuantity}`);

  const bookingsConcurrencyPass =
    successBookings === 5 && soldOutBookings === 15 && dbConcTicket?.availableQuantity === 0;

  // 4b. 10 concurrent scans on 1 ticket
  console.log("\nPreparing 1 ticket for 10 concurrent scans...");
  const firstSuccess = bookingResults.find((r) => r.status === 201);
  const firstBookingId = firstSuccess.body.data.id;
  await request(`/bookings/${firstBookingId}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${custToken}` },
    body: JSON.stringify({ method: "MOCK", simulate: "success" }),
  });

  const ticketsMe = await request("/tickets/me", {
    headers: { Authorization: `Bearer ${custToken}` },
  });
  const myTicket = ticketsMe.body.data[0];

  const qrRes = await request(`/tickets/${myTicket.id}/qr`, {
    headers: { Authorization: `Bearer ${custToken}` },
  });
  const qrToken = qrRes.body.data.token;

  // Fast forward event to NOW so check-in is open
  await prisma.event.update({
    where: { id: concEventId },
    data: {
      startAt: new Date(Date.now() - 30 * 60 * 1000), // started 30 mins ago
      endAt: new Date(Date.now() + 2 * 60 * 60 * 1000), // ends in 2 hours
      status: "ACTIVE",
    },
  });

  console.log("Firing 10 simultaneous check-in scan requests...");
  const scanPromises = Array.from({ length: 10 }).map(() =>
    request("/checkins/verify", {
      method: "POST",
      headers: { Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ token: qrToken }),
    })
  );

  const scanResults = await Promise.all(scanPromises);
  const successScans = scanResults.filter((r) => r.status === 200).length;
  const replayScans = scanResults.filter(
    (r) => r.status === 400 && r.body.error?.code === "ALREADY_USED"
  ).length;

  const checkinRowCount = await prisma.checkin.count({ where: { ticketId: myTicket.id } });
  console.log(`Concurrent Scan Results: ${successScans} Succeeded (200), ${replayScans} Already Used (400)`);
  console.log(`Database checkins row count: ${checkinRowCount}`);

  const scansConcurrencyPass = successScans === 1 && replayScans === 9 && checkinRowCount === 1;

  if (bookingsConcurrencyPass && scansConcurrencyPass) {
    console.log("✅ Concurrency Status: OK\n");
  } else {
    console.error("❌ Concurrency Status: PROBLEM\n");
  }

  const allPassed =
    isCustJsonObj &&
    isVendorJsonArray &&
    decimalExact &&
    datesMatch &&
    bookingsConcurrencyPass &&
    scansConcurrencyPass;

  console.log("==================================================");
  console.log(`OVERALL COMPATIBILITY: ${allPassed ? "ALL CHECKS OK" : "PROBLEM ENCOUNTERED"}`);
  console.log("==================================================");

  if (server) server.close();
  await prisma.$disconnect();
  process.exit(allPassed ? 0 : 1);
}

main().catch(async (err) => {
  console.error("Error in MariaDB compat test:", err);
  if (server) server.close();
  await prisma.$disconnect();
  process.exit(1);
});
