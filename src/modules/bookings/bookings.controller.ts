import type { RequestHandler } from "express";
import { ok } from "../../common/response.js";
import { AppError } from "../../common/errors.js";
import { idParamSchema } from "../../common/pagination.js";
import { bookingsService } from "./bookings.service.js";
import { bookingsPaymentService } from "./bookings.payment.service.js";
import { waitingListService } from "./waitingList.service.js";
import {
  createBookingSchema,
  payBookingSchema,
  listBookingsQuerySchema,
  listTicketsQuerySchema,
} from "./bookings.schemas.js";

export const createBooking: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const input = createBookingSchema.parse(req.body);
    const booking = await bookingsService.createBooking(req.user.id, input);
    res.status(201).json(ok(booking));
  } catch (err) {
    next(err);
  }
};

export const listBookings: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const query = listBookingsQuerySchema.parse(req.query);
    const { items, meta } = await bookingsService.listOwn(req.user.id, query);
    res.json(ok(items, meta));
  } catch (err) {
    next(err);
  }
};

export const getBookingById: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const booking = await bookingsService.getById(req.user.id, id);
    res.json(ok(booking));
  } catch (err) {
    next(err);
  }
};

export const payBooking: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const input = payBookingSchema.parse(req.body);
    const result = await bookingsPaymentService.payBooking(req.user.id, id, input);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const cancelBooking: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const result = await bookingsPaymentService.cancelBooking(req.user.id, id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const listMyTickets: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const query = listTicketsQuerySchema.parse(req.query);
    const { items, meta } = await bookingsService.listMyTickets(req.user.id, query);
    res.json(ok(items, meta));
  } catch (err) {
    next(err);
  }
};

export const getTicketQr: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const result = await bookingsService.getTicketQr(req.user.id, id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const joinWaitingList: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const result = await waitingListService.join(req.user.id, id);
    res.status(201).json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const leaveWaitingList: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const result = await waitingListService.leave(req.user.id, id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};
