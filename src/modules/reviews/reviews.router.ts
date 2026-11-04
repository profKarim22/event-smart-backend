import { Router } from "express";
import { authenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import {
  patchReview,
  deleteReview,
  deleteReviewAdmin,
  getVendorOwnReviews,
} from "./reviews.controller.js";

/**
 * Reviews router (author updates/deletions).
 * Mounted at: /api/v1/reviews
 */
export const reviewsRouter = Router();

reviewsRouter.patch("/:id", authenticate, requirePermission("reviews.update_own"), patchReview);
reviewsRouter.delete("/:id", authenticate, requirePermission("reviews.update_own"), deleteReview);

/**
 * Admin reviews router (moderation).
 * Mounted at: /api/v1/admin/reviews
 */
export const adminReviewsRouter = Router();

adminReviewsRouter.delete(
  "/:id",
  authenticate,
  requirePermission("reviews.moderate"),
  deleteReviewAdmin
);

/**
 * Vendor reviews feed router.
 * Mounted at: /api/v1/vendor/reviews
 */
export const vendorReviewsRouter = Router();

vendorReviewsRouter.get(
  "/",
  authenticate,
  requirePermission("reviews.reply"),
  getVendorOwnReviews
);
