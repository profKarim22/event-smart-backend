import { op, pathParam } from "../openapi.helpers.js";
import {
  addCompanyServiceSchema,
  adminCompaniesQuerySchema,
  createServiceCategorySchema,
  createServiceSchema,
  kycReviewSchema,
  publicCompaniesQuerySchema,
  updateCompanyServiceSchema,
  updateServiceCategorySchema,
  updateServiceSchema,
} from "../../modules/marketplace/marketplace.schemas.js";
import {
  createQuotationSchema,
  createRfqSchema,
  queryQuotationsSchema,
  queryRfqQuotationsSchema,
  queryRfqSchema,
  queryServiceOrdersSchema,
  selectVendorSchema,
  updateQuotationSchema,
  updateRfqSchema,
  updateServiceOrderStatusSchema,
} from "../../modules/marketplace/rfq.schemas.js";
import {
  createCompanyReviewSchema,
  listReviewsQuerySchema,
} from "../../modules/reviews/reviews.schemas.js";

export const marketplacePaths: Record<string, any> = {
      // Companies, KYC & Catalog
      "/api/v1/companies": {
        get: op({
          tag: "Marketplace",
          summary: "List verified execution companies (UI screen O15)",
          auth: "public",
          query: publicCompaniesQuerySchema,
          errors: [400],
        }),
      },
      "/api/v1/companies/{id}": {
        get: op({
          tag: "Marketplace",
          summary: "Get company profile (public if verified, or owner/admin)",
          auth: "optional",
          params: [pathParam("id")],
          errors: [400, 404],
        }),
      },
      "/api/v1/companies/kyc": {
        post: op({
          tag: "Marketplace",
          summary: "Upload vendor KYC documents (commercialRegister & taxCard)",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "kyc.submit",
          multipart: {
            type: "object",
            properties: {
              commercialRegister: { type: "string", format: "binary" },
              taxCard: { type: "string", format: "binary" },
            },
            required: ["commercialRegister", "taxCard"],
          },
          errors: [400, 401, 403, 409],
        }),
      },
      "/api/v1/companies/kyc/documents/{type}": {
        get: op({
          tag: "Marketplace",
          summary: "Stream vendor's own KYC document (Cache-Control: no-store)",
          auth: "bearer",
          roles: ["VENDOR", "ADMIN"],
          params: [pathParam("type", "string")],
        }),
      },
      "/api/v1/companies/services": {
        post: op({
          tag: "Marketplace",
          summary: "Add service to vendor catalog",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "catalog.manage",
          body: addCompanyServiceSchema,
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
        get: op({
          tag: "Marketplace",
          summary: "List vendor's own catalog services",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "catalog.manage",
        }),
      },
      "/api/v1/companies/services/{id}": {
        patch: op({
          tag: "Marketplace",
          summary: "Update vendor catalog service",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "catalog.manage",
          params: [pathParam("id")],
          body: updateCompanyServiceSchema,
        }),
        delete: op({
          tag: "Marketplace",
          summary: "Delete vendor catalog service",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "catalog.manage",
          params: [pathParam("id")],
        }),
      },
      "/api/v1/companies/{id}/reviews": {
        post: op({
          tag: "Reviews",
          summary: "Submit vendor review for completed service order",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "reviews.create",
          params: [pathParam("id")],
          body: createCompanyReviewSchema,
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
        get: op({
          tag: "Reviews",
          summary: "List reviews for a company",
          auth: "optional",
          params: [pathParam("id")],
          query: listReviewsQuerySchema,
          errors: [400, 404],
        }),
      },
      "/api/v1/admin/companies": {
        get: op({
          tag: "Admin",
          summary: "List execution companies for KYC review",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          query: adminCompaniesQuerySchema,
        }),
      },
      "/api/v1/admin/companies/{id}/kyc": {
        patch: op({
          tag: "Admin",
          summary: "Approve, reject, or request revision on vendor KYC",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          params: [pathParam("id")],
          body: kycReviewSchema,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/admin/companies/{id}/documents/{type}": {
        get: op({
          tag: "Admin",
          summary: "Stream vendor KYC document for admin review (Cache-Control: no-store)",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          params: [pathParam("id"), pathParam("type", "string")],
        }),
      },
      "/api/v1/service-categories": {
        get: op({ tag: "Marketplace", summary: "List service categories", auth: "public", errors: [] }),
      },
      "/api/v1/services": {
        get: op({ tag: "Marketplace", summary: "List marketplace services", auth: "public", errors: [] }),
      },
      "/api/v1/admin/service-categories": {
        post: op({
          tag: "Admin",
          summary: "Create service category",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          body: createServiceCategorySchema,
          successStatus: 201,
          errors: [400, 401, 403, 409],
        }),
      },
      "/api/v1/admin/service-categories/{id}": {
        patch: op({
          tag: "Admin",
          summary: "Update service category",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          params: [pathParam("id")],
          body: updateServiceCategorySchema,
        }),
        delete: op({
          tag: "Admin",
          summary: "Delete service category",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          params: [pathParam("id")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/admin/services": {
        post: op({
          tag: "Admin",
          summary: "Create marketplace service",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          body: createServiceSchema,
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/admin/services/{id}": {
        patch: op({
          tag: "Admin",
          summary: "Update marketplace service",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          params: [pathParam("id")],
          body: updateServiceSchema,
        }),
        delete: op({
          tag: "Admin",
          summary: "Delete marketplace service",
          auth: "bearer",
          roles: ["ADMIN"],
          permission: "admin.kyc.review",
          params: [pathParam("id")],
          errors: [400, 401, 403, 404, 409],
        }),
      },

      // RFQs, Quotations & Service Orders
      "/api/v1/rfq": {
        post: op({
          tag: "Marketplace",
          summary: "Create service RFQ",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "rfq.create",
          body: createRfqSchema,
          successStatus: 201,
        }),
        get: op({
          tag: "Marketplace",
          summary: "List RFQs (organizer's own or matching open RFQs for verified vendor)",
          auth: "bearer",
          roles: ["ORGANIZER", "VENDOR", "ADMIN"],
          query: queryRfqSchema,
        }),
      },
      "/api/v1/rfq/{id}": {
        get: op({
          tag: "Marketplace",
          summary: "Get RFQ details",
          auth: "bearer",
          roles: ["ORGANIZER", "VENDOR", "ADMIN"],
          params: [pathParam("id")],
        }),
        patch: op({
          tag: "Marketplace",
          summary: "Update open RFQ",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "rfq.view_own",
          params: [pathParam("id")],
          body: updateRfqSchema,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/rfq/{id}/close": {
        post: op({
          tag: "Marketplace",
          summary: "Close open RFQ",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "rfq.view_own",
          params: [pathParam("id")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/rfq/{id}/quotations": {
        get: op({
          tag: "Marketplace",
          summary: "List quotations received for an RFQ",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "quotations.view_received",
          params: [pathParam("id")],
          query: queryRfqQuotationsSchema,
        }),
      },
      "/api/v1/rfq/{id}/vendor-matches": {
        get: op({
          tag: "AI",
          summary: "Rank matching verified vendors for RFQ (AI + fallback)",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "rfq.view_own",
          params: [pathParam("id")],
        }),
      },
      "/api/v1/rfq/{id}/select-vendor": {
        patch: op({
          tag: "Marketplace",
          summary: "Award RFQ to a quotation, creating contract & service order",
          auth: "bearer",
          roles: ["ORGANIZER", "ADMIN"],
          permission: "quotations.accept",
          params: [pathParam("id")],
          body: selectVendorSchema,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/quotations": {
        post: op({
          tag: "Marketplace",
          summary: "Submit vendor quotation for open RFQ",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "quotations.submit",
          body: createQuotationSchema,
          successStatus: 201,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/quotations/mine": {
        get: op({
          tag: "Marketplace",
          summary: "List vendor's own quotations",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "quotations.view_own",
          query: queryQuotationsSchema,
        }),
      },
      "/api/v1/quotations/{id}": {
        patch: op({
          tag: "Marketplace",
          summary: "Update pending quotation",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "quotations.submit",
          params: [pathParam("id")],
          body: updateQuotationSchema,
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/quotations/{id}/withdraw": {
        post: op({
          tag: "Marketplace",
          summary: "Withdraw pending quotation",
          auth: "bearer",
          roles: ["VENDOR"],
          permission: "quotations.submit",
          params: [pathParam("id")],
          errors: [400, 401, 403, 404, 409],
        }),
      },
      "/api/v1/service-orders": {
        get: op({
          tag: "Marketplace",
          summary: "List service orders for organizer or vendor",
          auth: "bearer",
          roles: ["ORGANIZER", "VENDOR", "ADMIN"],
          permission: "orders.view_own",
          query: queryServiceOrdersSchema,
        }),
      },
      "/api/v1/service-orders/{id}": {
        get: op({
          tag: "Marketplace",
          summary: "Get service order details",
          auth: "bearer",
          roles: ["ORGANIZER", "VENDOR", "ADMIN"],
          permission: "orders.view_own",
          params: [pathParam("id")],
        }),
      },
      "/api/v1/service-orders/{id}/status": {
        patch: op({
          tag: "Marketplace",
          summary: "Transition service order status",
          auth: "bearer",
          roles: ["ORGANIZER", "VENDOR", "ADMIN"],
          params: [pathParam("id")],
          body: updateServiceOrderStatusSchema,
          errors: [400, 401, 403, 404, 409],
        }),
      },

};
