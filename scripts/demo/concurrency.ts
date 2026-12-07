import "dotenv/config";
import { assertSafeDemoEnv, ensureDemoServer, loginDemoUser, apiFetch } from "./guard.js";

async function main() {
  const { demoPassword } = assertSafeDemoEnv();
  const srv = await ensureDemoServer(4000);

  try {
    const { prisma } = await import("../../src/lib/prisma.js");
    const org = await loginDemoUser(
      srv.baseUrl,
      "demo.organizer1@demo.smartevent.local",
      demoPassword
    );
    const admin = await loginDemoUser(srv.baseUrl, "admin@smartevent.com", demoPassword);

    const cats = await apiFetch(srv.baseUrl, "/categories");
    const venues = await apiFetch(srv.baseUrl, "/venues");
    const categoryId = cats.body.data[0].id;
    const venueId = venues.body.data[0].id;

    // Fresh 5-seat event for repeatable concurrency test
    const now = Date.now();
    const evRes = await apiFetch(srv.baseUrl, "/events", {
      method: "POST",
      headers: { Authorization: `Bearer ${org.accessToken}` },
      body: JSON.stringify({
        title: `Concurrency Race Demo ${new Date(now).toISOString().slice(11, 19)}`,
        description:
          "Live atomic stock-decrement concurrency test: 20 simultaneous buyers for 5 seats.",
        categoryId,
        venueId,
        format: "IN_PERSON",
        capacity: 5,
        startAt: new Date(now + 10 * 86_400_000).toISOString(),
        endAt: new Date(now + 10 * 86_400_000 + 3600_000).toISOString(),
      }),
    });
    if (evRes.status !== 201) throw new Error(`Create event failed: ${evRes.status}`);
    const eventId = evRes.body.data.id as number;

    const ttRes = await apiFetch(srv.baseUrl, `/events/${eventId}/ticket-types`, {
      method: "POST",
      headers: { Authorization: `Bearer ${org.accessToken}` },
      body: JSON.stringify({
        name: "Limited VIP Seat",
        price: 200,
        capacity: 5,
        cancellable: true,
      }),
    });
    if (ttRes.status !== 201) throw new Error(`Create ticket type failed: ${ttRes.status}`);
    const ticketTypeId = ttRes.body.data.id as number;

    await apiFetch(srv.baseUrl, `/events/${eventId}/submit`, {
      method: "POST",
      headers: { Authorization: `Bearer ${org.accessToken}` },
    });
    await apiFetch(srv.baseUrl, `/admin/events/${eventId}/review`, {
      method: "POST",
      headers: { Authorization: `Bearer ${admin.accessToken}` },
      body: JSON.stringify({ decision: "APPROVE" }),
    });
    await apiFetch(srv.baseUrl, `/events/${eventId}/publish`, {
      method: "POST",
      headers: { Authorization: `Bearer ${org.accessToken}` },
    });

    // Log in 20 demo attendees
    const tokens = await Promise.all(
      Array.from({ length: 20 }, (_, i) => {
        const num = String(i + 1).padStart(2, "0");
        return loginDemoUser(
          srv.baseUrl,
          `demo.attendee${num}@demo.smartevent.local`,
          demoPassword
        ).then((r) => r.accessToken);
      })
    );

    console.log(
      `Firing 20 simultaneous POST /bookings for event #${eventId} (ticketType #${ticketTypeId}, capacity = 5)...`
    );
    const t0 = performance.now();
    const responses = await Promise.all(
      tokens.map((token) =>
        apiFetch(srv.baseUrl, "/bookings", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            eventId,
            items: [{ ticketTypeId, quantity: 1 }],
          }),
        })
      )
    );
    const elapsedMs = Math.round(performance.now() - t0);

    const statusCounts: Record<number, number> = {};
    for (const r of responses) {
      statusCounts[r.status] = (statusCounts[r.status] || 0) + 1;
    }

    const tt = await prisma.ticketType.findUnique({ where: { id: ticketTypeId } });
    const bookingCount = await prisma.booking.count({ where: { eventId } });

    console.log(`Completed 20 parallel bookings in ${elapsedMs}ms`);
    console.log("HTTP status breakdown:", statusCounts);
    console.log(
      `DB TicketType capacity=${tt?.capacity}, availableQuantity=${tt?.availableQuantity}, bookings=${bookingCount}`
    );

    if (
      statusCounts[201] !== 5 ||
      statusCounts[409] !== 15 ||
      tt?.availableQuantity !== 0 ||
      bookingCount !== 5
    ) {
      throw new Error(
        `Unexpected concurrency result: expected 5x201 and 15x409 with availableQuantity=0, got ${JSON.stringify(statusCounts)} availableQuantity=${tt?.availableQuantity}`
      );
    }

    console.log("DEMO OK");
  } finally {
    await srv.close();
  }
}

main().catch((err) => {
  console.error("❌ demo:concurrency failed:", err instanceof Error ? err.message : err);
  console.log("DEMO FAILED");
  process.exit(1);
});
