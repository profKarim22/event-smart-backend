import "dotenv/config";
import { assertSafeDemoEnv } from "./guard.js";

async function main() {
  const { database } = assertSafeDemoEnv();

  process.env.API_DOCS_ENABLED = "true";
  process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || "500";
  process.env.PAYMENT_RATE_LIMIT_MAX = process.env.PAYMENT_RATE_LIMIT_MAX || "500";
  process.env.AI_BREAKER_FAILURES = process.env.AI_BREAKER_FAILURES || "3";
  process.env.AI_BREAKER_COOLDOWN_MS = process.env.AI_BREAKER_COOLDOWN_MS || "4000";

  const aiPort = Number(process.env.AI_STUB_PORT || 8000);
  const apiPort = Number(process.env.PORT || 4000);
  process.env.AI_SERVICE_URL =
    process.env.AI_SERVICE_URL || `http://localhost:${aiPort}/internal/v1`;

  console.log("=================================================================");
  console.log("SmartEvent Live Demo Server (ISOLATED DEMO MODE)");
  console.log(`Target Database       : ${database}`);
  console.log(`API_DOCS_ENABLED      : ${process.env.API_DOCS_ENABLED}`);
  console.log(`AI_BREAKER_FAILURES   : ${process.env.AI_BREAKER_FAILURES}`);
  console.log(`AI_BREAKER_COOLDOWN   : ${process.env.AI_BREAKER_COOLDOWN_MS}ms`);
  console.log(
    `WARNING: AUTH_RATE_LIMIT_MAX raised to ${process.env.AUTH_RATE_LIMIT_MAX} for live demo walkthroughs (production default is 10).`
  );
  console.log("=================================================================");

  const { startAiStubServer } = await import("../../ai-stub/server.js");
  const { app } = await import("../../src/app.js");
  const { initSocketServer } = await import("../../src/realtime/socket.js");
  const { startBookingExpirySweeper } =
    await import("../../src/modules/bookings/bookings.sweeper.js");
  const { startEventLifecycleSweeper } = await import("../../src/modules/events/events.sweeper.js");
  const { startRfqExpirySweeper } = await import("../../src/modules/marketplace/rfq.sweeper.js");
  const { prisma } = await import("../../src/lib/prisma.js");

  const aiStub = await startAiStubServer(aiPort);
  console.log(`🤖 AI Stub listening on ${aiStub.url}`);

  const server = app.listen(apiPort, () => {
    console.log(`🚀 Demo API listening on http://localhost:${apiPort}/api/v1`);
    console.log(`📚 OpenAPI Docs at     http://localhost:${apiPort}/api/docs`);
    console.log("Press Ctrl+C to shut down cleanly.");
  });
  const io = initSocketServer(server);
  startBookingExpirySweeper();
  startEventLifecycleSweeper();
  startRfqExpirySweeper();

  const shutdown = async (signal: string) => {
    console.log(`\n${signal} received, shutting down demo server cleanly...`);
    io.close();
    server.closeAllConnections?.();
    aiStub.server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => aiStub.server.close(() => resolve()));
    await prisma.$disconnect();
    console.log("Demo server stopped.");
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("❌ demo:server failed:", err);
  console.log("DEMO FAILED");
  process.exit(1);
});
