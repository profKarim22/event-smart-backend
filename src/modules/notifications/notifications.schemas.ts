import { z } from "zod";

export const queryNotificationsSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
  unread: z
    .enum(["true", "false"])
    .optional()
    .transform((val) => (val === "true" ? true : val === "false" ? false : undefined)),
});

export const notificationIdParamSchema = z.object({
  id: z.coerce.number().int().positive("Notification ID must be a positive integer"),
});

export const updateNotificationPreferencesSchema = z
  .object({
    emailEnabled: z.boolean().optional(),
    smsEnabled: z.boolean().optional(),
    bookingUpdates: z.boolean().optional(),
    marketingAlerts: z.boolean().optional(),
  })
  .strict();

export type UpdateNotificationPreferencesInput = z.infer<
  typeof updateNotificationPreferencesSchema
>;

export const BROADCAST_AUDIENCES = ["ALL", "ATTENDEES", "ORGANIZERS", "VENDORS"] as const;

export const broadcastNotificationSchema = z
  .object({
    title: z.string().trim().min(1, "Title is required").max(120, "Title max 120 characters"),
    message: z
      .string()
      .trim()
      .min(1, "Message is required")
      .max(1000, "Message max 1000 characters"),
    audience: z.enum(BROADCAST_AUDIENCES),
    actionUrl: z
      .string()
      .trim()
      .max(500)
      .refine(
        (val) => (val.startsWith("/") && !val.startsWith("//")) || val.startsWith("https://"),
        "actionUrl must be a relative path starting with '/' or an https:// URL"
      )
      .optional(),
  })
  .strict();

export type BroadcastNotificationInput = z.infer<typeof broadcastNotificationSchema>;
