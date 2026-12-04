import { Router } from "express";
import { authenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import { disputesRateLimiter } from "../../common/middleware/rateLimiter.js";
import {
  postDispute,
  getMyDisputes,
  getDispute,
  getAdminDisputes,
  patchAdminDispute,
} from "./disputes.controller.js";

export const disputesRouter = Router();
disputesRouter.use(authenticate);
disputesRouter.post("/", requirePermission("users.profile.read"), disputesRateLimiter, postDispute);
disputesRouter.get("/", requirePermission("users.profile.read"), getMyDisputes);
disputesRouter.get("/:id", requirePermission("users.profile.read"), getDispute);

export const adminDisputesRouter = Router();
adminDisputesRouter.use(authenticate, requirePermission("admin.dashboard.view"));
adminDisputesRouter.get("/", getAdminDisputes);
adminDisputesRouter.patch("/:id", patchAdminDispute);
