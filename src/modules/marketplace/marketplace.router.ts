import { Router } from "express";
import multer from "multer";
import { authenticate, optionalAuthenticate } from "../../common/middleware/authenticate.js";
import { requirePermission } from "../../common/middleware/rbac.js";
import {
  postKyc,
  getMyKycDocument,
  getCompanyDocument,
  getAdminCompanies,
  patchAdminCompanyKyc,
  getServiceCategories,
  getServices,
  postAdminServiceCategory,
  patchAdminServiceCategory,
  deleteAdminServiceCategory,
  postAdminService,
  patchAdminService,
  deleteAdminService,
  postCompanyService,
  getCompanyServices,
  patchCompanyService,
  deleteCompanyService,
  getPublicCompanies,
  getCompanyProfile,
} from "./marketplace.controller.js";
import { postCompanyReview, getCompanyReviews } from "../reviews/reviews.controller.js";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5 MB max per file
  },
});

// ---------------------------------------------------------------------------
// 1. Companies & Vendor Catalog Router: mounted at /companies
// ---------------------------------------------------------------------------
export const companiesRouter = Router();

// KYC Upload (Vendor only)
companiesRouter.post(
  "/kyc",
  authenticate,
  requirePermission("kyc.submit"),
  upload.fields([
    { name: "commercialRegister", maxCount: 1 },
    { name: "taxCard", maxCount: 1 },
  ]),
  postKyc
);

// Vendor view own KYC documents
companiesRouter.get("/kyc/documents/:type", authenticate, getMyKycDocument);

// Vendor Manage Own Catalog
companiesRouter.post(
  "/services",
  authenticate,
  requirePermission("catalog.manage"),
  postCompanyService
);
companiesRouter.get(
  "/services",
  authenticate,
  requirePermission("catalog.manage"),
  getCompanyServices
);
companiesRouter.patch(
  "/services/:id",
  authenticate,
  requirePermission("catalog.manage"),
  patchCompanyService
);
companiesRouter.delete(
  "/services/:id",
  authenticate,
  requirePermission("catalog.manage"),
  deleteCompanyService
);

// Public list of verified companies
companiesRouter.get("/", getPublicCompanies);

// Public / Owner / Admin Company Profile
companiesRouter.get("/:id", optionalAuthenticate, getCompanyProfile);

// Company Reviews
companiesRouter.post(
  "/:id/reviews",
  authenticate,
  requirePermission("reviews.create"),
  postCompanyReview
);
companiesRouter.get("/:id/reviews", optionalAuthenticate, getCompanyReviews);

// ---------------------------------------------------------------------------
// 2. Admin Companies & KYC Review: mounted at /admin/companies
// ---------------------------------------------------------------------------
export const adminCompaniesRouter = Router();

adminCompaniesRouter.use(authenticate, requirePermission("admin.kyc.review"));

adminCompaniesRouter.get("/", getAdminCompanies);
adminCompaniesRouter.patch("/:id/kyc", patchAdminCompanyKyc);
adminCompaniesRouter.get("/:id/documents/:type", getCompanyDocument);

// ---------------------------------------------------------------------------
// 3. Public Service Taxonomy: mounted at /service-categories and /services
// ---------------------------------------------------------------------------
export const publicServiceCategoriesRouter = Router();
publicServiceCategoriesRouter.get("/", getServiceCategories);

export const publicServicesRouter = Router();
publicServicesRouter.get("/", getServices);

// ---------------------------------------------------------------------------
// 4. Admin Service Taxonomy CRUD: /admin/service-categories & /admin/services
// ---------------------------------------------------------------------------
export const adminServiceCategoriesRouter = Router();
adminServiceCategoriesRouter.use(authenticate, requirePermission("admin.kyc.review"));

adminServiceCategoriesRouter.post("/", postAdminServiceCategory);
adminServiceCategoriesRouter.patch("/:id", patchAdminServiceCategory);
adminServiceCategoriesRouter.delete("/:id", deleteAdminServiceCategory);

export const adminServicesRouter = Router();
adminServicesRouter.use(authenticate, requirePermission("admin.kyc.review"));

adminServicesRouter.post("/", postAdminService);
adminServicesRouter.patch("/:id", patchAdminService);
adminServicesRouter.delete("/:id", deleteAdminService);
