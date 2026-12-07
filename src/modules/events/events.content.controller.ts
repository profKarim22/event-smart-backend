import type { RequestHandler } from "express";
import { ok } from "../../common/response.js";
import { AppError } from "../../common/errors.js";
import { idParamSchema } from "../../common/pagination.js";
import { eventsContentService } from "./events.content.service.js";
import {
  createScheduleSchema,
  updateScheduleSchema,
  scheduleParamSchema,
  createSponsorSchema,
  updateSponsorSchema,
  sponsorParamSchema,
  createTicketTypeSchema,
  updateTicketTypeSchema,
  ticketTypeParamSchema,
} from "./events.content.schemas.js";
import { linkSpeakerSchema, speakerParamSchema } from "../speakers/speakers.schemas.js";

// ---------------------------------------------------------------------------
// Schedules
// ---------------------------------------------------------------------------

export const createSchedule: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const input = createScheduleSchema.parse(req.body);
    const schedule = await eventsContentService.createSchedule(req.user.id, id, input);
    res.status(201).json(ok(schedule));
  } catch (err) {
    next(err);
  }
};

export const updateSchedule: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id, scheduleId } = scheduleParamSchema.parse(req.params);
    const input = updateScheduleSchema.parse(req.body);
    const schedule = await eventsContentService.updateSchedule(req.user.id, id, scheduleId, input);
    res.json(ok(schedule));
  } catch (err) {
    next(err);
  }
};

export const deleteSchedule: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id, scheduleId } = scheduleParamSchema.parse(req.params);
    const result = await eventsContentService.deleteSchedule(req.user.id, id, scheduleId);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

// ---------------------------------------------------------------------------
// Speakers (Event Link / Unlink)
// ---------------------------------------------------------------------------

export const linkSpeaker: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const { speakerId } = linkSpeakerSchema.parse(req.body);
    const result = await eventsContentService.linkSpeaker(req.user.id, id, speakerId);
    res.status(201).json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const unlinkSpeaker: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id, speakerId } = speakerParamSchema.parse(req.params);
    const result = await eventsContentService.unlinkSpeaker(req.user.id, id, speakerId);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

// ---------------------------------------------------------------------------
// Sponsors
// ---------------------------------------------------------------------------

export const createSponsor: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const input = createSponsorSchema.parse(req.body);
    const sponsor = await eventsContentService.createSponsor(req.user.id, id, input);
    res.status(201).json(ok(sponsor));
  } catch (err) {
    next(err);
  }
};

export const updateSponsor: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id, sponsorId } = sponsorParamSchema.parse(req.params);
    const input = updateSponsorSchema.parse(req.body);
    const sponsor = await eventsContentService.updateSponsor(req.user.id, id, sponsorId, input);
    res.json(ok(sponsor));
  } catch (err) {
    next(err);
  }
};

export const deleteSponsor: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id, sponsorId } = sponsorParamSchema.parse(req.params);
    const result = await eventsContentService.deleteSponsor(req.user.id, id, sponsorId);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

// ---------------------------------------------------------------------------
// Ticket Types
// ---------------------------------------------------------------------------

export const createTicketType: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const input = createTicketTypeSchema.parse(req.body);
    const ticketType = await eventsContentService.createTicketType(req.user.id, id, input);
    res.status(201).json(ok(ticketType));
  } catch (err) {
    next(err);
  }
};

export const updateTicketType: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id, ticketTypeId } = ticketTypeParamSchema.parse(req.params);
    const input = updateTicketTypeSchema.parse(req.body);
    const ticketType = await eventsContentService.updateTicketType(
      req.user.id,
      id,
      ticketTypeId,
      input
    );
    res.json(ok(ticketType));
  } catch (err) {
    next(err);
  }
};

export const deleteTicketType: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id, ticketTypeId } = ticketTypeParamSchema.parse(req.params);
    const result = await eventsContentService.deleteTicketType(req.user.id, id, ticketTypeId);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};
