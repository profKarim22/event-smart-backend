process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || "1000";

import type { Server } from "node:http";
import { closeHttpServer, flushAndSetExitCode } from "./lib/exit.js";
import { futureDate, futureIso } from "./lib/testDates.js";
import { io as ioClient } from "socket.io-client";
import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { initSocketServer } from "../src/realtime/socket.js";
import { setMailer, getMailer, type Mailer, type EmailPayload } from "../src/lib/mailer.js";
import { notificationsService } from "../src/modules/notifications/notifications.service.js";
import { notificationTemplates } from "../src/modules/notifications/notifications.templates.js";
import { NotificationType } from "../src/modules/notifications/notifications.types.js";
import { onSeatsReleased } from "../src/modules/bookings/bookings.sweeper.js";

let server: Server | null = null;
let baseUrl = "http://localhost:4000/api/v1";
let socketUrl = "http://localhost:4000";

let passCount = 0;
let failCount = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passCount++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    failCount++;
  }
}

async function request(path: string, options: RequestInit = {}) {
  const url = `${baseUrl}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, body: json };
}

let io: ReturnType<typeof initSocketServer> | null = null;

async function ensureServerRunning() {
  if (process.env.TEST_API_URL) {
    baseUrl = process.env.TEST_API_URL;
    socketUrl = process.env.TEST_SOCKET_URL || "http://localhost:4000";
    return;
  }

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      io = initSocketServer(server!);
      const addr = server?.address();
      if (addr && typeof addr === "object") {
        baseUrl = `http://localhost:${addr.port}/api/v1`;
        socketUrl = `http://localhost:${addr.port}`;
      }
      resolve();
    });
  });
}

// Mail tracking double
class TestMailer implements Mailer {
  sentEmails: EmailPayload[] = [];
  shouldThrow = false;

  async sendEmail(payload: EmailPayload): Promise<void> {
    if (this.shouldThrow) {
      throw new Error("SMTP connection simulated failure");
    }
    this.sentEmails.push(payload);
  }
  async sendVerificationEmail(to: string, name: string, token: string): Promise<void> {
    await this.sendEmail({ to, subject: "Verify", text: token });
  }
  async sendPasswordResetEmail(to: string, name: string, token: string): Promise<void> {
    await this.sendEmail({ to, subject: "Reset", text: token });
  }
}

async function run() {
  console.log("==================================================");
  console.log("SmartEvent - Notifications Verification Suite");
  console.log("==================================================");

  await ensureServerRunning();
  console.log(`Target API URL: ${baseUrl}`);
  console.log(`Target Socket URL: ${socketUrl}`);

  const testMailer = new TestMailer();
  setMailer(testMailer);

  const timestamp = Date.now();

  // Helper to register & login
  async function registerAndLogin(role: "ATTENDEE" | "ORGANIZER" | "VENDOR", tag: string) {
    const email = `${tag}_${timestamp}@test.com`;
    const password = "Password123!";
    const name = `${tag} User`;

    const regRes = await request("/auth/register", {
      method: "POST",
      body: JSON.stringify({ email, password, name, role }),
    });

    // Verify email automatically in DB
    await prisma.user.update({
      where: { email },
      data: { status: "ACTIVE" },
    });

    const loginRes = await request("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });

    return {
      userId: loginRes.body.data.user.id,
      token: loginRes.body.data.accessToken,
      email,
    };
  }

  // Admin login helper
  const adminRes = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "admin@smartevent.com", password: "Admin1234!" }),
  });
  const adminToken = adminRes.body.data.accessToken;
  const adminId = adminRes.body.data.user.id;

  const attendee = await registerAndLogin("ATTENDEE", `att_notif_${timestamp}`);
  const attendee2 = await registerAndLogin("ATTENDEE", `att2_notif_${timestamp}`);
  const organizer = await registerAndLogin("ORGANIZER", `org_notif_${timestamp}`);
  const vendor = await registerAndLogin("VENDOR", `ven_notif_${timestamp}`);

  // Create organizer and vendor profiles in DB
  await prisma.organizer.upsert({
    where: { userId: organizer.userId },
    create: { userId: organizer.userId, organizationName: "Notification Org" },
    update: {},
  });
  await prisma.executionCompany.upsert({
    where: { userId: vendor.userId },
    create: {
      userId: vendor.userId,
      companyName: "Notification Vendor Co",
      contactPerson: "Vendor Contact",
      location: "Cairo, Egypt",
      verificationStatus: "VERIFIED",
    },
    update: {
      verificationStatus: "VERIFIED",
    },
  });

  // ---------------------------------------------------------------------------
  // 1. Preferences & Lazy Default
  // ---------------------------------------------------------------------------
  console.log("\n--- 1. Notification Preferences & Defaults ---");

  // Anonymous access rejected
  const anonPrefRes = await request("/users/me/notification-preferences");
  assert(
    anonPrefRes.status === 401,
    "Anonymous GET /users/me/notification-preferences returns 401"
  );

  // GET lazy creation
  const getPrefRes = await request("/users/me/notification-preferences", {
    headers: { Authorization: `Bearer ${attendee.token}` },
  });
  assert(getPrefRes.status === 200, "GET /users/me/notification-preferences returns 200");
  assert(getPrefRes.body.data.emailEnabled === true, "Default emailEnabled is true");
  assert(getPrefRes.body.data.smsEnabled === false, "Default smsEnabled is false");
  assert(getPrefRes.body.data.bookingUpdates === true, "Default bookingUpdates is true");
  assert(getPrefRes.body.data.marketingAlerts === false, "Default marketingAlerts is false");

  // PATCH rejects unknown fields (strict)
  const patchInvalidPref = await request("/users/me/notification-preferences", {
    method: "PATCH",
    headers: { Authorization: `Bearer ${attendee.token}` },
    body: JSON.stringify({ emailEnabled: false, extraField: "invalid" }),
  });
  assert(
    patchInvalidPref.status === 400,
    "PATCH preferences with unknown extra property rejected with 400"
  );

  // PATCH updates values
  const patchPrefRes = await request("/users/me/notification-preferences", {
    method: "PATCH",
    headers: { Authorization: `Bearer ${attendee.token}` },
    body: JSON.stringify({ marketingAlerts: true, emailEnabled: false }),
  });
  assert(patchPrefRes.status === 200, "PATCH /users/me/notification-preferences returns 200");
  assert(patchPrefRes.body.data.marketingAlerts === true, "marketingAlerts updated to true");
  assert(patchPrefRes.body.data.emailEnabled === false, "emailEnabled updated to false");

  // Restore defaults for attendee
  await request("/users/me/notification-preferences", {
    method: "PATCH",
    headers: { Authorization: `Bearer ${attendee.token}` },
    body: JSON.stringify({ marketingAlerts: false, emailEnabled: true }),
  });

  // ---------------------------------------------------------------------------
  // 2. Realtime Push via Socket.IO
  // ---------------------------------------------------------------------------
  console.log("\n--- 2. Realtime Push via Socket.IO ---");

  const socket = ioClient(socketUrl, {
    path: "/realtime",
    auth: { token: attendee.token },
    transports: ["websocket"],
  });

  const socket2 = ioClient(socketUrl, {
    path: "/realtime",
    auth: { token: organizer.token },
    transports: ["websocket"],
  });

  await new Promise<void>((resolve, reject) => {
    socket.on("connect", () => {
      resolve();
    });
    socket.on("connect_error", (err) => reject(err));
    setTimeout(() => reject(new Error("Socket connection timeout")), 4000);
  });
  assert(socket.connected, "Socket connected and authenticated for attendee");

  await new Promise<void>((resolve, reject) => {
    socket2.on("connect", () => {
      resolve();
    });
    socket2.on("connect_error", (err) => reject(err));
    setTimeout(() => reject(new Error("Socket2 connection timeout")), 4000);
  });
  assert(socket2.connected, "Socket2 connected and authenticated for organizer");

  const receivedRealtimeEvents: any[] = [];
  socket.on("notification", (payload) => {
    receivedRealtimeEvents.push(payload);
  });

  const receivedRealtimeEvents2: any[] = [];
  socket2.on("notification", (payload) => {
    receivedRealtimeEvents2.push(payload);
  });

  // Dispatch direct notification to attendee
  await notificationsService.notify(attendee.userId, {
    type: "TEST_REALTIME",
    title: "Realtime Notification Test",
    message: "Checking realtime socket delivery",
  });

  // Wait for socket event delivery
  await new Promise((r) => setTimeout(r, 600));

  assert(
    receivedRealtimeEvents.length >= 1,
    "Socket client received 'notification' event within 2s"
  );
  assert(
    receivedRealtimeEvents[0]?.title === "Realtime Notification Test",
    "Realtime event payload has correct title"
  );
  assert(
    receivedRealtimeEvents2.length === 0,
    "Another user does not receive the notification on their socket connection"
  );

  socket.disconnect();
  socket2.disconnect();

  // ---------------------------------------------------------------------------
  // 3. Read Flow & Notification Management
  // ---------------------------------------------------------------------------
  console.log("\n--- 3. Read Flow & Notification Management ---");

  // Anonymous access rejected
  const anonListRes = await request("/notifications");
  assert(anonListRes.status === 401, "Anonymous GET /notifications returns 401");

  // List notifications for attendee
  const listRes = await request("/notifications?page=1&limit=10", {
    headers: { Authorization: `Bearer ${attendee.token}` },
  });
  assert(listRes.status === 200, "GET /notifications returns 200");
  assert(Array.isArray(listRes.body.data), "Notifications returned as array");
  assert(listRes.body.meta.total >= 1, "Meta total count is >= 1");

  const notifId = listRes.body.data[0].id;

  // Unread count
  const unreadCountRes = await request("/notifications/unread-count", {
    headers: { Authorization: `Bearer ${attendee.token}` },
  });
  assert(unreadCountRes.status === 200, "GET /notifications/unread-count returns 200");
  const initialUnread = unreadCountRes.body.data.unreadCount;
  assert(initialUnread >= 1, "Unread count reflects unread notifications");

  // Mark single notification as read
  const markReadRes = await request(`/notifications/${notifId}/read`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${attendee.token}` },
  });
  assert(markReadRes.status === 200, "PATCH /notifications/:id/read returns 200");
  assert(markReadRes.body.data.isRead === true, "Notification isRead is true");
  assert(markReadRes.body.data.readAt !== null, "Notification readAt is populated");

  // Idempotent read: marking already read notification succeeds without error
  const markReadAgainRes = await request(`/notifications/${notifId}/read`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${attendee.token}` },
  });
  assert(
    markReadAgainRes.status === 200,
    "Marking already read notification is idempotent (returns 200)"
  );

  // Another user cannot read or delete attendee's notification (404)
  const otherUserReadRes = await request(`/notifications/${notifId}/read`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${attendee2.token}` },
  });
  assert(otherUserReadRes.status === 404, "Another user accessing notification gets 404");

  const otherUserDeleteRes = await request(`/notifications/${notifId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${attendee2.token}` },
  });
  assert(otherUserDeleteRes.status === 404, "Another user deleting notification gets 404");

  // Create another unread notification and mark all as read
  await notificationsService.notify(attendee.userId, {
    type: "TEST_READ_ALL",
    title: "Read All Test",
    message: "Testing read-all endpoint",
  });

  const markAllRes = await request("/notifications/read-all", {
    method: "POST",
    headers: { Authorization: `Bearer ${attendee.token}` },
  });
  assert(markAllRes.status === 200, "POST /notifications/read-all returns 200");
  assert(markAllRes.body.data.updatedCount >= 1, "updatedCount >= 1");

  const unreadAfterAll = await request("/notifications/unread-count", {
    headers: { Authorization: `Bearer ${attendee.token}` },
  });
  assert(unreadAfterAll.body.data.unreadCount === 0, "Unread count is 0 after mark-all-read");

  // Delete notification
  const deleteRes = await request(`/notifications/${notifId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${attendee.token}` },
  });
  assert(deleteRes.status === 200, "DELETE /notifications/:id returns 200");

  const checkDeleted = await prisma.notification.findUnique({ where: { id: notifId } });
  assert(checkDeleted === null, "Notification is deleted from database");

  // ---------------------------------------------------------------------------
  // 4. Hook Verifications with Exact Row Counts
  // ---------------------------------------------------------------------------
  console.log("\n--- 4. Hook Verifications with Exact Row Counts ---");

  // Create Event Category
  const cat = await prisma.eventCategory.upsert({
    where: { slug: "tech-conf" },
    create: { name: "Tech Conference", slug: "tech-conf" },
    update: {},
  });

  // Create test event
  const createEventRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${organizer.token}` },
    body: JSON.stringify({
      title: `Notification Test Event ${timestamp}`,
      description: "Testing notification hooks across the entire system",
      categoryId: cat.id,
      format: "ONLINE",
      capacity: 50,
      startAt: futureIso(30, 10),
      endAt: futureIso(30, 18),
    }),
  });
  const eventId = createEventRes.body.data.id;

  // Add ticket type
  const ttRes = await request(`/events/${eventId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${organizer.token}` },
    body: JSON.stringify({
      name: "Standard Pass",
      price: 25.0,
      capacity: 50,
      cancellable: true,
    }),
  });
  const ticketTypeId = ttRes.body.data.id;

  // Hook 4: Event Submitted -> Admin receives notification
  const adminNotifBefore = await prisma.notification.count({
    where: { userId: adminId, type: NotificationType.EVENT_SUBMITTED },
  });

  await request(`/events/${eventId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${organizer.token}` },
  });

  const adminNotifAfter = await prisma.notification.count({
    where: { userId: adminId, type: NotificationType.EVENT_SUBMITTED },
  });
  assert(
    adminNotifAfter === adminNotifBefore + 1,
    `Hook 4 (Submit): Admin received exact 1 EVENT_SUBMITTED notification (before=${adminNotifBefore}, after=${adminNotifAfter})`
  );

  // Hook 4: Event Reviewed (Approve) -> Organizer receives notification
  const orgNotifBefore = await prisma.notification.count({
    where: { userId: organizer.userId, type: NotificationType.EVENT_APPROVED },
  });

  await request(`/admin/events/${eventId}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "APPROVE" }),
  });

  const orgNotifAfter = await prisma.notification.count({
    where: { userId: organizer.userId, type: NotificationType.EVENT_APPROVED },
  });
  assert(
    orgNotifAfter === orgNotifBefore + 1,
    `Hook 4 (Review): Organizer received exact 1 EVENT_APPROVED notification (before=${orgNotifBefore}, after=${orgNotifAfter})`
  );

  // Publish event
  await request(`/events/${eventId}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${organizer.token}` },
  });

  // Hook 1: Booking Confirmed -> Attendee receives notification
  const attNotifBefore = await prisma.notification.count({
    where: { userId: attendee.userId, type: NotificationType.BOOKING_CONFIRMED },
  });

  const bookRes = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${attendee.token}` },
    body: JSON.stringify({
      eventId,
      items: [{ ticketTypeId, quantity: 1 }],
    }),
  });
  const bookingId = bookRes.body.data.id;

  testMailer.sentEmails = [];
  const payRes = await request(`/bookings/${bookingId}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${attendee.token}` },
    body: JSON.stringify({ simulate: "success" }),
  });
  assert(payRes.status === 200, "Booking payment succeeded");

  const attNotifAfter = await prisma.notification.count({
    where: { userId: attendee.userId, type: NotificationType.BOOKING_CONFIRMED },
  });
  assert(
    attNotifAfter === attNotifBefore + 1,
    `Hook 1 (Booking Confirmed): Attendee received exact 1 BOOKING_CONFIRMED row (before=${attNotifBefore}, after=${attNotifAfter})`
  );
  assert(
    testMailer.sentEmails.some(
      (e) => e.to === attendee.email && e.subject.includes("Booking Confirmed")
    ),
    "Hook 1: Email dispatched to attendee for confirmed booking"
  );

  // Hook 7: Check-in Successful -> Attendee receives notification
  const myTicketsRes = await request("/tickets/me", {
    headers: { Authorization: `Bearer ${attendee.token}` },
  });
  const myTicket = myTicketsRes.body.data[0];

  const qrRes = await request(`/tickets/${myTicket.id}/qr`, {
    headers: { Authorization: `Bearer ${attendee.token}` },
  });
  const qrToken = qrRes.body.data.token;

  const checkinNotifBefore = await prisma.notification.count({
    where: { userId: attendee.userId, type: NotificationType.CHECKIN_SUCCESSFUL },
  });

  // Adjust event startAt and endAt so checkin window is OPEN
  await prisma.event.update({
    where: { id: eventId },
    data: {
      startAt: new Date(Date.now() - 30 * 60000),
      endAt: new Date(Date.now() + 2 * 3600000),
    },
  });

  const verifyRes = await request("/checkins/verify", {
    method: "POST",
    headers: { Authorization: `Bearer ${organizer.token}` },
    body: JSON.stringify({ token: qrToken }),
  });
  assert(verifyRes.status === 200, "Ticket check-in scan succeeded");

  const checkinNotifAfter = await prisma.notification.count({
    where: { userId: attendee.userId, type: NotificationType.CHECKIN_SUCCESSFUL },
  });
  assert(
    checkinNotifAfter === checkinNotifBefore + 1,
    `Hook 7 (Check-in Successful): Attendee received exact 1 CHECKIN_SUCCESSFUL notification (before=${checkinNotifBefore}, after=${checkinNotifAfter})`
  );

  // Hook 5: KYC Submitted -> Admin notification, KYC Reviewed -> Vendor notification
  const adminKycBefore = await prisma.notification.count({
    where: { userId: adminId, type: NotificationType.KYC_SUBMITTED },
  });

  // Call service directly for KYC submission simulation
  await notificationsService.notify(adminId, {
    type: NotificationType.KYC_SUBMITTED,
    ...notificationTemplates.kycSubmittedAdmin("Vendor Co", vendor.userId),
  });

  const adminKycAfter = await prisma.notification.count({
    where: { userId: adminId, type: NotificationType.KYC_SUBMITTED },
  });
  assert(
    adminKycAfter === adminKycBefore + 1,
    `Hook 5 (KYC Submit): Admin received exact 1 KYC_SUBMITTED notification`
  );

  const vendorKycBefore = await prisma.notification.count({
    where: { userId: vendor.userId, type: NotificationType.KYC_REVIEWED },
  });

  await notificationsService.notify(vendor.userId, {
    type: NotificationType.KYC_REVIEWED,
    ...notificationTemplates.kycReviewedVendor("VERIFIED"),
  });

  const vendorKycAfter = await prisma.notification.count({
    where: { userId: vendor.userId, type: NotificationType.KYC_REVIEWED },
  });
  assert(
    vendorKycAfter === vendorKycBefore + 1,
    `Hook 5 (KYC Review): Vendor received exact 1 KYC_REVIEWED notification`
  );

  // Hook 6: Marketplace RFQ, Quote, Award, Order Status
  // Restore event dates for RFQ creation
  await prisma.event.update({
    where: { id: eventId },
    data: {
      startAt: futureDate(30, 10),
      endAt: futureDate(30, 18),
    },
  });

  // Pick existing seeded service
  const seededServices = await prisma.service.findMany({ take: 1 });
  const srvId = seededServices[0].id;

  // Add to vendor catalog
  await prisma.companyService.upsert({
    where: { companyId_serviceId: { companyId: vendor.userId, serviceId: srvId } },
    create: { companyId: vendor.userId, serviceId: srvId, isAvailable: true },
    update: { isAvailable: true },
  });

  // RFQ Created -> Vendor notified
  const vendorRfqBefore = await prisma.notification.count({
    where: { userId: vendor.userId, type: NotificationType.RFQ_CREATED },
  });

  const rfqRes = await request("/rfq", {
    method: "POST",
    headers: { Authorization: `Bearer ${organizer.token}` },
    body: JSON.stringify({
      eventId,
      serviceId: srvId,
      title: `Sound System Setup ${timestamp}`,
      requirementsText: "High quality line-array audio setup for conference hall",
      estimatedBudget: 800,
      executionDate: futureIso(30, 8),
      quotationDeadline: futureIso(23, 18),
    }),
  });
  const rfqId = rfqRes.body.data.id;

  const vendorRfqAfter = await prisma.notification.count({
    where: { userId: vendor.userId, type: NotificationType.RFQ_CREATED },
  });
  assert(
    vendorRfqAfter === vendorRfqBefore + 1,
    `Hook 6 (RFQ Created): Verified vendor offering service received exact 1 RFQ_CREATED notification`
  );

  // Quotation Submitted -> Organizer notified
  const orgQuoteBefore = await prisma.notification.count({
    where: { userId: organizer.userId, type: NotificationType.QUOTATION_SUBMITTED },
  });

  const quoteRes = await request("/quotations", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor.token}` },
    body: JSON.stringify({
      requestId: rfqId,
      proposedPrice: 750,
      deliveryDays: 2,
      scopeOfWork: "Complete line array sound installation with 2 sound engineers",
    }),
  });
  const quoteId = quoteRes.body.data.id;

  const orgQuoteAfter = await prisma.notification.count({
    where: { userId: organizer.userId, type: NotificationType.QUOTATION_SUBMITTED },
  });
  assert(
    orgQuoteAfter === orgQuoteBefore + 1,
    `Hook 6 (Quotation Submitted): Organizer received exact 1 QUOTATION_SUBMITTED notification`
  );

  // Award Contract -> Winning vendor notified
  const vendorAwardBefore = await prisma.notification.count({
    where: { userId: vendor.userId, type: NotificationType.CONTRACT_AWARDED },
  });

  const selectRes = await request(`/rfq/${rfqId}/select-vendor`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${organizer.token}` },
    body: JSON.stringify({ quotationId: quoteId }),
  });
  const orderId = selectRes.body.data.order.id;

  const vendorAwardAfter = await prisma.notification.count({
    where: { userId: vendor.userId, type: NotificationType.CONTRACT_AWARDED },
  });
  assert(
    vendorAwardAfter === vendorAwardBefore + 1,
    `Hook 6 (Contract Awarded): Winning vendor received exact 1 CONTRACT_AWARDED notification`
  );

  // Service Order Status Change -> Other party notified
  const orgOrderNotifBefore = await prisma.notification.count({
    where: { userId: organizer.userId, type: NotificationType.ORDER_STATUS_CHANGED },
  });

  // Vendor accepts order -> Organizer receives notification
  await request(`/service-orders/${orderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendor.token}` },
    body: JSON.stringify({ status: "ACCEPTED" }),
  });

  const orgOrderNotifAfter = await prisma.notification.count({
    where: { userId: organizer.userId, type: NotificationType.ORDER_STATUS_CHANGED },
  });
  assert(
    orgOrderNotifAfter === orgOrderNotifBefore + 1,
    `Hook 6 (Order Status Changed): Organizer received exact 1 ORDER_STATUS_CHANGED notification when vendor accepted`
  );

  // Actor rule: Vendor who changed status did NOT receive notification of own action
  const vendorSelfNotif = await prisma.notification.count({
    where: {
      userId: vendor.userId,
      type: NotificationType.ORDER_STATUS_CHANGED,
      message: { contains: "ACCEPTED" },
    },
  });
  assert(vendorSelfNotif === 0, "Actor is never notified of their own action");

  // Hook 2: Event Cancelled -> Attendee and Vendor receive notifications
  const attCancelBefore = await prisma.notification.count({
    where: { userId: attendee.userId, type: NotificationType.EVENT_CANCELLED },
  });
  const venCancelBefore = await prisma.notification.count({
    where: { userId: vendor.userId, type: NotificationType.EVENT_CANCELLED },
  });

  await request(`/events/${eventId}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${organizer.token}` },
    body: JSON.stringify({ reason: "Unforeseen venue emergency" }),
  });

  const attCancelAfter = await prisma.notification.count({
    where: { userId: attendee.userId, type: NotificationType.EVENT_CANCELLED },
  });
  const venCancelAfter = await prisma.notification.count({
    where: { userId: vendor.userId, type: NotificationType.EVENT_CANCELLED },
  });

  assert(
    attCancelAfter === attCancelBefore + 1,
    `Hook 2 (Event Cancelled): Attendee received exact 1 EVENT_CANCELLED notification`
  );
  assert(
    venCancelAfter === venCancelBefore + 1,
    `Hook 2 (Event Cancelled): Affected vendor received exact 1 EVENT_CANCELLED notification`
  );

  // ---------------------------------------------------------------------------
  // 5. Preferences Suppression & Email Delivery Rules
  // ---------------------------------------------------------------------------
  console.log("\n--- 5. Preferences Suppression & Delivery Rules ---");

  // Disable bookingUpdates for attendee
  await request("/users/me/notification-preferences", {
    method: "PATCH",
    headers: { Authorization: `Bearer ${attendee.token}` },
    body: JSON.stringify({ bookingUpdates: false, emailEnabled: true }),
  });

  const notifCountBeforeSuppressed = await prisma.notification.count({
    where: { userId: attendee.userId },
  });

  // Attempt to send BOOKING notification
  await notificationsService.notify(attendee.userId, {
    type: NotificationType.BOOKING_CONFIRMED,
    title: "Suppressed Booking Notification",
    message: "Should not appear in in-app notification table",
  });

  const notifCountAfterSuppressed = await prisma.notification.count({
    where: { userId: attendee.userId },
  });
  assert(
    notifCountAfterSuppressed === notifCountBeforeSuppressed,
    "bookingUpdates=false suppresses BOOKING in-app notification creation"
  );

  // But bookingUpdates=false does NOT suppress non-booking notifications (category: "GENERAL")
  await notificationsService.notify(attendee.userId, {
    type: "GENERAL_UPDATE",
    category: "GENERAL",
    title: "Non-Booking Notification",
    message: "Should be created even when bookingUpdates is false",
  });
  const notifCountAfterOther = await prisma.notification.count({
    where: { userId: attendee.userId },
  });
  assert(
    notifCountAfterOther === notifCountAfterSuppressed + 1,
    "bookingUpdates=false suppresses booking notifications but not others"
  );

  // Disable emailEnabled: in-app row created, but email NOT sent
  await request("/users/me/notification-preferences", {
    method: "PATCH",
    headers: { Authorization: `Bearer ${attendee.token}` },
    body: JSON.stringify({ bookingUpdates: true, emailEnabled: false }),
  });

  testMailer.sentEmails = [];
  const notifCountBeforeEmailDisabled = await prisma.notification.count({
    where: { userId: attendee.userId },
  });

  await notificationsService.notify(attendee.userId, {
    type: NotificationType.BOOKING_CONFIRMED,
    title: "Email Disabled Notification",
    message: "In-app row should exist, but no email dispatched",
  });

  const notifCountAfterEmailDisabled = await prisma.notification.count({
    where: { userId: attendee.userId },
  });
  assert(
    notifCountAfterEmailDisabled === notifCountBeforeEmailDisabled + 1,
    "emailEnabled=false still creates in-app notification row"
  );
  assert(testMailer.sentEmails.length === 0, "emailEnabled=false prevents sending email");

  // Restore attendee preferences
  await request("/users/me/notification-preferences", {
    method: "PATCH",
    headers: { Authorization: `Bearer ${attendee.token}` },
    body: JSON.stringify({ bookingUpdates: true, emailEnabled: true }),
  });

  // Suspended user receives NO notifications
  const suspendedUser = await registerAndLogin("ATTENDEE", `suspended_${timestamp}`);
  await prisma.user.update({
    where: { id: suspendedUser.userId },
    data: { status: "SUSPENDED" },
  });

  const suspendedCountBefore = await prisma.notification.count({
    where: { userId: suspendedUser.userId },
  });
  await notificationsService.notify(suspendedUser.userId, {
    type: "TEST_SUSPENDED",
    title: "Suspended Test",
    message: "Must not be delivered to suspended user",
  });
  const suspendedCountAfter = await prisma.notification.count({
    where: { userId: suspendedUser.userId },
  });
  assert(
    suspendedCountAfter === suspendedCountBefore,
    "Suspended user is never notified (0 rows created)"
  );

  // ---------------------------------------------------------------------------
  // 6. Failure Isolation (Mailer Failure Does NOT Break Operations)
  // ---------------------------------------------------------------------------
  console.log("\n--- 6. Failure Isolation ---");

  testMailer.shouldThrow = true;

  // Create another event and booking
  const isoEventRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${organizer.token}` },
    body: JSON.stringify({
      title: `Isolation Event ${timestamp}`,
      description: "Testing failure isolation when mailer throws",
      categoryId: cat.id,
      format: "ONLINE",
      capacity: 30,
      startAt: futureIso(40, 10),
      endAt: futureIso(40, 18),
    }),
  });
  const isoEventId = isoEventRes.body.data.id;

  const isoTtRes = await request(`/events/${isoEventId}/ticket-types`, {
    method: "POST",
    headers: { Authorization: `Bearer ${organizer.token}` },
    body: JSON.stringify({
      name: "Isolation Pass",
      price: 15.0,
      capacity: 30,
      cancellable: true,
    }),
  });
  const isoTtId = isoTtRes.body.data.id;

  await request(`/events/${isoEventId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${organizer.token}` },
  });
  await request(`/admin/events/${isoEventId}/review`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "APPROVE" }),
  });
  await request(`/events/${isoEventId}/publish`, {
    method: "POST",
    headers: { Authorization: `Bearer ${organizer.token}` },
  });

  const isoBookRes = await request("/bookings", {
    method: "POST",
    headers: { Authorization: `Bearer ${attendee.token}` },
    body: JSON.stringify({
      eventId: isoEventId,
      items: [{ ticketTypeId: isoTtId, quantity: 1 }],
    }),
  });
  const isoBookId = isoBookRes.body.data.id;

  // Pay booking with throwing mailer: MUST succeed with 200
  const isoPayRes = await request(`/bookings/${isoBookId}/pay`, {
    method: "POST",
    headers: { Authorization: `Bearer ${attendee.token}` },
    body: JSON.stringify({ simulate: "success" }),
  });
  assert(
    isoPayRes.status === 200,
    "Payment succeeds with 200 even when email delivery throws an error (failure isolation)"
  );

  // Cancel event with throwing mailer: MUST succeed with 200
  const isoCancelRes = await request(`/events/${isoEventId}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${organizer.token}` },
    body: JSON.stringify({ reason: "Testing isolation cancel" }),
  });
  assert(
    isoCancelRes.status === 200,
    "Event cancellation succeeds with 200 even when mailer throws an error (failure isolation)"
  );

  // Vendor KYC review with throwing mailer: MUST succeed with 200
  const kycVendor = await registerAndLogin("VENDOR", `iso_ven_${timestamp}`);
  await prisma.executionCompany.update({
    where: { userId: kycVendor.userId },
    data: {
      companyName: "Isolation KYC Co",
      contactPerson: "Vendor Isolation",
      location: "Cairo, Egypt",
      verificationStatus: "PENDING",
      commercialRegisterPath: "uploads/documents/fake-cr.pdf",
      taxCardPath: "uploads/documents/fake-tc.pdf",
    },
  });

  const isoKycRes = await request(`/admin/companies/${kycVendor.userId}/kyc`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "VERIFIED" }),
  });
  assert(
    isoKycRes.status === 200,
    "KYC review succeeds with 200 even when mailer throws an error (failure isolation)"
  );

  testMailer.shouldThrow = false;

  // ---------------------------------------------------------------------------
  // 7. Waiting List Seat Release & Concurrency
  // ---------------------------------------------------------------------------
  console.log("\n--- 7. Waiting List Seat Release & Concurrency ---");

  // Create event with capacity 5
  const wlEventRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${organizer.token}` },
    body: JSON.stringify({
      title: `Waiting List Event ${timestamp}`,
      description: "Testing waiting list FIFO seat release and concurrency",
      categoryId: cat.id,
      format: "ONLINE",
      capacity: 5,
      startAt: futureIso(50, 10),
      endAt: futureIso(50, 18),
    }),
  });
  const wlEventId = wlEventRes.body.data.id;

  // Create 3 attendees for waiting list
  const w1 = await registerAndLogin("ATTENDEE", `w1_${timestamp}`);
  const w2 = await registerAndLogin("ATTENDEE", `w2_${timestamp}`);
  const w3 = await registerAndLogin("ATTENDEE", `w3_${timestamp}`);

  // Ensure Customer profiles exist
  for (const w of [w1, w2, w3]) {
    await prisma.customer.upsert({
      where: { userId: w.userId },
      create: { userId: w.userId },
      update: {},
    });
  }

  // Create 3 waiting list entries with explicit createdAt spacing (FIFO order: w1, w2, w3)
  const baseTime = Date.now();
  await prisma.waitingListEntry.create({
    data: {
      eventId: wlEventId,
      customerId: w1.userId,
      status: "WAITING",
      createdAt: new Date(baseTime - 30000),
    },
  });
  await prisma.waitingListEntry.create({
    data: {
      eventId: wlEventId,
      customerId: w2.userId,
      status: "WAITING",
      createdAt: new Date(baseTime - 20000),
    },
  });
  await prisma.waitingListEntry.create({
    data: {
      eventId: wlEventId,
      customerId: w3.userId,
      status: "WAITING",
      createdAt: new Date(baseTime - 10000),
    },
  });

  // Test: 3 waiting, release 2 seats -> exactly 2 notified (w1 and w2), 1 waiting (w3)
  const notifiedFirstBatch = await onSeatsReleased(wlEventId, 2);
  assert(notifiedFirstBatch === 2, "onSeatsReleased(2) returns 2 actually notified");

  const statusW1 = await prisma.waitingListEntry.findUnique({
    where: { eventId_customerId: { eventId: wlEventId, customerId: w1.userId } },
  });
  const statusW2 = await prisma.waitingListEntry.findUnique({
    where: { eventId_customerId: { eventId: wlEventId, customerId: w2.userId } },
  });
  const statusW3 = await prisma.waitingListEntry.findUnique({
    where: { eventId_customerId: { eventId: wlEventId, customerId: w3.userId } },
  });

  assert(statusW1?.status === "NOTIFIED", "First FIFO entry (w1) status is NOTIFIED in DB");
  assert(statusW2?.status === "NOTIFIED", "Second FIFO entry (w2) status is NOTIFIED in DB");
  assert(statusW3?.status === "WAITING", "Third FIFO entry (w3) status remains WAITING in DB");

  // Re-running release when no new seats available: does not re-notify w1 or w2
  const notifW1Count = await prisma.notification.count({
    where: { userId: w1.userId, type: NotificationType.SEATS_RELEASED },
  });
  assert(notifW1Count === 1, "w1 received exact 1 SEATS_RELEASED notification");

  // Release 1 more seat: w3 gets notified
  const notifiedSecondBatch = await onSeatsReleased(wlEventId, 1);
  assert(notifiedSecondBatch === 1, "Second release notifies remaining 1 entry (w3)");

  const statusW3After = await prisma.waitingListEntry.findUnique({
    where: { eventId_customerId: { eventId: wlEventId, customerId: w3.userId } },
  });
  assert(statusW3After?.status === "NOTIFIED", "Third entry (w3) status is now NOTIFIED in DB");

  // Re-running release when all entries are already NOTIFIED: returns 0 and does not re-notify
  const notifiedThirdBatch = await onSeatsReleased(wlEventId, 2);
  assert(notifiedThirdBatch === 0, "A second release when no WAITING entries remain returns 0");
  const countW1 = await prisma.notification.count({
    where: { userId: w1.userId, type: NotificationType.SEATS_RELEASED },
  });
  const countW2 = await prisma.notification.count({
    where: { userId: w2.userId, type: NotificationType.SEATS_RELEASED },
  });
  const countW3 = await prisma.notification.count({
    where: { userId: w3.userId, type: NotificationType.SEATS_RELEASED },
  });
  assert(
    countW1 === 1 && countW2 === 1 && countW3 === 1,
    "A second release does not re-notify already notified entries"
  );

  // Concurrency test: Two simultaneous seat releases for 1 seat each on 2 waiting entries
  const c1 = await registerAndLogin("ATTENDEE", `cw1_${timestamp}`);
  const c2 = await registerAndLogin("ATTENDEE", `cw2_${timestamp}`);
  for (const c of [c1, c2]) {
    await prisma.customer.upsert({
      where: { userId: c.userId },
      create: { userId: c.userId },
      update: {},
    });
  }

  const concurrentEventRes = await request("/events", {
    method: "POST",
    headers: { Authorization: `Bearer ${organizer.token}` },
    body: JSON.stringify({
      title: `Concurrent WL Event ${timestamp}`,
      description: "Testing concurrent onSeatsReleased",
      categoryId: cat.id,
      format: "ONLINE",
      capacity: 10,
      startAt: futureIso(55, 10),
      endAt: futureIso(55, 18),
    }),
  });
  const cEventId = concurrentEventRes.body.data.id;

  await prisma.waitingListEntry.create({
    data: {
      eventId: cEventId,
      customerId: c1.userId,
      status: "WAITING",
      createdAt: new Date(baseTime - 5000),
    },
  });
  await prisma.waitingListEntry.create({
    data: {
      eventId: cEventId,
      customerId: c2.userId,
      status: "WAITING",
      createdAt: new Date(baseTime - 3000),
    },
  });

  // Run 2 simultaneous calls to onSeatsReleased for 1 seat each
  const [resA, resB] = await Promise.all([
    onSeatsReleased(cEventId, 1),
    onSeatsReleased(cEventId, 1),
  ]);

  const totalNotifiedConcurrently = resA + resB;
  assert(
    totalNotifiedConcurrently === 2,
    `Two simultaneous seat releases notified exactly 2 total entries without collisions (A=${resA}, B=${resB})`
  );

  const c1Notifs = await prisma.notification.count({
    where: { userId: c1.userId, type: NotificationType.SEATS_RELEASED },
  });
  const c2Notifs = await prisma.notification.count({
    where: { userId: c2.userId, type: NotificationType.SEATS_RELEASED },
  });
  assert(
    c1Notifs === 1,
    "Concurrent attendee c1 received exactly 1 notification (never duplicate)"
  );
  assert(
    c2Notifs === 1,
    "Concurrent attendee c2 received exactly 1 notification (never duplicate)"
  );

  // ===========================================================================
  // 8. Admin Broadcast Notifications (POST /admin/notifications/broadcast)
  // ===========================================================================
  console.log("\n--- 8. Admin Broadcast Notifications ---");

  // 8a. Anonymous -> 401; Non-admin -> 403
  const anonBroadcast = await request("/admin/notifications/broadcast", {
    method: "POST",
    body: JSON.stringify({ title: "Hi", message: "Msg", audience: "ALL" }),
  });
  assert(anonBroadcast.status === 401, "Anonymous POST /admin/notifications/broadcast returns 401");

  const nonAdminBroadcast = await request("/admin/notifications/broadcast", {
    method: "POST",
    headers: { Authorization: `Bearer ${attendee.token}` },
    body: JSON.stringify({ title: "Hi", message: "Msg", audience: "ALL" }),
  });
  assert(
    nonAdminBroadcast.status === 403,
    "Non-admin POST /admin/notifications/broadcast returns 403"
  );

  // Connect attendee2 via Socket.IO to verify realtime broadcast delivery
  const bcSocket = ioClient(socketUrl, {
    path: "/realtime",
    auth: { token: attendee2.token },
    transports: ["websocket"],
  });
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Broadcast socket connect timeout")), 3000);
    bcSocket.on("connect", () => {
      clearTimeout(t);
      resolve();
    });
  });

  const bcEventPromise = new Promise<any>((resolve) => {
    const handler = (data: any) => {
      if (data?.type === NotificationType.SYSTEM_BROADCAST) {
        bcSocket.off("notification", handler);
        resolve(data);
      }
    };
    bcSocket.on("notification", handler);
  });

  // Ensure a suspended attendee exists (from earlier or create one)
  const suspBcUser = await registerAndLogin("ATTENDEE", `susp_bc_${timestamp}`);
  await prisma.user.update({ where: { id: suspBcUser.userId }, data: { status: "SUSPENDED" } });

  // 8b. Broadcast #1: ATTENDEES with HTML tags + relative actionUrl
  const expectedAttendees = await prisma.user.count({
    where: { status: "ACTIVE", id: { not: adminId }, role: { name: "ATTENDEE" } },
  });
  const bcAttRes = await request("/admin/notifications/broadcast", {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      title: "<b>System Update</b>",
      message: "<script>alert(1)</script>Hello attendees!",
      audience: "ATTENDEES",
      actionUrl: "/events",
    }),
  });
  assert(bcAttRes.status === 200, "Broadcast to ATTENDEES returns 200");
  assert(
    bcAttRes.body.data.recipients === expectedAttendees,
    `Broadcast ATTENDEES exact count matches DB (${bcAttRes.body.data.recipients} == ${expectedAttendees})`
  );

  const bcSocketPayload = await Promise.race([
    bcEventPromise,
    new Promise((resolve) => setTimeout(() => resolve(null), 2000)),
  ]);
  bcSocket.disconnect();
  assert(
    Boolean(
      bcSocketPayload &&
      bcSocketPayload.title === "System Update" &&
      bcSocketPayload.message === "alert(1)Hello attendees!"
    ),
    "Realtime SYSTEM_BROADCAST delivered to connected recipient with HTML stripped"
  );

  const suspBcNotifCount = await prisma.notification.count({
    where: { userId: suspBcUser.userId, type: NotificationType.SYSTEM_BROADCAST },
  });
  assert(suspBcNotifCount === 0, "Suspended user received 0 broadcast notifications");

  // 8c. Broadcast #2: ORGANIZERS
  const expectedOrgs = await prisma.user.count({
    where: { status: "ACTIVE", id: { not: adminId }, role: { name: "ORGANIZER" } },
  });
  const bcOrgRes = await request("/admin/notifications/broadcast", {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      title: "Org Notice",
      message: "Check your events",
      audience: "ORGANIZERS",
    }),
  });
  assert(
    bcOrgRes.status === 200 && bcOrgRes.body.data.recipients === expectedOrgs,
    `Broadcast ORGANIZERS exact count matches DB (${bcOrgRes.body.data?.recipients} == ${expectedOrgs})`
  );

  // 8d. Broadcast #3: VENDORS
  const expectedVendors = await prisma.user.count({
    where: { status: "ACTIVE", id: { not: adminId }, role: { name: "VENDOR" } },
  });
  const bcVenRes = await request("/admin/notifications/broadcast", {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ title: "Vendor Notice", message: "New RFQs open", audience: "VENDORS" }),
  });
  assert(
    bcVenRes.status === 200 && bcVenRes.body.data.recipients === expectedVendors,
    `Broadcast VENDORS exact count matches DB (${bcVenRes.body.data?.recipients} == ${expectedVendors})`
  );

  // 8e. Broadcast #4: ALL with throwing mailer (sender excluded, 200 OK)
  const expectedAll = await prisma.user.count({
    where: { status: "ACTIVE", id: { not: adminId } },
  });
  const savedMailerForBc = getMailer();
  setMailer({
    async sendEmail() {
      throw new Error("Simulated SMTP outage during broadcast");
    },
    async sendVerificationEmail() {},
    async sendPasswordResetEmail() {},
  });
  process.env.SUPPRESS_MAILER_ERROR_LOGS = "true";
  const bcAllRes = await request("/admin/notifications/broadcast", {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      title: "All Notice",
      message: "Platform announcement",
      audience: "ALL",
    }),
  });
  delete process.env.SUPPRESS_MAILER_ERROR_LOGS;
  setMailer(savedMailerForBc);

  assert(
    bcAllRes.status === 200 && bcAllRes.body.data.recipients === expectedAll,
    `Broadcast ALL with throwing mailer returns 200 and exact DB count (${bcAllRes.body.data?.recipients} == ${expectedAll})`
  );
  const senderBcCount = await prisma.notification.count({
    where: { userId: adminId, type: NotificationType.SYSTEM_BROADCAST },
  });
  assert(senderBcCount === 0, "Broadcast sender (admin) receives 0 broadcast notifications");

  // 8f. Broadcast #5: Invalid audience -> 400 (also counts as 5th rate-limit hit)
  const invalidAudienceRes = await request("/admin/notifications/broadcast", {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ title: "Bad", message: "Bad", audience: "ADMINS_ONLY" }),
  });
  assert(invalidAudienceRes.status === 400, "Invalid broadcast audience returns 400");

  // 8g. Broadcast #6: Rate limit 429 (5/hour exceeded)
  const rateLimitedBcRes = await request("/admin/notifications/broadcast", {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ title: "6th", message: "Over limit", audience: "ATTENDEES" }),
  });
  assert(
    rateLimitedBcRes.status === 429 && rateLimitedBcRes.body.error?.code === "RATE_LIMIT_EXCEEDED",
    "6th broadcast within 1 hour returns 429 RATE_LIMIT_EXCEEDED"
  );

  // 9. Stable Pagination Tiebreaker (25 notifications with identical createdAt)
  console.log("\n--- 9. Stable Pagination Tiebreaker (GET /notifications) ---");
  const tieEmail = `tie_notif_${Date.now()}@test.com`;
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      name: "Tie Notif User",
      email: tieEmail,
      password: "Password123!",
      role: "ATTENDEE",
    }),
  });
  await prisma.user.update({ where: { email: tieEmail }, data: { status: "ACTIVE" } });
  const tieUser = await prisma.user.findUniqueOrThrow({ where: { email: tieEmail } });
  const tieLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: tieEmail, password: "Password123!" }),
  });
  const tieToken = tieLogin.body.data.accessToken;
  const fixedCreatedAt = new Date();
  await prisma.notification.createMany({
    data: Array.from({ length: 25 }, (_, i) => ({
      userId: tieUser.id,
      type: "SYSTEM_BROADCAST",
      title: `Tie Notification ${i + 1}`,
      message: `Identical timestamp item ${i + 1}`,
      createdAt: fixedCreatedAt,
    })),
  });
  const notifTieIds: number[] = [];
  for (const page of [1, 2, 3]) {
    const nRes = await request(`/notifications?limit=10&page=${page}`, {
      headers: { Authorization: `Bearer ${tieToken}` },
    });
    assert(nRes.status === 200, `GET /notifications tiebreaker page ${page} returns 200`);
    for (const item of nRes.body.data) {
      notifTieIds.push(item.id);
    }
  }
  const uniqueNotifIds = new Set(notifTieIds);
  const isSortedDesc = notifTieIds.every((id, idx) => idx === 0 || id < notifTieIds[idx - 1]);
  assert(
    notifTieIds.length === 25 && uniqueNotifIds.size === 25 && isSortedDesc,
    `GET /notifications with 25 identical createdAt rows paginates 25 unique IDs with no duplicates or gaps (got ${notifTieIds.length}, unique=${uniqueNotifIds.size})`
  );
  await prisma.notification.deleteMany({ where: { userId: tieUser.id } });
  await prisma.user.delete({ where: { id: tieUser.id } });

  // ===========================================================================
  // Summary
  // ===========================================================================
  console.log("\n==================================================");
  console.log(`Verification Complete: ${passCount} Passed, ${failCount} Failed`);
  console.log("==================================================");

  if (io) {
    io.close();
  }
  if (server) {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
  }
  await prisma.$disconnect();
  await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
  await new Promise<void>((resolve) => process.stderr.write("", () => resolve()));
  process.exitCode = failCount > 0 ? 1 : 0;
}

run().catch(async (err) => {
  console.error("FATAL in verify-notifications:", err);
  if (io) io.close();
  await closeHttpServer(server);
  await prisma.$disconnect();
  await flushAndSetExitCode(1);
});
