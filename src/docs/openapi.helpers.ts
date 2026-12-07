import { z } from "zod";
import {
  AUTH_RATE_LIMIT_MAX,
  AUTH_RATE_LIMIT_WINDOW_MS,
  BROADCAST_RATE_LIMIT_MAX,
  BROADCAST_RATE_LIMIT_WINDOW_MS,
  CHAT_RATE_LIMIT_MAX,
  CHAT_RATE_LIMIT_WINDOW_MS,
  CHECKIN_RATE_LIMIT_MAX,
  CHECKIN_RATE_LIMIT_WINDOW_MS,
  PAYMENT_RATE_LIMIT_MAX,
  PAYMENT_RATE_LIMIT_WINDOW_MS,
  SEARCH_RATE_LIMIT_MAX,
  SEARCH_RATE_LIMIT_WINDOW_MS,
} from "../common/middleware/rateLimiter.js";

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

export function pathParam(name: string, type: "integer" | "string" = "integer") {
  return {
    name,
    in: "path",
    required: true,
    schema: type === "integer" ? { type: "integer", minimum: 1 } : { type: "string", minLength: 1 },
  };
}

export interface RouteDocOptions {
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

export function op(opts: RouteDocOptions): Record<string, any> {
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

export const AUTH_LIMIT = {
  max: AUTH_RATE_LIMIT_MAX,
  windowMs: AUTH_RATE_LIMIT_WINDOW_MS,
  scope: "ip",
};
export const PAY_LIMIT = {
  max: PAYMENT_RATE_LIMIT_MAX,
  windowMs: PAYMENT_RATE_LIMIT_WINDOW_MS,
  scope: "user",
};
export const SEARCH_LIMIT = {
  max: SEARCH_RATE_LIMIT_MAX,
  windowMs: SEARCH_RATE_LIMIT_WINDOW_MS,
  scope: "ip",
};
export const CHAT_LIMIT = {
  max: CHAT_RATE_LIMIT_MAX,
  windowMs: CHAT_RATE_LIMIT_WINDOW_MS,
  scope: "user",
};
export const CHECKIN_LIMIT = {
  max: CHECKIN_RATE_LIMIT_MAX,
  windowMs: CHECKIN_RATE_LIMIT_WINDOW_MS,
  scope: "user",
};
export const BROADCAST_LIMIT = {
  max: BROADCAST_RATE_LIMIT_MAX,
  windowMs: BROADCAST_RATE_LIMIT_WINDOW_MS,
  scope: "user",
};
