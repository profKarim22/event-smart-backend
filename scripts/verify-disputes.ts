import "dotenv/config";
import assert from "node:assert/strict";
import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { initSocketServer } from "../src/realtime/socket.js";
import { hashPassword } from "../src/common/security.js";
import { flushAndSetExitCode } from "./lib/exit.js";

let passCount = 0;
let failCount = 0;

function pass(label: string) {
  passCount++;
  console.log(`PASS: ${label}`);
}

function failTest(label: string, err: unknown) {
  failCount++;
  console.error(`FAIL: ${label} —`, err instanceof Error ? err.message : err);
}

async function check(label: string, fn: () => Promise<void>) {
  try {
    await fn();
    pass(label);
  } catch (err) {
    failTest(label, err);
  }
}

async function req(
  baseUrl: string,
  path: string,
  options: RequestInit = {}
): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers as Record<string, string> | undefined),
    },
  });
  const text = await res.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

async function main() {
  process.env.AUTH_RATE_LIMIT_MAX = "500";
  process.env.PAYMENT_RATE_LIMIT_MAX = "500";

  const server = await new Promise<import("node:http").Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const io = initSocketServer(server);
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 4000;
  const baseUrl = `http://localhost:${port}/api/v1`;

  const ts = Date.now();
  const pw = "DisputePass123!";
  const createdUserIds: number[] = [];

  try {
    // Seed test users directly with roles
    const roles = await prisma.role.findMany();
    const roleMap = new Map(roles.map((r) => [r.name, r.id]));
    const pwHash = await hashPassword(pw);

    async function makeUser(roleName: "ATTENDEE" | "ORGANIZER" | "VENDOR" | "ADMIN", tag: string) {
      const email = `dispute.${tag}.${ts}@test.local`;
      const u = await prisma.user.create({
        data: {
          email,
          passwordHash: pwHash,
          name: `Dispute ${tag}`,
          roleId: roleMap.get(roleName)!,
          status: "ACTIVE",
        },
      });
      createdUserIds.push(u.id);
      if (roleName === "ATTENDEE") {
        await prisma.customer.create({ data: { userId: u.id, city: "Cairo" } });
      } else if (roleName === "ORGANIZER") {
        await prisma.organizer.create({ data: { userId: u.id, organizationName: `Org ${tag}` } });
      } else if (roleName === "VENDOR") {
        await prisma.executionCompany.create({
          data: {
            userId: u.id,
            companyName: `Vendor ${tag}`,
            contactPerson: "Dispute Vendor Contact",
            location: "Cairo",
            verificationStatus: "VERIFIED",
          },
        });
      }
      const login = await req(baseUrl, "/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password: pw }),
      });
      return { id: u.id, token: login.body.data.accessToken as string };
    }

    const admin = await makeUser("ADMIN", "admin");
    const org = await makeUser("ORGANIZER", "org");
    const att = await makeUser("ATTENDEE", "att");
    const outsider = await makeUser("ATTENDEE", "outsider");
    const vendor = await makeUser("VENDOR", "vendor");

    const cat = await prisma.eventCategory.findFirstOrThrow();
    const venue = await prisma.venue.findFirstOrThrow();
    const svc = await prisma.service.findFirstOrThrow();

    const event = await prisma.event.create({
      data: {
        organizerId: org.id,
        categoryId: cat.id,
        venueId: venue.id,
        title: `Dispute Test Event ${ts}`,
        description: "Test event for dispute verification",
        format: "IN_PERSON",
        capacity: 50,
        startAt: new Date(Date.now() + 7 * 86_400_000),
        endAt: new Date(Date.now() + 8 * 86_400_000),
        status: "PUBLISHED",
      },
    });
    const tt = await prisma.ticketType.create({
      data: {
        eventId: event.id,
        name: "Standard",
        price: 100,
        capacity: 50,
        availableQuantity: 49,
      },
    });
    const booking = await prisma.booking.create({
      data: {
        customerId: att.id,
        eventId: event.id,
        totalAmount: 100,
        status: "CONFIRMED",
      },
    });

    // Marketplace RFQ -> Quotation -> Contract -> ServiceOrder
    const rfq = await prisma.serviceRequest.create({
      data: {
        organizerId: org.id,
        eventId: event.id,
        serviceId: svc.id,
        title: `Dispute RFQ ${ts}`,
        requirementsText: "Sound setup for dispute verification",
        executionDate: new Date(Date.now() + 6 * 86_400_000),
        quotationDeadline: new Date(Date.now() + 3 * 86_400_000),
        status: "AWARDED",
      },
    });
    const quotation = await prisma.quotation.create({
      data: {
        requestId: rfq.id,
        companyId: vendor.id,
        proposedPrice: 5000,
        scopeOfWork: "Full AV package",
        deliveryDays: 2,
        status: "ACCEPTED",
      },
    });
    const contract = await prisma.contract.create({
      data: {
        quotationId: quotation.id,
        termsText: "Standard contract terms",
        status: "ACTIVE",
      },
    });
    const order = await prisma.serviceOrder.create({
      data: {
        contractId: contract.id,
        orderNumber: `SO-${String(ts).slice(-8)}`,
        status: "IN_PROGRESS",
      },
    });

    let bookingDisputeId = 0;
    let orderDisputeId = 0;

    await check("POST /disputes rejects missing target (400)", async () => {
      const r = await req(baseUrl, "/disputes", {
        method: "POST",
        headers: { Authorization: `Bearer ${att.token}` },
        body: JSON.stringify({
          reason: "Missing target",
          description: "This should fail validation because no target ID is supplied.",
        }),
      });
      assert.equal(r.status, 400);
    });

    await check("POST /disputes rejects non-party outsider (403)", async () => {
      const r = await req(baseUrl, "/disputes", {
        method: "POST",
        headers: { Authorization: `Bearer ${outsider.token}` },
        body: JSON.stringify({
          bookingId: booking.id,
          reason: "Unauthorized claim",
          description: "Outsider trying to dispute another user's booking.",
        }),
      });
      assert.equal(r.status, 403);
    });

    await check("POST /disputes opens booking dispute (201)", async () => {
      const r = await req(baseUrl, "/disputes", {
        method: "POST",
        headers: { Authorization: `Bearer ${att.token}` },
        body: JSON.stringify({
          bookingId: booking.id,
          reason: "Double charge on booking",
          description: "Attendee reports duplicate charge for the same ticket booking.",
        }),
      });
      assert.equal(r.status, 201);
      assert.equal(r.body.data.status, "OPEN");
      bookingDisputeId = r.body.data.id;
    });

    await check("POST /disputes rejects duplicate active dispute (409)", async () => {
      const r = await req(baseUrl, "/disputes", {
        method: "POST",
        headers: { Authorization: `Bearer ${att.token}` },
        body: JSON.stringify({
          bookingId: booking.id,
          reason: "Duplicate claim",
          description: "Trying to open a second OPEN dispute on the same booking.",
        }),
      });
      assert.equal(r.status, 409);
      assert.equal(r.body.error.code, "DUPLICATE_DISPUTE");
    });

    await check("GET /disputes lists reporter disputes", async () => {
      const r = await req(baseUrl, "/disputes", {
        headers: { Authorization: `Bearer ${att.token}` },
      });
      assert.equal(r.status, 200);
      assert.ok(r.body.data.some((d: any) => d.id === bookingDisputeId));
    });

    await check("GET /disputes/:id blocks non-party (403) and allows counterparty organizer (200)", async () => {
      const deny = await req(baseUrl, `/disputes/${bookingDisputeId}`, {
        headers: { Authorization: `Bearer ${outsider.token}` },
      });
      assert.equal(deny.status, 403);

      const allow = await req(baseUrl, `/disputes/${bookingDisputeId}`, {
        headers: { Authorization: `Bearer ${org.token}` },
      });
      assert.equal(allow.status, 200);
      assert.equal(allow.body.data.id, bookingDisputeId);
    });

    await check("POST /disputes on service order transitions linked Contract to DISPUTED", async () => {
      const r = await req(baseUrl, "/disputes", {
        method: "POST",
        headers: { Authorization: `Bearer ${org.token}` },
        body: JSON.stringify({
          serviceOrderId: order.id,
          reason: "Incomplete equipment delivery",
          description: "Vendor arrived without backup microphones specified in scope.",
        }),
      });
      assert.equal(r.status, 201);
      orderDisputeId = r.body.data.id;

      const updatedContract = await prisma.contract.findUniqueOrThrow({ where: { id: contract.id } });
      assert.equal(updatedContract.status, "DISPUTED");
    });

    await check("GET /admin/disputes requires ADMIN (403 for attendee, 200 for admin)", async () => {
      const deny = await req(baseUrl, "/admin/disputes", {
        headers: { Authorization: `Bearer ${att.token}` },
      });
      assert.equal(deny.status, 403);

      const allow = await req(baseUrl, "/admin/disputes", {
        headers: { Authorization: `Bearer ${admin.token}` },
      });
      assert.equal(allow.status, 200);
      assert.ok(allow.body.data.length >= 2);
    });

    await check("PATCH /admin/disputes/:id transitions OPEN -> UNDER_REVIEW -> RESOLVED and blocks post-terminal", async () => {
      const r1 = await req(baseUrl, `/admin/disputes/${bookingDisputeId}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${admin.token}` },
        body: JSON.stringify({ status: "UNDER_REVIEW", resolutionNotes: "Investigating payment logs" }),
      });
      assert.equal(r1.status, 200);
      assert.equal(r1.body.data.status, "UNDER_REVIEW");

      const r2 = await req(baseUrl, `/admin/disputes/${bookingDisputeId}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${admin.token}` },
        body: JSON.stringify({ status: "RESOLVED", resolutionNotes: "Refund issued to attendee" }),
      });
      assert.equal(r2.status, 200);
      assert.equal(r2.body.data.status, "RESOLVED");
      assert.ok(r2.body.data.resolvedAt);

      const r3 = await req(baseUrl, `/admin/disputes/${bookingDisputeId}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${admin.token}` },
        body: JSON.stringify({ status: "DISMISSED" }),
      });
      assert.equal(r3.status, 409);
      assert.equal(r3.body.error.code, "INVALID_DISPUTE_TRANSITION");
    });

    await check("PATCH /admin/disputes/:id DISMISSED restores DISPUTED contract to ACTIVE", async () => {
      const r = await req(baseUrl, `/admin/disputes/${orderDisputeId}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${admin.token}` },
        body: JSON.stringify({ status: "DISMISSED", resolutionNotes: "Equipment delivered within grace window" }),
      });
      assert.equal(r.status, 200);
      assert.equal(r.body.data.status, "DISMISSED");

      const restoredContract = await prisma.contract.findUniqueOrThrow({ where: { id: contract.id } });
      assert.equal(restoredContract.status, "ACTIVE");
    });

    await check("Dispute notifications delivered to reporter and counterparty", async () => {
      const attNotifs = await prisma.notification.findMany({
        where: { userId: att.id, type: "DISPUTE_UPDATED" },
      });
      const vendorNotifs = await prisma.notification.findMany({
        where: { userId: vendor.id, type: { in: ["DISPUTE_OPENED", "DISPUTE_UPDATED"] } },
      });
      assert.ok(attNotifs.length >= 2);
      assert.ok(vendorNotifs.length >= 2);
    });

    // Clean up test rows in FK-safe order
    await prisma.dispute.deleteMany({ where: { reporterId: { in: createdUserIds } } });
    await prisma.serviceOrder.delete({ where: { id: order.id } });
    await prisma.contract.delete({ where: { id: contract.id } });
    await prisma.quotation.delete({ where: { id: quotation.id } });
    await prisma.serviceRequest.delete({ where: { id: rfq.id } });
    await prisma.booking.delete({ where: { id: booking.id } });
    await prisma.ticketType.delete({ where: { id: tt.id } });
    await prisma.event.delete({ where: { id: event.id } });
    await prisma.notification.deleteMany({ where: { userId: { in: createdUserIds } } });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });

    console.log(`\nVerification Complete: ${passCount} Passed, ${failCount} Failed`);
    await flushAndSetExitCode(failCount > 0 ? 1 : 0);
  } finally {
    io.close();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
  }
}

main().catch(async (err) => {
  console.error(err);
  await flushAndSetExitCode(1);
});
