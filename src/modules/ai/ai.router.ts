import { Router } from "express";
import { authenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import { chatRateLimiter } from "../../common/middleware/rateLimiter.js";
import {
  chatHandler,
  listConversationsHandler,
  getConversationHandler,
  closeConversationHandler,
  deleteConversationHandler,
  getRecommendationsHandler,
  suggestLogisticsHandler,
} from "./ai.controller.js";

export const aiRouter = Router();

aiRouter.use(authenticate);

// 1. Natural Language Event Discovery (Chat)
aiRouter.post("/chat", requirePermission("bookings.create"), chatRateLimiter, chatHandler);

// 2. Conversation Management
aiRouter.get("/conversations", requirePermission("bookings.create"), listConversationsHandler);
aiRouter.get("/conversations/:id", requirePermission("bookings.create"), getConversationHandler);
aiRouter.post(
  "/conversations/:id/close",
  requirePermission("bookings.create"),
  closeConversationHandler
);
aiRouter.delete(
  "/conversations/:id",
  requirePermission("bookings.create"),
  deleteConversationHandler
);

// 3. Personalized Recommendations
aiRouter.get("/recommendations", requirePermission("bookings.create"), getRecommendationsHandler);

// 4. Logistics Planner
aiRouter.post("/logistics/suggest", requirePermission("events.create"), suggestLogisticsHandler);
