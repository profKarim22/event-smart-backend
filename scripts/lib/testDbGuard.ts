import dotenv from "dotenv";

export interface TestDbConfig {
  testUrl: string;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

/**
 * Resolves and enforces the isolated `smartevent_test` database URL.
 * Process env always wins over `.env`. Refuses to run if the resolved
 * database name is anything other than `smartevent_test` or in production.
 */
export function resolveSafeTestDatabaseUrl(): TestDbConfig {
  if (process.env.NODE_ENV === "production") {
    console.error("❌ TEST REFUSED: Verification scripts must never run with NODE_ENV=production.");
    process.exit(1);
  }

  const explicitDbUrl = process.env.DATABASE_URL;
  if (explicitDbUrl) {
    try {
      const explicitDbName = new URL(explicitDbUrl).pathname.replace(/^\//, "");
      if (explicitDbName !== "smartevent_test") {
        console.error(
          `❌ TEST REFUSED: Explicit DATABASE_URL targets '${explicitDbName}', not 'smartevent_test'.`
        );
        process.exit(1);
      }
    } catch {
      console.error("❌ TEST REFUSED: Explicit DATABASE_URL is invalid.");
      process.exit(1);
    }
  }

  dotenv.config({ quiet: true });

  let testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl) {
    const base = process.env.DATABASE_URL;
    if (!base) {
      console.error("❌ TEST REFUSED: Neither TEST_DATABASE_URL nor DATABASE_URL is set.");
      process.exit(1);
    }
    const u = new URL(base);
    u.pathname = "/smartevent_test";
    testUrl = u.toString();
  }

  let parsed: URL;
  try {
    parsed = new URL(testUrl);
  } catch {
    console.error(`❌ TEST REFUSED: Invalid TEST_DATABASE_URL '${testUrl}'.`);
    process.exit(1);
  }

  const dbName = parsed.pathname.replace(/^\//, "");
  if (dbName !== "smartevent_test") {
    console.error(
      `❌ TEST REFUSED: Database name must be 'smartevent_test', got '${dbName}'.`
    );
    process.exit(1);
  }

  process.env.DATABASE_URL = testUrl;

  return {
    testUrl,
    host: parsed.hostname || "127.0.0.1",
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: dbName,
  };
}

