import type { Server } from "node:http";
import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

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

async function run() {
  console.log("🚀 Starting SmartEvent Events Verification Suite...\n");
  await ensureServerRunning();
  console.log(`📡 Testing against: ${baseUrl}\n`);

  // 1. Health check
  console.log("--- 1. Health Check ---");
  const health = await request("/health");
  assert(health.status === 200 && health.body.data?.status === "up", "Health check returns up");

  // 2. Categories & Venues
  console.log("\n--- 2. Public Categories & Venues ---");
  const cats = await request("/categories");
  assert(cats.status === 200 && cats.body.data.length >= 8, `Categories returned (${cats.body.data.length} items)`);
  const catConference = cats.body.data.find((c: any) => c.slug === "conference");
  assert(catConference && catConference.id, "Conference category found");

  const venues = await request("/venues?city=Cairo");
  assert(venues.status === 200 && venues.body.data.length >= 2, `Venues in Cairo returned (${venues.body.data.length} items)`);
  assert(venues.body.data.every((v: any) => v.city === "Cairo"), "All returned venues are in Cairo");
  const venueId = venues.body.data[0].id;

  // 3. Authentication
  console.log("\n--- 3. Authentication ---");
  const adminLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "admin@smartevent.com", password: "Admin1234!" }),
  });
  assert(adminLogin.status === 200, "Admin login successful");
  const adminToken = adminLogin.body.data.accessToken;

  const ts = Date.now();
  const org1Email = `org1_${ts}@test.com`;
  const org2Email = `org2_${ts}@test.com`;
  const attEmail = `att_${ts}@test.com`;

  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({ email: org1Email, password: "Password123!", name: "Organizer One", role: "ORGANIZER" }),
  });
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({ email: org2Email, password: "Password123!", name: "Organizer Two", role: "ORGANIZER" }),
  });
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({ email: attEmail, password: "Password123!", name: "Attendee One", role: "ATTENDEE" }),
  });

  // Activate users in DB
  await prisma.user.updateMany({
    where: { email: { in: [org1Email, org2Email, attEmail] } },
    data: { status: "ACTIVE", emailVerifiedAt: new Date() },
  });

  const org1Login = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: org1Email, password: "Password123!" }),
  });
  const org1Token = org1Login.body.data.accessToken;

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

  assert(Boolean(org1Token && org2Token && attToken), "All test users registered, activated, and logged in");

  // 4. RBAC & Validation Checks
  console.log("\n--- 4. RBAC & Validation Checks ---");
  const attCreate = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({
      title: "Attendee Event",
      description: "Should fail",
      format: "ONLINE",
      categoryId: catConference.id,
      capacity: 100,
      startAt: "2026-11-01T10:00:00.000Z",
      endAt: "2026-11-01T12:00:00.000Z",
    }),
  });
  assert(attCreate.status === 403, `Attendee cannot create event (Status ${attCreate.status} - ${attCreate.body.error?.code})`);

  // Invalid dates: startAt >= endAt
  const invalidDates = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: "Invalid Dates Event",
      description: "End before start",
      format: "ONLINE",
      categoryId: catConference.id,
      capacity: 100,
      startAt: "2026-11-01T12:00:00.000Z",
      endAt: "2026-11-01T10:00:00.000Z",
    }),
  });
  assert(invalidDates.status === 400, `Rejected endAt before startAt (Status ${invalidDates.status})`);

  // Invalid venue: IN_PERSON without venueId
  const inPersonNoVenue = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: "In-Person No Venue",
      description: "Missing venue",
      format: "IN_PERSON",
      categoryId: catConference.id,
      capacity: 100,
      startAt: "2026-11-01T10:00:00.000Z",
      endAt: "2026-11-01T12:00:00.000Z",
    }),
  });
  assert(inPersonNoVenue.status === 400, `Rejected IN_PERSON event without venueId (Status ${inPersonNoVenue.status})`);

  // Invalid venue: ONLINE with venueId
  const onlineWithVenue = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: "Online With Venue",
      description: "Should not have venue",
      format: "ONLINE",
      venueId,
      categoryId: catConference.id,
      capacity: 100,
      startAt: "2026-11-01T10:00:00.000Z",
      endAt: "2026-11-01T12:00:00.000Z",
    }),
  });
  assert(onlineWithVenue.status === 400, `Rejected ONLINE event with venueId (Status ${onlineWithVenue.status})`);

  // 5. Submit with startAt in the past (400)
  console.log("\n--- 5. Submit with Past Date (400) ---");
  const pastEvent = await prisma.event.create({
    data: {
      organizerId: org1Login.body.data.user.id,
      categoryId: catConference.id,
      venueId,
      title: "Past Date Event",
      description: "This event has already passed.",
      format: "IN_PERSON",
      capacity: 100,
      startAt: new Date(Date.now() - 86400000), // yesterday
      endAt: new Date(Date.now() - 3600000),
      status: "DRAFT",
    },
  });
  const pastSubmit = await request(`/events/${pastEvent.id}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(pastSubmit.status === 400 && pastSubmit.body.error?.code === "EVENT_INCOMPLETE",
    `Submitting event with dates in the past rejected with 400 EVENT_INCOMPLETE (Status ${pastSubmit.status})`);

  // 6. Create Event (DRAFT) & Test PATCH in DRAFT
  console.log("\n--- 6. Create Event (DRAFT) & Edit in DRAFT ---");
  const createRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: "Cairo AI Conference 2026",
      description: "Leading AI summit in Egypt with workshops and international speakers.",
      format: "IN_PERSON",
      categoryId: catConference.id,
      venueId,
      capacity: 1200,
      startAt: "2026-12-15T09:00:00.000Z",
      endAt: "2026-12-15T18:00:00.000Z",
    }),
  });
  assert(createRes.status === 201 && createRes.body.data.status === "DRAFT", "Event created in DRAFT state");
  const eventId = createRes.body.data.id;

  // PATCH in DRAFT status -> OK
  const patchDraft = await request(`/events/${eventId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ title: "Cairo AI Conference 2026 - Updated Draft" }),
  });
  assert(patchDraft.status === 200 && patchDraft.body.data.title === "Cairo AI Conference 2026 - Updated Draft",
    "PATCH /events/:id allowed in DRAFT status");

  // 7. Isolation: Second Organizer cannot read or edit (404)
  console.log("\n--- 7. Organizer Isolation (404 for Second Organizer) ---");
  const org2Read = await request(`/events/${eventId}`, {
    headers: { Authorization: `Bearer ${org2Token}` },
  });
  assert(org2Read.status === 404 && org2Read.body.error?.code === "EVENT_NOT_FOUND",
    `Second organizer GET /events/:id returns 404 (Status ${org2Read.status})`);

  const org2Edit = await request(`/events/${eventId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org2Token}` },
    body: JSON.stringify({ title: "Unauthorized Hack" }),
  });
  assert(org2Edit.status === 404 && org2Edit.body.error?.code === "EVENT_NOT_FOUND",
    `Second organizer PATCH /events/:id returns 404 (Status ${org2Edit.status})`);

  // 8. Submit -> PENDING_APPROVAL & Test PATCH in PENDING_APPROVAL (409)
  console.log("\n--- 8. Submit -> PENDING_APPROVAL & PATCH Lock ---");
  const submitRes = await request(`/events/${eventId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(submitRes.status === 200 && submitRes.body.data.status === "PENDING_APPROVAL", "Event transitioned to PENDING_APPROVAL");

  const patchPending = await request(`/events/${eventId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ title: "Edit While Pending" }),
  });
  assert(patchPending.status === 409 && patchPending.body.error?.code === "EVENT_NOT_EDITABLE",
    `PATCH /events/:id in PENDING_APPROVAL rejected with 409 EVENT_NOT_EDITABLE (Status ${patchPending.status})`);

  // 9. Admin Rejects with Reason -> REJECTED & Test PATCH in REJECTED
  console.log("\n--- 9. Admin Rejects & Edit in REJECTED Status ---");
  const rejectRes = await request(`/admin/events/${eventId}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "REJECT", reason: "Please clarify speaker agenda in the description." }),
  });
  assert(rejectRes.status === 200 && rejectRes.body.data.status === "REJECTED" &&
    rejectRes.body.data.rejectionReason === "Please clarify speaker agenda in the description.",
    "Admin rejected event with reason recorded");

  // PATCH in REJECTED status -> OK, moves to DRAFT, clears rejection_reason
  const patchRejected = await request(`/events/${eventId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      description: "Leading AI summit in Egypt. Full agenda includes keynotes and workshops.",
    }),
  });
  assert(patchRejected.status === 200 &&
    patchRejected.body.data.status === "DRAFT" &&
    patchRejected.body.data.rejectionReason === null,
    "PATCH in REJECTED status allowed: resets status to DRAFT and clears rejectionReason");

  // 10. Re-submit -> PENDING_APPROVAL -> Admin Approve -> APPROVED & Test PATCH in APPROVED (409)
  console.log("\n--- 10. Re-submit -> Approve -> APPROVED & PATCH Lock ---");
  await request(`/events/${eventId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  const approveRes = await request(`/admin/events/${eventId}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "APPROVE" }),
  });
  assert(approveRes.status === 200 && approveRes.body.data.status === "APPROVED", "Admin approved event");

  const patchApproved = await request(`/events/${eventId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ title: "Edit While Approved" }),
  });
  assert(patchApproved.status === 409 && patchApproved.body.error?.code === "EVENT_NOT_EDITABLE",
    `PATCH /events/:id in APPROVED rejected with 409 EVENT_NOT_EDITABLE (Status ${patchApproved.status})`);

  // 11. Publish -> PUBLISHED & Test PATCH in PUBLISHED (409)
  console.log("\n--- 11. Publish -> PUBLISHED & PATCH Lock ---");
  const publishRes = await request(`/events/${eventId}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(publishRes.status === 200 &&
    publishRes.body.data.status === "PUBLISHED" &&
    publishRes.body.data.publishedAt !== null,
    "Event published, publishedAt timestamp recorded");

  const patchPublished = await request(`/events/${eventId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ title: "Edit While Published" }),
  });
  assert(patchPublished.status === 409 && patchPublished.body.error?.code === "EVENT_NOT_EDITABLE",
    `PATCH /events/:id in PUBLISHED rejected with 409 EVENT_NOT_EDITABLE (Status ${patchPublished.status})`);

  // 12. Public Listing Scope & Filters & Pagination Meta
  console.log("\n--- 12. Public Listing Scope, Filters & Pagination Meta ---");
  // Test pagination meta
  const pagedList = await request("/events?page=1&limit=2");
  assert(pagedList.status === 200 &&
    pagedList.body.meta?.page === 1 &&
    pagedList.body.meta?.limit === 2 &&
    typeof pagedList.body.meta?.total === "number",
    "Pagination meta returned correctly (page, limit, total)");

  // Test city filter
  const cairoFilter = await request("/events?city=Cairo");
  assert(cairoFilter.status === 200 &&
    cairoFilter.body.data.every((e: any) => !e.venue || e.venue.city === "Cairo"),
    "City filter restricts results to Cairo venues");

  // Test category filter by slug
  const catFilter = await request("/events?category=conference");
  assert(catFilter.status === 200 &&
    catFilter.body.data.every((e: any) => e.category.slug === "conference"),
    "Category filter restricts results to conference category slug");

  // 13. Public Detail View for COMPLETED vs Listing
  console.log("\n--- 13. Public Visibility Scope: COMPLETED events ---");
  const completedEvent = await prisma.event.create({
    data: {
      organizerId: org1Login.body.data.user.id,
      categoryId: catConference.id,
      venueId,
      title: "Completed Summit 2025",
      description: "Past completed event that holds attendee reviews.",
      format: "IN_PERSON",
      capacity: 500,
      startAt: "2025-10-01T09:00:00.000Z",
      endAt: "2025-10-01T17:00:00.000Z",
      status: "COMPLETED",
    },
  });

  // GET /events must NOT list COMPLETED events
  const publicListing = await request("/events");
  const completedInPublicList = publicListing.body.data.some((e: any) => e.id === completedEvent.id);
  assert(!completedInPublicList, "GET /events lists ONLY PUBLISHED and ACTIVE (COMPLETED omitted)");

  // GET /events/:id MUST allow COMPLETED publicly
  const completedPublicGet = await request(`/events/${completedEvent.id}`);
  assert(completedPublicGet.status === 200 && completedPublicGet.body.data.status === "COMPLETED",
    "Anonymous GET /events/:id allows COMPLETED events publicly for reviews");

  // PATCH on COMPLETED -> 409
  const patchCompleted = await request(`/events/${completedEvent.id}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ title: "Edit Completed" }),
  });
  assert(patchCompleted.status === 409 && patchCompleted.body.error?.code === "EVENT_NOT_EDITABLE",
    `PATCH /events/:id in COMPLETED rejected with 409 EVENT_NOT_EDITABLE (Status ${patchCompleted.status})`);

  // 14. Cancel Event & Test PATCH in CANCELLED (409)
  console.log("\n--- 14. Cancel Event & PATCH Lock in CANCELLED ---");
  const cancelRes = await request(`/events/${eventId}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ reason: "Unforeseen logistical complications." }),
  });
  assert(cancelRes.status === 200 &&
    cancelRes.body.data.status === "CANCELLED" &&
    cancelRes.body.data.cancellationReason === "Unforeseen logistical complications.",
    "Event cancelled with reason recorded");

  const patchCancelled = await request(`/events/${eventId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ title: "Edit While Cancelled" }),
  });
  assert(patchCancelled.status === 409 && patchCancelled.body.error?.code === "EVENT_NOT_EDITABLE",
    `PATCH /events/:id in CANCELLED rejected with 409 EVENT_NOT_EDITABLE (Status ${patchCancelled.status})`);

  // 15. Category Delete Protection (409 CATEGORY_HAS_EVENTS)
  console.log("\n--- 15. Category Delete Protection ---");
  const deleteCatRes = await request(`/admin/categories/${catConference.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(deleteCatRes.status === 409 && deleteCatRes.body.error?.code === "CATEGORY_HAS_EVENTS",
    `Deleting category with active events fails with 409 CATEGORY_HAS_EVENTS (Status ${deleteCatRes.status})`);

  // Summary
  console.log("\n==================================================");
  console.log(`Verification Complete: ${passed} Passed, ${failed} Failed`);
  console.log("==================================================");

  if (server) {
    server.close();
  }
  await prisma.$disconnect();
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error("Test execution failed:", err);
  if (server) {
    server.close();
  }
  await prisma.$disconnect();
  process.exit(1);
});
