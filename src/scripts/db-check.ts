/**
 * Connectivity check: verifies the app can reach MySQL through the Prisma driver adapter.
 * Usage: npm run db:check
 */
import { prisma } from "../lib/prisma.js";

try {
  const rows = await prisma.$queryRaw<{ version: string; db: string | null }[]>`
    SELECT VERSION() AS version, DATABASE() AS db
  `;
  console.log("✅ Database connection OK:", rows[0]);
} catch (err) {
  console.error("❌ Database connection failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
