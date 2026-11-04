import type { RequestHandler } from "express";
import { ok } from "../../common/response.js";
import { AppError } from "../../common/errors.js";
import { idParamSchema } from "../../common/pagination.js";
import { reviewsService } from "./reviews.service.js";
import {
  createEventReviewSchema,
  createCompanyReviewSchema,
  updateReviewSchema,
  listReviewsQuerySchema,
} from "./reviews.schemas.js";

export const postEventReview: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id: eventId } = idParamSchema.parse(req.params);
    const input = createEventReviewSchema.parse(req.body);
    const review = await reviewsService.createEventReview(eventId, req.user.id, input);
    res.status(201).json(ok(review));
  } catch (err) {
    next(err);
  }
};

export const postCompanyReview: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id: companyId } = idParamSchema.parse(req.params);
    const input = createCompanyReviewSchema.parse(req.body);
    const review = await reviewsService.createCompanyReview(companyId, req.user.id, input);
    res.status(201).json(ok(review));
  } catch (err) {
    next(err);
  }
};

export const patchReview: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const input = updateReviewSchema.parse(req.body);
    const review = await reviewsService.updateReview(id, req.user.id, input);
    res.json(ok(review));
  } catch (err) {
    next(err);
  }
};

export const deleteReview: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const result = await reviewsService.deleteReview(id, req.user.id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const deleteReviewAdmin: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const { id } = idParamSchema.parse(req.params);
    const result = await reviewsService.deleteReviewAdmin(id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const getEventReviews: RequestHandler = async (req, res, next) => {
  try {
    const { id: eventId } = idParamSchema.parse(req.params);
    const query = listReviewsQuerySchema.parse(req.query);
    const { items, meta } = await reviewsService.listEventReviews(eventId, query, req.user as any);
    res.json(ok(items, meta));
  } catch (err) {
    next(err);
  }
};

export const getCompanyReviews: RequestHandler = async (req, res, next) => {
  try {
    const { id: companyId } = idParamSchema.parse(req.params);
    const query = listReviewsQuerySchema.parse(req.query);
    const { items, meta } = await reviewsService.listCompanyReviews(companyId, query, req.user as any);
    res.json(ok(items, meta));
  } catch (err) {
    next(err);
  }
};

export const getVendorOwnReviews: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    const query = listReviewsQuerySchema.parse(req.query);
    const { items, meta } = await reviewsService.listVendorOwnReviews(req.user.id, query);
    res.json(ok(items, meta));
  } catch (err) {
    next(err);
  }
};

