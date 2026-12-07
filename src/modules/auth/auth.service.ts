import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import {
  hashPassword,
  verifyPassword,
  generateRandomToken,
  hashToken,
  signAccessToken,
} from "../../common/security.js";
import { mailer } from "../../lib/mailer.js";
import { env } from "../../config/env.js";
import type { RoleName } from "../../generated/prisma/client.js";
import type {
  RegisterInput,
  LoginInput,
  RefreshTokenInput,
} from "./auth.schemas.js";

const VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export class AuthService {
  /**
   * Register a new user and matching role profile in one atomic transaction.
   */
  async register(input: RegisterInput) {
    const existing = await prisma.user.findUnique({
      where: { email: input.email.toLowerCase() },
    });

    if (existing) {
      throw new AppError(409, "EMAIL_ALREADY_EXISTS", "An account with this email already exists");
    }

    const role = await prisma.role.findUnique({
      where: { name: input.role as RoleName },
    });

    if (!role) {
      throw new AppError(400, "INVALID_ROLE", `Role ${input.role} does not exist`);
    }

    const passwordHashed = await hashPassword(input.password);
    const rawVerificationToken = generateRandomToken(32);
    const tokenHash = hashToken(rawVerificationToken);
    const expiresAt = new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS);

    await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: input.email.toLowerCase(),
          passwordHash: passwordHashed,
          name: input.name,
          phone: input.phone,
          roleId: role.id,
          status: "PENDING_VERIFICATION",
        },
      });

      if (input.role === "ATTENDEE") {
        await tx.customer.create({
          data: { userId: user.id },
        });
      } else if (input.role === "ORGANIZER") {
        await tx.organizer.create({
          data: {
            userId: user.id,
            organizationName: input.name,
          },
        });
      } else if (input.role === "VENDOR") {
        await tx.executionCompany.create({
          data: {
            userId: user.id,
            companyName: input.name,
            contactPerson: input.name,
            location: "Not specified",
          },
        });
      }

      await tx.emailVerificationToken.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt,
        },
      });
    });

    // Notify user via mailer (async, non-blocking for registration flow)
    mailer
      .sendVerificationEmail(input.email.toLowerCase(), input.name, rawVerificationToken)
      .catch((err) => {
        console.error("Failed to send verification email:", err);
      });

    return {
      message: "Registration successful. Please check your email to verify your account.",
    };
  }



  /**
   * Authenticate user, issue access token and refresh token.
   */
  async login(input: LoginInput) {
    const user = await prisma.user.findUnique({
      where: { email: input.email.toLowerCase() },
      include: {
        role: {
          select: { name: true },
        },
      },
    });

    if (!user) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
    }

    const isValid = await verifyPassword(user.passwordHash, input.password);
    if (!isValid) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
    }

    if (user.status === "PENDING_VERIFICATION") {
      throw new AppError(
        403,
        "EMAIL_NOT_VERIFIED",
        "Please verify your email address before logging in"
      );
    }

    if (user.status === "SUSPENDED") {
      throw new AppError(403, "ACCOUNT_SUSPENDED", "Your account has been suspended");
    }

    const accessToken = signAccessToken(user.id, user.role.name);

    const rawRefreshToken = generateRandomToken(40);
    const refreshTokenHash = hashToken(rawRefreshToken);
    const expiresAt = new Date(Date.now() + env.REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000);

    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: refreshTokenHash,
        expiresAt,
      },
    });

    return {
      accessToken,
      refreshToken: rawRefreshToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role.name,
      },
    };
  }

  /**
   * Refresh token rotation: revokes the used token and issues a new pair.
   * If a revoked token is presented, detects token reuse and invalidates all user tokens.
   */
  async refresh(input: RefreshTokenInput) {
    const tokenHash = hashToken(input.refreshToken);

    const record = await prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: {
        user: {
          include: {
            role: { select: { name: true } },
          },
        },
      },
    });

    if (!record) {
      throw new AppError(401, "INVALID_TOKEN", "Invalid refresh token");
    }

    // Token reuse detection: if the token is already revoked, an attacker or compromised client
    // is attempting to use an old token. Invalidate ALL refresh tokens for this user.
    if (record.revokedAt !== null) {
      await prisma.refreshToken.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new AppError(
        401,
        "TOKEN_REVOKED",
        "Refresh token has been revoked. All active sessions have been invalidated due to suspected reuse."
      );
    }

    if (record.expiresAt < new Date()) {
      throw new AppError(401, "TOKEN_EXPIRED", "Refresh token has expired");
    }

    if (record.user.status === "SUSPENDED") {
      throw new AppError(403, "ACCOUNT_SUSPENDED", "Your account has been suspended");
    }

    const newAccessToken = signAccessToken(record.user.id, record.user.role.name);
    const newRawRefreshToken = generateRandomToken(40);
    const newRefreshTokenHash = hashToken(newRawRefreshToken);
    const newExpiresAt = new Date(Date.now() + env.REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000);

    await prisma.$transaction(async (tx) => {
      // Revoke the old token
      await tx.refreshToken.update({
        where: { id: record.id },
        data: { revokedAt: new Date() },
      });

      // Insert new refresh token
      await tx.refreshToken.create({
        data: {
          userId: record.userId,
          tokenHash: newRefreshTokenHash,
          expiresAt: newExpiresAt,
        },
      });
    });

    return {
      accessToken: newAccessToken,
      refreshToken: newRawRefreshToken,
    };
  }

  /**
   * Revoke the presented refresh token. Always succeeds.
   */
  async logout(input: RefreshTokenInput) {
    const tokenHash = hashToken(input.refreshToken);

    await prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    return {
      message: "Logged out successfully",
    };
  }

}

export const authService = new AuthService();
