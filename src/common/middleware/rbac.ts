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
 * Returns true if the role has the permission slug. Uses the 60s in-memory cache.
 */
export async function roleHasPermission(role: RoleName, slug: string): Promise<boolean> {
  const now = Date.now();
  const cached = permissionsCache.get(role);
  if (cached && cached.expiresAt > now) {
    return cached.permissions.has(slug);
  }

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

  const perms = new Set<string>(roleRecord?.permissions.map((rp) => rp.permission.slug) ?? []);
  permissionsCache.set(role, { permissions: perms, expiresAt: now + ROLE_PERMISSIONS_TTL_MS });
  return perms.has(slug);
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

      if (!(await roleHasPermission(req.user.role, slug))) {
        throw new AppError(403, "FORBIDDEN", `Missing required permission: ${slug}`);
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
