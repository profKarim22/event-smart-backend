import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import {
  hashPassword,
  generateRandomToken,
  hashToken,
} from "../../common/security.js";
import { mailer } from "../../lib/mailer.js";
import type {
  VerifyEmailInput,
  ResendVerificationInput,
  ForgotPasswordInput,
  ResetPasswordInput,
} from "./auth.schemas.js";

const VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const PASSWORD_RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const RESEND_VERIFICATION_COOLDOWN_MS = 60 * 1000; // 60 seconds
const GENERIC_RESEND_VERIFICATION_MESSAGE =
  "If an unverified account exists for that email, a new verification link has been sent.";

export class AuthRecoveryService {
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

export const authRecoveryService = new AuthRecoveryService();
