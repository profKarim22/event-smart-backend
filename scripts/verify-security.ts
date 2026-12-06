process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || "1000";

import type { Server } from "node:http";
import { closeHttpServer, flushAndSetExitCode } from "./lib/exit.js";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import {
  env,
  validateEnv,
  validateProductionAdminPassword,
} from "../src/config/env.js";
import { errorHandler } from "../src/common/middleware/errorHandler.js";
import { createAiStubApp } from "../ai-stub/server.js";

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
): Promise<{ status: number; headers: Headers; body: any }> {
  const url = `${baseUrl}${urlPath}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...((options.headers as Record<string, string>) || {}),
  };
  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body };
}

async function run() {
  console.log("==================================================");
  console.log("SmartEvent - Security & Configuration Verification Suite");
  console.log("==================================================");

  // ===========================================================================
  // SECTION 1: Production Secret & Environment Validation
  // ===========================================================================
  console.log("\n--- 1. Production Secret & Environment Validation ---");

  const validProdBase: NodeJS.ProcessEnv = {
    NODE_ENV: "production",
    PORT: "4000",
    DATABASE_URL: "mysql://smartevent:pass@127.0.0.1:3306/smartevent",
    JWT_SECRET: "prod_jwt_secret_key_with_more_than_32_characters_abc123",
    QR_SIGNING_SECRET: "prod_qr_signing_secret_with_more_than_32_chars_xyz789",
    AI_SERVICE_API_KEY: "prod_ai_internal_secret_with_more_than_32_chars_456789",
    MAILER: "smtp",
    CORS_ORIGINS: "https://smartevent.example.com",
    FRONTEND_URL: "https://smartevent.example.com",
  };

  // Valid production env succeeds
  const validParsed = validateEnv(validProdBase);
  assert(
    validParsed.NODE_ENV === "production",
    "Valid production configuration passes validateEnv"
  );

  // Short JWT_SECRET (< 32 chars)
  const shortJwtVal = "my_short_jwt_secret_value_123";
  let shortJwtErr = "";
  try {
    validateEnv({ ...validProdBase, JWT_SECRET: shortJwtVal });
  } catch (e: any) {
    shortJwtErr = e.message;
  }
  assert(
    shortJwtErr.includes("JWT_SECRET") && shortJwtErr.includes("32 characters"),
    "Production rejects JWT_SECRET shorter than 32 characters"
  );
  assert(
    !shortJwtErr.includes(shortJwtVal),
    "Error message for short JWT_SECRET never leaks the secret value"
  );

  // Short QR_SIGNING_SECRET (< 32 chars)
  const shortQrVal = "my_short_qr_secret_value_456";
  let shortQrErr = "";
  try {
    validateEnv({ ...validProdBase, QR_SIGNING_SECRET: shortQrVal });
  } catch (e: any) {
    shortQrErr = e.message;
  }
  assert(
    shortQrErr.includes("QR_SIGNING_SECRET") && shortQrErr.includes("32 characters"),
    "Production rejects QR_SIGNING_SECRET shorter than 32 characters"
  );
  assert(
    !shortQrErr.includes(shortQrVal),
    "Error message for short QR_SIGNING_SECRET never leaks the secret value"
  );

  // Short AI_SERVICE_API_KEY (< 32 chars)
  const shortAiVal = "short_ai_key_789";
  let shortAiErr = "";
  try {
    validateEnv({ ...validProdBase, AI_SERVICE_API_KEY: shortAiVal });
  } catch (e: any) {
    shortAiErr = e.message;
  }
  assert(
    shortAiErr.includes("AI_SERVICE_API_KEY") && shortAiErr.includes("32 characters"),
    "Production rejects AI_SERVICE_API_KEY shorter than 32 characters"
  );
  assert(
    !shortAiErr.includes(shortAiVal),
    "Error message for short AI_SERVICE_API_KEY never leaks the secret value"
  );

  // Default / example secrets rejected even if >= 32 chars
  const defaultPlaceholderVal = "replace-with-a-long-random-secret";
  let defaultSecretErr = "";
  try {
    validateEnv({ ...validProdBase, JWT_SECRET: defaultPlaceholderVal });
  } catch (e: any) {
    defaultSecretErr = e.message;
  }
  assert(
    defaultSecretErr.includes("JWT_SECRET") && defaultSecretErr.includes("default"),
    "Production rejects known example/default secret values"
  );
  assert(
    !defaultSecretErr.includes(defaultPlaceholderVal),
    "Error message for default secret never leaks the secret value"
  );

  // dev-ai-internal-key-secret rejected in production
  let devAiKeyErr = "";
  try {
    validateEnv({ ...validProdBase, AI_SERVICE_API_KEY: "dev-ai-internal-key-secret" });
  } catch (e: any) {
    devAiKeyErr = e.message;
  }
  assert(
    devAiKeyErr.includes("AI_SERVICE_API_KEY"),
    "Production rejects known default AI internal key"
  );
  assert(
    !devAiKeyErr.includes("dev-ai-internal-key-secret"),
    "Error message never leaks known default AI internal key value"
  );

  // Identical JWT_SECRET and QR_SIGNING_SECRET rejected in production
  const identicalSecretVal = "identical_strong_secret_value_over_32_chars_long_999";
  let identicalSecretErr = "";
  try {
    validateEnv({
      ...validProdBase,
      JWT_SECRET: identicalSecretVal,
      QR_SIGNING_SECRET: identicalSecretVal,
    });
  } catch (e: any) {
    identicalSecretErr = e.message;
  }
  assert(
    identicalSecretErr.includes("JWT_SECRET") &&
      identicalSecretErr.includes("QR_SIGNING_SECRET") &&
      identicalSecretErr.includes("identical"),
    "Production rejects identical JWT_SECRET and QR_SIGNING_SECRET"
  );
  assert(
    !identicalSecretErr.includes(identicalSecretVal),
    "Error message for identical secrets never leaks the secret value"
  );

  // MAILER=console rejected in production without MAILER_ALLOW_CONSOLE=true
  let mailerConsoleErr = "";
  try {
    validateEnv({ ...validProdBase, MAILER: "console", MAILER_ALLOW_CONSOLE: "false" });
  } catch (e: any) {
    mailerConsoleErr = e.message;
  }
  assert(
    mailerConsoleErr.includes("MAILER") && mailerConsoleErr.includes("MAILER_ALLOW_CONSOLE"),
    "Production rejects MAILER=console when MAILER_ALLOW_CONSOLE is not true"
  );

  // MAILER=console allowed in production when MAILER_ALLOW_CONSOLE=true
  const allowedConsoleEnv = validateEnv({
    ...validProdBase,
    MAILER: "console",
    MAILER_ALLOW_CONSOLE: "true",
  });
  assert(
    allowedConsoleEnv.MAILER === "console" && allowedConsoleEnv.MAILER_ALLOW_CONSOLE === true,
    "Production allows MAILER=console when MAILER_ALLOW_CONSOLE=true is explicitly set"
  );

  // FRONTEND_URL validation in production & default in development
  let missingFrontendErr = "";
  try {
    const { FRONTEND_URL: _omit, ...withoutFrontend } = validProdBase;
    validateEnv(withoutFrontend);
  } catch (e: any) {
    missingFrontendErr = e.message;
  }
  assert(
    missingFrontendErr.includes("FRONTEND_URL") && missingFrontendErr.includes("required"),
    "Production rejects missing FRONTEND_URL"
  );

  let httpFrontendErr = "";
  try {
    validateEnv({ ...validProdBase, FRONTEND_URL: "http://smartevent.example.com" });
  } catch (e: any) {
    httpFrontendErr = e.message;
  }
  assert(
    httpFrontendErr.includes("FRONTEND_URL") && httpFrontendErr.includes("https://"),
    "Production rejects non-https FRONTEND_URL"
  );

  const devDefaultFrontend = validateEnv({
    ...validProdBase,
    NODE_ENV: "development",
    FRONTEND_URL: undefined,
  });
  assert(
    devDefaultFrontend.FRONTEND_URL === "http://localhost:5173",
    "Development defaults FRONTEND_URL to http://localhost:5173"
  );

  // Spawn child process with NODE_ENV=production and weak secret -> exits non-zero without printing secret
  const childMarkerSecret = "weak_secret_marker_do_not_print";
  const childRes = spawnSync(
    process.execPath,
    ["--import", "tsx", "src/config/env.ts"],
    {
      env: {
        ...process.env,
        NODE_ENV: "production",
        JWT_SECRET: childMarkerSecret,
        QR_SIGNING_SECRET: "prod_qr_signing_secret_with_more_than_32_chars_xyz789",
        AI_SERVICE_API_KEY: "prod_ai_internal_secret_with_more_than_32_chars_456789",
        MAILER: "smtp",
      },
      encoding: "utf-8",
    }
  );
  assert(
    childRes.status !== 0,
    "Child process exits with non-zero code on invalid production secrets"
  );
  const childCombinedOut = `${childRes.stdout || ""}${childRes.stderr || ""}`;
  assert(
    !childCombinedOut.includes(childMarkerSecret),
    "Child process stderr/stdout never prints the rejected secret value"
  );

  // Production ADMIN_PASSWORD validation in seed
  let missingAdminPassErr = "";
  try {
    validateProductionAdminPassword("production", undefined);
  } catch (e: any) {
    missingAdminPassErr = e.message;
  }
  assert(
    missingAdminPassErr.includes("ADMIN_PASSWORD is required in production"),
    "Production seed refuses missing ADMIN_PASSWORD"
  );

  const shortAdminPass = "ShortPass1!";
  let shortAdminPassErr = "";
  try {
    validateProductionAdminPassword("production", shortAdminPass);
  } catch (e: any) {
    shortAdminPassErr = e.message;
  }
  assert(
    shortAdminPassErr.includes("at least 12 characters"),
    "Production seed refuses ADMIN_PASSWORD shorter than 12 characters"
  );
  assert(
    !shortAdminPassErr.includes(shortAdminPass),
    "Production seed error never prints the short ADMIN_PASSWORD"
  );

  const defaultAdminPass = "Admin1234!";
  let defaultAdminPassErr = "";
  try {
    validateProductionAdminPassword("production", defaultAdminPass);
  } catch (e: any) {
    defaultAdminPassErr = e.message;
  }
  assert(
    defaultAdminPassErr.includes("known default"),
    "Production seed refuses known default admin password"
  );
  assert(
    !defaultAdminPassErr.includes(defaultAdminPass),
    "Production seed error never prints the default ADMIN_PASSWORD"
  );

  // ===========================================================================
  // Start Ephemeral Servers for HTTP Security Tests
  // ===========================================================================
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
  (env as any).AI_SERVICE_URL = stubUrl;

  server = app.listen(0);
  await new Promise<void>((resolve) => {
    server!.on("listening", () => {
      const addr = server!.address();
      const port = typeof addr === "object" && addr ? addr.port : 4000;
      baseUrl = `http://localhost:${port}/api/v1`;
      resolve();
    });
  });

  // ===========================================================================
  // SECTION 2: CORS Allowlist & Preflight
  // ===========================================================================
  console.log("\n--- 2. CORS Allowlist & Preflight ---");

  process.env.CORS_ORIGINS = "http://localhost:5173,https://app.smartevent.com";

  // Allowed origin preflight
  const preflightAllowed = await request("/health", {
    method: "OPTIONS",
    headers: {
      Origin: "https://app.smartevent.com",
      "Access-Control-Request-Method": "GET",
    },
  });
  assert(
    preflightAllowed.headers.get("access-control-allow-origin") === "https://app.smartevent.com",
    "Allowed origin receives matching Access-Control-Allow-Origin on preflight"
  );
  assert(
    preflightAllowed.headers.get("access-control-allow-credentials") === "true",
    "Allowed origin receives Access-Control-Allow-Credentials: true"
  );

  // Allowed origin normal GET
  const getAllowed = await request("/health", {
    headers: { Origin: "http://localhost:5173" },
  });
  assert(
    getAllowed.headers.get("access-control-allow-origin") === "http://localhost:5173",
    "Allowed origin receives matching Access-Control-Allow-Origin on GET"
  );
  assert(
    getAllowed.headers.get("access-control-allow-origin") !== "*",
    "Access-Control-Allow-Origin is never wildcard '*'"
  );

  // Disallowed origin
  const getDisallowed = await request("/health", {
    headers: { Origin: "https://evil.example.com" },
  });
  assert(
    getDisallowed.headers.get("access-control-allow-origin") === null,
    "Disallowed origin receives no Access-Control-Allow-Origin header"
  );

  // No origin header
  const getNoOrigin = await request("/health");
  assert(
    getNoOrigin.status === 200 && getNoOrigin.headers.get("access-control-allow-origin") === null,
    "Request without Origin header succeeds and emits no Access-Control-Allow-Origin header"
  );

  // Wildcard '*' rejected in validateEnv
  let wildcardCorsErr = "";
  try {
    validateEnv({ ...validProdBase, CORS_ORIGINS: "*" });
  } catch (e: any) {
    wildcardCorsErr = e.message;
  }
  assert(
    wildcardCorsErr.includes("wildcard '*' is not allowed"),
    "validateEnv rejects wildcard '*' in CORS_ORIGINS"
  );

  // ===========================================================================
  // SECTION 3: 100 KB JSON Body Limit
  // ===========================================================================
  console.log("\n--- 3. 100 KB JSON Body Size Limit ---");

  // > 100 KB JSON body returns 413 in unified error format
  const largePayload = JSON.stringify({
    email: "oversized@test.com",
    password: "Password123!",
    name: "A".repeat(110 * 1024),
    role: "ATTENDEE",
  });
  const res413 = await request("/auth/register", {
    method: "POST",
    body: largePayload,
  });
  assert(res413.status === 413, "Request with JSON body > 100 KB returns HTTP 413");
  assert(
    res413.body.success === false && res413.body.error?.code === "PAYLOAD_TOO_LARGE",
    "413 response uses unified error format with code PAYLOAD_TOO_LARGE"
  );
  assert(
    typeof res413.headers.get("x-request-id") === "string" &&
      res413.body.requestId === res413.headers.get("x-request-id"),
    "413 error response includes matching X-Request-Id header and body requestId"
  );

  // <= 100 KB JSON body succeeds
  const ts = Date.now();
  const normalEmail = `sec_normal_${ts}@test.com`;
  const resUnder100kb = await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: normalEmail,
      password: "Password123!",
      name: "Normal Payload User",
      role: "ATTENDEE",
    }),
  });
  assert(resUnder100kb.status === 201, "Request with JSON body <= 100 KB succeeds (201)");

  // ===========================================================================
  // SECTION 4: Production Error Sanitization & X-Request-Id
  // ===========================================================================
  console.log("\n--- 4. Production Error Sanitization & X-Request-Id ---");

  const simulatedPrismaError = new Error(
    "Invalid `prisma.user.findUnique()` invocation:\nSELECT `id`, `email`, `password_hash` FROM `users` WHERE `email` = 'secret@test.com'"
  );
  simulatedPrismaError.name = "PrismaClientKnownRequestError";
  (simulatedPrismaError as any).code = "P2021";

  function invokeErrorHandler(err: Error, nodeEnv: string) {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = nodeEnv;
    let statusCode = 200;
    let jsonBody: any = null;
    const headersMap = new Map<string, string>();
    const mockReq: any = {
      headers: {},
      requestId: "req-test-id-12345",
    };
    const mockRes: any = {
      getHeader: (k: string) => headersMap.get(k.toLowerCase()),
      setHeader: (k: string, v: string) => headersMap.set(k.toLowerCase(), v),
      status: (c: number) => {
        statusCode = c;
        return mockRes;
      },
      json: (b: any) => {
        jsonBody = b;
        return mockRes;
      },
    };
    try {
      errorHandler(err, mockReq, mockRes, () => {});
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
    return { statusCode, headersMap, jsonBody };
  }

  const prodErrResult = invokeErrorHandler(simulatedPrismaError, "production");
  const prodBodyStr = JSON.stringify(prodErrResult.jsonBody);
  assert(prodErrResult.statusCode === 500, "Production error handler returns HTTP 500");
  assert(
    prodErrResult.jsonBody.error?.code === "INTERNAL_ERROR",
    "Production 500 error returns generic code INTERNAL_ERROR"
  );
  assert(
    !prodBodyStr.includes("prisma") &&
      !prodBodyStr.includes("Prisma") &&
      !prodBodyStr.includes("SELECT") &&
      !prodBodyStr.includes("password_hash") &&
      !prodBodyStr.includes("at "),
    "Production 500 response contains no Prisma, SQL, or stack trace text"
  );
  assert(
    prodErrResult.headersMap.get("x-request-id") === "req-test-id-12345" &&
      prodErrResult.jsonBody.requestId === "req-test-id-12345" &&
      prodErrResult.jsonBody.error?.requestId === "req-test-id-12345",
    "Production 500 response includes X-Request-Id header and requestId in error body"
  );

  const devErrResult = invokeErrorHandler(simulatedPrismaError, "development");
  assert(
    devErrResult.statusCode === 500 &&
      devErrResult.jsonBody.error?.message.includes("prisma.user.findUnique"),
    "Development error handler includes diagnostic message for debugging"
  );
  assert(
    devErrResult.headersMap.get("x-request-id") === "req-test-id-12345" &&
      devErrResult.jsonBody.requestId === "req-test-id-12345",
    "Development error response also attaches X-Request-Id header and body requestId"
  );

  // Every normal response also has X-Request-Id header
  const healthRes = await request("/health");
  assert(
    typeof healthRes.headers.get("x-request-id") === "string" &&
      healthRes.headers.get("x-request-id")!.length > 0,
    "Every HTTP response includes X-Request-Id header"
  );

  // ===========================================================================
  // SECTION 5: Log Capture & Secret Redaction Across Critical Flows
  // ===========================================================================
  console.log("\n--- 5. Log Hygiene Across Auth, KYC & AI Flows ---");

  const capturedLogs: string[] = [];
  const origStdoutWrite = process.stdout.write.bind(process.stdout);
  const origStderrWrite = process.stderr.write.bind(process.stderr);

  (process.stdout as any).write = (chunk: any, ...args: any[]) => {
    capturedLogs.push(typeof chunk === "string" ? chunk : chunk.toString());
    return origStdoutWrite(chunk, ...args);
  };
  (process.stderr as any).write = (chunk: any, ...args: any[]) => {
    capturedLogs.push(typeof chunk === "string" ? chunk : chunk.toString());
    return origStderrWrite(chunk, ...args);
  };

  const secretUserPassword = `SecPass_${ts}_UniqueSecret!`;
  const secretNewPassword = `NewSecPass_${ts}_UniqueSecret!`;
  const secretVerifyToken = crypto.randomBytes(32).toString("hex");
  const secretResetToken = crypto.randomBytes(32).toString("hex");
  let capturedAccessToken = "";
  let capturedRefreshToken = "";
  let vendorToken = "";
  let vendorUserId = 0;

  try {
    // 1. Register
    const logUserEmail = `logaudit_${ts}@test.com`;
    const regRes = await request("/auth/register", {
      method: "POST",
      body: JSON.stringify({
        email: logUserEmail,
        password: secretUserPassword,
        name: "Log Audit User",
        role: "ATTENDEE",
      }),
    });
    assert(regRes.status === 201, "Log audit user registered (201)");
    assert(
      regRes.headers.get("cache-control") === "no-store",
      "POST /auth/register sets Cache-Control: no-store"
    );

    const dbUser = await prisma.user.findUniqueOrThrow({ where: { email: logUserEmail } });

    // Insert known verification token to verify
    await prisma.emailVerificationToken.create({
      data: {
        userId: dbUser.id,
        tokenHash: crypto.createHash("sha256").update(secretVerifyToken).digest("hex"),
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });

    // 2. Verify email
    const verRes = await request("/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token: secretVerifyToken }),
    });
    assert(verRes.status === 200, "Log audit verify-email succeeded (200)");

    // 3. Login
    const loginRes = await request("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: logUserEmail, password: secretUserPassword }),
    });
    assert(loginRes.status === 200, "Log audit login succeeded (200)");
    assert(
      loginRes.headers.get("cache-control") === "no-store",
      "POST /auth/login sets Cache-Control: no-store"
    );
    capturedAccessToken = loginRes.body.data.accessToken;
    capturedRefreshToken = loginRes.body.data.refreshToken;

    // Refresh token check for Cache-Control: no-store
    const refreshRes = await request("/auth/refresh", {
      method: "POST",
      body: JSON.stringify({ refreshToken: capturedRefreshToken }),
    });
    assert(refreshRes.status === 200, "POST /auth/refresh succeeded (200)");
    assert(
      refreshRes.headers.get("cache-control") === "no-store",
      "POST /auth/refresh sets Cache-Control: no-store"
    );
    capturedAccessToken = refreshRes.body.data.accessToken;
    capturedRefreshToken = refreshRes.body.data.refreshToken;

    // 4. Forgot password
    const forgotRes = await request("/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify({ email: logUserEmail }),
    });
    assert(forgotRes.status === 200, "Log audit forgot-password succeeded (200)");

    // Also fetch the latest verification/reset tokens generated in DB to ensure raw tokens didn't leak
    await prisma.passwordResetToken.create({
      data: {
        userId: dbUser.id,
        tokenHash: crypto.createHash("sha256").update(secretResetToken).digest("hex"),
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });

    // 5. Reset password
    const resetRes = await request("/auth/reset-password", {
      method: "POST",
      body: JSON.stringify({
        token: secretResetToken,
        newPassword: secretNewPassword,
      }),
    });
    assert(resetRes.status === 200, "Log audit reset-password succeeded (200)");
    assert(
      resetRes.headers.get("cache-control") === "no-store",
      "POST /auth/reset-password sets Cache-Control: no-store"
    );

    // Re-login after password reset
    const reloginRes = await request("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: logUserEmail, password: secretNewPassword }),
    });
    capturedAccessToken = reloginRes.body.data.accessToken;
    capturedRefreshToken = reloginRes.body.data.refreshToken;

    // 6. KYC upload (Vendor)
    const venEmail = `sec_vendor_${ts}@test.com`;
    await request("/auth/register", {
      method: "POST",
      body: JSON.stringify({
        email: venEmail,
        password: secretUserPassword,
        name: "Sec Vendor",
        role: "VENDOR",
      }),
    });
    const venDb = await prisma.user.update({
      where: { email: venEmail },
      data: { status: "ACTIVE", emailVerifiedAt: new Date() },
    });
    vendorUserId = venDb.id;
    const venLogin = await request("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: venEmail, password: secretUserPassword }),
    });
    vendorToken = venLogin.body.data.accessToken;

    await request("/users/me", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${vendorToken}` },
      body: JSON.stringify({
        company_name: `Sec Vendor Co ${ts}`,
        contact_person: "Vendor Sec",
      }),
    });

    const formData = new FormData();
    const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");
    formData.append(
      "commercialRegister",
      new Blob([pdfBytes], { type: "application/pdf" }),
      "cr.pdf"
    );
    formData.append(
      "taxCard",
      new Blob([pdfBytes], { type: "application/pdf" }),
      "tax.pdf"
    );

    const kycUploadRes = await fetch(`${baseUrl}/companies/kyc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${vendorToken}` },
      body: formData,
    });
    assert(kycUploadRes.status === 200, "Vendor KYC upload succeeded (200)");

    // 7. AI chat
    const aiChatRes = await request("/ai/chat", {
      method: "POST",
      headers: { Authorization: `Bearer ${capturedAccessToken}` },
      body: JSON.stringify({ message: "Show me upcoming conferences in Cairo" }),
    });
    assert(aiChatRes.status === 200, "AI chat request succeeded (200)");
  } finally {
    process.stdout.write = origStdoutWrite;
    process.stderr.write = origStderrWrite;
  }

  // Also grab any existing QR ticket token from DB to ensure no QR tokens appear in logs
  const sampleQr = await prisma.qrTicket.findFirst();
  const sampleQrToken = sampleQr?.token || "SE_SAMPLE_QR_TOKEN_NEVER_LOGGED";

  const fullLogText = capturedLogs.join("");

  assert(
    !fullLogText.includes(secretUserPassword) && !fullLogText.includes(secretNewPassword),
    "Logs never contain user passwords"
  );
  assert(
    !fullLogText.includes(secretVerifyToken) && !fullLogText.includes(secretResetToken),
    "Logs never contain submitted verification or reset request tokens"
  );
  assert(
    /Token:\s*[0-9a-f]{32,}/i.test(fullLogText),
    "Dev/test ConsoleMailer prints verification and reset tokens for manual testing"
  );
  // Production mode ConsoleMailer (with MAILER_ALLOW_CONSOLE=true) must redact tokens
  const prodLogs: string[] = [];
  const origLog = console.log;
  const prevNodeEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = "production";
    console.log = (...args: any[]) => {
      prodLogs.push(args.map(String).join(" "));
    };
    const { ConsoleMailer } = await import("../src/lib/mailer.js");
    const prodConsoleMailer = new ConsoleMailer();
    await prodConsoleMailer.sendVerificationEmail("prod@test.com", "Prod User", secretVerifyToken);
    await prodConsoleMailer.sendPasswordResetEmail("prod@test.com", "Prod User", secretResetToken);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    console.log = origLog;
  }
  const prodLogText = prodLogs.join("\n");
  assert(
    !prodLogText.includes(secretVerifyToken) &&
      !prodLogText.includes(secretResetToken) &&
      prodLogText.includes("[REDACTED]"),
    "Production-mode ConsoleMailer (MAILER_ALLOW_CONSOLE=true) redacts verification and reset tokens"
  );
  assert(
    !fullLogText.includes(capturedRefreshToken),
    "Logs never contain refresh tokens"
  );
  assert(
    !fullLogText.includes(capturedAccessToken) && !fullLogText.includes(vendorToken),
    "Logs never contain JWT access tokens"
  );
  assert(
    !fullLogText.includes(sampleQrToken),
    "Logs never contain signed QR tokens"
  );
  assert(
    !fullLogText.includes(env.AI_SERVICE_API_KEY),
    "Logs never contain AI_SERVICE_API_KEY (X-Internal-Key)"
  );
  if (env.ADMIN_PASSWORD) {
    assert(
      !fullLogText.includes(env.ADMIN_PASSWORD),
      "Logs never contain ADMIN_PASSWORD"
    );
  }

  // ===========================================================================
  // SECTION 6: Reverse Proxy (TRUST_PROXY) & Cache-Control: no-store on KYC Stream
  // ===========================================================================
  console.log("\n--- 6. TRUST_PROXY & Cache-Control: no-store on KYC Streams ---");

  assert(
    app.get("trust proxy") === env.TRUST_PROXY,
    `Express 'trust proxy' setting matches env.TRUST_PROXY (${String(env.TRUST_PROXY)})`
  );
  const proxyTrueEnv = validateEnv({ ...validProdBase, TRUST_PROXY: "true" });
  assert(proxyTrueEnv.TRUST_PROXY === true, "validateEnv parses TRUST_PROXY=true as boolean true");
  const proxyHopsEnv = validateEnv({ ...validProdBase, TRUST_PROXY: "2" });
  assert(proxyHopsEnv.TRUST_PROXY === 2, "validateEnv parses TRUST_PROXY=2 as number 2");

  // KYC document download stream Cache-Control: no-store
  const kycStreamRes = await fetch(
    `${baseUrl}/companies/kyc/documents/commercial-register`,
    {
      headers: { Authorization: `Bearer ${vendorToken}` },
    }
  );
  assert(kycStreamRes.status === 200, "GET /companies/kyc/documents/commercial-register returns 200");
  assert(
    kycStreamRes.headers.get("cache-control") === "no-store",
    "KYC document download stream sets Cache-Control: no-store"
  );

  // Admin KYC document download stream Cache-Control: no-store
  const adminLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({
      email: env.ADMIN_EMAIL || "admin@smartevent.com",
      password: env.ADMIN_PASSWORD || "Admin1234!",
    }),
  });
  const adminToken = adminLogin.body.data.accessToken;
  const adminKycStreamRes = await fetch(
    `${baseUrl}/admin/companies/${vendorUserId}/documents/commercial-register`,
    {
      headers: { Authorization: `Bearer ${adminToken}` },
    }
  );
  assert(
    adminKycStreamRes.status === 200 &&
      adminKycStreamRes.headers.get("cache-control") === "no-store",
    "Admin KYC document stream sets Cache-Control: no-store"
  );

  // ===========================================================================
  // SECTION 7: Authenticated Password Change (POST /users/me/password)
  // ===========================================================================
  console.log("\n--- 7. Authenticated Password Change (POST /users/me/password) ---");

  // 7a. Unauthenticated -> 401
  const unauthPwRes = await request("/users/me/password", {
    method: "POST",
    body: JSON.stringify({ currentPassword: "Any12345", newPassword: "NewPassword123!" }),
  });
  assert(unauthPwRes.status === 401, "POST /users/me/password without token returns 401");

  // Register and login a fresh user for password-change tests
  const pwUserEmail = `pw_change_${ts}@test.com`;
  const initialPw = "InitialPass123!";
  const nextPw = "UpdatedPass456!";
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: pwUserEmail,
      password: initialPw,
      name: "Password Change User",
      role: "ATTENDEE",
    }),
  });
  await prisma.user.update({
    where: { email: pwUserEmail },
    data: { status: "ACTIVE", emailVerifiedAt: new Date() },
  });
  const pwLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: pwUserEmail, password: initialPw }),
  });
  const pwAccessToken = pwLogin.body.data.accessToken;
  const oldRefreshToken = pwLogin.body.data.refreshToken;

  // 7b. Wrong current password -> 401 INVALID_CREDENTIALS
  const wrongCurRes = await request("/users/me/password", {
    method: "POST",
    headers: { Authorization: `Bearer ${pwAccessToken}` },
    body: JSON.stringify({ currentPassword: "WrongPassword99!", newPassword: nextPw }),
  });
  assert(
    wrongCurRes.status === 401 && wrongCurRes.body.error?.code === "INVALID_CREDENTIALS",
    "Wrong currentPassword returns 401 INVALID_CREDENTIALS"
  );

  // 7c. Weak new password -> 400
  const weakNewRes = await request("/users/me/password", {
    method: "POST",
    headers: { Authorization: `Bearer ${pwAccessToken}` },
    body: JSON.stringify({ currentPassword: initialPw, newPassword: "weak" }),
  });
  assert(weakNewRes.status === 400, "Weak newPassword returns 400");

  // 7d. Same password -> 400
  const samePwRes = await request("/users/me/password", {
    method: "POST",
    headers: { Authorization: `Bearer ${pwAccessToken}` },
    body: JSON.stringify({ currentPassword: initialPw, newPassword: initialPw }),
  });
  assert(samePwRes.status === 400, "Same newPassword as currentPassword returns 400");

  // 7e. Success -> 200, Cache-Control: no-store, mailer called once, no password in response/logs
  const { getMailer, setMailer } = await import("../src/lib/mailer.js");
  const prevMailer = getMailer();
  let pwMailCalls = 0;
  let pwMailText = "";
  setMailer({
    async sendEmail(payload) {
      pwMailCalls++;
      pwMailText = payload.text;
    },
    async sendVerificationEmail() {},
    async sendPasswordResetEmail() {},
  });

  const pwCapturedLogs: string[] = [];
  const origOut = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: any, ...rest: any[]) => {
    pwCapturedLogs.push(String(chunk));
    return origOut(chunk, ...rest);
  }) as any;

  let changePwRes: any;
  try {
    changePwRes = await fetch(`${baseUrl}/users/me/password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${pwAccessToken}`,
      },
      body: JSON.stringify({ currentPassword: initialPw, newPassword: nextPw }),
    });
  } finally {
    process.stdout.write = origOut;
    setMailer(prevMailer);
  }
  const changePwBody = await changePwRes.json();
  const changePwRaw = JSON.stringify(changePwBody);
  const pwLogStr = pwCapturedLogs.join("");

  assert(
    changePwRes.status === 200 && changePwRes.headers.get("cache-control") === "no-store",
    "POST /users/me/password succeeds and sets Cache-Control: no-store"
  );
  assert(
    pwMailCalls === 1 && !pwMailText.includes(initialPw) && !pwMailText.includes(nextPw),
    "Password changed email sent once without including passwords"
  );
  assert(
    !changePwRaw.includes(initialPw) &&
      !changePwRaw.includes(nextPw) &&
      !pwLogStr.includes(initialPw) &&
      !pwLogStr.includes(nextPw),
    "Response and logs contain neither old nor new password"
  );

  // 7f. Old password cannot log in; new password can
  const oldLoginRes = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: pwUserEmail, password: initialPw }),
  });
  assert(oldLoginRes.status === 401, "Old password cannot log in after password change");

  const newLoginRes = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: pwUserEmail, password: nextPw }),
  });
  assert(newLoginRes.status === 200, "New password logs in successfully");

  // 7g. Returned refresh token works; old refresh token rejected
  const newRefreshRes = await request("/auth/refresh", {
    method: "POST",
    body: JSON.stringify({ refreshToken: changePwBody.data.refreshToken }),
  });
  assert(newRefreshRes.status === 200, "Returned refresh token from password change works");

  const oldRefreshRes = await request("/auth/refresh", {
    method: "POST",
    body: JSON.stringify({ refreshToken: oldRefreshToken }),
  });
  assert(oldRefreshRes.status === 401, "Old refresh token rejected after password change");

  // 7h. Rate limit 429
  process.env.AUTH_RATE_LIMIT_MAX = "1";
  const rlHit = await request("/users/me/password", {
    method: "POST",
    headers: { Authorization: `Bearer ${pwAccessToken}` },
    body: JSON.stringify({ currentPassword: "bad", newPassword: nextPw }),
  });
  process.env.AUTH_RATE_LIMIT_MAX = "1000";
  assert(
    rlHit.status === 429 && rlHit.body.error?.code === "RATE_LIMIT_EXCEEDED",
    "POST /users/me/password enforces authRateLimiter (429 RATE_LIMIT_EXCEEDED)"
  );

  // ===========================================================================
  // SECTION 8: Resend Verification Email (POST /auth/resend-verification)
  // ===========================================================================
  console.log("\n--- 8. Resend Verification Email (POST /auth/resend-verification) ---");

  const resendPendingEmail = `pending_resend_${ts}@test.com`;
  const sentVerifyCalls: Array<{ to: string; token: string }> = [];
  const origMailer8 = getMailer();

  setMailer({
    async sendEmail() {},
    async sendVerificationEmail(to, _name, token) {
      sentVerifyCalls.push({ to, token });
    },
    async sendPasswordResetEmail() {},
  });

  try {
    // 8a. Register pending user (captures initial token)
    const regPending = await request("/auth/register", {
      method: "POST",
      body: JSON.stringify({
        email: resendPendingEmail,
        password: "Password123!",
        name: "Pending Resend User",
        role: "ATTENDEE",
      }),
    });
    assert(regPending.status === 201, "Pending user registered for resend-verification test");
    // Give fire-and-forget register mailer a tick to record initial token
    await new Promise((r) => setTimeout(r, 50));
    const initialToken = sentVerifyCalls.find((c) => c.to === resendPendingEmail)?.token;
    assert(Boolean(initialToken), "Initial verification token captured on registration");

    // 8b. Backdate initial token by 120s so it is outside the 60s cooldown, then resend
    const pendingUserRow = await prisma.user.findUniqueOrThrow({
      where: { email: resendPendingEmail },
      select: { id: true },
    });
    await prisma.emailVerificationToken.updateMany({
      where: { userId: pendingUserRow.id },
      data: { createdAt: new Date(Date.now() - 120_000) },
    });

    const countBeforeResend = sentVerifyCalls.length;
    const resendRes1 = await fetch(`${baseUrl}/auth/resend-verification`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: resendPendingEmail }),
    });
    const resendBody1 = await resendRes1.json();
    assert(
      resendRes1.status === 200 && resendRes1.headers.get("cache-control") === "no-store",
      "POST /auth/resend-verification returns 200 with Cache-Control: no-store"
    );
    assert(
      sentVerifyCalls.length === countBeforeResend + 1,
      "Pending user outside 60s cooldown receives a new verification email"
    );
    const secondToken = sentVerifyCalls[sentVerifyCalls.length - 1]?.token;
    assert(
      Boolean(secondToken) && secondToken !== initialToken,
      "Resend generates a fresh token distinct from the initial token"
    );

    // 8c. Immediate second call within 60s cooldown -> same 200 payload, 0 new emails
    const countBeforeCooldown = sentVerifyCalls.length;
    const resendCooldown = await request("/auth/resend-verification", {
      method: "POST",
      body: JSON.stringify({ email: resendPendingEmail }),
    });
    assert(
      resendCooldown.status === 200 &&
        JSON.stringify(resendCooldown.body) === JSON.stringify(resendBody1) &&
        sentVerifyCalls.length === countBeforeCooldown,
      "Resend within 60s cooldown returns identical 200 payload without sending email"
    );

    // 8d. Unknown email & already-ACTIVE email -> deep-equal 200 payload, 0 emails
    const unknownResend = await request("/auth/resend-verification", {
      method: "POST",
      body: JSON.stringify({ email: `unknown_resend_${ts}@test.com` }),
    });
    const activeResend = await request("/auth/resend-verification", {
      method: "POST",
      body: JSON.stringify({ email: pwUserEmail }),
    });
    assert(
      unknownResend.status === 200 &&
        activeResend.status === 200 &&
        JSON.stringify(unknownResend.body) === JSON.stringify(resendBody1) &&
        JSON.stringify(activeResend.body) === JSON.stringify(resendBody1) &&
        sentVerifyCalls.length === countBeforeCooldown,
      "Unknown and already-ACTIVE emails return deep-equal 200 payload with 0 emails sent"
    );

    const { isDeepStrictEqual } = await import("node:util");
    assert(
      isDeepStrictEqual(unknownResend.body, activeResend.body) &&
        isDeepStrictEqual(activeResend.body, resendBody1) &&
        isDeepStrictEqual(resendBody1, resendCooldown.body),
      "All 4 resend-verification cases (unknown, active, pending outside cooldown, pending inside cooldown) return deep-equal response bodies"
    );

    // 8e. Old token is invalidated; new token verifies account
    const oldVerify = await request("/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token: initialToken }),
    });
    assert(
      oldVerify.status === 400 && oldVerify.body.error?.code === "INVALID_TOKEN",
      "Old verification token stops working after resend"
    );
    const newVerify = await request("/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token: secondToken }),
    });
    assert(newVerify.status === 200, "New verification token from resend verifies the account");

    // 8f. Throwing mailer still returns 200
    const throwEmail = `pending_throw_${ts}@test.com`;
    await request("/auth/register", {
      method: "POST",
      body: JSON.stringify({
        email: throwEmail,
        password: "Password123!",
        name: "Throw Mailer User",
        role: "ATTENDEE",
      }),
    });
    const throwUser = await prisma.user.findUniqueOrThrow({
      where: { email: throwEmail },
      select: { id: true },
    });
    await prisma.emailVerificationToken.updateMany({
      where: { userId: throwUser.id },
      data: { createdAt: new Date(Date.now() - 120_000) },
    });
    setMailer({
      async sendEmail() {
        throw new Error("Simulated SMTP failure");
      },
      async sendVerificationEmail() {
        throw new Error("Simulated SMTP failure");
      },
      async sendPasswordResetEmail() {
        throw new Error("Simulated SMTP failure");
      },
    });
    const throwRes = await request("/auth/resend-verification", {
      method: "POST",
      body: JSON.stringify({ email: throwEmail }),
    });
    assert(
      throwRes.status === 200 &&
        JSON.stringify(throwRes.body) === JSON.stringify(resendBody1),
      "Throwing mailer still returns 200 on POST /auth/resend-verification"
    );

    // 8g. Per-email hourly rate limit (5/hour default, tested via override)
    const prevEmailLimit = process.env.RESEND_VERIFICATION_EMAIL_LIMIT_MAX;
    process.env.RESEND_VERIFICATION_EMAIL_LIMIT_MAX = "2";
    const rlEmail = `rl_resend_${ts}@test.com`;
    const r1 = await request("/auth/resend-verification", {
      method: "POST",
      body: JSON.stringify({ email: rlEmail }),
    });
    const r2 = await request("/auth/resend-verification", {
      method: "POST",
      body: JSON.stringify({ email: rlEmail }),
    });
    const r3 = await request("/auth/resend-verification", {
      method: "POST",
      body: JSON.stringify({ email: rlEmail }),
    });
    if (prevEmailLimit === undefined) {
      delete process.env.RESEND_VERIFICATION_EMAIL_LIMIT_MAX;
    } else {
      process.env.RESEND_VERIFICATION_EMAIL_LIMIT_MAX = prevEmailLimit;
    }
    assert(
      r1.status === 200 &&
        r2.status === 200 &&
        r3.status === 429 &&
        r3.body.error?.code === "RATE_LIMIT_EXCEEDED",
      "POST /auth/resend-verification enforces per-email rate limit (429 RATE_LIMIT_EXCEEDED)"
    );
  } finally {
    setMailer(origMailer8);
  }

  console.log("\n==================================================");
  console.log(`Verification Complete: ${passed} Passed, ${failed} Failed`);
  console.log("==================================================");

  await closeHttpServer(server);
  await closeHttpServer(stubServer);
  await prisma.$disconnect();
  await flushAndSetExitCode(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error("FATAL in verify-security:", err);
  await closeHttpServer(server);
  await closeHttpServer(stubServer);
  await prisma.$disconnect();
  await flushAndSetExitCode(1);
});

