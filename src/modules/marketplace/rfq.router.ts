import { Router } from "express";
import { authenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import { matchVendorsForRfqHandler } from "../ai/ai.controller.js";
import {
  handleCreateRfq,
  handleListRfqs,
  handleGetRfqById,
  handleUpdateRfq,
  handleCloseRfq,
  handleGetRfqQuotations,
  handleSelectVendor,
  handleSubmitQuotation,
  handleUpdateQuotation,
  handleWithdrawQuotation,
  handleListMyQuotations,
  handleListServiceOrders,
  handleGetServiceOrderById,
  handleUpdateServiceOrderStatus,
} from "./rfq.controller.js";

// ---------------------------------------------------------------------------
// 1. RFQ Router: mounted at /rfq
// ---------------------------------------------------------------------------
export const rfqRouter = Router();

rfqRouter.post("/", authenticate, requirePermission("rfq.create"), handleCreateRfq);
rfqRouter.get("/", authenticate, handleListRfqs);
rfqRouter.get("/:id", authenticate, handleGetRfqById);
rfqRouter.patch("/:id", authenticate, requirePermission("rfq.view_own"), handleUpdateRfq);
rfqRouter.post("/:id/close", authenticate, requirePermission("rfq.view_own"), handleCloseRfq);
rfqRouter.get(
  "/:id/quotations",
  authenticate,
  requirePermission("quotations.view_received"),
  handleGetRfqQuotations
);
rfqRouter.get(
  "/:id/vendor-matches",
  authenticate,
  requirePermission("rfq.view_own"),
  matchVendorsForRfqHandler
);
rfqRouter.patch(
  "/:id/select-vendor",
  authenticate,
  requirePermission("quotations.accept"),
  handleSelectVendor
);

// ---------------------------------------------------------------------------
// 2. Quotations Router: mounted at /quotations
// ---------------------------------------------------------------------------
export const quotationsRouter = Router();

quotationsRouter.post(
  "/",
  authenticate,
  requirePermission("quotations.submit"),
  handleSubmitQuotation
);
quotationsRouter.get(
  "/mine",
  authenticate,
  requirePermission("quotations.view_own"),
  handleListMyQuotations
);
quotationsRouter.patch(
  "/:id",
  authenticate,
  requirePermission("quotations.submit"),
  handleUpdateQuotation
);
quotationsRouter.post(
  "/:id/withdraw",
  authenticate,
  requirePermission("quotations.submit"),
  handleWithdrawQuotation
);

// ---------------------------------------------------------------------------
// 3. Service Orders Router: mounted at /service-orders
// ---------------------------------------------------------------------------
export const serviceOrdersRouter = Router();

serviceOrdersRouter.get(
  "/",
  authenticate,
  requirePermission("orders.view_own"),
  handleListServiceOrders
);
serviceOrdersRouter.get(
  "/:id",
  authenticate,
  requirePermission("orders.view_own"),
  handleGetServiceOrderById
);
serviceOrdersRouter.patch("/:id/status", authenticate, handleUpdateServiceOrderStatus);
