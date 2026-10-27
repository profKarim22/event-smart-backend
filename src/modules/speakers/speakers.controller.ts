import type { RequestHandler } from "express";
import { ok } from "../../common/response.js";
import { AppError } from "../../common/errors.js";
import { idParamSchema } from "../../common/pagination.js";
import { speakersService } from "./speakers.service.js";
import { createSpeakerSchema, updateSpeakerSchema } from "./speakers.schemas.js";

export const createSpeaker: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const input = createSpeakerSchema.parse(req.body);
    const speaker = await speakersService.create(req.user.id, input);
    res.status(201).json(ok(speaker));
  } catch (err) {
    next(err);
  }
};

export const listOrganizerSpeakers: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const speakers = await speakersService.listOwn(req.user.id);
    res.json(ok(speakers));
  } catch (err) {
    next(err);
  }
};

export const updateSpeaker: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const input = updateSpeakerSchema.parse(req.body);
    const speaker = await speakersService.update(req.user.id, id, input);
    res.json(ok(speaker));
  } catch (err) {
    next(err);
  }
};

export const deleteSpeaker: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const result = await speakersService.delete(req.user.id, id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};
