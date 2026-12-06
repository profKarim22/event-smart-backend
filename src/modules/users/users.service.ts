import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { mailer } from "../../lib/mailer.js";
import { env } from "../../config/env.js";
import {
  generateRandomToken,
  hashPassword,
  hashToken,
  signAccessToken,
  verifyPassword,
} from "../../common/security.js";
import { toSkipTake, type PageMeta } from "../../common/pagination.js";
import { Prisma, type RoleName } from "../../generated/prisma/client.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";
import type {
  UpdateMeInput,
  AdminUsersQuery,
  UpdateUserStatusInput,
  ChangePasswordInput,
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

export class UsersService {
  /**
   * Retrieve current user profile and role details.
   */
  async getMe(userId: number) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        phone: true,
        status: true,
        emailVerifiedAt: true,
        createdAt: true,
        updatedAt: true,
        role: {
          select: {
            id: true,
            name: true,
          },
        },
        customer: true,
        organizer: true,
        executionCompany: true,
      },
    });

    if (!user) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }

    // Return the user with role name and role-relevant profile
    let profile: unknown = null;
    if (user.role.name === "ATTENDEE") {
      profile = user.customer;
    } else if (user.role.name === "ORGANIZER") {
      profile = user.organizer;
    } else if (user.role.name === "VENDOR") {
      profile = user.executionCompany;
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      phone: user.phone,
      status: user.status,
      role: user.role.name,
      emailVerifiedAt: user.emailVerifiedAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      profile,
      // Also provide the raw profile objects for full clarity
      customer: user.customer,
      organizer: user.organizer,
      executionCompany: user.executionCompany,
    };
  }

  /**
   * Update current user details and role-specific profile fields.
   */
  async updateMe(userId: number, role: RoleName, input: UpdateMeInput) {
    await prisma.$transaction(async (tx) => {
      // 1. Update base user fields
      const userUpdate: { name?: string; phone?: string | null } = {};
      if (input.name !== undefined) userUpdate.name = input.name;
      if (input.phone !== undefined) userUpdate.phone = input.phone;

      if (Object.keys(userUpdate).length > 0) {
        await tx.user.update({
          where: { id: userId },
          data: userUpdate,
        });
      }

      // 2. Update role-specific profile fields
      if (role === "ATTENDEE") {
        const customerData: { preferencesJson?: any; city?: string | null } = {};
        const pref = input.preferencesJson !== undefined ? input.preferencesJson : input.preferences_json;
        if (pref !== undefined) {
          customerData.preferencesJson = pref;
        }
        if (input.city !== undefined) {
          customerData.city = input.city;
        }

        if (Object.keys(customerData).length > 0) {
          await tx.customer.upsert({
            where: { userId },
            create: { userId, ...customerData },
            update: customerData,
          });
        }
      } else if (role === "ORGANIZER") {
        const organizerData: {
          organizationName?: string;
          bio?: string | null;
          website?: string | null;
          logoPath?: string | null;
        } = {};
        const orgName = input.organizationName ?? input.organization_name;
        if (orgName !== undefined) {
          organizerData.organizationName = orgName;
        }
        if (input.bio !== undefined) {
          organizerData.bio = input.bio;
        }
        if (input.website !== undefined) {
          organizerData.website = input.website;
        }
        const logo = input.logoPath !== undefined ? input.logoPath : input.logo_path;
        if (logo !== undefined) {
          organizerData.logoPath = logo;
        }

        if (Object.keys(organizerData).length > 0) {
          await tx.organizer.upsert({
            where: { userId },
            create: {
              userId,
              organizationName: orgName ?? input.name ?? "Organization",
              ...organizerData,
            },
            update: organizerData,
          });
        }
      } else if (role === "VENDOR") {
        const companyData: {
          companyName?: string;
          contactPerson?: string;
          location?: string;
          serviceAreasJson?: any;
          commercialRegisterPath?: string | null;
          taxCardPath?: string | null;
        } = {};
        const compName = input.companyName ?? input.company_name;
        const contPerson = input.contactPerson ?? input.contact_person;
        const sAreas = input.serviceAreasJson !== undefined ? input.serviceAreasJson : input.service_areas_json;
        const crPath = input.commercialRegisterPath !== undefined ? input.commercialRegisterPath : input.commercial_register_path;
        const tcPath = input.taxCardPath !== undefined ? input.taxCardPath : input.tax_card_path;

        if (compName !== undefined) companyData.companyName = compName;
        if (contPerson !== undefined) companyData.contactPerson = contPerson;
        if (input.location !== undefined) companyData.location = input.location;
        if (sAreas !== undefined) companyData.serviceAreasJson = sAreas;
        if (crPath !== undefined) companyData.commercialRegisterPath = crPath;
        if (tcPath !== undefined) companyData.taxCardPath = tcPath;

        if (Object.keys(companyData).length > 0) {
          await tx.executionCompany.upsert({
            where: { userId },
            create: {
              userId,
              companyName: compName ?? input.name ?? "Company",
              contactPerson: contPerson ?? input.name ?? "Contact Person",
              location: input.location ?? "Not specified",
              ...companyData,
            },
            update: companyData,
          });
        }
      }
    });

    return this.getMe(userId);
  }

  /**
   * Change current user's password:
   * - Verifies currentPassword (401 INVALID_CREDENTIALS if wrong)
   * - Updates passwordHash with Argon2id
   * - Revokes ALL existing refresh tokens and issues a fresh token pair in one transaction
   * - Sends confirmation email (failure-isolated, never includes passwords)
   */
  async changePassword(userId: number, input: ChangePasswordInput) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        passwordHash: true,
        role: { select: { name: true } },
      },
    });
    if (!user) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }

    const isValid = await verifyPassword(user.passwordHash, input.currentPassword);
    if (!isValid) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Current password is incorrect");
    }

    const newHash = await hashPassword(input.newPassword);
    const accessToken = signAccessToken(user.id, user.role.name);
    const rawRefreshToken = generateRandomToken(40);
    const refreshTokenHash = hashToken(rawRefreshToken);
    const expiresAt = new Date(Date.now() + env.REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000);
    const now = new Date();

    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { passwordHash: newHash },
      });
      await tx.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.refreshToken.create({
        data: {
          userId,
          tokenHash: refreshTokenHash,
          expiresAt,
        },
      });
    });

    try {
      await mailer.sendEmail({
        to: user.email,
        subject: "SmartEvent - Your password was changed",
        text: `Hello ${user.name},\n\nYour SmartEvent account password was just changed. If you did not perform this change, please reset your password immediately.`,
      });
    } catch (mailErr) {
      console.error("[Users] Failed to send password changed email:", mailErr);
    }

    return {
      accessToken,
      refreshToken: rawRefreshToken,
    };
  }

  /**
   * Admin list of users with filters, pagination, and role-specific profile details.
   * Newest first. Never exposes password hashes.
   */
  async listAdminUsers(query: AdminUsersQuery) {
    const { role, status, q } = query;
    const { skip, take } = toSkipTake(query);

    const where: any = {};
    if (role) {
      where.role = { name: role };
    }
    if (status) {
      where.status = status;
    }
    if (q && q.trim().length > 0) {
      const term = q.trim();
      where.OR = [
        { email: { contains: term } },
        { name: { contains: term } },
      ];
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
        throw new AppError(409, "EMAIL_ALREADY_EXISTS", "An account with this email already exists");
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
      throw new AppError(409, "CANNOT_SUSPEND_ADMIN", "An ADMIN account cannot be suspended through this endpoint");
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

export const usersService = new UsersService();

