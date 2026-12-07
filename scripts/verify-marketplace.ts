process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || "1000";

import type { Server } from "node:http";
import { closeHttpServer, flushAndSetExitCode } from "./lib/exit.js";
import { futureIso } from "./lib/testDates.js";
import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { runRfqExpirySweep } from "../src/modules/marketplace/rfq.sweeper.js";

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
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }
  return { status: res.status, headers: res.headers, body };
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

async function createUser(
  email: string,
  roleName: "ORGANIZER" | "VENDOR" | "ATTENDEE",
  name: string
) {
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({ email, password: "Password123!", name, role: roleName }),
  });
  const user = await prisma.user.findUnique({ where: { email } });
  await prisma.user.update({
    where: { id: user!.id },
    data: { status: "ACTIVE", emailVerifiedAt: new Date() },
  });
  const loginRes = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password: "Password123!" }),
  });
  return {
    id: user!.id,
    token: loginRes.body.data.accessToken,
  };
}

async function run() {
  await ensureServerRunning();
  console.log("==================================================");
  console.log("SmartEvent Marketplace Core Verification Suite");
  console.log(`Testing against: ${baseUrl}`);
  console.log("==================================================\n");

  const ts = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  // 0. Setup Users
  const adminEmail = process.env.ADMIN_EMAIL || "admin@smartevent.com";
  const adminPassword = process.env.ADMIN_PASSWORD || "Admin1234!";
  const adminLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  });
  const adminToken = adminLogin.body.data.accessToken;

  const org1 = await createUser(`org1_mkt_${ts}@test.com`, "ORGANIZER", "Organizer One");
  const org2 = await createUser(`org2_mkt_${ts}@test.com`, "ORGANIZER", "Organizer Two");
  const vendor1 = await createUser(`vendor1_mkt_${ts}@test.com`, "VENDOR", "Vendor Alpha");
  const vendor2 = await createUser(`vendor2_mkt_${ts}@test.com`, "VENDOR", "Vendor Beta");
  const vendorUnverified = await createUser(
    `vendor_unv_mkt_${ts}@test.com`,
    "VENDOR",
    "Vendor Unverified"
  );
  const attendee = await createUser(`att_mkt_${ts}@test.com`, "ATTENDEE", "Attendee Buyer");

  // Verify vendor1 & vendor2 companies
  await prisma.executionCompany.update({
    where: { userId: vendor1.id },
    data: { verificationStatus: "VERIFIED", companyName: "Alpha Staging & AV", location: "Cairo" },
  });
  await prisma.executionCompany.update({
    where: { userId: vendor2.id },
    data: { verificationStatus: "VERIFIED", companyName: "Beta Audio Visual", location: "Giza" },
  });
  // vendorUnverified stays PENDING
  await prisma.executionCompany.update({
    where: { userId: vendorUnverified.id },
    data: {
      verificationStatus: "PENDING",
      companyName: "Unverified Productions",
      location: "Alexandria",
    },
  });

  // Services setup: Pick service 1 for matching, service 2 for unmatching
  const services = await prisma.service.findMany({ take: 2 });
  const matchingServiceId = services[0].id;
  const otherServiceId = services[1].id;

  // Add matching service to vendor1 & vendor2 catalog
  await prisma.companyService.createMany({
    data: [
      {
        companyId: vendor1.id,
        serviceId: matchingServiceId,
        isAvailable: true,
        pricingReference: "5000/day",
      },
      {
        companyId: vendor2.id,
        serviceId: matchingServiceId,
        isAvailable: true,
        pricingReference: "4000/day",
      },
    ],
  });

  // Setup Event for org1
  const venue = await prisma.venue.findFirst();
  const category = await prisma.eventCategory.findFirst();

  const eventRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      categoryId: category!.id,
      venueId: venue!.id,
      title: `Grand Tech Expo ${ts}`,
      description: "Annual Tech Expo with multiple stages",
      format: "IN_PERSON",
      startAt: futureIso(30, 10),
      endAt: futureIso(35, 20),
      capacity: 500,
    }),
  });
  const eventId = eventRes.body.data.id;

  // Setup Cancelled Event for validation
  const cancelledEventRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      categoryId: category!.id,
      venueId: venue!.id,
      title: `Cancelled Expo ${ts}`,
      description: "Will be cancelled immediately",
      format: "IN_PERSON",
      startAt: futureIso(60, 10),
      endAt: futureIso(65, 20),
      capacity: 100,
    }),
  });
  const cancelledEventId = cancelledEventRes.body.data.id;
  await prisma.event.update({ where: { id: cancelledEventId }, data: { status: "CANCELLED" } });

  // -------------------------------------------------------------------------
  // 1. Full Happy Path
  // -------------------------------------------------------------------------
  console.log("\n--- 1. Full Happy Path ---");

  // 1a. Organizer creates an RFQ
  const createRfqRes = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: matchingServiceId,
      title: "Audio Visual & Lighting Rigging for Main Hall",
      requirementsText:
        "Require full high-definition line arrays, lighting trusses, 4 wireless mics, and 2 on-site sound engineers.",
      estimatedBudget: 25000,
      executionDate: futureIso(32, 10),
      quotationDeadline: futureIso(25, 18),
    }),
  });
  assert(createRfqRes.status === 201, "Organizer creates RFQ successfully (Status 201)");
  const rfqId = createRfqRes.body.data.id;
  assert(createRfqRes.body.data.status === "OPEN", "New RFQ has status OPEN");

  // 1b. Two vendors submit quotations
  const quote1Res = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: rfqId,
      proposedPrice: 22000,
      scopeOfWork:
        "Full AV setup, 8 line arrays, 4 subs, digital mixing console with 2 certified technicians.",
      deliveryDays: 2,
      terms: "50% advance, 50% on delivery",
      deliverables: { engineerCount: 2, sparesIncluded: true },
    }),
  });
  assert(quote1Res.status === 201, "Vendor 1 submits quotation successfully (Status 201)");
  const quote1Id = quote1Res.body.data.id;

  const quote2Res = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor2.token}` },
    body: JSON.stringify({
      requestId: rfqId,
      proposedPrice: 19500,
      scopeOfWork: "Complete lighting and sound system package with standard rigging hardware.",
      deliveryDays: 4,
      terms: "100% post-event completion",
      deliverables: { engineerCount: 1 },
    }),
  });
  assert(quote2Res.status === 201, "Vendor 2 submits quotation successfully (Status 201)");
  const quote2Id = quote2Res.body.data.id;

  // 1c. Organizer compares quotations (sort by price & deliveryDays, cheapest and fastest flags)
  const comparePriceRes = await request(`/rfq/${rfqId}/quotations?sort=price`, {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  assert(
    comparePriceRes.status === 200,
    "Organizer compares quotations sorted by price (Status 200)"
  );
  const sortedByPrice = comparePriceRes.body.data.quotations;
  assert(sortedByPrice.length === 2, "Comparison view shows 2 non-withdrawn quotations");
  assert(sortedByPrice[0].proposedPrice === 19500, "First quote is cheapest (Beta 19500)");
  assert(sortedByPrice[0].isCheapest === true, "Cheapest flag is true on quote 2");
  assert(sortedByPrice[0].isFastest === false, "Fastest flag is false on quote 2");
  assert(sortedByPrice[1].proposedPrice === 22000, "Second quote is Alpha (22000)");
  assert(sortedByPrice[1].isFastest === true, "Fastest flag is true on quote 1 (2 days)");

  const compareDaysRes = await request(`/rfq/${rfqId}/quotations?sort=deliveryDays`, {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  assert(compareDaysRes.status === 200, "Organizer compares quotations sorted by deliveryDays");
  const sortedByDays = compareDaysRes.body.data.quotations;
  assert(sortedByDays[0].deliveryDays === 2, "First quote sorted by deliveryDays has 2 days");
  assert(sortedByDays[1].deliveryDays === 4, "Second quote sorted by deliveryDays has 4 days");

  // 1d. Organizer selects Vendor 2 (award RFQ)
  const awardRes = await request(`/rfq/${rfqId}/select-vendor`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      quotationId: quote2Id,
      termsText: "Agreed payment terms: 100% upon delivery and testing.",
    }),
  });
  assert(awardRes.status === 200, "Organizer selects vendor successfully (Status 200)");
  assert(awardRes.body.data.rfq.status === "AWARDED", "RFQ status updated to AWARDED");
  assert(awardRes.body.data.contract.status === "ACTIVE", "Contract created with status ACTIVE");
  assert(
    awardRes.body.data.order.status === "PENDING",
    "Service order created with status PENDING"
  );
  assert(
    awardRes.body.data.order.orderNumber.startsWith("SO-"),
    "Service order number starts with SO-"
  );
  const serviceOrderId = awardRes.body.data.order.id;
  const contractId = awardRes.body.data.contract.id;

  // Verify quotation statuses in DB
  const dbChosenQuote = await prisma.quotation.findUnique({ where: { id: quote2Id } });
  const dbOtherQuote = await prisma.quotation.findUnique({ where: { id: quote1Id } });
  assert(dbChosenQuote?.status === "ACCEPTED", "Chosen quotation status moved to ACCEPTED in DB");
  assert(dbOtherQuote?.status === "REJECTED", "Other quotation status moved to REJECTED in DB");

  // 1e. Vendor walks the service order through lifecycle
  // PENDING -> ACCEPTED
  const acceptOrderRes = await request(`/service-orders/${serviceOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor2.token}` },
    body: JSON.stringify({ status: "ACCEPTED" }),
  });
  assert(acceptOrderRes.status === 200, "Vendor accepts service order (PENDING -> ACCEPTED)");
  assert(acceptOrderRes.body.data.status === "ACCEPTED", "Order status is ACCEPTED");

  // ACCEPTED -> IN_PROGRESS
  const startOrderRes = await request(`/service-orders/${serviceOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor2.token}` },
    body: JSON.stringify({ status: "IN_PROGRESS" }),
  });
  assert(startOrderRes.status === 200, "Vendor starts service order (ACCEPTED -> IN_PROGRESS)");
  assert(startOrderRes.body.data.status === "IN_PROGRESS", "Order status is IN_PROGRESS");

  // IN_PROGRESS -> COMPLETED
  const completeOrderRes = await request(`/service-orders/${serviceOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor2.token}` },
    body: JSON.stringify({ status: "COMPLETED" }),
  });
  assert(
    completeOrderRes.status === 200,
    "Vendor completes service order (IN_PROGRESS -> COMPLETED)"
  );
  assert(completeOrderRes.body.data.status === "COMPLETED", "Order status is COMPLETED");
  assert(
    Boolean(completeOrderRes.body.data.completionDate),
    "Service order completionDate is recorded"
  );

  // Verify contract is FULFILLED
  const dbContractAfterCompletion = await prisma.contract.findUnique({ where: { id: contractId } });
  assert(
    dbContractAfterCompletion?.status === "FULFILLED",
    "Contract status is FULFILLED after order completion"
  );

  // -------------------------------------------------------------------------
  // 2. Visibility & Authorization Isolation
  // -------------------------------------------------------------------------
  console.log("\n--- 2. Visibility & Authorization Isolation ---");

  // Create a fresh open RFQ for visibility checks
  const freshRfqRes = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: matchingServiceId,
      title: "Catering Logistics and Buffet",
      requirementsText: "Catering service for 300 VIP guests including desserts and coffee breaks.",
      executionDate: futureIso(33, 12),
      quotationDeadline: futureIso(26, 18),
    }),
  });
  const freshRfqId = freshRfqRes.body.data.id;

  // Vendor 1 quotes on fresh RFQ
  await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: freshRfqId,
      proposedPrice: 15000,
      scopeOfWork: "Full catering for 300 VIPs.",
      deliveryDays: 1,
    }),
  });

  // Vendor 2 views GET /rfq/:id: MUST NOT see vendor 1's quotation
  const vendor2View = await request(`/rfq/${freshRfqId}`, {
    headers: { Authorization: `Bearer ${vendor2.token}` },
  });
  assert(vendor2View.status === 200, "Vendor 2 views matching RFQ (Status 200)");
  assert(vendor2View.body.data.myQuotation === null, "Vendor 2 myQuotation is null");
  assert(!vendor2View.body.data.quotations, "Vendor 2 NEVER sees other vendors' quotations list");
  assert(!vendor2View.body.data.quotationsCount, "Vendor 2 does not receive quotationsCount");

  // Vendor 1 views GET /rfq/:id: sees only own quotation
  const vendor1View = await request(`/rfq/${freshRfqId}`, {
    headers: { Authorization: `Bearer ${vendor1.token}` },
  });
  assert(vendor1View.status === 200, "Vendor 1 views RFQ (Status 200)");
  assert(
    vendor1View.body.data.myQuotation?.proposedPrice === "15000" ||
      Number(vendor1View.body.data.myQuotation?.proposedPrice) === 15000,
    "Vendor 1 sees own quotation in myQuotation"
  );

  // Vendor without matching service in catalog gets 404 on GET /rfq/:id
  const uncataloguedRfqRes = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: otherServiceId,
      title: "Security & Guarding Services",
      requirementsText: "Armed guards and perimeter security for the venue entrance.",
      executionDate: futureIso(34, 8),
      quotationDeadline: futureIso(27, 18),
    }),
  });
  const uncataloguedRfqId = uncataloguedRfqRes.body.data.id;

  const vendor1NoCatalog = await request(`/rfq/${uncataloguedRfqId}`, {
    headers: { Authorization: `Bearer ${vendor1.token}` },
  });
  assert(
    vendor1NoCatalog.status === 404,
    "Vendor without matching service in catalog gets 404 on RFQ"
  );

  const quoteNoCatalog = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: uncataloguedRfqId,
      proposedPrice: 10000,
      scopeOfWork: "Security personnel.",
      deliveryDays: 1,
    }),
  });
  assert(
    quoteNoCatalog.status === 400,
    "Vendor without service in catalog gets 400 when quoting (SERVICE_NOT_IN_CATALOG)"
  );

  // Unverified vendor gets 403 COMPANY_NOT_VERIFIED
  const unvRfqList = await request("/rfq", {
    headers: { Authorization: `Bearer ${vendorUnverified.token}` },
  });
  assert(unvRfqList.status === 403, "Unverified vendor gets 403 COMPANY_NOT_VERIFIED on GET /rfq");

  const unvRfqGet = await request(`/rfq/${freshRfqId}`, {
    headers: { Authorization: `Bearer ${vendorUnverified.token}` },
  });
  assert(
    unvRfqGet.status === 403,
    "Unverified vendor gets 403 COMPANY_NOT_VERIFIED on GET /rfq/:id"
  );

  const unvQuote = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendorUnverified.token}` },
    body: JSON.stringify({
      requestId: freshRfqId,
      proposedPrice: 10000,
      scopeOfWork: "Test scope.",
      deliveryDays: 2,
    }),
  });
  assert(
    unvQuote.status === 403,
    "Unverified vendor gets 403 COMPANY_NOT_VERIFIED on POST /quotations"
  );

  // Another organizer gets 404 on RFQ, its quotations and select-vendor
  const org2RfqGet = await request(`/rfq/${freshRfqId}`, {
    headers: { Authorization: `Bearer ${org2.token}` },
  });
  assert(org2RfqGet.status === 404, "Second organizer gets 404 on GET /rfq/:id");

  const org2QuotesGet = await request(`/rfq/${freshRfqId}/quotations`, {
    headers: { Authorization: `Bearer ${org2.token}` },
  });
  assert(org2QuotesGet.status === 404, "Second organizer gets 404 on GET /rfq/:id/quotations");

  const org2SelectVendor = await request(`/rfq/${freshRfqId}/select-vendor`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org2.token}` },
    body: JSON.stringify({ quotationId: quote1Id }),
  });
  assert(org2SelectVendor.status === 404, "Second organizer gets 404 on select-vendor");

  // Attendee gets 403
  const attendeeRfq = await request("/rfq", {
    headers: { Authorization: `Bearer ${attendee.token}` },
  });
  assert(attendeeRfq.status === 403, "Attendee gets 403 on GET /rfq");

  const attendeePostRfq = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${attendee.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: matchingServiceId,
      title: "Test",
      requirementsText: "Attendee test req text",
    }),
  });
  assert(attendeePostRfq.status === 403, "Attendee gets 403 on POST /rfq");

  // Anonymous gets 401
  const anonRfq = await request("/rfq");
  assert(anonRfq.status === 401, "Anonymous gets 401 on GET /rfq");

  const anonQuote = await request("/quotations", { method: "POST" });
  assert(anonQuote.status === 401, "Anonymous gets 401 on POST /quotations");

  // -------------------------------------------------------------------------
  // 3. Validation Checks
  // -------------------------------------------------------------------------
  console.log("\n--- 3. Validation Checks ---");

  // Execution date in the past
  const pastExec = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: matchingServiceId,
      title: "Past Execution Date",
      requirementsText: "Valid requirements text for testing past execution date.",
      executionDate: "2020-01-01T10:00:00.000Z",
      quotationDeadline: "2019-12-01T10:00:00.000Z",
    }),
  });
  assert(pastExec.status === 400, "Execution date in the past rejected with 400");

  // Quotation deadline in the past
  const pastDeadline = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: matchingServiceId,
      title: "Past Deadline Date",
      requirementsText: "Valid requirements text for testing past quotation deadline.",
      executionDate: futureIso(32, 10),
      quotationDeadline: "2020-01-01T10:00:00.000Z",
    }),
  });
  assert(pastDeadline.status === 400, "Quotation deadline in the past rejected with 400");

  // Deadline after execution date
  const deadlineAfterExec = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: matchingServiceId,
      title: "Deadline After Execution",
      requirementsText: "Valid requirements text for testing deadline after execution date.",
      executionDate: futureIso(32, 10),
      quotationDeadline: futureIso(33, 10),
    }),
  });
  assert(deadlineAfterExec.status === 400, "Deadline after execution date rejected with 400");

  // Event not owned by organizer
  const notOwnedEvent = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org2.token}` },
    body: JSON.stringify({
      eventId, // belongs to org1
      serviceId: matchingServiceId,
      title: "Other Organizer Event RFQ",
      requirementsText: "Valid requirements text for testing unowned event RFQ creation.",
      executionDate: futureIso(32, 10),
      quotationDeadline: futureIso(25, 18),
    }),
  });
  assert(notOwnedEvent.status === 404, "Creating RFQ on an event not owned returns 404");

  // Cancelled event
  const cancelledEventRfq = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId: cancelledEventId,
      serviceId: matchingServiceId,
      title: "Cancelled Event RFQ",
      requirementsText: "Valid requirements text for testing cancelled event RFQ creation.",
      executionDate: futureIso(62, 10),
      quotationDeadline: futureIso(55, 18),
    }),
  });
  assert(cancelledEventRfq.status === 400, "Creating RFQ on a CANCELLED event returns 400");

  // Negative estimated budget
  const negativeBudget = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: matchingServiceId,
      title: "Negative Budget RFQ",
      requirementsText: "Valid requirements text for testing negative estimated budget.",
      estimatedBudget: -500,
      executionDate: futureIso(32, 10),
      quotationDeadline: futureIso(25, 18),
    }),
  });
  assert(negativeBudget.status === 400, "Negative estimated budget rejected with 400");

  // Proposed price 0
  const zeroPriceQuote = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: freshRfqId,
      proposedPrice: 0,
      scopeOfWork: "Zero price scope of work test.",
      deliveryDays: 2,
    }),
  });
  assert(zeroPriceQuote.status === 400, "Proposed price 0 rejected with 400");

  // Delivery days 0
  const zeroDaysQuote = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: freshRfqId,
      proposedPrice: 5000,
      scopeOfWork: "Zero delivery days scope test.",
      deliveryDays: 0,
    }),
  });
  assert(zeroDaysQuote.status === 400, "Delivery days 0 rejected with 400");

  // -------------------------------------------------------------------------
  // 4. Business Rules
  // -------------------------------------------------------------------------
  console.log("\n--- 4. Business Rules ---");

  // Duplicate quotation by same vendor returns 409 ALREADY_QUOTED
  const dupQuote = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: freshRfqId,
      proposedPrice: 18000,
      scopeOfWork: "Second quotation attempt by same vendor.",
      deliveryDays: 3,
    }),
  });
  assert(
    dupQuote.status === 409 && dupQuote.body.error?.code === "ALREADY_QUOTED",
    "Duplicate quotation returns 409 ALREADY_QUOTED"
  );

  // Editing an RFQ that already has quotations returns 409 RFQ_NOT_EDITABLE
  const editWithQuotes = await request(`/rfq/${freshRfqId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ title: "Trying to edit RFQ with quotes" }),
  });
  assert(
    editWithQuotes.status === 409 && editWithQuotes.body.error?.code === "RFQ_NOT_EDITABLE",
    "Editing an RFQ with quotations returns 409 RFQ_NOT_EDITABLE"
  );

  // Quoting on CLOSED RFQ returns 409
  // Create another RFQ and close it
  const rfqToClose = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: matchingServiceId,
      title: "RFQ to be closed",
      requirementsText: "Requirements text for closed RFQ test.",
      executionDate: futureIso(32, 10),
      quotationDeadline: futureIso(25, 18),
    }),
  });
  const rfqToCloseId = rfqToClose.body.data.id;
  const closeRes = await request(`/rfq/${rfqToCloseId}/close`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  assert(closeRes.status === 200, "Organizer closes RFQ (OPEN -> CLOSED)");

  const quoteOnClosed = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: rfqToCloseId,
      proposedPrice: 7000,
      scopeOfWork: "Quoting on closed RFQ test.",
      deliveryDays: 2,
    }),
  });
  assert(quoteOnClosed.status === 409, "Quoting on CLOSED RFQ returns 409 (RFQ_NOT_OPEN)");

  // Quoting on AWARDED RFQ returns 409
  const quoteOnAwarded = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: rfqId, // awarded in happy path
      proposedPrice: 8000,
      scopeOfWork: "Quoting on awarded RFQ test.",
      deliveryDays: 2,
    }),
  });
  assert(quoteOnAwarded.status === 409, "Quoting on AWARDED RFQ returns 409");

  // Editing or withdrawing a quotation that is no longer PENDING
  // quote2Id was ACCEPTED in happy path
  const editAcceptedQuote = await request(`/quotations/${quote2Id}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor2.token}` },
    body: JSON.stringify({ proposedPrice: 15000 }),
  });
  assert(
    editAcceptedQuote.status === 409,
    "Editing an ACCEPTED quotation returns 409 QUOTATION_NOT_EDITABLE"
  );

  const withdrawAcceptedQuote = await request(`/quotations/${quote2Id}/withdraw`, {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor2.token}` },
  });
  assert(
    withdrawAcceptedQuote.status === 409,
    "Withdrawing an ACCEPTED quotation returns 409 INVALID_STATE_TRANSITION"
  );

  // Selecting a quotation that belongs to another RFQ
  const selectWrongRfqQuote = await request(`/rfq/${rfqToCloseId}/select-vendor`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ quotationId: quote1Id }), // quote1Id belongs to rfqId
  });
  assert(
    selectWrongRfqQuote.status === 404 || selectWrongRfqQuote.status === 409,
    "Selecting quotation belonging to another RFQ returns 404/409"
  );

  // Selecting a WITHDRAWN quotation returns 409
  // Create RFQ with 1 quote, withdraw quote, then attempt select-vendor
  const rfqWithWithdrawn = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: matchingServiceId,
      title: "RFQ with Withdrawn Quotation",
      requirementsText: "Requirements text for withdrawn quote selection test.",
      executionDate: futureIso(32, 10),
      quotationDeadline: futureIso(25, 18),
    }),
  });
  const rfqWithWithdrawnId = rfqWithWithdrawn.body.data.id;
  const quoteToWithdrawRes = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: rfqWithWithdrawnId,
      proposedPrice: 8500,
      scopeOfWork: "Quotation to be withdrawn immediately.",
      deliveryDays: 3,
    }),
  });
  const quoteToWithdrawId = quoteToWithdrawRes.body.data.id;
  const withdrawRes = await request(`/quotations/${quoteToWithdrawId}/withdraw`, {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
  });
  assert(
    withdrawRes.status === 200,
    "Vendor withdraws quotation successfully (PENDING -> WITHDRAWN)"
  );

  const selectWithdrawn = await request(`/rfq/${rfqWithWithdrawnId}/select-vendor`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ quotationId: quoteToWithdrawId }),
  });
  assert(
    selectWithdrawn.status === 409,
    "Selecting a WITHDRAWN quotation returns 409 INVALID_QUOTATION"
  );

  // -------------------------------------------------------------------------
  // 5. Concurrency Checks with Real DB Counts
  // -------------------------------------------------------------------------
  console.log("\n--- 5. Concurrency Checks with Real Database Counts ---");

  // 5a. Two simultaneous select-vendor calls on same RFQ with different quotations
  const concRfqRes = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: matchingServiceId,
      title: "Concurrent Award RFQ",
      requirementsText: "Requirements text for concurrent select-vendor race condition test.",
      executionDate: futureIso(32, 10),
      quotationDeadline: futureIso(25, 18),
    }),
  });
  const concRfqId = concRfqRes.body.data.id;

  const concQ1 = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: concRfqId,
      proposedPrice: 11000,
      scopeOfWork: "Vendor 1 for concurrent award.",
      deliveryDays: 2,
    }),
  });
  const concQ2 = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor2.token}` },
    body: JSON.stringify({
      requestId: concRfqId,
      proposedPrice: 12000,
      scopeOfWork: "Vendor 2 for concurrent award.",
      deliveryDays: 3,
    }),
  });
  const concQ1Id = concQ1.body.data.id;
  const concQ2Id = concQ2.body.data.id;

  // Fire 2 simultaneous select-vendor calls
  const [award1, award2] = await Promise.all([
    request(`/rfq/${concRfqId}/select-vendor`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${org1.token}` },
      body: JSON.stringify({ quotationId: concQ1Id }),
    }),
    request(`/rfq/${concRfqId}/select-vendor`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${org1.token}` },
      body: JSON.stringify({ quotationId: concQ2Id }),
    }),
  ]);

  const awardSuccessCount = (award1.status === 200 ? 1 : 0) + (award2.status === 200 ? 1 : 0);
  const awardConflictCount = (award1.status === 409 ? 1 : 0) + (award2.status === 409 ? 1 : 0);

  assert(
    awardSuccessCount === 1,
    `Concurrency (a): exactly 1 select-vendor succeeded with 200 (got ${awardSuccessCount})`
  );
  assert(
    awardConflictCount === 1,
    `Concurrency (a): exactly 1 select-vendor rejected with 409 (got ${awardConflictCount})`
  );

  // Verify real DB counts
  const contractsCount = await prisma.contract.count({
    where: { quotation: { requestId: concRfqId } },
  });
  const ordersCount = await prisma.serviceOrder.count({
    where: { contract: { quotation: { requestId: concRfqId } } },
  });
  assert(
    contractsCount === 1,
    `Concurrency (a): exactly 1 contract exists in DB for this RFQ (got ${contractsCount})`
  );
  assert(
    ordersCount === 1,
    `Concurrency (a): exactly 1 service order exists in DB for this RFQ (got ${ordersCount})`
  );

  // 5b. Two simultaneous POST /quotations from same vendor on same RFQ
  const quoteRaceRfq = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: matchingServiceId,
      title: "Concurrent Quotation RFQ",
      requirementsText: "Requirements text for duplicate quotation race test.",
      executionDate: futureIso(32, 10),
      quotationDeadline: futureIso(25, 18),
    }),
  });
  const quoteRaceRfqId = quoteRaceRfq.body.data.id;

  const [simQuote1, simQuote2] = await Promise.all([
    request("/quotations", {
      method: "POST",
      headers: { Authorization: `Bearer ${vendor1.token}` },
      body: JSON.stringify({
        requestId: quoteRaceRfqId,
        proposedPrice: 9000,
        scopeOfWork: "Simultaneous quote 1.",
        deliveryDays: 2,
      }),
    }),
    request("/quotations", {
      method: "POST",
      headers: { Authorization: `Bearer ${vendor1.token}` },
      body: JSON.stringify({
        requestId: quoteRaceRfqId,
        proposedPrice: 9000,
        scopeOfWork: "Simultaneous quote 2.",
        deliveryDays: 2,
      }),
    }),
  ]);

  const simQuoteSuccess = (simQuote1.status === 201 ? 1 : 0) + (simQuote2.status === 201 ? 1 : 0);
  const simQuoteConflict = (simQuote1.status === 409 ? 1 : 0) + (simQuote2.status === 409 ? 1 : 0);

  assert(
    simQuoteSuccess === 1,
    `Concurrency (b): exactly 1 quotation created with 201 (got ${simQuoteSuccess})`
  );
  assert(
    simQuoteConflict === 1,
    `Concurrency (b): exactly 1 quotation rejected with 409 ALREADY_QUOTED (got ${simQuoteConflict})`
  );

  const realQuotesInDb = await prisma.quotation.count({
    where: { requestId: quoteRaceRfqId, companyId: vendor1.id },
  });
  assert(
    realQuotesInDb === 1,
    `Concurrency (b): exactly 1 row exists in database for this vendor and RFQ (got ${realQuotesInDb})`
  );

  // 5c. Simultaneous vendor ACCEPT and organizer CANCEL on same PENDING order
  // Create an order for race condition test
  const orderRaceRfq = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: matchingServiceId,
      title: "Concurrent Order Status Transition RFQ",
      requirementsText: "Requirements text for concurrent ACCEPT vs CANCEL transition.",
      executionDate: futureIso(32, 10),
      quotationDeadline: futureIso(25, 18),
    }),
  });
  const orderRaceRfqId = orderRaceRfq.body.data.id;
  const orderRaceQuote = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: orderRaceRfqId,
      proposedPrice: 7500,
      scopeOfWork: "Order race quote.",
      deliveryDays: 1,
    }),
  });
  const orderRaceAward = await request(`/rfq/${orderRaceRfqId}/select-vendor`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ quotationId: orderRaceQuote.body.data.id }),
  });
  const raceOrderId = orderRaceAward.body.data.order.id;

  // Fire simultaneous vendor ACCEPT and organizer CANCEL
  const [raceAccept, raceCancel] = await Promise.all([
    request(`/service-orders/${raceOrderId}/status`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${vendor1.token}` },
      body: JSON.stringify({ status: "ACCEPTED" }),
    }),
    request(`/service-orders/${raceOrderId}/status`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${org1.token}` },
      body: JSON.stringify({ status: "CANCELLED" }),
    }),
  ]);

  const raceOrderSuccess =
    (raceAccept.status === 200 ? 1 : 0) + (raceCancel.status === 200 ? 1 : 0);
  const raceOrderConflict =
    (raceAccept.status === 409 ? 1 : 0) + (raceCancel.status === 409 ? 1 : 0);
  assert(
    raceOrderSuccess === 1,
    `Concurrency (c): exactly 1 concurrent status update succeeded (got ${raceOrderSuccess})`
  );
  assert(
    raceOrderConflict === 1,
    `Concurrency (c): exactly 1 concurrent status update rejected with 409 (got ${raceOrderConflict})`
  );

  const dbFinalOrder = await prisma.serviceOrder.findUnique({ where: { id: raceOrderId } });
  const winningStatus = raceAccept.status === 200 ? "ACCEPTED" : "CANCELLED";
  assert(
    dbFinalOrder?.status === winningStatus,
    `Concurrency (c): final status in DB (${dbFinalOrder?.status}) matches winner (${winningStatus})`
  );

  // -------------------------------------------------------------------------
  // 6. Service Order State Machine: Illegal Transitions & Actor Rules
  // -------------------------------------------------------------------------
  console.log("\n--- 6. Service Order State Machine: Illegal Transitions & Actor Rules ---");

  // Create another order for state machine matrix tests
  const smRfq = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: matchingServiceId,
      title: "State Machine Tests RFQ",
      requirementsText: "Requirements text for state machine transitions.",
      executionDate: futureIso(32, 10),
      quotationDeadline: futureIso(25, 18),
    }),
  });
  const smQuote = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: smRfq.body.data.id,
      proposedPrice: 8000,
      scopeOfWork: "State machine testing quotation.",
      deliveryDays: 2,
    }),
  });
  const smAward = await request(`/rfq/${smRfq.body.data.id}/select-vendor`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ quotationId: smQuote.body.data.id }),
  });
  const smOrderId = smAward.body.data.order.id;
  const smContractId = smAward.body.data.contract.id;

  // Case 1: Organizer trying to transition PENDING -> ACCEPTED (wrong actor: 403)
  const case1 = await request(`/service-orders/${smOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ status: "ACCEPTED" }),
  });
  assert(case1.status === 403, "Case 1: Organizer cannot ACCEPT order (403 FORBIDDEN)");

  // Case 2: Vendor trying to transition PENDING -> COMPLETED (illegal transition: 409)
  const case2 = await request(`/service-orders/${smOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({ status: "COMPLETED" }),
  });
  assert(
    case2.status === 409,
    "Case 2: Vendor cannot jump PENDING -> COMPLETED (409 INVALID_STATE_TRANSITION)"
  );

  // Case 3: Transition to same status PENDING -> PENDING (409)
  const case3 = await request(`/service-orders/${smOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({ status: "PENDING" }),
  });
  assert(case3.status === 409, "Case 3: Transition to same status PENDING -> PENDING returns 409");

  // Vendor accepts order (PENDING -> ACCEPTED)
  await request(`/service-orders/${smOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({ status: "ACCEPTED" }),
  });

  // Case 4: Organizer trying to transition ACCEPTED -> IN_PROGRESS (wrong actor: 403)
  const case4 = await request(`/service-orders/${smOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ status: "IN_PROGRESS" }),
  });
  assert(case4.status === 403, "Case 4: Organizer cannot start IN_PROGRESS (403 FORBIDDEN)");

  // Case 5: Vendor trying to transition ACCEPTED -> CANCELLED (vendor decline only allowed in PENDING: 403)
  const case5 = await request(`/service-orders/${smOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({ status: "CANCELLED" }),
  });
  assert(case5.status === 403, "Case 5: Vendor cannot cancel order once ACCEPTED (403 FORBIDDEN)");

  // Vendor moves to IN_PROGRESS (ACCEPTED -> IN_PROGRESS)
  await request(`/service-orders/${smOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({ status: "IN_PROGRESS" }),
  });

  // Case 6: Organizer trying to transition IN_PROGRESS -> CANCELLED (illegal once work started: 409)
  const case6 = await request(`/service-orders/${smOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ status: "CANCELLED" }),
  });
  assert(
    case6.status === 409,
    "Case 6: Organizer cannot cancel order IN_PROGRESS (409 INVALID_STATE_TRANSITION)"
  );

  // Case 7: Organizer trying to transition IN_PROGRESS -> COMPLETED (wrong actor: 403)
  const case7 = await request(`/service-orders/${smOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ status: "COMPLETED" }),
  });
  assert(case7.status === 403, "Case 7: Organizer cannot complete order (403 FORBIDDEN)");

  // Vendor completes order (IN_PROGRESS -> COMPLETED)
  await request(`/service-orders/${smOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({ status: "COMPLETED" }),
  });

  // Case 8: Moving backward COMPLETED -> IN_PROGRESS (illegal transition: 409)
  const case8 = await request(`/service-orders/${smOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({ status: "IN_PROGRESS" }),
  });
  assert(
    case8.status === 409,
    "Case 8: Cannot move backward from COMPLETED (409 INVALID_STATE_TRANSITION)"
  );

  // Contract status follows COMPLETED -> FULFILLED
  const smDbContract = await prisma.contract.findUnique({ where: { id: smContractId } });
  assert(smDbContract?.status === "FULFILLED", "Contract status is FULFILLED when order completed");

  // Create another order and cancel it; verify contract status follows -> CANCELLED
  const cancelOrderRfq = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: matchingServiceId,
      title: "Order Cancellation Contract Status Test",
      requirementsText: "Requirements text for order cancellation contract status test.",
      executionDate: futureIso(32, 10),
      quotationDeadline: futureIso(25, 18),
    }),
  });
  const cancelQuote = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: cancelOrderRfq.body.data.id,
      proposedPrice: 6000,
      scopeOfWork: "Cancellation test quote.",
      deliveryDays: 1,
    }),
  });
  const cancelAward = await request(`/rfq/${cancelOrderRfq.body.data.id}/select-vendor`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ quotationId: cancelQuote.body.data.id }),
  });
  const cancelOrderId = cancelAward.body.data.order.id;
  const cancelContractId = cancelAward.body.data.contract.id;

  // Organizer cancels order in PENDING status
  const orgCancelOrder = await request(`/service-orders/${cancelOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ status: "CANCELLED" }),
  });
  assert(orgCancelOrder.status === 200, "Organizer cancels PENDING order (Status 200)");
  const cancelDbContract = await prisma.contract.findUnique({ where: { id: cancelContractId } });
  assert(
    cancelDbContract?.status === "CANCELLED",
    "Contract status is CANCELLED when order cancelled"
  );

  // -------------------------------------------------------------------------
  // 7. Sweeper Verification
  // -------------------------------------------------------------------------
  console.log("\n--- 7. Sweeper Verification ---");

  // Create an OPEN RFQ and a quotation on it
  const sweepRfq = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: matchingServiceId,
      title: "RFQ for Expiry Sweeper Test",
      requirementsText: "Requirements text for automated deadline expiry sweeper test.",
      executionDate: futureIso(32, 10),
      quotationDeadline: futureIso(25, 18),
    }),
  });
  const sweepRfqId = sweepRfq.body.data.id;

  const sweepQuote = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: sweepRfqId,
      proposedPrice: 5500,
      scopeOfWork: "Quotation before expiry sweep.",
      deliveryDays: 2,
    }),
  });
  const sweepQuoteId = sweepQuote.body.data.id;

  // Set quotation_deadline in the past directly in DB
  await prisma.serviceRequest.update({
    where: { id: sweepRfqId },
    data: {
      quotationDeadline: new Date(Date.now() - 3600 * 1000), // 1 hour ago
    },
  });

  // Call runRfqExpirySweep()
  const sweepResult = await runRfqExpirySweep();
  assert(
    sweepResult.expiredRfqsCount >= 1,
    `runRfqExpirySweep marked at least 1 RFQ as EXPIRED (got ${sweepResult.expiredRfqsCount})`
  );
  assert(
    sweepResult.expiredQuotationsCount >= 1,
    `runRfqExpirySweep marked at least 1 quotation as EXPIRED (got ${sweepResult.expiredQuotationsCount})`
  );

  // Verify DB state
  const dbSweptRfq = await prisma.serviceRequest.findUnique({ where: { id: sweepRfqId } });
  const dbSweptQuote = await prisma.quotation.findUnique({ where: { id: sweepQuoteId } });
  assert(dbSweptRfq?.status === "EXPIRED", "RFQ status in DB is EXPIRED after sweep");
  assert(dbSweptQuote?.status === "EXPIRED", "Quotation status in DB is EXPIRED after sweep");

  // Quoting on expired RFQ returns 409
  const quoteAfterExpiry = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor2.token}` },
    body: JSON.stringify({
      requestId: sweepRfqId,
      proposedPrice: 6200,
      scopeOfWork: "Quoting after deadline expiry.",
      deliveryDays: 3,
    }),
  });
  assert(quoteAfterExpiry.status === 409, "Quoting on EXPIRED RFQ returns 409");

  // ---------------------------------------------------------------------------
  // 8. Marketplace Cascade on Event Cancellation
  // ---------------------------------------------------------------------------
  console.log("\n--- 8. Marketplace Cascade on Event Cancellation ---");

  // Create primary event to be cancelled
  const cascEvRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      categoryId: 1,
      title: `Event with Marketplace Work ${Date.now()}`,
      description: "Testing cancellation cascade on RFQs, contracts and service orders",
      format: "ONLINE",
      startAt: futureIso(50, 10),
      endAt: futureIso(51, 18),
      capacity: 100,
    }),
  });
  const cascEventId = cascEvRes.body.data.id;

  // Add ticket type and submit/approve/publish event so it can have bookings & active status
  await request(`/events/${cascEventId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ name: "General Admission", price: 50, capacity: 50 }),
  });
  await request(`/events/${cascEventId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  await request(`/admin/events/${cascEventId}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "APPROVE" }),
  });
  await request(`/events/${cascEventId}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
  });

  // Create control event (unaffected event)
  const ctrlEvRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      categoryId: 1,
      title: `Control Unaffected Event ${Date.now()}`,
      description: "Testing unaffected RFQs during cancellation of another event",
      format: "ONLINE",
      startAt: futureIso(50, 10),
      endAt: futureIso(51, 18),
      capacity: 100,
    }),
  });
  const ctrlEventId = ctrlEvRes.body.data.id;

  // Helper to create an RFQ
  async function makeRfq(evId: number, title: string) {
    const res = await request("/rfq", {
      method: "POST",
      headers: { Authorization: `Bearer ${org1.token}` },
      body: JSON.stringify({
        eventId: evId,
        serviceId: matchingServiceId,
        title,
        requirementsText: "Detailed requirements text for marketplace cascade verification.",
        executionDate: futureIso(50, 14),
        quotationDeadline: futureIso(44, 18),
      }),
    });
    return res.body.data.id;
  }

  // RFQ 1: OPEN RFQ with two PENDING quotations
  const rfq1Id = await makeRfq(cascEventId, "RFQ 1 - OPEN with 2 quotes");
  const q1aRes = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: rfq1Id,
      proposedPrice: 3000,
      scopeOfWork: "Detailed scope of work 1A",
      deliveryDays: 3,
    }),
  });
  const q1aId = q1aRes.body.data.id;
  const q1bRes = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor2.token}` },
    body: JSON.stringify({
      requestId: rfq1Id,
      proposedPrice: 3200,
      scopeOfWork: "Detailed scope of work 1B",
      deliveryDays: 4,
    }),
  });
  const q1bId = q1bRes.body.data.id;

  // RFQ 2: AWARDED with PENDING service order & ACTIVE contract
  const rfq2Id = await makeRfq(cascEventId, "RFQ 2 - Awarded PENDING order");
  const q2Res = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: rfq2Id,
      proposedPrice: 4000,
      scopeOfWork: "Detailed scope of work 2",
      deliveryDays: 2,
    }),
  });
  const award2Res = await request(`/rfq/${rfq2Id}/select-vendor`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ quotationId: q2Res.body.data.id }),
  });
  const contract2Id = award2Res.body.data.contract.id;
  const order2Id = award2Res.body.data.order.id;

  // RFQ 3: AWARDED with ACCEPTED service order & ACTIVE contract
  const rfq3Id = await makeRfq(cascEventId, "RFQ 3 - Awarded ACCEPTED order");
  const q3Res = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor2.token}` },
    body: JSON.stringify({
      requestId: rfq3Id,
      proposedPrice: 4500,
      scopeOfWork: "Detailed scope of work 3",
      deliveryDays: 5,
    }),
  });
  const award3Res = await request(`/rfq/${rfq3Id}/select-vendor`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ quotationId: q3Res.body.data.id }),
  });
  const contract3Id = award3Res.body.data.contract.id;
  const order3Id = award3Res.body.data.order.id;
  // Vendor 2 accepts the order (PENDING -> ACCEPTED)
  await request(`/service-orders/${order3Id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor2.token}` },
    body: JSON.stringify({ status: "ACCEPTED" }),
  });

  // RFQ 4: AWARDED with IN_PROGRESS service order (left untouched!)
  const rfq4Id = await makeRfq(cascEventId, "RFQ 4 - Awarded IN_PROGRESS order");
  const q4Res = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: rfq4Id,
      proposedPrice: 5000,
      scopeOfWork: "Detailed scope of work 4",
      deliveryDays: 2,
    }),
  });
  const award4Res = await request(`/rfq/${rfq4Id}/select-vendor`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ quotationId: q4Res.body.data.id }),
  });
  const contract4Id = award4Res.body.data.contract.id;
  const order4Id = award4Res.body.data.order.id;
  await request(`/service-orders/${order4Id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({ status: "ACCEPTED" }),
  });
  await request(`/service-orders/${order4Id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({ status: "IN_PROGRESS" }),
  });

  // RFQ 5: AWARDED with COMPLETED service order (left untouched!)
  const rfq5Id = await makeRfq(cascEventId, "RFQ 5 - Awarded COMPLETED order");
  const q5Res = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor2.token}` },
    body: JSON.stringify({
      requestId: rfq5Id,
      proposedPrice: 5500,
      scopeOfWork: "Detailed scope of work 5",
      deliveryDays: 1,
    }),
  });
  const award5Res = await request(`/rfq/${rfq5Id}/select-vendor`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ quotationId: q5Res.body.data.id }),
  });
  const contract5Id = award5Res.body.data.contract.id;
  const order5Id = award5Res.body.data.order.id;
  await request(`/service-orders/${order5Id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor2.token}` },
    body: JSON.stringify({ status: "ACCEPTED" }),
  });
  await request(`/service-orders/${order5Id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor2.token}` },
    body: JSON.stringify({ status: "IN_PROGRESS" }),
  });
  await request(`/service-orders/${order5Id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor2.token}` },
    body: JSON.stringify({ status: "COMPLETED" }),
  });

  // Control RFQ on unaffected event: OPEN with PENDING quotation
  const ctrlRfqId = await makeRfq(ctrlEventId, "Control RFQ on Unaffected Event");
  const ctrlQuoteRes = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor1.token}` },
    body: JSON.stringify({
      requestId: ctrlRfqId,
      proposedPrice: 9000,
      scopeOfWork: "Detailed control scope of work",
      deliveryDays: 5,
    }),
  });
  const ctrlQuoteId = ctrlQuoteRes.body.data.id;

  // Now, Organizer cancels cascEvent
  const cancelCascadeRes = await request(`/events/${cascEventId}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ reason: "Cancelling event to verify marketplace cascade." }),
  });
  assert(cancelCascadeRes.status === 200, "POST /events/:id/cancel returns 200");
  const cSum = cancelCascadeRes.body.data.cascadeSummary;
  assert(
    cSum && cSum.rfqsClosed === 1,
    `cascadeSummary.rfqsClosed === 1 (got ${cSum?.rfqsClosed})`
  );
  assert(
    cSum && cSum.quotationsRejected === 2,
    `cascadeSummary.quotationsRejected === 2 (got ${cSum?.quotationsRejected})`
  );
  assert(
    cSum && cSum.contractsCancelled === 2,
    `cascadeSummary.contractsCancelled === 2 (got ${cSum?.contractsCancelled})`
  );
  assert(
    cSum && cSum.ordersCancelled === 2,
    `cascadeSummary.ordersCancelled === 2 (got ${cSum?.ordersCancelled})`
  );
  assert(
    cSum && cSum.ordersLeftInProgress === 1,
    `cascadeSummary.ordersLeftInProgress === 1 (got ${cSum?.ordersLeftInProgress})`
  );

  // Verify real Database states
  const dbRfq1 = await prisma.serviceRequest.findUnique({ where: { id: rfq1Id } });
  const dbQ1a = await prisma.quotation.findUnique({ where: { id: q1aId } });
  const dbQ1b = await prisma.quotation.findUnique({ where: { id: q1bId } });
  assert(dbRfq1?.status === "CLOSED", "Cancelled event's OPEN RFQ moved to CLOSED in DB");
  assert(
    dbQ1a?.status === "REJECTED" && dbQ1b?.status === "REJECTED",
    "PENDING quotations of closed RFQ moved to REJECTED in DB"
  );

  const dbContract2 = await prisma.contract.findUnique({ where: { id: contract2Id } });
  const dbOrder2 = await prisma.serviceOrder.findUnique({ where: { id: order2Id } });
  assert(dbContract2?.status === "CANCELLED", "PENDING order contract moved to CANCELLED in DB");
  assert(dbOrder2?.status === "CANCELLED", "PENDING service order moved to CANCELLED in DB");

  const dbContract3 = await prisma.contract.findUnique({ where: { id: contract3Id } });
  const dbOrder3 = await prisma.serviceOrder.findUnique({ where: { id: order3Id } });
  assert(dbContract3?.status === "CANCELLED", "ACCEPTED order contract moved to CANCELLED in DB");
  assert(dbOrder3?.status === "CANCELLED", "ACCEPTED service order moved to CANCELLED in DB");

  const dbContract4 = await prisma.contract.findUnique({ where: { id: contract4Id } });
  const dbOrder4 = await prisma.serviceOrder.findUnique({ where: { id: order4Id } });
  assert(dbContract4?.status === "ACTIVE", "IN_PROGRESS contract remains ACTIVE in DB");
  assert(dbOrder4?.status === "IN_PROGRESS", "IN_PROGRESS service order left untouched in DB");

  const dbContract5 = await prisma.contract.findUnique({ where: { id: contract5Id } });
  const dbOrder5 = await prisma.serviceOrder.findUnique({ where: { id: order5Id } });
  assert(dbContract5?.status === "FULFILLED", "COMPLETED contract remains FULFILLED in DB");
  assert(dbOrder5?.status === "COMPLETED", "COMPLETED service order left untouched in DB");

  const dbCtrlRfq = await prisma.serviceRequest.findUnique({ where: { id: ctrlRfqId } });
  const dbCtrlQuote = await prisma.quotation.findUnique({ where: { id: ctrlQuoteId } });
  assert(dbCtrlRfq?.status === "OPEN", "Unaffected event RFQ remains OPEN in DB");
  assert(dbCtrlQuote?.status === "PENDING", "Unaffected event quotation remains PENDING in DB");

  console.log(`\n==================================================`);
  console.log(`Verification Complete: ${passed} Passed, ${failed} Failed`);
  console.log(`==================================================\n`);

  await closeHttpServer(server);
  await prisma.$disconnect();
  await flushAndSetExitCode(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error("❌ Verification Suite Failed with unhandled error:", err);
  await closeHttpServer(server);
  await prisma.$disconnect();
  await flushAndSetExitCode(1);
});
