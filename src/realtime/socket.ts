import type { Server as HttpServer } from "node:http";
import { Server as SocketIOServer, Socket } from "socket.io";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { prisma } from "../lib/prisma.js";

export interface AttendanceUpdatePayload {
  eventId: number;
  checkedInCount: number;
  totalCapacity: number;
}

interface SocketUser {
  id: number;
  role: string;
}

let io: SocketIOServer | null = null;

export function initSocketServer(httpServer: HttpServer): SocketIOServer {
  io = new SocketIOServer(httpServer, {
    path: "/realtime",
    maxHttpBufferSize: 16 * 1024, // 16 KB cap against memory exhaustion
    pingTimeout: 20000,
    pingInterval: 25000,
    cors: {
      origin: "*",
      methods: ["GET", "POST"],
    },
  });

  // Handshake authentication
  io.use(async (socket: Socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token || typeof token !== "string") {
        return next(new Error("Authentication token required"));
      }

      let decoded: any;
      try {
        decoded = jwt.verify(token, env.JWT_SECRET);
      } catch {
        return next(new Error("Invalid or expired token"));
      }

      const userId = Number(decoded.sub);
      if (!userId) {
        return next(new Error("Invalid token payload"));
      }

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, status: true, role: { select: { name: true } } },
      });

      if (!user || user.status === "SUSPENDED") {
        return next(new Error("Account is inactive or suspended"));
      }

      socket.data.user = { id: user.id, role: user.role.name } as SocketUser;
      next();
    } catch (err) {
      next(new Error("Authentication failed"));
    }
  });

  io.on("connection", (socket: Socket) => {
    const user: SocketUser = socket.data.user;
    if (user?.id) {
      socket.join(`user:${user.id}`);
    }

    socket.on(
      "join_event",
      async (
        data: { eventId: number },
        ack?: (res: { success: boolean; error?: string }) => void
      ) => {
        try {
          const eventId = Number(data?.eventId);
          if (!eventId) {
            ack?.({ success: false, error: "Invalid eventId" });
            return;
          }

          const user: SocketUser = socket.data.user;
          const event = await prisma.event.findUnique({
            where: { id: eventId },
            select: { id: true, organizerId: true },
          });

          if (!event) {
            ack?.({ success: false, error: "Event not found" });
            return;
          }

          const isOwner = user.id === event.organizerId;
          const isAdmin = user.role === "ADMIN";

          if (!isOwner && !isAdmin) {
            ack?.({ success: false, error: "Not authorized to join event room" });
            return;
          }

          await socket.join(`event:${eventId}`);
          ack?.({ success: true });
        } catch (err) {
          ack?.({ success: false, error: "Failed to join event room" });
        }
      }
    );
  });

  return io;
}

export function getSocketServer(): SocketIOServer | null {
  return io;
}

/**
 * Broadcasts attendance update to room `event:{eventId}`.
 * Safe no-op if socket server is not initialized.
 */
export function emitAttendanceUpdate(
  eventId: number,
  payload: AttendanceUpdatePayload
): void {
  if (!io) return;
  io.to(`event:${eventId}`).emit("attendance_update", payload);
}

/**
 * Emits realtime event to room `user:{userId}`.
 * Safe no-op if socket server is not initialized.
 */
export function emitToUser(userId: number, event: string, payload: any): void {
  if (!io) return;
  io.to(`user:${userId}`).emit(event, payload);
}
