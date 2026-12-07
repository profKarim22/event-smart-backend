import "dotenv/config";
import { assertSafeDemoEnv, ensureDemoServer, loginDemoUser, apiFetch } from "./guard.js";

async function main() {
  const { demoPassword } = assertSafeDemoEnv();
  const srv = await ensureDemoServer(4000);

  try {
    const org = await loginDemoUser(
      srv.baseUrl,
      "demo.organizer1@demo.smartevent.local",
      demoPassword
    );
    const v1 = await loginDemoUser(srv.baseUrl, "vendor.audio@demo.smartevent.local", demoPassword);
    const v2 = await loginDemoUser(
      srv.baseUrl,
      "vendor.catering@demo.smartevent.local",
      demoPassword
    );

    // Find an upcoming published event owned by org1 and a service offered by both v1 & v2
    const evRes = await apiFetch(srv.baseUrl, "/events?limit=20&status=PUBLISHED");
    const targetEvent = (evRes.body.data as any[]).find(
      (e) => e.organizer?.id === org.user.id || e.title.includes("Cairo Tech")
    );
    if (!targetEvent) throw new Error("No published event found for organizer1");

    const { prisma } = await import("../../src/lib/prisma.js");
    const v1Svc = await prisma.companyService.findFirstOrThrow({
      where: { companyId: v1.user.id, isAvailable: true },
    });
    const serviceId = v1Svc.serviceId;

    // Ensure v2 also offers this service so both vendors can bid
    await apiFetch(srv.baseUrl, "/companies/services", {
      method: "POST",
      headers: { Authorization: `Bearer ${v2.accessToken}` },
      body: JSON.stringify({
        serviceId,
        pricingReference: "22,500 EGP / event",
        description: "Demo comparative bid package",
        isAvailable: true,
      }),
    });

    const now = Date.now();
    const endMs = new Date(targetEvent.endAt).getTime();
    const execMs = Math.min(endMs - 3600_000, now + 5 * 86_400_000);
    const deadlineMs = Math.min(execMs - 3600_000, now + 2 * 86_400_000);
    const rfqRes = await apiFetch(srv.baseUrl, "/rfq", {
      method: "POST",
      headers: { Authorization: `Bearer ${org.accessToken}` },
      body: JSON.stringify({
        eventId: targetEvent.id,
        serviceId,
        title: `Live Demo Marketplace RFQ ${new Date(now).toISOString().slice(11, 19)}`,
        requirementsText: "Full stage audio + backup wireless microphones for live defense demo.",
        estimatedBudget: 25000,
        executionDate: new Date(execMs).toISOString(),
        quotationDeadline: new Date(deadlineMs).toISOString(),
      }),
    });
    if (rfqRes.status !== 201)
      throw new Error(`Create RFQ failed: ${rfqRes.status} ${JSON.stringify(rfqRes.body)}`);
    const rfqId = rfqRes.body.data.id as number;
    console.log(`1. Created RFQ #${rfqId}: "${rfqRes.body.data.title}"`);

    const q1 = await apiFetch(srv.baseUrl, "/quotations", {
      method: "POST",
      headers: { Authorization: `Bearer ${v1.accessToken}` },
      body: JSON.stringify({
        requestId: rfqId,
        proposedPrice: 19500,
        scopeOfWork: "Primary line-array + 2 engineers",
        deliveryDays: 2,
      }),
    });
    const q2 = await apiFetch(srv.baseUrl, "/quotations", {
      method: "POST",
      headers: { Authorization: `Bearer ${v2.accessToken}` },
      body: JSON.stringify({
        requestId: rfqId,
        proposedPrice: 22500,
        scopeOfWork: "Bundle AV + hospitality support",
        deliveryDays: 3,
      }),
    });
    if (q1.status !== 201 || q2.status !== 201) {
      throw new Error(`Submit quotations failed: q1=${q1.status}, q2=${q2.status}`);
    }

    const listQ = await apiFetch(srv.baseUrl, `/rfq/${rfqId}/quotations`, {
      headers: { Authorization: `Bearer ${org.accessToken}` },
    });
    const quotations = Array.isArray(listQ.body.data)
      ? listQ.body.data
      : (listQ.body.data?.quotations ?? []);
    console.log(`2. Quotations compared (${quotations.length}):`);
    for (const q of quotations) {
      const vendorLabel = q.company?.companyName ?? q.companyName ?? `Vendor #${q.companyId}`;
      console.log(
        `   - Quotation #${q.id} by ${vendorLabel}: ${q.proposedPrice} EGP (${q.deliveryDays}d)`
      );
    }

    const matchRes = await apiFetch(srv.baseUrl, `/rfq/${rfqId}/vendor-matches`, {
      headers: { Authorization: `Bearer ${org.accessToken}` },
    });
    const matches = matchRes.body?.data?.matches ?? matchRes.body?.data?.recommendations ?? [];
    console.log(
      `3. AI/Rule Vendor Matches (${matchRes.status}): ${Array.isArray(matches) ? matches.length : 0} candidates`
    );

    const awardRes = await apiFetch(srv.baseUrl, `/rfq/${rfqId}/select-vendor`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${org.accessToken}` },
      body: JSON.stringify({ quotationId: q1.body.data.id }),
    });
    if (awardRes.status !== 200) throw new Error(`Select vendor failed: ${awardRes.status}`);
    const order = awardRes.body.data.order;
    console.log(
      `4. Awarded Quotation #${q1.body.data.id} -> Service Order ${order.orderNumber} (id=${order.id}, status=${order.status})`
    );

    for (const nextStatus of ["ACCEPTED", "IN_PROGRESS", "COMPLETED"]) {
      const stRes = await apiFetch(srv.baseUrl, `/service-orders/${order.id}/status`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${v1.accessToken}` },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (stRes.status !== 200)
        throw new Error(`Order status ${nextStatus} failed: ${stRes.status}`);
      console.log(`   -> Transitioned to ${stRes.body.data.status}`);
    }

    const orgNotifs = await apiFetch(srv.baseUrl, "/notifications?limit=5", {
      headers: { Authorization: `Bearer ${org.accessToken}` },
    });
    const v1Notifs = await apiFetch(srv.baseUrl, "/notifications?limit=5", {
      headers: { Authorization: `Bearer ${v1.accessToken}` },
    });
    console.log(
      `5. Recent Organizer notifications (${orgNotifs.body.data.length}), Vendor notifications (${v1Notifs.body.data.length})`
    );

    console.log("DEMO OK");
  } finally {
    await srv.close();
  }
}

main().catch((err) => {
  console.error("❌ demo:market failed:", err instanceof Error ? err.message : err);
  console.log("DEMO FAILED");
  process.exit(1);
});
