import { SOCKET_EVENTS, SOCKET_PATH } from "../realtime/events.js";
import { corePaths } from "./paths/core.paths.js";
import { eventsPaths } from "./paths/events.paths.js";
import { bookingsPaths } from "./paths/bookings.paths.js";
import { marketplacePaths } from "./paths/marketplace.paths.js";
import { platformPaths } from "./paths/platform.paths.js";

export function buildOpenApiSpec() {
  return {
    openapi: "3.1.0",
    info: {
      title: "SmartEvent Backend API",
      version: "1.0.0",
      description: [
        "REST API for the SmartEvent platform (Event Management, Ticketing, QR Check-in, B2B Vendor Marketplace, Notifications, Analytics, and AI Assistant).",
        "",
        "### Unified Response Envelope",
        "All JSON responses use `{ success: true, data, meta? }` on success or `{ success: false, error: { code, message, details?, requestId }, requestId }` on failure.",
        "",
        "### Real-Time Socket.IO Events",
        `- Connect to the HTTP server at path \`${SOCKET_PATH}\` with Socket.IO \`auth: { token: '<JWT>' }\` (requires \`ACTIVE\` user).`,
        `- Automatically joins room \`user:<id>\` for real-time \`${SOCKET_EVENTS.NOTIFICATION}\` events (\`{ id?, type, title, message, actionUrl, createdAt }\`).`,
        `- Organizers/Admins may emit \`${SOCKET_EVENTS.JOIN_EVENT}\` (\`{ eventId }\`, ack \`{ success, error? }\`) to join room \`event:<id>\` and receive live \`${SOCKET_EVENTS.ATTENDANCE_UPDATE}\` events (\`{ eventId, checkedInCount, totalCapacity }\`).`,
        "",
        "### Internal AI Microservice Contract",
        "See `docs/ai-contract.md` and `docs/ai-contract.schemas.json` for the internal FastAPI/stub contract.",
      ].join("\n"),
    },
    servers: [{ url: "/api/v1", description: "SmartEvent API v1" }],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
      },
      schemas: {
        UnifiedSuccessEnvelope: {
          type: "object",
          properties: {
            success: { type: "boolean", const: true },
            data: {},
            meta: {
              type: "object",
              properties: {
                page: { type: "integer" },
                limit: { type: "integer" },
                total: { type: "integer" },
              },
            },
          },
          required: ["success", "data"],
        },
        UnifiedErrorEnvelope: {
          type: "object",
          properties: {
            success: { type: "boolean", const: false },
            requestId: { type: "string" },
            error: {
              type: "object",
              properties: {
                code: { type: "string" },
                message: { type: "string" },
                details: {},
                requestId: { type: "string" },
              },
              required: ["code", "message"],
            },
          },
          required: ["success", "error"],
        },
      },
      responses: {
        BadRequest400: {
          description: "Validation or malformed request error",
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/UnifiedErrorEnvelope" } },
          },
        },
        Unauthorized401: {
          description: "Missing, invalid, or expired authentication token",
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/UnifiedErrorEnvelope" } },
          },
        },
        Forbidden403: {
          description: "Authenticated user lacks required role or permission",
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/UnifiedErrorEnvelope" } },
          },
        },
        NotFound404: {
          description: "Resource not found",
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/UnifiedErrorEnvelope" } },
          },
        },
        Conflict409: {
          description: "Business rule or state transition conflict",
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/UnifiedErrorEnvelope" } },
          },
        },
        PayloadTooLarge413: {
          description: "JSON payload exceeds 100 KB limit",
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/UnifiedErrorEnvelope" } },
          },
        },
        TooManyRequests429: {
          description: "Rate limit exceeded",
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/UnifiedErrorEnvelope" } },
          },
        },
      },
    },
    paths: {
      ...corePaths,
      ...eventsPaths,
      ...bookingsPaths,
      ...marketplacePaths,
      ...platformPaths,
    },
  };
}
