import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { mailer } from "../../lib/mailer.js";
import { generateRandomToken, hashPassword, hashToken } from "../../common/security.js";
import { toSkipTake, type PageMeta } from "../../common/pagination.js";
import { Prisma, type RoleName } from "../../generated/prisma/client.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";
import type {
  AdminUsersQuery,
  UpdateUserStatusInput,
  AdminCreateUserInput,
} from "./users.schemas.js";

const ADMIN_USER_SELECT = {
  id: true,
  email: true,
  name: true,
  phone: true,
  status: true,
  emailVerifiedAt: true,
  createdAt: true,
  updatedAt: true,
  role: {
    select: { id: true, name: true },
  },
  customer: {
    select: { city: true },
  },
  organizer: {
    select: { organizationName: true },
  },
  executionCompany: {
    select: { companyName: true, verificationStatus: true },
  },
} as const;

export class UsersAdminService {
  /**
   * Admin list of users with filters, pagination, and role-specific profile details.
   * Newest first. Never exposes password hashes.
   */
  async listAdminUsers(query: AdminUsersQuery) {
    const { role, status, q } = query;
    const { skip, take } = toSkipTake(query);

    const where: Prisma.UserWhereInput = {};
    if (role) {
      where.role = { name: role };
    }
    if (status) {
      where.status = status;
    }
    if (q && q.trim().length > 0) {
      const term = q.trim();
      where.OR = [{ email: { contains: term } }, { name: { contains: term } }];
    }

    const [total, users] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take,
        select: ADMIN_USER_SELECT,
      }),
    ]);

    const meta: PageMeta = { page: query.page, limit: query.limit, total };
    return { items: users, meta };
  }

  /**
   * Admin creates a user directly (ACTIVE, emailVerifiedAt set, role profile created).
   * If password is omitted, stores a random unusable hash and emails a 48h set-password link.
   */
  async adminCreateUser(actorAdminId: number, input: AdminCreateUserInput) {
    const email = input.email.toLowerCase();

    const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (existing) {
      throw new AppError(409, "EMAIL_ALREADY_EXISTS", "An account with this email already exists");
    }

    const role = await prisma.role.findUnique({ where: { name: input.role as RoleName } });
    if (!role) {
      throw new AppError(500, "ROLE_NOT_FOUND", `Role ${input.role} is not configured`);
    }

    const rawPassword = input.password ?? generateRandomToken(32);
    const passwordHash = await hashPassword(rawPassword);
    const needsSetPasswordEmail = !input.password;
    const rawResetToken = needsSetPasswordEmail ? generateRandomToken(32) : null;
    const resetTokenHash = rawResetToken ? hashToken(rawResetToken) : null;
    const resetExpiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000); // 48 hours

    let created;
    try {
      created = await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            email,
            passwordHash,
            name: input.name,
            phone: input.phone ?? null,
            roleId: role.id,
            status: "ACTIVE",
            emailVerifiedAt: new Date(),
            ...(input.role === "ATTENDEE" ? { customer: { create: {} } } : {}),
            ...(input.role === "ORGANIZER"
              ? { organizer: { create: { organizationName: input.name } } }
              : {}),
            ...(input.role === "VENDOR"
              ? {
                  executionCompany: {
                    create: {
                      companyName: input.name,
                      contactPerson: input.name,
                      location: "",
                      verificationStatus: "PENDING",
                    },
                  },
                }
              : {}),
          },
          select: ADMIN_USER_SELECT,
        });

        if (resetTokenHash) {
          await tx.passwordResetToken.create({
            data: {
              userId: user.id,
              tokenHash: resetTokenHash,
              expiresAt: resetExpiresAt,
            },
          });
        }

        return user;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new AppError(
          409,
          "EMAIL_ALREADY_EXISTS",
          "An account with this email already exists"
        );
      }
      throw err;
    }

    if (rawResetToken) {
      await mailer
        .sendPasswordResetEmail(created.email, created.name, rawResetToken)
        .catch(() => {});
    }

    if (input.role === "ADMIN") {
      const otherAdmins = await prisma.user.findMany({
        where: {
          role: { name: "ADMIN" },
          status: "ACTIVE",
          id: { notIn: [actorAdminId, created.id] },
        },
        select: { id: true },
      });
      const recipientIds = otherAdmins.map((a) => a.id);
      if (recipientIds.length > 0) {
        await notificationsService
          .notifyMany(recipientIds, {
            type: NotificationType.ADMIN_CREATED,
            ...notificationTemplates.adminCreatedAdmins(created.email, created.id),
          })
          .catch(() => {});
      }
    }

    return created;
  }

  /**
   * Admin status update (ACTIVE or SUSPENDED).
   * - Cannot suspend self (409)
   * - Cannot suspend an ADMIN (409)
   * - Suspending revokes all refresh tokens in the same transaction
   * - Activating sets ACTIVE if emailVerifiedAt is set, otherwise PENDING_VERIFICATION
   */
  async updateUserStatus(adminUserId: number, targetUserId: number, input: UpdateUserStatusInput) {
    if (adminUserId === targetUserId) {
      throw new AppError(409, "CANNOT_MODIFY_SELF", "An admin cannot change their own status");
    }

    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
      include: {
        role: { select: { id: true, name: true } },
      },
    });

    if (!targetUser) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }

    if (targetUser.role.name === "ADMIN") {
      throw new AppError(
        409,
        "CANNOT_SUSPEND_ADMIN",
        "An ADMIN account cannot be suspended through this endpoint"
      );
    }

    if (input.status === "SUSPENDED") {
      return prisma.$transaction(async (tx) => {
        // Revoke all refresh tokens in the same transaction
        await tx.refreshToken.updateMany({
          where: { userId: targetUserId, revokedAt: null },
          data: { revokedAt: new Date() },
        });

        const updated = await tx.user.update({
          where: { id: targetUserId },
          data: { status: "SUSPENDED" },
          select: {
            id: true,
            email: true,
            name: true,
            phone: true,
            status: true,
            emailVerifiedAt: true,
            createdAt: true,
            updatedAt: true,
            role: { select: { id: true, name: true } },
          },
        });

        return updated;
      });
    } else {
      // Activating sets ACTIVE if email_verified_at is set, otherwise PENDING_VERIFICATION
      const nextStatus = targetUser.emailVerifiedAt !== null ? "ACTIVE" : "PENDING_VERIFICATION";

      const updated = await prisma.user.update({
        where: { id: targetUserId },
        data: { status: nextStatus },
        select: {
          id: true,
          email: true,
          name: true,
          phone: true,
          status: true,
          emailVerifiedAt: true,
          createdAt: true,
          updatedAt: true,
          role: { select: { id: true, name: true } },
        },
      });

      return updated;
    }
  }
}

export const usersAdminService = new UsersAdminService();
