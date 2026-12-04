import { prisma } from "../../lib/prisma.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";

/**
 * Hook triggered whenever seats / tickets are released back to inventory.
 * Notifies users on the waiting list in FIFO order.
 * Uses conditional atomic updates to prevent double-notifying in concurrent releases.
 */
export async function onSeatsReleased(
  eventId: number,
  seatsReleasedCount: number = 1
): Promise<number> {
  try {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, title: true },
    });
    if (!event) return 0;

    let remainingToNotify = seatsReleasedCount > 0 ? seatsReleasedCount : 1;
    let actuallyNotifiedCount = 0;

    while (remainingToNotify > 0) {
      const candidates = await prisma.waitingListEntry.findMany({
        where: { eventId, status: "WAITING" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: remainingToNotify,
        select: { id: true, customerId: true },
      });

      if (candidates.length === 0) break;

      const successfulCandidateUserIds: number[] = [];

      for (const candidate of candidates) {
        const res = await prisma.waitingListEntry.updateMany({
          where: { id: candidate.id, status: "WAITING" },
          data: { status: "NOTIFIED" },
        });

        if (res.count === 1) {
          successfulCandidateUserIds.push(candidate.customerId);
          actuallyNotifiedCount++;
          remainingToNotify--;
        }
      }

      if (successfulCandidateUserIds.length > 0) {
        await notificationsService.notifyMany(
          successfulCandidateUserIds,
          {
            type: NotificationType.SEATS_RELEASED,
            ...notificationTemplates.seatsReleasedWaitingList(event.title, event.id),
          }
        );
      }

      // If none succeeded in this batch (concurrent runner claimed them), check if any are left
      if (successfulCandidateUserIds.length === 0) {
        const stillWaiting = await prisma.waitingListEntry.count({
          where: { eventId, status: "WAITING" },
        });
        if (stillWaiting === 0) break;
      }
    }

    return actuallyNotifiedCount;
  } catch (err) {
    console.error(`[SeatsReleased] Error notifying waiting list for event ${eventId}:`, err);
    return 0;
  }
}

/**
 * Sweeper that finds expired PENDING bookings, transitions them to EXPIRED,
 * and restores reserved ticket stock atomically.
 *
 * Can be run globally by a background job, or scoped to a specific event before new bookings.
 */
export async function releaseExpiredBookings(eventId?: number): Promise<{ expiredCount: number }> {
  const now = new Date();
  const expiredBookings = await prisma.booking.findMany({
    where: {
      status: "PENDING",
      expiresAt: { lte: now },
      ...(eventId !== undefined && { eventId }),
    },
    include: {
      items: true,
    },
  });

  let expiredCount = 0;

  for (const booking of expiredBookings) {
    // Conditional state change: ensures only one process transitions and restores stock
    const updateResult = await prisma.booking.updateMany({
      where: {
        id: booking.id,
        status: "PENDING",
      },
      data: {
        status: "EXPIRED",
      },
    });

    if (updateResult.count === 1) {
      expiredCount++;

      // Restore inventory for each ticket type in the expired booking
      for (const item of booking.items) {
        await prisma.ticketType.update({
          where: { id: item.ticketTypeId },
          data: { availableQuantity: { increment: item.quantity } },
        });
      }

      const totalSeatsReleased = booking.items.reduce((sum, item) => sum + item.quantity, 0);
      onSeatsReleased(booking.eventId, totalSeatsReleased).catch(() => {});
    }
  }

  return { expiredCount };
}

/**
 * Starts the periodic background sweeper (runs every 60 seconds).
 * Uses unref() so it does not block the Node.js event loop or test runners from exiting.
 */
export function startBookingExpirySweeper(): NodeJS.Timeout {
  const interval = setInterval(() => {
    releaseExpiredBookings().catch((err) => {
      console.error("[BookingExpirySweeper] Error releasing expired bookings:", err);
    });
  }, 60000);

  interval.unref();
  return interval;
}
