import type { RequestHandler } from "express";
import { AppError } from "../errors.js";
import { prisma } from "../../lib/prisma.js";
import type { RoleName } from "../../generated/prisma/client.js";

interface RolePermissionsCacheEntry {
  permissions: Set<string>;
  expiresAt: number;
}

const ROLE_PERMISSIONS_TTL_MS = 60 * 1000; // 60 seconds TTL cache
const permissionsCache = new Map<RoleName, RolePermissionsCacheEntry>();

/**
 * Invalidate the in-memory permissions cache (e.g. for testing or role updates).
 */
export function clearPermissionsCache(): void {
  permissionsCache.clear();
}

/**
 * Middleware: require that the authenticated user possesses one of the specified roles.
 */
export function requireRole(...roles: RoleName[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new AppError(401, "UNAUTHORIZED", "Authentication required"));
    }

    if (!roles.includes(req.user.role)) {
      return next(
        new AppError(403, "FORBIDDEN", "You do not have the required role to access this resource")
      );
    }

    next();
  };
}

/**
 * Middleware: require that the authenticated user's role has the specified permission slug.
 * Permissions are cached in-memory per role for 60 seconds to minimize database queries.
 */
export function requirePermission(slug: string): RequestHandler {
  return async (req, _res, next) => {
    try {
      if (!req.user) {
        throw new AppError(401, "UNAUTHORIZED", "Authentication required");
      }

      const role = req.user.role;
      const now = Date.now();
      const cached = permissionsCache.get(role);

      let perms: Set<string>;
      if (cached && cached.expiresAt > now) {
        perms = cached.permissions;
      } else {
        const roleRecord = await prisma.role.findUnique({
          where: { name: role },
          include: {
            permissions: {
              include: {
                permission: {
                  select: { slug: true },
                },
              },
            },
          },
        });

        perms = new Set<string>(
          roleRecord?.permissions.map((rp) => rp.permission.slug) ?? []
        );

        permissionsCache.set(role, {
          permissions: perms,
          expiresAt: now + ROLE_PERMISSIONS_TTL_MS,
        });
      }

      if (!perms.has(slug)) {
        throw new AppError(
          403,
          "FORBIDDEN",
          `Missing required permission: ${slug}`
        );
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
