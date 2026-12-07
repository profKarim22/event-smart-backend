import "dotenv/config";
import mariadb from "mariadb";
import { assertSafeDemoEnv, ensureDemoServer, loginDemoUser, apiFetch } from "./guard.js";

async function main() {
  const { demoPassword, host, port, user, password, database } = assertSafeDemoEnv();
  const conn = await mariadb.createConnection({ host, port, user, password, database });

  let srv: Awaited<ReturnType<typeof ensureDemoServer>> | null = null;
  try {
    const [counts] = await conn.query(
      `SELECT
        (SELECT COUNT(*) FROM users) AS users,
        (SELECT COUNT(*) FROM events) AS events,
        (SELECT COUNT(*) FROM execution_companies) AS companies,
        (SELECT COUNT(*) FROM bookings) AS bookings,
        (SELECT COUNT(*) FROM service_requests) AS rfqs,
        (SELECT COUNT(*) FROM service_orders) AS orders,
        (SELECT COUNT(*) FROM ai_conversations) AS aiConversations`
    );

    const summary = {
      users: Number(counts.users),
      events: Number(counts.events),
      companies: Number(counts.companies),
      bookings: Number(counts.bookings),
      rfqs: Number(counts.rfqs),
      orders: Number(counts.orders),
      aiConversations: Number(counts.aiConversations),
    };
    console.log("Database smartevent_demo counts:", summary);

    if (summary.users < 25 || summary.events < 12 || summary.companies < 6 || summary.rfqs < 3) {
      throw new Error(
        `smartevent_demo appears unseeded or incomplete (${JSON.stringify(summary)}). Run 'npm run demo:reset' first.`
      );
    }

    srv = await ensureDemoServer(4000);
    const health = await apiFetch(srv.baseUrl, "/health");
    if (health.status !== 200) {
      throw new Error(`Health check failed: ${health.status}`);
    }

    const sara = await loginDemoUser(
      srv.baseUrl,
      "sara.mansour@demo.smartevent.local",
      demoPassword
    );
    const eventsRes = await apiFetch(srv.baseUrl, "/events?limit=5");
    if (eventsRes.status !== 200) {
      throw new Error(`GET /events failed: ${eventsRes.status}`);
    }

    const notifRes = await apiFetch(srv.baseUrl, "/notifications", {
      headers: { Authorization: `Bearer ${sara.accessToken}` },
    });
    if (notifRes.status !== 200) {
      throw new Error(`GET /notifications failed: ${notifRes.status}`);
    }

    console.log(
      `Health: ${health.status} (${srv.external ? "external demo:server" : "ephemeral in-process"})`
    );
    console.log(
      `Events returned: ${eventsRes.body?.data?.length ?? 0}, Sara notifications: ${notifRes.body?.data?.length ?? 0}`
    );
    console.log("DEMO OK");
  } finally {
    await conn.end();
    if (srv) await srv.close();
  }
}

main().catch((err) => {
  console.error("❌ demo:check failed:", err instanceof Error ? err.message : err);
  console.log("DEMO FAILED");
  process.exit(1);
});
