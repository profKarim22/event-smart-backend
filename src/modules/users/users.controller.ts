import type { RequestHandler } from "express";
import { ok } from "../../common/response.js";
import { AppError } from "../../common/errors.js";
import { usersService } from "./users.service.js";
import { updateMeSchema } from "./users.schemas.js";

export const getMe: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    }
    const result = await usersService.getMe(req.user.id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const updateMe: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    }
    const input = updateMeSchema.parse(req.body);
    const result = await usersService.updateMe(req.user.id, req.user.role, input);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};
