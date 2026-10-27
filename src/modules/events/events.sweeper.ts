import { prisma } from "../../lib/prisma.js";

export interface LifecycleSweepResult {
  activatedEvents: number;
  completedEvents: number;
  completedBookings: number;
}

/**
 * Sweeps events across lifecycle boundaries:
 * 1. PUBLISHED events with startAt <= now become ACTIVE.
 * 2. ACTIVE events with endAt <= now become COMPLETED.
 * 3. When an event becomes COMPLETED, its CONFIRMED bookings become COMPLETED.
 *
 * Uses conditional updateMany from expected statuses to avoid race conditions.
 */
export async function runEventLifecycleSweep(): Promise<LifecycleSweepResult> {
  const now = new Date();

  // 1. PUBLISHED -> ACTIVE
  const activatedRes = await prisma.event.updateMany({
    where: {
      status: "PUBLISHED",
      startAt: { lte: now },
    },
    data: {
      status: "ACTIVE",
    },
  });

  // 2. ACTIVE -> COMPLETED (and cascade to CONFIRMED bookings)
  const activePastEnd = await prisma.event.findMany({
    where: {
      status: "ACTIVE",
      endAt: { lte: now },
    },
    select: { id: true },
  });

  let completedEvents = 0;
  let completedBookings = 0;

  for (const ev of activePastEnd) {
    const res = await prisma.$transaction(async (tx) => {
      const eventRes = await tx.event.updateMany({
        where: { id: ev.id, status: "ACTIVE" },
        data: { status: "COMPLETED" },
      });

      if (eventRes.count === 1) {
        const bookingsRes = await tx.booking.updateMany({
          where: { eventId: ev.id, status: "CONFIRMED" },
          data: { status: "COMPLETED" },
        });
        return { completed: true, bookings: bookingsRes.count };
      }

      return { completed: false, bookings: 0 };
    });

    if (res.completed) {
      completedEvents++;
      completedBookings += res.bookings;
    }
  }

  return {
    activatedEvents: activatedRes.count,
    completedEvents,
    completedBookings,
  };
}

let sweeperInterval: NodeJS.Timeout | null = null;

export function startEventLifecycleSweeper(intervalMs = 60000): void {
  if (sweeperInterval) return;
  sweeperInterval = setInterval(async () => {
    try {
      await runEventLifecycleSweep();
    } catch (err) {
      console.error("[EventLifecycleSweeper] Sweep error:", err);
    }
  }, intervalMs);
  sweeperInterval.unref();
}
