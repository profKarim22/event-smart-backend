import type { RequestHandler } from "express";
import fs from "node:fs";
import { ok } from "../../common/response.js";
import { AppError } from "../../common/errors.js";
import { idParamSchema } from "../../common/pagination.js";
import { marketplaceService } from "./marketplace.service.js";
import { vendorsKycService } from "./vendors.kyc.service.js";
import {
  adminCompaniesQuerySchema,
  publicCompaniesQuerySchema,
  kycReviewSchema,
  createServiceCategorySchema,
  updateServiceCategorySchema,
  createServiceSchema,
  updateServiceSchema,
  addCompanyServiceSchema,
  updateCompanyServiceSchema,
} from "./marketplace.schemas.js";

/**
 * POST /companies/kyc
 */
export const postKyc: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    }
    const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
    const commercialRegister = files?.["commercialRegister"]?.[0];
    const taxCard = files?.["taxCard"]?.[0];

    const result = await vendorsKycService.submitKyc(req.user.id, {
      commercialRegister,
      taxCard,
    });
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

/**
 * GET /companies/kyc/documents/:type
 */
export const getMyKycDocument: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    }
    const typeParam = req.params.type;
    if (typeParam !== "commercial-register" && typeParam !== "tax-card") {
      throw new AppError(404, "NOT_FOUND", "Unknown document type");
    }

    const { absPath, contentType } = await vendorsKycService.getDocument(
      req.user.id,
      typeParam,
      req.user
    );

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", contentType);
    fs.createReadStream(absPath).pipe(res);
  } catch (err) {
    next(err);
  }
};

/**
 * GET /admin/companies/:id/documents/:type
 * and GET /companies/:id/documents/:type
 */
export const getCompanyDocument: RequestHandler = async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const typeParam = req.params.type;
    if (typeParam !== "commercial-register" && typeParam !== "tax-card") {
      throw new AppError(404, "NOT_FOUND", "Unknown document type");
    }

    const { absPath, contentType } = await vendorsKycService.getDocument(
      id,
      typeParam,
      req.user
    );

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", contentType);
    fs.createReadStream(absPath).pipe(res);
  } catch (err) {
    next(err);
  }
};

/**
 * GET /admin/companies
 */
export const getAdminCompanies: RequestHandler = async (req, res, next) => {
  try {
    const query = adminCompaniesQuerySchema.parse(req.query);
    const result = await vendorsKycService.listAdminCompanies(query);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /admin/companies/:id/kyc
 */
export const patchAdminCompanyKyc: RequestHandler = async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const input = kycReviewSchema.parse(req.body);
    const result = await vendorsKycService.reviewKyc(id, input);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

/**
 * GET /service-categories
 */
export const getServiceCategories: RequestHandler = async (_req, res, next) => {
  try {
    const result = await marketplaceService.listServiceCategories();
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

/**
 * GET /services
 */
export const getServices: RequestHandler = async (req, res, next) => {
  try {
    const categoryId = req.query.categoryId
      ? Number(req.query.categoryId)
      : undefined;
    const result = await marketplaceService.listServices(categoryId);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

/**
 * Admin Service Categories CRUD
 */
export const postAdminServiceCategory: RequestHandler = async (req, res, next) => {
  try {
    const input = createServiceCategorySchema.parse(req.body);
    const result = await marketplaceService.createServiceCategory(input);
    res.status(201).json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const patchAdminServiceCategory: RequestHandler = async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const input = updateServiceCategorySchema.parse(req.body);
    const result = await marketplaceService.updateServiceCategory(id, input);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const deleteAdminServiceCategory: RequestHandler = async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const result = await marketplaceService.deleteServiceCategory(id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

/**
 * Admin Services CRUD
 */
export const postAdminService: RequestHandler = async (req, res, next) => {
  try {
    const input = createServiceSchema.parse(req.body);
    const result = await marketplaceService.createService(input);
    res.status(201).json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const patchAdminService: RequestHandler = async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const input = updateServiceSchema.parse(req.body);
    const result = await marketplaceService.updateService(id, input);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const deleteAdminService: RequestHandler = async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const result = await marketplaceService.deleteService(id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

/**
 * Vendor Catalog under /companies/services
 */
export const postCompanyService: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    }
    const input = addCompanyServiceSchema.parse(req.body);
    const result = await marketplaceService.addCompanyService(req.user.id, input);
    res.status(201).json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const getCompanyServices: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    }
    const result = await marketplaceService.listCompanyServices(req.user.id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const patchCompanyService: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    }
    const { id } = idParamSchema.parse(req.params);
    const input = updateCompanyServiceSchema.parse(req.body);
    const result = await marketplaceService.updateCompanyService(req.user.id, id, input);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

export const deleteCompanyService: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    }
    const { id } = idParamSchema.parse(req.params);
    const result = await marketplaceService.deleteCompanyService(req.user.id, id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};

/**
 * GET /companies
 * Public listing of VERIFIED execution companies.
 */
export const getPublicCompanies: RequestHandler = async (req, res, next) => {
  try {
    const query = publicCompaniesQuerySchema.parse(req.query);
    const result = await marketplaceService.listPublicCompanies(query);
    res.json(ok(result.items, result.meta));
  } catch (err) {
    next(err);
  }
};

/**
 * GET /companies/:id
 * Public for VERIFIED; only owner & admin for others.
 */
export const getCompanyProfile: RequestHandler = async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const result = await marketplaceService.getCompanyProfile(id, req.user);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
};
