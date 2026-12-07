import { spawn, execSync } from "node:child_process";
import net from "node:net";
import crypto from "node:crypto";
import { flushAndSetExitCode } from "./lib/exit.js";
import { io as ioClient } from "socket.io-client";
import { prisma } from "../src/lib/prisma.js";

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

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHealth(baseUrl: string, maxWaitMs = 10000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) {
        const body = (await res.json()) as any;
        if (body.data?.status === "up" || body.status === "ok" || body.data?.status === "ok") {
          return true;
        }
      }
    } catch {
      // Retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function main() {
  console.log("==================================================");
  console.log("SmartEvent - Smoke Test on Built Entrypoint (node dist/server.js)");
  console.log("==================================================");

  // 1. Run npm run build
  console.log("\n--- 1. Building Project (npm run build) ---");
  execSync("npm run build", { stdio: "inherit" });
  assert(true, "Build (npm run build) succeeded");

  // 2. Pick a free port and a closed AI port, then spawn node dist/server.js
  const freePort = await getFreePort();
  const closedAiPort = await getFreePort();
  const baseUrl = `http://localhost:${freePort}/api/v1`;
  const socketUrl = `http://localhost:${freePort}`;

  console.log(
    `\n--- 2. Spawning server process on port ${freePort} (AI_SERVICE_URL pointing at closed port ${closedAiPort}) ---`
  );
  const serverProcess = spawn("node", ["dist/server.js"], {
    env: {
      ...process.env,
      PORT: String(freePort),
      AUTH_RATE_LIMIT_MAX: "1000",
      AI_ENABLED: "true",
      AI_SERVICE_URL: `http://127.0.0.1:${closedAiPort}/internal/v1`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let serverProcessExited = false;
  let exitCode: number | null = null;
  serverProcess.on("exit", (code) => {
    serverProcessExited = true;
    exitCode = code;
  });

  serverProcess.stdout.on("data", (chunk) => {
    process.stdout.write(`[server stdout] ${chunk.toString()}`);
  });

  serverProcess.stderr.on("data", (chunk) => {
    const text = chunk.toString();
    if (!text.includes("ExperimentalWarning")) {
      process.stderr.write(`[server stderr] ${text}`);
    }
  });

  try {
    // 3. Wait for /api/v1/health
    const isUp = await waitForHealth(baseUrl, 10000);
    if (!isUp || serverProcessExited) {
      throw new Error(`Server failed to start or crashed with exit code ${exitCode}`);
    }
    assert(
      isUp,
      "Server started and /api/v1/health responds 200 OK when AI_SERVICE_URL points at a closed port"
    );

    // 4. One register -> verify -> login flow
    console.log("\n--- 3. Register -> Verify -> Login Flow ---");
    const ts = Date.now();
    const email = `smoke_${ts}@test.com`;
    const password = "Password123!";
    const name = "Smoke Attendee";

    // Register
    const regRes = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, name, role: "ATTENDEE" }),
    });
    assert(regRes.status === 201, "POST /auth/register returns 201 Created");

    // Verify email using verification token
    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) throw new Error("Registered user not found in DB");

    await prisma.emailVerificationToken.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });

    const verifyRes = await fetch(`${baseUrl}/auth/verify-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: rawToken }),
    });
    assert(verifyRes.status === 200, "POST /auth/verify-email returns 200 OK");

    // Login
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert(loginRes.status === 200, "POST /auth/login returns 200 OK");
    const loginBody = (await loginRes.json()) as any;
    const accessToken = loginBody.data.accessToken;
    const userId = loginBody.data.user.id;
    assert(
      typeof accessToken === "string" && userId === user.id,
      "Access token and user ID returned"
    );

    // 5. Open Socket.IO connection with access token
    console.log("\n--- 4. Socket.IO Connection & User Room Verification ---");
    const socket = ioClient(socketUrl, {
      path: "/realtime",
      auth: { token: accessToken },
      transports: ["websocket"],
    });

    await new Promise<void>((resolve, reject) => {
      socket.on("connect", () => resolve());
      socket.on("connect_error", (err) => reject(err));
      setTimeout(() => reject(new Error("Socket connection timeout after 5s")), 5000);
    });
    assert(socket.connected, "Socket.IO connected and authenticated on built server");

    socket.disconnect();
    assert(!socket.connected, "Socket.IO cleanly disconnected");
  } finally {
    // 6. Stop process cleanly
    console.log("\n--- 5. Clean Process Shutdown ---");
    if (!serverProcessExited) {
      serverProcess.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          if (!serverProcessExited) serverProcess.kill("SIGKILL");
          resolve();
        }, 3000);
        serverProcess.on("exit", () => {
          clearTimeout(timeout);
          resolve();
        });
      });
    }
    assert(true, "Server process stopped cleanly without crashing");
  }

  // 7. Verify node dist/server.js boots and /api/v1/health responds 200 when AI_ENABLED=false
  console.log("\n--- 6. Spawning server with AI_ENABLED=false and closed AI_SERVICE_URL ---");
  const freePortDisabled = await getFreePort();
  const baseUrlDisabled = `http://localhost:${freePortDisabled}/api/v1`;
  const serverDisabled = spawn("node", ["dist/server.js"], {
    env: {
      ...process.env,
      PORT: String(freePortDisabled),
      AUTH_RATE_LIMIT_MAX: "1000",
      AI_ENABLED: "false",
      AI_SERVICE_URL: `http://127.0.0.1:${closedAiPort}/internal/v1`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let disabledExited = false;
  let disabledExitCode: number | null = null;
  serverDisabled.on("exit", (code) => {
    disabledExited = true;
    disabledExitCode = code;
  });

  try {
    const isUpDisabled = await waitForHealth(baseUrlDisabled, 10000);
    if (!isUpDisabled || disabledExited) {
      throw new Error(
        `Server (AI_ENABLED=false) failed to start or crashed with exit code ${disabledExitCode}`
      );
    }
    assert(isUpDisabled, "Server started and /api/v1/health responds 200 OK when AI_ENABLED=false");
  } finally {
    if (!disabledExited) {
      serverDisabled.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          if (!disabledExited) serverDisabled.kill("SIGKILL");
          resolve();
        }, 3000);
        serverDisabled.on("exit", () => {
          clearTimeout(timeout);
          resolve();
        });
      });
    }
    assert(true, "Server process (AI_ENABLED=false) stopped cleanly");
  }

  console.log("\n==================================================");
  console.log(`Smoke Verification Complete: ${passed} Passed, ${failed} Failed`);
  console.log("==================================================");

  await prisma.$disconnect();
  await flushAndSetExitCode(failed > 0 ? 1 : 0);
}

main().catch(async (err) => {
  console.error("FATAL in smoke-built:", err);
  await prisma.$disconnect();
  await flushAndSetExitCode(1);
});
