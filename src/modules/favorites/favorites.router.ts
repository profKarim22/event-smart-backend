import { Router } from "express";
import { authenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import { listFavorites } from "./favorites.controller.js";

/**
 * Favorites router.
 * Mounted at: /api/v1/favorites
 */
export const favoritesRouter = Router();

favoritesRouter.get(
  "/",
  authenticate,
  requirePermission("bookings.view_own"),
  listFavorites
);

