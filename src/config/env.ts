import "dotenv/config";
import { z } from "zod";

const KNOWN_WEAK_SECRETS = new Set([
  "change-me",
  "change-me-in-production",
  "change-me-qr-secret-in-production",
  "dev-ai-internal-key-secret",
  "replace-with-a-long-random-secret",
  "replace-with-a-long-random-qr-secret",
  "replace-with-a-long-random-ai-internal-key",
  "dev-secret-change-in-production",
  "dev-qr-secret-change-in-production",
  "<replace-with-32+-byte-secret>",
  "<replace-with-32+-byte-qr-secret>",
  "<replace-with-32+-byte-ai-internal-key>",
]);

const KNOWN_WEAK_ADMIN_PASSWORDS = new Set([
  "admin1234!",
  "adminpassword123!",
  "password123!",
  "change-me",
  "change-me-admin-pass123",
  "<replace-with-strong-admin-password>",
]);

function isKnownWeakSecret(val: string): boolean {
  const lower = val.trim().toLowerCase();
  if (KNOWN_WEAK_SECRETS.has(lower)) return true;
  if (
    lower.startsWith("change-me") ||
    lower.startsWith("replace-with-") ||
    lower.startsWith("<replace-with-") ||
    lower === "dev-ai-internal-key-secret"
  ) {
    return true;
  }
  return false;
}

export function validateProductionAdminPassword(nodeEnv: string, adminPassword?: string): void {
  if (nodeEnv !== "production") return;
  if (!adminPassword || adminPassword.trim().length === 0) {
    throw new Error("ADMIN_PASSWORD is required in production and cannot be empty");
  }
  const lower = adminPassword.trim().toLowerCase();
  if (
    KNOWN_WEAK_ADMIN_PASSWORDS.has(lower) ||
    lower.startsWith("change-me") ||
    lower.startsWith("replace-with-") ||
    lower.startsWith("<replace-with-")
  ) {
    throw new Error(
      "ADMIN_PASSWORD must not equal a known default or placeholder value in production"
    );
  }
  if (adminPassword.length < 12) {
    throw new Error("ADMIN_PASSWORD must be at least 12 characters long in production");
  }
}

const booleanPreprocess = (defaultVal: boolean) =>
  z
    .preprocess((v) => {
      if (typeof v === "boolean") return v;
      if (typeof v === "string") {
        const lower = v.trim().toLowerCase();
        if (lower === "true" || lower === "1") return true;
        if (lower === "false" || lower === "0" || lower === "") return false;
      }
      return defaultVal;
    }, z.boolean())
    .default(defaultVal);

const trustProxyPreprocess = z
  .preprocess(
    (v) => {
      if (v === undefined || v === null || v === "") return false;
      if (typeof v === "boolean" || typeof v === "number") return v;
      if (typeof v === "string") {
        const lower = v.trim().toLowerCase();
        if (lower === "true") return true;
        if (lower === "false" || lower === "0") return false;
        if (/^\d+$/.test(lower)) return Number(lower);
        return v.trim();
      }
      return false;
    },
    z.union([z.boolean(), z.number(), z.string()])
  )
  .default(false);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z
    .string()
    .min(1, "DATABASE_URL is required")
    .refine((v) => v.startsWith("mysql://"), "DATABASE_URL must start with mysql://"),
  JWT_SECRET: z.string().min(1, "JWT_SECRET is required"),
  JWT_ACCESS_EXPIRES_IN: z.string().default("15m"),
  REFRESH_TOKEN_DAYS: z.coerce.number().int().positive().default(30),
  APP_BASE_URL: z.string().url().default("http://localhost:4000"),
  FRONTEND_URL: z.string().url().optional(),
  ADMIN_EMAIL: z.string().email().optional(),
  ADMIN_PASSWORD: z.string().min(1).optional(),
  QR_SIGNING_SECRET: z.string().min(1, "QR_SIGNING_SECRET is required"),
  BOOKING_HOLD_MINUTES: z.coerce.number().int().positive().default(15),
  MAX_TICKETS_PER_BOOKING: z.coerce.number().int().positive().default(10),
  CHECKIN_OPENS_BEFORE_MINUTES: z.coerce.number().int().positive().default(120),
  AI_ENABLED: z
    .preprocess((v) => {
      if (typeof v === "boolean") return v;
      if (typeof v === "string") return v.toLowerCase() !== "false" && v !== "0";
      return true;
    }, z.boolean())
    .default(true),
  AI_SERVICE_URL: z.string().url().default("http://localhost:8000/internal/v1"),
  AI_SERVICE_API_KEY: z.string().min(1).default("dev-ai-internal-key-secret"),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(3000),
  AI_BREAKER_FAILURES: z.coerce.number().int().positive().default(5),
  AI_BREAKER_COOLDOWN_MS: z.coerce.number().int().positive().default(30000),
  AI_STUB_MODE_PASSTHROUGH: booleanPreprocess(false),
  CORS_ORIGINS: z.string().optional(),
  MAILER: z.enum(["console", "smtp"]).default("console"),
  MAILER_ALLOW_CONSOLE: booleanPreprocess(false),
  API_DOCS_ENABLED: booleanPreprocess(false),
  EXTERNAL_SEARCH_ENABLED: booleanPreprocess(false),
  EXTERNAL_SEARCH_MIN_RESULTS: z.coerce.number().int().min(1).default(3),
  EXTERNAL_SEARCH_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  TRUST_PROXY: trustProxyPreprocess,
});

export type Env = z.infer<typeof envSchema> & {
  CORS_ORIGINS: string;
  FRONTEND_URL: string;
};

export function validateEnv(rawEnv: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(rawEnv);
  const issues: string[] = [];

  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      issues.push(`${issue.path.join(".")}: ${issue.message}`);
    }
    const err: Error & { issues?: string[] } = new Error(
      `Invalid environment variables:\n  - ${issues.join("\n  - ")}`
    );
    err.issues = issues;
    throw err;
  }

  const data = parsed.data;
  const resolvedCorsOrigins =
    data.CORS_ORIGINS !== undefined
      ? data.CORS_ORIGINS
      : data.NODE_ENV === "production"
        ? ""
        : "http://localhost:5173";

  const resolvedFrontendUrl =
    data.FRONTEND_URL !== undefined
      ? data.FRONTEND_URL
      : data.NODE_ENV === "production"
        ? ""
        : "http://localhost:5173";

  const originList = resolvedCorsOrigins
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  if (originList.includes("*")) {
    issues.push("CORS_ORIGINS: wildcard '*' is not allowed when credentials are enabled");
  }

  if (data.NODE_ENV === "production") {
    const secretFields: Array<{ name: string; value: string }> = [
      { name: "JWT_SECRET", value: data.JWT_SECRET },
      { name: "QR_SIGNING_SECRET", value: data.QR_SIGNING_SECRET },
      { name: "AI_SERVICE_API_KEY", value: data.AI_SERVICE_API_KEY },
    ];

    for (const field of secretFields) {
      if (field.value.length < 32) {
        issues.push(`${field.name}: must be at least 32 characters long in production`);
      }
      if (isKnownWeakSecret(field.value)) {
        issues.push(
          `${field.name}: must not use a known default or example placeholder value in production`
        );
      }
    }

    if (data.JWT_SECRET === data.QR_SIGNING_SECRET) {
      issues.push("JWT_SECRET and QR_SIGNING_SECRET: must not be identical in production");
    }

    if (data.MAILER === "console" && !data.MAILER_ALLOW_CONSOLE) {
      issues.push(
        "MAILER: cannot use 'console' mailer in production unless MAILER_ALLOW_CONSOLE=true is explicitly set"
      );
    }

    if (!resolvedFrontendUrl) {
      issues.push("FRONTEND_URL: is required in production");
    } else if (!resolvedFrontendUrl.startsWith("https://")) {
      issues.push("FRONTEND_URL: must use https:// in production");
    }
  } else {
    if (data.ADMIN_PASSWORD !== undefined && data.ADMIN_PASSWORD.length < 8) {
      issues.push("ADMIN_PASSWORD: String must contain at least 8 character(s)");
    }
  }

  if (issues.length > 0) {
    const err: Error & { issues?: string[] } = new Error(
      `Invalid environment variables:\n  - ${issues.join("\n  - ")}`
    );
    err.issues = issues;
    throw err;
  }

  return {
    ...data,
    CORS_ORIGINS: resolvedCorsOrigins,
    FRONTEND_URL: resolvedFrontendUrl,
  };
}

let parsedEnv: Env;
try {
  parsedEnv = validateEnv(process.env);
} catch (err: unknown) {
  console.error("❌ Invalid environment variables:");
  const issues = (err as { issues?: unknown } | null)?.issues;
  if (Array.isArray(issues)) {
    for (const issue of issues) {
      console.error(`  - ${String(issue)}`);
    }
  } else {
    console.error(`  - ${err instanceof Error ? err.message : "Configuration error"}`);
  }
  process.exit(1);
}

export const env = parsedEnv;
