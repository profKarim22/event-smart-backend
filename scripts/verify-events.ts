process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || "1000";

import type { Server } from "node:http";
import { closeHttpServer, flushAndSetExitCode } from "./lib/exit.js";
import { futureDate, futureIso } from "./lib/testDates.js";
import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { runEventLifecycleSweep } from "../src/modules/events/events.sweeper.js";
import { getMailer, setMailer } from "../src/lib/mailer.js";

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
  assert(
    cats.status === 200 && cats.body.data.length >= 8,
    `Categories returned (${cats.body.data.length} items)`
  );
  const catConference = cats.body.data.find((c: any) => c.slug === "conference");
  assert(catConference && catConference.id, "Conference category found");

  const venues = await request("/venues?city=Cairo");
  assert(
    venues.status === 200 && venues.body.data.length >= 2,
    `Venues in Cairo returned (${venues.body.data.length} items)`
  );
  assert(
    venues.body.data.every((v: any) => v.city === "Cairo"),
    "All returned venues are in Cairo"
  );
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
    body: JSON.stringify({
      email: org1Email,
      password: "Password123!",
      name: "Organizer One",
      role: "ORGANIZER",
    }),
  });
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: org2Email,
      password: "Password123!",
      name: "Organizer Two",
      role: "ORGANIZER",
    }),
  });
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: attEmail,
      password: "Password123!",
      name: "Attendee One",
      role: "ATTENDEE",
    }),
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

  assert(
    Boolean(org1Token && org2Token && attToken),
    "All test users registered, activated, and logged in"
  );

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
      startAt: futureIso(10, 10),
      endAt: futureIso(10, 12),
    }),
  });
  assert(
    attCreate.status === 403,
    `Attendee cannot create event (Status ${attCreate.status} - ${attCreate.body.error?.code})`
  );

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
      startAt: futureIso(10, 12),
      endAt: futureIso(10, 10),
    }),
  });
  assert(
    invalidDates.status === 400,
    `Rejected endAt before startAt (Status ${invalidDates.status})`
  );

  // ONLINE event with a venue (400)
  const onlineWithVenue = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: "Online Event Invalid",
      description: "Should not have venue",
      format: "ONLINE",
      categoryId: catConference.id,
      venueId,
      capacity: 100,
      startAt: futureIso(10, 10),
      endAt: futureIso(10, 12),
    }),
  });
  assert(onlineWithVenue.status === 400, "ONLINE event with a venue rejected with 400");

  // IN_PERSON event without a venue (400)
  const inPersonNoVenue = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: "In Person No Venue",
      description: "Should require venue",
      format: "IN_PERSON",
      categoryId: catConference.id,
      capacity: 100,
      startAt: futureIso(10, 10),
      endAt: futureIso(10, 12),
    }),
  });
  assert(inPersonNoVenue.status === 400, "IN_PERSON event without a venue rejected with 400");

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
  assert(
    pastSubmit.status === 400 && pastSubmit.body.error?.code === "EVENT_INCOMPLETE",
    `Submitting event with dates in the past rejected with 400 EVENT_INCOMPLETE (Status ${pastSubmit.status})`
  );

  // 6. Create Event (DRAFT) & Test PATCH in DRAFT
  console.log("\n--- 6. Create Event (DRAFT) & Edit in DRAFT ---");
  const eventUniqueToken = `EV${Date.now()}`;
  const createRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: `Cairo AI Conference ${eventUniqueToken}`,
      description: "Leading AI summit in Egypt with workshops and international speakers.",
      format: "IN_PERSON",
      categoryId: catConference.id,
      venueId,
      capacity: 1000,
      startAt: futureIso(15, 9),
      endAt: futureIso(15, 18),
    }),
  });
  assert(
    createRes.status === 201 && createRes.body.data.status === "DRAFT",
    "Event created in DRAFT state"
  );
  const eventId = createRes.body.data.id;

  // DRAFT excluded from public GET /events
  const publicListDraftCheck = await request("/events");
  assert(
    publicListDraftCheck.status === 200 &&
      !publicListDraftCheck.body.data.some((e: any) => e.id === eventId || e.status === "DRAFT"),
    "Draft event excluded from public GET /events"
  );

  // Anonymous GET /events/:id on a DRAFT returns 404 while owner sees it
  const anonDraftRead = await request(`/events/${eventId}`);
  const ownerDraftRead = await request(`/events/${eventId}`, {
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(
    anonDraftRead.status === 404 &&
      ownerDraftRead.status === 200 &&
      ownerDraftRead.body.data.id === eventId,
    "Anonymous GET /events/:id on a DRAFT returns 404 while the owner sees it"
  );

  // DRAFT -> publish directly returns 409 INVALID_STATE_TRANSITION
  const draftDirectPublish = await request(`/events/${eventId}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(
    draftDirectPublish.status === 409 &&
      draftDirectPublish.body.error?.code === "INVALID_STATE_TRANSITION",
    "DRAFT -> publish directly returns 409 INVALID_STATE_TRANSITION"
  );

  const patchDraft = await request(`/events/${eventId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ title: `Cairo AI Conference ${eventUniqueToken} - Updated Draft` }),
  });
  assert(
    patchDraft.status === 200 &&
      patchDraft.body.data.title === `Cairo AI Conference ${eventUniqueToken} - Updated Draft`,
    "PATCH /events/:id allowed in DRAFT status"
  );

  // 7. Isolation: Second Organizer cannot read or edit (404)
  console.log("\n--- 7. Organizer Isolation (404 for Second Organizer) ---");
  const org2Read = await request(`/events/${eventId}`, {
    headers: { Authorization: `Bearer ${org2Token}` },
  });
  assert(
    org2Read.status === 404 && org2Read.body.error?.code === "EVENT_NOT_FOUND",
    `Second organizer GET /events/:id returns 404 (Status ${org2Read.status})`
  );

  const org2Edit = await request(`/events/${eventId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org2Token}` },
    body: JSON.stringify({ title: "Unauthorized Hack" }),
  });
  assert(
    org2Edit.status === 404 && org2Edit.body.error?.code === "EVENT_NOT_FOUND",
    `Second organizer PATCH /events/:id returns 404 (Status ${org2Edit.status})`
  );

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
  assert(
    createSpeakerRes.status === 201 && createSpeakerRes.body.data.name === "Dr. Tarek Shawki",
    "Speaker created in organizer's library"
  );
  const speakerId = createSpeakerRes.body.data.id;

  // List organizer speakers
  const listSpeakersRes = await request("/organizer/speakers", {
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(
    listSpeakersRes.status === 200 &&
      listSpeakersRes.body.data.some((s: any) => s.id === speakerId),
    "Speaker appears in organizer's speaker library list"
  );

  // Update speaker in library
  const updateSpeakerRes = await request(`/speakers/${speakerId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ bio: "Updated keynote speaker bio." }),
  });
  assert(
    updateSpeakerRes.status === 200 &&
      updateSpeakerRes.body.data.bio === "Updated keynote speaker bio.",
    "Speaker updated in library"
  );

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
  assert(
    linkTwice.status === 409 && linkTwice.body.error?.code === "ALREADY_LINKED",
    `Linking speaker twice fails with 409 ALREADY_LINKED (Status ${linkTwice.status})`
  );

  // Deleting speaker while in use fails with 409 SPEAKER_IN_USE
  const deleteSpeakerInUse = await request(`/speakers/${speakerId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(
    deleteSpeakerInUse.status === 409 && deleteSpeakerInUse.body.error?.code === "SPEAKER_IN_USE",
    `Deleting speaker linked to an event rejected with 409 SPEAKER_IN_USE (Status ${deleteSpeakerInUse.status})`
  );

  console.log("\n--- 10. Schedules Management ---");
  // Create schedule session within event dates
  const createSchedRes = await request(`/events/${eventId}/schedules`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: "Opening Keynote & AI Roadmap",
      startAt: futureIso(15, 9, 30),
      endAt: futureIso(15, 11),
      locationRoom: "Grand Hall A",
    }),
  });
  assert(
    createSchedRes.status === 201 &&
      createSchedRes.body.data.title === "Opening Keynote & AI Roadmap",
    "Schedule session created within event dates"
  );
  const scheduleId = createSchedRes.body.data.id;

  // Session outside event dates fails with 400 SCHEDULE_OUTSIDE_EVENT_DATES
  const schedOutside = await request(`/events/${eventId}/schedules`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: "Early Morning Session",
      startAt: futureIso(15, 7), // event starts at 09:00
      endAt: futureIso(15, 8, 30),
    }),
  });
  assert(
    schedOutside.status === 400 && schedOutside.body.error?.code === "SCHEDULE_OUTSIDE_EVENT_DATES",
    `Schedule session outside event dates rejected with 400 SCHEDULE_OUTSIDE_EVENT_DATES (Status ${schedOutside.status})`
  );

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
  assert(
    createSponsorRes.status === 201 && createSponsorRes.body.data.name === "Telecom Egypt",
    "Sponsor created for event"
  );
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
  assert(
    negPrice.status === 400,
    `Negative ticket price rejected with 400 (Status ${negPrice.status})`
  );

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
  assert(
    freeTicketRes.status === 201 && freeTicketRes.body.data.price === 0,
    "Free ticket type (price: 0) created successfully"
  );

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
  assert(
    stdTicketRes.status === 201 && stdTicketRes.body.data.price === 250,
    "Paid ticket type created successfully"
  );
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
  assert(
    excessTicket.status === 409 &&
      excessTicket.body.error?.code === "TICKET_CAPACITY_EXCEEDS_EVENT",
    `Ticket type exceeding event capacity rejected with 409 TICKET_CAPACITY_EXCEEDS_EVENT (Status ${excessTicket.status})`
  );

  // Update ticket capacity from 500 to 450 (sum is now 200 + 450 = 650)
  const updateTicketRes = await request(`/events/${eventId}/ticket-types/${ticketTypeId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ capacity: 450 }),
  });
  assert(
    updateTicketRes.status === 200 && updateTicketRes.body.data.capacity === 450,
    "Ticket type capacity updated successfully"
  );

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
  assert(
    org2ScheduleEdit.status === 404,
    `Second organizer cannot edit event schedule (Status 404)`
  );

  const org2TicketEdit = await request(`/events/${eventId}/ticket-types/${ticketTypeId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org2Token}` },
    body: JSON.stringify({ price: 10 }),
  });
  assert(
    org2TicketEdit.status === 404,
    `Second organizer cannot edit event ticket type (Status 404)`
  );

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
      startAt: futureIso(20, 9),
      endAt: futureIso(20, 17),
      status: "DRAFT",
    },
  });
  const submitNoTickets = await request(`/events/${noTicketEvent.id}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(
    submitNoTickets.status === 400 && submitNoTickets.body.error?.message?.includes("ticket type"),
    `Submitting event without ticket types rejected with 400 (Status ${submitNoTickets.status})`
  );

  console.log("\n--- 14. Lifecycle & Lock on Sub-Resources in PENDING_APPROVAL ---");
  // Submit event with ticket types -> PENDING_APPROVAL
  const submitRes = await request(`/events/${eventId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(
    submitRes.status === 200 && submitRes.body.data.status === "PENDING_APPROVAL",
    "Event with ticket types transitioned to PENDING_APPROVAL"
  );

  // Sub-resource write on PENDING_APPROVAL event fails with 409 EVENT_NOT_EDITABLE
  const pendingSchedWrite = await request(`/events/${eventId}/schedules`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: "Late Session",
      startAt: futureIso(15, 14),
      endAt: futureIso(15, 15),
    }),
  });
  assert(
    pendingSchedWrite.status === 409 && pendingSchedWrite.body.error?.code === "EVENT_NOT_EDITABLE",
    `Adding schedule on PENDING_APPROVAL event rejected with 409 EVENT_NOT_EDITABLE (Status ${pendingSchedWrite.status})`
  );

  // PATCH returns 409 EVENT_NOT_EDITABLE in PENDING_APPROVAL
  const patchPending = await request(`/events/${eventId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ title: "Trying to edit in PENDING_APPROVAL" }),
  });
  assert(
    patchPending.status === 409 && patchPending.body.error?.code === "EVENT_NOT_EDITABLE",
    "PATCH returns 409 EVENT_NOT_EDITABLE in PENDING_APPROVAL"
  );

  // publish only works from APPROVED (attempt from PENDING_APPROVAL fails)
  const publishFromPending = await request(`/events/${eventId}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(
    publishFromPending.status === 409 &&
      publishFromPending.body.error?.code === "INVALID_STATE_TRANSITION",
    "Publish only works from APPROVED (rejected from PENDING_APPROVAL with 409)"
  );

  console.log("\n--- 15. Sub-resource Write on REJECTED Event Resets to DRAFT ---");
  // Admin reject without reason returns 400
  const rejectNoReason = await request(`/admin/events/${eventId}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "REJECT" }),
  });
  assert(rejectNoReason.status === 400, "Admin reject without reason returns 400");

  // Admin rejects event with reason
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
  assert(
    updateSponsorOnRejected.status === 200,
    "Updating sub-resource on REJECTED event succeeded"
  );

  // Verify event status reset to DRAFT and rejectionReason cleared
  const eventAfterSubEdit = await prisma.event.findUnique({ where: { id: eventId } });
  assert(
    eventAfterSubEdit?.status === "DRAFT" && eventAfterSubEdit?.rejectionReason === null,
    "Event status auto-reverted to DRAFT and rejectionReason cleared after sub-resource write"
  );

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

  // PATCH locked field returns 409 EVENT_FIELD_LOCKED in APPROVED
  const patchApproved = await request(`/events/${eventId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ title: "Trying to edit in APPROVED" }),
  });
  assert(
    patchApproved.status === 409 &&
      patchApproved.body.error?.code === "EVENT_FIELD_LOCKED" &&
      Array.isArray(patchApproved.body.error?.details?.fields) &&
      patchApproved.body.error.details.fields.includes("title"),
    "PATCH locked field (title) returns 409 EVENT_FIELD_LOCKED with details.fields in APPROVED"
  );

  // Publish
  const publishRes = await request(`/events/${eventId}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(
    publishRes.status === 200 && publishRes.body.data.status === "PUBLISHED",
    "Event published"
  );

  // PATCH locked field returns 409 EVENT_FIELD_LOCKED in PUBLISHED
  const patchPublished = await request(`/events/${eventId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ title: "Trying to edit in PUBLISHED" }),
  });
  assert(
    patchPublished.status === 409 &&
      patchPublished.body.error?.code === "EVENT_FIELD_LOCKED" &&
      Array.isArray(patchPublished.body.error?.details?.fields) &&
      patchPublished.body.error.details.fields.includes("title"),
    "PATCH locked field (title) returns 409 EVENT_FIELD_LOCKED with details.fields in PUBLISHED"
  );

  // Anonymous GET /events/:id returns all 4 content arrays
  const anonDetail = await request(`/events/${eventId}`);
  assert(
    anonDetail.status === 200 &&
      Array.isArray(anonDetail.body.data.schedules) &&
      anonDetail.body.data.schedules.length >= 1 &&
      Array.isArray(anonDetail.body.data.speakers) &&
      anonDetail.body.data.speakers.length >= 1 &&
      Array.isArray(anonDetail.body.data.sponsors) &&
      anonDetail.body.data.sponsors.length >= 1 &&
      Array.isArray(anonDetail.body.data.ticketTypes) &&
      anonDetail.body.data.ticketTypes.length >= 2,
    "Anonymous GET /events/:id returns all 4 content lists (schedules, speakers, sponsors, ticketTypes)"
  );

  // Filters on GET /events: city, category slug, price, and pagination
  const cityFilterRes = await request("/events?city=Cairo");
  assert(
    cityFilterRes.status === 200 &&
      cityFilterRes.body.data.length > 0 &&
      cityFilterRes.body.data.every((e: any) => e.venue?.city === "Cairo"),
    "City filter returns only events with venue in Cairo"
  );

  const catSlugFilterRes = await request("/events?category=conference");
  assert(
    catSlugFilterRes.status === 200 &&
      catSlugFilterRes.body.data.length > 0 &&
      catSlugFilterRes.body.data.every((e: any) => e.category?.slug === "conference"),
    "Category slug filter returns only conference events"
  );

  const pagedEventsRes = await request("/events?page=1&limit=5");
  assert(
    pagedEventsRes.status === 200 &&
      pagedEventsRes.body.meta?.page === 1 &&
      pagedEventsRes.body.meta?.limit === 5 &&
      typeof pagedEventsRes.body.meta?.total === "number",
    "Public GET /events returns pagination meta (page, limit, total)"
  );

  const deleteCatInUse = await request(`/admin/categories/${catConference.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(
    deleteCatInUse.status === 409 && deleteCatInUse.body.error?.code === "CATEGORY_HAS_EVENTS",
    "Deleting a category that has events returns 409 CATEGORY_HAS_EVENTS"
  );

  // Price filters on GET /events
  // Our tickets: Free Pass (0), Standard (250). Range minPrice=100&maxPrice=300 should match.
  const priceFilterMatch = await request(`/events?q=${eventUniqueToken}&minPrice=100&maxPrice=300`);
  assert(
    priceFilterMatch.status === 200 &&
      priceFilterMatch.body.data.some((e: any) => e.id === eventId) &&
      priceFilterMatch.body.data.every(
        (e: any) => typeof e.minTicketPrice === "number" || e.minTicketPrice === null
      ),
    "GET /events?minPrice=100&maxPrice=300 returns matching events and minTicketPrice on each item"
  );

  const priceFilterNoMatch = await request(`/events?q=${eventUniqueToken}&minPrice=2000`);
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
  assert(
    cancelRes.status === 200 && cancelRes.body.data.status === "CANCELLED",
    "Event cancelled successfully"
  );

  console.log("\n--- 18. Event Lifecycle Automation Sweeper ---");
  // Create an event with startAt in the future
  const sweepEvent = await prisma.event.create({
    data: {
      organizerId: org1UserId,
      categoryId: catConference.id,
      venueId,
      title: "Lifecycle Sweep Summit",
      description: "Testing automated state transitions based on time.",
      format: "IN_PERSON",
      capacity: 200,
      startAt: new Date(Date.now() + 3600000), // 1 hour in future
      endAt: new Date(Date.now() + 7200000), // 2 hours in future
      status: "PUBLISHED",
    },
  });

  const sweepTicket = await prisma.ticketType.create({
    data: {
      eventId: sweepEvent.id,
      name: "Sweep Ticket",
      price: 100,
      capacity: 50,
      availableQuantity: 50,
      cancellable: true,
    },
  });

  // Step 1: Simulate startAt has arrived (1 hour ago)
  await prisma.event.update({
    where: { id: sweepEvent.id },
    data: { startAt: new Date(Date.now() - 3600000) },
  });

  const sweepRes1 = await runEventLifecycleSweep();
  const dbEv1 = await prisma.event.findUnique({ where: { id: sweepEvent.id } });
  assert(
    dbEv1?.status === "ACTIVE",
    `PUBLISHED event became ACTIVE after startAt arrived (sweep activated: ${sweepRes1.activatedEvents})`
  );

  // Attendee books and confirms ticket while event is ACTIVE
  const bookRes = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({
      eventId: sweepEvent.id,
      items: [{ ticketTypeId: sweepTicket.id, quantity: 1 }],
    }),
  });
  assert(bookRes.status === 201, "Attendee booked ticket on ACTIVE event");
  const sweepBookingId = bookRes.body.data.id;

  const payRes = await request(`/bookings/${sweepBookingId}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({ method: "MOCK" }),
  });
  assert(
    payRes.status === 200 && payRes.body.data.booking.status === "CONFIRMED",
    "Booking paid and CONFIRMED"
  );

  // Step 2: Simulate endAt has arrived (10 minutes ago)
  await prisma.event.update({
    where: { id: sweepEvent.id },
    data: { endAt: new Date(Date.now() - 600000) },
  });

  const sweepRes2 = await runEventLifecycleSweep();
  const dbEv2 = await prisma.event.findUnique({ where: { id: sweepEvent.id } });
  const dbBooking = await prisma.booking.findUnique({ where: { id: sweepBookingId } });
  assert(
    dbEv2?.status === "COMPLETED",
    `ACTIVE event became COMPLETED after endAt arrived (sweep completed: ${sweepRes2.completedEvents})`
  );
  assert(
    dbBooking?.status === "COMPLETED",
    `CONFIRMED booking transitioned to COMPLETED when event completed`
  );

  // A COMPLETED event is visible in GET /events/:id but absent from the GET /events list
  const pubCompletedEvent = await request(`/events/${sweepEvent.id}`);
  const publicEventsAfterSweep = await request("/events");
  assert(
    pubCompletedEvent.status === 200 &&
      pubCompletedEvent.body.data.id === sweepEvent.id &&
      pubCompletedEvent.body.data.status === "COMPLETED" &&
      !publicEventsAfterSweep.body.data.some((e: any) => e.id === sweepEvent.id),
    "A COMPLETED event is visible in GET /events/:id but absent from the public GET /events list"
  );

  console.log("\n--- 19. Cancellation Cascade on Events ---");
  // Create an event with ticket type, publish it
  const cascadeEvent = await prisma.event.create({
    data: {
      organizerId: org1UserId,
      categoryId: catConference.id,
      venueId,
      title: "Cascade Cancellation Expo",
      description: "Testing cascade cancellation of bookings, tickets, payments, and waiting list.",
      format: "IN_PERSON",
      capacity: 100,
      startAt: new Date(Date.now() + 86400000),
      endAt: new Date(Date.now() + 172800000),
      status: "PUBLISHED",
    },
  });

  const cascadeTicket = await prisma.ticketType.create({
    data: {
      eventId: cascadeEvent.id,
      name: "Cascade Pass",
      price: 200,
      capacity: 50,
      availableQuantity: 50,
      cancellable: true,
    },
  });

  // 1. PENDING booking
  const b1Res = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({
      eventId: cascadeEvent.id,
      items: [{ ticketTypeId: cascadeTicket.id, quantity: 1 }],
    }),
  });
  assert(
    b1Res.status === 201 && b1Res.body.data.status === "PENDING",
    "Created PENDING booking for cascade test"
  );
  const pBookingId = b1Res.body.data.id;

  // 2. CONFIRMED booking (with tickets and SUCCESS payment)
  const b2Res = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({
      eventId: cascadeEvent.id,
      items: [{ ticketTypeId: cascadeTicket.id, quantity: 2 }],
    }),
  });
  const cBookingId = b2Res.body.data.id;
  await request(`/bookings/${cBookingId}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({ method: "MOCK" }),
  });
  const cBookingBefore = await prisma.booking.findUnique({
    where: { id: cBookingId },
    include: { tickets: true, payments: true },
  });
  assert(
    cBookingBefore?.status === "CONFIRMED" && cBookingBefore.tickets.length === 2,
    "Created CONFIRMED booking with 2 tickets"
  );

  // 3. Waiting list entry
  const customer = await prisma.customer.findFirst({
    where: { userId: attLogin.body.data.user.id },
  });
  await prisma.waitingListEntry.create({
    data: {
      eventId: cascadeEvent.id,
      customerId: customer!.userId,
      status: "WAITING",
    },
  });

  // Cancel the event
  const cancelCascadeRes = await request(`/events/${cascadeEvent.id}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ reason: "Unforeseen circumstances, cancelling event." }),
  });
  assert(
    cancelCascadeRes.status === 200 && cancelCascadeRes.body.data.status === "CANCELLED",
    "Event cancelled successfully with cascade"
  );
  const summary = cancelCascadeRes.body.data.cascadeSummary;
  assert(
    summary &&
      summary.bookingsCancelled === 2 &&
      summary.ticketsCancelled === 2 &&
      summary.paymentsRefunded === 1 &&
      summary.bookingsLeftUntouched === 0,
    `Cascade summary accurate (cancelled: ${summary?.bookingsCancelled} bookings, ${summary?.ticketsCancelled} tickets, ${summary?.paymentsRefunded} payments, untouched: ${summary?.bookingsLeftUntouched})`
  );

  const dbPending = await prisma.booking.findUnique({ where: { id: pBookingId } });
  const dbConfirmed = await prisma.booking.findUnique({
    where: { id: cBookingId },
    include: { tickets: true, payments: true },
  });
  const dbWait = await prisma.waitingListEntry.findFirst({
    where: { eventId: cascadeEvent.id, customerId: customer!.userId },
  });

  assert(dbPending?.status === "CANCELLED", "PENDING booking set to CANCELLED");
  assert(dbConfirmed?.status === "CANCELLED", "CONFIRMED booking set to CANCELLED");
  assert(
    Boolean(dbConfirmed?.tickets.every((t: any) => t.status === "CANCELLED")),
    "Tickets of cancelled booking set to CANCELLED"
  );
  assert(
    Boolean(dbConfirmed?.payments.every((p: any) => p.status === "REFUNDED")),
    "Payments of cancelled booking marked REFUNDED"
  );
  assert(dbWait?.status === "CANCELLED", "Waiting list entry set to CANCELLED");

  console.log("\n--- 20. Cancellation Cascade on ACTIVE Event with USED Ticket ---");
  const activeEvent = await prisma.event.create({
    data: {
      organizerId: org1UserId,
      categoryId: catConference.id,
      venueId,
      title: "Active Event With Checked-In Attendee",
      description: "Testing cancellation when some tickets are already USED.",
      format: "IN_PERSON",
      capacity: 100,
      startAt: new Date(Date.now() - 3600000),
      endAt: new Date(Date.now() + 3600000),
      status: "ACTIVE",
    },
  });

  const activeTicketType = await prisma.ticketType.create({
    data: {
      eventId: activeEvent.id,
      name: "Active Pass",
      price: 150,
      capacity: 30,
      availableQuantity: 30,
      cancellable: true,
    },
  });

  // Booking with 1 ticket, mark ticket USED directly
  const usedBookRes = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({
      eventId: activeEvent.id,
      items: [{ ticketTypeId: activeTicketType.id, quantity: 1 }],
    }),
  });
  const usedBookingId = usedBookRes.body.data.id;
  await request(`/bookings/${usedBookingId}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({ method: "MOCK" }),
  });
  const dbTicket = await prisma.ticket.findFirst({ where: { bookingId: usedBookingId } });
  await prisma.ticket.update({ where: { id: dbTicket!.id }, data: { status: "USED" } });

  // Cancel ACTIVE event
  const cancelActiveRes = await request(`/events/${activeEvent.id}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ reason: "Emergency cancellation during active event." }),
  });
  assert(
    cancelActiveRes.status === 200 && cancelActiveRes.body.data.status === "CANCELLED",
    "Active event cancelled"
  );
  const activeSummary = cancelActiveRes.body.data.cascadeSummary;
  assert(
    activeSummary?.bookingsLeftUntouched === 1 && activeSummary?.bookingsCancelled === 0,
    `Booking with USED ticket left untouched (untouched: ${activeSummary?.bookingsLeftUntouched})`
  );
  const dbUntouchedBooking = await prisma.booking.findUnique({ where: { id: usedBookingId } });
  assert(dbUntouchedBooking?.status === "CONFIRMED", "Booking with USED ticket remains CONFIRMED");

  // ---------------------------------------------------------------------------
  // 20. Conditional External Search Fallback (FR-E07)
  // ---------------------------------------------------------------------------
  console.log("\n--- 20. Conditional External Search Fallback (FR-E07) ---");
  const {
    getExternalStubCallCount,
    resetExternalStubCallCount,
    getExternalEventProvider,
    setExternalEventProvider,
  } = await import("../src/modules/events/external/externalSearch.js");

  const uniqueQuery = `UniqueExternalQuery_${Date.now()}`;
  const extSeedToken = `ExtSeed_${Date.now()}`;
  await prisma.event.createMany({
    data: [1, 2, 3].map((i) => ({
      organizerId: org1UserId,
      categoryId: catConference.id,
      venueId,
      title: `${extSeedToken} Alpha Event ${i}`,
      description: "Published event seeded for external-search min-results check",
      format: "IN_PERSON",
      capacity: 50,
      startAt: futureDate(35, 10),
      endAt: futureDate(35, 18),
      status: "PUBLISHED",
    })),
  });
  const eventsCountBefore = await prisma.event.count();

  // 20a. Flag off -> no externalResults and stub not called
  process.env.EXTERNAL_SEARCH_ENABLED = "false";
  resetExternalStubCallCount();
  const flagOffRes = await request(`/events?q=${encodeURIComponent(uniqueQuery)}`);
  assert(
    flagOffRes.status === 200 &&
      flagOffRes.body.meta.externalResults === undefined &&
      getExternalStubCallCount() === 0,
    "External search flag off returns no externalResults and skips provider"
  );

  // 20b. Flag on, but enough internal results (>= 3) -> skips provider
  process.env.EXTERNAL_SEARCH_ENABLED = "true";
  process.env.EXTERNAL_SEARCH_MIN_RESULTS = "3";
  resetExternalStubCallCount();
  const enoughInternalRes = await request("/events?q=a");
  assert(
    enoughInternalRes.status === 200 &&
      enoughInternalRes.body.meta.total >= 3 &&
      enoughInternalRes.body.meta.externalResults === undefined &&
      getExternalStubCallCount() === 0,
    "Enough internal results skips external provider (call count stays 0)"
  );

  // 20c. Flag on and internal total < min -> returns sanitized EXTERNAL items, never persisted
  resetExternalStubCallCount();
  const extFallbackRes = await request(`/events?q=${encodeURIComponent(uniqueQuery)}`);
  const extItems = extFallbackRes.body.meta.externalResults as any[];
  assert(
    extFallbackRes.status === 200 &&
      Array.isArray(extItems) &&
      extItems.length > 0 &&
      extItems.length <= 5 &&
      extItems.every((x) => x.source === "EXTERNAL" && x.bookable === false),
    "External search returns sanitized EXTERNAL items when flag on and internal total < min"
  );
  const eventsCountAfter = await prisma.event.count();
  assert(
    eventsCountAfter === eventsCountBefore,
    "External search results are never persisted to DB"
  );

  // 20d. Hostile provider output is sanitized (HTML stripped, non-https URLs dropped, capped at 5)
  const origExtProvider = getExternalEventProvider();
  setExternalEventProvider({
    async search() {
      return Array.from({ length: 8 }, (_, idx) => ({
        externalId: `hostile-${idx}`,
        title: `<script>alert(1)</script><b>Event ${idx}</b>`,
        description: `<img src=x onerror=alert(1)>Desc ${idx}`,
        city: `<i>Cairo</i>`,
        category: `<u>Tech</u>`,
        url:
          idx === 0
            ? "javascript:alert(1)"
            : idx === 1
              ? "http://insecure.example.com"
              : `https://safe.example.com/${idx}`,
      }));
    },
  });
  const hostileRes = await request(`/events?q=${encodeURIComponent(uniqueQuery)}`);
  const hostileItems = hostileRes.body.meta.externalResults as any[];
  assert(
    hostileRes.status === 200 &&
      hostileItems.length === 5 &&
      !hostileItems[0].title.includes("<script>") &&
      !hostileItems[0].description.includes("<img") &&
      hostileItems[0].url === null &&
      hostileItems[1].url === null &&
      hostileItems[2].url === "https://safe.example.com/2",
    "Hostile provider output is capped at 5, stripped of HTML, and drops non-https URLs"
  );

  // 20e. Provider timeout leaves internal results intact (200 OK)
  process.env.EXTERNAL_SEARCH_TIMEOUT_MS = "50";
  setExternalEventProvider({
    async search(_params, signal) {
      return await new Promise((resolve) => {
        const t = setTimeout(() => resolve([]), 500);
        signal.addEventListener("abort", () => clearTimeout(t), { once: true });
      });
    },
  });
  const timeoutRes = await request(`/events?q=${encodeURIComponent(uniqueQuery)}`);
  assert(
    timeoutRes.status === 200 && timeoutRes.body.meta.externalResults === undefined,
    "External provider timeout leaves internal search results intact (200 OK)"
  );

  // 20f. Provider error leaves internal results intact (200 OK)
  setExternalEventProvider({
    async search() {
      throw new Error("Simulated external search outage");
    },
  });
  const errRes = await request(`/events?q=${encodeURIComponent(uniqueQuery)}`);
  assert(
    errRes.status === 200 && errRes.body.meta.externalResults === undefined,
    "External provider error leaves internal search results intact (200 OK)"
  );

  // Restore defaults
  await prisma.event.deleteMany({ where: { title: { startsWith: extSeedToken } } });
  setExternalEventProvider(origExtProvider);
  process.env.EXTERNAL_SEARCH_ENABLED = "false";
  delete process.env.EXTERNAL_SEARCH_MIN_RESULTS;
  delete process.env.EXTERNAL_SEARCH_TIMEOUT_MS;

  // 21. Stable Pagination Tiebreaker (25 identical startAt events, limit=10)
  console.log("\n--- 21. Stable Pagination Tiebreaker (GET /events) ---");
  const tieToken = `TIE_${Date.now()}`;
  const tieStart = futureDate(45, 10);
  const tieEnd = futureDate(45, 18);
  await prisma.event.createMany({
    data: Array.from({ length: 25 }, (_, i) => ({
      organizerId: org1UserId,
      categoryId: catConference.id,
      venueId,
      title: `${tieToken} Event ${String(i + 1).padStart(2, "0")}`,
      description: "Pagination stability tiebreaker test event",
      format: "IN_PERSON",
      capacity: 50,
      startAt: tieStart,
      endAt: tieEnd,
      status: "PUBLISHED",
    })),
  });
  const tieIds: number[] = [];
  for (const page of [1, 2, 3]) {
    const pRes = await request(`/events?q=${tieToken}&limit=10&page=${page}`);
    assert(pRes.status === 200, `GET /events tiebreaker page ${page} returns 200`);
    for (const item of pRes.body.data) {
      tieIds.push(item.id);
    }
  }
  const uniqueTieIds = new Set(tieIds);
  const isSortedAsc = tieIds.every((id, idx) => idx === 0 || id > tieIds[idx - 1]);
  assert(
    tieIds.length === 25 && uniqueTieIds.size === 25 && isSortedAsc,
    `GET /events with 25 identical startAt rows paginates 25 unique IDs with no duplicates or gaps (got ${tieIds.length}, unique=${uniqueTieIds.size})`
  );
  await prisma.event.deleteMany({ where: { title: { startsWith: tieToken } } });

  // 22. Limited Edits in APPROVED & PUBLISHED + EVENT_UPDATED Notifications (Item 2)
  console.log("\n--- 22. Limited Edits in APPROVED & PUBLISHED (Item 2) ---");
  const limStart = futureIso(25, 10);
  const limEnd = futureIso(25, 16);
  const limEvRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: `Limited Edit Event ${Date.now()}`,
      description: "Initial description for limited edit tests.",
      format: "IN_PERSON",
      categoryId: catConference.id,
      venueId,
      capacity: 100,
      startAt: limStart,
      endAt: limEnd,
    }),
  });
  const limEvId = limEvRes.body.data.id as number;
  const limTtRes = await request(`/events/${limEvId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ name: "General", price: 100, capacity: 80, cancellable: true }),
  });
  const limTtId = limTtRes.body.data.id as number;
  await request(`/events/${limEvId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  await request(`/admin/events/${limEvId}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "APPROVE" }),
  });

  // Allowed fields in APPROVED
  const appAllowed = await request(`/events/${limEvId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      description: "Updated in APPROVED",
      coverImagePath: "https://example.com/cover-approved.jpg",
      endAt: futureIso(25, 17),
      capacity: 120,
    }),
  });
  assert(
    appAllowed.status === 200 &&
      appAllowed.body.data.status === "APPROVED" &&
      appAllowed.body.data.description === "Updated in APPROVED" &&
      appAllowed.body.data.capacity === 120,
    "PATCH allowed fields (description, coverImagePath, endAt, capacity) succeeds in APPROVED without changing status"
  );

  // Mixed locked + allowed rejects whole request with no partial update
  const appMixed = await request(`/events/${limEvId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      description: "Should NOT be applied",
      title: "Locked Title",
      startAt: futureIso(25, 9),
    }),
  });
  const afterMixed = await prisma.event.findUniqueOrThrow({ where: { id: limEvId } });
  assert(
    appMixed.status === 409 &&
      appMixed.body.error?.code === "EVENT_FIELD_LOCKED" &&
      appMixed.body.error.details.fields.includes("title") &&
      appMixed.body.error.details.fields.includes("startAt") &&
      afterMixed.description === "Updated in APPROVED",
    "Mixed locked + allowed PATCH returns 409 EVENT_FIELD_LOCKED with details.fields and performs no partial update"
  );

  // Ticket types stay locked in APPROVED, schedules/sponsors/speakers are writable
  const appTicketBlocked = await request(`/events/${limEvId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ name: "VIP Late", price: 300, capacity: 10 }),
  });
  assert(
    appTicketBlocked.status === 409 && appTicketBlocked.body.error?.code === "EVENT_NOT_EDITABLE",
    "Ticket type creation remains blocked with 409 EVENT_NOT_EDITABLE in APPROVED"
  );

  const appSponsorOk = await request(`/events/${limEvId}/sponsors`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ name: "Approved Stage Sponsor", tier: "GOLD" }),
  });
  assert(appSponsorOk.status === 201, "Sponsors are writable in APPROVED (201)");

  // Publish & create a CONFIRMED booking for attToken
  await request(`/events/${limEvId}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  const limBook = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({ eventId: limEvId, items: [{ ticketTypeId: limTtId, quantity: 1 }] }),
  });
  await request(`/bookings/${limBook.body.data.id}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({ simulate: "success" }),
  });

  // Earlier endAt and lowered capacity rejected with 409 in PUBLISHED
  const earlierEnd = await request(`/events/${limEvId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ endAt: futureIso(25, 16) }),
  });
  assert(
    earlierEnd.status === 409 && earlierEnd.body.error?.code === "INVALID_EVENT_EDIT",
    "Earlier endAt in PUBLISHED rejected with 409"
  );

  const lowerCap = await request(`/events/${limEvId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ capacity: 110 }),
  });
  assert(
    lowerCap.status === 409 && lowerCap.body.error?.code === "INVALID_EVENT_EDIT",
    "Lowered capacity in PUBLISHED rejected with 409"
  );

  // Other organizer gets 404
  const otherOrgPatch = await request(`/events/${limEvId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${org2Token}` },
    body: JSON.stringify({ description: "Hijack attempt" }),
  });
  assert(otherOrgPatch.status === 404, "Other organizer PATCH on PUBLISHED event returns 404");

  // Updating endAt in PUBLISHED notifies confirmed attendees (1 notification) and never organizer, even if mailer throws
  const attId = (await prisma.user.findUniqueOrThrow({ where: { email: attEmail } })).id;
  const beforeNotifCount = await prisma.notification.count({
    where: { userId: attId, type: "EVENT_UPDATED" },
  });
  const beforeOrgNotifCount = await prisma.notification.count({
    where: { userId: org1UserId, type: "EVENT_UPDATED" },
  });

  const savedMailer = getMailer();
  setMailer({
    async sendEmail() {
      throw new Error("Simulated mailer outage on EVENT_UPDATED");
    },
    async sendVerificationEmail() {},
    async sendPasswordResetEmail() {},
  });
  let pubEndRes: any;
  let pubSchedRes: any;
  try {
    pubEndRes = await request(`/events/${limEvId}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${org1Token}` },
      body: JSON.stringify({ endAt: futureIso(25, 19), capacity: 150 }),
    });
    pubSchedRes = await request(`/events/${limEvId}/schedules`, {
      method: "POST",
      headers: { Authorization: `Bearer ${org1Token}` },
      body: JSON.stringify({
        title: "Added Panel",
        startAt: futureIso(25, 17),
        endAt: futureIso(25, 18),
      }),
    });
  } finally {
    setMailer(savedMailer);
  }
  assert(
    pubEndRes.status === 200 && pubEndRes.body.data.status === "PUBLISHED",
    "PATCH endAt & capacity in PUBLISHED succeeds even with throwing mailer"
  );
  assert(
    pubSchedRes.status === 201,
    "POST schedule in PUBLISHED succeeds even with throwing mailer"
  );

  const afterNotifCount = await prisma.notification.count({
    where: { userId: attId, type: "EVENT_UPDATED" },
  });
  const afterOrgNotifCount = await prisma.notification.count({
    where: { userId: org1UserId, type: "EVENT_UPDATED" },
  });
  assert(
    afterNotifCount === beforeNotifCount + 2 && afterOrgNotifCount === beforeOrgNotifCount,
    `Confirmed attendee received 2 EVENT_UPDATED notifications (endAt + schedule), organizer received 0 (att delta=${afterNotifCount - beforeNotifCount}, org delta=${afterOrgNotifCount - beforeOrgNotifCount})`
  );

  // 23. Create Venue (POST /venues — Item 3)
  console.log("\n--- 23. Create Venue (POST /venues — Item 3) ---");
  const prevVenueLimit = process.env.VENUE_CREATE_RATE_LIMIT_MAX;
  process.env.VENUE_CREATE_RATE_LIMIT_MAX = "50";
  const vAnon = await request("/venues", {
    method: "POST",
    body: JSON.stringify({ name: "Anon Hall", address: "123 St", city: "Cairo" }),
  });
  assert(vAnon.status === 401, "Anonymous POST /venues returns 401");

  const vAtt = await request("/venues", {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({ name: "Att Hall", address: "123 St", city: "Cairo" }),
  });
  assert(vAtt.status === 403, "Attendee POST /venues returns 403");

  const vBadCoord = await request("/venues", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      name: "Bad Coord Hall",
      address: "123 St",
      city: "Cairo",
      latitude: 30.05,
    }),
  });
  assert(vBadCoord.status === 400, "POST /venues with latitude without longitude returns 400");

  const vRangeCoord = await request("/venues", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      name: "Out Of Range Hall",
      address: "123 St",
      city: "Cairo",
      latitude: 95,
      longitude: 31,
    }),
  });
  assert(vRangeCoord.status === 400, "POST /venues with out-of-range latitude returns 400");

  const venueToken = `Hall_${Date.now()}`;
  const vCreate = await request("/venues", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      name: `  <b>Nile   ${venueToken}</b>  `,
      address: "<script>x</script>10  Corniche  Road",
      city: "  Cairo  ",
      capacity: 500,
      latitude: 30.0444,
      longitude: 31.2357,
    }),
  });
  assert(
    vCreate.status === 201 &&
      vCreate.body.data.name === `Nile ${venueToken}` &&
      vCreate.body.data.address === "x10 Corniche Road" &&
      vCreate.body.data.city === "Cairo" &&
      !("createdById" in vCreate.body.data),
    "POST /venues creates venue (201), strips HTML, collapses whitespace, and omits createdById from response"
  );
  const createdVenueId = vCreate.body.data.id as number;
  const createdVenueRow = await prisma.venue.findUnique({
    where: { id: createdVenueId },
    select: { createdById: true },
  });
  assert(
    createdVenueRow?.createdById === org1UserId,
    "POST /venues persists created_by_id in database column"
  );
  const venuesListPrivacy = await request("/venues");
  const eventDetailPrivacy = await request(`/events/${eventId}`, {
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(
    venuesListPrivacy.status === 200 &&
      Array.isArray(venuesListPrivacy.body.data) &&
      venuesListPrivacy.body.data.every((v: any) => !("createdById" in v)) &&
      eventDetailPrivacy.status === 200 &&
      eventDetailPrivacy.body.data.venue &&
      !("createdById" in eventDetailPrivacy.body.data.venue),
    "GET /venues and GET /events/:id venue block omit createdById"
  );

  const vDupVariant = await request("/venues", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      name: `nile   ${venueToken.toLowerCase()}`,
      address: "Different Address",
      city: "CAIRO",
    }),
  });
  assert(
    vDupVariant.status === 200 &&
      vDupVariant.body.data.id === createdVenueId &&
      !("createdById" in vDupVariant.body.data),
    "POST /venues duplicate with case/spacing variant returns 200, same id, and omits createdById"
  );

  // 10 simultaneous identical creations -> 1x 201, 9x 200, 1 DB row
  const raceVenueName = `RaceVenue ${Date.now()}`;
  const raceResponses = await Promise.all(
    Array.from({ length: 10 }, () =>
      request("/venues", {
        method: "POST",
        headers: { Authorization: `Bearer ${org1Token}` },
        body: JSON.stringify({
          name: raceVenueName,
          address: "1 Race Way",
          city: "Alexandria",
          capacity: 300,
        }),
      })
    )
  );
  const v201 = raceResponses.filter((r) => r.status === 201).length;
  const v200 = raceResponses.filter((r) => r.status === 200).length;
  const raceRows = await prisma.venue.count({ where: { name: raceVenueName, city: "Alexandria" } });
  console.log(`   POST /venues 10x race: 201=${v201}, 200=${v200}, dbRows=${raceRows}`);
  assert(
    v201 === 1 && v200 === 9 && raceRows === 1,
    `10 simultaneous identical POST /venues yield exact 1x 201, 9x 200, and 1 DB row (201=${v201}, 200=${v200}, rows=${raceRows})`
  );

  // Rate limit check on org2 with limit=2
  process.env.VENUE_CREATE_RATE_LIMIT_MAX = "2";
  await request("/venues", {
    method: "POST",
    headers: { Authorization: `Bearer ${org2Token}` },
    body: JSON.stringify({ name: `RL1 ${Date.now()}`, address: "Addr 1", city: "Giza" }),
  });
  await request("/venues", {
    method: "POST",
    headers: { Authorization: `Bearer ${org2Token}` },
    body: JSON.stringify({ name: `RL2 ${Date.now()}`, address: "Addr 2", city: "Giza" }),
  });
  const vRl = await request("/venues", {
    method: "POST",
    headers: { Authorization: `Bearer ${org2Token}` },
    body: JSON.stringify({ name: `RL3 ${Date.now()}`, address: "Addr 3", city: "Giza" }),
  });
  assert(
    vRl.status === 429 && vRl.body.error?.code === "RATE_LIMIT_EXCEEDED",
    "POST /venues enforces rate limit (429 RATE_LIMIT_EXCEEDED)"
  );
  if (prevVenueLimit === undefined) delete process.env.VENUE_CREATE_RATE_LIMIT_MAX;
  else process.env.VENUE_CREATE_RATE_LIMIT_MAX = prevVenueLimit;

  // 24. Admin Cancels Any Event (POST /events/:id/cancel — Item 4)
  console.log("\n--- 24. Admin Cancels Any Event (Item 4) ---");
  const admEvRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: `Admin Cancel Target ${Date.now()}`,
      description: "Event to be cancelled by admin with cascade.",
      format: "IN_PERSON",
      categoryId: catConference.id,
      venueId,
      capacity: 50,
      startAt: futureIso(28, 10),
      endAt: futureIso(28, 18),
    }),
  });
  const admEvId = admEvRes.body.data.id as number;
  const admTtRes = await request(`/events/${admEvId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ name: "Pass", price: 150, capacity: 50 }),
  });
  const admTtId = admTtRes.body.data.id as number;
  await request(`/events/${admEvId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  await request(`/admin/events/${admEvId}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "APPROVE" }),
  });
  await request(`/events/${admEvId}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });

  // Create a confirmed booking (will be cancelled & refunded)
  const admBook = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({ eventId: admEvId, items: [{ ticketTypeId: admTtId, quantity: 1 }] }),
  });
  await request(`/bookings/${admBook.body.data.id}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({ simulate: "success" }),
  });

  // Authorization & validation checks
  const cancelOtherOrg = await request(`/events/${admEvId}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org2Token}` },
    body: JSON.stringify({ reason: "Not my event" }),
  });
  assert(cancelOtherOrg.status === 404, "Other organizer POST /events/:id/cancel returns 404");

  const cancelAtt = await request(`/events/${admEvId}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({ reason: "Attendee cannot cancel" }),
  });
  assert(cancelAtt.status === 403, "Attendee POST /events/:id/cancel returns 403");

  const cancelNoReason = await request(`/events/${admEvId}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({}),
  });
  assert(cancelNoReason.status === 400, "Admin cancel without reason returns 400");

  const orgCancelNotifsBefore = await prisma.notification.count({
    where: { userId: org1UserId, type: "EVENT_CANCELLED" },
  });
  const adminUser = await prisma.user.findUniqueOrThrow({
    where: { email: process.env.ADMIN_EMAIL || "admin@smartevent.com" },
  });

  const adminCancelOk = await request(`/events/${admEvId}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ reason: "Safety compliance violation" }),
  });
  assert(
    adminCancelOk.status === 200 &&
      adminCancelOk.body.data.status === "CANCELLED" &&
      adminCancelOk.body.data.cancelledById === adminUser.id &&
      adminCancelOk.body.data.bookingsCancelled === 1 &&
      adminCancelOk.body.data.paymentsRefunded === 1,
    "Admin cancels another organizer's event with full cascade counts and sets cancelledById"
  );

  const orgCancelNotifsAfter = await prisma.notification.count({
    where: { userId: org1UserId, type: "EVENT_CANCELLED" },
  });
  assert(
    orgCancelNotifsAfter === orgCancelNotifsBefore + 1,
    "Organizer receives EVENT_CANCELLED notification when admin cancels their event"
  );

  const cancelAlready = await request(`/events/${admEvId}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ reason: "Cancel again" }),
  });
  assert(cancelAlready.status === 409, "Cancelling an already CANCELLED event returns 409");

  // ACTIVE event cancelled by admin keeps USED-ticket booking untouched
  const actEvRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: `Admin Cancel Active ${Date.now()}`,
      description: "Active event with USED ticket",
      format: "IN_PERSON",
      categoryId: catConference.id,
      venueId,
      capacity: 50,
      startAt: futureIso(29, 10),
      endAt: futureIso(29, 18),
    }),
  });
  const actEvId = actEvRes.body.data.id as number;
  const actTtRes = await request(`/events/${actEvId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ name: "Active Pass", price: 100, capacity: 50 }),
  });
  await request(`/events/${actEvId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  await request(`/admin/events/${actEvId}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "APPROVE" }),
  });
  await request(`/events/${actEvId}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  const actBook = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({
      eventId: actEvId,
      items: [{ ticketTypeId: actTtRes.body.data.id, quantity: 1 }],
    }),
  });
  await request(`/bookings/${actBook.body.data.id}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${attToken}` },
    body: JSON.stringify({ simulate: "success" }),
  });
  await prisma.ticket.updateMany({
    where: { bookingId: actBook.body.data.id },
    data: { status: "USED" },
  });
  await prisma.event.update({ where: { id: actEvId }, data: { status: "ACTIVE" } });

  const adminCancelActive = await request(`/events/${actEvId}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ reason: "Emergency shutdown during active event" }),
  });
  assert(
    adminCancelActive.status === 200 && adminCancelActive.body.data.bookingsLeftUntouched === 1,
    "Admin cancel of ACTIVE event leaves booking with USED ticket untouched"
  );

  // =========================================================================
  // 25. shareUrl on GET /events/:id (public statuses only, no double slashes)
  // =========================================================================
  console.log("\n--- 25. shareUrl on GET /events/:id ---");
  const shareEvRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({
      title: `ShareUrl Event ${ts}`,
      description: "Testing shareUrl visibility across statuses",
      format: "ONLINE",
      categoryId: catConference.id,
      capacity: 40,
      startAt: futureIso(31, 10),
      endAt: futureIso(31, 16),
    }),
  });
  const shareEvId = shareEvRes.body.data.id as number;
  const draftDetail = await request(`/events/${shareEvId}`, {
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(
    draftDetail.status === 200 && draftDetail.body.data.shareUrl === undefined,
    "GET /events/:id omits shareUrl for DRAFT event"
  );

  await request(`/events/${shareEvId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
    body: JSON.stringify({ name: "Online Pass", price: 0, capacity: 40 }),
  });
  await request(`/events/${shareEvId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  await request(`/admin/events/${shareEvId}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "APPROVE" }),
  });
  const approvedDetail = await request(`/events/${shareEvId}`, {
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  assert(
    approvedDetail.status === 200 && approvedDetail.body.data.shareUrl === undefined,
    "GET /events/:id omits shareUrl for APPROVED (non-public) event"
  );

  await request(`/events/${shareEvId}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${org1Token}` },
  });
  const prevFrontendUrl = process.env.FRONTEND_URL;
  process.env.FRONTEND_URL = "https://smartevent.example.com///";
  try {
    const pubDetail = await request(`/events/${shareEvId}`);
    assert(
      pubDetail.status === 200 &&
        pubDetail.body.data.shareUrl === `https://smartevent.example.com/events/${shareEvId}` &&
        !pubDetail.body.data.shareUrl.replace(/^https?:\/\//, "").includes("//"),
      "GET /events/:id returns clean shareUrl without double slashes for PUBLISHED event"
    );
  } finally {
    if (prevFrontendUrl === undefined) {
      delete process.env.FRONTEND_URL;
    } else {
      process.env.FRONTEND_URL = prevFrontendUrl;
    }
  }

  const cancelledDetail = await request(`/events/${actEvId}`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(
    cancelledDetail.status === 200 && cancelledDetail.body.data.shareUrl === undefined,
    "GET /events/:id omits shareUrl for CANCELLED event"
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
