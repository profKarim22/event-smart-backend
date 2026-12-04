import { execFileSync } from "node:child_process";
import mariadb from "mariadb";
import { resolveSafeTestDatabaseUrl } from "./lib/testDbGuard.js";

async function main() {
  const { testUrl, host, port, user, password, database } = resolveSafeTestDatabaseUrl();

  console.log(`🔄 Resetting isolated test database '${database}'...`);
  const conn = await mariadb.createConnection({ host, port, user, password });
  try {
    await conn.query(`DROP DATABASE IF EXISTS \`${database}\``);
    await conn.query(
      `CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await conn.end();
  }

  const childEnv = { ...process.env, DATABASE_URL: testUrl };
  execFileSync("npx", ["prisma", "migrate", "deploy"], {
    stdio: "inherit",
    env: childEnv,
  });
  execFileSync("npx", ["prisma", "db", "seed"], {
    stdio: "inherit",
    env: childEnv,
  });

  console.log(`✅ Test database '${database}' reset, migrated, and seeded.`);
}

main().catch((err) => {
  console.error("❌ test:db:reset failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});

