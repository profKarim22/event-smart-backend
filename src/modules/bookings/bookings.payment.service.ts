import crypto from "node:crypto";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { signQrToken } from "../../lib/qr.js";
import { paymentGateway } from "../../lib/payments/paymentGateway.js";
import { onSeatsReleased } from "./bookings.sweeper.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";
import { refreshEventAnalytics } from "../analytics/analytics.service.js";
import type { PayBookingInput } from "./bookings.schemas.js";
import { presentBooking } from "./bookings.service.js";

export class BookingsPaymentService {
  /**
   * Process payment for a booking. Idempotent: Paying an already confirmed booking
   * returns the same confirmed result without creating duplicates.
   */
  async payBooking(customerId: number, id: number, input: PayBookingInput) {
    const booking = await prisma.booking.findUnique({
      where: { id },
      include: {
        items: {
          include: { ticketType: true },
        },
        event: true,
        payments: true,
        tickets: {
          include: { qrTicket: true },
        },
      },
    });

    if (!booking || booking.customerId !== customerId) {
      throw new AppError(404, "BOOKING_NOT_FOUND", "Booking not found");
    }

    // Idempotency: if already confirmed, return existing result
    if (booking.status === "CONFIRMED") {
      return {
        success: true,
        idempotent: true,
        booking: presentBooking(booking),
      };
    }

    // Check expiry (either already marked EXPIRED or PENDING past expiresAt)
    if (
      booking.status === "EXPIRED" ||
      (booking.status === "PENDING" && booking.expiresAt && booking.expiresAt < new Date())
    ) {
      if (booking.status === "PENDING") {
        const res = await prisma.booking.updateMany({
          where: { id, status: "PENDING" },
          data: { status: "EXPIRED" },
        });

        if (res.count === 1) {
          for (const item of booking.items) {
            await prisma.ticketType.update({
              where: { id: item.ticketTypeId },
              data: { availableQuantity: { increment: item.quantity } },
            });
          }
          const releasedCount = booking.items.reduce((sum, item) => sum + item.quantity, 0);
          onSeatsReleased(booking.eventId, releasedCount).catch(() => {});
        }
      }

      throw new AppError(409, "BOOKING_EXPIRED", "Booking has expired and stock has been released");
    }

    if (booking.status !== "PENDING") {
      throw new AppError(
        409,
        "BOOKING_NOT_PENDING",
        `Booking is in ${booking.status} status and cannot be paid`
      );
    }

    // Process payment through gateway interface
    const gatewayResult = await paymentGateway.processPayment({
      bookingId: id,
      amount: Number(booking.totalAmount),
      simulate: input.simulate,
    });

    if (!gatewayResult.success) {
      await prisma.payment.create({
        data: {
          bookingId: id,
          amount: booking.totalAmount,
          provider: gatewayResult.provider,
          status: "FAILED",
        },
      });

      return {
        success: false,
        booking: presentBooking(booking),
        error: {
          code: gatewayResult.errorCode ?? "PAYMENT_FAILED",
          message: gatewayResult.errorMessage ?? "Payment failed",
        },
      };
    }

    // Successful payment: update status and generate tickets in one atomic transaction
    const txResult = await prisma.$transaction(async (tx) => {
      const updateResult = await tx.booking.updateMany({
        where: { id, status: "PENDING" },
        data: { status: "CONFIRMED" },
      });

      if (updateResult.count !== 1) {
        // Concurrency guard: double-click / simultaneous pay requests
        const current = await tx.booking.findUnique({
          where: { id },
          include: {
            items: { include: { ticketType: true } },
            event: true,
            payments: true,
            tickets: { include: { qrTicket: true } },
          },
        });

        if (current?.status === "CONFIRMED") {
          return { success: true, idempotent: true, booking: presentBooking(current) };
        }
        throw new AppError(409, "BOOKING_EXPIRED", "Booking status changed concurrently");
      }

      // Record successful payment
      await tx.payment.create({
        data: {
          bookingId: id,
          amount: booking.totalAmount,
          provider: gatewayResult.provider,
          providerReference: gatewayResult.providerReference,
          status: "SUCCESS",
          paidAt: new Date(),
        },
      });

      // Generate 1 Ticket and 1 QrTicket per item unit
      for (const item of booking.items) {
        for (let q = 0; q < item.quantity; q++) {
          const ticketCode = `SE-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
          const ticket = await tx.ticket.create({
            data: {
              bookingId: id,
              ticketTypeId: item.ticketTypeId,
              ticketCode,
              status: "CONFIRMED",
            },
          });

          const token = signQrToken({
            tid: ticket.id,
            eid: booking.eventId,
            code: ticket.ticketCode,
          });

          await tx.qrTicket.create({
            data: {
              ticketId: ticket.id,
              token,
            },
          });
        }
      }

      const confirmedBooking = await tx.booking.findUnique({
        where: { id },
        include: {
          items: { include: { ticketType: true } },
          event: true,
          payments: true,
          tickets: { include: { qrTicket: true } },
        },
      });

      return {
        success: true,
        booking: presentBooking(confirmedBooking),
      };
    });

    if (txResult.success && !txResult.idempotent) {
      await refreshEventAnalytics(booking.eventId).catch(() => {});
      await notificationsService
        .notify(customerId, {
          type: NotificationType.BOOKING_CONFIRMED,
          ...notificationTemplates.bookingConfirmed(booking.event.title, booking.id),
        })
        .catch(() => {});
    }

    return txResult;
  }

  /**
   * Cancel a booking and restore stock.
   */
  async cancelBooking(customerId: number, id: number) {
    const booking = await prisma.booking.findUnique({
      where: { id },
      include: {
        items: { include: { ticketType: true } },
        event: true,
      },
    });

    if (!booking || booking.customerId !== customerId) {
      throw new AppError(404, "BOOKING_NOT_FOUND", "Booking not found");
    }

    if (booking.status === "CANCELLED") {
      throw new AppError(409, "BOOKING_NOT_CANCELLABLE", "Booking is already cancelled");
    }

    if (booking.status === "PENDING") {
      return prisma.$transaction(async (tx) => {
        const res = await tx.booking.updateMany({
          where: { id, status: "PENDING" },
          data: { status: "CANCELLED" },
        });

        if (res.count !== 1) {
          throw new AppError(409, "BOOKING_NOT_CANCELLABLE", "Booking status changed concurrently");
        }

        for (const item of booking.items) {
          await tx.ticketType.update({
            where: { id: item.ticketTypeId },
            data: { availableQuantity: { increment: item.quantity } },
          });
        }

        const releasedCount = booking.items.reduce((sum, item) => sum + item.quantity, 0);
        onSeatsReleased(booking.eventId, releasedCount).catch(() => {});
        return { cancelled: true, status: "CANCELLED" };
      });
    }

    if (booking.status === "CONFIRMED") {
      const nonCancellable = booking.items.find((i) => !i.ticketType.cancellable);
      if (nonCancellable) {
        throw new AppError(
          409,
          "CANCELLATION_NOT_ALLOWED",
          `Ticket type "${nonCancellable.ticketType.name}" is non-cancellable`
        );
      }

      if (booking.event.startAt <= new Date()) {
        throw new AppError(409, "CANCELLATION_NOT_ALLOWED", "Event has already started");
      }

      const usedTickets = await prisma.ticket.count({
        where: { bookingId: id, status: "USED" },
      });
      if (usedTickets > 0) {
        throw new AppError(
          409,
          "CANCELLATION_NOT_ALLOWED",
          "Cannot cancel booking with used tickets"
        );
      }

      const cancelResult = await prisma.$transaction(async (tx) => {
        const res = await tx.booking.updateMany({
          where: { id, status: "CONFIRMED" },
          data: { status: "CANCELLED" },
        });

        if (res.count !== 1) {
          throw new AppError(409, "BOOKING_NOT_CANCELLABLE", "Booking status changed concurrently");
        }

        await tx.ticket.updateMany({
          where: { bookingId: id },
          data: { status: "CANCELLED" },
        });

        await tx.payment.updateMany({
          where: { bookingId: id, status: "SUCCESS" },
          data: { status: "REFUNDED" },
        });

        for (const item of booking.items) {
          await tx.ticketType.update({
            where: { id: item.ticketTypeId },
            data: { availableQuantity: { increment: item.quantity } },
          });
        }

        const releasedCount = booking.items.reduce((sum, item) => sum + item.quantity, 0);
        onSeatsReleased(booking.eventId, releasedCount).catch(() => {});
        return { cancelled: true, status: "CANCELLED", refund: "PROCESSED" };
      });

      await refreshEventAnalytics(booking.eventId).catch(() => {});
      return cancelResult;
    }

    throw new AppError(
      409,
      "BOOKING_NOT_CANCELLABLE",
      `Booking cannot be cancelled from ${booking.status} status`
    );
  }
}

export const bookingsPaymentService = new BookingsPaymentService();
