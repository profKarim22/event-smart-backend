import { Router } from "express";
import { authenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import {
  listCategories,
  listVenues,
  createCategory,
  updateCategory,
  deleteCategory,
} from "./categories.controller.js";

export const publicCategoriesRouter = Router();
publicCategoriesRouter.get("/categories", listCategories);
publicCategoriesRouter.get("/venues", listVenues);

export const adminCategoriesRouter = Router();
adminCategoriesRouter.use(authenticate, requirePermission("events.approve"));
adminCategoriesRouter.get("/", listCategories);
adminCategoriesRouter.post("/", createCategory);
adminCategoriesRouter.patch("/:id", updateCategory);
adminCategoriesRouter.delete("/:id", deleteCategory);
