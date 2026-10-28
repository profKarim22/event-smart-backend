import { env } from "./config/env.js";
import { app } from "./app.js";
import { startBookingExpirySweeper } from "./modules/bookings/bookings.sweeper.js";
import { startEventLifecycleSweeper } from "./modules/events/events.sweeper.js";
import { startRfqExpirySweeper } from "./modules/marketplace/rfq.sweeper.js";
import { initSocketServer } from "./realtime/socket.js";

const server = app.listen(env.PORT, () => {
  console.log(`🚀 SmartEvent API listening on http://localhost:${env.PORT}/api/v1`);
  initSocketServer(server);
  startBookingExpirySweeper();
  startEventLifecycleSweeper();
  startRfqExpirySweeper();
});

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    console.error(`❌ Port ${env.PORT} is already in use.`);
  } else {
    console.error(err);
  }
  process.exit(1);
});

const shutdown = (signal: string) => {
  console.log(`${signal} received, shutting down...`);
  server.close(() => process.exit(0));
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
