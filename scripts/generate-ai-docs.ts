import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toJSONSchema } from "zod";
import {
  nlpChatRequestSchema,
  nlpChatResponseSchema,
  recommendHybridRequestSchema,
  recommendHybridResponseSchema,
  logisticsSuggestRequestSchema,
  logisticsSuggestResponseSchema,
  rfqMatchRequestSchema,
  rfqMatchResponseSchema,
  aiErrorResponseSchema,
} from "../src/modules/ai/ai.contract.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const docsDir = path.resolve(__dirname, "../docs");
const schemasJsonPath = path.join(docsDir, "ai-contract.schemas.json");

export function generateContractSchemasJson(): string {
  const schemas = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "SmartEvent AI Service Internal Contract Schemas",
    version: "1.0.0",
    generatedAt: "2026-11-06T00:00:00.000Z",
    schemas: {
      nlpChatRequest: toJSONSchema(nlpChatRequestSchema),
      nlpChatResponse: toJSONSchema(nlpChatResponseSchema),
      recommendHybridRequest: toJSONSchema(recommendHybridRequestSchema),
      recommendHybridResponse: toJSONSchema(recommendHybridResponseSchema),
      logisticsSuggestRequest: toJSONSchema(logisticsSuggestRequestSchema),
      logisticsSuggestResponse: toJSONSchema(logisticsSuggestResponseSchema),
      rfqMatchRequest: toJSONSchema(rfqMatchRequestSchema),
      rfqMatchResponse: toJSONSchema(rfqMatchResponseSchema),
      aiErrorResponse: toJSONSchema(aiErrorResponseSchema),
    },
  };

  return JSON.stringify(schemas, null, 2) + "\n";
}

function main() {
  if (!fs.existsSync(docsDir)) {
    fs.mkdirSync(docsDir, { recursive: true });
  }

  const generated = generateContractSchemasJson();
  const isCheckMode = process.argv.includes("--check");

  if (isCheckMode) {
    if (!fs.existsSync(schemasJsonPath)) {
      console.error("❌ docs/ai-contract.schemas.json does not exist. Run 'npm run docs:ai'");
      process.exit(1);
    }
    const current = fs.readFileSync(schemasJsonPath, "utf8");
    if (current !== generated) {
      console.error(
        "❌ docs/ai-contract.schemas.json is stale or out of date. Run 'npm run docs:ai'"
      );
      process.exit(1);
    }
    console.log("✅ docs/ai-contract.schemas.json is up to date");
    return;
  }

  fs.writeFileSync(schemasJsonPath, generated, "utf8");
  console.log(`✅ Successfully generated ${schemasJsonPath}`);
}

if (process.argv[1] === __filename) {
  main();
}
