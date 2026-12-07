const rawDbUrl = process.env.DATABASE_URL;
if (!rawDbUrl) {
  console.error("❌ Error: DATABASE_URL must be explicitly provided and point to smartevent_perf.");
  process.exit(1);
}

let parsedDbName = "";
try {
  const u = new URL(rawDbUrl);
  parsedDbName = u.pathname.replace(/^\//, "");
} catch {
  console.error("❌ Error: Invalid DATABASE_URL format.");
  process.exit(1);
}

if (parsedDbName !== "smartevent_perf") {
  console.error(
    `❌ Refusing to run perf:measure against database "${parsedDbName}". DATABASE_URL must point to "smartevent_perf".`
  );
  process.exit(1);
}

process.env.AI_ENABLED = "false";
process.env.AUTH_RATE_LIMIT_MAX = "100000";
process.env.PAYMENT_RATE_LIMIT_MAX = "100000";
process.env.SEARCH_RATE_LIMIT_MAX = "100000";
process.env.CHAT_RATE_LIMIT_MAX = "100000";
process.env.CHECKIN_RATE_LIMIT_MAX = "100000";

import { performance } from "node:perf_hooks";
import type { Server } from "node:http";

interface StatResult {
  name: string;
  min: number;
  avg: number;
  p50: number;
  p95: number;
  p99: number;
  concP95: number;
  targetMs: number;
  passed: boolean;
}

function computeStats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const min = sorted[0] ?? 0;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const avg = n > 0 ? sum / n : 0;
  const p50 = sorted[Math.min(n - 1, Math.floor(n * 0.5))] ?? 0;
  const p95 = sorted[Math.min(n - 1, Math.ceil(n * 0.95) - 1)] ?? 0;
  const p99 = sorted[Math.min(n - 1, Math.ceil(n * 0.99) - 1)] ?? 0;
  return { min, avg, p50, p95, p99 };
}

async function main() {
  console.log("==================================================");
  console.log("SmartEvent - NFR-04 Performance Benchmark Suite");
  console.log(`Target Database: ${parsedDbName}`);
  console.log("==================================================");

  const { app } = await import("../../src/app.js");
  const { prisma } = await import("../../src/lib/prisma.js");
  const { setMailer } = await import("../../src/lib/mailer.js");
  const { signQrToken } = await import("../../src/lib/qr.js");

  // Silence console mailer during benchmark runs
  setMailer({
    sendEmail: async () => {},
    sendVerificationEmail: async () => {},
    sendPasswordResetEmail: async () => {},
  });

  let server: Server | null = null;
  let baseUrl = "";

  server = app.listen(0);
  await new Promise<void>((resolve) => {
    server!.on("listening", () => {
      const addr = server!.address();
      const port = typeof addr === "object" && addr ? addr.port : 4000;
      baseUrl = `http://127.0.0.1:${port}/api/v1`;
      resolve();
    });
  });

  // Suppress noisy morgan stdout lines during measurement while keeping benchmark output
  const origStdoutWrite = process.stdout.write.bind(process.stdout);
  let suppressMorgan = false;
  (process.stdout as any).write = (chunk: any, ...args: any[]) => {
    if (suppressMorgan) {
      const str = typeof chunk === "string" ? chunk : chunk.toString();
      if (
        /^(GET|POST|PATCH|DELETE|OPTIONS)\s+\/api\/v1\//.test(str.replace(/\x1b\[[0-9;]*m/g, ""))
      ) {
        return true;
      }
    }
    return origStdoutWrite(chunk, ...args);
  };

  async function timedFetch(
    path: string,
    init: RequestInit = {}
  ): Promise<{ ms: number; status: number; body: any }> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...((init.headers as Record<string, string>) || {}),
    };
    const t0 = performance.now();
    const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
    const text = await res.text();
    const ms = performance.now() - t0;
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { ms, status: res.status, body };
  }

  async function loginAccount(email: string): Promise<string> {
    const res = await timedFetch("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password: "PerfTestPass123!" }),
    });
    if (res.status !== 200 || !res.body?.data?.accessToken) {
      throw new Error(`Failed to login ${email}: status=${res.status}`);
    }
    return res.body.data.accessToken;
  }

  suppressMorgan = true;

  const adminToken = await loginAccount("perf_admin@smartevent.com");
  const orgToken = await loginAccount("perf_organizer@smartevent.com");
  const attToken = await loginAccount("perf_attendee@smartevent.com");
  const venToken = await loginAccount("perf_vendor@smartevent.com");

  // Ensure Event 1 startAt is 30m in future so check-in window and booking rules remain valid
  const now = new Date();
  await prisma.event.update({
    where: { id: 1 },
    data: {
      startAt: new Date(now.getTime() + 30 * 60_000),
      endAt: new Date(now.getTime() + 7 * 86400_000),
      status: "PUBLISHED",
    },
  });

  const results: StatResult[] = [];

  async function benchmarkGetEndpoint(
    name: string,
    path: string,
    token?: string,
    targetMs = 200,
    verifyBody?: (body: any) => void
  ) {
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

    // 5 warm-up requests
    for (let i = 0; i < 5; i++) {
      const w = await timedFetch(path, { headers });
      if (w.status !== 200) {
        throw new Error(
          `Warmup failed for ${name} (${path}): status=${w.status} body=${JSON.stringify(w.body)}`
        );
      }
      if (i === 0 && verifyBody) {
        verifyBody(w.body);
      }
    }

    // 200 sequential requests
    const seqSamples: number[] = [];
    for (let i = 0; i < 200; i++) {
      const r = await timedFetch(path, { headers });
      if (r.status !== 200) {
        throw new Error(`Sequential request failed for ${name}: status=${r.status}`);
      }
      seqSamples.push(r.ms);
    }

    // 10 rounds of 20 concurrent requests
    const concSamples: number[] = [];
    for (let round = 0; round < 10; round++) {
      const batch = await Promise.all(
        Array.from({ length: 20 }, () => timedFetch(path, { headers }))
      );
      for (const b of batch) {
        if (b.status !== 200) {
          throw new Error(`Concurrent request failed for ${name}: status=${b.status}`);
        }
        concSamples.push(b.ms);
      }
    }

    const seqStats = computeStats(seqSamples);
    const concStats = computeStats(concSamples);
    const passed = seqStats.p95 < targetMs;

    results.push({
      name,
      ...seqStats,
      concP95: concStats.p95,
      targetMs,
      passed,
    });
    origStdoutWrite(
      `  [${passed ? "PASS" : "FAIL"}] ${name.padEnd(62)} | p50=${seqStats.p50.toFixed(1)}ms | p95=${seqStats.p95.toFixed(1)}ms | conc_p95=${concStats.p95.toFixed(1)}ms\n`
    );
  }

  origStdoutWrite(
    "\nRunning GET Endpoint Benchmarks (5 warmup, 200 sequential, 10x20 concurrent)...\n"
  );

  const unfilteredEventsRes = await timedFetch("/events?page=1&limit=20");
  const unfilteredEventsTotal = unfilteredEventsRes.body?.meta?.total ?? 0;
  const unfilteredCompaniesRes = await timedFetch("/companies?page=1&limit=20");
  const unfilteredCompaniesTotal = unfilteredCompaniesRes.body?.meta?.total ?? 0;

  await benchmarkGetEndpoint("GET /events?page=1&limit=20", "/events?page=1&limit=20");
  await benchmarkGetEndpoint(
    "GET /events?search=workshop&city=Cairo&page=1&limit=20",
    "/events?search=workshop&city=Cairo&page=1&limit=20",
    undefined,
    200,
    (body) => {
      const items = body.data ?? [];
      const meta = body.meta;
      if (!(meta.total < unfilteredEventsTotal)) {
        throw new Error(`Filter did not reduce total: ${meta.total} >= ${unfilteredEventsTotal}`);
      }
      for (const ev of items) {
        const text = `${ev.title} ${ev.description ?? ""}`.toLowerCase();
        if (!text.includes("workshop") || ev.venue?.city !== "Cairo") {
          throw new Error(`Filtered event ${ev.id} does not match search=workshop&city=Cairo`);
        }
      }
    }
  );
  await benchmarkGetEndpoint(
    "GET /events?category=conference&minPrice=0&maxPrice=500&page=1&limit=20",
    "/events?category=conference&minPrice=0&maxPrice=500&page=1&limit=20",
    undefined,
    200,
    (body) => {
      const items = body.data ?? [];
      const meta = body.meta;
      if (!(meta.total < unfilteredEventsTotal)) {
        throw new Error(`Filter did not reduce total: ${meta.total} >= ${unfilteredEventsTotal}`);
      }
      for (const ev of items) {
        if (ev.category?.slug !== "conference") {
          throw new Error(`Filtered event ${ev.id} does not match category=conference`);
        }
        const prices = (ev.ticketTypes ?? []).map((t: any) => Number(t.price));
        if (prices.length > 0 && !prices.some((p: number) => p >= 0 && p <= 500)) {
          throw new Error(`Filtered event ${ev.id} has no ticket in [0, 500]`);
        }
      }
    }
  );
  await benchmarkGetEndpoint(
    "GET /events/:id (Event 1 with schedule, speakers, tickets, 50 reviews)",
    "/events/1"
  );
  await benchmarkGetEndpoint(
    "GET /events/:id/reviews?page=1&limit=20",
    "/events/1/reviews?page=1&limit=20"
  );
  await benchmarkGetEndpoint(
    "GET /companies?serviceId=1&location=Cairo&page=1&limit=20",
    "/companies?serviceId=1&location=Cairo&page=1&limit=20",
    undefined,
    200,
    (body) => {
      const items = body.data ?? [];
      const meta = body.meta;
      if (!(meta.total < unfilteredCompaniesTotal)) {
        throw new Error(
          `Filter did not reduce companies total: ${meta.total} >= ${unfilteredCompaniesTotal}`
        );
      }
      for (const c of items) {
        const hasSvc = (c.services ?? []).some((s: any) => s.serviceId === 1);
        if (!hasSvc || !String(c.location).toLowerCase().includes("cairo")) {
          throw new Error(`Filtered company ${c.id} does not match serviceId=1&location=Cairo`);
        }
      }
    }
  );
  await benchmarkGetEndpoint("GET /companies/:id (Vendor 102)", "/companies/102");
  await benchmarkGetEndpoint("GET /tickets/me (Attendee with 20 tickets)", "/tickets/me", attToken);
  await benchmarkGetEndpoint(
    "GET /bookings?page=1&limit=20",
    "/bookings?page=1&limit=20",
    attToken
  );
  await benchmarkGetEndpoint(
    "GET /favorites?page=1&limit=20",
    "/favorites?page=1&limit=20",
    attToken
  );
  await benchmarkGetEndpoint(
    "GET /notifications?page=1&limit=20 (User with 500 notifications)",
    "/notifications?page=1&limit=20",
    attToken
  );
  await benchmarkGetEndpoint(
    "GET /notifications/unread-count",
    "/notifications/unread-count",
    attToken
  );
  await benchmarkGetEndpoint(
    "GET /organizer/dashboard (50 events, thousands of bookings)",
    "/organizer/dashboard",
    orgToken
  );
  await benchmarkGetEndpoint(
    "GET /organizer/events/:id/analytics (1,000 bookings, 500 check-ins)",
    "/organizer/events/1/analytics",
    orgToken
  );
  await benchmarkGetEndpoint("GET /vendor/dashboard", "/vendor/dashboard", venToken);
  await benchmarkGetEndpoint("GET /admin/analytics", "/admin/analytics", adminToken);

  // ===========================================================================
  // POST /bookings + POST /bookings/:id/pay (50 iterations each, measured separately)
  // ===========================================================================
  origStdoutWrite(
    "\nRunning POST /bookings and POST /bookings/:id/pay Benchmarks (50 iterations)...\n"
  );

  // Ensure Event 2 (bookable PUBLISHED event with high capacity) is ready for booking benchmark
  await prisma.event.update({
    where: { id: 2 },
    data: {
      status: "PUBLISHED",
      capacity: 100000,
      startAt: new Date(now.getTime() + 5 * 86400_000),
      endAt: new Date(now.getTime() + 7 * 86400_000),
    },
  });
  const event2TtId = 4; // (2 - 1) * 3 + 1
  await prisma.ticketType.update({
    where: { id: event2TtId },
    data: { capacity: 50000, availableQuantity: 45000 },
  });

  // Use attendee_2 (ID 603) so perf_attendee's 20 tickets count is untouched
  const bookingTesterToken = await loginAccount("attendee_2@perf.test");
  const createdBookingIds: number[] = [];

  // 5 warm-ups
  for (let i = 0; i < 5; i++) {
    const bRes = await timedFetch("/bookings", {
      method: "POST",
      headers: { Authorization: `Bearer ${bookingTesterToken}` },
      body: JSON.stringify({
        eventId: 2,
        items: [{ ticketTypeId: event2TtId, quantity: 1 }],
      }),
    });
    if (bRes.status !== 201) {
      throw new Error(
        `Booking warmup failed: status=${bRes.status} body=${JSON.stringify(bRes.body)}`
      );
    }
    const bId = bRes.body.data.id;
    createdBookingIds.push(bId);
    const pRes = await timedFetch(`/bookings/${bId}/pay`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bookingTesterToken}` },
      body: JSON.stringify({ simulate: "success" }),
    });
    if (pRes.status !== 200) {
      throw new Error(`Payment warmup failed: status=${pRes.status}`);
    }
  }

  const bookingCreateSeq: number[] = [];
  const bookingPaySeq: number[] = [];

  for (let i = 0; i < 50; i++) {
    const bRes = await timedFetch("/bookings", {
      method: "POST",
      headers: { Authorization: `Bearer ${bookingTesterToken}` },
      body: JSON.stringify({
        eventId: 2,
        items: [{ ticketTypeId: event2TtId, quantity: 1 }],
      }),
    });
    if (bRes.status !== 201) {
      throw new Error(`POST /bookings failed at iter ${i}: status=${bRes.status}`);
    }
    bookingCreateSeq.push(bRes.ms);
    const bId = bRes.body.data.id;
    createdBookingIds.push(bId);

    const pRes = await timedFetch(`/bookings/${bId}/pay`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bookingTesterToken}` },
      body: JSON.stringify({ simulate: "success" }),
    });
    if (pRes.status !== 200) {
      throw new Error(`POST /bookings/:id/pay failed at iter ${i}: status=${pRes.status}`);
    }
    bookingPaySeq.push(pRes.ms);
  }

  // Concurrent rounds for POST /bookings and POST /bookings/:id/pay (3 rounds of 10)
  const bookingCreateConc: number[] = [];
  const bookingPayConc: number[] = [];
  for (let r = 0; r < 3; r++) {
    const cBatch = await Promise.all(
      Array.from({ length: 10 }, () =>
        timedFetch("/bookings", {
          method: "POST",
          headers: { Authorization: `Bearer ${bookingTesterToken}` },
          body: JSON.stringify({
            eventId: 2,
            items: [{ ticketTypeId: event2TtId, quantity: 1 }],
          }),
        })
      )
    );
    const roundIds: number[] = [];
    for (const item of cBatch) {
      if (item.status !== 201) {
        throw new Error(`Concurrent POST /bookings failed: status=${item.status}`);
      }
      bookingCreateConc.push(item.ms);
      roundIds.push(item.body.data.id);
      createdBookingIds.push(item.body.data.id);
    }

    const pBatch = await Promise.all(
      roundIds.map((id) =>
        timedFetch(`/bookings/${id}/pay`, {
          method: "POST",
          headers: { Authorization: `Bearer ${bookingTesterToken}` },
          body: JSON.stringify({ simulate: "success" }),
        })
      )
    );
    for (const item of pBatch) {
      if (item.status !== 200) {
        throw new Error(`Concurrent POST /bookings/:id/pay failed: status=${item.status}`);
      }
      bookingPayConc.push(item.ms);
    }
  }

  const bCreateStats = computeStats(bookingCreateSeq);
  const bCreateConcStats = computeStats(bookingCreateConc);
  results.push({
    name: "POST /bookings (50 iterations)",
    ...bCreateStats,
    concP95: bCreateConcStats.p95,
    targetMs: 200,
    passed: bCreateStats.p95 < 200,
  });
  origStdoutWrite(
    `  [${bCreateStats.p95 < 200 ? "PASS" : "FAIL"}] ${"POST /bookings (50 iterations)".padEnd(62)} | p50=${bCreateStats.p50.toFixed(1)}ms | p95=${bCreateStats.p95.toFixed(1)}ms | conc_p95=${bCreateConcStats.p95.toFixed(1)}ms\n`
  );

  const bPayStats = computeStats(bookingPaySeq);
  const bPayConcStats = computeStats(bookingPayConc);
  results.push({
    name: "POST /bookings/:id/pay (50 iterations)",
    ...bPayStats,
    concP95: bPayConcStats.p95,
    targetMs: 200,
    passed: bPayStats.p95 < 200,
  });
  origStdoutWrite(
    `  [${bPayStats.p95 < 200 ? "PASS" : "FAIL"}] ${"POST /bookings/:id/pay (50 iterations)".padEnd(62)} | p50=${bPayStats.p50.toFixed(1)}ms | p95=${bPayStats.p95.toFixed(1)}ms | conc_p95=${bPayConcStats.p95.toFixed(1)}ms\n`
  );

  // Clean up the temporary bookings created on Event 2 during measurement so DB stays deterministic
  if (createdBookingIds.length > 0) {
    const tempTickets = await prisma.ticket.findMany({
      where: { bookingId: { in: createdBookingIds } },
      select: { id: true },
    });
    const tempTicketIds = tempTickets.map((t) => t.id);
    if (tempTicketIds.length > 0) {
      await prisma.qrTicket.deleteMany({ where: { ticketId: { in: tempTicketIds } } });
      await prisma.ticket.deleteMany({ where: { id: { in: tempTicketIds } } });
    }
    await prisma.payment.deleteMany({ where: { bookingId: { in: createdBookingIds } } });
    await prisma.bookingItem.deleteMany({ where: { bookingId: { in: createdBookingIds } } });
    await prisma.booking.deleteMany({ where: { id: { in: createdBookingIds } } });
  }

  // ===========================================================================
  // POST /checkins/verify (200 distinct valid tokens + 200 replays, target < 1000ms)
  // ===========================================================================
  origStdoutWrite("\nRunning POST /checkins/verify Benchmarks (200 distinct + 200 replays)...\n");

  // Prepare Tickets 521..760 (240 tickets on Event 1) as CONFIRMED (resetting if run multiple times)
  const checkinTicketIds = Array.from({ length: 240 }, (_, idx) => 521 + idx);
  await prisma.checkin.deleteMany({ where: { ticketId: { in: checkinTicketIds } } });
  await prisma.ticket.updateMany({
    where: { id: { in: checkinTicketIds } },
    data: { status: "CONFIRMED" },
  });

  // Ensure QR tokens for these 240 tickets are signed with current QR_SIGNING_SECRET
  const qrRows = await prisma.ticket.findMany({
    where: { id: { in: checkinTicketIds } },
    include: { qrTicket: true },
    orderBy: { id: "asc" },
  });

  const validTokens: string[] = [];
  for (const t of qrRows) {
    const tok = signQrToken({ tid: t.id, eid: 1, code: t.ticketCode });
    if (t.qrTicket?.token !== tok) {
      await prisma.qrTicket.update({
        where: { ticketId: t.id },
        data: { token: tok },
      });
    }
    validTokens.push(tok);
  }

  // 5 warm-up check-ins (tokens 0..4)
  for (let i = 0; i < 5; i++) {
    const w = await timedFetch("/checkins/verify", {
      method: "POST",
      headers: { Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ token: validTokens[i], gateNumber: "GATE-PERF" }),
    });
    if (w.status !== 200) {
      throw new Error(`Checkin warmup failed: status=${w.status} body=${JSON.stringify(w.body)}`);
    }
  }

  // 200 distinct valid check-ins (tokens 5..204)
  const checkinValidSeq: number[] = [];
  for (let i = 5; i < 205; i++) {
    const r = await timedFetch("/checkins/verify", {
      method: "POST",
      headers: { Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ token: validTokens[i], gateNumber: "GATE-PERF" }),
    });
    if (r.status !== 200) {
      throw new Error(
        `Valid checkin failed at i=${i}: status=${r.status} body=${JSON.stringify(r.body)}`
      );
    }
    checkinValidSeq.push(r.ms);
  }

  // 200 replay check-ins (re-using tokens 5..204, expecting 400 ALREADY_USED)
  const checkinReplaySeq: number[] = [];
  for (let i = 5; i < 205; i++) {
    const r = await timedFetch("/checkins/verify", {
      method: "POST",
      headers: { Authorization: `Bearer ${orgToken}` },
      body: JSON.stringify({ token: validTokens[i], gateNumber: "GATE-PERF" }),
    });
    if (r.status !== 400 || r.body?.error?.code !== "ALREADY_USED") {
      throw new Error(`Replay checkin unexpected response at i=${i}: status=${r.status}`);
    }
    checkinReplaySeq.push(r.ms);
  }

  // Concurrent check-ins (2 rounds of 15 using tokens 205..234, plus replays)
  const checkinValidConc: number[] = [];
  const concBatch1 = await Promise.all(
    validTokens.slice(205, 225).map((tok) =>
      timedFetch("/checkins/verify", {
        method: "POST",
        headers: { Authorization: `Bearer ${orgToken}` },
        body: JSON.stringify({ token: tok, gateNumber: "GATE-PERF" }),
      })
    )
  );
  for (const item of concBatch1) {
    checkinValidConc.push(item.ms);
  }

  const checkinReplayConc: number[] = [];
  const concBatchReplay = await Promise.all(
    validTokens.slice(5, 25).map((tok) =>
      timedFetch("/checkins/verify", {
        method: "POST",
        headers: { Authorization: `Bearer ${orgToken}` },
        body: JSON.stringify({ token: tok, gateNumber: "GATE-PERF" }),
      })
    )
  );
  for (const item of concBatchReplay) {
    checkinReplayConc.push(item.ms);
  }

  const cValidStats = computeStats(checkinValidSeq);
  const cValidConcStats = computeStats(checkinValidConc);
  results.push({
    name: "POST /checkins/verify (200 distinct valid tokens)",
    ...cValidStats,
    concP95: cValidConcStats.p95,
    targetMs: 1000,
    passed: cValidStats.p95 < 1000,
  });
  origStdoutWrite(
    `  [${cValidStats.p95 < 1000 ? "PASS" : "FAIL"}] ${"POST /checkins/verify (200 distinct valid tokens)".padEnd(62)} | p50=${cValidStats.p50.toFixed(1)}ms | p95=${cValidStats.p95.toFixed(1)}ms | conc_p95=${cValidConcStats.p95.toFixed(1)}ms\n`
  );

  const cReplayStats = computeStats(checkinReplaySeq);
  const cReplayConcStats = computeStats(checkinReplayConc);
  results.push({
    name: "POST /checkins/verify (200 replay ALREADY_USED tokens)",
    ...cReplayStats,
    concP95: cReplayConcStats.p95,
    targetMs: 1000,
    passed: cReplayStats.p95 < 1000,
  });
  origStdoutWrite(
    `  [${cReplayStats.p95 < 1000 ? "PASS" : "FAIL"}] ${"POST /checkins/verify (200 replay ALREADY_USED tokens)".padEnd(62)} | p50=${cReplayStats.p50.toFixed(1)}ms | p95=${cReplayStats.p95.toFixed(1)}ms | conc_p95=${cReplayConcStats.p95.toFixed(1)}ms\n`
  );

  // Restore Tickets 521..760 state so Event 1 stays at 500 check-ins
  await prisma.checkin.deleteMany({ where: { ticketId: { in: checkinTicketIds } } });
  await prisma.ticket.updateMany({
    where: { id: { in: checkinTicketIds } },
    data: { status: "CONFIRMED" },
  });
  await prisma.eventAnalytics.update({
    where: { eventId: 1 },
    data: { checkedInCount: 500 },
  });

  suppressMorgan = false;

  // Print Markdown Table
  console.log("\n### NFR-04 Performance Results Table\n");
  console.log(
    "| Endpoint | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Conc p95 (ms) | Target (ms) | Status |"
  );
  console.log("| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |");
  for (const r of results) {
    console.log(
      `| \`${r.name}\` | ${r.min.toFixed(2)} | ${r.avg.toFixed(2)} | ${r.p50.toFixed(2)} | **${r.p95.toFixed(2)}** | ${r.p99.toFixed(2)} | ${r.concP95.toFixed(2)} | < ${r.targetMs} | ${r.passed ? "PASS" : "FAIL"} |`
    );
  }

  const failedCount = results.filter((r) => !r.passed).length;
  console.log(
    `\nSummary: ${results.length - failedCount}/${results.length} endpoints met NFR-04 target.`
  );

  if (server) server.close();
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error("❌ Fatal error in perf:measure:", err);
  process.exit(1);
});
