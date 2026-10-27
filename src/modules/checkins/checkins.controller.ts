import type { RequestHandler } from "express";
import { AppError } from "../../common/errors.js";
import { ok } from "../../common/response.js";
import { z } from "zod";
import { verifyCheckinSchema, listCheckinsQuerySchema } from "./checkins.schemas.js";
import { checkinsService } from "./checkins.service.js";

const idParamSchema = z.object({
  id: z.coerce.number().int().positive({ message: "Invalid ID parameter" }),
});

export const verifyTicketCheckin: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const input = verifyCheckinSchema.parse(req.body);
    const result = await checkinsService.verifyTicket(req.user, input);
    res.status(200).json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const getEventAttendance: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const stats = await checkinsService.getAttendance(req.user, id);
    res.status(200).json(ok(stats));
  } catch (err) {
    next(err);
  }
};

export const listEventCheckins: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const query = listCheckinsQuerySchema.parse(req.query);
    const { items, meta } = await checkinsService.listCheckins(req.user, id, query);
    res.status(200).json(ok(items, meta));
  } catch (err) {
    next(err);
  }
};
