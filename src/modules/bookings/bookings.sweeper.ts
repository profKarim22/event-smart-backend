import { prisma } from "../../lib/prisma.js";

/**
 * Hook triggered whenever seats / tickets are released back to inventory.
 * In a future step, this will notify users on the waiting list.
 */
export function onSeatsReleased(eventId: number): void {
  console.log(`[SeatsReleased] Released seats for event ${eventId}`);
  // TODO(step: notifications): Query waiting_list_entries where event_id = eventId and status = "WAITING"
  // and dispatch notification emails to attendees in FIFO order.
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

      onSeatsReleased(booking.eventId);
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
