export const notificationTemplates = {
  bookingConfirmed: (eventTitle: string, bookingId: number) => ({
    title: "Booking Confirmed",
    message: `Your booking #${bookingId} for "${eventTitle}" has been confirmed!`,
    actionUrl: `/bookings/${bookingId}`,
  }),

  eventCancelledAttendee: (eventTitle: string, reason?: string) => ({
    title: "Event Cancelled",
    message: `The event "${eventTitle}" has been cancelled.${reason ? ` Reason: ${reason}` : ""}`,
    actionUrl: `/events`,
  }),

  eventCancelledVendor: (eventTitle: string, reason?: string) => ({
    title: "Event Cancelled - Marketplace Work Affected",
    message: `The event "${eventTitle}" has been cancelled and associated marketplace requests or orders have been updated.${reason ? ` Reason: ${reason}` : ""}`,
    actionUrl: `/service-orders`,
  }),

  seatsReleasedWaitingList: (eventTitle: string, eventId: number) => ({
    title: "Seats Available!",
    message: `Seats have been released for "${eventTitle}". Book your tickets now before they sell out!`,
    actionUrl: `/events/${eventId}`,
  }),

  eventSubmittedAdmin: (eventTitle: string, eventId: number) => ({
    title: "New Event Pending Approval",
    message: `A new event "${eventTitle}" (ID: ${eventId}) has been submitted for review.`,
    actionUrl: `/admin/events/${eventId}/review`,
  }),

  eventApprovedOrganizer: (eventTitle: string, eventId: number) => ({
    title: "Event Approved",
    message: `Your event "${eventTitle}" has been approved and is ready to publish!`,
    actionUrl: `/events/${eventId}`,
  }),

  eventRejectedOrganizer: (eventTitle: string, reason?: string) => ({
    title: "Event Revision Required",
    message: `Your event "${eventTitle}" was not approved.${reason ? ` Reason: ${reason}` : ""}`,
    actionUrl: `/events`,
  }),

  kycSubmittedAdmin: (companyName: string, vendorId: number) => ({
    title: "New Vendor KYC Submission",
    message: `Vendor "${companyName}" (User ID: ${vendorId}) submitted KYC documents for review.`,
    actionUrl: `/admin/companies/${vendorId}`,
  }),

  kycReviewedVendor: (decision: string, reason?: string) => ({
    title: `KYC Review: ${decision}`,
    message: `Your company KYC verification status has been updated to ${decision}.${reason ? ` Reason: ${reason}` : ""}`,
    actionUrl: `/companies/me`,
  }),

  rfqCreatedVendor: (rfqTitle: string, rfqId: number) => ({
    title: "New RFQ Matching Your Services",
    message: `A new request for quote "${rfqTitle}" is open for bids in your service area.`,
    actionUrl: `/rfq/${rfqId}`,
  }),

  quotationSubmittedOrganizer: (rfqTitle: string, rfqId: number, companyName: string) => ({
    title: "New Quotation Received",
    message: `Vendor "${companyName}" submitted a quotation for your RFQ "${rfqTitle}".`,
    actionUrl: `/rfq/${rfqId}/quotations`,
  }),

  contractAwardedVendor: (rfqTitle: string, orderNumber: string) => ({
    title: "Quotation Accepted & Order Created",
    message: `Congratulations! Your quotation for "${rfqTitle}" was selected. Service order ${orderNumber} is pending.`,
    actionUrl: `/service-orders`,
  }),

  quotationRejectedVendor: (rfqTitle: string) => ({
    title: "Quotation Not Selected",
    message: `Another quotation was selected for "${rfqTitle}". Thank you for bidding.`,
    actionUrl: `/quotations/mine`,
  }),

  rfqExpiredOrganizer: (rfqTitle: string, rfqId: number) => ({
    title: "RFQ Quotation Deadline Expired",
    message: `The quotation deadline for your RFQ "${rfqTitle}" has passed.`,
    actionUrl: `/rfq/${rfqId}`,
  }),

  orderStatusChanged: (orderNumber: string, newStatus: string, actorRole: string) => ({
    title: `Service Order ${orderNumber} ${newStatus}`,
    message: `Service order ${orderNumber} status changed to ${newStatus} by the ${actorRole}.`,
    actionUrl: `/service-orders`,
  }),

  checkinSuccessful: (eventTitle: string, ticketNumber: string) => ({
    title: "Check-in Successful",
    message: `Ticket ${ticketNumber} for "${eventTitle}" was checked in successfully. Enjoy the event!`,
    actionUrl: `/tickets/me`,
  }),

  eventReviewSubmitted: (eventTitle: string, rating: number) => ({
    title: "New Event Review",
    message: `Your event "${eventTitle}" received a new ${rating}-star review.`,
    actionUrl: `/events`,
  }),

  vendorReviewSubmitted: (orderNumber: string, rating: number) => ({
    title: "New Vendor Review",
    message: `You received a new ${rating}-star review for order #${orderNumber}.`,
    actionUrl: `/vendor/reviews`,
  }),

  disputeOpened: (disputeId: number, reason: string) => ({
    title: `Dispute #${disputeId} Opened`,
    message: `A new dispute (#${disputeId}) was opened: "${reason}".`,
    actionUrl: `/disputes/${disputeId}`,
  }),

  disputeUpdated: (disputeId: number, status: string, resolutionNotes?: string | null) => ({
    title: `Dispute #${disputeId} ${status}`,
    message: resolutionNotes
      ? `Dispute #${disputeId} is now ${status}. Notes: ${resolutionNotes}`
      : `Dispute #${disputeId} status changed to ${status}.`,
    actionUrl: `/disputes/${disputeId}`,
  }),

  eventUpdatedAttendees: (eventTitle: string, eventId: number, changedFields: string[]) => ({
    title: "Event Updated",
    message: `The event "${eventTitle}" has been updated (${changedFields.join(", ")}). Please check the latest details.`,
    actionUrl: `/events/${eventId}`,
  }),

  adminCreatedAdmins: (newAdminEmail: string, newAdminId: number) => ({
    title: "New Admin Account Created",
    message: `A new ADMIN account (${newAdminEmail}, ID: ${newAdminId}) was created.`,
    actionUrl: `/admin/users`,
  }),
};
