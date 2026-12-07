import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode";
import { io as ioClient } from "socket.io-client";
import { assertSafeDemoEnv, ensureDemoServer, loginDemoUser, apiFetch } from "./guard.js";

async function main() {
  const { demoPassword } = assertSafeDemoEnv();
  const srv = await ensureDemoServer(4000);

  const socket = ioClient(srv.origin, {
    path: "/realtime",
    transports: ["websocket"],
    autoConnect: false,
  });

  try {
    const org = await loginDemoUser(
      srv.baseUrl,
      "demo.organizer1@demo.smartevent.local",
      demoPassword
    );
    const sara = await loginDemoUser(
      srv.baseUrl,
      "sara.mansour@demo.smartevent.local",
      demoPassword
    );

    // Find the active showcase event
    const evList = await apiFetch(srv.baseUrl, "/events?limit=20&status=ACTIVE");
    const activeEvent =
      (evList.body.data as any[])?.find((e) => e.title.includes("Live Gate Showcase")) ||
      evList.body.data?.[0];
    if (!activeEvent) {
      throw new Error("No ACTIVE showcase event found. Run 'npm run demo:reset' first.");
    }

    const evDetail = await apiFetch(srv.baseUrl, `/events/${activeEvent.id}`);
    const ticketTypeId = evDetail.body.data.ticketTypes[0].id as number;

    // Book and pay a fresh ticket so checkin demo is repeatable every time
    const bookRes = await apiFetch(srv.baseUrl, "/bookings", {
      method: "POST",
      headers: { Authorization: `Bearer ${sara.accessToken}` },
      body: JSON.stringify({ eventId: activeEvent.id, items: [{ ticketTypeId, quantity: 1 }] }),
    });
    if (bookRes.status !== 201)
      throw new Error(`Booking failed: ${bookRes.status} ${JSON.stringify(bookRes.body)}`);
    const bookingId = bookRes.body.data.id as number;

    const payRes = await apiFetch(srv.baseUrl, `/bookings/${bookingId}/pay`, {
      method: "POST",
      headers: { Authorization: `Bearer ${sara.accessToken}` },
      body: JSON.stringify({ simulate: "success" }),
    });
    if (payRes.status !== 200)
      throw new Error(`Payment failed: ${payRes.status} ${JSON.stringify(payRes.body)}`);
    const { prisma } = await import("../../src/lib/prisma.js");
    const tk = await prisma.ticket.findFirstOrThrow({
      where: { bookingId },
      include: { qrTicket: true },
    });
    const qrPayload = tk.qrTicket!.token;
    const ticketCode = tk.ticketCode;

    // Save QR PNG into demo-out/
    const outDir = path.resolve(process.cwd(), "demo-out");
    fs.mkdirSync(outDir, { recursive: true });
    const qrPngPath = path.join(outDir, `ticket-${ticketCode}.png`);
    await QRCode.toFile(qrPngPath, qrPayload, { width: 320, margin: 2 });
    console.log(`QR PNG saved: ${qrPngPath}`);

    // Connect organizer Socket.IO listener to /realtime
    socket.auth = { token: org.accessToken };
    const attendanceEvents: any[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Socket connect timeout")), 5000);
      socket.on("connect", () => {
        clearTimeout(timer);
        socket.emit("join_event", { eventId: activeEvent.id }, (ack: any) => {
          if (!ack?.success) reject(new Error(`join_event failed: ${JSON.stringify(ack)}`));
          else resolve();
        });
      });
      socket.on("connect_error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      socket.connect();
    });

    socket.on("attendance_update", (payload) => {
      attendanceEvents.push(payload);
    });

    // 1. Valid scan -> 200 valid: true
    const validScan = await apiFetch(srv.baseUrl, "/checkins/verify", {
      method: "POST",
      headers: { Authorization: `Bearer ${org.accessToken}` },
      body: JSON.stringify({ token: qrPayload, gateNumber: "Gate-A" }),
    });
    console.log(
      `1. Valid QR scan   -> HTTP ${validScan.status} | valid=${validScan.body?.data?.valid} | ticket=${validScan.body?.data?.ticket?.ticketCode} | checkedIn=${validScan.body?.data?.checkedInCount}/${validScan.body?.data?.capacity}`
    );
    if (validScan.status !== 200 || validScan.body?.data?.valid !== true) {
      throw new Error(
        `Expected 200 valid=true, got ${validScan.status} ${JSON.stringify(validScan.body)}`
      );
    }

    // Wait briefly for Socket.IO attendance_update
    await new Promise((r) => setTimeout(r, 300));
    console.log(
      `   Socket.IO attendance_update received: ${JSON.stringify(attendanceEvents[0] ?? null)}`
    );
    if (attendanceEvents.length < 1) {
      throw new Error("Expected Socket.IO attendance_update event after valid check-in");
    }

    // 2. Replay scan -> 400 ALREADY_USED
    const replayScan = await apiFetch(srv.baseUrl, "/checkins/verify", {
      method: "POST",
      headers: { Authorization: `Bearer ${org.accessToken}` },
      body: JSON.stringify({ token: qrPayload, gateNumber: "Gate-A" }),
    });
    const replayCode = replayScan.body?.data?.reason ?? replayScan.body?.error?.code;
    console.log(`2. Replay QR scan  -> HTTP ${replayScan.status} | reason=${replayCode}`);
    if (replayCode !== "ALREADY_USED") {
      throw new Error(
        `Expected ALREADY_USED, got ${replayScan.status} ${JSON.stringify(replayScan.body)}`
      );
    }

    // 3. Forged QR scan -> 400 FORGED
    const forgedScan = await apiFetch(srv.baseUrl, "/checkins/verify", {
      method: "POST",
      headers: { Authorization: `Bearer ${org.accessToken}` },
      body: JSON.stringify({ token: "FORGED.INVALID.SIGNATURE.999999", gateNumber: "Gate-A" }),
    });
    const forgedCode = forgedScan.body?.data?.reason ?? forgedScan.body?.error?.code;
    console.log(`3. Forged QR scan  -> HTTP ${forgedScan.status} | reason=${forgedCode}`);
    if (forgedScan.status < 400 || forgedScan.status >= 500) {
      throw new Error(`Expected 4xx on forged QR, got ${forgedScan.status}`);
    }

    console.log("DEMO OK");
  } finally {
    socket.disconnect();
    await srv.close();
  }
}

main().catch((err) => {
  console.error("❌ demo:checkin failed:", err instanceof Error ? err.message : err);
  console.log("DEMO FAILED");
  process.exit(1);
});
