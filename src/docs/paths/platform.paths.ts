import { BROADCAST_LIMIT, CHAT_LIMIT, op, pathParam } from "../openapi.helpers.js";
import {
  broadcastNotificationSchema,
  queryNotificationsSchema,
} from "../../modules/notifications/notifications.schemas.js";
import {
  listReviewsQuerySchema,
  updateReviewSchema,
} from "../../modules/reviews/reviews.schemas.js";
import { listFavoritesQuerySchema } from "../../modules/favorites/favorites.schemas.js";
import {
  chatInputSchema,
  conversationsQuerySchema,
  logisticsSuggestInputSchema,
  recommendationsQuerySchema,
} from "../../modules/ai/ai.schemas.js";
import {
  createDisputeSchema,
  queryDisputesSchema,
  resolveDisputeSchema,
} from "../../modules/disputes/disputes.schemas.js";

export const platformPaths: Record<string, any> = {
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
};
