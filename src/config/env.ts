import "dotenv/config";
import { z } from "zod";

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
  ADMIN_EMAIL: z.string().email().optional(),
  ADMIN_PASSWORD: z.string().min(8).optional(),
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
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("❌ Invalid environment variables:");
  for (const issue of parsed.error.issues) {
    console.error(`  - ${issue.path.join(".")}: ${issue.message}`);
  }
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;
