import { AUTH_LIMIT, op, pathParam } from "../openapi.helpers.js";
import {
  forgotPasswordSchema,
  loginSchema,
  refreshTokenSchema,
  registerSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from "../../modules/auth/auth.schemas.js";
import {
  adminCreateUserSchema,
  adminUsersQuerySchema,
  changePasswordSchema,
  updateMeSchema,
  updateUserStatusSchema,
} from "../../modules/users/users.schemas.js";
import {
  createCategorySchema,
  createVenueSchema,
  updateCategorySchema,
  venuesQuerySchema,
} from "../../modules/categories/categories.schemas.js";
import { updateNotificationPreferencesSchema } from "../../modules/notifications/notifications.schemas.js";

export const corePaths: Record<string, any> = {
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

};
