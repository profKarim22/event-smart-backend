import dotenv from "dotenv";

dotenv.config({ quiet: true });

export interface DemoEnvConfig {
  demoUrl: string;
  demoPassword: string;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

/**
 * Safety guard for all demo scripts:
 * - Refuses when NODE_ENV === "production"
 * - Refuses unless the target database name in DEMO_DATABASE_URL is strictly "smartevent_demo"
 * - Sets process.env.DATABASE_URL to demoUrl so Prisma/app connect only to smartevent_demo
 */
export function assertSafeDemoEnv(): DemoEnvConfig {
  if (process.env.NODE_ENV === "production") {
    console.error("❌ REFUSED: Demo scripts cannot run when NODE_ENV=production.");
    process.exit(1);
  }

  const demoUrl =
    process.env.DEMO_DATABASE_URL ||
    "mysql://smartevent:smartevent@localhost:3306/smartevent_demo";
  const demoPassword = process.env.DEMO_PASSWORD || "Demo12345!";

  let parsed: URL;
  try {
    parsed = new URL(demoUrl);
  } catch {
    console.error(`❌ REFUSED: Invalid DEMO_DATABASE_URL: ${demoUrl}`);
    process.exit(1);
  }

  const dbName = parsed.pathname.replace(/^\//, "");
  if (dbName !== "smartevent_demo") {
    console.error(
      `❌ REFUSED: Demo scripts must target database 'smartevent_demo' only (got '${dbName}'). Never target 'smartevent'.`
    );
    process.exit(1);
  }

  process.env.DATABASE_URL = demoUrl;

  return {
    demoUrl,
    demoPassword,
    host: parsed.hostname || "127.0.0.1",
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: dbName,
  };
}

/**
 * Deterministic PRNG (Mulberry32) for repeatable demo data.
 */
export function createRng(seed = 20261204) {
  let state = seed >>> 0;
  return function next(): number {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export async function apiFetch(
  baseUrl: string,
  path: string,
  options: RequestInit = {}
): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers as Record<string, string> | undefined),
    },
  });
  const text = await res.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

export async function loginDemoUser(
  baseUrl: string,
  email: string,
  password: string
): Promise<{ accessToken: string; user: { id: number; email: string; role: string } }> {
  const res = await apiFetch(baseUrl, "/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  if (res.status !== 200 || !res.body?.data?.accessToken) {
    throw new Error(`Login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data;
}

export interface DemoServerHandle {
  origin: string;
  baseUrl: string;
  external: boolean;
  close: () => Promise<void>;
}

/**
 * Reuse an already-running demo:server on http://localhost:4000 if healthy,
 * or boot an ephemeral in-process API + Socket.IO server against smartevent_demo.
 */
export async function ensureDemoServer(port = 4000): Promise<DemoServerHandle> {
  const targetOrigin = process.env.DEMO_API_ORIGIN || `http://localhost:${port}`;
  try {
    const res = await fetch(`${targetOrigin}/api/v1/health`);
    if (res.ok) {
      return {
        origin: targetOrigin,
        baseUrl: `${targetOrigin}/api/v1`,
        external: true,
        close: async () => {},
      };
    }
  } catch {
    // Not running externally — start ephemeral in-process server
  }

  process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || "500";
  process.env.PAYMENT_RATE_LIMIT_MAX = process.env.PAYMENT_RATE_LIMIT_MAX || "500";

  const { app } = await import("../../src/app.js");
  const { initSocketServer } = await import("../../src/realtime/socket.js");
  const { prisma } = await import("../../src/lib/prisma.js");

  const server = await new Promise<import("node:http").Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const io = initSocketServer(server);
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const origin = `http://localhost:${actualPort}`;

  return {
    origin,
    baseUrl: `${origin}/api/v1`,
    external: false,
    close: async () => {
      await new Promise<void>((resolve) => io.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await prisma.$disconnect();
    },
  };
}


