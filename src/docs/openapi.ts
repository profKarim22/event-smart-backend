import { z } from "zod";
import { SOCKET_EVENTS, SOCKET_PATH } from "../realtime/events.js";
import {
  AUTH_RATE_LIMIT_MAX,
  AUTH_RATE_LIMIT_WINDOW_MS,
  CHAT_RATE_LIMIT_MAX,
  CHAT_RATE_LIMIT_WINDOW_MS,
  PAYMENT_RATE_LIMIT_MAX,
  PAYMENT_RATE_LIMIT_WINDOW_MS,
  SEARCH_RATE_LIMIT_MAX,
  SEARCH_RATE_LIMIT_WINDOW_MS,
} from "../common/middleware/rateLimiter.js";
import {
  CHECKIN_RATE_LIMIT_MAX,
  CHECKIN_RATE_LIMIT_WINDOW_MS,
} from "../modules/checkins/checkins.router.js";
import {
  BROADCAST_RATE_LIMIT_MAX,
  BROADCAST_RATE_LIMIT_WINDOW_MS,
} from "../modules/notifications/notifications.router.js";
import {
  forgotPasswordSchema,
  loginSchema,
  refreshTokenSchema,
  registerSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from "../modules/auth/auth.schemas.js";
import {
  adminCreateUserSchema,
  adminUsersQuerySchema,
  changePasswordSchema,
  updateMeSchema,
  updateUserStatusSchema,
} from "../modules/users/users.schemas.js";
import {
  createCategorySchema,
  createVenueSchema,
  updateCategorySchema,
  venuesQuerySchema,
} from "../modules/categories/categories.schemas.js";
import {
  cancelEventSchema,
  createEventSchema,
  publicEventsQuerySchema,
  reviewEventSchema,
  statusListQuerySchema,
  updateEventSchema,
} from "../modules/events/events.schemas.js";
import {
  createScheduleSchema,
  createSponsorSchema,
  createTicketTypeSchema,
  updateScheduleSchema,
  updateSponsorSchema,
  updateTicketTypeSchema,
} from "../modules/events/events.content.schemas.js";
import {
  createSpeakerSchema,
  linkSpeakerSchema,
  updateSpeakerSchema,
} from "../modules/speakers/speakers.schemas.js";
import {
  createBookingSchema,
  listBookingsQuerySchema,
  listTicketsQuerySchema,
  payBookingSchema,
} from "../modules/bookings/bookings.schemas.js";
import {
  createDisputeSchema,
  queryDisputesSchema,
  resolveDisputeSchema,
} from "../modules/disputes/disputes.schemas.js";
import {
  listCheckinsQuerySchema,
  verifyCheckinSchema,
} from "../modules/checkins/checkins.schemas.js";
import {
  addCompanyServiceSchema,
  adminCompaniesQuerySchema,
  createServiceCategorySchema,
  createServiceSchema,
  kycReviewSchema,
  publicCompaniesQuerySchema,
  updateCompanyServiceSchema,
  updateServiceCategorySchema,
  updateServiceSchema,
} from "../modules/marketplace/marketplace.schemas.js";
import {
  createQuotationSchema,
  createRfqSchema,
  queryQuotationsSchema,
  queryRfqQuotationsSchema,
  queryRfqSchema,
  queryServiceOrdersSchema,
  selectVendorSchema,
  updateQuotationSchema,
  updateRfqSchema,
  updateServiceOrderStatusSchema,
} from "../modules/marketplace/rfq.schemas.js";
import {
  broadcastNotificationSchema,
  queryNotificationsSchema,
  updateNotificationPreferencesSchema,
} from "../modules/notifications/notifications.schemas.js";
import {
  createCompanyReviewSchema,
  createEventReviewSchema,
  listReviewsQuerySchema,
  updateReviewSchema,
} from "../modules/reviews/reviews.schemas.js";
import { listFavoritesQuerySchema } from "../modules/favorites/favorites.schemas.js";
import {
  chatInputSchema,
  conversationsQuerySchema,
  logisticsSuggestInputSchema,
  recommendationsQuerySchema,
} from "../modules/ai/ai.schemas.js";
import { organizerEventBookingsQuerySchema } from "../modules/analytics/analytics.schemas.js";

function zodToJsonSchema(schema: z.ZodTypeAny): Record<string, any> {
  const raw = z.toJSONSchema(schema, { unrepresentable: "any" }) as Record<string, any>;
  if (raw && typeof raw === "object") {
    delete raw.$schema;
  }
  return raw;
}

function zodToQueryParams(schema: z.ZodTypeAny): Array<Record<string, any>> {
  const json = zodToJsonSchema(schema);
  const props = json.properties ?? {};
  const required = new Set<string>(Array.isArray(json.required) ? json.required : []);
  return Object.entries(props).map(([name, propSchema]) => ({
    name,
    in: "query",
    required: required.has(name),
    schema: propSchema,
  }));
}

function pathParam(name: string, type: "integer" | "string" = "integer") {
  return {
    name,
    in: "path",
    required: true,
    schema: type === "integer" ? { type: "integer", minimum: 1 } : { type: "string", minLength: 1 },
  };
}

interface RouteDocOptions {
  tag: string;
  summary: string;
  description?: string;
  auth: "public" | "optional" | "bearer";
  roles?: string[];
  permission?: string;
  params?: Array<Record<string, any>>;
  query?: z.ZodTypeAny;
  body?: z.ZodTypeAny;
  multipart?: Record<string, any>;
  successStatus?: 200 | 201;
  errors?: Array<400 | 401 | 403 | 404 | 409 | 413 | 429>;
  rateLimit?: { max: number; windowMs: number; scope: string };
}

function op(opts: RouteDocOptions): Record<string, any> {
  const parameters: Array<Record<string, any>> = [...(opts.params ?? [])];
  if (opts.query) {
    parameters.push(...zodToQueryParams(opts.query));
  }

  const errorCodes = opts.errors ?? (opts.auth === "bearer" ? [400, 401, 403, 404] : [400]);
  const responses: Record<string, any> = {
    [String(opts.successStatus ?? 200)]: {
      description: "Success",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/UnifiedSuccessEnvelope" },
        },
      },
    },
  };

  const errRefMap: Record<number, string> = {
    400: "#/components/responses/BadRequest400",
    401: "#/components/responses/Unauthorized401",
    403: "#/components/responses/Forbidden403",
    404: "#/components/responses/NotFound404",
    409: "#/components/responses/Conflict409",
    413: "#/components/responses/PayloadTooLarge413",
    429: "#/components/responses/TooManyRequests429",
  };
  for (const code of errorCodes) {
    responses[String(code)] = { $ref: errRefMap[code] };
  }

  const out: Record<string, any> = {
    tags: [opts.tag],
    summary: opts.summary,
    ...(opts.description ? { description: opts.description } : {}),
    security: opts.auth === "bearer" ? [{ BearerAuth: [] }] : [],
    "x-auth": opts.auth,
    ...(opts.roles ? { "x-roles": opts.roles } : {}),
    ...(opts.permission ? { "x-permission": opts.permission } : {}),
    ...(opts.rateLimit ? { "x-rate-limit": opts.rateLimit } : {}),
    ...(parameters.length > 0 ? { parameters } : {}),
    responses,
  };

  if (opts.body) {
    out.requestBody = {
      required: true,
      content: {
        "application/json": {
          schema: zodToJsonSchema(opts.body),
        },
      },
    };
  } else if (opts.multipart) {
    out.requestBody = {
      required: true,
      content: {
        "multipart/form-data": {
          schema: opts.multipart,
        },
      },
    };
  }

  return out;
}

const AUTH_LIMIT = { max: AUTH_RATE_LIMIT_MAX, windowMs: AUTH_RATE_LIMIT_WINDOW_MS, scope: "ip" };
const PAY_LIMIT = { max: PAYMENT_RATE_LIMIT_MAX, windowMs: PAYMENT_RATE_LIMIT_WINDOW_MS, scope: "user" };
const SEARCH_LIMIT = { max: SEARCH_RATE_LIMIT_MAX, windowMs: SEARCH_RATE_LIMIT_WINDOW_MS, scope: "ip" };
const CHAT_LIMIT = { max: CHAT_RATE_LIMIT_MAX, windowMs: CHAT_RATE_LIMIT_WINDOW_MS, scope: "user" };
const CHECKIN_LIMIT = { max: CHECKIN_RATE_LIMIT_MAX, windowMs: CHECKIN_RATE_LIMIT_WINDOW_MS, scope: "user" };
const BROADCAST_LIMIT = { max: BROADCAST_RATE_LIMIT_MAX, windowMs: BROADCAST_RATE_LIMIT_WINDOW_MS, scope: "user" };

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
          content: { "application/json": { schema: { $ref: "#/components/schemas/UnifiedErrorEnvelope" } } },
        },
        Unauthorized401: {
          description: "Missing, invalid, or expired authentication token",
          content: { "application/json": { schema: { $ref: "#/components/schemas/UnifiedErrorEnvelope" } } },
        },
        Forbidden403: {
          description: "Authenticated user lacks required role or permission",
          content: { "application/json": { schema: { $ref: "#/components/schemas/UnifiedErrorEnvelope" } } },
        },
        NotFound404: {
          description: "Resource not found",
          content: { "application/json": { schema: { $ref: "#/components/schemas/UnifiedErrorEnvelope" } } },
        },
        Conflict409: {
          description: "Business rule or state transition conflict",
          content: { "application/json": { schema: { $ref: "#/components/schemas/UnifiedErrorEnvelope" } } },
        },
        PayloadTooLarge413: {
          description: "JSON payload exceeds 100 KB limit",
          content: { "application/json": { schema: { $ref: "#/components/schemas/UnifiedErrorEnvelope" } } },
        },
        TooManyRequests429: {
          description: "Rate limit exceeded",
          content: { "application/json": { schema: { $ref: "#/components/schemas/UnifiedErrorEnvelope" } } },
        },
      },
    },
    paths: {
      "/api/v1/health": {
        get: op({ tag: "System", summary: "Health check", auth: "public", errors: [] }),
      },

      // Auth
      "/api/v1/auth/register": {
        post: op({
          tag: "Auth",
          summary: "Register a new user account",
          auth: "public",
          body: registerSchema,
          successStatus: 201,
          rateLimit: AUTH_LIMIT,
          errors: [400, 409, 429],
        }),
      },
      "/api/v1/auth/verify-email": {
        post: op({
          tag: "Auth",
          summary: "Verify email address using token",
          auth: "public",
          body: verifyEmailSchema,
          errors: [400, 404, 409],
        }),
      },
      "/api/v1/auth/resend-verification": {
        post: op({
          tag: "Auth",
          summary: "Resend email verification link",
          description:
            "Re-sends a verification email for unverified accounts. Always returns the same 200 payload regardless of whether the email exists or is already verified. Subject to a 60-second per-email cooldown, 5 requests/hour per email, and the standard auth IP rate limit.",
          auth: "public",
          body: resendVerificationSchema,
          rateLimit: AUTH_LIMIT,
          errors: [400, 429],
        }),
      },
      "/api/v1/auth/login": {
        post: op({
          tag: "Auth",
          summary: "Authenticate with email and password",
          auth: "public",
          body: loginSchema,
          rateLimit: AUTH_LIMIT,
          errors: [400, 401, 403, 429],
        }),
      },
      "/api/v1/auth/refresh": {
        post: op({
          tag: "Auth",
          summary: "Rotate refresh token and issue new access token",
          auth: "public",
          body: refreshTokenSchema,
          errors: [400, 401],
        }),
      },
      "/api/v1/auth/logout": {
        post: op({
          tag: "Auth",
          summary: "Revoke refresh token",
          auth: "public",
          body: refreshTokenSchema,
          errors: [400],
        }),
      },
      "/api/v1/auth/forgot-password": {
        post: op({
          tag: "Auth",
          summary: "Request password reset email",
          auth: "public",
          body: forgotPasswordSchema,
          rateLimit: AUTH_LIMIT,
          errors: [400, 429],
        }),
      },
      "/api/v1/auth/reset-password": {
        post: op({
          tag: "Auth",
          summary: "Reset password using token",
          auth: "public",
          body: resetPasswordSchema,
          errors: [400, 404],
        }),
      },

      // Users & Notification Preferences
      "/api/v1/users/me": {
        get: op({
          tag: "Users",
          summary: "Get current user profile",
          auth: "bearer",
          roles: ["ATTENDEE", "ORGANIZER", "VENDOR", "ADMIN"],
        }),
        patch: op({
          tag: "Users",
          summary: "Update current user profile",
          auth: "bearer",
          roles: ["ATTENDEE", "ORGANIZER", "VENDOR", "ADMIN"],
          body: updateMeSchema,
        }),
      },
      "/api/v1/users/me/password": {
        post: op({
          tag: "Users",
          summary: "Change current user password, revoke old refresh tokens, and issue new pair",
          auth: "bearer",
          roles: ["ATTENDEE", "ORGANIZER", "VENDOR", "ADMIN"],
          body: changePasswordSchema,
          rateLimit: AUTH_LIMIT,
          errors: [400, 401, 429],
        }),
      },
      "/api/v1/users/me/notification-preferences": {
        get: op({
          tag: "Notifications",
          summary: "Get current user notification preferences",
          auth: "bearer",
          roles: ["ATTENDEE", "ORGANIZER", "VENDOR", "ADMIN"],
        }),
        patch: op({
          tag: "Notifications",
          summary: "Update current user notification preferences",
          auth: "bearer",
          roles: ["ATTENDEE", "ORGANIZER", "VENDOR", "ADMIN"],
          body: updateNotificationPreferencesSchema,
        }),
      },
      "/api/v1/admin/users": {
        get: op({
          tag: "Admin",
          summary: "List users with filters",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.users.manage",
          query: adminUsersQuerySchema,
        }),
        post: op({
          tag: "Admin",
          summary: "Create a user directly (ACTIVE; optional password or 48h set-password email)",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.users.manage",
          body: adminCreateUserSchema,
          successStatus: 201,
          errors: [400, 401, 403, 409],
        }),
      },
      "/api/v1/admin/users/{id}/status": {
        patch: op({
          tag: "Admin",
          summary: "Activate or suspend user",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.users.manage",
          params: [pathParam("id")],
          body: updateUserStatusSchema,
        }),
      },

      // Categories & Venues
      "/api/v1/categories": {
        get: op({ tag: "Events", summary: "List event categories", auth: "public", errors: [] }),
      },
      "/api/v1/venues": {
        get: op({
          tag: "Events",
          summary: "List venues with optional city filter",
          auth: "public",
          query: venuesQuerySchema,
          errors: [400],
        }),
        post: op({
          tag: "Events",
          summary: "Create a venue (idempotent on name + city; 201 created, 200 existing)",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.create",
          body: createVenueSchema,
          successStatus: 201,
          errors: [400, 401, 403, 429],
        }),
      },
      "/api/v1/admin/categories": {
        get: op({
          tag: "Admin",
          summary: "List event categories (admin)",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "events.approve",
        }),
        post: op({
          tag: "Admin",
          summary: "Create event category",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "events.approve",
          body: createCategorySchema,
          successStatus: 201,
          errors: [400, 401, 403, 409],
        }),
      },
      "/api/v1/admin/categories/{id}": {
        patch: op({
          tag: "Admin",
          summary: "Update event category",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "events.approve",
          params: [pathParam("id")],
          body: updateCategorySchema,
          errors: [400, 401, 403, 404, 409],
        }),
        delete: op({
          tag: "Admin",
          summary: "Delete event category",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "events.approve",
          params: [pathParam("id")],
          errors: [400, 401, 403, 404, 409],
        }),
      },

      // Events
      "/api/v1/events": {
        get: op({
          tag: "Events",
          summary: "Search and list public events",
          auth: "public",
          query: publicEventsQuerySchema,
          rateLimit: SEARCH_LIMIT,
          errors: [400, 429],
        }),
        post: op({
          tag: "Events",
          summary: "Create a new event (DRAFT)",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.create",
          body: createEventSchema,
          successStatus: 201,
        }),
      },
      "/api/v1/events/{id}": {
        get: op({
          tag: "Events",
          summary: "Get event details",
          auth: "optional",
          params: [pathParam("id")],
          errors: [400, 404],
        }),
        patch: op({
          tag: "Events",
          summary: "Update event (DRAFT or REJECTED)",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.update",
          params: [pathParam("id")],
          body: updateEventSchema,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/events/{id}/submit": {
        post: op({
          tag: "Events",
          summary: "Submit event for admin approval",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.submit",
          params: [pathParam("id")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/events/{id}/publish": {
        post: op({
          tag: "Events",
          summary: "Publish approved event",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.update",
          params: [pathParam("id")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/events/{id}/cancel": {
        post: op({
          tag: "Events",
          summary: "Cancel event and cascade refunds/marketplace cancellations",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.delete",
          params: [pathParam("id")],
          body: cancelEventSchema,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/events/{id}/schedules": {
        post: op({
          tag: "Events",
          summary: "Add schedule session to event",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.update",
          params: [pathParam("id")],
          body: createScheduleSchema,
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/events/{id}/schedules/{scheduleId}": {
        patch: op({
          tag: "Events",
          summary: "Update schedule session",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.update",
          params: [pathParam("id"), pathParam("scheduleId")],
          body: updateScheduleSchema,
          errors: [400, 401, 403, 404, 409],
        }),
        delete: op({
          tag: "Events",
          summary: "Delete schedule session",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.update",
          params: [pathParam("id"), pathParam("scheduleId")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/events/{id}/speakers": {
        post: op({
          tag: "Events",
          summary: "Link speaker to event",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.update",
          params: [pathParam("id")],
          body: linkSpeakerSchema,
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/events/{id}/speakers/{speakerId}": {
        delete: op({
          tag: "Events",
          summary: "Unlink speaker from event",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.update",
          params: [pathParam("id"), pathParam("speakerId")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/events/{id}/sponsors": {
        post: op({
          tag: "Events",
          summary: "Add sponsor to event",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.update",
          params: [pathParam("id")],
          body: createSponsorSchema,
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/events/{id}/sponsors/{sponsorId}": {
        patch: op({
          tag: "Events",
          summary: "Update event sponsor",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.update",
          params: [pathParam("id"), pathParam("sponsorId")],
          body: updateSponsorSchema,
          errors: [400, 401, 403, 404, 409],
        }),
        delete: op({
          tag: "Events",
          summary: "Delete event sponsor",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.update",
          params: [pathParam("id"), pathParam("sponsorId")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/events/{id}/ticket-types": {
        post: op({
          tag: "Events",
          summary: "Create ticket type for event",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.update",
          params: [pathParam("id")],
          body: createTicketTypeSchema,
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/events/{id}/ticket-types/{ticketTypeId}": {
        patch: op({
          tag: "Events",
          summary: "Update ticket type",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.update",
          params: [pathParam("id"), pathParam("ticketTypeId")],
          body: updateTicketTypeSchema,
          errors: [400, 401, 403, 404, 409],
        }),
        delete: op({
          tag: "Events",
          summary: "Delete ticket type",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.update",
          params: [pathParam("id"), pathParam("ticketTypeId")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/events/{id}/reviews": {
        post: op({
          tag: "Reviews",
          summary: "Submit event review",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "reviews.create",
          params: [pathParam("id")],
          body: createEventReviewSchema,
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
        get: op({
          tag: "Reviews",
          summary: "List event reviews",
          auth: "optional",
          params: [pathParam("id")],
          query: listReviewsQuerySchema,
          errors: [400, 404],
        }),
      },
      "/api/v1/events/{id}/favorite": {
        post: op({
          tag: "Favorites",
          summary: "Save event to favorites",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.create",
          params: [pathParam("id")],
        }),
        delete: op({
          tag: "Favorites",
          summary: "Remove event from favorites",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.create",
          params: [pathParam("id")],
        }),
      },
      "/api/v1/events/{id}/waiting-list": {
        post: op({
          tag: "Bookings",
          summary: "Join sold-out event waiting list",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.create",
          params: [pathParam("id")],
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
        delete: op({
          tag: "Bookings",
          summary: "Leave event waiting list",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.create",
          params: [pathParam("id")],
        }),
      },

      // Organizer & Admin Events
      "/api/v1/organizer/events": {
        get: op({
          tag: "Events",
          summary: "List organizer's own events",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.create",
          query: statusListQuerySchema,
        }),
      },
      "/api/v1/organizer/events/{id}/attendance": {
        get: op({
          tag: "Check-ins",
          summary: "Get live event attendance summary",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "checkins.view",
          params: [pathParam("id")],
        }),
      },
      "/api/v1/organizer/events/{id}/checkins": {
        get: op({
          tag: "Check-ins",
          summary: "List check-ins for event",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "checkins.view",
          params: [pathParam("id")],
          query: listCheckinsQuerySchema,
        }),
      },
      "/api/v1/organizer/events/{id}/analytics": {
        get: op({
          tag: "Analytics",
          summary: "Get per-event analytics",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.analytics.view",
          params: [pathParam("id")],
        }),
      },
      "/api/v1/organizer/events/{id}/bookings": {
        get: op({
          tag: "Analytics",
          summary: "List organizer event bookings or export UTF-8 BOM CSV (PDF export out of scope)",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.analytics.view",
          params: [pathParam("id")],
          query: organizerEventBookingsQuerySchema,
        }),
      },
      "/api/v1/admin/events": {
        get: op({
          tag: "Admin",
          summary: "List events for admin moderation",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "events.approve",
          query: statusListQuerySchema,
        }),
      },
      "/api/v1/admin/events/{id}/review": {
        post: op({
          tag: "Admin",
          summary: "Approve or reject event",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "events.approve",
          params: [pathParam("id")],
          body: reviewEventSchema,
          errors: [400, 401, 403, 404, 409],
        }),
      },

      // Speakers
      "/api/v1/speakers": {
        post: op({
          tag: "Speakers",
          summary: "Create speaker profile",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.create",
          body: createSpeakerSchema,
          successStatus: 201,
        }),
      },
      "/api/v1/speakers/{id}": {
        patch: op({
          tag: "Speakers",
          summary: "Update speaker profile",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.update",
          params: [pathParam("id")],
          body: updateSpeakerSchema,
        }),
        delete: op({
          tag: "Speakers",
          summary: "Delete speaker profile",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.delete",
          params: [pathParam("id")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/organizer/speakers": {
        get: op({
          tag: "Speakers",
          summary: "List organizer's speakers",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.create",
        }),
      },

      // Bookings & Tickets
      "/api/v1/bookings": {
        post: op({
          tag: "Bookings",
          summary: "Create pending booking and reserve tickets",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.create",
          body: createBookingSchema,
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
        get: op({
          tag: "Bookings",
          summary: "List current customer's bookings",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.view_own",
          query: listBookingsQuerySchema,
        }),
      },
      "/api/v1/bookings/{id}": {
        get: op({
          tag: "Bookings",
          summary: "Get booking details",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.view_own",
          params: [pathParam("id")],
        }),
      },
      "/api/v1/bookings/{id}/pay": {
        post: op({
          tag: "Bookings",
          summary: "Pay for pending booking (MockGateway)",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.create",
          params: [pathParam("id")],
          body: payBookingSchema,
          rateLimit: PAY_LIMIT,
          errors: [400, 401, 403, 404, 409, 429],
        }),
      },
      "/api/v1/bookings/{id}/cancel": {
        post: op({
          tag: "Bookings",
          summary: "Cancel booking and refund if paid",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.cancel_own",
          params: [pathParam("id")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/tickets/me": {
        get: op({
          tag: "Bookings",
          summary: "List current customer's tickets",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.tickets.view",
          query: listTicketsQuerySchema,
        }),
      },
      "/api/v1/tickets/{id}/qr": {
        get: op({
          tag: "Bookings",
          summary: "Get signed QR payload for ticket",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.tickets.view",
          params: [pathParam("id")],
        }),
      },

      // Check-ins
      "/api/v1/checkins/verify": {
        post: op({
          tag: "Check-ins",
          summary: "Verify signed QR ticket and check in attendee",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "checkins.verify",
          body: verifyCheckinSchema,
          rateLimit: CHECKIN_LIMIT,
          errors: [400, 401, 403, 404, 409, 429],
        }),
      },

      // Companies, KYC & Catalog
      "/api/v1/companies": {
        get: op({
          tag: "Marketplace",
          summary: "List verified execution companies (UI screen O15)",
          auth: "public",
          query: publicCompaniesQuerySchema,
          errors: [400],
        }),
      },
      "/api/v1/companies/{id}": {
        get: op({
          tag: "Marketplace",
          summary: "Get company profile (public if verified, or owner/admin)",
          auth: "optional",
          params: [pathParam("id")],
          errors: [400, 404],
        }),
      },
      "/api/v1/companies/kyc": {
        post: op({
          tag: "Marketplace",
          summary: "Upload vendor KYC documents (commercialRegister & taxCard)",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "kyc.submit",
          multipart: {
            type: "object",
            properties: {
              commercialRegister: { type: "string", format: "binary" },
              taxCard: { type: "string", format: "binary" },
            },
            required: ["commercialRegister", "taxCard"],
          },
          errors: [400, 401, 403, 409],
        }),
      },
      "/api/v1/companies/kyc/documents/{type}": {
        get: op({
          tag: "Marketplace",
          summary: "Stream vendor's own KYC document (Cache-Control: no-store)",
          auth: "bearer",
          roles: ["VENDOR", "ADMIN"],
          params: [pathParam("type", "string")],
        }),
      },
      "/api/v1/companies/services": {
        post: op({
          tag: "Marketplace",
          summary: "Add service to vendor catalog",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "catalog.manage",
          body: addCompanyServiceSchema,
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
        get: op({
          tag: "Marketplace",
          summary: "List vendor's own catalog services",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "catalog.manage",
        }),
      },
      "/api/v1/companies/services/{id}": {
        patch: op({
          tag: "Marketplace",
          summary: "Update vendor catalog service",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "catalog.manage",
          params: [pathParam("id")],
          body: updateCompanyServiceSchema,
        }),
        delete: op({
          tag: "Marketplace",
          summary: "Delete vendor catalog service",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "catalog.manage",
          params: [pathParam("id")],
        }),
      },
      "/api/v1/companies/{id}/reviews": {
        post: op({
          tag: "Reviews",
          summary: "Submit vendor review for completed service order",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "reviews.create",
          params: [pathParam("id")],
          body: createCompanyReviewSchema,
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
        get: op({
          tag: "Reviews",
          summary: "List reviews for a company",
          auth: "optional",
          params: [pathParam("id")],
          query: listReviewsQuerySchema,
          errors: [400, 404],
        }),
      },
      "/api/v1/admin/companies": {
        get: op({
          tag: "Admin",
          summary: "List execution companies for KYC review",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          query: adminCompaniesQuerySchema,
        }),
      },
      "/api/v1/admin/companies/{id}/kyc": {
        patch: op({
          tag: "Admin",
          summary: "Approve, reject, or request revision on vendor KYC",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          params: [pathParam("id")],
          body: kycReviewSchema,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/admin/companies/{id}/documents/{type}": {
        get: op({
          tag: "Admin",
          summary: "Stream vendor KYC document for admin review (Cache-Control: no-store)",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          params: [pathParam("id"), pathParam("type", "string")],
        }),
      },
      "/api/v1/service-categories": {
        get: op({ tag: "Marketplace", summary: "List service categories", auth: "public", errors: [] }),
      },
      "/api/v1/services": {
        get: op({ tag: "Marketplace", summary: "List marketplace services", auth: "public", errors: [] }),
      },
      "/api/v1/admin/service-categories": {
        post: op({
          tag: "Admin",
          summary: "Create service category",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          body: createServiceCategorySchema,
          successStatus: 201,
          errors: [400, 401, 403, 409],
        }),
      },
      "/api/v1/admin/service-categories/{id}": {
        patch: op({
          tag: "Admin",
          summary: "Update service category",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          params: [pathParam("id")],
          body: updateServiceCategorySchema,
        }),
        delete: op({
          tag: "Admin",
          summary: "Delete service category",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          params: [pathParam("id")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/admin/services": {
        post: op({
          tag: "Admin",
          summary: "Create marketplace service",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          body: createServiceSchema,
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/admin/services/{id}": {
        patch: op({
          tag: "Admin",
          summary: "Update marketplace service",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          params: [pathParam("id")],
          body: updateServiceSchema,
        }),
        delete: op({
          tag: "Admin",
          summary: "Delete marketplace service",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          params: [pathParam("id")],
          errors: [400, 401, 403, 404, 409],
        }),
      },

      // RFQs, Quotations & Service Orders
      "/api/v1/rfq": {
        post: op({
          tag: "Marketplace",
          summary: "Create service RFQ",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "rfq.create",
          body: createRfqSchema,
          successStatus: 201,
        }),
        get: op({
          tag: "Marketplace",
          summary: "List RFQs (organizer's own or matching open RFQs for verified vendor)",
          auth: "bearer",
          roles: ["ORGANIZER", "VENDOR", "ADMIN"],
          query: queryRfqSchema,
        }),
      },
      "/api/v1/rfq/{id}": {
        get: op({
          tag: "Marketplace",
          summary: "Get RFQ details",
          auth: "bearer",
          roles: ["ORGANIZER", "VENDOR", "ADMIN"],
          params: [pathParam("id")],
        }),
        patch: op({
          tag: "Marketplace",
          summary: "Update open RFQ",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "rfq.view_own",
          params: [pathParam("id")],
          body: updateRfqSchema,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/rfq/{id}/close": {
        post: op({
          tag: "Marketplace",
          summary: "Close open RFQ",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "rfq.view_own",
          params: [pathParam("id")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/rfq/{id}/quotations": {
        get: op({
          tag: "Marketplace",
          summary: "List quotations received for an RFQ",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "quotations.view_received",
          params: [pathParam("id")],
          query: queryRfqQuotationsSchema,
        }),
      },
      "/api/v1/rfq/{id}/vendor-matches": {
        get: op({
          tag: "AI",
          summary: "Rank matching verified vendors for RFQ (AI + fallback)",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "rfq.view_own",
          params: [pathParam("id")],
        }),
      },
      "/api/v1/rfq/{id}/select-vendor": {
        patch: op({
          tag: "Marketplace",
          summary: "Award RFQ to a quotation, creating contract & service order",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "quotations.accept",
          params: [pathParam("id")],
          body: selectVendorSchema,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/quotations": {
        post: op({
          tag: "Marketplace",
          summary: "Submit vendor quotation for open RFQ",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "quotations.submit",
          body: createQuotationSchema,
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/quotations/mine": {
        get: op({
          tag: "Marketplace",
          summary: "List vendor's own quotations",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "quotations.view_own",
          query: queryQuotationsSchema,
        }),
      },
      "/api/v1/quotations/{id}": {
        patch: op({
          tag: "Marketplace",
          summary: "Update pending quotation",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "quotations.submit",
          params: [pathParam("id")],
          body: updateQuotationSchema,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/quotations/{id}/withdraw": {
        post: op({
          tag: "Marketplace",
          summary: "Withdraw pending quotation",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "quotations.submit",
          params: [pathParam("id")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/service-orders": {
        get: op({
          tag: "Marketplace",
          summary: "List service orders for organizer or vendor",
          auth: "bearer",
          roles: ["ORGANIZER", "VENDOR", "ADMIN"],
          permission: "orders.view_own",
          query: queryServiceOrdersSchema,
        }),
      },
      "/api/v1/service-orders/{id}": {
        get: op({
          tag: "Marketplace",
          summary: "Get service order details",
          auth: "bearer",
          roles: ["ORGANIZER", "VENDOR", "ADMIN"],
          permission: "orders.view_own",
          params: [pathParam("id")],
        }),
      },
      "/api/v1/service-orders/{id}/status": {
        patch: op({
          tag: "Marketplace",
          summary: "Transition service order status",
          auth: "bearer",
          roles: ["ORGANIZER", "VENDOR", "ADMIN"],
          params: [pathParam("id")],
          body: updateServiceOrderStatusSchema,
          errors: [400, 401, 403, 404, 409],
        }),
      },

      // Notifications
      "/api/v1/notifications": {
        get: op({
          tag: "Notifications",
          summary: "List current user notifications",
          auth: "bearer",
          roles: ["ATTENDEE", "ORGANIZER", "VENDOR", "ADMIN"],
          query: queryNotificationsSchema,
        }),
      },
      "/api/v1/notifications/unread-count": {
        get: op({
          tag: "Notifications",
          summary: "Get unread notification count",
          auth: "bearer",
          roles: ["ATTENDEE", "ORGANIZER", "VENDOR", "ADMIN"],
        }),
      },
      "/api/v1/notifications/{id}/read": {
        patch: op({
          tag: "Notifications",
          summary: "Mark notification as read",
          auth: "bearer",
          roles: ["ATTENDEE", "ORGANIZER", "VENDOR", "ADMIN"],
          params: [pathParam("id")],
        }),
      },
      "/api/v1/notifications/read-all": {
        post: op({
          tag: "Notifications",
          summary: "Mark all notifications as read",
          auth: "bearer",
          roles: ["ATTENDEE", "ORGANIZER", "VENDOR", "ADMIN"],
        }),
      },
      "/api/v1/notifications/{id}": {
        delete: op({
          tag: "Notifications",
          summary: "Delete notification",
          auth: "bearer",
          roles: ["ATTENDEE", "ORGANIZER", "VENDOR", "ADMIN"],
          params: [pathParam("id")],
        }),
      },
      "/api/v1/admin/notifications/broadcast": {
        post: op({
          tag: "Admin",
          summary: "Broadcast system notification to target audience",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.users.manage",
          body: broadcastNotificationSchema,
          rateLimit: BROADCAST_LIMIT,
          errors: [400, 401, 403, 429],
        }),
      },

      // Reviews & Favorites
      "/api/v1/reviews/{id}": {
        patch: op({
          tag: "Reviews",
          summary: "Update own review",
          auth: "bearer",
          roles: ["ATTENDEE", "ORGANIZER", "ADMIN"],
          permission: "reviews.update_own",
          params: [pathParam("id")],
          body: updateReviewSchema,
        }),
        delete: op({
          tag: "Reviews",
          summary: "Delete own review",
          auth: "bearer",
          roles: ["ATTENDEE", "ORGANIZER", "ADMIN"],
          permission: "reviews.update_own",
          params: [pathParam("id")],
        }),
      },
      "/api/v1/admin/reviews/{id}": {
        delete: op({
          tag: "Admin",
          summary: "Moderate/delete any review",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "reviews.moderate",
          params: [pathParam("id")],
        }),
      },
      "/api/v1/vendor/reviews": {
        get: op({
          tag: "Reviews",
          summary: "List reviews for current vendor",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "reviews.reply",
          query: listReviewsQuerySchema,
        }),
      },
      "/api/v1/favorites": {
        get: op({
          tag: "Favorites",
          summary: "List saved favorite events",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.view_own",
          query: listFavoritesQuerySchema,
        }),
      },

      // AI
      "/api/v1/ai/chat": {
        post: op({
          tag: "AI",
          summary: "Conversational event discovery assistant (AI + fallback)",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.create",
          body: chatInputSchema,
          rateLimit: CHAT_LIMIT,
          errors: [400, 401, 403, 429],
        }),
      },
      "/api/v1/ai/conversations": {
        get: op({
          tag: "AI",
          summary: "List user's AI conversations",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.create",
          query: conversationsQuerySchema,
        }),
      },
      "/api/v1/ai/conversations/{id}": {
        get: op({
          tag: "AI",
          summary: "Get AI conversation messages",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.create",
          params: [pathParam("id", "string")],
        }),
        delete: op({
          tag: "AI",
          summary: "Delete AI conversation",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.create",
          params: [pathParam("id", "string")],
        }),
      },
      "/api/v1/ai/conversations/{id}/close": {
        post: op({
          tag: "AI",
          summary: "Close AI conversation",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.create",
          params: [pathParam("id", "string")],
        }),
      },
      "/api/v1/ai/recommendations": {
        get: op({
          tag: "AI",
          summary: "Get personalized event recommendations (AI + fallback)",
          auth: "bearer",
          roles: ["ATTENDEE", "ADMIN"],
          permission: "bookings.create",
          query: recommendationsQuerySchema,
        }),
      },
      "/api/v1/ai/logistics/suggest": {
        post: op({
          tag: "AI",
          summary: "Suggest logistics checklist & vendors for an event (AI + fallback)",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.create",
          body: logisticsSuggestInputSchema,
        }),
      },

      // Disputes
      "/api/v1/disputes": {
        post: op({
          tag: "Disputes",
          summary: "Open a dispute on a booking, service order, or contract",
          auth: "bearer",
          roles: ["ATTENDEE", "ORGANIZER", "VENDOR", "ADMIN"],
          permission: "users.profile.read",
          body: createDisputeSchema,
        }),
        get: op({
          tag: "Disputes",
          summary: "List own reported disputes",
          auth: "bearer",
          roles: ["ATTENDEE", "ORGANIZER", "VENDOR", "ADMIN"],
          permission: "users.profile.read",
          query: queryDisputesSchema,
        }),
      },
      "/api/v1/disputes/{id}": {
        get: op({
          tag: "Disputes",
          summary: "Get dispute details (parties or admin)",
          auth: "bearer",
          roles: ["ATTENDEE", "ORGANIZER", "VENDOR", "ADMIN"],
          permission: "users.profile.read",
          params: [pathParam("id")],
        }),
      },
      "/api/v1/admin/disputes": {
        get: op({
          tag: "Admin",
          summary: "List all disputes for admin review",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.dashboard.view",
          query: queryDisputesSchema,
        }),
      },
      "/api/v1/admin/disputes/{id}": {
        patch: op({
          tag: "Admin",
          summary: "Update dispute status / resolve or dismiss dispute",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.dashboard.view",
          params: [pathParam("id")],
          body: resolveDisputeSchema,
        }),
      },

      // Dashboards & Admin Ping
      "/api/v1/organizer/dashboard": {
        get: op({
          tag: "Analytics",
          summary: "Get organizer dashboard metrics",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "events.analytics.view",
        }),
      },
      "/api/v1/vendor/dashboard": {
        get: op({
          tag: "Analytics",
          summary: "Get vendor dashboard metrics",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "catalog.view",
        }),
      },
      "/api/v1/admin/analytics": {
        get: op({
          tag: "Analytics",
          summary: "Get platform-wide admin analytics & health",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.dashboard.view",
        }),
      },
      "/api/v1/admin/ping": {
        get: op({
          tag: "Admin",
          summary: "RBAC smoke-test endpoint",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.users.manage",
        }),
      },
    },
  };
}
