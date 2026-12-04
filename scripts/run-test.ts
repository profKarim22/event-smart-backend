import { spawnSync } from "node:child_process";
import path from "node:path";
import { resolveSafeTestDatabaseUrl } from "./lib/testDbGuard.js";

const [, , targetScript, ...restArgs] = process.argv;

if (!targetScript) {
  console.error("Usage: tsx scripts/run-test.ts <script-path> [args...]");
  process.exit(1);
}

const { testUrl } = resolveSafeTestDatabaseUrl();
const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");

const res = spawnSync(tsxBin, [targetScript, ...restArgs], {
  stdio: "inherit",
  env: { ...process.env, DATABASE_URL: testUrl },
});

process.exit(res.status ?? 1);

