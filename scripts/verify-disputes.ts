import "dotenv/config";
import assert from "node:assert/strict";
import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { initSocketServer } from "../src/realtime/socket.js";
import { hashPassword } from "../src/common/security.js";
import { flushAndSetExitCode } from "./lib/exit.js";
import { getMailer, setMailer } from "../src/lib/mailer.js";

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
  process.env.DISPUTES_RATE_LIMIT_MAX = "100";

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

    await check("POST /disputes rejects missing target and dual target (400)", async () => {
      const rMissing = await req(baseUrl, "/disputes", {
        method: "POST",
        headers: { Authorization: `Bearer ${att.token}` },
        body: JSON.stringify({
          reason: "Missing target",
          description: "This should fail validation because no target ID is supplied.",
        }),
      });
      assert.equal(rMissing.status, 400);

      const rBoth = await req(baseUrl, "/disputes", {
        method: "POST",
        headers: { Authorization: `Bearer ${att.token}` },
        body: JSON.stringify({
          bookingId: booking.id,
          serviceOrderId: order.id,
          reason: "Both targets",
          description: "This should fail validation because both targets are supplied.",
        }),
      });
      assert.equal(rBoth.status, 400);
    });

    await check(
      "POST /disputes rejects someone else's booking and service order with 404",
      async () => {
        const rBook = await req(baseUrl, "/disputes", {
          method: "POST",
          headers: { Authorization: `Bearer ${outsider.token}` },
          body: JSON.stringify({
            bookingId: booking.id,
            reason: "Unauthorized booking claim",
            description: "Outsider trying to dispute another user's booking.",
          }),
        });
        assert.equal(rBook.status, 404);

        const rOrder = await req(baseUrl, "/disputes", {
          method: "POST",
          headers: { Authorization: `Bearer ${outsider.token}` },
          body: JSON.stringify({
            serviceOrderId: order.id,
            reason: "Unauthorized order claim",
            description: "Outsider trying to dispute another user's service order.",
          }),
        });
        assert.equal(rOrder.status, 404);
      }
    );

    await check("POST /disputes validates length and strips HTML tags", async () => {
      const rShort = await req(baseUrl, "/disputes", {
        method: "POST",
        headers: { Authorization: `Bearer ${att.token}` },
        body: JSON.stringify({
          bookingId: booking.id,
          reason: "<b>hi</b>",
          description: "<script>x</script>ok",
        }),
      });
      assert.equal(rShort.status, 400);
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

    await check(
      "GET /disputes/:id visibility matrix (anonymous 401, outsider 403, reporter 200, other party 200, admin 200)",
      async () => {
        const anon = await req(baseUrl, `/disputes/${bookingDisputeId}`);
        assert.equal(anon.status, 401);

        const deny = await req(baseUrl, `/disputes/${bookingDisputeId}`, {
          headers: { Authorization: `Bearer ${outsider.token}` },
        });
        assert.equal(deny.status, 403);

        const rep = await req(baseUrl, `/disputes/${bookingDisputeId}`, {
          headers: { Authorization: `Bearer ${att.token}` },
        });
        assert.equal(rep.status, 200);

        const allow = await req(baseUrl, `/disputes/${bookingDisputeId}`, {
          headers: { Authorization: `Bearer ${org.token}` },
        });
        assert.equal(allow.status, 200);
        assert.equal(allow.body.data.id, bookingDisputeId);

        const adm = await req(baseUrl, `/disputes/${bookingDisputeId}`, {
          headers: { Authorization: `Bearer ${admin.token}` },
        });
        assert.equal(adm.status, 200);
      }
    );

    await check(
      "POST /disputes on service order transitions linked Contract to DISPUTED",
      async () => {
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

        const updatedContract = await prisma.contract.findUniqueOrThrow({
          where: { id: contract.id },
        });
        assert.equal(updatedContract.status, "DISPUTED");
      }
    );

    await check(
      "GET /admin/disputes requires ADMIN (403 for attendee, 200 for admin)",
      async () => {
        const deny = await req(baseUrl, "/admin/disputes", {
          headers: { Authorization: `Bearer ${att.token}` },
        });
        assert.equal(deny.status, 403);

        const allow = await req(baseUrl, "/admin/disputes", {
          headers: { Authorization: `Bearer ${admin.token}` },
        });
        assert.equal(allow.status, 200);
        assert.ok(allow.body.data.length >= 2);
      }
    );

    await check(
      "PATCH /admin/disputes/:id transitions OPEN -> UNDER_REVIEW -> RESOLVED and blocks post-terminal",
      async () => {
        const r1 = await req(baseUrl, `/admin/disputes/${bookingDisputeId}`, {
          method: "PATCH",
          headers: { Authorization: `Bearer ${admin.token}` },
          body: JSON.stringify({
            status: "UNDER_REVIEW",
            resolutionNotes: "Investigating payment logs",
          }),
        });
        assert.equal(r1.status, 200);
        assert.equal(r1.body.data.status, "UNDER_REVIEW");

        const r2 = await req(baseUrl, `/admin/disputes/${bookingDisputeId}`, {
          method: "PATCH",
          headers: { Authorization: `Bearer ${admin.token}` },
          body: JSON.stringify({
            status: "RESOLVED",
            resolutionNotes: "Refund issued to attendee",
          }),
        });
        assert.equal(r2.status, 200);
        assert.equal(r2.body.data.status, "RESOLVED");
        assert.ok(r2.body.data.resolvedAt);

        const r3 = await req(baseUrl, `/admin/disputes/${bookingDisputeId}`, {
          method: "PATCH",
          headers: { Authorization: `Bearer ${admin.token}` },
          body: JSON.stringify({
            status: "DISMISSED",
            resolutionNotes: "Attempt post-terminal transition",
          }),
        });
        assert.equal(r3.status, 409);
        assert.equal(r3.body.error.code, "INVALID_DISPUTE_TRANSITION");
      }
    );

    await check(
      "PATCH /admin/disputes/:id DISMISSED restores DISPUTED contract to ACTIVE",
      async () => {
        const r = await req(baseUrl, `/admin/disputes/${orderDisputeId}`, {
          method: "PATCH",
          headers: { Authorization: `Bearer ${admin.token}` },
          body: JSON.stringify({
            status: "DISMISSED",
            resolutionNotes: "Equipment delivered within grace window",
          }),
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.data.status, "DISMISSED");

        const restoredContract = await prisma.contract.findUniqueOrThrow({
          where: { id: contract.id },
        });
        assert.equal(restoredContract.status, "ACTIVE");
      }
    );

    await check(
      "Dispute notifications delivered to reporter and counterparty, never to actor",
      async () => {
        const attNotifs = await prisma.notification.findMany({
          where: { userId: att.id, type: "DISPUTE_UPDATED" },
        });
        const attOpenedOwn = await prisma.notification.findMany({
          where: { userId: att.id, type: "DISPUTE_OPENED" },
        });
        const vendorNotifs = await prisma.notification.findMany({
          where: { userId: vendor.id, type: { in: ["DISPUTE_OPENED", "DISPUTE_UPDATED"] } },
        });
        const adminSelfResolvedNotifs = await prisma.notification.findMany({
          where: { userId: admin.id, type: "DISPUTE_UPDATED" },
        });
        assert.ok(attNotifs.length >= 2);
        assert.equal(attOpenedOwn.length, 0);
        assert.ok(vendorNotifs.length >= 2);
        assert.equal(adminSelfResolvedNotifs.length, 0);
      }
    );

    await check(
      "PATCH /admin/disputes/:id requires resolutionNotes when closing (400)",
      async () => {
        const bExtra = await prisma.booking.create({
          data: { customerId: att.id, eventId: event.id, totalAmount: 100, status: "CONFIRMED" },
        });
        const dRes = await req(baseUrl, "/disputes", {
          method: "POST",
          headers: { Authorization: `Bearer ${att.token}` },
          body: JSON.stringify({
            bookingId: bExtra.id,
            reason: "<script>alert(1)</script><b>HTML Reason</b>",
            description: "<div>Detailed description with <i>HTML</i> tags.</div>",
          }),
        });
        assert.equal(dRes.status, 201);
        assert.equal(dRes.body.data.reason, "alert(1)HTML Reason");
        assert.equal(dRes.body.data.description, "Detailed description with HTML tags.");

        const noNotesResolved = await req(baseUrl, `/admin/disputes/${dRes.body.data.id}`, {
          method: "PATCH",
          headers: { Authorization: `Bearer ${admin.token}` },
          body: JSON.stringify({ status: "RESOLVED" }),
        });
        assert.equal(noNotesResolved.status, 400);

        const noNotesDismissed = await req(baseUrl, `/admin/disputes/${dRes.body.data.id}`, {
          method: "PATCH",
          headers: { Authorization: `Bearer ${admin.token}` },
          body: JSON.stringify({ status: "DISMISSED" }),
        });
        assert.equal(noNotesDismissed.status, 400);

        // Clean up via valid transition
        const closed = await req(baseUrl, `/admin/disputes/${dRes.body.data.id}`, {
          method: "PATCH",
          headers: { Authorization: `Bearer ${admin.token}` },
          body: JSON.stringify({ status: "RESOLVED", resolutionNotes: "<b>Cleaned</b> note" }),
        });
        assert.equal(closed.status, 200);
        assert.equal(closed.body.data.resolutionNotes, "Cleaned note");
      }
    );

    await check("Full dispute transition map (every legal and illegal move)", async () => {
      const transitions: Array<{ from: string; to: string; legal: boolean }> = [
        { from: "OPEN", to: "UNDER_REVIEW", legal: true },
        { from: "OPEN", to: "RESOLVED", legal: true },
        { from: "OPEN", to: "DISMISSED", legal: true },
        { from: "UNDER_REVIEW", to: "RESOLVED", legal: true },
        { from: "UNDER_REVIEW", to: "DISMISSED", legal: true },
        { from: "UNDER_REVIEW", to: "UNDER_REVIEW", legal: false },
        { from: "RESOLVED", to: "UNDER_REVIEW", legal: false },
        { from: "RESOLVED", to: "RESOLVED", legal: false },
        { from: "RESOLVED", to: "DISMISSED", legal: false },
        { from: "DISMISSED", to: "UNDER_REVIEW", legal: false },
        { from: "DISMISSED", to: "RESOLVED", legal: false },
        { from: "DISMISSED", to: "DISMISSED", legal: false },
      ];
      for (const t of transitions) {
        const d = await prisma.dispute.create({
          data: {
            reporterId: att.id,
            bookingId: booking.id,
            reason: `Transition ${t.from}->${t.to}`,
            description: "Transition table matrix verification row.",
            status: t.from as any,
          },
        });
        const r = await req(baseUrl, `/admin/disputes/${d.id}`, {
          method: "PATCH",
          headers: { Authorization: `Bearer ${admin.token}` },
          body: JSON.stringify({ status: t.to, resolutionNotes: "Transition table note" }),
        });
        assert.equal(
          r.status,
          t.legal ? 200 : 409,
          `Expected ${t.from}->${t.to} to return ${t.legal ? 200 : 409}, got ${r.status}`
        );
      }
    });

    await check(
      "Contract becomes DISPUTED only when ACTIVE (FULFILLED stays FULFILLED)",
      async () => {
        await prisma.contract.update({ where: { id: contract.id }, data: { status: "FULFILLED" } });
        const bFulfilledOrder = await prisma.serviceOrder.create({
          data: {
            contractId: contract.id,
            orderNumber: `SO-F${String(ts).slice(-7)}`,
            status: "COMPLETED",
          },
        });
        const r = await req(baseUrl, "/disputes", {
          method: "POST",
          headers: { Authorization: `Bearer ${vendor.token}` },
          body: JSON.stringify({
            serviceOrderId: bFulfilledOrder.id,
            reason: "Late invoice query",
            description: "Checking that FULFILLED contract does not become DISPUTED.",
          }),
        });
        assert.equal(r.status, 201);
        const afterContract = await prisma.contract.findUniqueOrThrow({
          where: { id: contract.id },
        });
        assert.equal(afterContract.status, "FULFILLED");
      }
    );

    await check(
      "Two simultaneous admin transitions leave exactly 1 winner (200) and 1 loser (409)",
      async () => {
        const bRace = await prisma.booking.create({
          data: { customerId: att.id, eventId: event.id, totalAmount: 100, status: "CONFIRMED" },
        });
        const dRace = await req(baseUrl, "/disputes", {
          method: "POST",
          headers: { Authorization: `Bearer ${att.token}` },
          body: JSON.stringify({
            bookingId: bRace.id,
            reason: "Concurrent admin race",
            description: "Testing optimistic concurrency on simultaneous admin transitions.",
          }),
        });
        assert.equal(dRace.status, 201);

        const [r1, r2] = await Promise.all([
          req(baseUrl, `/admin/disputes/${dRace.body.data.id}`, {
            method: "PATCH",
            headers: { Authorization: `Bearer ${admin.token}` },
            body: JSON.stringify({ status: "RESOLVED", resolutionNotes: "Admin 1 resolved" }),
          }),
          req(baseUrl, `/admin/disputes/${dRace.body.data.id}`, {
            method: "PATCH",
            headers: { Authorization: `Bearer ${admin.token}` },
            body: JSON.stringify({ status: "DISMISSED", resolutionNotes: "Admin 2 dismissed" }),
          }),
        ]);
        const statuses = [r1.status, r2.status];
        const winners = statuses.filter((s) => s === 200).length;
        const losers = statuses.filter((s) => s === 409).length;
        console.log(
          `   Simultaneous admin transitions: winners(200)=${winners}, losers(409)=${losers}`
        );
        assert.equal(winners, 1);
        assert.equal(losers, 1);
        const finalRow = await prisma.dispute.findUniqueOrThrow({
          where: { id: dRace.body.data.id },
        });
        assert.ok(finalRow.status === "RESOLVED" || finalRow.status === "DISMISSED");
      }
    );

    await check(
      "Failing mailer does not fail POST /disputes (201) or PATCH /admin/disputes/:id (200)",
      async () => {
        const savedMailer = getMailer();
        setMailer({
          async sendEmail() {
            throw new Error("Simulated mailer outage in dispute test");
          },
          async sendVerificationEmail() {},
          async sendPasswordResetEmail() {},
        });
        try {
          const bMail = await prisma.booking.create({
            data: { customerId: att.id, eventId: event.id, totalAmount: 100, status: "CONFIRMED" },
          });
          const dMail = await req(baseUrl, "/disputes", {
            method: "POST",
            headers: { Authorization: `Bearer ${att.token}` },
            body: JSON.stringify({
              bookingId: bMail.id,
              reason: "Mailer outage resilience",
              description: "Opening dispute while mailer throws must still succeed.",
            }),
          });
          assert.equal(dMail.status, 201);

          const pMail = await req(baseUrl, `/admin/disputes/${dMail.body.data.id}`, {
            method: "PATCH",
            headers: { Authorization: `Bearer ${admin.token}` },
            body: JSON.stringify({
              status: "RESOLVED",
              resolutionNotes: "Resolved despite mailer failure",
            }),
          });
          assert.equal(pMail.status, 200);
        } finally {
          setMailer(savedMailer);
        }
      }
    );

    await check(
      "Limit of 5 OPEN disputes per user (6th returns 409) and POST /disputes rate limit (429)",
      async () => {
        const limitUser = await makeUser("ATTENDEE", "limit");
        const limitBookings = await Promise.all(
          Array.from({ length: 6 }, () =>
            prisma.booking.create({
              data: {
                customerId: limitUser.id,
                eventId: event.id,
                totalAmount: 100,
                status: "CONFIRMED",
              },
            })
          )
        );
        for (let i = 0; i < 5; i++) {
          const okRes = await req(baseUrl, "/disputes", {
            method: "POST",
            headers: { Authorization: `Bearer ${limitUser.token}` },
            body: JSON.stringify({
              bookingId: limitBookings[i].id,
              reason: `Open dispute #${i + 1}`,
              description: `Testing max 5 open disputes per user (#${i + 1}).`,
            }),
          });
          assert.equal(okRes.status, 201);
        }
        const sixth = await req(baseUrl, "/disputes", {
          method: "POST",
          headers: { Authorization: `Bearer ${limitUser.token}` },
          body: JSON.stringify({
            bookingId: limitBookings[5].id,
            reason: "Open dispute #6",
            description: "Should fail with 409 MAX_OPEN_DISPUTES_EXCEEDED.",
          }),
        });
        assert.equal(sixth.status, 409);
        assert.equal(sixth.body.error.code, "MAX_OPEN_DISPUTES_EXCEEDED");

        // Rate limit check on a fresh user with limit=3
        process.env.DISPUTES_RATE_LIMIT_MAX = "3";
        const rlUser = await makeUser("ATTENDEE", "rl");
        for (let i = 0; i < 3; i++) {
          await req(baseUrl, "/disputes", {
            method: "POST",
            headers: { Authorization: `Bearer ${rlUser.token}` },
            body: JSON.stringify({ reason: "short", description: "short" }),
          });
        }
        const rlBlocked = await req(baseUrl, "/disputes", {
          method: "POST",
          headers: { Authorization: `Bearer ${rlUser.token}` },
          body: JSON.stringify({ reason: "short", description: "short" }),
        });
        assert.equal(rlBlocked.status, 429);
        assert.equal(rlBlocked.body.error.code, "RATE_LIMIT_EXCEEDED");
      }
    );

    // Clean up test rows in FK-safe order
    await prisma.dispute.deleteMany({ where: { reporterId: { in: createdUserIds } } });
    await prisma.serviceOrder.deleteMany({ where: { contractId: contract.id } });
    await prisma.contract.delete({ where: { id: contract.id } });
    await prisma.quotation.delete({ where: { id: quotation.id } });
    await prisma.serviceRequest.delete({ where: { id: rfq.id } });
    await prisma.booking.deleteMany({ where: { eventId: event.id } });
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
