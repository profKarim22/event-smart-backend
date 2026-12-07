import type { RequestHandler } from "express";
import { ok } from "../../common/response.js";
import { AppError } from "../../common/errors.js";
import { idParamSchema } from "../../common/pagination.js";
import { usersService } from "./users.service.js";
import { usersAdminService } from "./users.admin.service.js";
import {
  updateMeSchema,
  adminUsersQuerySchema,
  updateUserStatusSchema,
  changePasswordSchema,
  adminCreateUserSchema,
} from "./users.schemas.js";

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

export const getAdminUsers: RequestHandler = async (req, res, next) => {
  try {
    const query = adminUsersQuerySchema.parse(req.query);
    const result = await usersAdminService.listAdminUsers(query);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const patchUserStatus: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    }
    const { id } = idParamSchema.parse(req.params);
    const input = updateUserStatusSchema.parse(req.body);
    const result = await usersAdminService.updateUserStatus(req.user.id, id, input);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const postAdminUser: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    }
    const input = adminCreateUserSchema.parse(req.body);
    const created = await usersAdminService.adminCreateUser(req.user.id, input);
    res.setHeader("Cache-Control", "no-store");
    res.status(201).json(ok(created));
  } catch (err) {
    next(err);
  }
};

export const changePassword: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    }
    const input = changePasswordSchema.parse(req.body);
    const result = await usersService.changePassword(req.user.id, input);
    res.setHeader("Cache-Control", "no-store");
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

