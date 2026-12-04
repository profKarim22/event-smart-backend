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

