export enum NotificationType {
  BOOKING_CONFIRMED = "BOOKING_CONFIRMED",
  EVENT_CANCELLED = "EVENT_CANCELLED",
  SEATS_RELEASED = "SEATS_RELEASED",
  EVENT_SUBMITTED = "EVENT_SUBMITTED",
  EVENT_APPROVED = "EVENT_APPROVED",
  EVENT_REJECTED = "EVENT_REJECTED",
  KYC_SUBMITTED = "KYC_SUBMITTED",
  KYC_REVIEWED = "KYC_REVIEWED",
  RFQ_CREATED = "RFQ_CREATED",
  QUOTATION_SUBMITTED = "QUOTATION_SUBMITTED",
  CONTRACT_AWARDED = "CONTRACT_AWARDED",
  QUOTATION_REJECTED = "QUOTATION_REJECTED",
  RFQ_EXPIRED = "RFQ_EXPIRED",
  ORDER_STATUS_CHANGED = "ORDER_STATUS_CHANGED",
  CHECKIN_SUCCESSFUL = "CHECKIN_SUCCESSFUL",
}

export type NotificationCategory = "BOOKING" | "MARKETING" | "GENERAL";

export const NOTIFICATION_CATEGORIES: Record<NotificationType, NotificationCategory> = {
  [NotificationType.BOOKING_CONFIRMED]: "BOOKING",
  [NotificationType.EVENT_CANCELLED]: "BOOKING",
  [NotificationType.SEATS_RELEASED]: "BOOKING",
  [NotificationType.EVENT_SUBMITTED]: "GENERAL",
  [NotificationType.EVENT_APPROVED]: "GENERAL",
  [NotificationType.EVENT_REJECTED]: "GENERAL",
  [NotificationType.KYC_SUBMITTED]: "GENERAL",
  [NotificationType.KYC_REVIEWED]: "GENERAL",
  [NotificationType.RFQ_CREATED]: "GENERAL",
  [NotificationType.QUOTATION_SUBMITTED]: "GENERAL",
  [NotificationType.CONTRACT_AWARDED]: "GENERAL",
  [NotificationType.QUOTATION_REJECTED]: "GENERAL",
  [NotificationType.RFQ_EXPIRED]: "GENERAL",
  [NotificationType.ORDER_STATUS_CHANGED]: "GENERAL",
  [NotificationType.CHECKIN_SUCCESSFUL]: "GENERAL",
};

export interface NotificationPayload {
  type: NotificationType | string;
  title: string;
  message: string;
  actionUrl?: string;
  category?: NotificationCategory;
}
