import { prisma } from "../../lib/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { mailer } from "../../lib/mailer.js";
import { emitToUser } from "../../realtime/socket.js";
import { SOCKET_EVENTS } from "../../realtime/events.js";
import { AppError } from "../../common/errors.js";
import type { NotificationPayload, NotificationCategory } from "./notifications.types.js";
import { NotificationType, NOTIFICATION_CATEGORIES } from "./notifications.types.js";
import type {
  UpdateNotificationPreferencesInput,
  BroadcastNotificationInput,
} from "./notifications.schemas.js";

import { stripHtml } from "../../common/sanitize.js";

export class NotificationsService {
  /**
   * Send notification to a single user.
   * Catches all errors internally so caller business transaction never fails.
   */
  async notify(userId: number, payload: NotificationPayload) {
    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, name: true, status: true },
      });

      if (!user || user.status === "SUSPENDED") {
        return null;
      }

      const pref = await prisma.notificationPreference.findUnique({
        where: { userId },
      });

      const emailEnabled = pref ? pref.emailEnabled : true;
      const bookingUpdates = pref ? pref.bookingUpdates : true;
      const marketingAlerts = pref ? pref.marketingAlerts : false;

      const category: NotificationCategory =
        payload.category ||
        (NOTIFICATION_CATEGORIES[payload.type as NotificationType] ?? "GENERAL");

      // Check in-app delivery permission
      let inAppAllowed = true;
      if (category === "BOOKING" && !bookingUpdates) {
        inAppAllowed = false;
      } else if (category === "MARKETING" && !marketingAlerts) {
        inAppAllowed = false;
      }

      let createdNotification = null;
      if (inAppAllowed) {
        createdNotification = await prisma.notification.create({
          data: {
            userId,
            type: payload.type,
            title: payload.title,
            message: payload.message,
            actionUrl: payload.actionUrl ?? null,
          },
        });

        // Realtime Socket.IO push
        try {
          emitToUser(userId, SOCKET_EVENTS.NOTIFICATION, {
            id: createdNotification.id,
            type: createdNotification.type,
            title: createdNotification.title,
            message: createdNotification.message,
            actionUrl: createdNotification.actionUrl,
            createdAt: createdNotification.createdAt,
          });
        } catch (socketErr) {
          console.error(`[Notifications] Socket emit error for user ${userId}:`, socketErr);
        }
      }

      // Email delivery
      if (emailEnabled && user.email) {
        try {
          await mailer.sendEmail({
            to: user.email,
            subject: payload.title,
            text: payload.message,
          });
        } catch (mailErr) {
          console.error(`[Notifications] Email send error for user ${userId}:`, mailErr);
        }
      }

      return createdNotification;
    } catch (err) {
      console.error(`[Notifications] notify failed for user ${userId}:`, err);
      return null;
    }
  }

  /**
   * Send notification to multiple users.
   * Uses createMany for efficiency; sends emails after with errors caught per recipient.
   */
  async notifyMany(userIds: number[], payload: NotificationPayload) {
    try {
      const uniqueIds = Array.from(new Set(userIds.filter((id) => id > 0)));
      if (uniqueIds.length === 0) return 0;

      const users = await prisma.user.findMany({
        where: { id: { in: uniqueIds }, status: { not: "SUSPENDED" } },
        select: { id: true, email: true, name: true },
      });

      if (users.length === 0) return 0;

      const activeUserIds = users.map((u) => u.id);
      const preferences = await prisma.notificationPreference.findMany({
        where: { userId: { in: activeUserIds } },
      });

      const prefMap = new Map(preferences.map((p) => [p.userId, p]));
      const category: NotificationCategory =
        payload.category ||
        (NOTIFICATION_CATEGORIES[payload.type as NotificationType] ?? "GENERAL");

      // Filter in-app recipients
      const inAppUserIds: number[] = [];
      const emailUsers: { id: number; email: string }[] = [];

      for (const u of users) {
        const pref = prefMap.get(u.id);
        const emailEnabled = pref ? pref.emailEnabled : true;
        const bookingUpdates = pref ? pref.bookingUpdates : true;
        const marketingAlerts = pref ? pref.marketingAlerts : false;

        let inAppAllowed = true;
        if (category === "BOOKING" && !bookingUpdates) {
          inAppAllowed = false;
        } else if (category === "MARKETING" && !marketingAlerts) {
          inAppAllowed = false;
        }

        if (inAppAllowed) {
          inAppUserIds.push(u.id);
        }
        if (emailEnabled && u.email) {
          emailUsers.push({ id: u.id, email: u.email });
        }
      }

      let createdCount = 0;
      if (inAppUserIds.length > 0) {
        const CHUNK_SIZE = 1000;
        for (let i = 0; i < inAppUserIds.length; i += CHUNK_SIZE) {
          const chunk = inAppUserIds.slice(i, i + CHUNK_SIZE);
          const createResult = await prisma.notification.createMany({
            data: chunk.map((uid) => ({
              userId: uid,
              type: payload.type,
              title: payload.title,
              message: payload.message,
              actionUrl: payload.actionUrl ?? null,
            })),
          });
          createdCount += createResult.count;

          // Realtime emissions per user after commit
          for (const uid of chunk) {
            try {
              emitToUser(uid, SOCKET_EVENTS.NOTIFICATION, {
                type: payload.type,
                title: payload.title,
                message: payload.message,
                actionUrl: payload.actionUrl ?? null,
                createdAt: new Date(),
              });
            } catch (socketErr) {
              console.error(`[Notifications] Socket emit error for user ${uid}:`, socketErr);
            }
          }
        }
      }

      // Send emails in chunks, catching errors per recipient
      const EMAIL_CHUNK = 50;
      for (let i = 0; i < emailUsers.length; i += EMAIL_CHUNK) {
        const chunk = emailUsers.slice(i, i + EMAIL_CHUNK);
        await Promise.allSettled(
          chunk.map(async (eu) => {
            try {
              await mailer.sendEmail({
                to: eu.email,
                subject: payload.title,
                text: payload.message,
              });
            } catch (mailErr) {
              if (process.env.SUPPRESS_MAILER_ERROR_LOGS !== "true") {
                console.error(`[Notifications] Email send error for user ${eu.id}:`, mailErr);
              }
            }
          })
        );
      }

      return createdCount;
    } catch (err) {
      console.error(`[Notifications] notifyMany failed:`, err);
      return 0;
    }
  }

  /**
   * Admin broadcast notification to ACTIVE users of the target audience (excluding sender).
   */
  async broadcast(senderUserId: number, input: BroadcastNotificationInput) {
    const cleanTitle = stripHtml(input.title);
    const cleanMessage = stripHtml(input.message);
    if (!cleanTitle || !cleanMessage) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Title and message cannot be empty after HTML removal"
      );
    }

    const audienceRoleMap: Record<
      BroadcastNotificationInput["audience"],
      "ATTENDEE" | "ORGANIZER" | "VENDOR" | undefined
    > = {
      ALL: undefined,
      ATTENDEES: "ATTENDEE",
      ORGANIZERS: "ORGANIZER",
      VENDORS: "VENDOR",
    };

    const roleName = audienceRoleMap[input.audience];
    const recipients = await prisma.user.findMany({
      where: {
        status: "ACTIVE",
        id: { not: senderUserId },
        ...(roleName ? { role: { name: roleName } } : {}),
      },
      select: { id: true },
    });

    if (recipients.length === 0) {
      return { recipients: 0 };
    }

    const sentCount = await this.notifyMany(
      recipients.map((u) => u.id),
      {
        type: NotificationType.SYSTEM_BROADCAST,
        title: cleanTitle,
        message: cleanMessage,
        actionUrl: input.actionUrl,
        category: "GENERAL",
      }
    );

    return { recipients: sentCount };
  }

  // ---------------------------------------------------------------------------
  // Endpoints Logic
  // ---------------------------------------------------------------------------

  async list(userId: number, query: { page: number; limit: number; unread?: boolean }) {
    const where: Prisma.NotificationWhereInput = { userId };
    if (query.unread === true) {
      where.isRead = false;
    }

    const [items, total] = await Promise.all([
      prisma.notification.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.notification.count({ where }),
    ]);

    return {
      items,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    };
  }

  async getUnreadCount(userId: number) {
    const unreadCount = await prisma.notification.count({
      where: { userId, isRead: false },
    });
    return { unreadCount };
  }

  async markAsRead(userId: number, id: number) {
    const notif = await prisma.notification.findUnique({
      where: { id },
    });

    if (!notif || notif.userId !== userId) {
      throw new AppError(404, "NOTIFICATION_NOT_FOUND", "Notification not found");
    }

    if (!notif.isRead) {
      return prisma.notification.update({
        where: { id },
        data: {
          isRead: true,
          readAt: new Date(),
        },
      });
    }

    return notif;
  }

  async markAllAsRead(userId: number) {
    const result = await prisma.notification.updateMany({
      where: { userId, isRead: false },
      data: {
        isRead: true,
        readAt: new Date(),
      },
    });

    return { updatedCount: result.count };
  }

  async delete(userId: number, id: number) {
    const notif = await prisma.notification.findUnique({
      where: { id },
    });

    if (!notif || notif.userId !== userId) {
      throw new AppError(404, "NOTIFICATION_NOT_FOUND", "Notification not found");
    }

    await prisma.notification.delete({
      where: { id },
    });

    return { deleted: true };
  }

  async getPreferences(userId: number) {
    let pref = await prisma.notificationPreference.findUnique({
      where: { userId },
    });

    if (!pref) {
      pref = await prisma.notificationPreference.create({
        data: {
          userId,
          emailEnabled: true,
          smsEnabled: false,
          bookingUpdates: true,
          marketingAlerts: false,
        },
      });
    }

    return {
      emailEnabled: pref.emailEnabled,
      smsEnabled: pref.smsEnabled,
      bookingUpdates: pref.bookingUpdates,
      marketingAlerts: pref.marketingAlerts,
    };
  }

  async updatePreferences(userId: number, input: UpdateNotificationPreferencesInput) {
    const pref = await prisma.notificationPreference.upsert({
      where: { userId },
      create: {
        userId,
        emailEnabled: input.emailEnabled ?? true,
        smsEnabled: input.smsEnabled ?? false,
        bookingUpdates: input.bookingUpdates ?? true,
        marketingAlerts: input.marketingAlerts ?? false,
      },
      update: {
        ...(input.emailEnabled !== undefined && { emailEnabled: input.emailEnabled }),
        ...(input.smsEnabled !== undefined && { smsEnabled: input.smsEnabled }),
        ...(input.bookingUpdates !== undefined && { bookingUpdates: input.bookingUpdates }),
        ...(input.marketingAlerts !== undefined && { marketingAlerts: input.marketingAlerts }),
      },
    });

    return {
      emailEnabled: pref.emailEnabled,
      smsEnabled: pref.smsEnabled,
      bookingUpdates: pref.bookingUpdates,
      marketingAlerts: pref.marketingAlerts,
    };
  }
}

export const notificationsService = new NotificationsService();
