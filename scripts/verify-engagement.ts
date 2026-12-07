process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || "1000";

import type { Server } from "node:http";
import { closeHttpServer, flushAndSetExitCode } from "./lib/exit.js";
import { futureIso } from "./lib/testDates.js";
import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { getMailer, setMailer } from "../src/lib/mailer.js";
import { NotificationType } from "../src/modules/notifications/notifications.types.js";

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
  console.log("SmartEvent - Reviews & Favorites Verification Suite");
  console.log("==================================================");

  // Start ephemeral test server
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

  // Create roles
  const org1 = await registerUser("ORGANIZER", `org1_${ts}`);
  const org2 = await registerUser("ORGANIZER", `org2_${ts}`);
  const att1 = await registerUser("ATTENDEE", `att1_${ts}`, "Sarah Miller");
  const att2 = await registerUser("ATTENDEE", `att2_${ts}`);
  const att3 = await registerUser("ATTENDEE", `att3_${ts}`);
  const ven1 = await registerUser("VENDOR", `ven1_${ts}`);
  const venUnverified = await registerUser("VENDOR", `ven_unverified_${ts}`);

  // Setup company profiles
  await prisma.executionCompany.upsert({
    where: { userId: ven1.userId },
    create: {
      userId: ven1.userId,
      companyName: "Elite Stage & Sound",
      contactPerson: "Alice Sound",
      location: "Cairo, Egypt",
      verificationStatus: "VERIFIED",
    },
    update: {
      companyName: "Elite Stage & Sound",
      verificationStatus: "VERIFIED",
    },
  });

  await prisma.executionCompany.upsert({
    where: { userId: venUnverified.userId },
    create: {
      userId: venUnverified.userId,
      companyName: "Unverified Vendor Co",
      contactPerson: "Bob Pending",
      location: "Alexandria, Egypt",
      verificationStatus: "PENDING",
    },
    update: {
      verificationStatus: "PENDING",
    },
  });

  const cat = await prisma.eventCategory.findFirstOrThrow();

  // Helper to create an event
  async function makeEvent(
    orgToken: string,
    title: string,
    status: "DRAFT" | "PUBLISHED" | "COMPLETED",
    startAt = futureIso(30, 10),
    endAt = futureIso(60, 18)
  ) {
    const res = await request("/events", {
      method: "POST",
      headers: { Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({
        title,
        description: "Test event description",
        categoryId: cat.id,
        format: "ONLINE",
        capacity: 100,
        startAt,
        endAt,
      }),
    });
    const evId = res.body.data.id;

    const ttRes = await request(`/events/${evId}/ticket-types`, {
      method: "POST",
      headers: { Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({
        name: "Standard Pass",
        price: 25.0,
        capacity: 100,
        cancellable: true,
      }),
    });
    const ttId = ttRes.body.data.id;

    if (status !== "DRAFT") {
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

      if (status === "COMPLETED") {
        await prisma.event.update({
          where: { id: evId },
          data: { status: "COMPLETED" },
        });
      }
    }

    return { evId, ttId };
  }

  // ---------------------------------------------------------------------------
  // 1. Event Reviews Eligibility Matrix
  // ---------------------------------------------------------------------------
  console.log("\n--- 1. Event Reviews Eligibility Matrix ---");

  // Create events initially as PUBLISHED so attendees can book them
  const { evId: completedEventId, ttId: compTtId } = await makeEvent(
    org1.token,
    `Completed Tech Fest ${ts}`,
    "PUBLISHED"
  );

  const { evId: publishedEventId, ttId: pubTtId } = await makeEvent(
    org1.token,
    `Active Published Summit ${ts}`,
    "PUBLISHED"
  );

  // Helper to book and pay
  async function bookAndPay(attToken: string, eventId: number, ticketTypeId: number) {
    const bookRes = await request("/bookings", {
      method: "POST",
      headers: { Authorization: `Bearer ${attToken}` },
      body: JSON.stringify({
        eventId,
        items: [{ ticketTypeId, quantity: 1 }],
      }),
    });
    const bookId = bookRes.body.data.id;
    await request(`/bookings/${bookId}/pay`, {
      method: "POST",
      headers: { Authorization: `Bearer ${attToken}` },
      body: JSON.stringify({ simulate: "success" }),
    });
    const tickets = await prisma.ticket.findMany({ where: { bookingId: bookId } });
    return { bookId, ticket: tickets[0] };
  }

  // att1 books completedEvent and checks in (status = USED)
  const { ticket: att1Ticket } = await bookAndPay(att1.token, completedEventId, compTtId);
  await prisma.ticket.update({
    where: { id: att1Ticket.id },
    data: { status: "USED" },
  });

  // att2 books completedEvent but DOES NOT check in (status = ISSUED)
  await bookAndPay(att2.token, completedEventId, compTtId);

  // cancelledTicketAttendee books completedEvent and ticket gets cancelled
  const cancelledTicketAttendee = await registerUser("ATTENDEE", `att_cancelled_${ts}`);
  const { ticket: cancTicket } = await bookAndPay(
    cancelledTicketAttendee.token,
    completedEventId,
    compTtId
  );
  await prisma.ticket.update({ where: { id: cancTicket.id }, data: { status: "CANCELLED" } });

  // concAtt books completedEvent and checks in
  const concAtt = await registerUser("ATTENDEE", `att_conc_${ts}`);
  const { ticket: concTicket } = await bookAndPay(concAtt.token, completedEventId, compTtId);
  await prisma.ticket.update({ where: { id: concTicket.id }, data: { status: "USED" } });

  // mailerFailAtt books completedEvent and checks in (for throwing mailer isolation test)
  const mailerFailAtt = await registerUser("ATTENDEE", `att_mailer_fail_${ts}`);
  const { ticket: mailerFailTicket } = await bookAndPay(
    mailerFailAtt.token,
    completedEventId,
    compTtId
  );
  await prisma.ticket.update({ where: { id: mailerFailTicket.id }, data: { status: "USED" } });

  // att3 books publishedEvent and checks in (status = USED, but event remains PUBLISHED)
  const { ticket: att3Ticket } = await bookAndPay(att3.token, publishedEventId, pubTtId);
  await prisma.ticket.update({
    where: { id: att3Ticket.id },
    data: { status: "USED" },
  });

  // Now transition completedEventId to COMPLETED!
  await prisma.event.update({
    where: { id: completedEventId },
    data: { status: "COMPLETED" },
  });

  // Check 1: Anonymous gets 401
  const anonReview = await request(`/events/${completedEventId}/reviews`, {
    method: "POST",
    body: JSON.stringify({ ratingOverall: 5 }),
  });
  assert(anonReview.status === 401, "Anonymous review POST returns 401");

  // Check 2: Attendee without USED ticket gets 403 NO_CHECKIN
  const noCheckinReview = await request(`/events/${completedEventId}/reviews`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att2.token}` },
    body: JSON.stringify({ ratingOverall: 5, comment: "I booked but didn't go" }),
  });
  assert(
    noCheckinReview.status === 403 && noCheckinReview.body.data?.reason === "NO_CHECKIN",
    "Attendee without USED ticket gets 403 with reason NO_CHECKIN"
  );

  // Check 3: Attendee with USED ticket but event not COMPLETED gets 403 EVENT_NOT_COMPLETED
  const notCompletedReview = await request(`/events/${publishedEventId}/reviews`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att3.token}` },
    body: JSON.stringify({ ratingOverall: 5 }),
  });
  assert(
    notCompletedReview.status === 403 &&
      notCompletedReview.body.data?.reason === "EVENT_NOT_COMPLETED",
    "Ticket USED but event not COMPLETED returns 403 EVENT_NOT_COMPLETED"
  );

  // Check 4: Attendee with cancelled ticket gets 403 NO_CHECKIN
  const cancReviewRes = await request(`/events/${completedEventId}/reviews`, {
    method: "POST",
    headers: { Authorization: `Bearer ${cancelledTicketAttendee.token}` },
    body: JSON.stringify({ ratingOverall: 4 }),
  });
  assert(cancReviewRes.status === 403, "Attendee with cancelled ticket gets 403");

  // Check 5: Other attendee who never booked gets 403
  const strangerAttendee = await registerUser("ATTENDEE", `att_stranger_${ts}`);
  const strangerReview = await request(`/events/${completedEventId}/reviews`, {
    method: "POST",
    headers: { Authorization: `Bearer ${strangerAttendee.token}` },
    body: JSON.stringify({ ratingOverall: 5 }),
  });
  assert(strangerReview.status === 403, "Attendee who never booked gets 403");

  // Check 6: Validation rules (score out of range, comment too long)
  const invalidScoreRes = await request(`/events/${completedEventId}/reviews`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
    body: JSON.stringify({ ratingOverall: 6 }),
  });
  assert(invalidScoreRes.status === 400, "Rating out of range (>5) returns 400");

  const longCommentRes = await request(`/events/${completedEventId}/reviews`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
    body: JSON.stringify({ ratingOverall: 5, comment: "a".repeat(2001) }),
  });
  assert(longCommentRes.status === 400, "Comment exceeding 2000 chars returns 400");

  // Check 7: Eligible attendee successfully posts review
  const notifCountBeforeReview = await prisma.notification.count({
    where: { userId: org1.userId, type: NotificationType.EVENT_REVIEW_SUBMITTED },
  });

  const validReviewRes = await request(`/events/${completedEventId}/reviews`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
    body: JSON.stringify({
      ratingOverall: 5,
      qualityScore: 5,
      communicationScore: 4,
      valueScore: 5,
      comment: "Incredible conference, worth every penny!",
    }),
  });
  assert(validReviewRes.status === 201, "Eligible attendee review POST returns 201");
  const review1Id = validReviewRes.body.data.id;
  assert(
    validReviewRes.body.data.author.displayName === "Sarah M.",
    "Author display name formatted properly"
  );
  assert(validReviewRes.body.data.author.email === undefined, "Author email is never leaked");
  assert(validReviewRes.body.data.author.phone === undefined, "Author phone is never leaked");

  // Notification verification
  const notifCountAfterReview = await prisma.notification.count({
    where: { userId: org1.userId, type: NotificationType.EVENT_REVIEW_SUBMITTED },
  });
  assert(
    notifCountAfterReview === notifCountBeforeReview + 1,
    "Organizer received EVENT_REVIEW_SUBMITTED notification"
  );

  // Check 8: Duplicate review of same event by same author returns 409 ALREADY_REVIEWED
  const duplicateReviewRes = await request(`/events/${completedEventId}/reviews`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
    body: JSON.stringify({ ratingOverall: 4 }),
  });
  assert(
    duplicateReviewRes.status === 409,
    "Second review of same event returns 409 ALREADY_REVIEWED"
  );

  // Check 9: Concurrency: Two simultaneous review POSTs leave exactly one row
  const [conc1, conc2] = await Promise.all([
    request(`/events/${completedEventId}/reviews`, {
      method: "POST",
      headers: { Authorization: `Bearer ${concAtt.token}` },
      body: JSON.stringify({ ratingOverall: 4, comment: "Concurrent review A" }),
    }),
    request(`/events/${completedEventId}/reviews`, {
      method: "POST",
      headers: { Authorization: `Bearer ${concAtt.token}` },
      body: JSON.stringify({ ratingOverall: 4, comment: "Concurrent review B" }),
    }),
  ]);
  const statuses = [conc1.status, conc2.status].sort();
  assert(
    statuses[0] === 201 && statuses[1] === 409,
    "Two simultaneous review POSTs yield exactly one 201 and one 409"
  );
  const dbReviewCount = await prisma.review.count({
    where: { authorId: concAtt.userId, eventId: completedEventId },
  });
  assert(dbReviewCount === 1, "Exactly one review row persisted in database");

  // Check 9b: Throwing mailer does not fail or roll back review creation
  const originalMailer = getMailer();
  setMailer({
    sendEmail: async () => {
      throw new Error("Simulated SMTP transport crash during review notification");
    },
    sendVerificationEmail: async () => {
      throw new Error("Simulated SMTP transport crash");
    },
    sendPasswordResetEmail: async () => {
      throw new Error("Simulated SMTP transport crash");
    },
  });
  try {
    const mailerFailReviewRes = await request(`/events/${completedEventId}/reviews`, {
      method: "POST",
      headers: { Authorization: `Bearer ${mailerFailAtt.token}` },
      body: JSON.stringify({
        ratingOverall: 5,
        comment: "Review should succeed even when mailer throws!",
      }),
    });
    assert(
      mailerFailReviewRes.status === 201,
      "Review creation succeeds with 201 even when mailer throws an error (failure isolation)"
    );
    const persistedMailerFailReview = await prisma.review.findFirst({
      where: { authorId: mailerFailAtt.userId, eventId: completedEventId },
    });
    assert(
      persistedMailerFailReview !== null,
      "Review row remains committed in database despite mailer throwing"
    );
  } finally {
    setMailer(originalMailer);
  }

  // ---------------------------------------------------------------------------
  // 2. Vendor Reviews & Rules
  // ---------------------------------------------------------------------------
  console.log("\n--- 2. Vendor Reviews & Rules ---");

  // Setup service, RFQ, quotation, contract and service order for ven1
  const srvCat = await prisma.serviceCategory.findFirstOrThrow();
  const srv = await prisma.service.findFirstOrThrow({ where: { categoryId: srvCat.id } });

  await prisma.companyService.upsert({
    where: { companyId_serviceId: { companyId: ven1.userId, serviceId: srv.id } },
    create: {
      companyId: ven1.userId,
      serviceId: srv.id,
      isAvailable: true,
      pricingReference: "1000",
    },
    update: { isAvailable: true },
  });

  const rfqRes = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      eventId: publishedEventId,
      title: `Stage Sound RFQ ${ts}`,
      requirementsText: "Professional audio setup",
      serviceId: srv.id,
      executionDate: futureIso(50, 12),
      quotationDeadline: futureIso(40, 12),
    }),
  });
  const rfqId = rfqRes.body.data.id;

  const quoteRes = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${ven1.token}` },
    body: JSON.stringify({
      requestId: rfqId,
      proposedPrice: 2500,
      scopeOfWork: "Complete PA system and engineering",
      deliveryDays: 2,
    }),
  });
  const quoteId = quoteRes.body.data.id;

  const awardRes = await request(`/rfq/${rfqId}/select-vendor`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ quotationId: quoteId }),
  });
  const orderId = awardRes.body.data.order.id;

  // Check 10: Reviewing order before COMPLETED returns 403
  const orderNotCompletedRes = await request(`/companies/${ven1.userId}/reviews`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      serviceOrderId: orderId,
      ratingOverall: 5,
      qualityScore: 5,
      communicationScore: 5,
      valueScore: 5,
    }),
  });
  assert(orderNotCompletedRes.status === 403, "Reviewing non-COMPLETED order returns 403");

  // Move order to COMPLETED
  await prisma.serviceOrder.update({
    where: { id: orderId },
    data: { status: "COMPLETED", completionDate: new Date() },
  });

  // Check 11: Reviewing order of another organizer returns 403
  const otherOrgReview = await request(`/companies/${ven1.userId}/reviews`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org2.token}` },
    body: JSON.stringify({
      serviceOrderId: orderId,
      ratingOverall: 5,
      qualityScore: 5,
      communicationScore: 5,
      valueScore: 5,
    }),
  });
  assert(otherOrgReview.status === 403, "Order of another organizer returns 403");

  // Check 12: Reviewing with wrong company ID in path returns 403
  const wrongCompanyReview = await request(`/companies/${venUnverified.userId}/reviews`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      serviceOrderId: orderId,
      ratingOverall: 5,
      qualityScore: 5,
      communicationScore: 5,
      valueScore: 5,
    }),
  });
  assert(wrongCompanyReview.status === 403, "Wrong company ID returns 403");

  // Check 13: Missing sub-scores for vendor review returns 400
  const missingSubScore = await request(`/companies/${ven1.userId}/reviews`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      serviceOrderId: orderId,
      ratingOverall: 5,
      qualityScore: 5,
      // missing communicationScore & valueScore
    }),
  });
  assert(
    missingSubScore.status === 400,
    "Missing required sub-scores for vendor review returns 400"
  );

  // Check 14: Valid vendor review returns 201
  const venNotifBefore = await prisma.notification.count({
    where: { userId: ven1.userId, type: NotificationType.VENDOR_REVIEW_SUBMITTED },
  });

  const validVendorReviewRes = await request(`/companies/${ven1.userId}/reviews`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      serviceOrderId: orderId,
      ratingOverall: 5,
      qualityScore: 5,
      communicationScore: 5,
      valueScore: 5,
      comment: "Flawless sound engineering!",
    }),
  });
  assert(validVendorReviewRes.status === 201, "Valid vendor review returns 201");
  const venReviewId = validVendorReviewRes.body.data.id;

  const venNotifAfter = await prisma.notification.count({
    where: { userId: ven1.userId, type: NotificationType.VENDOR_REVIEW_SUBMITTED },
  });
  assert(
    venNotifAfter === venNotifBefore + 1,
    "Vendor received VENDOR_REVIEW_SUBMITTED notification"
  );

  // Check 15: Duplicate review on same service order returns 409 ALREADY_REVIEWED
  const dupVendorReview = await request(`/companies/${ven1.userId}/reviews`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({
      serviceOrderId: orderId,
      ratingOverall: 4,
      qualityScore: 4,
      communicationScore: 4,
      valueScore: 4,
    }),
  });
  assert(dupVendorReview.status === 409, "Duplicate review on same service order returns 409");

  // ---------------------------------------------------------------------------
  // 3. Edit & Delete Reviews + Authorization Rules
  // ---------------------------------------------------------------------------
  console.log("\n--- 3. Edit & Delete Reviews + Authorization Rules ---");

  // Another user editing review gets 404
  const otherEdit = await request(`/reviews/${review1Id}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${att2.token}` },
    body: JSON.stringify({ ratingOverall: 3 }),
  });
  assert(otherEdit.status === 404, "Non-author editing review gets 404");

  // Author edits own review
  const authorEdit = await request(`/reviews/${review1Id}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${att1.token}` },
    body: JSON.stringify({ ratingOverall: 4, comment: "Updated comment: very good!" }),
  });
  assert(authorEdit.status === 200, "Author editing own review returns 200");
  assert(authorEdit.body.data.ratingOverall === 4, "Updated ratingOverall is 4");

  // Another user deleting review gets 404
  const otherDelete = await request(`/reviews/${review1Id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${att2.token}` },
  });
  assert(otherDelete.status === 404, "Non-author deleting review gets 404");

  // Admin delete review (moderation)
  const adminDelete = await request(`/admin/reviews/${review1Id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(adminDelete.status === 200, "Admin deleting review via /admin/reviews/:id returns 200");

  const deletedDbReview = await prisma.review.findUnique({ where: { id: review1Id } });
  assert(deletedDbReview === null, "Review is deleted from DB");

  // ---------------------------------------------------------------------------
  // 4. Rating Aggregates & Public Listing
  // ---------------------------------------------------------------------------
  console.log("\n--- 4. Rating Aggregates & Public Listing ---");

  // Create an event with ratings 5, 4 and 3 -> expected average 4.0, count 3
  const { evId: aggEventId, ttId: aggTtId } = await makeEvent(
    org1.token,
    `Ratings Agg Event ${ts}`,
    "PUBLISHED"
  );

  const a1 = await registerUser("ATTENDEE", `r1_${ts}`);
  const a2 = await registerUser("ATTENDEE", `r2_${ts}`);
  const a3 = await registerUser("ATTENDEE", `r3_${ts}`);

  for (const [attUser, score] of [
    [a1, 5],
    [a2, 4],
    [a3, 3],
  ] as const) {
    const { ticket } = await bookAndPay(attUser.token, aggEventId, aggTtId);
    await prisma.ticket.update({ where: { id: ticket.id }, data: { status: "USED" } });
  }

  // Move to COMPLETED before reviews
  await prisma.event.update({ where: { id: aggEventId }, data: { status: "COMPLETED" } });

  for (const [attUser, score] of [
    [a1, 5],
    [a2, 4],
    [a3, 3],
  ] as const) {
    await request(`/events/${aggEventId}/reviews`, {
      method: "POST",
      headers: { Authorization: `Bearer ${attUser.token}` },
      body: JSON.stringify({ ratingOverall: score, comment: `Score ${score}` }),
    });
  }

  // GET /events/:id returns ratingAverage 4.0 and reviewsCount 3
  const evDetailRes = await request(`/events/${aggEventId}`);
  assert(evDetailRes.status === 200, "GET /events/:id returns 200");
  assert(
    evDetailRes.body.data.ratingAverage === 4.0,
    `Event ratingAverage === 4.0 (got ${evDetailRes.body.data.ratingAverage})`
  );
  assert(
    evDetailRes.body.data.reviewsCount === 3,
    `Event reviewsCount === 3 (got ${evDetailRes.body.data.reviewsCount})`
  );

  // Public reviews listing: newest first, no emails/phones
  const pubEventReviews = await request(`/events/${aggEventId}/reviews?page=1&limit=10`);
  assert(pubEventReviews.status === 200, "GET /events/:id/reviews returns 200");
  assert(pubEventReviews.body.data.length === 3, "Public listing returns 3 reviews");
  assert(pubEventReviews.body.data[0].ratingOverall === 3, "Newest review is first");
  assert(
    pubEventReviews.body.data[0].author.displayName.includes("."),
    "Author display name formatted"
  );
  assert(pubEventReviews.body.data[0].author.email === undefined, "No email in public reviews");

  // Reviews of unverified company return 404 for public
  const unverifiedCompReviews = await request(`/companies/${venUnverified.userId}/reviews`);
  assert(unverifiedCompReviews.status === 404, "Public reviews of unverified company return 404");

  // GET /companies/:id returns ratingAverage and reviewsCount
  const compDetailRes = await request(`/companies/${ven1.userId}`);
  assert(compDetailRes.status === 200, "GET /companies/:id returns 200");
  assert(
    typeof compDetailRes.body.data.reviewsCount === "number",
    "Company reviewsCount is present"
  );

  // Vendor own review feed
  const vendorFeedRes = await request("/vendor/reviews", {
    headers: { Authorization: `Bearer ${ven1.token}` },
  });
  assert(vendorFeedRes.status === 200, "GET /vendor/reviews returns 200");
  assert(vendorFeedRes.body.data.length >= 1, "Vendor feed returns reviews");

  // ---------------------------------------------------------------------------
  // 5. Favorites Functionality & Concurrency
  // ---------------------------------------------------------------------------
  console.log("\n--- 5. Favorites Functionality & Concurrency ---");

  // Non-attendee roles get 403 on favorites
  const orgFav = await request(`/events/${aggEventId}/favorite`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  assert(orgFav.status === 403, "Organizer gets 403 on favorites");

  const venFav = await request(`/events/${aggEventId}/favorite`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ven1.token}` },
  });
  assert(venFav.status === 403, "Vendor gets 403 on favorites");

  const adminFav = await request(`/events/${aggEventId}/favorite`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(adminFav.status === 403, "Admin gets 403 on favorites");

  // Draft event returns 404 on favorite
  const { evId: draftEvId } = await makeEvent(org1.token, `Draft Event ${ts}`, "DRAFT");
  const draftFav = await request(`/events/${draftEvId}/favorite`, {
    method: "POST",
    headers: { Authorization: `Bearer ${a1.token}` },
  });
  assert(draftFav.status === 404, "Draft event returns 404 on favorite");

  // Attendee adds favorite (idempotent)
  const addFav1 = await request(`/events/${aggEventId}/favorite`, {
    method: "POST",
    headers: { Authorization: `Bearer ${a1.token}` },
  });
  assert(addFav1.status === 200, "POST /events/:id/favorite returns 200");

  const addFavAgain = await request(`/events/${aggEventId}/favorite`, {
    method: "POST",
    headers: { Authorization: `Bearer ${a1.token}` },
  });
  assert(addFavAgain.status === 200, "POST /events/:id/favorite again is idempotent (200)");

  // isFavorite flag in GET /events/:id
  const checkFavAttendee = await request(`/events/${aggEventId}`, {
    headers: { Authorization: `Bearer ${a1.token}` },
  });
  assert(
    checkFavAttendee.body.data.isFavorite === true,
    "GET /events/:id has isFavorite: true for attendee"
  );

  const checkFavAnon = await request(`/events/${aggEventId}`);
  assert(
    checkFavAnon.body.data.isFavorite === undefined,
    "GET /events/:id omits isFavorite for anonymous"
  );

  // GET /favorites listing
  const favListRes = await request("/favorites", {
    headers: { Authorization: `Bearer ${a1.token}` },
  });
  assert(favListRes.status === 200, "GET /favorites returns 200");
  assert(favListRes.body.data.length >= 1, "Favorites list contains items");
  assert(favListRes.body.data[0].minTicketPrice === 25.0, "minTicketPrice returned properly");

  // Cancelled event stays listed in favorites
  const { evId: toCancelEvId } = await makeEvent(
    org1.token,
    `Cancel Favorite Event ${ts}`,
    "PUBLISHED"
  );
  await request(`/events/${toCancelEvId}/favorite`, {
    method: "POST",
    headers: { Authorization: `Bearer ${a1.token}` },
  });
  await request(`/events/${toCancelEvId}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ reason: "Testing favorite cancelled" }),
  });
  const favListAfterCancel = await request("/favorites", {
    headers: { Authorization: `Bearer ${a1.token}` },
  });
  const cancelledFav = favListAfterCancel.body.data.find((f: any) => f.eventId === toCancelEvId);
  assert(cancelledFav !== undefined, "Cancelled event stays listed in favorites");
  assert(cancelledFav.status === "CANCELLED", "Cancelled event shows CANCELLED status");

  // Remove favorite (idempotent)
  const remFav = await request(`/events/${aggEventId}/favorite`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${a1.token}` },
  });
  assert(remFav.status === 200, "DELETE /events/:id/favorite returns 200");

  const remFavAgain = await request(`/events/${aggEventId}/favorite`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${a1.token}` },
  });
  assert(remFavAgain.status === 200, "DELETE /events/:id/favorite again is idempotent (200)");

  // Ten simultaneous POST /events/:id/favorite leaves exactly one row and no 500s
  const favUser = await registerUser("ATTENDEE", `fav_concurrency_${ts}`);
  const concurrentCalls = Array.from({ length: 10 }, () =>
    request(`/events/${aggEventId}/favorite`, {
      method: "POST",
      headers: { Authorization: `Bearer ${favUser.token}` },
    })
  );
  const concurrentResults = await Promise.all(concurrentCalls);
  const noErrors = concurrentResults.every((r) => r.status === 200);
  assert(noErrors, "All 10 simultaneous favorite POSTs returned 200 (no 500s)");

  const favRowCount = await prisma.favorite.count({
    where: { customerId: favUser.userId, eventId: aggEventId },
  });
  assert(
    favRowCount === 1,
    `Exactly 1 favorite row in DB after 10 simultaneous POSTs (got ${favRowCount})`
  );

  // ===========================================================================
  // Summary
  // ===========================================================================
  console.log("\n==================================================");
  console.log(`Verification Complete: ${passed} Passed, ${failed} Failed`);
  console.log("==================================================");

  await closeHttpServer(server);
  await prisma.$disconnect();
  await flushAndSetExitCode(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error("FATAL in verify-engagement:", err);
  await closeHttpServer(server);
  await prisma.$disconnect();
  await flushAndSetExitCode(1);
});
