const rawDbUrl = process.env.DATABASE_URL;
if (!rawDbUrl) {
  console.error("❌ Error: DATABASE_URL must be explicitly provided and point to smartevent_perf.");
  process.exit(1);
}

let parsedDbName = "";
try {
  const u = new URL(rawDbUrl);
  parsedDbName = u.pathname.replace(/^\//, "");
} catch {
  console.error("❌ Error: Invalid DATABASE_URL format.");
  process.exit(1);
}

if (parsedDbName !== "smartevent_perf") {
  console.error(
    `❌ Refusing to run perf:seed against database "${parsedDbName}". DATABASE_URL must point to "smartevent_perf".`
  );
  process.exit(1);
}

// Deterministic Mulberry32 PRNG
function createPrng(seed: number) {
  let state = seed >>> 0;
  return function next(): number {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function chunkedInsert<T>(
  items: T[],
  chunkSize: number,
  insertFn: (chunk: T[]) => Promise<unknown>
) {
  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    await insertFn(chunk);
  }
}

async function main() {
  const startTime = Date.now();
  console.log("==================================================");
  console.log("SmartEvent - NFR-04 Performance Dataset Seeder");
  console.log(`Target Database: ${parsedDbName}`);
  console.log("==================================================");

  const { prisma } = await import("../../src/lib/prisma.js");
  const { hashPassword } = await import("../../src/common/security.js");
  const { signQrToken } = await import("../../src/lib/qr.js");
  const {
    RoleName,
    UserStatus,
    VerificationStatus,
    EventFormat,
    EventStatus,
    BookingStatus,
    TicketStatus,
    PaymentProvider,
    PaymentStatus,
    RfqStatus,
    QuotationStatus,
    ContractStatus,
    ServiceOrderStatus,
  } = await import("../../src/generated/prisma/client.js");

  const rand = createPrng(20261114);
  const now = new Date();

  // 1. Clean all tables in smartevent_perf
  console.log("\n[1/12] Truncating existing tables in smartevent_perf...");
  const tables = [
    "ai_recommendations",
    "ai_messages",
    "ai_conversations",
    "event_analytics",
    "favorites",
    "reviews",
    "notification_preferences",
    "notifications",
    "service_orders",
    "contracts",
    "quotations",
    "service_requests",
    "company_services",
    "services",
    "service_categories",
    "checkins",
    "waiting_list_entries",
    "payments",
    "qr_tickets",
    "tickets",
    "booking_items",
    "bookings",
    "ticket_types",
    "sponsors",
    "event_speakers",
    "speakers",
    "event_schedules",
    "events",
    "venues",
    "event_categories",
    "password_reset_tokens",
    "email_verification_tokens",
    "refresh_tokens",
    "execution_companies",
    "organizers",
    "customers",
    "users",
    "role_permissions",
    "permissions",
    "roles",
  ];

  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 0;");
      for (const t of tables) {
        await tx.$executeRawUnsafe(`TRUNCATE TABLE \`${t}\`;`);
      }
      await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 1;");
    },
    { timeout: 60000 }
  );

  // 2. Seed Roles & Permissions
  console.log("[2/12] Seeding Roles, Permissions, Categories, Venues & Services...");
  await prisma.role.createMany({
    data: [
      { id: 1, name: RoleName.ATTENDEE },
      { id: 2, name: RoleName.ORGANIZER },
      { id: 3, name: RoleName.VENDOR },
      { id: 4, name: RoleName.ADMIN },
    ],
  });

  const PERMISSIONS = [
    {
      id: 1,
      module: "auth",
      slug: "auth.sessions.manage",
      description: "View and revoke own login sessions",
    },
    { id: 2, module: "auth", slug: "auth.password.change", description: "Change own password" },
    { id: 3, module: "users", slug: "users.profile.read", description: "View own profile" },
    { id: 4, module: "users", slug: "users.profile.update", description: "Update own profile" },
    {
      id: 5,
      module: "events",
      slug: "events.view",
      description: "Browse and view published events",
    },
    { id: 6, module: "events", slug: "events.create", description: "Create events" },
    { id: 7, module: "events", slug: "events.update", description: "Update own events" },
    { id: 8, module: "events", slug: "events.delete", description: "Delete or cancel own events" },
    {
      id: 9,
      module: "events",
      slug: "events.submit",
      description: "Submit own event for admin approval",
    },
    {
      id: 10,
      module: "events",
      slug: "events.analytics.view",
      description: "View sales and attendance analytics for own events",
    },
    {
      id: 11,
      module: "events",
      slug: "events.approve",
      description: "Approve or reject submitted events",
    },
    {
      id: 12,
      module: "bookings",
      slug: "bookings.create",
      description: "Book tickets for an event",
    },
    { id: 13, module: "bookings", slug: "bookings.view_own", description: "View own bookings" },
    { id: 14, module: "bookings", slug: "bookings.cancel_own", description: "Cancel own bookings" },
    {
      id: 15,
      module: "bookings",
      slug: "bookings.tickets.view",
      description: "View and download own tickets",
    },
    {
      id: 16,
      module: "bookings",
      slug: "bookings.view_event",
      description: "View bookings and attendee list for own events",
    },
    {
      id: 17,
      module: "checkins",
      slug: "checkins.verify",
      description: "Scan and verify tickets at the venue",
    },
    {
      id: 18,
      module: "checkins",
      slug: "checkins.view",
      description: "View check-in statistics for own events",
    },
    {
      id: 19,
      module: "marketplace",
      slug: "rfq.create",
      description: "Create requests for quotation (RFQs)",
    },
    {
      id: 20,
      module: "marketplace",
      slug: "rfq.view_own",
      description: "View and manage own RFQs",
    },
    {
      id: 21,
      module: "marketplace",
      slug: "rfq.view_open",
      description: "Browse open RFQs from organizers",
    },
    {
      id: 22,
      module: "marketplace",
      slug: "quotations.submit",
      description: "Submit quotations on RFQs",
    },
    {
      id: 23,
      module: "marketplace",
      slug: "quotations.view_own",
      description: "View own submitted quotations",
    },
    {
      id: 24,
      module: "marketplace",
      slug: "quotations.view_received",
      description: "View quotations received on own RFQs",
    },
    {
      id: 25,
      module: "marketplace",
      slug: "quotations.accept",
      description: "Accept or reject quotations on own RFQs",
    },
    {
      id: 26,
      module: "marketplace",
      slug: "catalog.view",
      description: "Browse vendor service catalogs",
    },
    {
      id: 27,
      module: "marketplace",
      slug: "catalog.manage",
      description: "Manage own service catalog",
    },
    {
      id: 28,
      module: "marketplace",
      slug: "orders.create",
      description: "Place orders with vendors",
    },
    {
      id: 29,
      module: "marketplace",
      slug: "orders.view_own",
      description: "View own marketplace orders",
    },
    {
      id: 30,
      module: "marketplace",
      slug: "orders.manage",
      description: "Update status of orders received",
    },
    {
      id: 31,
      module: "marketplace",
      slug: "kyc.submit",
      description: "Submit company verification (KYC) documents",
    },
    {
      id: 32,
      module: "reviews",
      slug: "reviews.create",
      description: "Write reviews for attended events or used vendors",
    },
    {
      id: 33,
      module: "reviews",
      slug: "reviews.update_own",
      description: "Edit or delete own reviews",
    },
    {
      id: 34,
      module: "reviews",
      slug: "reviews.reply",
      description: "Reply to reviews about own events or services",
    },
    { id: 35, module: "reviews", slug: "reviews.moderate", description: "Hide or remove reviews" },
    {
      id: 36,
      module: "admin",
      slug: "admin.dashboard.view",
      description: "View the admin dashboard and platform stats",
    },
    {
      id: 37,
      module: "admin",
      slug: "admin.users.manage",
      description: "View, suspend and reactivate user accounts",
    },
    {
      id: 38,
      module: "admin",
      slug: "admin.kyc.review",
      description: "Approve, reject or request revision of vendor KYC",
    },
    {
      id: 39,
      module: "admin",
      slug: "admin.roles.manage",
      description: "Manage roles and permission assignments",
    },
    {
      id: 40,
      module: "admin",
      slug: "admin.reports.view",
      description: "View and export platform reports",
    },
  ];
  await prisma.permission.createMany({ data: PERMISSIONS });

  const slugToId = new Map(PERMISSIONS.map((p) => [p.slug, p.id]));
  const rolePermMap: Record<number, string[]> = {
    1: [
      "auth.sessions.manage",
      "auth.password.change",
      "users.profile.read",
      "users.profile.update",
      "events.view",
      "bookings.create",
      "bookings.view_own",
      "bookings.cancel_own",
      "bookings.tickets.view",
      "reviews.create",
      "reviews.update_own",
    ],
    2: [
      "auth.sessions.manage",
      "auth.password.change",
      "users.profile.read",
      "users.profile.update",
      "events.view",
      "events.create",
      "events.update",
      "events.delete",
      "events.submit",
      "events.analytics.view",
      "bookings.view_event",
      "checkins.verify",
      "checkins.view",
      "rfq.create",
      "rfq.view_own",
      "quotations.view_received",
      "quotations.accept",
      "catalog.view",
      "orders.create",
      "orders.view_own",
      "reviews.create",
      "reviews.update_own",
      "reviews.reply",
    ],
    3: [
      "auth.sessions.manage",
      "auth.password.change",
      "users.profile.read",
      "users.profile.update",
      "rfq.view_open",
      "quotations.submit",
      "quotations.view_own",
      "catalog.view",
      "catalog.manage",
      "orders.view_own",
      "orders.manage",
      "kyc.submit",
      "reviews.reply",
    ],
    4: PERMISSIONS.map((p) => p.slug),
  };

  const rolePermRows: Array<{ roleId: number; permissionId: number }> = [];
  for (const [rIdStr, slugs] of Object.entries(rolePermMap)) {
    const roleId = Number(rIdStr);
    for (const s of slugs) {
      rolePermRows.push({ roleId, permissionId: slugToId.get(s)! });
    }
  }
  await prisma.rolePermission.createMany({ data: rolePermRows });

  await prisma.eventCategory.createMany({
    data: [
      { id: 1, name: "Conference", slug: "conference", icon: "mic" },
      { id: 2, name: "Workshop", slug: "workshop", icon: "wrench" },
      { id: 3, name: "Concert", slug: "concert", icon: "music" },
      { id: 4, name: "Sports", slug: "sports", icon: "trophy" },
      { id: 5, name: "Exhibition", slug: "exhibition", icon: "building" },
      { id: 6, name: "Networking", slug: "networking", icon: "users" },
      { id: 7, name: "Festival", slug: "festival", icon: "sparkles" },
      { id: 8, name: "Webinar", slug: "webinar", icon: "video" },
    ],
  });

  const cities = ["Cairo", "Giza", "Alexandria", "Sharm El-Sheikh", "Luxor"];
  await prisma.venue.createMany({
    data: [
      {
        id: 1,
        name: "Cairo International Convention Centre",
        address: "El-Nasr Rd, Nasr City",
        city: "Cairo",
        latitude: 30.0531,
        longitude: 31.3175,
        capacity: 5000,
      },
      {
        id: 2,
        name: "The GrEEK Campus Downtown",
        address: "28 Falaki St, Bab El Louk",
        city: "Cairo",
        latitude: 30.0435,
        longitude: 31.2401,
        capacity: 1200,
      },
      {
        id: 3,
        name: "Smart Village Conference Hall",
        address: "Km 28 Cairo-Alex Desert Rd",
        city: "Giza",
        latitude: 30.0711,
        longitude: 31.0167,
        capacity: 2500,
      },
      {
        id: 4,
        name: "Bibliotheca Alexandrina Center",
        address: "El-Gaish Rd, Shatby",
        city: "Alexandria",
        latitude: 31.2089,
        longitude: 29.9092,
        capacity: 1800,
      },
      {
        id: 5,
        name: "Sharm El-Sheikh International Congress Center",
        address: "Peace Rd, Nabq Bay",
        city: "Sharm El-Sheikh",
        latitude: 27.945,
        longitude: 34.39,
        capacity: 3000,
      },
      {
        id: 6,
        name: "Luxor Heritage Cultural Palace",
        address: "Corniche El Nil",
        city: "Luxor",
        latitude: 25.6872,
        longitude: 32.6396,
        capacity: 1000,
      },
      {
        id: 7,
        name: "New Administrative Capital Expo City",
        address: "Regional Ring Rd",
        city: "Cairo",
        latitude: 30.0131,
        longitude: 31.7175,
        capacity: 10000,
      },
      {
        id: 8,
        name: "Zamalek Opera Main Hall",
        address: "Gezira St, Zamalek",
        city: "Cairo",
        latitude: 30.0426,
        longitude: 31.2236,
        capacity: 1500,
      },
    ],
  });

  await prisma.serviceCategory.createMany({
    data: [
      { id: 1, name: "Catering & Hospitality", icon: "utensils" },
      { id: 2, name: "Audio, Visual & Lighting", icon: "speaker" },
      { id: 3, name: "Stage & Venue Setup", icon: "layout" },
      { id: 4, name: "Security & Crowd Management", icon: "shield" },
      { id: 5, name: "Photography & Media Production", icon: "camera" },
      { id: 6, name: "Event Logistics & Transport", icon: "truck" },
    ],
  });

  const serviceRows = Array.from({ length: 18 }, (_, idx) => ({
    id: idx + 1,
    categoryId: (idx % 6) + 1,
    name: `Event Service ${idx + 1}`,
    description: `Professional event execution service #${idx + 1}`,
  }));
  await prisma.service.createMany({ data: serviceRows });

  // 3. Seed Users (1 Admin, 100 Organizers, 500 Vendors, 20,000 Attendees = 20,601 Users)
  console.log(
    "[3/12] Seeding 20,601 Users (1 Admin, 100 Organizers, 500 Vendors, 20,000 Attendees)..."
  );
  const commonHash = await hashPassword("PerfTestPass123!");

  const userRows: Array<{
    id: number;
    email: string;
    passwordHash: string;
    name: string;
    phone: string;
    roleId: number;
    status: (typeof UserStatus)[keyof typeof UserStatus];
    emailVerifiedAt: Date;
  }> = [];

  // ID 1: Admin
  userRows.push({
    id: 1,
    email: "perf_admin@smartevent.com",
    passwordHash: commonHash,
    name: "Perf Admin",
    phone: "+201000000001",
    roleId: 4,
    status: UserStatus.ACTIVE,
    emailVerifiedAt: now,
  });

  // IDs 2..101: 100 Organizers (ID 2 is perf_organizer@smartevent.com)
  const organizerRows: Array<{
    userId: number;
    organizationName: string;
    bio: string;
    website: string;
  }> = [];

  for (let i = 0; i < 100; i++) {
    const id = 2 + i;
    const email = i === 0 ? "perf_organizer@smartevent.com" : `organizer_${i + 1}@perf.test`;
    userRows.push({
      id,
      email,
      passwordHash: commonHash,
      name: `Organizer ${i + 1}`,
      phone: `+20101${String(i).padStart(7, "0")}`,
      roleId: 2,
      status: UserStatus.ACTIVE,
      emailVerifiedAt: now,
    });
    organizerRows.push({
      userId: id,
      organizationName: `Apex Events Organization ${i + 1}`,
      bio: `Professional event management company #${i + 1}`,
      website: `https://org${i + 1}.example.com`,
    });
  }

  // IDs 102..601: 500 Verified Vendors (ID 102 is perf_vendor@smartevent.com)
  const companyRows: Array<{
    userId: number;
    companyName: string;
    contactPerson: string;
    location: string;
    serviceAreasJson: string[];
    commercialRegisterPath: string;
    taxCardPath: string;
    verificationStatus: (typeof VerificationStatus)[keyof typeof VerificationStatus];
    kycSubmittedAt: Date;
    reviewedAt: Date;
  }> = [];
  const companyServiceRows: Array<{
    companyId: number;
    serviceId: number;
    pricingReference: string;
    description: string;
    isAvailable: boolean;
  }> = [];

  for (let i = 0; i < 500; i++) {
    const id = 102 + i;
    const email = i === 0 ? "perf_vendor@smartevent.com" : `vendor_${i + 1}@perf.test`;
    const city = i % 2 === 0 ? "Cairo, Egypt" : `${cities[i % cities.length]}, Egypt`;
    userRows.push({
      id,
      email,
      passwordHash: commonHash,
      name: `Vendor Contact ${i + 1}`,
      phone: `+20102${String(i).padStart(7, "0")}`,
      roleId: 3,
      status: UserStatus.ACTIVE,
      emailVerifiedAt: now,
    });
    companyRows.push({
      userId: id,
      companyName: `Verified Execution Co ${i + 1}`,
      contactPerson: `Vendor Contact ${i + 1}`,
      location: city,
      serviceAreasJson: ["Cairo", "Giza", "Alexandria"],
      commercialRegisterPath: `storage/kyc/${id}_cr.pdf`,
      taxCardPath: `storage/kyc/${id}_tax.pdf`,
      verificationStatus: VerificationStatus.VERIFIED,
      kycSubmittedAt: now,
      reviewedAt: now,
    });

    // 3 services per vendor (Vendor 102 always offers services 1, 2, 3)
    const s1 = i === 0 ? 1 : (i % 6) + 1;
    const s2 = i === 0 ? 2 : ((i + 2) % 6) + 7;
    const s3 = i === 0 ? 3 : ((i + 4) % 6) + 13;
    for (const sId of [s1, s2, s3]) {
      companyServiceRows.push({
        companyId: id,
        serviceId: sId,
        pricingReference: "Starting at 5,000 EGP",
        description: `Full-service package for service #${sId}`,
        isAvailable: true,
      });
    }
  }

  // IDs 602..20601: 20,000 Attendees (ID 602 is perf_attendee@smartevent.com)
  const customerRows: Array<{
    userId: number;
    city: string;
    preferencesJson: { categories: string[] };
  }> = [];

  for (let i = 0; i < 20000; i++) {
    const id = 602 + i;
    const email = i === 0 ? "perf_attendee@smartevent.com" : `attendee_${i + 1}@perf.test`;
    userRows.push({
      id,
      email,
      passwordHash: commonHash,
      name: `Attendee ${i + 1} Last${i + 1}`,
      phone: `+2011${String(i).padStart(8, "0")}`,
      roleId: 1,
      status: UserStatus.ACTIVE,
      emailVerifiedAt: now,
    });
    customerRows.push({
      userId: id,
      city: cities[i % cities.length]!,
      preferencesJson: { categories: ["conference", "workshop"] },
    });
  }

  await chunkedInsert(userRows, 1000, (c) => prisma.user.createMany({ data: c }));
  await prisma.organizer.createMany({ data: organizerRows });
  await prisma.executionCompany.createMany({ data: companyRows });
  await chunkedInsert(companyServiceRows, 1000, (c) =>
    prisma.companyService.createMany({ data: c })
  );
  await chunkedInsert(customerRows, 1000, (c) => prisma.customer.createMany({ data: c }));

  // 4. Seed 5,000 Events + Schedules, Speakers, Sponsors & 15,000 Ticket Types
  console.log("[4/12] Seeding 5,000 Events & 15,000 Ticket Types...");
  const eventRows: Array<{
    id: number;
    organizerId: number;
    categoryId: number;
    venueId: number;
    title: string;
    description: string;
    format: (typeof EventFormat)[keyof typeof EventFormat];
    capacity: number;
    startAt: Date;
    endAt: Date;
    status: (typeof EventStatus)[keyof typeof EventStatus];
    publishedAt: Date | null;
  }> = [];

  const ticketTypeRows: Array<{
    id: number;
    eventId: number;
    name: string;
    price: number;
    capacity: number;
    availableQuantity: number;
    cancellable: boolean;
  }> = [];

  const formats = [EventFormat.IN_PERSON, EventFormat.HYBRID, EventFormat.ONLINE];

  for (let e = 1; e <= 5000; e++) {
    // Events 1..50 belong to perf_organizer (ID 2)
    const organizerId = e <= 50 ? 2 : 3 + ((e - 51) % 99);
    const categoryId = ((e - 1) % 8) + 1;
    const venueId = e <= 50 || e % 2 === 0 ? 1 : ((e - 1) % 8) + 1;

    let status: (typeof EventStatus)[keyof typeof EventStatus];
    if (e <= 1800) {
      status = EventStatus.PUBLISHED;
    } else if (e <= 2200) {
      status = EventStatus.ACTIVE;
    } else if (e <= 3000) {
      status = EventStatus.COMPLETED;
    } else if (e <= 4000) {
      status = EventStatus.DRAFT;
    } else if (e <= 4400) {
      status = EventStatus.PENDING_APPROVAL;
    } else if (e <= 4600) {
      status = EventStatus.APPROVED;
    } else if (e <= 4800) {
      status = EventStatus.REJECTED;
    } else {
      status = EventStatus.CANCELLED;
    }

    // Event 1 starts in 30 minutes (within check-in window and bookable)
    const startOffsetMs =
      e === 1
        ? 30 * 60 * 1000
        : status === EventStatus.COMPLETED
          ? -((e % 60) + 5) * 86400_000
          : ((e % 90) + 1) * 86400_000;
    const startAt = new Date(now.getTime() + startOffsetMs);
    const endAt = new Date(startAt.getTime() + 2 * 86400_000);

    const isWorkshopKeyword = e <= 50 || e % 4 === 0;
    const title = isWorkshopKeyword
      ? `Cairo AI & Cloud Workshop ${e}`
      : `SmartEvent Global Summit ${e}`;
    const description = isWorkshopKeyword
      ? `Hands-on engineering workshop and conference session #${e} in Cairo.`
      : `Comprehensive industry summit and exhibition #${e}.`;

    eventRows.push({
      id: e,
      organizerId,
      categoryId,
      venueId,
      title,
      description,
      format: formats[e % 3]!,
      capacity: e === 1 ? 50000 : 1000,
      startAt,
      endAt,
      status,
      publishedAt:
        status === EventStatus.PUBLISHED ||
        status === EventStatus.ACTIVE ||
        status === EventStatus.COMPLETED
          ? now
          : null,
    });

    const baseCap = e === 1 ? 20000 : 400;
    ticketTypeRows.push(
      {
        id: (e - 1) * 3 + 1,
        eventId: e,
        name: "Early Bird",
        price: 100,
        capacity: baseCap,
        availableQuantity: baseCap - 20,
        cancellable: true,
      },
      {
        id: (e - 1) * 3 + 2,
        eventId: e,
        name: "Regular Pass",
        price: 250,
        capacity: baseCap,
        availableQuantity: baseCap - 10,
        cancellable: true,
      },
      {
        id: (e - 1) * 3 + 3,
        eventId: e,
        name: "VIP Access",
        price: 500,
        capacity: e === 1 ? 10000 : 200,
        availableQuantity: e === 1 ? 9900 : 190,
        cancellable: false,
      }
    );
  }

  await chunkedInsert(eventRows, 1000, (c) => prisma.event.createMany({ data: c }));
  await chunkedInsert(ticketTypeRows, 1000, (c) => prisma.ticketType.createMany({ data: c }));

  // Add schedules, speakers, sponsors on Event 1..10
  const speakerRows = Array.from({ length: 10 }, (_, idx) => ({
    id: idx + 1,
    organizerId: 2,
    name: `Keynote Speaker ${idx + 1}`,
    bio: `Distinguished speaker #${idx + 1}`,
  }));
  await prisma.speaker.createMany({ data: speakerRows });

  const scheduleRows = [];
  const eventSpeakerRows = [];
  const sponsorRows = [];
  for (let e = 1; e <= 10; e++) {
    for (let s = 1; s <= 3; s++) {
      scheduleRows.push({
        eventId: e,
        title: `Session ${s} for Event ${e}`,
        startAt: new Date(now.getTime() + 3600_000 * s),
        endAt: new Date(now.getTime() + 3600_000 * (s + 1)),
        locationRoom: `Hall ${s}`,
      });
      eventSpeakerRows.push({ eventId: e, speakerId: s });
    }
    sponsorRows.push(
      { eventId: e, name: `Gold Sponsor ${e}`, tier: "GOLD" },
      { eventId: e, name: `Silver Sponsor ${e}`, tier: "SILVER" }
    );
  }
  await prisma.eventSchedule.createMany({ data: scheduleRows });
  await prisma.eventSpeaker.createMany({ data: eventSpeakerRows });
  await prisma.sponsor.createMany({ data: sponsorRows });

  // 5. Seed 60,000 Bookings + 60,000 BookingItems + 55,000 Payments
  console.log("[5/12] Seeding 60,000 Bookings, BookingItems & Payments...");
  const bookingRows: Array<{
    id: number;
    customerId: number;
    eventId: number;
    totalAmount: number;
    status: (typeof BookingStatus)[keyof typeof BookingStatus];
    createdAt: Date;
    updatedAt: Date;
  }> = [];

  const bookingItemRows: Array<{
    id: number;
    bookingId: number;
    ticketTypeId: number;
    quantity: number;
    unitPrice: number;
  }> = [];

  const paymentRows: Array<{
    id: number;
    bookingId: number;
    amount: number;
    provider: (typeof PaymentProvider)[keyof typeof PaymentProvider];
    providerReference: string;
    status: (typeof PaymentStatus)[keyof typeof PaymentStatus];
    paidAt: Date;
  }> = [];

  // Track per-event bookings & revenue for event_analytics
  const eventBookingCounts = new Int32Array(5001);
  const eventRevenues = new Float64Array(5001);

  for (let b = 1; b <= 60000; b++) {
    let customerId: number;
    let eventId: number;

    if (b <= 20) {
      // First 20 bookings belong to perf_attendee (602) on Events 1..20 (1 ticket each -> 20 tickets total)
      customerId = 602;
      eventId = b;
    } else if (b <= 1000) {
      // Bookings 21..1000 are on Event 1 (so Event 1 has ~981 bookings +Booking 1 = 981; let's make 1..1000 on Event 1 for b=21..1019!)
      customerId = 603 + ((b - 21) % 19999);
      eventId = 1;
    } else if (b <= 1019) {
      // Ensure Event 1 has exactly 1,000 bookings total (Booking 1 + Bookings 21..1019 = 1,000 bookings)
      customerId = 603 + ((b - 21) % 19999);
      eventId = 1;
    } else if (b <= 5000) {
      // Bookings 1020..5000 on perf_organizer's Events 2..50
      customerId = 603 + (b % 19999);
      eventId = 2 + (b % 49);
    } else {
      // Remaining 55,000 bookings spread across public Events 51..3000
      customerId = 603 + (b % 19999);
      eventId = 51 + (b % 2950);
    }

    // To get exactly 100,000 tickets from 60,000 bookings:
    // Bookings 1..20 (perf_attendee) have quantity = 1 (20 tickets).
    // Bookings 21..20000 have quantity = 1 (19,980 tickets).
    // Bookings 20001..60000 (40,000 bookings) have quantity = 2 (80,000 tickets).
    // Total = 20 + 19,980 + 80,000 = 100,000 tickets!
    const quantity = b <= 20000 ? 1 : 2;
    const unitPrice = 100;
    const totalAmount = unitPrice * quantity;
    const ttId = (eventId - 1) * 3 + 1;

    const isConfirmed = b <= 55000;
    const status = isConfirmed ? BookingStatus.CONFIRMED : BookingStatus.CANCELLED;
    const bDate = new Date(now.getTime() - (b % 30) * 86400_000);

    bookingRows.push({
      id: b,
      customerId,
      eventId,
      totalAmount,
      status,
      createdAt: bDate,
      updatedAt: bDate,
    });

    bookingItemRows.push({
      id: b,
      bookingId: b,
      ticketTypeId: ttId,
      quantity,
      unitPrice,
    });

    if (isConfirmed) {
      eventBookingCounts[eventId]!++;
      eventRevenues[eventId]! += totalAmount;
      paymentRows.push({
        id: b,
        bookingId: b,
        amount: totalAmount,
        provider: PaymentProvider.MOCK,
        providerReference: `PERF-PAY-${b}`,
        status: PaymentStatus.SUCCESS,
        paidAt: bDate,
      });
    }
  }

  await chunkedInsert(bookingRows, 1000, (c) => prisma.booking.createMany({ data: c }));
  await chunkedInsert(bookingItemRows, 1000, (c) => prisma.bookingItem.createMany({ data: c }));
  await chunkedInsert(paymentRows, 1000, (c) => prisma.payment.createMany({ data: c }));

  // 6. Seed 100,000 Tickets, 100,000 QrTickets & 30,000 Checkins
  console.log("[6/12] Seeding 100,000 Tickets, 100,000 QR Tickets & 30,000 Check-ins...");
  let ticketIdCounter = 1;
  let checkinIdCounter = 1;
  const eventCheckinCounts = new Int32Array(5001);

  const ticketBatch: Array<{
    id: number;
    bookingId: number;
    ticketTypeId: number;
    ticketCode: string;
    status: (typeof TicketStatus)[keyof typeof TicketStatus];
  }> = [];

  const qrBatch: Array<{
    id: number;
    ticketId: number;
    token: string;
  }> = [];

  const checkinBatch: Array<{
    id: number;
    ticketId: number;
    eventId: number;
    checkedInBy: number;
    gateNumber: string;
  }> = [];

  for (let b = 1; b <= 60000; b++) {
    const bRow = bookingRows[b - 1]!;
    const quantity = b <= 20000 ? 1 : 2;
    const ttId = (bRow.eventId - 1) * 3 + 1;

    for (let q = 0; q < quantity; q++) {
      const tid = ticketIdCounter++;
      const code = `SE-PERF-${String(tid).padStart(7, "0")}`;

      // Check-in distribution:
      // - On Event 1: bookings 21..520 (500 tickets) are USED (checked in).
      // - On Event 1: bookings 521..820 (300 tickets) remain CONFIRMED with real signed JWT QR tokens for POST /checkins/verify!
      // - On other events: bookings 1020..30519 (29,500 first tickets) are USED (checked in), giving 500 + 29,500 = 30,000 check-ins!
      let tStatus: (typeof TicketStatus)[keyof typeof TicketStatus] =
        bRow.status === BookingStatus.CONFIRMED ? TicketStatus.CONFIRMED : TicketStatus.CANCELLED;

      if (b >= 21 && b <= 520 && q === 0) {
        tStatus = TicketStatus.USED;
        checkinBatch.push({
          id: checkinIdCounter++,
          ticketId: tid,
          eventId: bRow.eventId,
          checkedInBy: 2,
          gateNumber: "GATE-A",
        });
        eventCheckinCounts[bRow.eventId]!++;
      } else if (b >= 1020 && b <= 30519 && q === 0) {
        tStatus = TicketStatus.USED;
        checkinBatch.push({
          id: checkinIdCounter++,
          ticketId: tid,
          eventId: bRow.eventId,
          checkedInBy: 2,
          gateNumber: "GATE-B",
        });
        eventCheckinCounts[bRow.eventId]!++;
      }

      // Sign real JWT QR tokens for perf_attendee (b <= 20) and for Event 1 tickets (b <= 1019)
      const token =
        b <= 1019
          ? signQrToken({ tid, eid: bRow.eventId, code })
          : `perf_qr_token_${tid}_${bRow.eventId}_${code}`;

      ticketBatch.push({
        id: tid,
        bookingId: b,
        ticketTypeId: ttId,
        ticketCode: code,
        status: tStatus,
      });

      qrBatch.push({
        id: tid,
        ticketId: tid,
        token,
      });

      if (ticketBatch.length >= 1000) {
        await prisma.ticket.createMany({ data: ticketBatch });
        await prisma.qrTicket.createMany({ data: qrBatch });
        ticketBatch.length = 0;
        qrBatch.length = 0;
      }
    }
  }

  if (ticketBatch.length > 0) {
    await prisma.ticket.createMany({ data: ticketBatch });
    await prisma.qrTicket.createMany({ data: qrBatch });
  }
  await chunkedInsert(checkinBatch, 1000, (c) => prisma.checkin.createMany({ data: c }));

  // 7. Seed 2,000 RFQs, 6,000 Quotations, 1,000 Contracts & 1,000 Service Orders
  console.log(
    "[7/12] Seeding 2,000 RFQs, 6,000 Quotations, 1,000 Contracts & 1,000 Service Orders..."
  );
  const rfqRows = [];
  const quoteRows = [];
  const contractRows = [];
  const orderRows = [];

  let quoteIdCounter = 1;
  let contractIdCounter = 1;

  for (let r = 1; r <= 2000; r++) {
    const isAwarded = r <= 1000;
    const organizerId = r <= 100 ? 2 : 3 + (r % 99);
    const eventId = r <= 100 ? (r % 50) + 1 : 51 + (r % 1750);
    const serviceId = ((r - 1) % 18) + 1;

    rfqRows.push({
      id: r,
      organizerId,
      eventId,
      serviceId,
      title: `Event Logistics RFQ #${r}`,
      requirementsText: `Full technical and hospitality setup required for event #${eventId}`,
      estimatedBudget: 25000,
      executionDate: new Date(now.getTime() + 14 * 86400_000),
      quotationDeadline: new Date(now.getTime() + 7 * 86400_000),
      status: isAwarded ? RfqStatus.AWARDED : RfqStatus.OPEN,
    });

    // 3 quotations per RFQ = 6,000 quotations
    for (let q = 0; q < 3; q++) {
      const qId = quoteIdCounter++;
      // Ensure perf_vendor (102) owns quotations on first 200 RFQs
      const companyId = r <= 200 && q === 0 ? 102 : 103 + ((r * 3 + q) % 499);
      const qStatus = isAwarded
        ? q === 0
          ? QuotationStatus.ACCEPTED
          : QuotationStatus.REJECTED
        : QuotationStatus.PENDING;

      quoteRows.push({
        id: qId,
        requestId: r,
        companyId,
        proposedPrice: 18000 + q * 2500,
        scopeOfWork: `Comprehensive delivery package for RFQ #${r}`,
        deliveryDays: 3,
        status: qStatus,
      });

      if (isAwarded && q === 0) {
        const cId = contractIdCounter++;
        const isCompleted = cId <= 500;
        contractRows.push({
          id: cId,
          quotationId: qId,
          termsText: `Standard contract terms for quotation #${qId}`,
          status: isCompleted ? ContractStatus.FULFILLED : ContractStatus.ACTIVE,
        });
        orderRows.push({
          id: cId,
          contractId: cId,
          orderNumber: `SO-PERF-${String(cId).padStart(6, "0")}`,
          status: isCompleted ? ServiceOrderStatus.COMPLETED : ServiceOrderStatus.IN_PROGRESS,
          completionDate: isCompleted ? now : null,
        });
      }
    }
  }

  await chunkedInsert(rfqRows, 1000, (c) => prisma.serviceRequest.createMany({ data: c }));
  await chunkedInsert(quoteRows, 1000, (c) => prisma.quotation.createMany({ data: c }));
  await chunkedInsert(contractRows, 1000, (c) => prisma.contract.createMany({ data: c }));
  await chunkedInsert(orderRows, 1000, (c) => prisma.serviceOrder.createMany({ data: c }));

  // 8. Seed 10,000 Reviews
  console.log("[8/12] Seeding 10,000 Reviews...");
  const reviewRows = [];
  // 50 reviews on Event 1
  for (let i = 1; i <= 50; i++) {
    reviewRows.push({
      id: i,
      authorId: 602 + i,
      eventId: 1,
      companyId: null,
      serviceOrderId: null,
      ratingOverall: 4 + (i % 2),
      qualityScore: 5,
      communicationScore: 4,
      valueScore: 5,
      comment: `Great workshop experience at Event 1 (review #${i})!`,
      createdAt: new Date(now.getTime() - i * 60_000),
      updatedAt: new Date(now.getTime() - i * 60_000),
    });
  }
  // 50 vendor reviews on completed service orders 1..50 (including perf_vendor 102)
  for (let i = 1; i <= 50; i++) {
    reviewRows.push({
      id: 50 + i,
      authorId: 2,
      eventId: null,
      companyId: 102,
      serviceOrderId: i,
      ratingOverall: 5,
      qualityScore: 5,
      communicationScore: 5,
      valueScore: 4,
      comment: `Excellent vendor execution on order #${i}!`,
      createdAt: new Date(now.getTime() - i * 60_000),
      updatedAt: new Date(now.getTime() - i * 60_000),
    });
  }
  // 9,900 event reviews across events 2..1000 (10 reviews per event for events 2..991)
  let revId = 101;
  for (let e = 2; e <= 991; e++) {
    for (let k = 1; k <= 10; k++) {
      reviewRows.push({
        id: revId,
        authorId: 700 + k * 10 + (e % 100),
        eventId: e,
        companyId: null,
        serviceOrderId: null,
        ratingOverall: 3 + ((revId + k) % 3),
        qualityScore: 4,
        communicationScore: 4,
        valueScore: 4,
        comment: `Solid event #${e} review #${k}.`,
        createdAt: new Date(now.getTime() - revId * 1000),
        updatedAt: new Date(now.getTime() - revId * 1000),
      });
      revId++;
    }
  }
  await chunkedInsert(reviewRows, 1000, (c) => prisma.review.createMany({ data: c }));

  // 9. Seed 40,000 Favorites
  console.log("[9/12] Seeding 40,000 Favorites...");
  const favoriteRows: Array<{ customerId: number; eventId: number; createdAt: Date }> = [];
  // 50 favorites for perf_attendee (602) on Events 1..50
  for (let e = 1; e <= 50; e++) {
    favoriteRows.push({
      customerId: 602,
      eventId: e,
      createdAt: new Date(now.getTime() - e * 60_000),
    });
  }
  // 39,950 favorites across attendees 603..8602 (5 favorites each for 7,990 attendees)
  for (let a = 0; a < 7990; a++) {
    const custId = 603 + a;
    for (let f = 0; f < 5; f++) {
      const evId = ((a * 5 + f) % 3000) + 1;
      favoriteRows.push({
        customerId: custId,
        eventId: evId,
        createdAt: new Date(now.getTime() - (a + f) * 1000),
      });
    }
  }
  await chunkedInsert(favoriteRows, 2000, (c) => prisma.favorite.createMany({ data: c }));

  // 10. Seed 200,000 Notifications
  console.log("[10/12] Seeding 200,000 Notifications...");
  const notifBatch: Array<{
    userId: number;
    type: string;
    title: string;
    message: string;
    isRead: boolean;
    readAt: Date | null;
    createdAt: Date;
  }> = [];

  // 500 notifications for perf_attendee (602)
  for (let n = 1; n <= 500; n++) {
    const isRead = n > 250;
    const cAt = new Date(now.getTime() - n * 60_000);
    notifBatch.push({
      userId: 602,
      type: "BOOKING_CONFIRMED",
      title: `Booking Update #${n}`,
      message: `Your ticket booking #${n} is confirmed.`,
      isRead,
      readAt: isRead ? cAt : null,
      createdAt: cAt,
    });
  }

  // 199,500 notifications distributed across users 1..20000
  for (let n = 1; n <= 199500; n++) {
    const uId = (n % 20000) + 1 === 602 ? 603 : (n % 20000) + 1;
    const isRead = n % 2 === 0;
    const cAt = new Date(now.getTime() - (n % 10000) * 1000);
    notifBatch.push({
      userId: uId,
      type: "BOOKING_CONFIRMED",
      title: `Notification #${n}`,
      message: `System notification message #${n}.`,
      isRead,
      readAt: isRead ? cAt : null,
      createdAt: cAt,
    });

    if (notifBatch.length >= 1000) {
      await prisma.notification.createMany({ data: notifBatch });
      notifBatch.length = 0;
    }
  }
  if (notifBatch.length > 0) {
    await prisma.notification.createMany({ data: notifBatch });
  }

  // 11. Seed 5,000 EventAnalytics rows
  console.log("[11/12] Seeding 5,000 EventAnalytics rows...");
  const analyticsRows = [];
  for (let e = 1; e <= 5000; e++) {
    analyticsRows.push({
      eventId: e,
      viewsCount: 500 + Math.floor(rand() * 2000),
      bookingsCount: eventBookingCounts[e]!,
      checkedInCount: eventCheckinCounts[e]!,
      revenue: eventRevenues[e]!,
    });
  }
  await chunkedInsert(analyticsRows, 1000, (c) => prisma.eventAnalytics.createMany({ data: c }));

  // 12. Print row counts per table
  console.log("\n[12/12] Verifying row counts in smartevent_perf:");
  const counts = {
    users: await prisma.user.count(),
    organizers: await prisma.organizer.count(),
    customers: await prisma.customer.count(),
    execution_companies: await prisma.executionCompany.count(),
    company_services: await prisma.companyService.count(),
    events: await prisma.event.count(),
    ticket_types: await prisma.ticketType.count(),
    bookings: await prisma.booking.count(),
    booking_items: await prisma.bookingItem.count(),
    payments: await prisma.payment.count(),
    tickets: await prisma.ticket.count(),
    qr_tickets: await prisma.qrTicket.count(),
    checkins: await prisma.checkin.count(),
    service_requests: await prisma.serviceRequest.count(),
    quotations: await prisma.quotation.count(),
    contracts: await prisma.contract.count(),
    service_orders: await prisma.serviceOrder.count(),
    reviews: await prisma.review.count(),
    favorites: await prisma.favorite.count(),
    notifications: await prisma.notification.count(),
    event_analytics: await prisma.eventAnalytics.count(),
  };

  console.table(counts);
  console.log(`✅ perf:seed completed in ${((Date.now() - startTime) / 1000).toFixed(1)}s`);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error("❌ Fatal error in perf:seed:", err);
  process.exit(1);
});
