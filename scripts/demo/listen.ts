import "dotenv/config";
import { io as ioClient } from "socket.io-client";
import { assertSafeDemoEnv, ensureDemoServer, loginDemoUser } from "./guard.js";

async function main() {
  const { demoPassword } = assertSafeDemoEnv();
  const args = process.argv.slice(2);
  let email = "sara.mansour@demo.smartevent.local";
  let timeoutMs = Number(process.env.DEMO_LISTEN_TIMEOUT_MS || 0);

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--timeout" && args[i + 1]) {
      timeoutMs = Number(args[++i]);
    } else if (!args[i].startsWith("-")) {
      email = args[i];
    }
  }

  const srv = await ensureDemoServer(4000);
  const auth = await loginDemoUser(srv.baseUrl, email, demoPassword);

  const socket = ioClient(srv.origin, {
    path: "/realtime",
    transports: ["websocket"],
    auth: { token: auth.accessToken },
  });

  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Socket connection timeout")), 5000);
    socket.on("connect", () => {
      clearTimeout(t);
      console.log(
        `📡 Listening for realtime notifications on ${srv.origin}/realtime as ${email} (userId=${auth.user.id})...`
      );
      resolve();
    });
    socket.on("connect_error", (err) => {
      clearTimeout(t);
      reject(err);
    });
  });

  socket.on("notification", (payload) => {
    console.log(`[${new Date().toISOString()}] 🔔 notification:`, JSON.stringify(payload));
  });

  const cleanup = async () => {
    socket.disconnect();
    await srv.close();
  };

  if (timeoutMs > 0) {
    await new Promise((r) => setTimeout(r, timeoutMs));
    await cleanup();
    console.log("DEMO OK");
    return;
  }

  await new Promise<void>((resolve) => {
    const stop = async () => {
      console.log("\nStopping listener...");
      await cleanup();
      resolve();
    };
    process.once("SIGINT", () => void stop());
    process.once("SIGTERM", () => void stop());
  });
}

main().catch((err) => {
  console.error("❌ demo:listen failed:", err instanceof Error ? err.message : err);
  console.log("DEMO FAILED");
  process.exit(1);
});
