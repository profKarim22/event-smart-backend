import type { RequestHandler } from "express";
import { ok } from "../../common/response.js";
import { AppError } from "../../common/errors.js";
import { idParamSchema } from "../../common/pagination.js";
import { eventsService } from "./events.service.js";
import { eventsDiscoveryService } from "./events.discovery.service.js";
import { eventsCancelService } from "./events.cancel.service.js";
import {
  createEventSchema,
  updateEventSchema,
  cancelEventSchema,
  reviewEventSchema,
  publicEventsQuerySchema,
  statusListQuerySchema,
} from "./events.schemas.js";

export const listPublicEvents: RequestHandler = async (req, res, next) => {
  try {
    const query = publicEventsQuerySchema.parse(req.query);
    const { items, meta } = await eventsDiscoveryService.listPublic(query);
    res.json(ok(items, meta));
  } catch (err) {
    next(err);
  }
};

export const getEventById: RequestHandler = async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const event = await eventsDiscoveryService.getById(id, req.user);
    res.json(ok(event));
  } catch (err) {
    next(err);
  }
};

export const createEvent: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const input = createEventSchema.parse(req.body);
    const event = await eventsService.create(req.user.id, input);
    res.status(201).json(ok(event));
  } catch (err) {
    next(err);
  }
};

export const updateEvent: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const input = updateEventSchema.parse(req.body);
    const event = await eventsService.update(req.user.id, id, input);
    res.json(ok(event));
  } catch (err) {
    next(err);
  }
};

export const submitEvent: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const event = await eventsService.submit(req.user.id, id);
    res.json(ok(event));
  } catch (err) {
    next(err);
  }
};

export const publishEvent: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const event = await eventsService.publish(req.user.id, id);
    res.json(ok(event));
  } catch (err) {
    next(err);
  }
};

export const cancelEvent: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const { reason } = cancelEventSchema.parse(req.body);
    const isAdmin = req.user.role === "ADMIN";
    const { event, summary } = await eventsCancelService.cancel(req.user.id, id, reason, isAdmin);
    res.json(
      ok({
        ...event,
        cascadeSummary: summary,
        bookingsCancelled: summary.bookingsCancelled,
        ticketsCancelled: summary.ticketsCancelled,
        paymentsRefunded: summary.paymentsRefunded,
        bookingsLeftUntouched: summary.bookingsLeftUntouched,
        rfqsClosed: summary.rfqsClosed,
        quotationsRejected: summary.quotationsRejected,
        contractsCancelled: summary.contractsCancelled,
        ordersCancelled: summary.ordersCancelled,
        ordersLeftInProgress: summary.ordersLeftInProgress,
      })
    );
  } catch (err) {
    next(err);
  }
};

export const listOrganizerEvents: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const query = statusListQuerySchema.parse(req.query);
    const { items, meta } = await eventsService.listOwn(req.user.id, query);
    res.json(ok(items, meta));
  } catch (err) {
    next(err);
  }
};

export const listAdminEvents: RequestHandler = async (req, res, next) => {
  try {
    const query = statusListQuerySchema.parse(req.query);
    const { items, meta } = await eventsService.adminList(query);
    res.json(ok(items, meta));
  } catch (err) {
    next(err);
  }
};

export const reviewEvent: RequestHandler = async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const input = reviewEventSchema.parse(req.body);
    const event = await eventsService.review(id, input);
    res.json(ok(event));
  } catch (err) {
    next(err);
  }
};
