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
  VerifyEmailInput,
  ResendVerificationInput,
  LoginInput,
  RefreshTokenInput,
  ForgotPasswordInput,
  ResetPasswordInput,
} from "./auth.schemas.js";

const VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const PASSWORD_RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const RESEND_VERIFICATION_COOLDOWN_MS = 60 * 1000; // 60 seconds
const GENERIC_RESEND_VERIFICATION_MESSAGE =
  "If an unverified account exists for that email, a new verification link has been sent.";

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
   * Verify email address using the raw token sent to the user.
   */
  async verifyEmail(input: VerifyEmailInput) {
    const tokenHash = hashToken(input.token);

    const tokenRecord = await prisma.emailVerificationToken.findUnique({
      where: { tokenHash },
    });

    if (!tokenRecord || tokenRecord.usedAt !== null) {
      throw new AppError(
        400,
        "INVALID_TOKEN",
        "Verification token is invalid or has already been used"
      );
    }

    if (tokenRecord.expiresAt < new Date()) {
      throw new AppError(400, "TOKEN_EXPIRED", "Verification token has expired");
    }

    await prisma.$transaction(async (tx) => {
      await tx.emailVerificationToken.update({
        where: { id: tokenRecord.id },
        data: { usedAt: new Date() },
      });

      await tx.user.update({
        where: { id: tokenRecord.userId },
        data: {
          status: "ACTIVE",
          emailVerifiedAt: new Date(),
        },
      });
    });

    return {
      message: "Email verified successfully. You can now log in.",
    };
  }

  /**
   * Re-send email verification link for PENDING_VERIFICATION accounts.
   * Always returns the exact same 200 payload regardless of whether the email exists,
   * is already verified, or is within the 60-second cooldown window.
   */
  async resendVerification(input: ResendVerificationInput) {
    const email = input.email.toLowerCase();
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, name: true, status: true },
    });

    // Always generate a candidate token + hash so timing stays uniform across branches
    const rawToken = generateRandomToken(32);
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS);

    if (user && user.status === "PENDING_VERIFICATION") {
      const cooldownMs = process.env.RESEND_VERIFICATION_COOLDOWN_MS
        ? Number(process.env.RESEND_VERIFICATION_COOLDOWN_MS)
        : RESEND_VERIFICATION_COOLDOWN_MS;

      const latestToken = await prisma.emailVerificationToken.findFirst({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });

      const elapsedMs = latestToken
        ? Date.now() - latestToken.createdAt.getTime()
        : Number.POSITIVE_INFINITY;

      if (elapsedMs >= cooldownMs) {
        const now = new Date();
        await prisma.$transaction(async (tx) => {
          await tx.emailVerificationToken.updateMany({
            where: { userId: user.id, usedAt: null },
            data: { usedAt: now },
          });
          await tx.emailVerificationToken.create({
            data: {
              userId: user.id,
              tokenHash,
              expiresAt,
            },
          });
        });

        try {
          await mailer.sendVerificationEmail(user.email, user.name, rawToken);
        } catch (err) {
          console.error("Failed to resend verification email:", err);
        }
      }
    }

    return {
      message: GENERIC_RESEND_VERIFICATION_MESSAGE,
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

  /**
   * Request password reset instructions. Always returns generic success message to prevent user enumeration.
   */
  async forgotPassword(input: ForgotPasswordInput) {
    const user = await prisma.user.findUnique({
      where: { email: input.email.toLowerCase() },
    });

    if (user && user.status !== "SUSPENDED") {
      const rawToken = generateRandomToken(32);
      const tokenHash = hashToken(rawToken);
      const expiresAt = new Date(Date.now() + PASSWORD_RESET_TOKEN_TTL_MS);

      await prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt,
        },
      });

      mailer
        .sendPasswordResetEmail(user.email, user.name, rawToken)
        .catch((err) => {
          console.error("Failed to send password reset email:", err);
        });
    }

    return {
      message: "If an account with that email exists, password reset instructions have been sent.",
    };
  }

  /**
   * Reset user password using token. Revokes all active refresh tokens.
   */
  async resetPassword(input: ResetPasswordInput) {
    const tokenHash = hashToken(input.token);

    const tokenRecord = await prisma.passwordResetToken.findUnique({
      where: { tokenHash },
    });

    if (!tokenRecord || tokenRecord.usedAt !== null) {
      throw new AppError(
        400,
        "INVALID_TOKEN",
        "Password reset token is invalid or has already been used"
      );
    }

    if (tokenRecord.expiresAt < new Date()) {
      throw new AppError(400, "TOKEN_EXPIRED", "Password reset token has expired");
    }

    const newPasswordHashed = await hashPassword(input.newPassword);

    await prisma.$transaction(async (tx) => {
      // 1. Update user password
      await tx.user.update({
        where: { id: tokenRecord.userId },
        data: { passwordHash: newPasswordHashed },
      });

      // 2. Mark reset token as used
      await tx.passwordResetToken.update({
        where: { id: tokenRecord.id },
        data: { usedAt: new Date() },
      });

      // 3. Invalidate all active sessions for security
      await tx.refreshToken.updateMany({
        where: { userId: tokenRecord.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });

    return {
      message: "Password has been reset successfully. You can now log in with your new password.",
    };
  }
}

export const authService = new AuthService();
