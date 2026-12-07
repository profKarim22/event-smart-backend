process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || "1000";

import type { Server } from "node:http";
import { closeHttpServer, flushAndSetExitCode } from "./lib/exit.js";
import fs from "node:fs";
import path from "node:path";
import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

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

async function request(reqPath: string, options: RequestInit = {}) {
  const url = `${baseUrl}${reqPath}`;
  const headers: Record<string, string> = { ...((options.headers as any) || {}) };
  if (!(options.body instanceof FormData)) {
    if (!headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
  }

  const res = await fetch(url, {
    ...options,
    headers,
  });

  const contentType = res.headers.get("content-type") || "";
  let body: any;
  if (contentType.includes("application/json")) {
    try {
      body = await res.json();
    } catch {
      body = { raw: "" };
    }
  } else {
    const text = await res.text();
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

// Minimal valid PDF buffer (starts with %PDF-)
const minimalPdfBuffer = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/MediaBox[0 0 3 3]>>endobj\nxref\n0 4\n0000000000 65535 f\n0000000009 00000 n\n0000000052 00000 n\n0000000101 00000 n\ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n147\n%%EOF\n"
);

// Minimal valid 1x1 transparent PNG buffer
const minimalPngBuffer = Buffer.from([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a, // PNG signature
  0x00,
  0x00,
  0x00,
  0x0d,
  0x49,
  0x48,
  0x44,
  0x52, // IHDR
  0x00,
  0x00,
  0x00,
  0x01,
  0x00,
  0x00,
  0x00,
  0x01,
  0x08,
  0x06,
  0x00,
  0x00,
  0x00,
  0x1f,
  0x15,
  0xc4,
  0x89,
  0x00,
  0x00,
  0x00,
  0x0a,
  0x49,
  0x44,
  0x41, // IDAT
  0x54,
  0x78,
  0x9c,
  0x63,
  0x00,
  0x01,
  0x00,
  0x00,
  0x05,
  0x00,
  0x01,
  0x0d,
  0x0a,
  0x2d,
  0xb4,
  0x00,
  0x00,
  0x00,
  0x00,
  0x49,
  0x45,
  0x4e,
  0x44,
  0xae, // IEND
  0x42,
  0x60,
  0x82,
]);

// Fake PDF (plain text file renamed to .pdf)
const fakePdfBuffer = Buffer.from("Hello world, this is just plain text disguised as a PDF file.");

// Oversized buffer (> 5 MB)
const largeBuffer = Buffer.alloc(5 * 1024 * 1024 + 1024, 0x25);

async function run() {
  console.log("🚀 Starting SmartEvent Vendor KYC & Service Catalog Verification Suite...\n");
  await ensureServerRunning();
  console.log(`📡 Testing against: ${baseUrl}\n`);

  const ts = Date.now();

  // 0. Setup: Admin Login
  console.log("--- 0. Admin Login ---");
  const adminEmail = process.env.ADMIN_EMAIL || "admin@smartevent.io";
  const adminPassword = process.env.ADMIN_PASSWORD || "Admin1234!";
  const adminLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  });
  assert(adminLogin.status === 200, "Admin login successful (Status 200)");
  const adminToken = adminLogin.body.data.accessToken;
  const adminUser = adminLogin.body.data.user;

  // Setup: Attendee User for Access Checks
  const attendeeEmail = `att_vendor_test_${ts}@test.com`;
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: attendeeEmail,
      password: "Password123!",
      name: "Attendee For Vendor Check",
      role: "ATTENDEE",
    }),
  });
  const attDb = await prisma.user.findUnique({ where: { email: attendeeEmail } });
  await prisma.user.update({
    where: { id: attDb!.id },
    data: { status: "ACTIVE", emailVerifiedAt: new Date() },
  });
  const attLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: attendeeEmail, password: "Password123!" }),
  });
  const attendeeToken = attLogin.body.data.accessToken;

  // 1. Vendor Registration, Profile & Initial KYC Upload
  console.log("\n--- 1. Vendor Registration, Profile Completion & Initial Upload ---");
  const vendorEmail = `vendor_${ts}@logistics.com`;
  const regVendor = await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: vendorEmail,
      password: "Password123!",
      name: "Alpha Logistics Lead",
      role: "VENDOR",
    }),
  });
  assert(regVendor.status === 201, "Vendor registered successfully (Status 201)");

  const vendorDb = await prisma.user.findUnique({ where: { email: vendorEmail } });
  await prisma.user.update({
    where: { id: vendorDb!.id },
    data: { status: "ACTIVE", emailVerifiedAt: new Date() },
  });

  const vendorLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: vendorEmail, password: "Password123!" }),
  });
  assert(vendorLogin.status === 200, "Vendor logged in successfully (Status 200)");
  const vendorToken = vendorLogin.body.data.accessToken;
  const vendorUserId = vendorLogin.body.data.user.id;

  // Test PATCH /users/me with snake_case fields
  const updateMeRes = await request("/users/me", {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendorToken}` },
    body: JSON.stringify({
      company_name: "Alpha Event Logistics",
      contact_person: "Sarah Jenkins",
      location: "Cairo, Egypt",
      service_areas_json: ["Cairo", "Giza", "Alexandria"],
    }),
  });
  assert(
    updateMeRes.status === 200,
    "PATCH /users/me allows vendor snake_case profile fields (Status 200)"
  );
  assert(
    updateMeRes.body.data.executionCompany.companyName === "Alpha Event Logistics",
    "Company name updated correctly"
  );
  assert(
    updateMeRes.body.data.executionCompany.location === "Cairo, Egypt",
    "Company location updated correctly"
  );

  // Initial KYC upload with both documents
  const validForm = new FormData();
  validForm.append(
    "commercialRegister",
    new Blob([minimalPdfBuffer], { type: "application/pdf" }),
    "commercial_reg.pdf"
  );
  validForm.append("taxCard", new Blob([minimalPngBuffer], { type: "image/png" }), "tax_card.png");

  const kycUploadRes = await request("/companies/kyc", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendorToken}` },
    body: validForm,
  });
  assert(
    kycUploadRes.status === 200,
    "Vendor uploads both KYC documents successfully (Status 200)"
  );
  assert(
    kycUploadRes.body.data.company.verificationStatus === "PENDING",
    "Company verificationStatus is PENDING after upload"
  );

  // 2. Validation & Security: Fake PDF, > 5MB, Missing Files
  console.log("\n--- 2. Upload Security & Magic Bytes Validation ---");

  // Create second vendor to test invalid initial uploads
  const vendor2Email = `vendor2_${ts}@logistics.com`;
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: vendor2Email,
      password: "Password123!",
      name: "Beta Logistics Lead",
      role: "VENDOR",
    }),
  });
  const vendor2Db = await prisma.user.findUnique({ where: { email: vendor2Email } });
  await prisma.user.update({
    where: { id: vendor2Db!.id },
    data: { status: "ACTIVE", emailVerifiedAt: new Date() },
  });
  const vendor2Login = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: vendor2Email, password: "Password123!" }),
  });
  const vendor2Token = vendor2Login.body.data.accessToken;

  // 2a. Fake PDF (text disguised as .pdf) rejected
  const fakePdfForm = new FormData();
  fakePdfForm.append(
    "commercialRegister",
    new Blob([fakePdfBuffer], { type: "application/pdf" }),
    "fake.pdf"
  );
  fakePdfForm.append("taxCard", new Blob([minimalPngBuffer], { type: "image/png" }), "tax.png");

  const fakeRes = await request("/companies/kyc", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor2Token}` },
    body: fakePdfForm,
  });
  assert(
    fakeRes.status === 400 && fakeRes.body.error?.code === "INVALID_FILE_TYPE",
    "Fake PDF with invalid magic bytes rejected with 400 INVALID_FILE_TYPE"
  );

  // 2b. File over 5 MB rejected
  const bigFileForm = new FormData();
  bigFileForm.append(
    "commercialRegister",
    new Blob([largeBuffer], { type: "application/pdf" }),
    "huge.pdf"
  );
  bigFileForm.append("taxCard", new Blob([minimalPngBuffer], { type: "image/png" }), "tax.png");

  const bigRes = await request("/companies/kyc", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor2Token}` },
    body: bigFileForm,
  });
  assert(
    bigRes.status === 400,
    "File exceeding 5 MB limit rejected with 400 (FILE_TOO_LARGE / LIMIT_FILE_SIZE)"
  );

  // 2c. Missing file on first submission rejected
  const missingFileForm = new FormData();
  missingFileForm.append(
    "commercialRegister",
    new Blob([minimalPdfBuffer], { type: "application/pdf" }),
    "cr.pdf"
  );
  const missingRes = await request("/companies/kyc", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendor2Token}` },
    body: missingFileForm,
  });
  assert(
    missingRes.status === 400,
    "Missing taxCard on initial submission rejected with 400 (Status 400)"
  );

  // 3. Admin Lists Pending Companies & Document Streaming Security
  console.log("\n--- 3. Admin Lists Pending & Document Streaming Access ---");
  const listPending = await request("/admin/companies?status=PENDING&limit=50", {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(listPending.status === 200, "Admin lists pending companies (Status 200)");
  assert(
    listPending.body.data.items.some((c: any) => c.userId === vendorUserId),
    "Vendor 1 appears in admin pending list"
  );

  // Admin downloads commercial register (Content-Type application/pdf)
  const adminDocRes = await request(
    `/admin/companies/${vendorUserId}/documents/commercial-register`,
    {
      headers: { Authorization: `Bearer ${adminToken}` },
    }
  );
  assert(adminDocRes.status === 200, "Admin downloads commercial register (Status 200)");
  assert(
    adminDocRes.headers.get("content-type") === "application/pdf",
    "Document stream has Content-Type: application/pdf"
  );

  // Admin downloads tax card (Content-Type image/png)
  const adminTcRes = await request(`/admin/companies/${vendorUserId}/documents/tax-card`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(adminTcRes.status === 200, "Admin downloads tax card (Status 200)");
  assert(
    adminTcRes.headers.get("content-type") === "image/png",
    "Tax card stream has Content-Type: image/png"
  );

  // Vendor downloads own commercial register via /companies/kyc/documents/:type
  const ownDocRes = await request("/companies/kyc/documents/commercial-register", {
    headers: { Authorization: `Bearer ${vendorToken}` },
  });
  assert(
    ownDocRes.status === 200,
    "Vendor downloads own KYC document via /companies/kyc/documents/:type (Status 200)"
  );

  // Removed route /companies/:id/documents/:type returns 404
  const removedRouteDoc = await request(
    `/companies/${vendorUserId}/documents/commercial-register`,
    {
      headers: { Authorization: `Bearer ${vendorToken}` },
    }
  );
  assert(
    removedRouteDoc.status === 404,
    "Removed route /companies/:id/documents/:type returns 404"
  );

  // Another vendor gets 403 on /admin/companies/:id/documents/:type
  const otherVendorAdminDoc = await request(
    `/admin/companies/${vendorUserId}/documents/commercial-register`,
    {
      headers: { Authorization: `Bearer ${vendor2Token}` },
    }
  );
  assert(
    otherVendorAdminDoc.status === 403,
    "Different vendor accessing /admin/companies/:id/documents/:type returns 403"
  );

  // Attendee gets 403 on /admin/companies/:id/documents/:type
  const attendeeAdminDoc = await request(
    `/admin/companies/${vendorUserId}/documents/commercial-register`,
    {
      headers: { Authorization: `Bearer ${attendeeToken}` },
    }
  );
  assert(
    attendeeAdminDoc.status === 403,
    "Attendee accessing /admin/companies/:id/documents/:type returns 403"
  );

  // Anonymous gets 401 on /admin/companies/:id/documents/:type
  const anonAdminDoc = await request(
    `/admin/companies/${vendorUserId}/documents/commercial-register`
  );
  assert(
    anonAdminDoc.status === 401,
    "Anonymous access to /admin/companies/:id/documents/:type rejected with 401"
  );

  // 4. Admin Revision Request & Partial Resubmission
  console.log("\n--- 4. Admin Revision Request & Partial Resubmission ---");

  // Admin revision request without reason fails with 400
  const revNoReason = await request(`/admin/companies/${vendorUserId}/kyc`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "REVISION_REQUESTED" }),
  });
  assert(revNoReason.status === 400, "Revision request without reason rejected with 400");

  // Admin revision request with reason succeeds
  const revWithReason = await request(`/admin/companies/${vendorUserId}/kyc`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      decision: "REVISION_REQUESTED",
      reason: "Tax card scan is blurry. Please provide a clear PNG or PDF.",
    }),
  });
  assert(revWithReason.status === 200, "Admin revision request with reason succeeds (Status 200)");
  assert(
    revWithReason.body.data.verificationStatus === "REVISION_REQUESTED",
    "Status updated to REVISION_REQUESTED"
  );

  // Remember the old tax card path on disk
  const compBeforeResubmit = await prisma.executionCompany.findUnique({
    where: { userId: vendorUserId },
  });
  const oldTcPath = compBeforeResubmit?.taxCardPath
    ? path.resolve(process.cwd(), compBeforeResubmit.taxCardPath)
    : null;
  assert(
    oldTcPath !== null && fs.existsSync(oldTcPath),
    "Old tax card file exists on disk before replacement"
  );

  // Vendor resubmits ONLY the taxCard
  const resubmitForm = new FormData();
  resubmitForm.append(
    "taxCard",
    new Blob([minimalPngBuffer], { type: "image/png" }),
    "new_tax_card.png"
  );

  const resubmitRes = await request("/companies/kyc", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendorToken}` },
    body: resubmitForm,
  });
  assert(
    resubmitRes.status === 200,
    "Vendor resubmits only one file after REVISION_REQUESTED (Status 200)"
  );
  assert(
    resubmitRes.body.data.company.verificationStatus === "PENDING",
    "Status auto-restored to PENDING after resubmission"
  );

  // Verify old file was deleted from disk
  if (oldTcPath) {
    assert(!fs.existsSync(oldTcPath), "Old file was deleted from disk after replacement");
  }

  // 5. Admin Verification & Public Profile Visibility
  console.log("\n--- 5. Admin Verification & Public Profile Visibility ---");

  // Before verification: anonymous GET /companies/:id returns 404
  const anonBefore = await request(`/companies/${vendorUserId}`);
  assert(anonBefore.status === 404, "public profile 404 before VERIFIED");

  // Owner and admin CAN view before verification
  const ownerBefore = await request(`/companies/${vendorUserId}`, {
    headers: { Authorization: `Bearer ${vendorToken}` },
  });
  assert(ownerBefore.status === 200, "Owner can view own profile before verification");

  // Admin verifies company
  const verifyRes = await request(`/admin/companies/${vendorUserId}/kyc`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "VERIFIED" }),
  });
  assert(verifyRes.status === 200, "Admin verified company (Status 200)");
  assert(verifyRes.body.data.verificationStatus === "VERIFIED", "Status updated to VERIFIED");

  // After verification: anonymous GET /companies/:id returns 200
  const anonAfter = await request(`/companies/${vendorUserId}`);
  assert(anonAfter.status === 200, "public profile 200 after VERIFIED with no file paths");
  assert(anonAfter.body.data.verified === true, "Public profile has verified: true");
  assert(
    !anonAfter.body.data.commercialRegisterPath,
    "Public profile does NOT expose commercialRegisterPath"
  );
  assert(!anonAfter.body.data.taxCardPath, "Public profile does NOT expose taxCardPath");
  assert(!anonAfter.body.data.rejectionReason, "Public profile does NOT expose rejectionReason");

  // Resubmitting KYC after VERIFIED returns 409
  const reuploadForm = new FormData();
  reuploadForm.append("taxCard", new Blob([minimalPngBuffer], { type: "image/png" }), "new.png");
  const reuploadRes = await request("/companies/kyc", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendorToken}` },
    body: reuploadForm,
  });
  assert(reuploadRes.status === 409, "Resubmitting KYC after VERIFIED returns 409 KYC_NOT_ALLOWED");

  // Second review of a non-PENDING company returns 409
  const secondReview = await request(`/admin/companies/${vendorUserId}/kyc`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ decision: "REJECTED", reason: "Cannot change verified" }),
  });
  assert(secondReview.status === 409, "Second review of a non-PENDING company returns 409");

  // 6. Service Taxonomy & Vendor Catalog
  console.log("\n--- 6. Service Taxonomy & Vendor Catalog ---");

  // 6a. Public list categories & services
  const publicCats = await request("/service-categories");
  assert(publicCats.status === 200, "GET /service-categories returns 200");
  assert(
    Array.isArray(publicCats.body.data) && publicCats.body.data.length >= 6,
    "Seeded 6 service categories present"
  );

  const publicSvcs = await request("/services");
  assert(publicSvcs.status === 200, "GET /services returns 200");
  assert(
    Array.isArray(publicSvcs.body.data) && publicSvcs.body.data.length >= 18,
    "Seeded services present"
  );

  const firstService = publicSvcs.body.data[0];

  // 6b. Vendor catalog CRUD
  const addCatalogRes = await request("/companies/services", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendorToken}` },
    body: JSON.stringify({
      serviceId: firstService.id,
      pricingReference: "$500 per event day",
      description: "High performance service delivery",
      isAvailable: true,
    }),
  });
  assert(addCatalogRes.status === 201, "Vendor adds service to catalog (Status 201)");
  const catalogItem = addCatalogRes.body.data;

  // Duplicate service returns 409
  const dupCatalogRes = await request("/companies/services", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendorToken}` },
    body: JSON.stringify({
      serviceId: firstService.id,
      pricingReference: "$600",
    }),
  });
  assert(dupCatalogRes.status === 409, "Adding duplicate service to catalog rejected with 409");

  // Update catalog item
  const updateCatalogRes = await request(`/companies/services/${catalogItem.id}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${vendorToken}` },
    body: JSON.stringify({
      pricingReference: "$550 per event day",
    }),
  });
  assert(updateCatalogRes.status === 200, "Vendor updates catalog item (Status 200)");
  assert(
    updateCatalogRes.body.data.pricingReference === "$550 per event day",
    "Catalog item pricing updated"
  );

  // List my catalog
  const listMyCatalog = await request("/companies/services", {
    headers: { Authorization: `Bearer ${vendorToken}` },
  });
  assert(listMyCatalog.status === 200, "Vendor lists own catalog (Status 200)");
  assert(listMyCatalog.body.data.length >= 1, "Catalog contains added service");

  // Delete catalog item
  const deleteCatalogRes = await request(`/companies/services/${catalogItem.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${vendorToken}` },
  });
  assert(deleteCatalogRes.status === 200, "Vendor deletes catalog item (Status 200)");

  // 6c. Taxonomy protection: deleting category with services returns 409
  const deleteCatRes = await request("/admin/service-categories/1", {
    method: "DELETE",
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(
    deleteCatRes.status === 409 && deleteCatRes.body.error?.code === "CATEGORY_HAS_SERVICES",
    "Deleting service category with services rejected with 409 CATEGORY_HAS_SERVICES"
  );

  // Taxonomy protection: deleting service in company catalog returns 409
  // Add service back to catalog to test protection
  const reAddCatalog = await request("/companies/services", {
    method: "POST",
    headers: { Authorization: `Bearer ${vendorToken}` },
    body: JSON.stringify({ serviceId: firstService.id }),
  });
  assert(reAddCatalog.status === 201, "Re-added service to catalog for deletion protection test");

  const deleteSvcRes = await request(`/admin/services/${firstService.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(
    deleteSvcRes.status === 409 && deleteSvcRes.body.error?.code === "SERVICE_IN_USE",
    "Deleting service in use by company catalog rejected with 409 SERVICE_IN_USE"
  );

  // 7. Concurrency: Two Simultaneous Admin Reviews on Same PENDING Company
  console.log("\n--- 7. Concurrency: Simultaneous Admin Reviews ---");
  // Register fresh vendor 3
  const vendor3Email = `vendor3_${ts}@logistics.com`;
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: vendor3Email,
      password: "Password123!",
      name: "Gamma Logistics Lead",
      role: "VENDOR",
    }),
  });
  const v3Db = await prisma.user.findUnique({ where: { email: vendor3Email } });
  await prisma.user.update({
    where: { id: v3Db!.id },
    data: { status: "ACTIVE", emailVerifiedAt: new Date() },
  });
  const v3Login = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: vendor3Email, password: "Password123!" }),
  });
  const v3Token = v3Login.body.data.accessToken;
  const v3UserId = v3Login.body.data.user.id;

  // Upload both documents
  const v3Form = new FormData();
  v3Form.append(
    "commercialRegister",
    new Blob([minimalPdfBuffer], { type: "application/pdf" }),
    "cr.pdf"
  );
  v3Form.append("taxCard", new Blob([minimalPngBuffer], { type: "image/png" }), "tc.png");
  const v3Upload = await request("/companies/kyc", {
    method: "POST",
    headers: { Authorization: `Bearer ${v3Token}` },
    body: v3Form,
  });
  assert(v3Upload.status === 200, "Vendor 3 uploaded KYC documents (PENDING)");

  // Fire 2 simultaneous admin reviews
  const [review1, review2] = await Promise.all([
    request(`/admin/companies/${v3UserId}/kyc`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ decision: "VERIFIED" }),
    }),
    request(`/admin/companies/${v3UserId}/kyc`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ decision: "REJECTED", reason: "Concurrent race rejection" }),
    }),
  ]);

  const successCount = (review1.status === 200 ? 1 : 0) + (review2.status === 200 ? 1 : 0);
  const conflictCount = (review1.status === 409 ? 1 : 0) + (review2.status === 409 ? 1 : 0);

  assert(
    successCount === 1,
    `Two simultaneous admin reviews (concurrent race): exactly one review request succeeded with 200 (got ${successCount})`
  );
  assert(
    conflictCount === 1,
    `Two simultaneous admin reviews (concurrent race): exactly one review request rejected with 409 (got ${conflictCount})`
  );

  // 8. Part A Tests (Admin User Management & Suspension)
  console.log("\n--- 8. Part A: Admin User Management & Suspension ---");
  const testUserEmail = `susp_user_${ts}@test.com`;
  await request("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: testUserEmail,
      password: "Password123!",
      name: "Suspension Target User",
      role: "ATTENDEE",
    }),
  });
  const targetUserDb = await prisma.user.findUnique({ where: { email: testUserEmail } });
  await prisma.user.update({
    where: { id: targetUserDb!.id },
    data: { status: "ACTIVE", emailVerifiedAt: new Date() },
  });

  const targetLogin = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: testUserEmail, password: "Password123!" }),
  });
  const targetAccessToken = targetLogin.body.data.accessToken;
  const targetRefreshToken = targetLogin.body.data.refreshToken;
  const targetUserId = targetLogin.body.data.user.id;

  // Non-admin gets 403 on admin users endpoints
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

  // Admin cannot suspend self
  const suspendSelf = await request(`/admin/users/${adminUser.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status: "SUSPENDED" }),
  });
  assert(suspendSelf.status === 409, "Admin cannot suspend self (409 CANNOT_MODIFY_SELF)");

  // Admin cannot suspend another admin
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

  // Admin suspends target user
  const suspendTarget = await request(`/admin/users/${targetUserId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status: "SUSPENDED", reason: "Policy breach" }),
  });
  assert(suspendTarget.status === 200, "Admin suspends target user successfully (Status 200)");
  assert(suspendTarget.body.data.status === "SUSPENDED", "User status updated to SUSPENDED");

  // The access token the user already held stops working on the next request (403)
  const meAfterSusp = await request("/users/me", {
    headers: { Authorization: `Bearer ${targetAccessToken}` },
  });
  assert(
    meAfterSusp.status === 403,
    "Held access token stops working on next request (403 ACCOUNT_SUSPENDED)"
  );

  // Suspended user cannot log in (403 ACCOUNT_SUSPENDED)
  const loginSusp = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: testUserEmail, password: "Password123!" }),
  });
  assert(loginSusp.status === 403, "Suspended user cannot log in (403 ACCOUNT_SUSPENDED)");

  // Refresh with their old refresh token fails
  const refreshSusp = await request("/auth/refresh", {
    method: "POST",
    body: JSON.stringify({ refreshToken: targetRefreshToken }),
  });
  assert(
    refreshSusp.status === 401 || refreshSusp.status === 403,
    "Refresh with old refresh token fails (401/403)"
  );

  // Reactivation restores login
  const reactivateRes = await request(`/admin/users/${targetUserId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status: "ACTIVE" }),
  });
  assert(reactivateRes.status === 200, "Admin reactivates user (Status 200)");
  assert(reactivateRes.body.data.status === "ACTIVE", "User status restored to ACTIVE");

  const loginAfterReactivate = await request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: testUserEmail, password: "Password123!" }),
  });
  assert(
    loginAfterReactivate.status === 200,
    "Reactivation restores login successfully (Status 200)"
  );

  // Filters and pagination on GET /admin/users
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

  // Filter by role
  const filterVendorRole = await request("/admin/users?role=VENDOR", {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(filterVendorRole.status === 200, "Filter by role returns 200");
  assert(
    filterVendorRole.body.data.items.every((u: any) => u.role.name === "VENDOR"),
    "All items match role VENDOR"
  );

  // Search by q
  const searchQ = await request(`/admin/users?q=${encodeURIComponent(testUserEmail)}`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(searchQ.status === 200, "Search by q returns 200");
  assert(
    searchQ.body.data.items.some((u: any) => u.email === testUserEmail),
    "Search q matched target email"
  );

  // 8. Public GET /companies list: verified-only, privacy, filters & pagination
  console.log("\n--- 8. Public GET /companies List ---");
  const allPublicCompanies = await request("/companies?page=1&limit=50");
  assert(allPublicCompanies.status === 200, "GET /companies returns 200");
  const pubItems = allPublicCompanies.body.data as any[];
  const pubMeta = allPublicCompanies.body.meta;
  assert(
    pubMeta &&
      pubMeta.page === 1 &&
      pubMeta.limit === 50 &&
      typeof pubMeta.total === "number" &&
      pubMeta.total >= pubItems.length,
    "GET /companies returns valid pagination meta"
  );
  assert(
    pubItems.every((c) => c.verified === true),
    "GET /companies returns only VERIFIED companies"
  );
  assert(
    pubItems.every(
      (c) =>
        c.email === undefined &&
        c.phone === undefined &&
        c.commercialRegisterPath === undefined &&
        c.taxCardPath === undefined &&
        c.rejectionReason === undefined
    ),
    "GET /companies never exposes email, phone, file paths, or rejectionReason"
  );

  // Ensure PENDING, REJECTED, and REVISION_REQUESTED companies never appear
  const nonVerified = await prisma.executionCompany.findMany({
    where: { verificationStatus: { in: ["PENDING", "REJECTED", "REVISION_REQUESTED"] } },
    select: { userId: true },
  });
  const nonVerifiedIds = new Set(nonVerified.map((c) => c.userId));
  assert(
    pubItems.every((c) => !nonVerifiedIds.has(c.id)),
    "PENDING, REJECTED, and REVISION_REQUESTED companies never appear in GET /companies"
  );

  // Page size cap (> 50 returns 400)
  const overLimitCompanies = await request("/companies?limit=100");
  assert(
    overLimitCompanies.status === 400,
    "GET /companies caps page size at 50 (limit=100 -> 400)"
  );

  // Filter by serviceId
  const byService = await request(`/companies?serviceId=${firstService.id}`);
  assert(byService.status === 200, "GET /companies?serviceId filters successfully (200)");
  assert(
    byService.body.data.length > 0 &&
      byService.body.data.every((c: any) =>
        c.services.some((s: any) => s.serviceId === firstService.id)
      ),
    "GET /companies?serviceId returns only companies offering that service"
  );

  // Filter by categoryId
  const byCategory = await request(`/companies?categoryId=${firstService.categoryId}`);
  assert(byCategory.status === 200, "GET /companies?categoryId filters successfully (200)");
  assert(byCategory.body.data.length > 0, "GET /companies?categoryId returns matching companies");

  // Filter by location
  const byLocation = await request("/companies?location=Cairo");
  assert(byLocation.status === 200, "GET /companies?location=Cairo returns 200");
  assert(
    byLocation.body.data.every((c: any) => String(c.location).toLowerCase().includes("cairo")),
    "GET /companies?location=Cairo returns only matching locations"
  );

  // Filter by search
  const bySearch = await request("/companies?search=Alpha");
  assert(bySearch.status === 200, "GET /companies?search=Alpha returns 200");
  assert(
    bySearch.body.data.every((c: any) => String(c.companyName).toLowerCase().includes("alpha")),
    "GET /companies?search=Alpha returns only matching company names"
  );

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
