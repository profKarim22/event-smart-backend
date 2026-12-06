export const SOCKET_PATH = "/realtime" as const;

export const SOCKET_EVENTS = {
  JOIN_EVENT: "join_event",
  ATTENDANCE_UPDATE: "attendance_update",
  NOTIFICATION: "notification",
} as const;

export const SOCKET_ROOMS = {
  user: (userId: number | string) => `user:${userId}`,
  event: (eventId: number | string) => `event:${eventId}`,
} as const;
