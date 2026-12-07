import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import { AppError } from "../errors.js";
import { verifyAccessToken } from "../security.js";
import { prisma } from "../../lib/prisma.js";
import type { RoleName } from "../../generated/prisma/client.js";

export interface AuthenticatedUser {
  id: number;
  email: string;
  name: string;
  role: RoleName;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

/**
 * Middleware: Verify Bearer JWT, check user status, and attach req.user.
 */
export const authenticate: RequestHandler = async (req, _res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new AppError(401, "UNAUTHORIZED", "Missing or invalid authorization token");
    }

    const token = authHeader.slice("Bearer ".length).trim();
    if (!token) {
      throw new AppError(401, "UNAUTHORIZED", "Missing authorization token");
    }

    let payload: { sub: number; role: string };
    try {
      payload = verifyAccessToken(token);
    } catch (err) {
      if (err instanceof jwt.TokenExpiredError) {
        throw new AppError(401, "TOKEN_EXPIRED", "Access token has expired");
      }
      throw new AppError(401, "UNAUTHORIZED", "Invalid access token");
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        name: true,
        status: true,
        role: {
          select: { name: true },
        },
      },
    });

    if (!user) {
      throw new AppError(401, "UNAUTHORIZED", "User no longer exists");
    }

    if (user.status === "SUSPENDED") {
      throw new AppError(403, "ACCOUNT_SUSPENDED", "Your account has been suspended");
    }

    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role.name,
    };

    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Middleware for public routes: if a valid Bearer token is present, attach req.user;
 * if the header is missing, invalid, expired, or the user is suspended, continue anonymously.
 * Never rejects the request.
 */
export const optionalAuthenticate: RequestHandler = (req, res, next) => {
  if (!req.headers.authorization) {
    next();
    return;
  }
  void authenticate(req, res, (err?: unknown) => {
    if (err) req.user = undefined;
    next();
  });
};
