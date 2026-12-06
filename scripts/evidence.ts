import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { flushAndSetExitCode } from "./lib/exit.js";

function loadVerifySuitesFromPackageJson(): string[] {
  const pkgPath = path.resolve(process.cwd(), "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as {
    scripts?: Record<string, string>;
  };
  const scripts = pkg.scripts ?? {};
  const verifyAll = scripts["verify:all"];
  if (!verifyAll || typeof verifyAll !== "string") {
    throw new Error("package.json is missing scripts['verify:all']");
  }

  const parts = verifyAll
    .split("&&")
    .map((s) => s.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    throw new Error("package.json scripts['verify:all'] is empty");
  }

  const suites: string[] = [];
  for (const part of parts) {
    if (part === "npm run test:db:reset") {
      continue;
    }
    const m = part.match(/^npm\s+run\s+((?:verify|api):[A-Za-z0-9_-]+)$/);
    if (!m) {
      throw new Error(
        `Unexpected command in verify:all chain: '${part}'. Expected 'npm run verify:<name>' or 'npm run api:<name>'.`
      );
    }
    const name = m[1];
    if (!scripts[name]) {
      throw new Error(`Script '${name}' referenced in verify:all does not exist in package.json`);
    }
    suites.push(name);
  }
  return suites;
}

const SCRIPTS = loadVerifySuitesFromPackageJson();

function loadEnvSecrets(): Array<{ name: string; value: string }> {
  const envPath = path.resolve(process.cwd(), ".env");
  const parsed = fs.existsSync(envPath)
    ? dotenv.parse(fs.readFileSync(envPath, "utf-8"))
    : {};

  const secrets: Array<{ name: string; value: string }> = [];
  for (const key of ["JWT_SECRET", "QR_SIGNING_SECRET", "AI_SERVICE_API_KEY", "ADMIN_PASSWORD"]) {
    const val = parsed[key] || process.env[key];
    if (val && val.length >= 6) {
      secrets.push({ name: key, value: val });
    }
  }
  const dbUrl = parsed.DATABASE_URL || process.env.DATABASE_URL;
  if (dbUrl) {
    secrets.push({ name: "DATABASE_URL", value: dbUrl });
    try {
      const u = new URL(dbUrl);
      const pw = decodeURIComponent(u.password);
      if (pw && pw.length >= 6 && pw !== "smartevent") {
        secrets.push({ name: "DATABASE_URL.password", value: pw });
      }
    } catch {
      // ignore malformed URL
    }
  }
  return secrets;
}

function scanForSecrets(
  text: string,
  envSecrets: Array<{ name: string; value: string }>
): string[] {
  const findings: string[] = [];
  for (const s of envSecrets) {
    if (text.includes(s.value)) {
      findings.push(`Contains .env secret value for ${s.name}`);
    }
  }
  if (/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(text)) {
    findings.push("Contains JWT-like bearer token (eyJ...)");
  }
  if (/sk_(live|test)_[A-Za-z0-9]{10,}/.test(text)) {
    findings.push("Contains Stripe-like secret key");
  }
  return findings;
}

function grepLines(text: string, pattern: RegExp): string[] {
  return text
    .split(/\r?\n/)
    .map((line, idx) => ({ line, num: idx + 1 }))
    .filter(({ line }) => pattern.test(line))
    .map(({ line, num }) => `L${num}: ${line.trim()}`);
}

async function main() {
  const utcDate = new Date().toISOString().slice(0, 10);
  const outDir = path.resolve(process.cwd(), "docs", "evidence", utcDate);
  fs.mkdirSync(outDir, { recursive: true });

  const envSecrets = loadEnvSecrets();
  const counts: Array<{ script: string; pass: number; fail: number; exitCode: number }> = [];
  const rawOutputs = new Map<string, string>();
  const secretViolations: string[] = [];

  console.log("▶ Running npm run test:db:reset...");
  const resetRes = spawnSync("npm", ["run", "test:db:reset"], {
    stdio: "inherit",
    env: process.env,
  });
  if ((resetRes.status ?? 1) !== 0) {
    console.error("❌ test:db:reset failed; aborting evidence run.");
    await flushAndSetExitCode(1);
    return;
  }

  for (const script of SCRIPTS) {
    console.log(`▶ Running npm run ${script}...`);
    const res = spawnSync("npm", ["run", script], {
      encoding: "utf-8",
      maxBuffer: 25 * 1024 * 1024,
      env: process.env,
    });
    const combined = `${res.stdout ?? ""}${res.stderr ?? ""}`;
    const findings = scanForSecrets(combined, envSecrets);
    if (findings.length > 0) {
      secretViolations.push(`${script}: ${findings.join("; ")}`);
      console.error(`❌ SECRET CHECK FAILED for ${script}: ${findings.join("; ")}`);
      continue;
    }

    const fileName = `${script.replace(/:/g, "-")}.txt`;
    const filePath = path.join(outDir, fileName);
    fs.writeFileSync(filePath, combined, "utf-8");
    rawOutputs.set(script, combined);

    const passCount = Number(
      execSync(`grep -c "PASS" "${filePath}" || true`, { encoding: "utf-8" }).trim() || "0"
    );
    const failCount = Number(
      execSync(`grep -c "FAIL" "${filePath}" || true`, { encoding: "utf-8" }).trim() || "0"
    );
    counts.push({ script, pass: passCount, fail: failCount, exitCode: res.status ?? 1 });
  }

  if (secretViolations.length > 0) {
    console.error("\n❌ Refused to write evidence files containing secrets:");
    for (const v of secretViolations) console.error("  -", v);
    await flushAndSetExitCode(1);
    return;
  }

  const totalPass = counts.reduce((s, c) => s + c.pass, 0);
  const totalFail = counts.reduce((s, c) => s + c.fail, 0);

  const keyChecks: Array<{ label: string; script: string; pattern: RegExp }> = [
    {
      label: "Booking Concurrency (20 requests for 5 seats)",
      script: "verify:bookings",
      pattern: /20 simultaneous|5 succeeded|15 failed/i,
    },
    {
      label: "Double Pay Protection",
      script: "verify:bookings",
      pattern: /Second payment|double|409/i,
    },
    {
      label: "Check-in Replay (10 simultaneous scans) & p95",
      script: "verify:checkin",
      pattern: /10 simultaneous|p95/i,
    },
    {
      label: "Favorites Concurrency (10 simultaneous adds)",
      script: "verify:engagement",
      pattern: /10 simultaneous|10 concurrent/i,
    },
    {
      label: "Views Concurrency (20 simultaneous)",
      script: "verify:dashboards",
      pattern: /20 simultaneous/i,
    },
    {
      label: "Duplicate Review Protection",
      script: "verify:engagement",
      pattern: /Duplicate.*review|409/i,
    },
    {
      label: "RFQ Award Race",
      script: "verify:marketplace",
      pattern: /simultaneous|race|1 succeeded/i,
    },
    {
      label: "Circuit Breaker Timings",
      script: "verify:ai",
      pattern: /circuit breaker|cooldown|fallback/i,
    },
  ];

  const summaryLines: string[] = [
    `# SmartEvent Verification Evidence Summary (${utcDate})`,
    "",
    "## Per-Script `grep -c` Counts",
    "",
    "| Script | File | PASS (`grep -c`) | FAIL (`grep -c`) | Exit Code |",
    "| :--- | :--- | ---: | ---: | ---: |",
    ...counts.map(
      (c) =>
        `| \`${c.script}\` | \`${c.script.replace(/:/g, "-")}.txt\` | ${c.pass} | ${c.fail} | ${c.exitCode} |`
    ),
    `| **GRAND TOTAL** | *(sum check)* | **${totalPass}** | **${totalFail}** | — |`,
    "",
    "## Key Concurrency, Security & Latency Lines",
    "",
  ];

  for (const kc of keyChecks) {
    const fileName = `${kc.script.replace(/:/g, "-")}.txt`;
    const txt = rawOutputs.get(kc.script) ?? "";
    const matches = grepLines(txt, kc.pattern).slice(0, 6);
    summaryLines.push(`### ${kc.label} (\`${fileName}\`)`);
    if (matches.length === 0) {
      summaryLines.push("- *(no matching lines)*");
    } else {
      for (const m of matches) summaryLines.push(`- \`${m}\``);
    }
    summaryLines.push("");
  }

  const summaryContent = summaryLines.join("\n") + "\n";
  const summaryFindings = scanForSecrets(summaryContent, envSecrets);
  if (summaryFindings.length > 0) {
    console.error("❌ Refused to write SUMMARY.md due to secret check:", summaryFindings);
    await flushAndSetExitCode(1);
    return;
  }
  fs.writeFileSync(path.join(outDir, "SUMMARY.md"), summaryContent, "utf-8");

  console.log(`\n✅ Evidence pack written to docs/evidence/${utcDate}/`);
  console.log(`Grand Total: PASS=${totalPass}, FAIL=${totalFail}`);

  await flushAndSetExitCode(counts.some((c) => c.exitCode !== 0) || totalFail > 0 ? 1 : 0);
}

main();
