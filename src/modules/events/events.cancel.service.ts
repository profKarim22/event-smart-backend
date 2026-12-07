import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { assertTransition } from "./events.stateMachine.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";
import { refreshEventAnalytics } from "../analytics/analytics.service.js";
import {
  concurrentEventModification,
  eventDetailSelect,
  findOwnedEvent,
  presentDetail,
} from "./events.presenters.js";

export class EventsCancelService {
  async cancel(userId: number, id: number, reason: string, isAdmin = false) {
    const event = isAdmin
      ? await prisma.event.findUnique({ where: { id } })
      : await findOwnedEvent(userId, id);
    if (!event) {
      throw new AppError(404, "EVENT_NOT_FOUND", "Event not found");
    }
    assertTransition(event.status, "CANCELLED");

    const result = await prisma.$transaction(async (tx) => {
      // 1. Conditional event status change
      const updateRes = await tx.event.updateMany({
        where: { id, status: event.status, ...(isAdmin ? {} : { organizerId: userId }) },
        data: { status: "CANCELLED", cancellationReason: reason, cancelledById: userId },
      });
      if (updateRes.count === 0) {
        throw concurrentEventModification();
      }

      // 2. Identify bookings with USED tickets if event was ACTIVE
      let untouchedBookingIds: number[] = [];
      if (event.status === "ACTIVE") {
        const usedBookings = await tx.booking.findMany({
          where: {
            eventId: id,
            tickets: {
              some: {
                status: "USED",
              },
            },
          },
          select: { id: true },
        });
        untouchedBookingIds = usedBookings.map((b) => b.id);
      }
      const bookingsLeftUntouched = untouchedBookingIds.length;

      // 3. Cancel PENDING bookings of that event
      const pendingRes = await tx.booking.updateMany({
        where: {
          eventId: id,
          status: "PENDING",
        },
        data: { status: "CANCELLED" },
      });

      // 4. Cancel CONFIRMED bookings (excluding untouched ones)
      const confirmedToCancel = await tx.booking.findMany({
        where: {
          eventId: id,
          status: "CONFIRMED",
          ...(untouchedBookingIds.length > 0 && { id: { notIn: untouchedBookingIds } }),
        },
        select: { id: true },
      });
      const confirmedIds = confirmedToCancel.map((b) => b.id);

      let ticketsCancelled = 0;
      let paymentsRefunded = 0;

      if (confirmedIds.length > 0) {
        // Cancel tickets of those bookings
        const tickRes = await tx.ticket.updateMany({
          where: {
            bookingId: { in: confirmedIds },
            status: { in: ["RESERVED", "CONFIRMED"] },
          },
          data: { status: "CANCELLED" },
        });
        ticketsCancelled = tickRes.count;

        // Refund SUCCESS payments of those bookings
        const payRes = await tx.payment.updateMany({
          where: {
            bookingId: { in: confirmedIds },
            status: "SUCCESS",
          },
          data: { status: "REFUNDED" },
        });
        paymentsRefunded = payRes.count;

        // Set bookings to CANCELLED
        await tx.booking.updateMany({
          where: { id: { in: confirmedIds } },
          data: { status: "CANCELLED" },
        });
      }

      // 5. Cancel WAITING and NOTIFIED waiting list entries
      await tx.waitingListEntry.updateMany({
        where: {
          eventId: id,
          status: { in: ["WAITING", "NOTIFIED"] },
        },
        data: { status: "CANCELLED" },
      });

      // 6. Marketplace cascade: RFQs, quotations, contracts, service orders
      // (a) Find OPEN RFQs of this event
      const openRfqs = await tx.serviceRequest.findMany({
        where: { eventId: id, status: "OPEN" },
        select: { id: true },
      });
      const openRfqIds = openRfqs.map((r) => r.id);

      let rfqsClosed = 0;
      let quotationsRejected = 0;
      let affectedQuotingVendorIds: number[] = [];

      if (openRfqIds.length > 0) {
        const pendingQuotes = await tx.quotation.findMany({
          where: { requestId: { in: openRfqIds }, status: "PENDING" },
          select: { companyId: true },
        });
        affectedQuotingVendorIds = pendingQuotes.map((q) => q.companyId);

        const rfqUpdateRes = await tx.serviceRequest.updateMany({
          where: { id: { in: openRfqIds }, status: "OPEN" },
          data: { status: "CLOSED" },
        });
        rfqsClosed = rfqUpdateRes.count;

        const quoteUpdateRes = await tx.quotation.updateMany({
          where: { requestId: { in: openRfqIds }, status: "PENDING" },
          data: { status: "REJECTED" },
        });
        quotationsRejected = quoteUpdateRes.count;
      }

      // (b) For AWARDED RFQs:
      const awardedRfqs = await tx.serviceRequest.findMany({
        where: { eventId: id, status: "AWARDED" },
        select: { id: true },
      });
      const awardedRfqIds = awardedRfqs.map((r) => r.id);

      let contractsCancelled = 0;
      let ordersCancelled = 0;
      let ordersLeftInProgress = 0;
      let affectedContractVendorIds: number[] = [];

      if (awardedRfqIds.length > 0) {
        const cancellableOrders = await tx.serviceOrder.findMany({
          where: {
            contract: {
              quotation: {
                requestId: { in: awardedRfqIds },
              },
              status: "ACTIVE",
            },
            status: { in: ["PENDING", "ACCEPTED"] },
          },
          select: {
            id: true,
            contractId: true,
            contract: {
              select: {
                quotation: {
                  select: { companyId: true },
                },
              },
            },
          },
        });

        const cancellableOrderIds = cancellableOrders.map((o) => o.id);
        const cancellableContractIds = Array.from(
          new Set(cancellableOrders.map((o) => o.contractId))
        );
        affectedContractVendorIds = cancellableOrders.map((o) => o.contract.quotation.companyId);

        ordersLeftInProgress = await tx.serviceOrder.count({
          where: {
            contract: {
              quotation: {
                requestId: { in: awardedRfqIds },
              },
            },
            status: "IN_PROGRESS",
          },
        });

        if (cancellableOrderIds.length > 0) {
          const orderUpdateRes = await tx.serviceOrder.updateMany({
            where: {
              id: { in: cancellableOrderIds },
              status: { in: ["PENDING", "ACCEPTED"] },
            },
            data: { status: "CANCELLED" },
          });
          ordersCancelled = orderUpdateRes.count;

          const contractUpdateRes = await tx.contract.updateMany({
            where: {
              id: { in: cancellableContractIds },
              status: "ACTIVE",
            },
            data: { status: "CANCELLED" },
          });
          contractsCancelled = contractUpdateRes.count;
        }
      }

      const affectedVendorUserIds = Array.from(
        new Set([...affectedQuotingVendorIds, ...affectedContractVendorIds])
      );

      // Collect cancelled booking customer IDs and waiting list user IDs for notifications
      const cancelledBookingCustomerIds =
        confirmedToCancel.length > 0
          ? (
              await tx.booking.findMany({
                where: { id: { in: confirmedIds } },
                select: { customerId: true },
              })
            ).map((b) => b.customerId)
          : [];

      const cancelledWaitingListUserIds = (
        await tx.waitingListEntry.findMany({
          where: { eventId: id },
          select: { customerId: true },
        })
      ).map((w) => w.customerId);

      const bookingsCancelled = pendingRes.count + confirmedIds.length;

      const updatedEvent = await tx.event.findUniqueOrThrow({
        where: { id },
        select: eventDetailSelect,
      });

      return {
        event: presentDetail(updatedEvent),
        summary: {
          bookingsCancelled,
          ticketsCancelled,
          paymentsRefunded,
          bookingsLeftUntouched,
          rfqsClosed,
          quotationsRejected,
          contractsCancelled,
          ordersCancelled,
          ordersLeftInProgress,
          affectedVendorUserIds,
          cancelledBookingCustomerIds,
          cancelledWaitingListUserIds,
        },
      };
    });

    // Notify attendees (cancelled bookings & waiting list entries)
    const attendeeUserIds = Array.from(
      new Set([
        ...result.summary.cancelledBookingCustomerIds,
        ...result.summary.cancelledWaitingListUserIds,
      ])
    ).filter((uid) => uid !== userId);

    if (attendeeUserIds.length > 0) {
      await notificationsService
        .notifyMany(attendeeUserIds, {
          type: NotificationType.EVENT_CANCELLED,
          ...notificationTemplates.eventCancelledAttendee(result.event.title, reason),
        })
        .catch(() => {});
    }

    // Notify affected vendors
    const vendorUserIds = result.summary.affectedVendorUserIds.filter((vid) => vid !== userId);
    if (vendorUserIds.length > 0) {
      await notificationsService
        .notifyMany(vendorUserIds, {
          type: NotificationType.EVENT_CANCELLED,
          ...notificationTemplates.eventCancelledVendor(result.event.title, reason),
        })
        .catch(() => {});
    }

    // When an admin cancels another organizer's event, also notify the organizer
    if (isAdmin && event.organizerId !== userId) {
      await notificationsService
        .notify(event.organizerId, {
          type: NotificationType.EVENT_CANCELLED,
          title: "Event Cancelled by Admin",
          message: `Your event "${result.event.title}" was cancelled by an administrator. Reason: ${reason}`,
          actionUrl: `/organizer/events/${id}`,
        })
        .catch(() => {});
    }

    await refreshEventAnalytics(id).catch(() => {});

    return result;
  }
}

export const eventsCancelService = new EventsCancelService();
