import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const docsToScan = ["docs/defense-notes.md", "README.md", "docs/perf-results.md"];

let checkedCitations = 0;
let failures = 0;

// Match citations like: docs/evidence/2026-12-02/verify-bookings.txt:L1128-L1131 or docs/perf-results.md:L97
const citationRegex = /(docs\/[A-Za-z0-9_./-]+\.(?:txt|md)):L(\d+)(?:-L(\d+))?/g;

const fileCache = new Map<string, string[]>();
function getLines(relPath: string): string[] | null {
  if (fileCache.has(relPath)) return fileCache.get(relPath)!;
  const full = path.resolve(root, relPath);
  if (!fs.existsSync(full)) return null;
  const lines = fs.readFileSync(full, "utf-8").split(/\r?\n/);
  fileCache.set(relPath, lines);
  return lines;
}

for (const docRel of docsToScan) {
  const fullDoc = path.resolve(root, docRel);
  if (!fs.existsSync(fullDoc)) {
    console.error(`❌ Missing doc file: ${docRel}`);
    failures++;
    continue;
  }
  const docLines = fs.readFileSync(fullDoc, "utf-8").split(/\r?\n/);
  for (let i = 0; i < docLines.length; i++) {
    const lineText = docLines[i];
    let prevEnd = 0;
    for (const match of lineText.matchAll(citationRegex)) {
      checkedCitations++;
      const targetRel = match[1];
      const startLine = Number(match[2]);
      const endLine = match[3] ? Number(match[3]) : startLine;
      const clauseText = lineText.slice(prevEnd, match.index ?? lineText.length);
      prevEnd = (match.index ?? 0) + match[0].length;

      const targetLines = getLines(targetRel);
      if (!targetLines) {
        console.error(`❌ ${docRel}:L${i + 1}: Cited file does not exist: ${targetRel}`);
        failures++;
        continue;
      }
      if (startLine < 1 || endLine > targetLines.length || endLine < startLine) {
        console.error(
          `❌ ${docRel}:L${i + 1}: Line range L${startLine}-L${endLine} out of bounds for ${targetRel} (1..${targetLines.length})`
        );
        failures++;
        continue;
      }

      const sliceText = targetLines.slice(startLine - 1, endLine).join("\n");

      const cleanedClause = clauseText
        .replace(/`docs\/[^`]+`/g, "")
        .replace(/\[[^\]]+\]\([^)]+\)/g, "");

      const msTokens = cleanedClause.match(/\b\d+\.\d+\s*ms\b/g) ?? [];
      for (const msTok of msTokens) {
        const numOnly = msTok.replace(/\s*ms$/, "");
        if (!sliceText.includes(numOnly)) {
          console.error(
            `❌ ${docRel}:L${i + 1}: Cited ${targetRel}:L${startLine}-L${endLine} does not contain '${numOnly}'`
          );
          failures++;
        }
      }

      const passMatch = cleanedClause.match(/(\d+)\s+Passed,\s+(\d+)\s+Failed/);
      if (passMatch) {
        const expected = `${passMatch[1]} Passed, ${passMatch[2]} Failed`;
        if (!sliceText.includes(expected)) {
          console.error(
            `❌ ${docRel}:L${i + 1}: Cited ${targetRel}:L${startLine}-L${endLine} does not contain '${expected}'`
          );
          failures++;
        }
      }
    }
  }
}

// Check latest SUMMARY.md sum check & quoted totals in docs
const evidenceDir = path.resolve(root, "docs", "evidence");
if (fs.existsSync(evidenceDir)) {
  const dates = fs
    .readdirSync(evidenceDir)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  if (dates.length > 0) {
    const latest = dates[dates.length - 1];
    const summaryPath = path.join(evidenceDir, latest, "SUMMARY.md");
    if (!fs.existsSync(summaryPath)) {
      console.error(`❌ Missing SUMMARY.md in docs/evidence/${latest}/`);
      failures++;
    } else {
      const summaryLines = fs.readFileSync(summaryPath, "utf-8").split(/\r?\n/);
      let sumPass = 0;
      let sumFail = 0;
      let suiteCount = 0;
      let grandPass: number | null = null;
      let grandFail: number | null = null;
      for (const l of summaryLines) {
        const rowMatch = l.match(
          /^\|\s*`(?:verify|api):[^`]+`\s*\|\s*`[^`]+`\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|/
        );
        if (rowMatch) {
          suiteCount++;
          sumPass += Number(rowMatch[1]);
          sumFail += Number(rowMatch[2]);
        }
        const grandMatch = l.match(
          /^\|\s*\*\*GRAND TOTAL\*\*\s*\|[^|]+\|\s*\*\*(\d+)\*\*\s*\|\s*\*\*(\d+)\*\*\s*\|/
        );
        if (grandMatch) {
          grandPass = Number(grandMatch[1]);
          grandFail = Number(grandMatch[2]);
        }
      }
      if (
        grandPass === null ||
        grandFail === null ||
        grandPass !== sumPass ||
        grandFail !== sumFail
      ) {
        console.error(
          `❌ SUMMARY.md sum mismatch: rows=(${sumPass} PASS, ${sumFail} FAIL) vs GRAND TOTAL=(${grandPass}, ${grandFail})`
        );
        failures++;
      } else {
        console.log(
          `✅ SUMMARY.md sum check OK: PASS=${sumPass}, FAIL=${sumFail} (${suiteCount} suites)`
        );
      }

      // Verify any quoted grand totals or suite counts in docs match latest SUMMARY.md
      const docsWithTotals = [...docsToScan, "docs/traceability.md"];
      for (const docRel of docsWithTotals) {
        const fullDoc = path.resolve(root, docRel);
        if (!fs.existsSync(fullDoc)) continue;
        const lines = fs.readFileSync(fullDoc, "utf-8").split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          for (const m of line.matchAll(
            /(?:all\s+(\d+)\s+(?:verification\s+suites|`?verify:\*`?)|\*\*(\d+)\*\*\s+سكريبتاً)/gi
          )) {
            const quotedSuites = Number(m[1] ?? m[2]);
            if (quotedSuites !== suiteCount) {
              console.error(
                `❌ ${docRel}:L${i + 1}: Quoted suite count ${quotedSuites} differs from latest SUMMARY.md (${suiteCount} suites)`
              );
              failures++;
            }
          }
          for (const m of line.matchAll(
            /(?:Grand Total:\s*PASS=(\d+),\s*FAIL=(\d+)|\*\*(\d+)\s+PASS,\s*(\d+)\s+FAIL\*\*)/gi
          )) {
            const qp = Number(m[1] ?? m[3]);
            const qf = Number(m[2] ?? m[4]);
            if (grandPass !== null && (qp !== grandPass || qf !== grandFail)) {
              console.error(
                `❌ ${docRel}:L${i + 1}: Quoted total (${qp} PASS, ${qf} FAIL) differs from latest SUMMARY.md (${grandPass} PASS, ${grandFail} FAIL)`
              );
              failures++;
            }
          }
        }
      }
    }
  }
}

console.log(`Citations Check: ${checkedCitations} citation(s) verified, ${failures} failure(s)`);
if (failures > 0) {
  process.exit(1);
}
console.log("✅ PASS: All citations and SUMMARY.md totals are valid.");
