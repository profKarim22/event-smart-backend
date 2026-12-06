import type { RequestHandler } from "express";
import { ok } from "../../common/response.js";
import { idParamSchema } from "../../common/pagination.js";
import { categoriesService } from "./categories.service.js";
import {
  createCategorySchema,
  updateCategorySchema,
  venuesQuerySchema,
  createVenueSchema,
} from "./categories.schemas.js";

export const listCategories: RequestHandler = async (_req, res, next) => {
  try {
    const categories = await categoriesService.listCategories();
    res.json(ok(categories));
  } catch (err) {
    next(err);
  }
};

export const listVenues: RequestHandler = async (req, res, next) => {
  try {
    const query = venuesQuerySchema.parse(req.query);
    const venues = await categoriesService.listVenues(query);
    res.json(ok(venues));
  } catch (err) {
    next(err);
  }
};

export const createVenue: RequestHandler = async (req, res, next) => {
  try {
    const input = createVenueSchema.parse(req.body);
    const { venue, created } = await categoriesService.createVenue(req.user!.id, input);
    res.status(created ? 201 : 200).json(ok(venue));
  } catch (err) {
    next(err);
  }
};

export const createCategory: RequestHandler = async (req, res, next) => {
  try {
    const input = createCategorySchema.parse(req.body);
    const category = await categoriesService.createCategory(input);
    res.status(201).json(ok(category));
  } catch (err) {
    next(err);
  }
};

export const updateCategory: RequestHandler = async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const input = updateCategorySchema.parse(req.body);
    const category = await categoriesService.updateCategory(id, input);
    res.json(ok(category));
  } catch (err) {
    next(err);
  }
};

export const deleteCategory: RequestHandler = async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const result = await categoriesService.deleteCategory(id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};
