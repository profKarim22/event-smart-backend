import type { RequestHandler } from "express";
import { ok } from "../../common/response.js";
import { authService } from "./auth.service.js";
import { authRecoveryService } from "./auth.recovery.service.js";
import {
  registerSchema,
  verifyEmailSchema,
  resendVerificationSchema,
  loginSchema,
  refreshTokenSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} from "./auth.schemas.js";

export const register: RequestHandler = async (req, res, next) => {
  try {
    const input = registerSchema.parse(req.body);
    const result = await authService.register(input);
    res.setHeader("Cache-Control", "no-store");
    res.status(201).json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const verifyEmail: RequestHandler = async (req, res, next) => {
  try {
    const input = verifyEmailSchema.parse(req.body);
    const result = await authRecoveryService.verifyEmail(input);
    res.setHeader("Cache-Control", "no-store");
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const resendVerification: RequestHandler = async (req, res, next) => {
  try {
    const input = resendVerificationSchema.parse(req.body);
    const result = await authRecoveryService.resendVerification(input);
    res.setHeader("Cache-Control", "no-store");
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const login: RequestHandler = async (req, res, next) => {
  try {
    const input = loginSchema.parse(req.body);
    const result = await authService.login(input);
    res.setHeader("Cache-Control", "no-store");
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const refresh: RequestHandler = async (req, res, next) => {
  try {
    const input = refreshTokenSchema.parse(req.body);
    const result = await authService.refresh(input);
    res.setHeader("Cache-Control", "no-store");
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const logout: RequestHandler = async (req, res, next) => {
  try {
    const input = refreshTokenSchema.parse(req.body);
    const result = await authService.logout(input);
    res.setHeader("Cache-Control", "no-store");
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const forgotPassword: RequestHandler = async (req, res, next) => {
  try {
    const input = forgotPasswordSchema.parse(req.body);
    const result = await authRecoveryService.forgotPassword(input);
    res.setHeader("Cache-Control", "no-store");
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const resetPassword: RequestHandler = async (req, res, next) => {
  try {
    const input = resetPasswordSchema.parse(req.body);
    const result = await authRecoveryService.resetPassword(input);
    res.setHeader("Cache-Control", "no-store");
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};
