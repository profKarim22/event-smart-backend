import type { RequestHandler } from "express";
import type { AuthenticatedUser } from "../../common/middleware/authenticate.js";
import { ok } from "../../common/response.js";
import { AppError } from "../../common/errors.js";
import { idParamSchema } from "../../common/pagination.js";
import { favoritesService } from "./favorites.service.js";
import { listFavoritesQuerySchema } from "./favorites.schemas.js";

function assertAttendee(user: AuthenticatedUser | undefined) {
  if (!user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
  if (user.role !== "ATTENDEE") {
    throw new AppError(403, "FORBIDDEN", "Only attendees can access favorites");
  }
}

export const postFavorite: RequestHandler = async (req, res, next) => {
  try {
    assertAttendee(req.user);
    const { id: eventId } = idParamSchema.parse(req.params);
    const result = await favoritesService.addFavorite(req.user!.id, eventId);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const deleteFavorite: RequestHandler = async (req, res, next) => {
  try {
    assertAttendee(req.user);
    const { id: eventId } = idParamSchema.parse(req.params);
    const result = await favoritesService.removeFavorite(req.user!.id, eventId);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const listFavorites: RequestHandler = async (req, res, next) => {
  try {
    assertAttendee(req.user);
    const query = listFavoritesQuerySchema.parse(req.query);
    const { items, meta } = await favoritesService.listFavorites(req.user!.id, query);
    res.json(ok(items, meta));
  } catch (err) {
    next(err);
  }
};

