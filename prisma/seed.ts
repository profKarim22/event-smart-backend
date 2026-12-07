/**
 * SmartEvent seed: roles, permissions and role→permission mappings.
 *
 * Idempotent: every write is an upsert keyed on a unique column (role name, permission slug,
 * role_permission composite PK), so running it repeatedly never creates duplicates.
 * It is additive: it never deletes permissions or mappings that exist in the DB but not here.
 *
 * Run with: npm run db:seed   (alias for `prisma db seed`, configured in prisma7.config.ts)
 */
import { prisma } from "../src/lib/prisma.js";
import { RoleName } from "../src/generated/prisma/client.js";
import { hashPassword } from "../src/common/security.js";
import { env, validateProductionAdminPassword } from "../src/config/env.js";

type PermissionDef = { slug: string; module: string; description: string };

// ---------------------------------------------------------------------------
// Permission catalogue, grouped by module
// ---------------------------------------------------------------------------
const PERMISSIONS: PermissionDef[] = [
  // auth
  {
    module: "auth",
    slug: "auth.sessions.manage",
    description: "View and revoke own login sessions",
  },
  { module: "auth", slug: "auth.password.change", description: "Change own password" },

  // users
  { module: "users", slug: "users.profile.read", description: "View own profile" },
  { module: "users", slug: "users.profile.update", description: "Update own profile" },

  // events
  { module: "events", slug: "events.view", description: "Browse and view published events" },
  { module: "events", slug: "events.create", description: "Create events" },
  { module: "events", slug: "events.update", description: "Update own events" },
  { module: "events", slug: "events.delete", description: "Delete or cancel own events" },
  { module: "events", slug: "events.submit", description: "Submit own event for admin approval" },
  {
    module: "events",
    slug: "events.analytics.view",
    description: "View sales and attendance analytics for own events",
  },
  { module: "events", slug: "events.approve", description: "Approve or reject submitted events" },

  // bookings (incl. tickets)
  { module: "bookings", slug: "bookings.create", description: "Book tickets for an event" },
  { module: "bookings", slug: "bookings.view_own", description: "View own bookings" },
  { module: "bookings", slug: "bookings.cancel_own", description: "Cancel own bookings" },
  {
    module: "bookings",
    slug: "bookings.tickets.view",
    description: "View and download own tickets",
  },
  {
    module: "bookings",
    slug: "bookings.view_event",
    description: "View bookings and attendee list for own events",
  },

  // checkins
  {
    module: "checkins",
    slug: "checkins.verify",
    description: "Scan and verify tickets at the venue",
  },
  {
    module: "checkins",
    slug: "checkins.view",
    description: "View check-in statistics for own events",
  },

  // marketplace (RFQs, quotations, catalog, orders, vendor KYC)
  {
    module: "marketplace",
    slug: "rfq.create",
    description: "Create requests for quotation (RFQs)",
  },
  { module: "marketplace", slug: "rfq.view_own", description: "View and manage own RFQs" },
  { module: "marketplace", slug: "rfq.view_open", description: "Browse open RFQs from organizers" },
  { module: "marketplace", slug: "quotations.submit", description: "Submit quotations on RFQs" },
  {
    module: "marketplace",
    slug: "quotations.view_own",
    description: "View own submitted quotations",
  },
  {
    module: "marketplace",
    slug: "quotations.view_received",
    description: "View quotations received on own RFQs",
  },
  {
    module: "marketplace",
    slug: "quotations.accept",
    description: "Accept or reject quotations on own RFQs",
  },
  { module: "marketplace", slug: "catalog.view", description: "Browse vendor service catalogs" },
  { module: "marketplace", slug: "catalog.manage", description: "Manage own service catalog" },
  { module: "marketplace", slug: "orders.create", description: "Place orders with vendors" },
  { module: "marketplace", slug: "orders.view_own", description: "View own marketplace orders" },
  { module: "marketplace", slug: "orders.manage", description: "Update status of orders received" },
  {
    module: "marketplace",
    slug: "kyc.submit",
    description: "Submit company verification (KYC) documents",
  },

  // reviews
  {
    module: "reviews",
    slug: "reviews.create",
    description: "Write reviews for attended events or used vendors",
  },
  { module: "reviews", slug: "reviews.update_own", description: "Edit or delete own reviews" },
  {
    module: "reviews",
    slug: "reviews.reply",
    description: "Reply to reviews about own events or services",
  },
  { module: "reviews", slug: "reviews.moderate", description: "Hide or remove reviews" },

  // admin
  {
    module: "admin",
    slug: "admin.dashboard.view",
    description: "View the admin dashboard and platform stats",
  },
  {
    module: "admin",
    slug: "admin.users.manage",
    description: "View, suspend and reactivate user accounts",
  },
  {
    module: "admin",
    slug: "admin.kyc.review",
    description: "Approve, reject or request revision of vendor KYC",
  },
  {
    module: "admin",
    slug: "admin.roles.manage",
    description: "Manage roles and permission assignments",
  },
  { module: "admin", slug: "admin.reports.view", description: "View and export platform reports" },
];

// ---------------------------------------------------------------------------
// Role → permission mapping
// ---------------------------------------------------------------------------
const COMMON = [
  "auth.sessions.manage",
  "auth.password.change",
  "users.profile.read",
  "users.profile.update",
];

const ROLE_PERMISSIONS: Record<RoleName, string[]> = {
  ATTENDEE: [
    ...COMMON,
    "events.view",
    "bookings.create",
    "bookings.view_own",
    "bookings.cancel_own",
    "bookings.tickets.view",
    "reviews.create",
    "reviews.update_own",
  ],
  ORGANIZER: [
    ...COMMON,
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
  VENDOR: [
    ...COMMON,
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
  // Admin gets every permission in the catalogue.
  ADMIN: PERMISSIONS.map((p) => p.slug),
};

// ---------------------------------------------------------------------------

function assertMappingIsValid() {
  const known = new Set(PERMISSIONS.map((p) => p.slug));
  if (known.size !== PERMISSIONS.length)
    throw new Error("Duplicate permission slug in PERMISSIONS");
  for (const [role, slugs] of Object.entries(ROLE_PERMISSIONS)) {
    for (const slug of slugs) {
      if (!known.has(slug)) throw new Error(`Role ${role} references unknown permission "${slug}"`);
    }
  }
}

async function main() {
  assertMappingIsValid();
  validateProductionAdminPassword(env.NODE_ENV, env.ADMIN_PASSWORD);

  const [rolesBefore, permsBefore, linksBefore] = await Promise.all([
    prisma.role.count(),
    prisma.permission.count(),
    prisma.rolePermission.count(),
  ]);

  // 1. Roles
  const roles = new Map<RoleName, number>();
  for (const name of Object.values(RoleName)) {
    const role = await prisma.role.upsert({ where: { name }, update: {}, create: { name } });
    roles.set(name, role.id);
  }

  // 2. Permissions (module/description are kept in sync with this file)
  const permissions = new Map<string, number>();
  for (const p of PERMISSIONS) {
    const perm = await prisma.permission.upsert({
      where: { slug: p.slug },
      update: { module: p.module, description: p.description },
      create: p,
    });
    permissions.set(p.slug, perm.id);
  }

  // 3. Role ↔ permission links
  for (const [roleName, slugs] of Object.entries(ROLE_PERMISSIONS) as [RoleName, string[]][]) {
    const roleId = roles.get(roleName)!;
    for (const slug of slugs) {
      const permissionId = permissions.get(slug)!;
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId, permissionId } },
        update: {},
        create: { roleId, permissionId },
      });
    }
  }

  // 4. Admin user (idempotent upsert)
  validateProductionAdminPassword(env.NODE_ENV, env.ADMIN_PASSWORD);
  if (env.ADMIN_EMAIL && env.ADMIN_PASSWORD) {
    const adminRoleId = roles.get(RoleName.ADMIN)!;
    const passwordHash = await hashPassword(env.ADMIN_PASSWORD);
    const adminUser = await prisma.user.upsert({
      where: { email: env.ADMIN_EMAIL.toLowerCase() },
      update: {
        roleId: adminRoleId,
        status: "ACTIVE",
        passwordHash,
      },
      create: {
        email: env.ADMIN_EMAIL.toLowerCase(),
        passwordHash,
        name: "System Administrator",
        roleId: adminRoleId,
        status: "ACTIVE",
        emailVerifiedAt: new Date(),
      },
    });
    console.log(
      `   admin user:       upserted "${adminUser.email}" (ID: ${adminUser.id}, role: ADMIN)`
    );
  } else {
    console.log("   admin user:       SKIPPED (ADMIN_EMAIL or ADMIN_PASSWORD not set in env)");
  }

  // 5. Event Categories (Domain 2)
  const CATEGORIES = [
    { name: "Conference", slug: "conference", icon: "mic" },
    { name: "Workshop", slug: "workshop", icon: "wrench" },
    { name: "Concert", slug: "concert", icon: "music" },
    { name: "Sports", slug: "sports", icon: "trophy" },
    { name: "Exhibition", slug: "exhibition", icon: "building" },
    { name: "Networking", slug: "networking", icon: "users" },
    { name: "Festival", slug: "festival", icon: "sparkles" },
    { name: "Webinar", slug: "webinar", icon: "video" },
  ];

  for (const cat of CATEGORIES) {
    await prisma.eventCategory.upsert({
      where: { slug: cat.slug },
      update: { name: cat.name, icon: cat.icon },
      create: cat,
    });
  }

  // 6. Sample Venues across Egypt (Domain 2)
  const VENUES = [
    {
      name: "Cairo International Convention Centre",
      address: "El-Nasr Rd, Al Estad, Nasr City",
      city: "Cairo",
      latitude: 30.0531,
      longitude: 31.3175,
      capacity: 5000,
    },
    {
      name: "The GrEEK Campus Downtown",
      address: "28 Falaki St, Bab El Louk",
      city: "Cairo",
      latitude: 30.0435,
      longitude: 31.2401,
      capacity: 1200,
    },
    {
      name: "Giza Pyramids Plateau Arena",
      address: "Al Haram, Nazlet El-Semman",
      city: "Giza",
      latitude: 29.9792,
      longitude: 31.1342,
      capacity: 3000,
    },
    {
      name: "Bibliotheca Alexandrina Conference Center",
      address: "Chatby",
      city: "Alexandria",
      latitude: 31.2089,
      longitude: 29.9092,
      capacity: 1800,
    },
    {
      name: "Tunis Village Cultural Centre",
      address: "Tunis Village, Lake Qarun",
      city: "Fayoum",
      latitude: 29.4167,
      longitude: 30.4833,
      capacity: 400,
    },
  ];

  for (const v of VENUES) {
    const existing = await prisma.venue.findFirst({
      where: { name: v.name, city: v.city },
    });
    if (existing) {
      await prisma.venue.update({
        where: { id: existing.id },
        data: v,
      });
    } else {
      await prisma.venue.create({
        data: v,
      });
    }
  }

  // 6. Service Categories & Services (Marketplace Logistics Taxonomy)
  const SERVICE_TAXONOMY = [
    {
      name: "Catering",
      icon: "utensils",
      services: [
        { name: "Coffee Break & Beverages", description: "Hot & cold drinks, pastries, snacks" },
        { name: "Buffet Catering", description: "Full open buffet for lunch or dinner" },
        { name: "Boxed Meals", description: "Individual boxed gourmet lunches for attendees" },
        {
          name: "VIP Dining & Hospitality",
          description: "Fine dining service for VIPs and speakers",
        },
      ],
    },
    {
      name: "Audio & Lighting",
      icon: "speaker",
      services: [
        {
          name: "PA & Sound Systems",
          description: "High quality speakers, wireless microphones, mixers",
        },
        {
          name: "Stage & Ambient Lighting",
          description: "Spotlights, LED bars, ambient mood lighting",
        },
        {
          name: "Simultaneous Interpretation Systems",
          description: "Headsets and interpretation booths",
        },
        {
          name: "Audio Engineering & Mixing",
          description: "On-site sound technician and live mixing",
        },
      ],
    },
    {
      name: "Staging & Decor",
      icon: "sparkles",
      services: [
        { name: "Main Stage Construction", description: "Modular stages, podiums, backdrops" },
        {
          name: "Floral & Booth Decoration",
          description: "Flower arrangements, thematic booth styling",
        },
        {
          name: "Branded Signage & Wayfinding",
          description: "Roll-ups, banners, floor graphics, entrance arches",
        },
        {
          name: "Lounge & VIP Furniture Rental",
          description: "Sofas, bar stools, cocktail tables",
        },
      ],
    },
    {
      name: "Security & Crowd Control",
      icon: "shield",
      services: [
        {
          name: "Event Security Personnel",
          description: "Licensed security guards for access control and perimeter",
        },
        { name: "Crowd Control Barriers", description: "Mojo barriers, stanchions, velvet ropes" },
        {
          name: "Emergency & First Aid Team",
          description: "Paramedics and on-site first aid station",
        },
      ],
    },
    {
      name: "Photography & Video",
      icon: "camera",
      services: [
        {
          name: "Event Photography",
          description: "High-resolution photo coverage with same-day highlights",
        },
        {
          name: "Live Multi-Camera Video Production",
          description: "4K live streaming, multi-cam recording",
        },
        {
          name: "Aftermovie & Highlight Reel",
          description: "Post-event cinematic recap video editing",
        },
        {
          name: "Drone Aerial Filming",
          description: "Licensed drone footage for outdoor event coverage",
        },
      ],
    },
    {
      name: "Transportation & Logistics",
      icon: "truck",
      services: [
        {
          name: "Attendee Shuttle Buses",
          description: "Scheduled passenger transport between stations and venue",
        },
        {
          name: "VIP Executive Car Chauffeur",
          description: "Luxury sedans for speakers and VIP transfers",
        },
        {
          name: "Equipment Freight & Drayage",
          description: "Trucking, loading/unloading, logistics support",
        },
      ],
    },
  ];

  for (const catData of SERVICE_TAXONOMY) {
    let category = await prisma.serviceCategory.findFirst({
      where: { name: catData.name },
    });
    if (category) {
      category = await prisma.serviceCategory.update({
        where: { id: category.id },
        data: { icon: catData.icon },
      });
    } else {
      category = await prisma.serviceCategory.create({
        data: { name: catData.name, icon: catData.icon },
      });
    }

    for (const svc of catData.services) {
      await prisma.service.upsert({
        where: { categoryId_name: { categoryId: category.id, name: svc.name } },
        update: { description: svc.description },
        create: { categoryId: category.id, name: svc.name, description: svc.description },
      });
    }
  }

  const [
    rolesAfter,
    permsAfter,
    linksAfter,
    catsAfter,
    venuesAfter,
    serviceCatsAfter,
    servicesAfter,
  ] = await Promise.all([
    prisma.role.count(),
    prisma.permission.count(),
    prisma.rolePermission.count(),
    prisma.eventCategory.count(),
    prisma.venue.count(),
    prisma.serviceCategory.count(),
    prisma.service.count(),
  ]);

  console.log("🌱 Seed complete");
  console.log(`   roles:              ${rolesAfter} (+${rolesAfter - rolesBefore} new)`);
  console.log(`   permissions:        ${permsAfter} (+${permsAfter - permsBefore} new)`);
  console.log(`   role_permissions:   ${linksAfter} (+${linksAfter - linksBefore} new)`);
  console.log(`   event_categories:   ${catsAfter}`);
  console.log(`   venues:             ${venuesAfter}`);
  console.log(`   service_categories: ${serviceCatsAfter}`);
  console.log(`   services:           ${servicesAfter}`);
  for (const [roleName, slugs] of Object.entries(ROLE_PERMISSIONS)) {
    console.log(`   - ${roleName.padEnd(9)} ${slugs.length} permissions`);
  }
}

try {
  await main();
} catch (err) {
  console.error("❌ Seed failed:", err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
