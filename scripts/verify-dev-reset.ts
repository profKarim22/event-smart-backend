import { spawnSync } from "node:child_process";
import { flushAndSetExitCode } from "./lib/exit.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    passed++;
    console.log(`  ✅ PASS: ${message}`);
  } else {
    failed++;
    console.error(`  ❌ FAIL: ${message}`);
  }
}

function runDevReset(args: string[], envOverrides: Record<string, string | undefined>) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) {
      delete env[k];
    } else {
      env[k] = v;
    }
  }
  const res = spawnSync(process.execPath, ["--import", "tsx", "scripts/dev-reset.ts", ...args], {
    env,
    encoding: "utf-8",
  });
  return {
    status: res.status,
    output: `${res.stdout || ""}\n${res.stderr || ""}`,
  };
}

async function main() {
  console.log("==================================================");
  console.log("SmartEvent - dev:reset Guard Verification Suite");
  console.log("==================================================");

  // 1. Missing --yes flag prints dry-run plan and exits non-zero
  const noYes = runDevReset([], {
    NODE_ENV: "development",
    DATABASE_URL: "mysql://smartevent:pass@127.0.0.1:3306/smartevent",
  });
  assert(
    noYes.status !== 0 &&
      noYes.output.includes("--yes") &&
      noYes.output.includes("DROP DATABASE") &&
      noYes.output.includes("prisma migrate deploy"),
    "Missing --yes prints planned actions and exits non-zero"
  );

  // 2. Wrong database name (smartevent_test) refused even with --yes
  const wrongTestDb = runDevReset(["--yes"], {
    NODE_ENV: "development",
    DATABASE_URL: "mysql://smartevent:pass@127.0.0.1:3306/smartevent_test",
  });
  assert(
    wrongTestDb.status !== 0 && wrongTestDb.output.includes("must be exactly 'smartevent'"),
    "Wrong database name 'smartevent_test' is refused even with --yes"
  );

  // 3. Wrong database name (smartevent_demo) refused even with --yes
  const wrongDemoDb = runDevReset(["--yes"], {
    NODE_ENV: "development",
    DATABASE_URL: "mysql://smartevent:pass@127.0.0.1:3306/smartevent_demo",
  });
  assert(
    wrongDemoDb.status !== 0 && wrongDemoDb.output.includes("must be exactly 'smartevent'"),
    "Wrong database name 'smartevent_demo' is refused even with --yes"
  );

  // 4. NODE_ENV=production refused even with exact DB name and --yes
  const prodRun = runDevReset(["--yes"], {
    NODE_ENV: "production",
    DATABASE_URL: "mysql://smartevent:pass@127.0.0.1:3306/smartevent",
  });
  assert(
    prodRun.status !== 0 && prodRun.output.includes("NODE_ENV=production"),
    "NODE_ENV=production is refused even with smartevent and --yes"
  );

  // 5. Missing/empty DATABASE_URL refused
  const emptyUrl = runDevReset(["--yes"], {
    NODE_ENV: "development",
    DATABASE_URL: "",
  });
  assert(
    emptyUrl.status !== 0 && emptyUrl.output.includes("DATABASE_URL"),
    "Empty DATABASE_URL is refused"
  );

  console.log("\n==================================================");
  console.log(`Verification Complete: ${passed} Passed, ${failed} Failed`);
  console.log("==================================================");

  await flushAndSetExitCode(failed > 0 ? 1 : 0);
}

main().catch(async (err) => {
  console.error("FATAL in verify-dev-reset:", err);
  await flushAndSetExitCode(1);
});
