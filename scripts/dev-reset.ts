import "dotenv/config";
import { execFileSync } from "node:child_process";
import mariadb from "mariadb";

const ALLOWED_DEV_DB = "smartevent";

function failGuard(message: string): never {
  console.error(`❌ dev:reset refused: ${message}`);
  process.exit(1);
}

async function main() {
  const nodeEnv = (process.env.NODE_ENV ?? "development").trim().toLowerCase();
  if (nodeEnv === "production") {
    failGuard("Refusing to run when NODE_ENV=production.");
  }

  const rawUrl = process.env.DATABASE_URL?.trim();
  if (!rawUrl) {
    failGuard("DATABASE_URL is not set.");
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    failGuard("DATABASE_URL is not a valid URL.");
  }

  const dbName = parsed.pathname.replace(/^\//, "");
  if (dbName !== ALLOWED_DEV_DB) {
    failGuard(
      `Target database must be exactly '${ALLOWED_DEV_DB}' (got '${dbName || "(empty)"}').`
    );
  }

  const hasYesFlag = process.argv.slice(2).includes("--yes");
  if (!hasYesFlag) {
    console.error("⚠️  dev:reset requires the explicit --yes flag to proceed.");
    console.error("If run with --yes, this command will:");
    console.error(`  1. DROP DATABASE IF EXISTS \`${ALLOWED_DEV_DB}\``);
    console.error(
      `  2. CREATE DATABASE \`${ALLOWED_DEV_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    console.error("  3. Run `npx prisma migrate deploy` against smartevent");
    console.error(
      "  4. Run `npx prisma db seed` (roles, permissions, admin from env, event categories, venues, service taxonomy)"
    );
    console.error("\nRe-run with: npm run dev:reset -- --yes");
    process.exit(1);
  }

  const host = parsed.hostname || "localhost";
  const port = parsed.port ? Number(parsed.port) : 3306;
  const user = decodeURIComponent(parsed.username);
  const password = decodeURIComponent(parsed.password);

  console.log(`🔄 Resetting development database '${ALLOWED_DEV_DB}'...`);
  const conn = await mariadb.createConnection({ host, port, user, password });
  try {
    await conn.query(`DROP DATABASE IF EXISTS \`${ALLOWED_DEV_DB}\``);
    await conn.query(
      `CREATE DATABASE \`${ALLOWED_DEV_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await conn.end();
  }

  const childEnv = { ...process.env, DATABASE_URL: rawUrl };
  execFileSync("npx", ["prisma", "migrate", "deploy"], {
    stdio: "inherit",
    env: childEnv,
  });
  execFileSync("npx", ["prisma", "db", "seed"], {
    stdio: "inherit",
    env: childEnv,
  });

  console.log(`✅ Development database '${ALLOWED_DEV_DB}' reset, migrated, and seeded.`);
}

main().catch((err) => {
  console.error("❌ dev:reset failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
