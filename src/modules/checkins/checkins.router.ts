import { Router } from "express";
import { authenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import { checkinRateLimiter } from "../../common/middleware/rateLimiter.js";
import { verifyTicketCheckin } from "./checkins.controller.js";

export const checkinsRouter = Router();

checkinsRouter.post(
  "/verify",
  authenticate,
  requirePermission("checkins.verify"),
  checkinRateLimiter,
  verifyTicketCheckin
);
