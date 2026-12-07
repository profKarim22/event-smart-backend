import fs from "node:fs";
import path from "node:path";
import { flushAndSetExitCode } from "./lib/exit.js";

const ROOT = process.cwd();
const SRC_DIR = path.resolve(ROOT, "src");
const MAX_LINES = 450;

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

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (path.relative(SRC_DIR, full).startsWith("generated")) continue;
      out.push(...walkTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out.sort();
}

function findCircularImports(files: string[]): string[][] {
  const fileSet = new Set(files);
  const graph = new Map<string, string[]>();
  const importRegex = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g;

  for (const file of files) {
    const content = fs.readFileSync(file, "utf-8");
    const deps: string[] = [];
    for (const match of content.matchAll(importRegex)) {
      const spec = match[1];
      const base = path.resolve(path.dirname(file), spec.replace(/\.js$/, ".ts"));
      if (fileSet.has(base)) {
        deps.push(base);
      }
    }
    graph.set(file, deps);
  }

  const visited = new Set<string>();
  const stack = new Set<string>();
  const stackArr: string[] = [];
  const cycles: string[][] = [];

  function dfs(node: string) {
    visited.add(node);
    stack.add(node);
    stackArr.push(node);

    for (const next of graph.get(node) ?? []) {
      if (!visited.has(next)) {
        dfs(next);
      } else if (stack.has(next)) {
        const idx = stackArr.indexOf(next);
        cycles.push(stackArr.slice(idx).map((p) => path.relative(ROOT, p)));
      }
    }

    stackArr.pop();
    stack.delete(node);
  }

  for (const file of files) {
    if (!visited.has(file)) dfs(file);
  }
  return cycles;
}

async function main() {
  console.log("==================================================");
  console.log("SmartEvent - Code Structure & Layering Verification");
  console.log("==================================================");

  const srcFiles = walkTsFiles(SRC_DIR);

  // 1. No controller imports Prisma
  const controllers = srcFiles.filter((f) => f.endsWith(".controller.ts"));
  const controllersWithPrisma = controllers.filter((f) => {
    const text = fs.readFileSync(f, "utf-8");
    return /from\s+["'][^"']*lib\/prisma\.js["']/.test(text);
  });
  assert(
    controllersWithPrisma.length === 0,
    `No controller imports Prisma (${controllers.length} checked, ${controllersWithPrisma.length} violations)`
  );

  // 2. No router imports Prisma
  const routers = srcFiles.filter((f) => f.endsWith(".router.ts"));
  const routersWithPrisma = routers.filter((f) => {
    const text = fs.readFileSync(f, "utf-8");
    return /from\s+["'][^"']*lib\/prisma\.js["']/.test(text);
  });
  assert(
    routersWithPrisma.length === 0,
    `No router imports Prisma (${routers.length} checked, ${routersWithPrisma.length} violations)`
  );

  // 3. No handwritten src file over 450 lines
  const oversized = srcFiles
    .map((f) => ({
      rel: path.relative(ROOT, f),
      lines: fs.readFileSync(f, "utf-8").split(/\r?\n/).length,
    }))
    .filter((entry) => entry.lines > MAX_LINES);
  assert(
    oversized.length === 0,
    `No handwritten src/ file exceeds ${MAX_LINES} lines (oversized: ${
      oversized.map((o) => `${o.rel}:${o.lines}`).join(", ") || "none"
    })`
  );

  // 4. Zero circular imports in handwritten src/
  const cycles = findCircularImports(srcFiles);
  assert(
    cycles.length === 0,
    `Zero circular imports in handwritten src/ (found: ${cycles.length})`
  );

  // 5. File naming convention (camelCase / dotted-camelCase, except src/scripts/db-check.ts)
  const namingRegex = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)*\.ts$/;
  const namingViolations = srcFiles
    .map((f) => path.relative(ROOT, f))
    .filter((rel) => rel !== "src/scripts/db-check.ts")
    .filter((rel) => !namingRegex.test(path.basename(rel)));
  assert(
    namingViolations.length === 0,
    `All handwritten src/ files follow camelCase naming convention (violations: ${
      namingViolations.join(", ") || "none"
    })`
  );

  console.log("\n==================================================");
  console.log(`Verification Complete: ${passed} Passed, ${failed} Failed`);
  console.log("==================================================");

  await flushAndSetExitCode(failed > 0 ? 1 : 0);
}

main().catch(async (err) => {
  console.error("FATAL in verify-structure:", err);
  await flushAndSetExitCode(1);
});

