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
  console.log("🚀 Starting SmartEvent Comprehensive Events & Content Verification Suite...\n");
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

  // 5. Submit with startAt in the past (400)
  console.log("\n--- 5. Submit with Past Date (400) ---");
  const pastEvent = await prisma.event.create({
    data: {
      organizerId: org1UserId,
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
      capacity: 1000,
      startAt: "2026-12-15T09:00:00.000Z",
      endAt: "2026-12-15T18:00:00.000Z",
    }),
  });
  assert(createRes.status === 201 && createRes.body.data.status === "DRAFT", "Event created in DRAFT state");
  const eventId = createRes.body.data.id;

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

  // -------------------------------------------------------------------------
  // STEP 5 / PART B: SPEAKERS LIBRARY, SCHEDULES, SPONSORS, TICKET TYPES
  // -------------------------------------------------------------------------
  console.log("\n--- 8. Speaker Library Management ---");
  // Organizer 1 creates speaker in library
  const createSpeakerRes = await request("/speakers", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      name: "Dr. Tarek Shawki",
      bio: "Distinguished keynote speaker and educational reform pioneer.",
      photoPath: "uploads/speakers/tarek.jpg",
      cvPath: "uploads/cvs/tarek.pdf",
      linkedinUrl: "https://www.linkedin.com/in/tarek-shawki",
    }),
  });
  assert(createSpeakerRes.status === 201 && createSpeakerRes.body.data.name === "Dr. Tarek Shawki",
    "Speaker created in organizer's library");
  const speakerId = createSpeakerRes.body.data.id;

  // List organizer speakers
  const listSpeakersRes = await request("/organizer/speakers", {
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(listSpeakersRes.status === 200 && listSpeakersRes.body.data.some((s: any) => s.id === speakerId),
    "Speaker appears in organizer's speaker library list");

  // Update speaker in library
  const updateSpeakerRes = await request(`/speakers/${speakerId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ bio: "Updated keynote speaker bio." }),
  });
  assert(updateSpeakerRes.status === 200 && updateSpeakerRes.body.data.bio === "Updated keynote speaker bio.",
    "Speaker updated in library");

  // Organizer 2 cannot edit or delete Organizer 1's speaker (404)
  const org2SpeakerEdit = await request(`/speakers/${speakerId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org2Token}` },
    body: JSON.stringify({ name: "Hacked Speaker" }),
  });
  assert(org2SpeakerEdit.status === 404, `Second organizer cannot edit speaker (Status 404)`);

  const org2SpeakerDelete = await request(`/speakers/${speakerId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${org2Token}` },
  });
  assert(org2SpeakerDelete.status === 404, `Second organizer cannot delete speaker (Status 404)`);

  console.log("\n--- 9. Event Speakers Linking ---");
  // Link speaker to event
  const linkRes = await request(`/events/${eventId}/speakers`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ speakerId }),
  });
  assert(linkRes.status === 201 && linkRes.body.data.linked === true, "Speaker linked to event");

  // Linking twice fails with 409 ALREADY_LINKED
  const linkTwice = await request(`/events/${eventId}/speakers`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ speakerId }),
  });
  assert(linkTwice.status === 409 && linkTwice.body.error?.code === "ALREADY_LINKED",
    `Linking speaker twice fails with 409 ALREADY_LINKED (Status ${linkTwice.status})`);

  // Deleting speaker while in use fails with 409 SPEAKER_IN_USE
  const deleteSpeakerInUse = await request(`/speakers/${speakerId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(deleteSpeakerInUse.status === 409 && deleteSpeakerInUse.body.error?.code === "SPEAKER_IN_USE",
    `Deleting speaker linked to an event rejected with 409 SPEAKER_IN_USE (Status ${deleteSpeakerInUse.status})`);

  console.log("\n--- 10. Schedules Management ---");
  // Create schedule session within event dates
  const createSchedRes = await request(`/events/${eventId}/schedules`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: "Opening Keynote & AI Roadmap",
      startAt: "2026-12-15T09:30:00.000Z",
      endAt: "2026-12-15T11:00:00.000Z",
      locationRoom: "Grand Hall A",
    }),
  });
  assert(createSchedRes.status === 201 && createSchedRes.body.data.title === "Opening Keynote & AI Roadmap",
    "Schedule session created within event dates");
  const scheduleId = createSchedRes.body.data.id;

  // Session outside event dates fails with 400 SCHEDULE_OUTSIDE_EVENT_DATES
  const schedOutside = await request(`/events/${eventId}/schedules`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: "Early Morning Session",
      startAt: "2026-12-15T07:00:00.000Z", // event starts at 09:00
      endAt: "2026-12-15T08:30:00.000Z",
    }),
  });
  assert(schedOutside.status === 400 && schedOutside.body.error?.code === "SCHEDULE_OUTSIDE_EVENT_DATES",
    `Schedule session outside event dates rejected with 400 SCHEDULE_OUTSIDE_EVENT_DATES (Status ${schedOutside.status})`);

  console.log("\n--- 11. Sponsors Management ---");
  const createSponsorRes = await request(`/events/${eventId}/sponsors`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      name: "Telecom Egypt",
      logoPath: "uploads/sponsors/te.png",
      tier: "PLATINUM",
    }),
  });
  assert(createSponsorRes.status === 201 && createSponsorRes.body.data.name === "Telecom Egypt",
    "Sponsor created for event");
  const sponsorId = createSponsorRes.body.data.id;

  console.log("\n--- 12. Ticket Types Management ---");
  // Negative price fails 400
  const negPrice = await request(`/events/${eventId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      name: "Negative Ticket",
      price: -50,
      capacity: 100,
    }),
  });
  assert(negPrice.status === 400, `Negative ticket price rejected with 400 (Status ${negPrice.status})`);

  // Free ticket (price: 0) allowed
  const freeTicketRes = await request(`/events/${eventId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      name: "Free Community Pass",
      price: 0,
      capacity: 200,
      cancellable: true,
    }),
  });
  assert(freeTicketRes.status === 201 && freeTicketRes.body.data.price === 0,
    "Free ticket type (price: 0) created successfully");

  // Paid standard ticket (capacity: 500)
  const stdTicketRes = await request(`/events/${eventId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      name: "Standard Admission",
      price: 250,
      capacity: 500,
      cancellable: true,
    }),
  });
  assert(stdTicketRes.status === 201 && stdTicketRes.body.data.price === 250,
    "Paid ticket type created successfully");
  const ticketTypeId = stdTicketRes.body.data.id;

  // Capacity sum exceeded: 200 + 500 = 700. Event capacity is 1000. Try adding 400 (700+400=1100 > 1000) -> 409
  const excessTicket = await request(`/events/${eventId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      name: "Excess Capacity Ticket",
      price: 500,
      capacity: 400,
    }),
  });
  assert(excessTicket.status === 409 && excessTicket.body.error?.code === "TICKET_CAPACITY_EXCEEDS_EVENT",
    `Ticket type exceeding event capacity rejected with 409 TICKET_CAPACITY_EXCEEDS_EVENT (Status ${excessTicket.status})`);

  // Update ticket capacity from 500 to 450 (sum is now 200 + 450 = 650)
  const updateTicketRes = await request(`/events/${eventId}/ticket-types/${ticketTypeId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ capacity: 450 }),
  });
  assert(updateTicketRes.status === 200 && updateTicketRes.body.data.capacity === 450,
    "Ticket type capacity updated successfully");

  // Attempt lowering event capacity below sum of ticket capacities (200 + 450 = 650)
  const lowerCapRes = await request(`/events/${eventId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ capacity: 600 }),
  });
  assert(
    lowerCapRes.status === 409 && lowerCapRes.body.error?.code === "TICKET_CAPACITY_EXCEEDS_EVENT",
    `Lowering event capacity below ticket sum rejected with 409 TICKET_CAPACITY_EXCEEDS_EVENT (Status ${lowerCapRes.status})`
  );

  // Second organizer cannot edit Organizer 1's sub-resources (404)
  const org2ScheduleEdit = await request(`/events/${eventId}/schedules/${scheduleId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org2Token}` },
    body: JSON.stringify({ title: "Hacked Schedule" }),
  });
  assert(org2ScheduleEdit.status === 404, `Second organizer cannot edit event schedule (Status 404)`);

  const org2TicketEdit = await request(`/events/${eventId}/ticket-types/${ticketTypeId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org2Token}` },
    body: JSON.stringify({ price: 10 }),
  });
  assert(org2TicketEdit.status === 404, `Second organizer cannot edit event ticket type (Status 404)`);

  console.log("\n--- 13. Submit Validation: Must Have Ticket Types ---");
  // Create an event without ticket types and attempt submit
  const noTicketEvent = await prisma.event.create({
    data: {
      organizerId: org1UserId,
      categoryId: catConference.id,
      venueId,
      title: "Event Without Tickets",
      description: "Should fail submission because no ticket types exist.",
      format: "IN_PERSON",
      capacity: 500,
      startAt: "2026-12-20T09:00:00.000Z",
      endAt: "2026-12-20T17:00:00.000Z",
      status: "DRAFT",
    },
  });
  const submitNoTickets = await request(`/events/${noTicketEvent.id}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(submitNoTickets.status === 400 && submitNoTickets.body.error?.message?.includes("ticket type"),
    `Submitting event without ticket types rejected with 400 (Status ${submitNoTickets.status})`);

  console.log("\n--- 14. Lifecycle & Lock on Sub-Resources in PENDING_APPROVAL ---");
  // Submit event with ticket types -> PENDING_APPROVAL
  const submitRes = await request(`/events/${eventId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(submitRes.status === 200 && submitRes.body.data.status === "PENDING_APPROVAL",
    "Event with ticket types transitioned to PENDING_APPROVAL");

  // Sub-resource write on PENDING_APPROVAL event fails with 409 EVENT_NOT_EDITABLE
  const pendingSchedWrite = await request(`/events/${eventId}/schedules`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: "Late Session",
      startAt: "2026-12-15T14:00:00.000Z",
      endAt: "2026-12-15T15:00:00.000Z",
    }),
  });
  assert(pendingSchedWrite.status === 409 && pendingSchedWrite.body.error?.code === "EVENT_NOT_EDITABLE",
    `Adding schedule on PENDING_APPROVAL event rejected with 409 EVENT_NOT_EDITABLE (Status ${pendingSchedWrite.status})`);

  console.log("\n--- 15. Sub-resource Write on REJECTED Event Resets to DRAFT ---");
  // Admin rejects event
  await request(`/admin/events/${eventId}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "REJECT", reason: "Need sponsor tier correction." }),
  });

  // Organizer updates sponsor on REJECTED event -> should succeed and reset event to DRAFT
  const updateSponsorOnRejected = await request(`/events/${eventId}/sponsors/${sponsorId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ tier: "DIAMOND" }),
  });
  assert(updateSponsorOnRejected.status === 200, "Updating sub-resource on REJECTED event succeeded");

  // Verify event status reset to DRAFT and rejectionReason cleared
  const eventAfterSubEdit = await prisma.event.findUnique({ where: { id: eventId } });
  assert(eventAfterSubEdit?.status === "DRAFT" && eventAfterSubEdit?.rejectionReason === null,
    "Event status auto-reverted to DRAFT and rejectionReason cleared after sub-resource write");

  console.log("\n--- 16. Publish Event & Verify Public Discovery Content & Price Filters ---");
  // Re-submit and approve
  await request(`/events/${eventId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  await request(`/admin/events/${eventId}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "APPROVE" }),
  });

  // Publish
  const publishRes = await request(`/events/${eventId}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(publishRes.status === 200 && publishRes.body.data.status === "PUBLISHED", "Event published");

  // Anonymous GET /events/:id returns all 4 content arrays
  const anonDetail = await request(`/events/${eventId}`);
  assert(
    anonDetail.status === 200 &&
    Array.isArray(anonDetail.body.data.schedules) && anonDetail.body.data.schedules.length >= 1 &&
    Array.isArray(anonDetail.body.data.speakers) && anonDetail.body.data.speakers.length >= 1 &&
    Array.isArray(anonDetail.body.data.sponsors) && anonDetail.body.data.sponsors.length >= 1 &&
    Array.isArray(anonDetail.body.data.ticketTypes) && anonDetail.body.data.ticketTypes.length >= 2,
    "Anonymous GET /events/:id returns all 4 content lists (schedules, speakers, sponsors, ticketTypes)"
  );

  // Price filters on GET /events
  // Our tickets: Free Pass (0), Standard (250). Range minPrice=100&maxPrice=300 should match.
  const priceFilterMatch = await request("/events?minPrice=100&maxPrice=300");
  assert(
    priceFilterMatch.status === 200 &&
    priceFilterMatch.body.data.some((e: any) => e.id === eventId) &&
    priceFilterMatch.body.data.every((e: any) => typeof e.minTicketPrice === "number" || e.minTicketPrice === null),
    "GET /events?minPrice=100&maxPrice=300 returns matching events and minTicketPrice on each item"
  );

  const priceFilterNoMatch = await request("/events?minPrice=2000");
  assert(
    priceFilterNoMatch.status === 200 &&
    !priceFilterNoMatch.body.data.some((e: any) => e.id === eventId),
    "GET /events?minPrice=2000 does not return event out of price range"
  );

  console.log("\n--- 17. Cancel Event ---");
  const cancelRes = await request(`/events/${eventId}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ reason: "Finalized testing session." }),
  });
  assert(cancelRes.status === 200 && cancelRes.body.data.status === "CANCELLED", "Event cancelled successfully");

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
