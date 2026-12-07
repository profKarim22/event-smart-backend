process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || "1000";

import type { Server } from "node:http";
import { closeHttpServer, flushAndSetExitCode } from "./lib/exit.js";
import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { getMailer, setMailer } from "../src/lib/mailer.js";

let server: Server | null = null;
let baseUrl = "http://localhost:4000/api/v1";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    failed++;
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
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }
  return { status: res.status, headers: res.headers, body };
}

async function ensureServerRunning() {
  if (process.env.TEST_API_URL) {
    baseUrl = process.env.TEST_API_URL;
    return;
  }

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server?.address();
      if (addr && typeof addr === "object") {
        baseUrl = `http://localhost:${addr.port}/api/v1`;
      }
      resolve();
    });
  });
}

async function run() {
  await ensureServerRunning();
  console.log("==================================================");
  console.log("Admin User Management & Suspension Verification");
  console.log(`Testing against: ${baseUrl}`);
  console.log("==================================================\n");

  const ts = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  // 1. Admin Login
  const adminEmail = process.env.ADMIN_EMAIL || "admin@smartevent.com";
  const adminPassword = process.env.ADMIN_PASSWORD || "Admin1234!";
  const adminLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  });
  assert(adminLogin.status === 200, "Admin login successful");
  const adminToken = adminLogin.body.data.accessToken;
  const adminUser = adminLogin.body.data.user;

  // 2. Setup a target user to suspend
  const targetEmail = `susp_target_${ts}@test.com`;
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: targetEmail,
      password: "Password123!",
      name: "Suspension Target User",
      role: "ATTENDEE",
    }),
  });
  const targetUserDb = await prisma.user.findUnique({ where: { email: targetEmail } });
  await prisma.user.update({
    where: { id: targetUserDb!.id },
    data: { status: "ACTIVE", emailVerifiedAt: new Date() },
  });

  const targetLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: targetEmail, password: "Password123!" }),
  });
  assert(targetLogin.status === 200, "Target attendee logged in successfully");
  const targetAccessToken = targetLogin.body.data.accessToken;
  const targetRefreshToken = targetLogin.body.data.refreshToken;
  const targetUserId = targetLogin.body.data.user.id;

  // 3. Non-admin gets 403 on admin users endpoints
  const nonAdminList = await request("/admin/users", {
    headers: { Authorization: `Bearer ${targetAccessToken}` },
  });
  assert(nonAdminList.status === 403, "Non-admin gets 403 on GET /admin/users");

  const nonAdminPatch = await request(`/admin/users/${targetUserId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${targetAccessToken}` },
    body: JSON.stringify({ status: "SUSPENDED" }),
  });
  assert(nonAdminPatch.status === 403, "Non-admin gets 403 on PATCH /admin/users/:id/status");

  // 4. Admin cannot suspend self
  const suspendSelf = await request(`/admin/users/${adminUser.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status: "SUSPENDED" }),
  });
  assert(suspendSelf.status === 409, "Admin cannot suspend self (409 CANNOT_MODIFY_SELF)");

  // 5. Admin cannot suspend another admin
  const adminRole = await prisma.role.findUnique({ where: { name: "ADMIN" } });
  const secondAdminUser = await prisma.user.create({
    data: {
      email: `second_admin_${ts}@test.com`,
      passwordHash: "dummy",
      name: "Second Admin Account",
      roleId: adminRole!.id,
      status: "ACTIVE",
    },
  });
  const suspendAdmin = await request(`/admin/users/${secondAdminUser.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status: "SUSPENDED" }),
  });
  assert(
    suspendAdmin.status === 409,
    "Admin cannot suspend another ADMIN account (409 CANNOT_SUSPEND_ADMIN)"
  );

  // 6. Admin suspends target user
  const suspendTarget = await request(`/admin/users/${targetUserId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status: "SUSPENDED", reason: "Policy breach" }),
  });
  assert(suspendTarget.status === 200, "Admin suspends target user successfully (Status 200)");
  assert(suspendTarget.body.data.status === "SUSPENDED", "User status updated to SUSPENDED");

  // 7. Already-issued access token is rejected with 403 on next request
  const meAfterSusp = await request("/users/me", {
    headers: { Authorization: `Bearer ${targetAccessToken}` },
  });
  assert(
    meAfterSusp.status === 403,
    "Held access token stops working on next request (403 ACCOUNT_SUSPENDED)"
  );

  // 8. Suspended user cannot log in (403 ACCOUNT_SUSPENDED)
  const loginSusp = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: targetEmail, password: "Password123!" }),
  });
  assert(loginSusp.status === 403, "Suspended user cannot log in (403 ACCOUNT_SUSPENDED)");

  // 9. Old refresh token is rejected
  const refreshSusp = await request("/auth/refresh", {
    method: "POST",
    body: JSON.stringify({ refreshToken: targetRefreshToken }),
  });
  assert(
    refreshSusp.status === 401 || refreshSusp.status === 403,
    "Refresh with old refresh token fails (401/403)"
  );

  // 10. Reactivation restores login
  const reactivateRes = await request(`/admin/users/${targetUserId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status: "ACTIVE" }),
  });
  assert(reactivateRes.status === 200, "Admin reactivates user (Status 200)");
  assert(reactivateRes.body.data.status === "ACTIVE", "User status restored to ACTIVE");

  const loginAfterReactivate = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: targetEmail, password: "Password123!" }),
  });
  assert(
    loginAfterReactivate.status === 200,
    "Reactivation restores login successfully (Status 200)"
  );

  // 11. Admin users list: pagination, role filter, search query
  const adminUsersList = await request("/admin/users?page=1&limit=5", {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(adminUsersList.status === 200, "GET /admin/users returns 200");
  assert(adminUsersList.body.data.meta.page === 1, "Pagination meta page is 1");
  assert(adminUsersList.body.data.meta.limit === 5, "Pagination meta limit is 5");
  assert(
    typeof adminUsersList.body.data.meta.total === "number",
    "Pagination meta total is a number"
  );
  assert(!adminUsersList.body.data.items[0].passwordHash, "Password hash is NEVER returned");

  const filterVendorRole = await request("/admin/users?role=VENDOR", {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(filterVendorRole.status === 200, "Filter by role returns 200");
  assert(
    filterVendorRole.body.data.items.every((u: any) => u.role.name === "VENDOR"),
    "All items match role VENDOR"
  );

  const searchQ = await request(`/admin/users?q=${encodeURIComponent(targetEmail)}`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(searchQ.status === 200, "Search by q returns 200");
  assert(
    searchQ.body.data.items.some((u: any) => u.email === targetEmail),
    "Search q matched target email"
  );

  // --- Admin Creates Users (POST /admin/users — Item 5) ---
  console.log("\n--- Admin Creates Users (POST /admin/users — Item 5) ---");
  const anonCreate = await request("/admin/users", {
    method: "POST",
    body: JSON.stringify({ name: "Anon", email: `anon_${Date.now()}@test.com`, role: "ATTENDEE" }),
  });
  assert(anonCreate.status === 401, "Anonymous POST /admin/users returns 401");

  const nonAdminCreate = await request("/admin/users", {
    method: "POST",
    headers: { Authorization: `Bearer ${targetAccessToken}` },
    body: JSON.stringify({
      name: "NonAdmin",
      email: `na_${Date.now()}@test.com`,
      role: "ATTENDEE",
    }),
  });
  assert(nonAdminCreate.status === 403, "Non-admin POST /admin/users returns 403");

  const weakPwCreate = await request("/admin/users", {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      name: "Weak",
      email: `weak_${Date.now()}@test.com`,
      role: "ATTENDEE",
      password: "123",
    }),
  });
  assert(weakPwCreate.status === 400, "POST /admin/users with weak password returns 400");

  const savedMailer = getMailer();
  const capturedResetTokens: Array<{ to: string; token: string }> = [];
  setMailer({
    async sendEmail() {},
    async sendVerificationEmail() {},
    async sendPasswordResetEmail(to, _name, token) {
      capturedResetTokens.push({ to, token });
    },
  });

  try {
    const ts5 = Date.now();
    // 1. ATTENDEE with explicit password
    const explicitPw = "StrongPass987!";
    const attCreated = await request("/admin/users", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        name: "Created Attendee",
        email: `ADMIN.ATT.${ts5}@TEST.COM`,
        phone: "+201001112233",
        role: "ATTENDEE",
        password: explicitPw,
      }),
    });
    assert(
      attCreated.status === 201 &&
        attCreated.body.data.email === `admin.att.${ts5}@test.com` &&
        attCreated.body.data.status === "ACTIVE" &&
        Boolean(attCreated.body.data.emailVerifiedAt) &&
        attCreated.body.data.role.name === "ATTENDEE" &&
        attCreated.body.data.customer !== null &&
        !JSON.stringify(attCreated.body).includes(explicitPw) &&
        !attCreated.body.data.passwordHash,
      "POST /admin/users creates ACTIVE ATTENDEE with lowercase email, Customer profile, and never returns password"
    );

    // Duplicate email -> 409 EMAIL_ALREADY_EXISTS
    const dupEmail = await request("/admin/users", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        name: "Dup Attendee",
        email: `admin.att.${ts5}@test.com`,
        role: "ATTENDEE",
      }),
    });
    assert(
      dupEmail.status === 409 && dupEmail.body.error?.code === "EMAIL_ALREADY_EXISTS",
      "Duplicate email on POST /admin/users returns 409 EMAIL_ALREADY_EXISTS"
    );

    // 2. ORGANIZER without password -> 48h set-password link works once and expires
    const orgCreated = await request("/admin/users", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        name: "Created Organizer",
        email: `admin.org.${ts5}@test.com`,
        role: "ORGANIZER",
      }),
    });
    const sentOrgReset = capturedResetTokens.find((x) => x.to === `admin.org.${ts5}@test.com`);
    const dbResetRow = await prisma.passwordResetToken.findFirst({
      where: { userId: orgCreated.body.data.id },
      orderBy: { createdAt: "desc" },
    });
    const ttlHours = dbResetRow
      ? (dbResetRow.expiresAt.getTime() - dbResetRow.createdAt.getTime()) / 3_600_000
      : 0;
    assert(
      orgCreated.status === 201 &&
        orgCreated.body.data.organizer?.organizationName === "Created Organizer" &&
        Boolean(sentOrgReset?.token) &&
        ttlHours >= 47.5 &&
        ttlHours <= 48.5,
      "POST /admin/users creates ORGANIZER without password and emails 48h set-password link"
    );

    // Use set-password link once -> succeeds, second use -> fails, then user logs in
    const chosenPw = "ChosenOrgPass99!";
    const setPw1 = await request("/auth/reset-password", {
      method: "POST",
      body: JSON.stringify({ token: sentOrgReset!.token, newPassword: chosenPw }),
    });
    const setPw2 = await request("/auth/reset-password", {
      method: "POST",
      body: JSON.stringify({ token: sentOrgReset!.token, newPassword: "AnotherPass99!" }),
    });
    const loginOrg = await request("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: `admin.org.${ts5}@test.com`, password: chosenPw }),
    });
    assert(
      setPw1.status === 200 && setPw2.status === 400 && loginOrg.status === 200,
      "Set-password link works once (200), rejects reuse (400), and allows login with chosen password (200)"
    );

    // 3. VENDOR -> ExecutionCompany with PENDING KYC
    const venCreated = await request("/admin/users", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        name: "Created Vendor Co",
        email: `admin.ven.${ts5}@test.com`,
        role: "VENDOR",
        password: "VendorPass123!",
      }),
    });
    assert(
      venCreated.status === 201 &&
        venCreated.body.data.executionCompany?.verificationStatus === "PENDING",
      "POST /admin/users creates VENDOR with ExecutionCompany KYC status PENDING"
    );

    // 4. ADMIN -> notifies other active admins (not actor)
    const otherAdminNotifsBefore = await prisma.notification.count({
      where: { userId: secondAdminUser.id, type: "ADMIN_CREATED" },
    });
    const admCreated = await request("/admin/users", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        name: "Created Admin",
        email: `admin.adm.${ts5}@test.com`,
        role: "ADMIN",
        password: "AdminNewPass123!",
      }),
    });
    const otherAdminNotifsAfter = await prisma.notification.count({
      where: { userId: secondAdminUser.id, type: "ADMIN_CREATED" },
    });
    assert(
      admCreated.status === 201 &&
        admCreated.body.data.role.name === "ADMIN" &&
        otherAdminNotifsAfter === otherAdminNotifsBefore + 1,
      "POST /admin/users creates ADMIN and notifies other active admins"
    );

    // 5. Throwing mailer does not fail 201
    setMailer({
      async sendEmail() {
        throw new Error("Simulated mailer outage");
      },
      async sendVerificationEmail() {},
      async sendPasswordResetEmail() {
        throw new Error("Simulated reset mailer outage");
      },
    });
    const mailFailCreate = await request("/admin/users", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        name: "Mailer Resilient User",
        email: `admin.mailfail.${ts5}@test.com`,
        role: "ATTENDEE",
      }),
    });
    assert(mailFailCreate.status === 201, "Throwing mailer does not fail POST /admin/users (201)");
  } finally {
    setMailer(savedMailer);
  }

  console.log(`\n==================================================`);
  console.log(`Verification Complete: ${passed} Passed, ${failed} Failed`);
  console.log(`==================================================\n`);

  await closeHttpServer(server);
  await prisma.$disconnect();
  await flushAndSetExitCode(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error("❌ Verification Suite Failed with unhandled error:", err);
  await closeHttpServer(server);
  await prisma.$disconnect();
  await flushAndSetExitCode(1);
});
