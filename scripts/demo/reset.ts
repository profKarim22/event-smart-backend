import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Server } from "node:http";
import mariadb from "mariadb";
import { assertSafeDemoEnv, createRng, apiFetch } from "./guard.js";

const demoEnv = assertSafeDemoEnv();

// Raise rate limits for in-process demo scenario construction (via existing test env overrides)
process.env.AUTH_RATE_LIMIT_MAX = "1000";
process.env.SEARCH_RATE_LIMIT_MAX = "1000";
process.env.PAYMENT_RATE_LIMIT_MAX = "1000";
process.env.CHECKIN_RATE_LIMIT_MAX = "1000";
process.env.CHAT_RATE_LIMIT_MAX = "1000";

const MINIMAL_PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");
const MINIMAL_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex"
);

async function recreateDemoDatabase() {
  const conn = await mariadb.createConnection({
    host: demoEnv.host,
    port: demoEnv.port,
    user: demoEnv.user,
    password: demoEnv.password,
  });
  try {
    await conn.query("DROP DATABASE IF EXISTS `smartevent_demo`");
    await conn.query(
      "CREATE DATABASE `smartevent_demo` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
    );
  } finally {
    await conn.end();
  }
}

async function main() {
  const t0 = Date.now();
  const rng = createRng(20261204);
  console.log("==================================================");
  console.log("SmartEvent Demo Reset & Scenario Seeder");
  console.log(`Target Database: ${demoEnv.database}`);
  console.log("==================================================");

  // 1. Drop & recreate smartevent_demo
  console.log("\n[1/7] Dropping and recreating smartevent_demo...");
  await recreateDemoDatabase();

  // 2. Apply migrations and base seed
  console.log("[2/7] Running prisma migrate deploy & base seed...");
  const childEnv = {
    ...process.env,
    DATABASE_URL: demoEnv.demoUrl,
    ADMIN_EMAIL: "admin@smartevent.com",
    ADMIN_PASSWORD: demoEnv.demoPassword,
  };
  execSync("npx prisma migrate deploy", { stdio: "inherit", env: childEnv });
  execSync("npx prisma db seed", { stdio: "inherit", env: childEnv });

  // Dynamic imports AFTER DATABASE_URL is set to smartevent_demo
  const { app } = await import("../../src/app.js");
  const { prisma } = await import("../../src/lib/prisma.js");

  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  const req = (p: string, opts?: RequestInit) => apiFetch(baseUrl, p, opts);

  async function registerActivateLogin(
    role: "ATTENDEE" | "ORGANIZER" | "VENDOR",
    email: string,
    name: string,
    profilePatch?: Record<string, any>
  ) {
    const reg = await req("/auth/register", {
      method: "POST",
      body: JSON.stringify({
        email,
        password: demoEnv.demoPassword,
        name,
        role,
        phone: "+201000000000",
      }),
    });
    if (reg.status !== 201) {
      throw new Error(`Register failed for ${email}: ${reg.status} ${JSON.stringify(reg.body)}`);
    }
    const user = await prisma.user.update({
      where: { email },
      data: { status: "ACTIVE", emailVerifiedAt: new Date() },
    });
    const login = await req("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password: demoEnv.demoPassword }),
    });
    if (login.status !== 200) {
      throw new Error(`Login failed for ${email}: ${login.status}`);
    }
    const token = login.body.data.accessToken as string;
    if (profilePatch) {
      await req("/users/me", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify(profilePatch),
      });
    }
    return { id: user.id, email, name, role, token };
  }

  try {
    // Login admin
    const adminLogin = await req("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "admin@smartevent.com", password: demoEnv.demoPassword }),
    });
    if (adminLogin.status !== 200) {
      throw new Error(`Admin login failed: ${adminLogin.status}`);
    }
    const adminToken = adminLogin.body.data.accessToken as string;
    const adminId = adminLogin.body.data.user.id as number;

    // 3. Create Users: 2 Organizers, 25 Attendees + 1 Named Walkthrough Attendee, 6 Vendors
    console.log("[3/7] Creating organizers, attendees, and vendors through API...");
    const org1 = await registerActivateLogin(
      "ORGANIZER",
      "demo.organizer1@demo.smartevent.local",
      "Nile Horizon Events",
      {
        organization_name: "Nile Horizon Events (أفق النيل للفعاليات)",
        bio: "Premier tech & business summits across Egypt.",
      }
    );
    const org2 = await registerActivateLogin(
      "ORGANIZER",
      "demo.organizer2@demo.smartevent.local",
      "Delta Cultural Hub",
      {
        organization_name: "Delta Cultural Hub (مركز الدلتا الثقافي)",
        bio: "Community workshops, arts & startup expos.",
      }
    );

    const attendees: Array<{ id: number; email: string; name: string; token: string }> = [];
    for (let i = 1; i <= 25; i++) {
      const num = String(i).padStart(2, "0");
      const att = await registerActivateLogin(
        "ATTENDEE",
        `demo.attendee${num}@demo.smartevent.local`,
        i % 2 === 0 ? `أحمد علي ${num}` : `Laila Hassan ${num}`,
        { city: i % 3 === 0 ? "Alexandria" : "Cairo" }
      );
      attendees.push(att);
    }
    const sara = await registerActivateLogin(
      "ATTENDEE",
      "sara.mansour@demo.smartevent.local",
      "سارة منصور (Sara Mansour)",
      { city: "Cairo" }
    );

    // Vendors: 4 VERIFIED, 1 PENDING, 1 REJECTED
    const vendorSpecs = [
      {
        email: "vendor.catering@demo.smartevent.local",
        name: "Nile Feast Catering",
        companyName: "Nile Feast Catering (ضيافة النيل)",
        location: "Cairo, Egypt",
        serviceKeyword: "Catering",
        pricingReference: "250 EGP / guest",
        status: "VERIFIED" as const,
      },
      {
        email: "vendor.audio@demo.smartevent.local",
        name: "Pharos Audio & Lighting",
        companyName: "Pharos Audio & Lighting (فاروس للصوتيات والإضاءة)",
        location: "Cairo, Egypt",
        serviceKeyword: "Audio",
        pricingReference: "15,000 EGP / day",
        status: "VERIFIED" as const,
      },
      {
        email: "vendor.security@demo.smartevent.local",
        name: "Shield Gate Security",
        companyName: "Shield Gate Security (درع البوابات للأمن)",
        location: "Giza, Egypt",
        serviceKeyword: "Security",
        pricingReference: "8,000 EGP / event",
        status: "VERIFIED" as const,
      },
      {
        email: "vendor.photo@demo.smartevent.local",
        name: "Luxor Lens Media",
        companyName: "Luxor Lens Photography (عدسة الأقصر للتصوير)",
        location: "Alexandria, Egypt",
        serviceKeyword: "Photography",
        pricingReference: "6,500 EGP / day",
        status: "VERIFIED" as const,
      },
      {
        email: "vendor.pending@demo.smartevent.local",
        name: "Delta Stage Builders",
        companyName: "Delta Stage Builders (Pending KYC)",
        location: "Mansoura, Egypt",
        serviceKeyword: "Stage",
        pricingReference: "12,000 EGP",
        status: "PENDING" as const,
      },
      {
        email: "vendor.rejected@demo.smartevent.local",
        name: "Oasis Decor Co",
        companyName: "Oasis Decor Co (Rejected KYC)",
        location: "Aswan, Egypt",
        serviceKeyword: "Decor",
        pricingReference: "9,000 EGP",
        status: "REJECTED" as const,
      },
    ];

    const servicesRes = await req("/services");
    const allServices = servicesRes.body.data as Array<{
      id: number;
      name: string;
      category?: { name: string };
    }>;
    const findServiceId = (kw: string) =>
      allServices.find((s) => s.name.toLowerCase().includes(kw.toLowerCase()))?.id ??
      allServices[0].id;

    const vendors: Array<{
      id: number;
      email: string;
      companyName: string;
      status: string;
      token: string;
      serviceId: number;
    }> = [];
    for (const vs of vendorSpecs) {
      const v = await registerActivateLogin("VENDOR", vs.email, vs.name, {
        company_name: vs.companyName,
        contact_person: vs.name,
        location: vs.location,
        service_areas_json: ["Cairo", "Giza", "Alexandria"],
      });

      const fd = new FormData();
      fd.append(
        "commercialRegister",
        new Blob([MINIMAL_PDF], { type: "application/pdf" }),
        "cr.pdf"
      );
      fd.append("taxCard", new Blob([MINIMAL_PNG], { type: "image/png" }), "tax.png");
      const kycRes = await fetch(`${baseUrl}/companies/kyc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${v.token}` },
        body: fd,
      });
      if (kycRes.status !== 200) {
        throw new Error(`KYC upload failed for ${vs.email}: ${kycRes.status}`);
      }

      if (vs.status === "VERIFIED") {
        await req(`/admin/companies/${v.id}/kyc`, {
          method: "PATCH",
          headers: { Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ decision: "VERIFIED" }),
        });
        const svcId = findServiceId(vs.serviceKeyword);
        await req("/companies/services", {
          method: "POST",
          headers: { Authorization: `Bearer ${v.token}` },
          body: JSON.stringify({
            serviceId: svcId,
            pricingReference: vs.pricingReference,
            description: `${vs.companyName} — professional package`,
            isAvailable: true,
          }),
        });
        vendors.push({ ...v, companyName: vs.companyName, status: vs.status, serviceId: svcId });
      } else if (vs.status === "REJECTED") {
        await req(`/admin/companies/${v.id}/kyc`, {
          method: "PATCH",
          headers: { Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            decision: "REJECTED",
            reason: "Commercial register scan expired; please upload renewed copy.",
          }),
        });
        vendors.push({
          ...v,
          companyName: vs.companyName,
          status: vs.status,
          serviceId: allServices[0].id,
        });
      } else {
        vendors.push({
          ...v,
          companyName: vs.companyName,
          status: vs.status,
          serviceId: allServices[0].id,
        });
      }
    }

    // 4. Create 12 Events across statuses, cities, categories, formats
    console.log(
      "[4/7] Creating 12 demo events (published, online, free, sold-out, pending, draft, active, completed, cancelled)..."
    );
    const catsRes = await req("/categories");
    const categories = catsRes.body.data as Array<{ id: number; slug: string; name: string }>;
    const venuesRes = await req("/venues");
    const venues = venuesRes.body.data as Array<{ id: number; city: string; name: string }>;

    const catBySlug = (slug: string) =>
      categories.find((c) => c.slug === slug)?.id ?? categories[0].id;
    const venueByIdx = (idx: number) => venues[idx % venues.length].id;

    const nowMs = Date.now();
    const day = 86_400_000;

    async function createEventViaApi(
      orgToken: string,
      opts: {
        title: string;
        description: string;
        categoryId: number;
        venueId?: number;
        format: "IN_PERSON" | "ONLINE" | "HYBRID";
        capacity: number;
        startAt: Date;
        endAt: Date;
        tickets: Array<{ name: string; price: number; capacity: number; cancellable?: boolean }>;
        targetStatus:
          "DRAFT" | "PENDING_APPROVAL" | "PUBLISHED" | "ACTIVE" | "COMPLETED" | "CANCELLED";
      }
    ) {
      const evRes = await req("/events", {
        method: "POST",
        headers: { Authorization: `Bearer ${orgToken}` },
        body: JSON.stringify({
          title: opts.title,
          description: opts.description,
          categoryId: opts.categoryId,
          ...(opts.venueId ? { venueId: opts.venueId } : {}),
          format: opts.format,
          capacity: opts.capacity,
          startAt: opts.startAt.toISOString(),
          endAt: opts.endAt.toISOString(),
        }),
      });
      if (evRes.status !== 201) {
        throw new Error(
          `Create event '${opts.title}' failed: ${evRes.status} ${JSON.stringify(evRes.body)}`
        );
      }
      const eventId = evRes.body.data.id as number;
      const ticketTypes: Array<{ id: number; name: string; price: number }> = [];
      for (const tt of opts.tickets) {
        const ttRes = await req(`/events/${eventId}/ticket-types`, {
          method: "POST",
          headers: { Authorization: `Bearer ${orgToken}` },
          body: JSON.stringify({
            name: tt.name,
            price: tt.price,
            capacity: tt.capacity,
            cancellable: tt.cancellable ?? true,
          }),
        });
        ticketTypes.push({ id: ttRes.body.data.id, name: tt.name, price: tt.price });
      }

      if (opts.targetStatus === "DRAFT") {
        return { id: eventId, ticketTypes };
      }

      await req(`/events/${eventId}/submit`, {
        method: "POST",
        headers: { Authorization: `Bearer ${orgToken}` },
      });
      if (opts.targetStatus === "PENDING_APPROVAL") {
        return { id: eventId, ticketTypes };
      }

      await req(`/admin/events/${eventId}/review`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ decision: "APPROVE" }),
      });
      await req(`/events/${eventId}/publish`, {
        method: "POST",
        headers: { Authorization: `Bearer ${orgToken}` },
      });

      return { id: eventId, ticketTypes };
    }

    // 1. Multi-tier flagship conference (3 ticket types)
    const evFlagship = await createEventViaApi(org1.token, {
      title: "Cairo Tech & AI Summit 2027 — قمة القاهرة للتكنولوجيا والذكاء الاصطناعي",
      description:
        "Flagship technology and AI conference in Cairo featuring keynotes, hands-on workshops, and networking.",
      categoryId: catBySlug("conference"),
      venueId: venueByIdx(0),
      format: "IN_PERSON",
      capacity: 300,
      startAt: new Date(nowMs + 14 * day),
      endAt: new Date(nowMs + 15 * day),
      tickets: [
        { name: "Regular Pass", price: 250, capacity: 180 },
        { name: "VIP Pass", price: 650, capacity: 70 },
        { name: "Student Pass", price: 100, capacity: 50 },
      ],
      targetStatus: "PUBLISHED",
    });

    // 2. ONLINE event
    const evOnline = await createEventViaApi(org1.token, {
      title: "ورشة تطوير الويب الحديثة — Modern Full-Stack Architecture Online",
      description:
        "Interactive online workshop covering TypeScript, Node.js, and cloud-native APIs.",
      categoryId: catBySlug("workshop"),
      format: "ONLINE",
      capacity: 200,
      startAt: new Date(nowMs + 10 * day),
      endAt: new Date(nowMs + 10 * day + 4 * 3600_000),
      tickets: [{ name: "Online Seat", price: 150, capacity: 200 }],
      targetStatus: "PUBLISHED",
    });

    // 3. Free event
    const evFree = await createEventViaApi(org2.token, {
      title: "Alexandria Startup Open Day — يوم الشركات الناشئة بالإسكندرية",
      description: "Free community meetup for founders, engineers, and mentors in Alexandria.",
      categoryId: catBySlug("networking"),
      venueId: venueByIdx(2),
      format: "IN_PERSON",
      capacity: 120,
      startAt: new Date(nowMs + 7 * day),
      endAt: new Date(nowMs + 7 * day + 5 * 3600_000),
      tickets: [{ name: "Free Admission", price: 0, capacity: 120 }],
      targetStatus: "PUBLISHED",
    });

    // 4. Sold-out event
    const evSoldOut = await createEventViaApi(org1.token, {
      title: "حفل موسيقي ليلي على النيل — Nile Acoustic Night",
      description: "Intimate live acoustic evening by the Nile with strictly limited seating.",
      categoryId: catBySlug("concert"),
      venueId: venueByIdx(1),
      format: "IN_PERSON",
      capacity: 4,
      startAt: new Date(nowMs + 20 * day),
      endAt: new Date(nowMs + 20 * day + 4 * 3600_000),
      tickets: [{ name: "Seated Ticket", price: 300, capacity: 4 }],
      targetStatus: "PUBLISHED",
    });

    // 5-7. Additional published upcoming events across cities & categories
    const evDesign = await createEventViaApi(org2.token, {
      title: "معرض التصميم والابتكار — Cairo Design & UX Expo",
      description: "Product design, UX research, and interactive prototyping showcase.",
      categoryId: catBySlug("exhibition"),
      venueId: venueByIdx(3),
      format: "HYBRID",
      capacity: 150,
      startAt: new Date(nowMs + 25 * day),
      endAt: new Date(nowMs + 26 * day),
      tickets: [{ name: "Expo Pass", price: 180, capacity: 150 }],
      targetStatus: "PUBLISHED",
    });

    const evSports = await createEventViaApi(org2.token, {
      title: "ماراثون الجيزة الصباحي — Giza Sunrise Run 10K",
      description: "Community 10K morning run and wellness festival in Giza.",
      categoryId: catBySlug("sports"),
      venueId: venueByIdx(4),
      format: "IN_PERSON",
      capacity: 250,
      startAt: new Date(nowMs + 30 * day),
      endAt: new Date(nowMs + 30 * day + 5 * 3600_000),
      tickets: [{ name: "Runner Kit", price: 120, capacity: 250 }],
      targetStatus: "PUBLISHED",
    });

    const evData = await createEventViaApi(org1.token, {
      title: "ملتقى هندسة البيانات — Data Engineering Forum Egypt",
      description: "Deep dive into MariaDB indexing, streaming analytics, and AI pipelines.",
      categoryId: catBySlug("conference"),
      venueId: venueByIdx(0),
      format: "IN_PERSON",
      capacity: 100,
      startAt: new Date(nowMs + 40 * day),
      endAt: new Date(nowMs + 41 * day),
      tickets: [{ name: "Forum Pass", price: 320, capacity: 100 }],
      targetStatus: "PUBLISHED",
    });

    // 8. PENDING_APPROVAL event (for admin live approval during demo)
    const evPending = await createEventViaApi(org1.token, {
      title: "مؤتمر الأمن السيبراني — Egypt Cyber Defense Forum 2027",
      description: "Pending admin approval: live security & cryptography forum.",
      categoryId: catBySlug("conference"),
      venueId: venueByIdx(0),
      format: "IN_PERSON",
      capacity: 150,
      startAt: new Date(nowMs + 45 * day),
      endAt: new Date(nowMs + 46 * day),
      tickets: [{ name: "Standard", price: 400, capacity: 150 }],
      targetStatus: "PENDING_APPROVAL",
    });

    // 9. DRAFT event
    const evDraft = await createEventViaApi(org2.token, {
      title: "مسودة فعالية الفنون — Nile Valley Arts Draft",
      description: "Organizer draft event still being prepared.",
      categoryId: catBySlug("exhibition"),
      venueId: venueByIdx(1),
      format: "IN_PERSON",
      capacity: 80,
      startAt: new Date(nowMs + 60 * day),
      endAt: new Date(nowMs + 61 * day),
      tickets: [{ name: "Gallery Entry", price: 90, capacity: 80 }],
      targetStatus: "DRAFT",
    });

    // 10. ACTIVE right now (for live gate check-in demo)
    const evActive = await createEventViaApi(org1.token, {
      title: "SmartEvent Live Gate Showcase — بوابة الدخول المباشرة",
      description: "Currently active event with confirmed tickets ready for QR check-in demo.",
      categoryId: catBySlug("conference"),
      venueId: venueByIdx(0),
      format: "IN_PERSON",
      capacity: 100,
      startAt: new Date(nowMs + 30 * 60_000), // within 120m check-in window
      endAt: new Date(nowMs + 5 * 3600_000),
      tickets: [{ name: "Gate Pass", price: 200, capacity: 100 }],
      targetStatus: "ACTIVE",
    });
    await prisma.event.update({
      where: { id: evActive.id },
      data: {
        status: "ACTIVE",
        startAt: new Date(nowMs - 15 * 60_000),
        endAt: new Date(nowMs + 5 * 3600_000),
      },
    });

    // 11. COMPLETED event with check-ins & reviews
    const evCompleted = await createEventViaApi(org1.token, {
      title: "Cairo Cloud Summit 2026 — قمة الحوسبة السحابية",
      description: "Completed flagship event with verified attendee check-ins and reviews.",
      categoryId: catBySlug("conference"),
      venueId: venueByIdx(0),
      format: "IN_PERSON",
      capacity: 100,
      startAt: new Date(nowMs + 12 * day),
      endAt: new Date(nowMs + 13 * day),
      tickets: [{ name: "Summit Pass", price: 300, capacity: 100 }],
      targetStatus: "COMPLETED",
    });

    // 12. CANCELLED event with refunded bookings
    const evCancelled = await createEventViaApi(org2.token, {
      title: "Cancelled Winter Festival — مهرجان الشتاء الملغى",
      description: "Cancelled event demonstrating automatic payment refund cascade.",
      categoryId: catBySlug("concert"),
      venueId: venueByIdx(2),
      format: "IN_PERSON",
      capacity: 60,
      startAt: new Date(nowMs + 18 * day),
      endAt: new Date(nowMs + 19 * day),
      tickets: [{ name: "Festival Pass", price: 220, capacity: 60 }],
      targetStatus: "CANCELLED",
    });

    // 5. Bookings, Payments, Check-ins, Waiting List, Favorites & Reviews
    console.log(
      "[5/7] Creating bookings, payments, check-ins, waiting lists, favorites & reviews..."
    );

    async function bookAndPay(token: string, eventId: number, ticketTypeId: number, qty = 1) {
      const b = await req("/bookings", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ eventId, items: [{ ticketTypeId, quantity: qty }] }),
      });
      if (b.status !== 201) {
        throw new Error(`Booking failed: ${b.status} ${JSON.stringify(b.body)}`);
      }
      const bookingId = b.body.data.id as number;
      const pay = await req(`/bookings/${bookingId}/pay`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ simulate: "success" }),
      });
      if (pay.status !== 200) {
        throw new Error(`Pay failed: ${pay.status} ${JSON.stringify(pay.body)}`);
      }
      return bookingId;
    }

    // Fill sold-out event (capacity 4) + add waiting list entries
    await bookAndPay(attendees[0].token, evSoldOut.id, evSoldOut.ticketTypes[0].id, 2);
    await bookAndPay(attendees[1].token, evSoldOut.id, evSoldOut.ticketTypes[0].id, 2);
    await req(`/events/${evSoldOut.id}/waiting-list`, {
      method: "POST",
      headers: { Authorization: `Bearer ${sara.token}` },
    });
    await req(`/events/${evSoldOut.id}/waiting-list`, {
      method: "POST",
      headers: { Authorization: `Bearer ${attendees[2].token}` },
    });

    // Bookings on Flagship, Online, Free, Design
    await bookAndPay(sara.token, evFlagship.id, evFlagship.ticketTypes[1].id, 1);
    await bookAndPay(attendees[3].token, evFlagship.id, evFlagship.ticketTypes[0].id, 2);
    await bookAndPay(attendees[4].token, evOnline.id, evOnline.ticketTypes[0].id, 1);
    await bookAndPay(attendees[5].token, evFree.id, evFree.ticketTypes[0].id, 1);
    await bookAndPay(attendees[6].token, evDesign.id, evDesign.ticketTypes[0].id, 1);

    // Active event bookings + partial check-ins (leaving Sara & attendee01..05 unscanned for live checkin demo!)
    const activeSaraBookingId = await bookAndPay(
      sara.token,
      evActive.id,
      evActive.ticketTypes[0].id,
      1
    );
    for (let i = 0; i < 6; i++) {
      const bId = await bookAndPay(attendees[i].token, evActive.id, evActive.ticketTypes[0].id, 1);
      if (i < 3) {
        const tk = await prisma.ticket.findFirstOrThrow({
          where: { bookingId: bId },
          include: { qrTicket: true },
        });
        await req("/checkins/verify", {
          method: "POST",
          headers: { Authorization: `Bearer ${org1.token}` },
          body: JSON.stringify({ token: tk.qrTicket!.token, gateNumber: "Gate-A" }),
        });
      }
    }

    // Completed event bookings + check-ins + transition to COMPLETED + reviews
    const completedTokens: Array<{ token: string; bookingId: number }> = [];
    for (const att of [sara, attendees[7], attendees[8], attendees[9]]) {
      const bId = await bookAndPay(att.token, evCompleted.id, evCompleted.ticketTypes[0].id, 1);
      completedTokens.push({ token: att.token, bookingId: bId });
    }
    // Move evCompleted to ACTIVE -> check in -> move to COMPLETED
    await prisma.event.update({
      where: { id: evCompleted.id },
      data: {
        status: "ACTIVE",
        startAt: new Date(nowMs - 30 * 60_000),
        endAt: new Date(nowMs + 3 * 3600_000),
      },
    });
    for (const ct of completedTokens) {
      const tk = await prisma.ticket.findFirstOrThrow({
        where: { bookingId: ct.bookingId },
        include: { qrTicket: true },
      });
      await req("/checkins/verify", {
        method: "POST",
        headers: { Authorization: `Bearer ${org1.token}` },
        body: JSON.stringify({ token: tk.qrTicket!.token, gateNumber: "Main-Gate" }),
      });
    }
    await prisma.event.update({
      where: { id: evCompleted.id },
      data: {
        status: "COMPLETED",
        startAt: new Date(nowMs - 5 * day),
        endAt: new Date(nowMs - 4 * day),
      },
    });
    await prisma.booking.updateMany({
      where: { eventId: evCompleted.id, status: "CONFIRMED" },
      data: { status: "COMPLETED" },
    });

    // Event reviews on COMPLETED event
    const reviewComments = [
      "تنظيم ممتاز وجلسات تقنية مفيدة جداً!",
      "Great speakers, smooth QR check-in, and well-structured agenda.",
      "تجربة رائعة في القاهرة، بالتأكيد سأحضر النسخة القادمة.",
      "Very well organized summit with zero gate delays.",
    ];
    for (let i = 0; i < completedTokens.length; i++) {
      await req(`/events/${evCompleted.id}/reviews`, {
        method: "POST",
        headers: { Authorization: `Bearer ${completedTokens[i].token}` },
        body: JSON.stringify({
          ratingOverall: 5 - (i % 2),
          qualityScore: 5,
          communicationScore: 4 + (i % 2),
          valueScore: 5,
          comment: reviewComments[i],
        }),
      });
    }

    // Cancelled event: create booking & pay, then cancel event via API (refund cascade)
    await bookAndPay(attendees[10].token, evCancelled.id, evCancelled.ticketTypes[0].id, 2);
    await req(`/events/${evCancelled.id}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${org2.token}` },
      body: JSON.stringify({ reason: "Weather advisory — full refunds issued." }),
    });

    // Favorites
    for (const evId of [evFlagship.id, evOnline.id, evFree.id]) {
      await req(`/events/${evId}/favorite`, {
        method: "POST",
        headers: { Authorization: `Bearer ${sara.token}` },
      });
    }

    // 6. Marketplace: 1 OPEN RFQ with 2 quotations, 1 AWARDED IN_PROGRESS order, 1 COMPLETED order with vendor review
    console.log("[6/7] Creating B2B marketplace RFQs, quotations, orders & vendor review...");

    // RFQ 1 (OPEN with 2 quotations for demo:market)
    const openRfqRes = await req("/rfq", {
      method: "POST",
      headers: { Authorization: `Bearer ${org1.token}` },
      body: JSON.stringify({
        eventId: evFlagship.id,
        serviceId: vendors[1].serviceId,
        title: "تجهيزات الصوت والإضاءة لقمة القاهرة — Audio & Stage Lighting",
        requirementsText:
          "Full line-array sound system, 4 wireless microphones, LED wall backdrop, and stage lighting for 300 guests.",
        estimatedBudget: 25000,
        executionDate: new Date(nowMs + 13 * day).toISOString(),
        quotationDeadline: new Date(nowMs + 10 * day).toISOString(),
      }),
    });
    const openRfqId = openRfqRes.body.data.id as number;

    // Ensure vendors[0] also offers vendors[1].serviceId so two vendors can bid on the same OPEN RFQ
    await req("/companies/services", {
      method: "POST",
      headers: { Authorization: `Bearer ${vendors[0].token}` },
      body: JSON.stringify({
        serviceId: vendors[1].serviceId,
        pricingReference: "24,000 EGP / event",
        description: `${vendors[0].companyName} — partner AV & stage package`,
        isAvailable: true,
      }),
    });

    await req("/quotations", {
      method: "POST",
      headers: { Authorization: `Bearer ${vendors[1].token}` },
      body: JSON.stringify({
        requestId: openRfqId,
        proposedPrice: 21500,
        scopeOfWork:
          "Line-array PA, 6 wireless mics, 4x3m LED screen, and 2 sound engineers on site.",
        deliveryDays: 2,
        terms: "50% upon award, 50% on delivery.",
      }),
    });

    await req("/quotations", {
      method: "POST",
      headers: { Authorization: `Bearer ${vendors[0].token}` },
      body: JSON.stringify({
        requestId: openRfqId,
        proposedPrice: 24000,
        scopeOfWork: "Partner AV bundle with full stage rigging and hospitality support.",
        deliveryDays: 3,
        terms: "Net 7 days after event.",
      }),
    });

    // RFQ 2 -> AWARDED -> IN_PROGRESS
    const inProgRfqRes = await req("/rfq", {
      method: "POST",
      headers: { Authorization: `Bearer ${org1.token}` },
      body: JSON.stringify({
        eventId: evActive.id,
        serviceId: vendors[2].serviceId,
        title: "أمن البوابات وتنظيم الدخول — Gate Security Team",
        requirementsText: "6 certified gate security staff with handheld scanners for 8 hours.",
        estimatedBudget: 10000,
        executionDate: new Date(nowMs + 4 * 3600_000).toISOString(),
        quotationDeadline: new Date(nowMs + 1 * 3600_000).toISOString(),
      }),
    });
    const inProgQRes = await req("/quotations", {
      method: "POST",
      headers: { Authorization: `Bearer ${vendors[2].token}` },
      body: JSON.stringify({
        requestId: inProgRfqRes.body.data.id,
        proposedPrice: 8500,
        scopeOfWork: "6 uniformed staff + supervisor covering main and VIP gates.",
        deliveryDays: 1,
      }),
    });
    const awardInProg = await req(`/rfq/${inProgRfqRes.body.data.id}/select-vendor`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${org1.token}` },
      body: JSON.stringify({ quotationId: inProgQRes.body.data.id }),
    });
    const inProgOrderId = awardInProg.body.data.order.id as number;
    await req(`/service-orders/${inProgOrderId}/status`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${vendors[2].token}` },
      body: JSON.stringify({ status: "ACCEPTED" }),
    });
    await req(`/service-orders/${inProgOrderId}/status`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${vendors[2].token}` },
      body: JSON.stringify({ status: "IN_PROGRESS" }),
    });

    // RFQ 3 -> AWARDED -> COMPLETED + Vendor Review
    const compRfqRes = await req("/rfq", {
      method: "POST",
      headers: { Authorization: `Bearer ${org1.token}` },
      body: JSON.stringify({
        eventId: evFlagship.id,
        serviceId: vendors[0].serviceId,
        title: "ضيافة واستراحة القهوة — VIP Coffee Break & Catering",
        requirementsText: "Coffee breaks and lunch boxes for 100 conference attendees.",
        estimatedBudget: 18000,
        executionDate: new Date(nowMs + 11 * day).toISOString(),
        quotationDeadline: new Date(nowMs + 9 * day).toISOString(),
      }),
    });
    const compQRes = await req("/quotations", {
      method: "POST",
      headers: { Authorization: `Bearer ${vendors[0].token}` },
      body: JSON.stringify({
        requestId: compRfqRes.body.data.id,
        proposedPrice: 16000,
        scopeOfWork: "Two full coffee breaks + hot lunch buffet for 100 guests.",
        deliveryDays: 1,
      }),
    });
    const awardComp = await req(`/rfq/${compRfqRes.body.data.id}/select-vendor`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${org1.token}` },
      body: JSON.stringify({ quotationId: compQRes.body.data.id }),
    });
    const compOrderId = awardComp.body.data.order.id as number;
    await req(`/service-orders/${compOrderId}/status`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${vendors[0].token}` },
      body: JSON.stringify({ status: "ACCEPTED" }),
    });
    await req(`/service-orders/${compOrderId}/status`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${vendors[0].token}` },
      body: JSON.stringify({ status: "IN_PROGRESS" }),
    });
    await req(`/service-orders/${compOrderId}/status`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${vendors[0].token}` },
      body: JSON.stringify({ status: "COMPLETED" }),
    });
    await req(`/companies/${vendors[0].id}/reviews`, {
      method: "POST",
      headers: { Authorization: `Bearer ${org1.token}` },
      body: JSON.stringify({
        serviceOrderId: compOrderId,
        ratingOverall: 5,
        qualityScore: 5,
        communicationScore: 5,
        valueScore: 5,
        comment: "خدمة ضيافة ممتازة والتزام تام بالمواعيد.",
      }),
    });

    // 7. AI Conversations (with fallback enabled cleanly)
    console.log("[7/7] Creating sample AI conversations...");
    await req("/ai/chat", {
      method: "POST",
      headers: { Authorization: `Bearer ${sara.token}` },
      body: JSON.stringify({ message: "عايزة فعاليات تكنولوجيا في القاهرة" }),
    });
    await req("/ai/chat", {
      method: "POST",
      headers: { Authorization: `Bearer ${attendees[0].token}` },
      body: JSON.stringify({ message: "Show me free networking events in Alexandria" }),
    });

    // Write docs/demo-accounts.md
    const accountsMd = [
      "# SmartEvent Demo Accounts (`smartevent_demo`)",
      "",
      "> **WARNING**: These credentials exist **ONLY** in the isolated local `smartevent_demo` database. Never use them in `smartevent` or production.",
      "",
      `- **Demo Password (all accounts below)**: \`${demoEnv.demoPassword}\``,
      "",
      "| Role | User ID | Email | What to Show |",
      "| :--- | ---: | :--- | :--- |",
      `| ADMIN | ${adminId} | \`admin@smartevent.com\` | Approve pending event (#${evPending.id}), review pending vendor KYC (#${vendors[4].id}), view \`/admin/analytics\`, send broadcast. |`,
      `| ORGANIZER | ${org1.id} | \`${org1.email}\` | Owns Active Event (#${evActive.id}) for \`demo:checkin\`, Open RFQ (#${openRfqId}) for \`demo:market\`, Flagship Event (#${evFlagship.id}). |`,
      `| ORGANIZER | ${org2.id} | \`${org2.email}\` | Owns Free Event (#${evFree.id}), Draft Event (#${evDraft.id}), Cancelled Event (#${evCancelled.id}). |`,
      `| ATTENDEE | ${sara.id} | \`${sara.email}\` | Walkthrough attendee ("سارة منصور"): has confirmed ticket (#${activeSaraBookingId}) on Active Event, favorites, waiting list on Sold-Out Event (#${evSoldOut.id}), AI chat history. |`,
      `| ATTENDEE | ${attendees[0].id}–${attendees[24].id} | \`demo.attendee01@demo.smartevent.local\` .. \`demo.attendee25@demo.smartevent.local\` | 25 deterministic attendees used by \`demo:concurrency\` and event bookings. |`,
      `| VENDOR (VERIFIED) | ${vendors[0].id} | \`${vendors[0].email}\` | Catering vendor; has completed order (#${compOrderId}) + 5-star review + quotation on Open RFQ (#${openRfqId}). |`,
      `| VENDOR (VERIFIED) | ${vendors[1].id} | \`${vendors[1].email}\` | Audio & Lighting vendor; lowest-price quotation on Open RFQ (#${openRfqId}). |`,
      `| VENDOR (VERIFIED) | ${vendors[2].id} | \`${vendors[2].email}\` | Security vendor; has \`IN_PROGRESS\` order (#${inProgOrderId}). |`,
      `| VENDOR (VERIFIED) | ${vendors[3].id} | \`${vendors[3].email}\` | Photography vendor in Alexandria. |`,
      `| VENDOR (PENDING) | ${vendors[4].id} | \`${vendors[4].email}\` | Pending KYC queue item for live admin KYC review. |`,
      `| VENDOR (REJECTED) | ${vendors[5].id} | \`${vendors[5].email}\` | Rejected KYC example with rejection reason. |`,
      "",
      "## Key Demo Entity IDs",
      `- **Active Event (for \`demo:checkin\`)**: \`${evActive.id}\``,
      `- **Open RFQ (for \`demo:market\`)**: \`${openRfqId}\``,
      `- **Pending Approval Event (for admin review)**: \`${evPending.id}\``,
      `- **Sold-Out Event (with waiting list)**: \`${evSoldOut.id}\``,
      `- **Completed Event (with check-ins & reviews)**: \`${evCompleted.id}\``,
      `- **Cancelled Event (with refunded bookings)**: \`${evCancelled.id}\``,
      "",
    ].join("\n");

    fs.writeFileSync(path.resolve(process.cwd(), "docs", "demo-accounts.md"), accountsMd, "utf-8");
    void rng;

    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(`\n✅ Demo database 'smartevent_demo' seeded cleanly in ${elapsed}s.`);
    console.log("📄 Accounts written to docs/demo-accounts.md");
    console.log("DEMO OK");
  } finally {
    server.close();
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("❌ Demo reset failed:", err);
  console.log("DEMO FAILED");
  process.exit(1);
});
