import "dotenv/config";
import { assertSafeDemoEnv, loginDemoUser, apiFetch } from "./guard.js";

async function main() {
  const { demoPassword } = assertSafeDemoEnv();

  const stubPort = Number(process.env.DEMO_AI_STUB_PORT || 8099);
  process.env.AI_ENABLED = "true";
  process.env.AI_SERVICE_URL = `http://localhost:${stubPort}/internal/v1`;
  process.env.AI_BREAKER_FAILURES = "3";
  process.env.AI_BREAKER_COOLDOWN_MS = "3000";
  process.env.AI_SERVICE_TIMEOUT_MS = "1500";
  process.env.AUTH_RATE_LIMIT_MAX = "500";
  process.env.PAYMENT_RATE_LIMIT_MAX = "500";

  const { startAiStubServer, getStubLogs, resetStubLogs } = await import("../../ai-stub/server.js");
  let aiStub = await startAiStubServer(stubPort);

  const { app } = await import("../../src/app.js");
  const { initSocketServer } = await import("../../src/realtime/socket.js");
  const { prisma } = await import("../../src/lib/prisma.js");
  const { aiClient } = await import("../../src/modules/ai/aiClient.js");

  aiClient.resetForTest();
  resetStubLogs();

  const server = await new Promise<import("node:http").Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const io = initSocketServer(server);
  const addr = server.address();
  const apiPort = typeof addr === "object" && addr ? addr.port : 4000;
  const baseUrl = `http://localhost:${apiPort}/api/v1`;

  try {
    const sara = await loginDemoUser(baseUrl, "sara.mansour@demo.smartevent.local", demoPassword);

    // 1. Live AI stub (Arabic + English)
    console.log("\n[1/4] Calling POST /ai/chat (Arabic & English) with AI Stub UP...");
    const arRes = await apiFetch(baseUrl, "/ai/chat", {
      method: "POST",
      headers: { Authorization: `Bearer ${sara.accessToken}` },
      body: JSON.stringify({
        message: "رشح لي فعاليات تقنية مجانية أو قريبة في القاهرة",
        language: "ar",
      }),
    });
    const enRes = await apiFetch(baseUrl, "/ai/chat", {
      method: "POST",
      headers: { Authorization: `Bearer ${sara.accessToken}` },
      body: JSON.stringify({
        message: "Suggest upcoming tech conferences in Cairo",
        language: "en",
      }),
    });
    console.log(
      `Arabic chat  -> HTTP ${arRes.status} | source=${arRes.body?.data?.source} | recommendations=${arRes.body?.data?.recommendations?.length ?? 0}`
    );
    console.log(
      `English chat -> HTTP ${enRes.status} | source=${enRes.body?.data?.source} | recommendations=${enRes.body?.data?.recommendations?.length ?? 0}`
    );
    console.log(`AI Stub request counter: ${getStubLogs().total}`);
    if (arRes.body?.data?.source !== "AI" || enRes.body?.data?.source !== "AI") {
      throw new Error("Expected AI source while stub is up");
    }

    // 2. Stop AI stub -> trigger breaker + fallback
    console.log("\n[2/4] Stopping AI Stub to demonstrate circuit breaker & graceful fallback...");
    await new Promise<void>((resolve) => aiStub.server.close(() => resolve()));
    const countWhenStopped = getStubLogs().total;

    for (let i = 1; i <= 4; i++) {
      const t0 = performance.now();
      const fbRes = await apiFetch(baseUrl, "/ai/chat", {
        method: "POST",
        headers: { Authorization: `Bearer ${sara.accessToken}` },
        body: JSON.stringify({
          message: `Fallback test #${i}: upcoming events in Cairo`,
          language: "en",
        }),
      });
      const ms = Math.round(performance.now() - t0);
      console.log(
        `Attempt #${i} -> HTTP ${fbRes.status} | source=${fbRes.body?.data?.source} | latency=${ms}ms | breakerState=${aiClient.getBreakerState()}`
      );
      if (fbRes.status !== 200 || fbRes.body?.data?.source !== "FALLBACK") {
        throw new Error(
          `Expected 200 FALLBACK on attempt #${i}, got ${fbRes.status} ${fbRes.body?.data?.source}`
        );
      }
    }
    console.log(
      `AI Stub request counter unchanged while down: ${getStubLogs().total} (was ${countWhenStopped})`
    );

    // 3. Core booking + payment still work while AI is down
    console.log("\n[3/4] Verifying core booking & payment still work while AI is DOWN...");
    const evList = await apiFetch(baseUrl, "/events?limit=10&status=PUBLISHED");
    const ev = (evList.body.data as any[])[0];
    const evDetail = await apiFetch(baseUrl, `/events/${ev.id}`);
    const ttId = evDetail.body.data.ticketTypes[0].id;
    const bookRes = await apiFetch(baseUrl, "/bookings", {
      method: "POST",
      headers: { Authorization: `Bearer ${sara.accessToken}` },
      body: JSON.stringify({ eventId: ev.id, items: [{ ticketTypeId: ttId, quantity: 1 }] }),
    });
    const payRes = await apiFetch(baseUrl, `/bookings/${bookRes.body.data.id}/pay`, {
      method: "POST",
      headers: { Authorization: `Bearer ${sara.accessToken}` },
      body: JSON.stringify({ simulate: "success" }),
    });
    console.log(
      `Booking while AI down -> HTTP ${bookRes.status} | Payment -> HTTP ${payRes.status}`
    );
    if (bookRes.status !== 201 || payRes.status !== 200) {
      throw new Error("Core booking/payment failed while AI was down");
    }

    // 4. Restart AI stub on same port, wait cooldown, verify recovery
    console.log(`\n[4/4] Restarting AI Stub on port ${stubPort} and waiting 3.2s cooldown...`);
    aiStub = await startAiStubServer(stubPort);
    await new Promise((r) => setTimeout(r, 3200));

    const recRes = await apiFetch(baseUrl, "/ai/chat", {
      method: "POST",
      headers: { Authorization: `Bearer ${sara.accessToken}` },
      body: JSON.stringify({ message: "Verify AI recovery after cooldown", language: "en" }),
    });
    console.log(
      `Recovery chat -> HTTP ${recRes.status} | source=${recRes.body?.data?.source} | breakerState=${aiClient.getBreakerState()} | stubTotal=${getStubLogs().total}`
    );
    if (recRes.status !== 200 || recRes.body?.data?.source !== "AI") {
      throw new Error(`Expected AI recovery, got ${recRes.body?.data?.source}`);
    }

    console.log("\nDEMO OK");
  } finally {
    await new Promise<void>((resolve) => io.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => aiStub.server.close(() => resolve()));
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("❌ demo:ai failed:", err instanceof Error ? err.message : err);
  console.log("DEMO FAILED");
  process.exit(1);
});
