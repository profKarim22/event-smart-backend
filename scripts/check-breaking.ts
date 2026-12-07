import fs from "node:fs";
import path from "node:path";
import { flushAndSetExitCode } from "./lib/exit.js";

export interface AllowlistEntry {
  path: string;
  method: string;
  reason: string;
}

export interface BreakingIssue {
  path: string;
  method: string;
  rule: string;
  message: string;
}

const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "options", "head"];

function resolveSchema(spec: any, schema: any, seen = new Set<string>()): any {
  if (!schema || typeof schema !== "object") return schema;
  if (typeof schema.$ref === "string") {
    if (seen.has(schema.$ref)) return {};
    seen.add(schema.$ref);
    const parts = schema.$ref.replace(/^#\//, "").split("/");
    let cur = spec;
    for (const p of parts) {
      cur = cur?.[p];
    }
    return resolveSchema(spec, cur, seen);
  }
  return schema;
}

function getTypeSignature(schema: any): string | null {
  if (!schema || typeof schema !== "object") return null;
  if (Array.isArray(schema.type)) return [...schema.type].sort().join("|");
  if (typeof schema.type === "string") return schema.type;
  if (Array.isArray(schema.anyOf)) return "anyOf";
  if (Array.isArray(schema.oneOf)) return "oneOf";
  return null;
}

function compareSchemas(
  baseSpec: any,
  currSpec: any,
  baseRaw: any,
  currRaw: any,
  ctx: { path: string; method: string; loc: string; direction: "request" | "response" },
  issues: BreakingIssue[]
): void {
  const base = resolveSchema(baseSpec, baseRaw);
  const curr = resolveSchema(currSpec, currRaw);
  if (!base || typeof base !== "object") return;
  if (!curr || typeof curr !== "object") {
    issues.push({
      path: ctx.path,
      method: ctx.method,
      rule: "REMOVED_SCHEMA",
      message: `${ctx.loc}: schema removed`,
    });
    return;
  }

  // Type compatibility check
  const baseType = getTypeSignature(base);
  const currType = getTypeSignature(curr);
  if (baseType && currType && baseType !== currType) {
    // Allow widening from single type T to nullable [T, "null"] only on request; otherwise breaking
    const baseParts = new Set(baseType.split("|"));
    const currParts = new Set(currType.split("|"));
    const lostType = [...baseParts].some((t) => !currParts.has(t));
    if (lostType || ctx.direction === "response") {
      issues.push({
        path: ctx.path,
        method: ctx.method,
        rule: "TYPE_CHANGED",
        message: `${ctx.loc}: type changed from '${baseType}' to '${currType}'`,
      });
    }
  }

  // Enum removal check
  if (Array.isArray(base.enum)) {
    const currEnum = Array.isArray(curr.enum) ? new Set(curr.enum.map(String)) : new Set<string>();
    for (const val of base.enum) {
      if (!currEnum.has(String(val))) {
        issues.push({
          path: ctx.path,
          method: ctx.method,
          rule: "ENUM_VALUE_REMOVED",
          message: `${ctx.loc}: enum value '${String(val)}' removed`,
        });
      }
    }
  }

  // Object properties
  const baseProps = base.properties && typeof base.properties === "object" ? base.properties : {};
  const currProps = curr.properties && typeof curr.properties === "object" ? curr.properties : {};
  const baseReq = new Set<string>(Array.isArray(base.required) ? base.required : []);
  const currReq = new Set<string>(Array.isArray(curr.required) ? curr.required : []);

  if (ctx.direction === "response") {
    for (const [propName, propSchema] of Object.entries(baseProps)) {
      if (!(propName in currProps)) {
        issues.push({
          path: ctx.path,
          method: ctx.method,
          rule: "RESPONSE_PROPERTY_REMOVED",
          message: `${ctx.loc}.${propName}: response property removed`,
        });
      } else {
        compareSchemas(
          baseSpec,
          currSpec,
          propSchema,
          currProps[propName],
          { ...ctx, loc: `${ctx.loc}.${propName}` },
          issues
        );
      }
    }
  } else {
    // Request direction: existing prop cannot become required, and no brand-new required prop
    for (const reqProp of currReq) {
      if (!baseReq.has(reqProp)) {
        if (reqProp in baseProps) {
          issues.push({
            path: ctx.path,
            method: ctx.method,
            rule: "REQUEST_PROPERTY_BECAME_REQUIRED",
            message: `${ctx.loc}.${reqProp}: existing optional request property became required`,
          });
        } else {
          issues.push({
            path: ctx.path,
            method: ctx.method,
            rule: "NEW_REQUIRED_REQUEST_PROPERTY",
            message: `${ctx.loc}.${reqProp}: new required request property added`,
          });
        }
      }
    }

    for (const [propName, propSchema] of Object.entries(baseProps)) {
      if (propName in currProps) {
        compareSchemas(
          baseSpec,
          currSpec,
          propSchema,
          currProps[propName],
          { ...ctx, loc: `${ctx.loc}.${propName}` },
          issues
        );
      }
    }
  }

  // Array items
  if (base.items && curr.items) {
    compareSchemas(
      baseSpec,
      currSpec,
      base.items,
      curr.items,
      { ...ctx, loc: `${ctx.loc}[]` },
      issues
    );
  }
}

export function diffOpenApiSpecs(
  baseSpec: any,
  currSpec: any,
  allowlist: AllowlistEntry[] = []
): BreakingIssue[] {
  const issues: BreakingIssue[] = [];
  const basePaths = baseSpec?.paths ?? {};
  const currPaths = currSpec?.paths ?? {};

  for (const [p, basePathItem] of Object.entries<any>(basePaths)) {
    const currPathItem = currPaths[p];
    if (!currPathItem) {
      issues.push({
        path: p,
        method: "*",
        rule: "PATH_REMOVED",
        message: `Path '${p}' was removed`,
      });
      continue;
    }

    for (const method of HTTP_METHODS) {
      const baseOp = basePathItem?.[method];
      if (!baseOp) continue;
      const upper = method.toUpperCase();
      const currOp = currPathItem?.[method];
      if (!currOp) {
        issues.push({
          path: p,
          method: upper,
          rule: "METHOD_REMOVED",
          message: `Operation '${upper} ${p}' was removed`,
        });
        continue;
      }

      // Query/path/header parameters: check for newly required params or removed enum values
      const baseParams = new Map<string, any>();
      for (const param of baseOp.parameters ?? []) {
        baseParams.set(`${param.in}:${param.name}`, param);
      }
      for (const param of currOp.parameters ?? []) {
        const key = `${param.in}:${param.name}`;
        const prev = baseParams.get(key);
        if (param.required && (!prev || !prev.required)) {
          issues.push({
            path: p,
            method: upper,
            rule: prev ? "REQUEST_PROPERTY_BECAME_REQUIRED" : "NEW_REQUIRED_REQUEST_PROPERTY",
            message: `Parameter '${key}' became required or was added as required`,
          });
        }
        if (prev?.schema && param.schema) {
          compareSchemas(
            baseSpec,
            currSpec,
            prev.schema,
            param.schema,
            { path: p, method: upper, loc: `param(${key})`, direction: "request" },
            issues
          );
        }
      }

      // Request body
      const baseBodySchema = baseOp.requestBody?.content?.["application/json"]?.schema;
      const currBodySchema = currOp.requestBody?.content?.["application/json"]?.schema;
      if (currOp.requestBody?.required && !baseOp.requestBody?.required && !baseBodySchema) {
        issues.push({
          path: p,
          method: upper,
          rule: "NEW_REQUIRED_REQUEST_PROPERTY",
          message: `Request body became required on '${upper} ${p}'`,
        });
      }
      if (baseBodySchema && currBodySchema) {
        compareSchemas(
          baseSpec,
          currSpec,
          baseBodySchema,
          currBodySchema,
          { path: p, method: upper, loc: "requestBody", direction: "request" },
          issues
        );
      }

      // Responses: status codes and response schemas
      const baseResps = baseOp.responses ?? {};
      const currResps = currOp.responses ?? {};
      for (const [status, baseResp] of Object.entries<any>(baseResps)) {
        const currResp = currResps[status];
        if (!currResp) {
          issues.push({
            path: p,
            method: upper,
            rule: "STATUS_CODE_REMOVED",
            message: `Documented status code '${status}' removed from '${upper} ${p}'`,
          });
          continue;
        }
        const baseRespSchema = baseResp?.content?.["application/json"]?.schema;
        const currRespSchema = currResp?.content?.["application/json"]?.schema;
        if (baseRespSchema && currRespSchema) {
          compareSchemas(
            baseSpec,
            currSpec,
            baseRespSchema,
            currRespSchema,
            { path: p, method: upper, loc: `response[${status}]`, direction: "response" },
            issues
          );
        }
      }
    }
  }

  return issues.filter((issue) => {
    const allowed = allowlist.some(
      (a) =>
        a.path === issue.path &&
        (a.method.toUpperCase() === issue.method.toUpperCase() || a.method === "*")
    );
    return !allowed;
  });
}

function runSelfTests(): { passed: number; failed: number } {
  let passed = 0;
  let failed = 0;
  const check = (cond: boolean, label: string) => {
    if (cond) {
      passed++;
      console.log(`  ✅ PASS: [self-test] ${label}`);
    } else {
      failed++;
      console.error(`  ❌ FAIL: [self-test] ${label}`);
    }
  };

  const base = {
    openapi: "3.1.0",
    paths: {
      "/api/v1/items": {
        post: {
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["name"],
                  properties: {
                    name: { type: "string" },
                    status: { type: "string", enum: ["A", "B"] },
                  },
                },
              },
            },
          },
          responses: {
            "201": {
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      id: { type: "integer" },
                      name: { type: "string" },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  };

  // 1. Removed path/method
  const removedPath = { openapi: "3.1.0", paths: {} };
  const r1 = diffOpenApiSpecs(base, removedPath);
  check(
    r1.some((i) => i.rule === "PATH_REMOVED"),
    "Detects removed path"
  );

  // 2. New required request property
  const newReq = structuredClone(base);
  newReq.paths["/api/v1/items"].post.requestBody.content["application/json"].schema.required.push(
    "extra"
  );
  (
    newReq.paths["/api/v1/items"].post.requestBody.content["application/json"].schema
      .properties as any
  ).extra = { type: "string" };
  const r2 = diffOpenApiSpecs(base, newReq);
  check(
    r2.some((i) => i.rule === "NEW_REQUIRED_REQUEST_PROPERTY"),
    "Detects new required request property"
  );

  // 3. Removed enum value
  const remEnum = structuredClone(base);
  remEnum.paths["/api/v1/items"].post.requestBody.content[
    "application/json"
  ].schema.properties.status.enum = ["A"];
  const r3 = diffOpenApiSpecs(base, remEnum);
  check(
    r3.some((i) => i.rule === "ENUM_VALUE_REMOVED"),
    "Detects removed enum value"
  );

  // 4. Allowed additive change
  const additive = structuredClone(base);
  (
    additive.paths["/api/v1/items"].post.requestBody.content["application/json"].schema
      .properties as any
  ).note = { type: "string" };
  (
    additive.paths["/api/v1/items"].post.responses["201"].content["application/json"].schema
      .properties as any
  ).shareUrl = { type: "string" };
  additive.paths["/api/v1/items"].post.requestBody.content[
    "application/json"
  ].schema.properties.status.enum.push("C");
  const r4 = diffOpenApiSpecs(base, additive);
  check(r4.length === 0, "Allows additive optional request prop, response prop, and enum value");

  // 5. Allowlist suppresses listed break
  const r5 = diffOpenApiSpecs(base, remEnum, [
    { path: "/api/v1/items", method: "POST", reason: "Synthetic allowlist test" },
  ]);
  check(r5.length === 0, "Allowlist entry accepts explicitly allowlisted break");

  return { passed, failed };
}

async function main() {
  const root = process.cwd();
  const baselinePath = path.resolve(root, "docs", "openapi.baseline.json");
  const currentPath = path.resolve(root, "docs", "openapi.json");
  const allowlistPath = path.resolve(root, "docs", "api-breaking-allowlist.json");

  console.log("==================================================");
  console.log("SmartEvent - OpenAPI Breaking-Change Checker");
  console.log("==================================================");

  const self = runSelfTests();
  let passed = self.passed;
  let failed = self.failed;

  if (!fs.existsSync(baselinePath) || !fs.existsSync(currentPath)) {
    console.error("  ❌ FAIL: Missing docs/openapi.baseline.json or docs/openapi.json");
    failed++;
  } else {
    const baseSpec = JSON.parse(fs.readFileSync(baselinePath, "utf-8"));
    const currSpec = JSON.parse(fs.readFileSync(currentPath, "utf-8"));
    const allowlist: AllowlistEntry[] = fs.existsSync(allowlistPath)
      ? JSON.parse(fs.readFileSync(allowlistPath, "utf-8"))
      : [];

    const issues = diffOpenApiSpecs(baseSpec, currSpec, allowlist);
    if (issues.length === 0) {
      passed++;
      console.log("  ✅ PASS: Zero breaking OpenAPI changes against docs/openapi.baseline.json");
    } else {
      failed += issues.length;
      for (const issue of issues) {
        console.error(
          `  ❌ FAIL: [${issue.rule}] ${issue.method} ${issue.path} — ${issue.message}`
        );
      }
    }
  }

  console.log("\n==================================================");
  console.log(`Verification Complete: ${passed} Passed, ${failed} Failed`);
  console.log("==================================================");
  await flushAndSetExitCode(failed > 0 ? 1 : 0);
}

main().catch(async (err) => {
  console.error("FATAL in check-breaking:", err);
  await flushAndSetExitCode(1);
});
