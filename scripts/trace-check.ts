import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const tracePath = path.resolve(root, "docs", "traceability.md");
const openApiPath = path.resolve(root, "docs", "openapi.json");

const traceText = fs.readFileSync(tracePath, "utf-8");
const openApi = JSON.parse(fs.readFileSync(openApiPath, "utf-8"));

const validEndpoints = new Set<string>();
for (const [p, item] of Object.entries<any>(openApi.paths ?? {})) {
  for (const m of ["get", "post", "put", "patch", "delete"]) {
    if (item[m]) {
      validEndpoints.add(`${m.toUpperCase()} ${p}`);
    }
  }
}

const scriptCache = new Map<string, string>();
function getScriptText(relPath: string): string | null {
  if (scriptCache.has(relPath)) return scriptCache.get(relPath)!;
  const full = path.resolve(root, relPath);
  if (!fs.existsSync(full)) return null;
  const txt = fs.readFileSync(full, "utf-8");
  scriptCache.set(relPath, txt);
  return txt;
}

let checkedEndpoints = 0;
let checkedTests = 0;
let failures = 0;

for (const [idx, line] of traceText.split("\n").entries()) {
  if (!line.startsWith("|")) continue;
  const cols = line.split("|").map((c) => c.trim());
  if (cols.length < 7) continue;
  const id = cols[1].replace(/`/g, "");
  if (!id || id === "id" || id.startsWith(":---")) continue;

  const status = cols[3].replace(/`/g, "");
  const endpointsCol = cols[4];
  const testsCol = cols[5];

  // Check every backticked `METHOD /api/v1/...` in endpointsCol
  const epRegex = /`(GET|POST|PUT|PATCH|DELETE)\s+(\/api\/v1[^`]+)`/g;
  let epMatch: RegExpExecArray | null;
  while ((epMatch = epRegex.exec(endpointsCol)) !== null) {
    checkedEndpoints++;
    const key = `${epMatch[1]} ${epMatch[2]}`;
    if (!validEndpoints.has(key)) {
      console.error(`❌ Line ${idx + 1} (${id}): Endpoint '${key}' not found in docs/openapi.json`);
      failures++;
    }
  }

  // Check every `scripts/... :: "..."` in testsCol
  const testRegex = /`(scripts\/[^`]+)`\s*::\s*`"([^"]+)"`/g;
  let tMatch: RegExpExecArray | null;
  let rowTestCount = 0;
  while ((tMatch = testRegex.exec(testsCol)) !== null) {
    checkedTests++;
    rowTestCount++;
    const scriptRel = tMatch[1];
    const testName = tMatch[2];
    const txt = getScriptText(scriptRel);
    if (txt === null) {
      console.error(`❌ Line ${idx + 1} (${id}): Script '${scriptRel}' does not exist`);
      failures++;
    } else if (!txt.includes(testName)) {
      console.error(
        `❌ Line ${idx + 1} (${id}): Test name "${testName}" not found in ${scriptRel}`
      );
      failures++;
    }
  }

  if (status === "DONE" && rowTestCount === 0) {
    console.error(`❌ Line ${idx + 1} (${id}): Status is DONE but has no verifying test reference`);
    failures++;
  }
}

console.log(
  `Traceability Check: ${checkedEndpoints} endpoint references, ${checkedTests} test references, ${failures} failures`
);
if (failures > 0) {
  process.exit(1);
}
console.log("✅ PASS: All referenced endpoints and test names in docs/traceability.md are valid.");
