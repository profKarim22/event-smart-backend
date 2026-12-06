process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || "1000";
process.env.SEARCH_RATE_LIMIT_MAX = process.env.SEARCH_RATE_LIMIT_MAX || "1000";

import fs from "node:fs";
import path from "node:path";
import type { Server } from "node:http";
import { closeHttpServer, flushAndSetExitCode } from "./lib/exit.js";
import { validate as validateOpenApi } from "@readme/openapi-parser";
import { app } from "../src/app.js";
import { SOCKET_EVENTS, SOCKET_PATH } from "../src/realtime/events.js";
import { buildOpenApiSpec } from "../src/docs/openapi.js";
import { prisma } from "../src/lib/prisma.js";
import {
  AUTH_RATE_LIMIT_MAX,
  AUTH_RATE_LIMIT_WINDOW_MS,
  CHAT_RATE_LIMIT_MAX,
  CHAT_RATE_LIMIT_WINDOW_MS,
  PAYMENT_RATE_LIMIT_MAX,
  PAYMENT_RATE_LIMIT_WINDOW_MS,
  SEARCH_RATE_LIMIT_MAX,
  SEARCH_RATE_LIMIT_WINDOW_MS,
} from "../src/common/middleware/rateLimiter.js";
import {
  CHECKIN_RATE_LIMIT_MAX,
  CHECKIN_RATE_LIMIT_WINDOW_MS,
} from "../src/modules/checkins/checkins.router.js";
import {
  BROADCAST_RATE_LIMIT_MAX,
  BROADCAST_RATE_LIMIT_WINDOW_MS,
} from "../src/modules/notifications/notifications.router.js";

let passed = 0;
let failed = 0;

function assert(condition: unknown, message: string) {
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    failed++;
  }
}

interface ExpressRouteEntry {
  method: string;
  path: string;
}

function normalizePath(raw: string): string {
  const collapsed = raw.replace(/\/+/g, "/").replace(/\/$/, "") || "/";
  return collapsed.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

function walkRouterStack(stack: any[], prefix = ""): ExpressRouteEntry[] {
  const routes: ExpressRouteEntry[] = [];
  for (const layer of stack) {
    if (layer.route) {
      const fullPath = normalizePath(`${prefix}${layer.route.path}`);
      for (const m of Object.keys(layer.route.methods)) {
        if (layer.route.methods[m]) {
          routes.push({ method: m.toUpperCase(), path: fullPath });
        }
      }
    } else if (layer.name === "router" && layer.handle?.stack) {
      const mountPath = typeof layer.__mountPath === "string" ? layer.__mountPath : "";
      routes.push(...walkRouterStack(layer.handle.stack, `${prefix}${mountPath}`));
    }
  }
  return routes;
}

let server: Server | null = null;

async function run() {
  console.log("==================================================");
  console.log("SmartEvent - OpenAPI 3.1 & Route Parity Suite");
  console.log("==================================================\n");

  const spec = buildOpenApiSpec();

  // Keep docs/openapi.json in sync
  const outPath = path.resolve(process.cwd(), "docs", "openapi.json");
  fs.writeFileSync(outPath, JSON.stringify(spec, null, 2) + "\n", "utf-8");

  // -------------------------------------------------------------------------
  // 1. OpenAPI 3.1 Schema Validation
  // -------------------------------------------------------------------------
  console.log("--- 1. OpenAPI 3.1 Validation ---");
  try {
    const validated = await validateOpenApi(structuredClone(spec) as any);
    assert(validated.valid === true, `OpenAPI 3.1 validation passed (valid=${validated.valid})`);
  } catch (err: any) {
    assert(false, `OpenAPI 3.1 validation failed: ${err?.message || err}`);
  }

  // -------------------------------------------------------------------------
  // 2. Express Router Stack vs OpenAPI Parity
  // -------------------------------------------------------------------------
  console.log("\n--- 2. Express Router Stack vs OpenAPI Parity ---");
  const rootStack = (app as any).router?.stack ?? (app as any)._router?.stack ?? [];
  const allAppRoutes = walkRouterStack(rootStack).filter((r) => r.path.startsWith("/api/v1"));

  const appKeys = new Set(allAppRoutes.map((r) => `${r.method} ${r.path}`));
  const specOps: Array<{ method: string; path: string; op: any }> = [];
  for (const [p, pathItem] of Object.entries(spec.paths)) {
    for (const m of ["get", "post", "put", "patch", "delete"] as const) {
      if ((pathItem as any)[m]) {
        specOps.push({ method: m.toUpperCase(), path: p, op: (pathItem as any)[m] });
      }
    }
  }
  const specKeys = new Set(specOps.map((o) => `${o.method} ${o.path}`));

  const missingInSpec = [...appKeys].filter((k) => !specKeys.has(k));
  const extraInSpec = [...specKeys].filter((k) => !appKeys.has(k));

  console.log(`  Enumerated Express /api/v1 routes: ${appKeys.size}`);
  console.log(`  Documented OpenAPI operations:    ${specKeys.size}`);

  assert(
    missingInSpec.length === 0,
    `Every Express route appears in OpenAPI spec (missing: ${missingInSpec.join(", ") || "none"})`
  );
  assert(
    extraInSpec.length === 0,
    `Every OpenAPI path/method exists in Express app (extra: ${extraInSpec.join(", ") || "none"})`
  );

  // -------------------------------------------------------------------------
  // 3. Permission Slug & Role Parity with prisma/seed.ts
  // -------------------------------------------------------------------------
  console.log("\n--- 3. Permission Slug & Role Parity ---");
  const seedSource = fs.readFileSync(path.resolve(process.cwd(), "prisma", "seed.ts"), "utf-8");
  const dbPermissions = await prisma.permission.findMany({ select: { slug: true } });
  const dbSlugSet = new Set(dbPermissions.map((p) => p.slug));
  const dbRoles = await prisma.role.findMany({
    include: { permissions: { include: { permission: true } } },
  });
  const rolePermMap = new Map<string, Set<string>>();
  for (const r of dbRoles) {
    rolePermMap.set(
      r.name,
      new Set(r.permissions.map((rp) => rp.permission.slug))
    );
  }

  let permFailures = 0;
  for (const item of specOps) {
    const slug = item.op["x-permission"] as string | undefined;
    const roles = (item.op["x-roles"] as string[] | undefined) ?? [];
    if (!slug) continue;
    if (!seedSource.includes(`"${slug}"`) || !dbSlugSet.has(slug)) {
      console.error(`    Missing permission slug '${slug}' for ${item.method} ${item.path}`);
      permFailures++;
    }
    for (const role of roles) {
      if (!rolePermMap.get(role)?.has(slug)) {
        console.error(`    Role ${role} lacks '${slug}' for ${item.method} ${item.path}`);
        permFailures++;
      }
    }
  }
  assert(permFailures === 0, "All documented x-permission slugs exist in prisma/seed.ts and match x-roles");

  // -------------------------------------------------------------------------
  // 4. Rate-Limit Constants Parity
  // -------------------------------------------------------------------------
  console.log("\n--- 4. Rate-Limit Constants Parity ---");
  const expectedLimits: Record<string, { max: number; windowMs: number }> = {
    "POST /api/v1/auth/register": { max: AUTH_RATE_LIMIT_MAX, windowMs: AUTH_RATE_LIMIT_WINDOW_MS },
    "POST /api/v1/auth/resend-verification": { max: AUTH_RATE_LIMIT_MAX, windowMs: AUTH_RATE_LIMIT_WINDOW_MS },
    "POST /api/v1/auth/login": { max: AUTH_RATE_LIMIT_MAX, windowMs: AUTH_RATE_LIMIT_WINDOW_MS },
    "POST /api/v1/auth/forgot-password": { max: AUTH_RATE_LIMIT_MAX, windowMs: AUTH_RATE_LIMIT_WINDOW_MS },
    "POST /api/v1/users/me/password": { max: AUTH_RATE_LIMIT_MAX, windowMs: AUTH_RATE_LIMIT_WINDOW_MS },
    "POST /api/v1/bookings/{id}/pay": { max: PAYMENT_RATE_LIMIT_MAX, windowMs: PAYMENT_RATE_LIMIT_WINDOW_MS },
    "GET /api/v1/events": { max: SEARCH_RATE_LIMIT_MAX, windowMs: SEARCH_RATE_LIMIT_WINDOW_MS },
    "POST /api/v1/ai/chat": { max: CHAT_RATE_LIMIT_MAX, windowMs: CHAT_RATE_LIMIT_WINDOW_MS },
    "POST /api/v1/checkins/verify": { max: CHECKIN_RATE_LIMIT_MAX, windowMs: CHECKIN_RATE_LIMIT_WINDOW_MS },
    "POST /api/v1/admin/notifications/broadcast": {
      max: BROADCAST_RATE_LIMIT_MAX,
      windowMs: BROADCAST_RATE_LIMIT_WINDOW_MS,
    },
  };
  let rateLimitFailures = 0;
  for (const [key, expected] of Object.entries(expectedLimits)) {
    const found = specOps.find((o) => `${o.method} ${o.path}` === key);
    const rl = found?.op["x-rate-limit"];
    if (!rl || rl.max !== expected.max || rl.windowMs !== expected.windowMs) {
      console.error(`    Rate limit mismatch for ${key}: got ${JSON.stringify(rl)} expected ${JSON.stringify(expected)}`);
      rateLimitFailures++;
    }
  }
  assert(
    rateLimitFailures === 0,
    `All ${Object.keys(expectedLimits).length} rate-limited routes match code constants`
  );

  // -------------------------------------------------------------------------
  // 5. Auth Consistency & Docs Endpoints via Live HTTP Server
  // -------------------------------------------------------------------------
  console.log("\n--- 5. Auth Consistency & Swagger Endpoints ---");
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server!.once("listening", resolve));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  const docsJsonRes = await fetch(`${base}/api/docs.json`);
  assert(docsJsonRes.status === 200, "GET /api/docs.json returns 200 in dev/test");
  const docsUiRes = await fetch(`${base}/api/docs/`);
  assert(docsUiRes.status === 200, "GET /api/docs/ Swagger UI returns 200 in dev/test");

  let authFailures = 0;
  for (const item of specOps) {
    const concretePath = item.path
      .replace(/\{type\}/g, "commercial-register")
      .replace(/\{[A-Za-z0-9_]+\}/g, "999999");

    const res = await fetch(`${base}${concretePath}`, {
      method: item.method,
      headers: { "Content-Type": "application/json" },
      ...(item.method === "POST" || item.method === "PATCH" || item.method === "PUT"
        ? { body: JSON.stringify({}) }
        : {}),
    });

    const authMode = item.op["x-auth"];
    if (authMode === "bearer" && res.status !== 401) {
      console.error(`    Expected 401 for bearer route ${item.method} ${item.path}, got ${res.status}`);
      authFailures++;
    }
    if ((authMode === "public" || authMode === "optional") && res.status === 401) {
      console.error(`    Unexpected 401 for ${authMode} route ${item.method} ${item.path}`);
      authFailures++;
    }
  }
  assert(
    authFailures === 0,
    `Auth consistency verified across all ${specOps.length} routes (bearer -> 401, public/optional -> non-401)`
  );

  // 6. Socket.IO Event Name & Payload Documentation Parity
  console.log("\n--- 6. Socket.IO Event Name Parity ---");
  const infoDesc = String((spec as any).info?.description ?? "");
  const allSocketEventsDocumented = Object.values(SOCKET_EVENTS).every((evt) =>
    infoDesc.includes(`\`${evt}\``)
  );
  const hasNoStaleSocketNames =
    !infoDesc.includes("join:event") &&
    !infoDesc.includes("leave:event") &&
    !infoDesc.includes("attendance:update");
  assert(
    allSocketEventsDocumented &&
      hasNoStaleSocketNames &&
      infoDesc.includes(`\`${SOCKET_PATH}\``) &&
      infoDesc.includes("totalCapacity") &&
      infoDesc.includes("user:<id>") &&
      infoDesc.includes("event:<id>"),
    "Documented Socket.IO event names, rooms, path, and payloads match src/realtime/events.ts constants"
  );

  console.log("\n==================================================");
  console.log(`Verification Complete: ${passed} Passed, ${failed} Failed`);
  console.log("==================================================");

  await closeHttpServer(server);
  await prisma.$disconnect();
  await flushAndSetExitCode(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error("FATAL in verify-docs:", err);
  await closeHttpServer(server);
  await prisma.$disconnect();
  await flushAndSetExitCode(1);
});
