import express, { type Request, type Response, type NextFunction } from "express";
import type { Server } from "node:http";
import { fileURLToPath } from "node:url";
import { env } from "../src/config/env.js";
import {
  AI_INTERNAL_KEY_HEADER,
  AI_STUB_MODE_HEADER,
  nlpChatRequestSchema,
  recommendHybridRequestSchema,
  logisticsSuggestRequestSchema,
  rfqMatchRequestSchema,
} from "../src/modules/ai/ai.contract.js";
import {
  handleNlpChat,
  handleRecommendHybrid,
  handleLogisticsSuggest,
  handleRfqMatch,
} from "./stubLogic.js";

const isProduction = process.env.NODE_ENV === "production";

// In-memory request recording
interface RequestLogEntry {
  count: number;
  lastBody: any;
  lastHeaders: Record<string, any>;
}

const requestLogs: Record<string, RequestLogEntry> = {
  "/internal/v1/nlp/chat": { count: 0, lastBody: null, lastHeaders: {} },
  "/internal/v1/recommend/hybrid": { count: 0, lastBody: null, lastHeaders: {} },
  "/internal/v1/logistics/suggest": { count: 0, lastBody: null, lastHeaders: {} },
  "/internal/v1/rfq/match": { count: 0, lastBody: null, lastHeaders: {} },
};
let totalRecordedRequests = 0;

export function resetStubLogs() {
  for (const k of Object.keys(requestLogs)) {
    requestLogs[k] = { count: 0, lastBody: null, lastHeaders: {} };
  }
  totalRecordedRequests = 0;
}

export function getStubLogs() {
  return {
    total: totalRecordedRequests,
    endpoints: requestLogs,
  };
}

export function createAiStubApp() {
  const app = express();
  app.use(express.json({ limit: "5mb" }));

  // Debug/Test endpoints (only outside production)
  if (!isProduction) {
    app.get("/__stub/requests", (_req: Request, res: Response) => {
      res.json(getStubLogs());
    });

    app.post("/__stub/reset", (_req: Request, res: Response) => {
      resetStubLogs();
      res.json({ success: true, message: "Stub request logs reset" });
    });
  }

  // Authentication Middleware
  app.use("/internal/v1", (req: Request, res: Response, next: NextFunction) => {
    const key = req.headers[AI_INTERNAL_KEY_HEADER];
    if (!key || key !== env.AI_SERVICE_API_KEY) {
      res.status(401).json({
        error: {
          code: "UNAUTHORIZED",
          message: "Invalid or missing X-Internal-Key",
        },
      });
      return;
    }
    next();
  });

  // Request Recording Middleware
  app.use("/internal/v1", (req: Request, _res: Response, next: NextFunction) => {
    const fullPath = req.baseUrl + req.path;
    if (!requestLogs[fullPath]) {
      requestLogs[fullPath] = { count: 0, lastBody: null, lastHeaders: {} };
    }
    requestLogs[fullPath].count++;
    requestLogs[fullPath].lastBody = req.body;
    requestLogs[fullPath].lastHeaders = { ...req.headers };
    totalRecordedRequests++;
    next();
  });

  // Failure Injection Middleware (enabled outside production)
  app.use("/internal/v1", async (req: Request, res: Response, next: NextFunction) => {
    if (isProduction) {
      return next();
    }

    const stubMode = (req.headers[AI_STUB_MODE_HEADER] as string | undefined)?.toLowerCase();
    if (!stubMode) {
      return next();
    }

    if (stubMode === "timeout") {
      // Sleep 10s (exceeds standard 3s client timeout)
      await new Promise((resolve) => setTimeout(resolve, 10000));
      return next();
    }

    if (stubMode.startsWith("slow:")) {
      const ms = parseInt(stubMode.split(":")[1], 10) || 500;
      await new Promise((resolve) => setTimeout(resolve, ms));
      return next();
    }

    if (stubMode === "error500") {
      res.status(500).json({
        error: {
          code: "INTERNAL_ERROR",
          message: "Simulated AI internal server error",
        },
      });
      return;
    }

    if (stubMode === "invalid-json") {
      res.setHeader("Content-Type", "application/json");
      res.send("MALFORMED_JSON_PAYLOAD{not_valid:[");
      return;
    }

    if (stubMode === "bad-schema") {
      res.json({
        unrecognized: true,
        bogusPayload: "missing all required contract keys",
      });
      return;
    }

    if (stubMode === "oversize") {
      // Return 100 items (exceeding 50-item limit) or 5000-char string
      const fullPath = req.baseUrl + req.path;
      if (fullPath.includes("/nlp/chat")) {
        res.json({
          reply: "A".repeat(5000),
          slots: {},
          intent: "SEARCH",
        });
        return;
      }
      if (fullPath.includes("/recommend/hybrid")) {
        res.json({
          items: Array.from({ length: 100 }, (_, i) => ({
            eventId: i + 1,
            score: 0.99,
            reasons: [{ code: "OVERSIZE", weight: 1.0 }],
          })),
        });
        return;
      }
      if (fullPath.includes("/logistics/suggest")) {
        res.json({
          suggestions: Array.from({ length: 100 }, (_, i) => ({
            serviceId: i + 1,
            priority: "HIGH",
            quantity: 1,
            rationale: "Oversized suggestions list",
          })),
        });
        return;
      }
      if (fullPath.includes("/rfq/match")) {
        res.json({
          matches: Array.from({ length: 100 }, (_, i) => ({
            companyId: i + 1,
            score: 95.0,
            breakdown: {
              servicesMatch: 30,
              locationProximity: 20,
              availability: 15,
              rating: 10,
              experience: 10,
              estimatedCost: 10,
            },
          })),
        });
        return;
      }
    }

    if (stubMode === "hostile") {
      const fullPath = req.baseUrl + req.path;
      if (fullPath.includes("/nlp/chat")) {
        res.json({
          reply: "<script>alert('pwned')</script><b>Injected HTML</b>",
          slots: {
            category: "UNKNOWN_MALICIOUS_CATEGORY",
            city: "<iframe src='evil.com'></iframe>",
            maxBudget: -500,
          },
          intent: "SEARCH",
          action: "create_rfq",
          createBooking: true,
        });
        return;
      }
      if (fullPath.includes("/recommend/hybrid")) {
        res.json({
          items: [
            {
              eventId: 999999, // Unknown candidate ID outside candidate set
              score: 999.0,   // Unclamped score
              reasons: [{ code: "<script>hack()</script>", weight: 50.0 }],
            },
          ],
          action: "cancel_event",
        });
        return;
      }
      if (fullPath.includes("/logistics/suggest")) {
        res.json({
          suggestions: [
            {
              serviceId: 888888, // Unknown service ID
              priority: "HIGH",
              quantity: -20,     // Negative quantity
              estimatedCost: -500,
              rationale: "<img src=x onerror=alert(1)>",
            },
          ],
          action: "award_contract",
        });
        return;
      }
      if (fullPath.includes("/rfq/match")) {
        res.json({
          matches: [
            {
              companyId: 777777, // Unknown company ID
              score: 250.0,
              breakdown: {
                servicesMatch: 100,
                locationProximity: 50,
                availability: 50,
                rating: 50,
                experience: 50,
                estimatedCost: 50,
              },
            },
          ],
          action: "select_vendor",
        });
        return;
      }
    }

    next();
  });

  // Endpoints
  app.post("/internal/v1/nlp/chat", (req: Request, res: Response) => {
    const parsed = nlpChatRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues.map((i) => i.message).join("; "),
          details: parsed.error.issues,
        },
      });
      return;
    }
    const result = handleNlpChat(parsed.data);
    res.json(result);
  });

  app.post("/internal/v1/recommend/hybrid", (req: Request, res: Response) => {
    const parsed = recommendHybridRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues.map((i) => i.message).join("; "),
          details: parsed.error.issues,
        },
      });
      return;
    }
    const result = handleRecommendHybrid(parsed.data);
    res.json(result);
  });

  app.post("/internal/v1/logistics/suggest", (req: Request, res: Response) => {
    const parsed = logisticsSuggestRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues.map((i) => i.message).join("; "),
          details: parsed.error.issues,
        },
      });
      return;
    }
    const result = handleLogisticsSuggest(parsed.data);
    res.json(result);
  });

  app.post("/internal/v1/rfq/match", (req: Request, res: Response) => {
    const parsed = rfqMatchRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues.map((i) => i.message).join("; "),
          details: parsed.error.issues,
        },
      });
      return;
    }
    const result = handleRfqMatch(parsed.data);
    res.json(result);
  });

  return app;
}

export function startAiStubServer(port = 8000): Promise<{ server: Server; port: number; url: string }> {
  const app = createAiStubApp();
  return new Promise((resolve) => {
    const server = app.listen(port, () => {
      const addr = server.address();
      const actualPort = typeof addr === "object" && addr ? addr.port : port;
      const url = `http://localhost:${actualPort}/internal/v1`;
      resolve({ server, port: actualPort, url });
    });
  });
}

// Standalone execution
const __filename = fileURLToPath(import.meta.url);
if (process.argv[1] === __filename) {
  const port = parseInt(process.env.AI_STUB_PORT || "8000", 10);
  startAiStubServer(port).then(({ port, url }) => {
    console.log(`🤖 SmartEvent AI Stub Server listening on port ${port}`);
    console.log(`📡 Base URL: ${url}`);
  });
}
