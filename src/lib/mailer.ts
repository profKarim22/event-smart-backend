import { env } from "../config/env.js";

export interface EmailPayload {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface Mailer {
  sendEmail(payload: EmailPayload): Promise<void>;
  sendVerificationEmail(to: string, name: string, token: string): Promise<void>;
  sendPasswordResetEmail(to: string, name: string, token: string): Promise<void>;
}

export class ConsoleMailer implements Mailer {
  async sendEmail(payload: EmailPayload): Promise<void> {
    console.log(
      [
        "\n┌─────────────────────────────────────────────────────────────────────────────",
        `│ 📧 [ConsoleMailer] Outgoing Email`,
        `│ To:      ${payload.to}`,
        `│ Subject: ${payload.subject}`,
        "├─────────────────────────────────────────────────────────────────────────────",
        ...payload.text.split("\n").map((line) => `│ ${line}`),
        "└─────────────────────────────────────────────────────────────────────────────\n",
      ].join("\n")
    );
  }

  async sendVerificationEmail(to: string, name: string, token: string): Promise<void> {
    const link = `${env.APP_BASE_URL}/api/v1/auth/verify-email?token=${encodeURIComponent(token)}`;
    const text = [
      `Hello ${name},`,
      "",
      "Thank you for registering with SmartEvent.",
      "Please verify your email address using the token below:",
      "",
      `Token: ${token}`,
      `Link:  ${link}`,
      "",
      "This verification link will expire in 24 hours.",
    ].join("\n");

    await this.sendEmail({
      to,
      subject: "SmartEvent - Verify your email address",
      text,
    });
  }

  async sendPasswordResetEmail(to: string, name: string, token: string): Promise<void> {
    const link = `${env.APP_BASE_URL}/api/v1/auth/reset-password?token=${encodeURIComponent(token)}`;
    const text = [
      `Hello ${name},`,
      "",
      "You recently requested to reset your password for your SmartEvent account.",
      "Use the token below to set a new password:",
      "",
      `Token: ${token}`,
      `Link:  ${link}`,
      "",
      "This reset link will expire in 1 hour.",
      "If you did not make this request, you can safely ignore this email.",
    ].join("\n");

    await this.sendEmail({
      to,
      subject: "SmartEvent - Password reset request",
      text,
    });
  }
}

let activeMailer: Mailer = new ConsoleMailer();

export function getMailer(): Mailer {
  return activeMailer;
}

export function setMailer(customMailer: Mailer): void {
  activeMailer = customMailer;
}

export const mailer: Mailer = {
  sendEmail: (payload: EmailPayload) => activeMailer.sendEmail(payload),
  sendVerificationEmail: (to: string, name: string, token: string) =>
    activeMailer.sendVerificationEmail(to, name, token),
  sendPasswordResetEmail: (to: string, name: string, token: string) =>
    activeMailer.sendPasswordResetEmail(to, name, token),
};
