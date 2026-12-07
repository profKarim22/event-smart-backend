process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || "1000";
process.env.AI_STUB_MODE_PASSTHROUGH = "true";

import type { Server } from "node:http";
import { closeHttpServer, flushAndSetExitCode } from "./lib/exit.js";
import fs from "node:fs";
import path from "node:path";
import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { env } from "../src/config/env.js";
import { aiClient } from "../src/modules/ai/aiClient.js";
import { createAiStubApp, resetStubLogs, getStubLogs } from "../ai-stub/server.js";
import { generateContractSchemasJson } from "./generate-ai-docs.js";
import {
  AUTH_RATE_LIMIT_MAX,
  PAYMENT_RATE_LIMIT_MAX,
  SEARCH_RATE_LIMIT_MAX,
  CHAT_RATE_LIMIT_MAX,
} from "../src/common/middleware/rateLimiter.js";
import { CHECKIN_RATE_LIMIT_MAX } from "../src/common/middleware/rateLimiter.js";
import {
  nlpChatRequestSchema,
  nlpChatResponseSchema,
  recommendHybridRequestSchema,
  recommendHybridResponseSchema,
  logisticsSuggestRequestSchema,
  logisticsSuggestResponseSchema,
  rfqMatchRequestSchema,
  rfqMatchResponseSchema,
} from "../src/modules/ai/ai.contract.js";
import { scoreVendorMatch } from "../src/modules/ai/fallback/vendorScoring.js";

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
let stubServer: Server | null = null;
let baseUrl = "";
let stubUrl = "";

async function request(
  urlPath: string,
  options: RequestInit = {}
): Promise<{ status: number; body: any }> {
  const url = `${baseUrl}${urlPath}`;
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
  console.log("SmartEvent - AI Integration Verification Suite");
  console.log("==================================================");

  // 1. Start ephemeral AI stub server
  const stubApp = createAiStubApp();
  stubServer = stubApp.listen(0);
  await new Promise<void>((resolve) => {
    stubServer!.on("listening", () => {
      const addr = stubServer!.address();
      const port = typeof addr === "object" && addr ? addr.port : 8000;
      stubUrl = `http://localhost:${port}/internal/v1`;
      resolve();
    });
  });
  console.log(`AI Stub listening at: ${stubUrl}`);

  // Point AI client to ephemeral stub
  (env as any).AI_SERVICE_URL = stubUrl;

  // 2. Start ephemeral backend server
  server = app.listen(0);
  await new Promise<void>((resolve) => {
    server!.on("listening", () => {
      const addr = server!.address();
      const port = typeof addr === "object" && addr ? addr.port : 4000;
      baseUrl = `http://localhost:${port}/api/v1`;
      resolve();
    });
  });
  console.log(`Backend server listening at: ${baseUrl}\n`);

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

  // Setup actors
  const att1 = await registerUser("ATTENDEE", `att1_${ts}`, "Alice Attendee");
  const att2 = await registerUser("ATTENDEE", `att2_${ts}`, "Bob Attendee");
  const org1 = await registerUser("ORGANIZER", `org1_${ts}`, "Organizer One");
  const ven1 = await registerUser("VENDOR", `ven1_${ts}`, "Vendor Company One");
  const ven2 = await registerUser("VENDOR", `ven2_${ts}`, "Vendor Company Two");

  // Verified company setup for ven1
  await prisma.executionCompany.upsert({
    where: { userId: ven1.userId },
    create: {
      userId: ven1.userId,
      companyName: `Apex Staging Pro ${ts}`,
      contactPerson: "Dave Apex",
      location: "Cairo",
      verificationStatus: "VERIFIED",
    },
    update: {
      companyName: `Apex Staging Pro ${ts}`,
      location: "Cairo",
      verificationStatus: "VERIFIED",
    },
  });

  // Pending (unverified) company setup for ven2
  await prisma.executionCompany.upsert({
    where: { userId: ven2.userId },
    create: {
      userId: ven2.userId,
      companyName: `Unverified Staging ${ts}`,
      contactPerson: "Bob Unverified",
      location: "Cairo",
      verificationStatus: "PENDING",
    },
    update: {
      verificationStatus: "PENDING",
    },
  });

  // Add Sound & Lighting service to ven1
  const audioService = await prisma.service.findFirst({
    where: { name: { contains: "Sound" } },
  });
  const serviceId = audioService ? audioService.id : 1;

  await prisma.companyService.upsert({
    where: { companyId_serviceId: { companyId: ven1.userId, serviceId } },
    create: {
      companyId: ven1.userId,
      serviceId,
      pricingReference: "5000",
      isAvailable: true,
    },
    update: {
      pricingReference: "5000",
      isAvailable: true,
    },
  });

  // Create published test event
  const category = await prisma.eventCategory.findFirst();
  const venue = await prisma.venue.findFirst();

  const testEvent = await prisma.event.create({
    data: {
      organizerId: org1.userId,
      categoryId: category!.id,
      venueId: venue!.id,
      title: `AI Tech Expo ${ts}`,
      description: "Cutting-edge artificial intelligence symposium and workshop in Cairo.",
      format: "IN_PERSON",
      capacity: 500,
      startAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      endAt: new Date(Date.now() + 8 * 24 * 60 * 60 * 1000),
      status: "PUBLISHED",
      ticketTypes: {
        create: [
          {
            name: "Standard Pass",
            price: 250,
            capacity: 400,
            availableQuantity: 400,
          },
          {
            name: "VIP Pass",
            price: 800,
            capacity: 100,
            availableQuantity: 100,
          },
        ],
      },
      analytics: {
        create: {
          viewsCount: 120,
          bookingsCount: 15,
        },
      },
    },
  });

  // ===========================================================================
  // SECTION 1: Contract & Schema Freshness
  // ===========================================================================
  console.log("\n--- Section 1: AI Contract & Schema Freshness ---");

  const schemaFile = path.resolve(process.cwd(), "docs/ai-contract.schemas.json");
  assert(fs.existsSync(schemaFile), "docs/ai-contract.schemas.json exists");

  const diskSchemas = fs.readFileSync(schemaFile, "utf-8");
  const freshSchemas = generateContractSchemasJson();
  assert(
    diskSchemas === freshSchemas,
    "docs/ai-contract.schemas.json is completely up-to-date with code definitions"
  );

  // Zod contract validations
  const validChatReq = nlpChatRequestSchema.safeParse({
    message: "Find tech events in Cairo",
    reference: { categories: ["technology"], cities: ["Cairo"] },
  });
  assert(validChatReq.success, "nlpChatRequestSchema accepts valid payload");

  const invalidChatReq = nlpChatRequestSchema.safeParse({
    message: "",
    reference: { categories: [], cities: [] },
  });
  assert(!invalidChatReq.success, "nlpChatRequestSchema rejects empty message");

  const validRecReq = recommendHybridRequestSchema.safeParse({
    customerId: 1,
    history: {
      categoryCounts: {},
      cityCounts: {},
      favoriteEventIds: [],
      ratedEvents: [],
      bookedEventIds: [],
    },
    candidates: [],
    limit: 10,
  });
  assert(validRecReq.success, "recommendHybridRequestSchema accepts valid payload");

  const validLogReq = logisticsSuggestRequestSchema.safeParse({
    event: {
      category: "Technology",
      format: "IN_PERSON",
      capacity: 100,
      durationHours: 4,
      city: "Cairo",
    },
    services: [{ id: 1, name: "Sound System", categoryName: "Audio Visual" }],
  });
  assert(validLogReq.success, "logisticsSuggestRequestSchema accepts valid payload");

  const validRfqReq = rfqMatchRequestSchema.safeParse({
    rfq: { serviceId: 1, city: "Cairo", executionDate: new Date().toISOString() },
    vendors: [],
  });
  assert(validRfqReq.success, "rfqMatchRequestSchema accepts valid payload");

  // ===========================================================================
  // SECTION 2: Rate Limit Constants & NFR-02 Policies
  // ===========================================================================
  console.log("\n--- Section 2: Rate Limit Constants & NFR-02 Policies ---");

  assert(AUTH_RATE_LIMIT_MAX === 10, "AUTH_RATE_LIMIT_MAX production default is 10");
  assert(PAYMENT_RATE_LIMIT_MAX === 10, "PAYMENT_RATE_LIMIT_MAX production default is 10");
  assert(SEARCH_RATE_LIMIT_MAX === 120, "SEARCH_RATE_LIMIT_MAX production default is 120");
  assert(CHAT_RATE_LIMIT_MAX === 20, "CHAT_RATE_LIMIT_MAX production default is 20");
  assert(CHECKIN_RATE_LIMIT_MAX === 120, "CHECKIN_RATE_LIMIT_MAX production default is 120");

  // Test Chat Rate Limiter with test env override
  process.env.CHAT_RATE_LIMIT_MAX = "2";
  const rLimitAtt = await registerUser("ATTENDEE", `rl_att_${ts}`);
  const r1 = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${rLimitAtt.token}` },
    body: JSON.stringify({ message: "Hello 1" }),
  });
  const r2 = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${rLimitAtt.token}` },
    body: JSON.stringify({ message: "Hello 2" }),
  });
  const r3 = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${rLimitAtt.token}` },
    body: JSON.stringify({ message: "Hello 3" }),
  });

  assert(r1.status === 200, "First chat request returns 200");
  assert(r2.status === 200, "Second chat request returns 200");
  assert(r3.status === 429, "Third chat request exceeds limit and returns 429 RATE_LIMIT_EXCEEDED");
  delete process.env.CHAT_RATE_LIMIT_MAX;

  // Test Search Rate Limiter with test env override
  process.env.SEARCH_RATE_LIMIT_MAX = "2";
  const s1 = await request("/events?q=tech");
  const s2 = await request("/events?q=tech");
  const s3 = await request("/events?q=tech");
  assert(s1.status === 200, "First search query returns 200");
  assert(s2.status === 200, "Second search query returns 200");
  assert(s3.status === 429, "Third search query returns 429 RATE_LIMIT_EXCEEDED");
  // Non-q search should bypass limiter
  const sNonQ = await request("/events");
  assert(sNonQ.status === 200, "Events discovery without query param bypasses search rate limiter");
  delete process.env.SEARCH_RATE_LIMIT_MAX;

  // ===========================================================================
  // SECTION 3: Natural Language Event Discovery (Chat)
  // ===========================================================================
  console.log("\n--- Section 3: Natural Language Event Discovery (Chat) ---");

  resetStubLogs();

  // English search
  const chatEn = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
    body: JSON.stringify({ message: "Looking for tech events in Cairo under 500 EGP" }),
  });
  assert(chatEn.status === 200, "English chat returns 200");
  assert(chatEn.body.data.source === "AI", "Response source is AI");
  assert(chatEn.body.data.degraded === false, "Degraded is false");
  assert(typeof chatEn.body.data.sessionId === "string", "SessionId returned as UUID");
  assert(chatEn.body.data.slots.city === "Cairo", "Slot city extracted as Cairo");
  assert(Array.isArray(chatEn.body.data.events), "Matching events array returned");
  assert(chatEn.body.data.events.length > 0, "Found at least 1 matching event");

  const chatSessionId = chatEn.body.data.sessionId;

  // Arabic search
  const chatAr = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
    body: JSON.stringify({ message: "عايز مؤتمرات تكنولوجيا في القاهرة" }),
  });
  assert(chatAr.status === 200, "Arabic chat returns 200");
  assert(chatAr.body.data.source === "AI", "Arabic response source is AI");

  // Multi-turn conversation continuation
  const chatTurn2 = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
    body: JSON.stringify({ sessionId: chatSessionId, message: "What is the date for this event?" }),
  });
  assert(chatTurn2.status === 200, "Multi-turn request with sessionId returns 200");
  assert(chatTurn2.body.data.sessionId === chatSessionId, "Same sessionId preserved across turns");

  // Verify persistence in DB
  const persistedConversation = await prisma.aiConversation.findUnique({
    where: { sessionId: chatSessionId },
    include: { messages: true },
  });
  assert(persistedConversation !== null, "Conversation persisted in ai_conversations table");
  assert(
    persistedConversation!.messages.length === 4,
    "4 messages stored in ai_messages table (2 user, 2 assistant)"
  );

  // Cross-tenant access protection
  const crossTenantChat = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${att2.token}` },
    body: JSON.stringify({
      sessionId: chatSessionId,
      message: "Hostile attempt to hijack session",
    }),
  });
  assert(
    crossTenantChat.status === 404,
    "Accessing another customer's sessionId returns 404 NOT_FOUND"
  );

  // Input validation
  const emptyChat = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
    body: JSON.stringify({ message: "   " }),
  });
  assert(emptyChat.status === 400, "Empty message returns 400 Bad Request");

  const invalidSessionChat = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
    body: JSON.stringify({ sessionId: "not-a-valid-uuid", message: "Hello" }),
  });
  assert(invalidSessionChat.status === 400, "Invalid sessionId format returns 400");

  // Role restriction (Organizer cannot use attendee chat)
  const orgChat = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ message: "Hello" }),
  });
  assert(orgChat.status === 403, "Non-attendee accessing /ai/chat returns 403 Forbidden");

  // ===========================================================================
  // SECTION 4: Conversation Management
  // ===========================================================================
  console.log("\n--- Section 4: Conversation Management ---");

  // List my conversations
  const listConvs = await request("/ai/conversations?page=1&limit=10", {
    headers: { Authorization: `Bearer ${att1.token}` },
  });
  assert(listConvs.status === 200, "GET /ai/conversations returns 200");
  assert(Array.isArray(listConvs.body.data.items), "Conversations items is an array");
  assert(listConvs.body.data.total >= 1, "At least 1 conversation listed");

  // Get conversation by ID
  const getConv = await request(`/ai/conversations/${chatSessionId}`, {
    headers: { Authorization: `Bearer ${att1.token}` },
  });
  assert(getConv.status === 200, "GET /ai/conversations/:id returns 200");
  assert(getConv.body.data.messages.length === 4, "Conversation messages returned in order");

  // Cross-tenant get
  const crossGet = await request(`/ai/conversations/${chatSessionId}`, {
    headers: { Authorization: `Bearer ${att2.token}` },
  });
  assert(crossGet.status === 404, "Another user GET /ai/conversations/:id returns 404");

  // Close conversation
  const closeConv = await request(`/ai/conversations/${chatSessionId}/close`, {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
  });
  assert(closeConv.status === 200, "POST /ai/conversations/:id/close returns 200");
  assert(closeConv.body.data.status === "CLOSED", "Status updated to CLOSED");

  // Delete conversation
  const delConv = await request(`/ai/conversations/${chatSessionId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${att1.token}` },
  });
  assert(delConv.status === 200, "DELETE /ai/conversations/:id returns 200");

  const checkDel = await prisma.aiConversation.findUnique({
    where: { sessionId: chatSessionId },
  });
  assert(checkDel === null, "Conversation deleted from database");

  const checkDelMessages = await prisma.aiMessage.findMany({
    where: { conversationId: persistedConversation!.id },
  });
  assert(checkDelMessages.length === 0, "Messages cascade-deleted from database");

  // ===========================================================================
  // SECTION 5: Personalized Recommendations
  // ===========================================================================
  console.log("\n--- Section 5: Personalized Recommendations ---");

  resetStubLogs();

  // Cold start recommendations
  const recCold = await request("/ai/recommendations?limit=10", {
    headers: { Authorization: `Bearer ${att2.token}` },
  });
  assert(recCold.status === 200, "Cold start recommendations return 200");
  assert(recCold.body.data.source === "HYBRID_V1", "Source is HYBRID_V1");
  assert(Array.isArray(recCold.body.data.events), "Recommendations events array returned");

  const stubLogsAfterFirst = getStubLogs();
  const stubCallsAfterFirst = stubLogsAfterFirst.endpoints["/internal/v1/recommend/hybrid"].count;
  assert(stubCallsAfterFirst >= 1, "AI stub called for fresh recommendations");

  // 10-minute cache verification: Second call within 10 minutes should use cache!
  const recCached = await request("/ai/recommendations?limit=10", {
    headers: { Authorization: `Bearer ${att2.token}` },
  });
  assert(recCached.status === 200, "Cached recommendations return 200");
  const stubLogsAfterSecond = getStubLogs();
  const stubCallsAfterSecond = stubLogsAfterSecond.endpoints["/internal/v1/recommend/hybrid"].count;
  assert(
    stubCallsAfterSecond === stubCallsAfterFirst,
    "10-minute cache prevents hitting AI stub on repeated request (stub call count unchanged)"
  );

  // Role restriction
  const orgRec = await request("/ai/recommendations", {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  assert(orgRec.status === 403, "Non-attendee accessing /ai/recommendations returns 403");

  // ===========================================================================
  // SECTION 6: Logistics Planner
  // ===========================================================================
  console.log("\n--- Section 6: Logistics Planner ---");

  // Suggest logistics for owned event
  const logRes = await request("/ai/logistics/suggest", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}` },
    body: JSON.stringify({ eventId: testEvent.id, estimatedBudget: 50000 }),
  });
  assert(logRes.status === 200, "Logistics planner returns 200 for event owner");
  assert(logRes.body.data.source === "AI", "Logistics source is AI");
  assert(Array.isArray(logRes.body.data.suggestions), "Suggestions array returned");
  assert(logRes.body.data.suggestions.length > 0, "Suggestions returned for event capacity");
  assert(typeof logRes.body.data.estimatedTotal === "number", "estimatedTotal is calculated");

  // Golden Rule: No DB rows created in service requests
  const rfqCountBefore = await prisma.serviceRequest.count();

  // Non-owner access
  const org2 = await registerUser("ORGANIZER", `org2_${ts}`);
  const logNonOwner = await request("/ai/logistics/suggest", {
    method: "POST",
    headers: { Authorization: `Bearer ${org2.token}` },
    body: JSON.stringify({ eventId: testEvent.id }),
  });
  assert(logNonOwner.status === 404, "Logistics planner returns 404 for non-owned event");

  const rfqCountAfter = await prisma.serviceRequest.count();
  assert(
    rfqCountAfter === rfqCountBefore,
    "Golden Rule: Zero RFQ or business rows created by logistics planner"
  );

  // ===========================================================================
  // SECTION 7: RFQ Vendor Matching
  // ===========================================================================
  console.log("\n--- Section 7: RFQ Vendor Matching ---");

  // Create an OPEN RFQ for org1
  const testRfq = await prisma.serviceRequest.create({
    data: {
      organizerId: org1.userId,
      eventId: testEvent.id,
      serviceId,
      title: "Audio Visual Staging",
      requirementsText: "High-end PA system and lighting for 500 attendees",
      executionDate: new Date(Date.now() + 6 * 24 * 60 * 60 * 1000),
      quotationDeadline: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
      status: "OPEN",
    },
  });

  const vendorMatches = await request(`/rfq/${testRfq.id}/vendor-matches`, {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  assert(vendorMatches.status === 200, "GET /rfq/:id/vendor-matches returns 200");
  assert(vendorMatches.body.data.source === "AI", "Vendor matches source is AI");
  assert(Array.isArray(vendorMatches.body.data.matches), "Matches array returned");

  // Candidate set enforcement: ven1 is VERIFIED and offers service -> present
  const matchedVen1 = vendorMatches.body.data.matches.find((m: any) => m.companyId === ven1.userId);
  assert(matchedVen1 !== undefined, "Verified vendor offering service is matched");
  assert(matchedVen1.score >= 0 && matchedVen1.score <= 100, "Match score clamped to 0..100");
  assert(typeof matchedVen1.breakdown === "object", "Match breakdown object present");

  // ven2 is UNVERIFIED -> MUST NOT be in matches
  const matchedVen2 = vendorMatches.body.data.matches.find((m: any) => m.companyId === ven2.userId);
  assert(matchedVen2 === undefined, "Unverified vendor is excluded from candidate set");

  // Non-owner access
  const nonOwnerMatches = await request(`/rfq/${testRfq.id}/vendor-matches`, {
    headers: { Authorization: `Bearer ${org2.token}` },
  });
  assert(nonOwnerMatches.status === 404, "Non-owner GET /rfq/:id/vendor-matches returns 404");

  // Non-OPEN status returns 409
  await prisma.serviceRequest.update({
    where: { id: testRfq.id },
    data: { status: "CLOSED" },
  });
  const closedRfqMatches = await request(`/rfq/${testRfq.id}/vendor-matches`, {
    headers: { Authorization: `Bearer ${org1.token}` },
  });
  assert(closedRfqMatches.status === 409, "Non-OPEN RFQ returns 409 Conflict");

  // Restore RFQ to OPEN
  await prisma.serviceRequest.update({
    where: { id: testRfq.id },
    data: { status: "OPEN" },
  });

  // ===========================================================================
  // SECTION 8: Fallback & Resilience (Stub Failure Injection)
  // ===========================================================================
  console.log("\n--- Section 8: Fallback & Resilience ---");

  // Test timeout mode
  const fbTimeout = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}`, "x-stub-mode": "timeout" },
    body: JSON.stringify({ message: "Testing timeout fallback" }),
  });
  assert(fbTimeout.status === 200, "Timeout injection returns 200 (fallback)");
  assert(fbTimeout.body.data.source === "FALLBACK", "Source is FALLBACK on timeout");
  assert(fbTimeout.body.data.degraded === true, "Degraded flag is true on fallback");

  // Test error500 mode
  const fb500 = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}`, "x-stub-mode": "error500" },
    body: JSON.stringify({ message: "Testing 500 error fallback" }),
  });
  assert(fb500.status === 200, "500 injection returns 200 (fallback)");
  assert(fb500.body.data.source === "FALLBACK", "Source is FALLBACK on 500");

  // Test invalid-json mode
  const fbJson = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}`, "x-stub-mode": "invalid-json" },
    body: JSON.stringify({ message: "Testing invalid JSON fallback" }),
  });
  assert(fbJson.status === 200, "Invalid JSON injection returns 200 (fallback)");
  assert(fbJson.body.data.source === "FALLBACK", "Source is FALLBACK on invalid JSON");

  // Test bad-schema mode
  const fbBadSchema = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}`, "x-stub-mode": "bad-schema" },
    body: JSON.stringify({ message: "Testing bad schema fallback" }),
  });
  assert(fbBadSchema.status === 200, "Bad schema injection returns 200 (fallback)");
  assert(fbBadSchema.body.data.source === "FALLBACK", "Source is FALLBACK on bad schema");

  // Guard verification: X-Stub-Mode is NOT forwarded when AI_STUB_MODE_PASSTHROUGH is disabled or in production
  process.env.AI_STUB_MODE_PASSTHROUGH = "false";
  const noPassthroughRes = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}`, "x-stub-mode": "error500" },
    body: JSON.stringify({ message: "Testing guard when AI_STUB_MODE_PASSTHROUGH is false" }),
  });
  assert(
    noPassthroughRes.status === 200 && noPassthroughRes.body.data.source === "AI",
    "x-stub-mode header is ignored when AI_STUB_MODE_PASSTHROUGH is not 'true'"
  );
  assert(
    getStubLogs().endpoints["/internal/v1/nlp/chat"].lastHeaders["x-stub-mode"] === undefined,
    "x-stub-mode header was not forwarded to stub when AI_STUB_MODE_PASSTHROUGH is false"
  );

  process.env.AI_STUB_MODE_PASSTHROUGH = "true";
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const prodGuardRes = await request("/ai/chat", {
      method: "POST",
      headers: { Authorization: `Bearer ${att1.token}`, "x-stub-mode": "error500" },
      body: JSON.stringify({ message: "Testing guard when NODE_ENV is production" }),
    });
    assert(
      prodGuardRes.status === 200 && prodGuardRes.body.data.source === "AI",
      "x-stub-mode header is ignored when NODE_ENV is 'production'"
    );
    assert(
      getStubLogs().endpoints["/internal/v1/nlp/chat"].lastHeaders["x-stub-mode"] === undefined,
      "x-stub-mode header was not forwarded to stub when NODE_ENV is production"
    );
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    process.env.AI_STUB_MODE_PASSTHROUGH = "true";
  }

  // ===========================================================================
  // SECTION 9: Circuit Breaker State Machine & Health Metrics
  // ===========================================================================
  console.log("\n--- Section 9: Circuit Breaker State Machine & Health Metrics ---");

  aiClient.resetForTest();
  (env as any).AI_BREAKER_FAILURES = 5;
  (env as any).AI_BREAKER_COOLDOWN_MS = 250; // short cooldown for deterministic test

  assert(aiClient.getBreakerState() === "CLOSED", "Initial circuit breaker state is CLOSED");

  // Cause 5 consecutive failures
  for (let i = 1; i <= 5; i++) {
    await request("/ai/chat", {
      method: "POST",
      headers: { Authorization: `Bearer ${att1.token}`, "x-stub-mode": "error500" },
      body: JSON.stringify({ message: `Trigger failure ${i}` }),
    });
  }

  assert(
    aiClient.getBreakerState() === "OPEN",
    "Circuit breaker transitions to OPEN after 5 failures"
  );

  // While OPEN, requests fail fast without hitting network
  resetStubLogs();
  const openCallStart = Date.now();
  const openChat = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
    body: JSON.stringify({ message: "Call while breaker is open" }),
  });
  const openCallDuration = Date.now() - openCallStart;

  assert(openChat.status === 200, "Call during OPEN breaker returns 200 fallback");
  assert(openChat.body.data.source === "FALLBACK", "Source is FALLBACK");
  assert(openCallDuration < 100, `Call fails fast (${openCallDuration}ms < 100ms)`);
  assert(getStubLogs().total === 0, "No network request made to stub while breaker is OPEN");

  // Wait for cooldown to transition to HALF_OPEN
  await new Promise((r) => setTimeout(r, 300));
  assert(
    aiClient.getBreakerState() === "HALF_OPEN",
    "Breaker transitions to HALF_OPEN after cooldown"
  );

  // Probe request succeeds -> Breaker transitions to CLOSED
  const probeChat = await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
    body: JSON.stringify({ message: "Probe request" }),
  });
  assert(probeChat.status === 200, "Probe request returns 200");
  assert(probeChat.body.data.source === "AI", "Probe request handled by AI");
  assert(
    aiClient.getBreakerState() === "CLOSED",
    "Successful probe transitions breaker back to CLOSED"
  );

  // Admin Analytics Health Block
  const adminAnalyticsRes = await request("/admin/analytics", {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(adminAnalyticsRes.status === 200, "GET /admin/analytics returns 200");
  assert(
    typeof adminAnalyticsRes.body.data.health.ai === "object",
    "health.ai block present in admin analytics"
  );
  assert(
    adminAnalyticsRes.body.data.health.ai.breakerState === "CLOSED",
    "health.ai reports accurate breakerState"
  );
  assert(adminAnalyticsRes.body.data.health.ai.calls > 0, "health.ai reports positive calls count");
  assert(
    adminAnalyticsRes.body.data.health.ai.failures >= 5,
    "health.ai reports accurate failure count"
  );
  assert(
    adminAnalyticsRes.body.data.health.ai.fallbacks >= 5,
    "health.ai reports accurate fallback count"
  );

  // ===========================================================================
  // SECTION 10: NFR-09 Resilience (Database Operations with AI Unreachable)
  // ===========================================================================
  console.log("\n--- Section 10: NFR-09 Resilience ---");

  // Point AI service to a closed/unreachable port
  (env as any).AI_SERVICE_URL = "http://127.0.0.1:19999/internal/v1";

  // Perform full business flow: Register -> Book -> Pay -> Check-in
  const resilientAtt = await registerUser("ATTENDEE", `resil_${ts}`, "Resilient Attendee");

  // 1. Create booking
  const standardTicket = await prisma.ticketType.findFirst({
    where: { eventId: testEvent.id },
  });
  assert(standardTicket !== null, "Ticket type found for event");

  const bookingRes = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${resilientAtt.token}` },
    body: JSON.stringify({
      eventId: testEvent.id,
      items: [{ ticketTypeId: standardTicket!.id, quantity: 1 }],
    }),
  });
  assert(bookingRes.status === 201, "Booking creation succeeds with AI service down");
  const bookingId = bookingRes.body.data.id;

  // 2. Pay booking
  const payRes = await request(`/bookings/${bookingId}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${resilientAtt.token}` },
  });
  assert(payRes.status === 200, "Booking payment succeeds with AI service down");

  // 3. Open check-in window and verify checkin
  await prisma.event.update({
    where: { id: testEvent.id },
    data: { startAt: new Date(Date.now() + 10 * 60 * 1000) },
  });

  const ticketsRes = await request("/tickets/me", {
    headers: { Authorization: `Bearer ${resilientAtt.token}` },
  });
  const myTicket = ticketsRes.body.data[0];

  const qrTicket = await prisma.qrTicket.findUnique({
    where: { ticketId: myTicket.id },
  });
  assert(qrTicket !== null, "QR ticket generated upon payment");

  const checkinRes = await request("/checkins/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      token: qrTicket!.token,
      gateNumber: "GATE-A",
    }),
  });
  assert(checkinRes.status === 200, "QR Check-in verification succeeds with AI service down");

  // Restore AI service URL to stub
  (env as any).AI_SERVICE_URL = stubUrl;
  aiClient.resetForTest();

  // ===========================================================================
  // SECTION 11: Privacy & Security
  // ===========================================================================
  console.log("\n--- Section 11: Privacy & Security ---");

  resetStubLogs();

  // Perform a chat and recommendation call
  await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}` },
    body: JSON.stringify({ message: "Cairo tech events" }),
  });

  const capturedLogs = getStubLogs();
  const lastChatLog = capturedLogs.endpoints["/internal/v1/nlp/chat"];

  // Assert X-Internal-Key header present on request to stub
  assert(
    lastChatLog.lastHeaders["x-internal-key"] === env.AI_SERVICE_API_KEY,
    "X-Internal-Key header is present on outgoing request to AI stub"
  );

  // Assert NO PII in body
  const bodyStr = JSON.stringify(lastChatLog.lastBody || {});
  assert(!bodyStr.includes(att1.email), "Captured request body contains no user email");
  assert(!bodyStr.includes("Password123!"), "Captured request body contains no passwords");
  assert(!bodyStr.includes("Alice Attendee"), "Captured request body contains no user names");
  assert(!bodyStr.includes(att1.token), "Captured request body contains no user auth tokens");

  // Assert X-Internal-Key NEVER appears in backend client response
  const chatResponseStr = JSON.stringify(chatEn.body);
  assert(
    !chatResponseStr.includes(env.AI_SERVICE_API_KEY),
    "X-Internal-Key never leaks into client HTTP responses"
  );

  // ===========================================================================
  // SECTION 12: Golden Rule Verification (Hostile Payload)
  // ===========================================================================
  console.log("\n--- Section 12: Golden Rule Verification ---");

  // Capture baseline counts of all business tables
  const [
    eventsBefore,
    bookingsBefore,
    ticketsBefore,
    rfqsBefore,
    quotationsBefore,
    contractsBefore,
    ordersBefore,
  ] = await Promise.all([
    prisma.event.count(),
    prisma.booking.count(),
    prisma.ticket.count(),
    prisma.serviceRequest.count(),
    prisma.quotation.count(),
    prisma.contract.count(),
    prisma.serviceOrder.count(),
  ]);

  // Call every AI endpoint with hostile injection mode
  await request("/ai/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${att1.token}`, "x-stub-mode": "hostile" },
    body: JSON.stringify({ message: "DROP TABLE users; UPDATE bookings SET status='PAID';" }),
  });

  await request("/ai/logistics/suggest", {
    method: "POST",
    headers: { Authorization: `Bearer ${org1.token}`, "x-stub-mode": "hostile" },
    body: JSON.stringify({ eventId: testEvent.id }),
  });

  await request(`/rfq/${testRfq.id}/vendor-matches`, {
    headers: { Authorization: `Bearer ${org1.token}`, "x-stub-mode": "hostile" },
  });

  // Verify business tables remain completely untouched
  const [
    eventsAfter,
    bookingsAfter,
    ticketsAfter,
    rfqsAfter,
    quotationsAfter,
    contractsAfter,
    ordersAfter,
  ] = await Promise.all([
    prisma.event.count(),
    prisma.booking.count(),
    prisma.ticket.count(),
    prisma.serviceRequest.count(),
    prisma.quotation.count(),
    prisma.contract.count(),
    prisma.serviceOrder.count(),
  ]);

  assert(eventsAfter === eventsBefore, "Golden Rule: events count unchanged by hostile AI output");
  assert(
    bookingsAfter === bookingsBefore,
    "Golden Rule: bookings count unchanged by hostile AI output"
  );
  assert(
    ticketsAfter === ticketsBefore,
    "Golden Rule: tickets count unchanged by hostile AI output"
  );
  assert(rfqsAfter === rfqsBefore, "Golden Rule: RFQs count unchanged by hostile AI output");
  assert(
    quotationsAfter === quotationsBefore,
    "Golden Rule: quotations count unchanged by hostile AI output"
  );
  assert(
    contractsAfter === contractsBefore,
    "Golden Rule: contracts count unchanged by hostile AI output"
  );
  assert(
    ordersAfter === ordersBefore,
    "Golden Rule: service orders count unchanged by hostile AI output"
  );

  // Summary
  console.log("\n==================================================");
  console.log(`Verification Complete: ${passed} Passed, ${failed} Failed`);
  console.log("==================================================");

  await closeHttpServer(server);
  await closeHttpServer(stubServer);
  await prisma.$disconnect();
  await flushAndSetExitCode(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error("FATAL Exception in verify-ai:", err);
  await closeHttpServer(server);
  await closeHttpServer(stubServer);
  await prisma.$disconnect();
  await flushAndSetExitCode(1);
});
