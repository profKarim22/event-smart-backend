import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { toSkipTake, type PageMeta } from "../../common/pagination.js";
import type { AuthenticatedUser } from "../../common/middleware/authenticate.js";
import { detectFileType } from "./magic-bytes.js";
import type {
  AdminCompaniesQuery,
  PublicCompaniesQuery,
  KycReviewInput,
  CreateServiceCategoryInput,
  UpdateServiceCategoryInput,
  CreateServiceInput,
  UpdateServiceInput,
  AddCompanyServiceInput,
  UpdateCompanyServiceInput,
} from "./marketplace.schemas.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";

export class MarketplaceService {
  /**
   * Vendor KYC document submission.
   * Accepts commercialRegister and taxCard files.
   * Allowed only when verificationStatus is PENDING or REVISION_REQUESTED.
   * Validates magic bytes (PDF, PNG, JPEG) and replaces old files.
   */
  async submitKyc(
    vendorUserId: number,
    files: { commercialRegister?: Express.Multer.File; taxCard?: Express.Multer.File }
  ) {
    const company = await prisma.executionCompany.findUnique({
      where: { userId: vendorUserId },
    });

    if (!company) {
      throw new AppError(404, "COMPANY_NOT_FOUND", "Execution company profile not found");
    }

    if (
      company.verificationStatus !== "PENDING" &&
      company.verificationStatus !== "REVISION_REQUESTED"
    ) {
      throw new AppError(
        409,
        "KYC_NOT_ALLOWED",
        `KYC submission is not allowed while verification status is ${company.verificationStatus}`
      );
    }

    const crFile = files.commercialRegister;
    const tcFile = files.taxCard;

    if (!crFile && !tcFile) {
      throw new AppError(400, "MISSING_FILES", "At least one KYC document must be uploaded");
    }

    const hasStoredCr = !!company.commercialRegisterPath;
    const hasStoredTc = !!company.taxCardPath;

    // First submission requires both files
    if (!hasStoredCr && !hasStoredTc) {
      if (!crFile || !tcFile) {
        throw new AppError(
          400,
          "MISSING_FILES",
          "Both commercialRegister and taxCard files are required on initial KYC submission"
        );
      }
    } else {
      if (!hasStoredCr && !crFile) {
        throw new AppError(400, "MISSING_FILE", "commercialRegister is required");
      }
      if (!hasStoredTc && !tcFile) {
        throw new AppError(400, "MISSING_FILE", "taxCard is required");
      }
    }

    const kycDir = path.resolve(process.cwd(), "storage/kyc");
    await fs.promises.mkdir(kycDir, { recursive: true });

    let newCrPath: string | undefined;
    let newTcPath: string | undefined;

    if (crFile) {
      const info = detectFileType(crFile.buffer);
      const filename = `cr_${crypto.randomUUID()}${info.ext}`;
      const diskPath = path.join(kycDir, filename);
      await fs.promises.writeFile(diskPath, crFile.buffer);
      newCrPath = path.join("storage/kyc", filename);

      if (company.commercialRegisterPath) {
        const oldDiskPath = path.resolve(process.cwd(), company.commercialRegisterPath);
        try {
          if (fs.existsSync(oldDiskPath)) {
            await fs.promises.unlink(oldDiskPath);
          }
        } catch {
          // ignore cleanup error
        }
      }
    }

    if (tcFile) {
      const info = detectFileType(tcFile.buffer);
      const filename = `tc_${crypto.randomUUID()}${info.ext}`;
      const diskPath = path.join(kycDir, filename);
      await fs.promises.writeFile(diskPath, tcFile.buffer);
      newTcPath = path.join("storage/kyc", filename);

      if (company.taxCardPath) {
        const oldDiskPath = path.resolve(process.cwd(), company.taxCardPath);
        try {
          if (fs.existsSync(oldDiskPath)) {
            await fs.promises.unlink(oldDiskPath);
          }
        } catch {
          // ignore cleanup error
        }
      }
    }

    const updated = await prisma.executionCompany.update({
      where: { userId: vendorUserId },
      data: {
        ...(newCrPath && { commercialRegisterPath: newCrPath }),
        ...(newTcPath && { taxCardPath: newTcPath }),
        kycSubmittedAt: new Date(),
        verificationStatus: "PENDING",
        rejectionReason: null,
      },
      select: {
        userId: true,
        companyName: true,
        verificationStatus: true,
        kycSubmittedAt: true,
      },
    });

    // Notify admins of new KYC submission
    const admins = await prisma.user.findMany({
      where: { role: { name: "ADMIN" }, status: { not: "SUSPENDED" } },
      select: { id: true },
    });
    const adminIds = admins.map((a) => a.id).filter((aid) => aid !== vendorUserId);
    if (adminIds.length > 0) {
      await notificationsService
        .notifyMany(adminIds, {
          type: NotificationType.KYC_SUBMITTED,
          ...notificationTemplates.kycSubmittedAdmin(updated.companyName, vendorUserId),
        })
        .catch(() => {});
    }

    return {
      message: "KYC documents submitted successfully",
      company: updated,
    };
  }

  /**
   * Retrieve stored KYC document for streaming.
   * Allowed only for the owning vendor or admins; returns 404 for everyone else.
   */
  async getDocument(
    companyId: number,
    docType: "commercial-register" | "tax-card",
    requestingUser?: AuthenticatedUser
  ) {
    if (!requestingUser) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    }

    const isOwner = requestingUser.id === companyId;
    const isAdmin = requestingUser.role === "ADMIN";

    if (!isOwner && !isAdmin) {
      throw new AppError(404, "NOT_FOUND", "Document not found");
    }

    const company = await prisma.executionCompany.findUnique({
      where: { userId: companyId },
    });

    if (!company) {
      throw new AppError(404, "NOT_FOUND", "Document not found");
    }

    const relPath =
      docType === "commercial-register"
        ? company.commercialRegisterPath
        : company.taxCardPath;

    if (!relPath) {
      throw new AppError(404, "NOT_FOUND", "Document not found");
    }

    const absPath = path.resolve(process.cwd(), relPath);
    if (!fs.existsSync(absPath)) {
      throw new AppError(404, "NOT_FOUND", "Document not found on storage");
    }

    const ext = path.extname(absPath).toLowerCase();
    let contentType = "application/octet-stream";
    if (ext === ".pdf") contentType = "application/pdf";
    else if (ext === ".png") contentType = "image/png";
    else if (ext === ".jpg" || ext === ".jpeg") contentType = "image/jpeg";

    return { absPath, contentType };
  }

  /**
   * Admin: List companies filtered by verification status with pagination.
   * When filtering PENDING, only shows companies that have submitted documents.
   */
  async listAdminCompanies(query: AdminCompaniesQuery) {
    const { status } = query;
    const { skip, take } = toSkipTake(query);

    const where: any = { verificationStatus: status };
    if (status === "PENDING") {
      where.kycSubmittedAt = { not: null };
      where.commercialRegisterPath = { not: null };
      where.taxCardPath = { not: null };
    }

    const [total, rows] = await Promise.all([
      prisma.executionCompany.count({ where }),
      prisma.executionCompany.findMany({
        where,
        skip,
        take,
        orderBy: { kycSubmittedAt: "desc" },
        include: {
          user: {
            select: {
              id: true,
              email: true,
              name: true,
              phone: true,
            },
          },
        },
      }),
    ]);

    const meta: PageMeta = { page: query.page, limit: query.limit, total };

    return {
      items: rows.map((r) => ({
        id: r.userId,
        userId: r.userId,
        companyName: r.companyName,
        contactPerson: r.contactPerson,
        location: r.location,
        serviceAreas: r.serviceAreasJson,
        verificationStatus: r.verificationStatus,
        kycSubmittedAt: r.kycSubmittedAt,
        reviewedAt: r.reviewedAt,
        rejectionReason: r.rejectionReason,
        hasCommercialRegister: !!r.commercialRegisterPath,
        hasTaxCard: !!r.taxCardPath,
        user: r.user,
      })),
      meta,
    };
  }

  /**
   * Admin: Review KYC decision.
   * Allowed only from PENDING with both documents present.
   * Conditional update provides concurrency protection.
   */
  async reviewKyc(companyId: number, input: KycReviewInput) {
    const company = await prisma.executionCompany.findUnique({
      where: { userId: companyId },
    });

    if (!company) {
      throw new AppError(404, "COMPANY_NOT_FOUND", "Company not found");
    }

    if (company.verificationStatus !== "PENDING") {
      throw new AppError(
        409,
        "INVALID_STATE_TRANSITION",
        `KYC review is allowed only from PENDING status (current: ${company.verificationStatus})`
      );
    }

    if (!company.commercialRegisterPath || !company.taxCardPath) {
      throw new AppError(
        409,
        "DOCUMENTS_MISSING",
        "Both commercial register and tax card documents must be present for review"
      );
    }

    // TODO: Notify vendor of KYC review decision in notifications step
    const updateResult = await prisma.executionCompany.updateMany({
      where: {
        userId: companyId,
        verificationStatus: "PENDING",
        commercialRegisterPath: { not: null },
        taxCardPath: { not: null },
      },
      data: {
        verificationStatus: input.decision,
        reviewedAt: new Date(),
        rejectionReason: input.decision === "VERIFIED" ? null : input.reason,
      },
    });

    if (updateResult.count === 0) {
      throw new AppError(
        409,
        "INVALID_STATE_TRANSITION",
        "Review failed: company is no longer in PENDING status or documents are incomplete"
      );
    }

    const updated = await prisma.executionCompany.findUnique({
      where: { userId: companyId },
      select: {
        userId: true,
        companyName: true,
        verificationStatus: true,
        reviewedAt: true,
        rejectionReason: true,
      },
    });

    if (updated) {
      await notificationsService
        .notify(companyId, {
          type: NotificationType.KYC_REVIEWED,
          ...notificationTemplates.kycReviewedVendor(input.decision, input.reason),
        })
        .catch(() => {});
    }

    return updated;
  }

  /**
   * Public: List service categories with services count and items.
   */
  async listServiceCategories() {
    return prisma.serviceCategory.findMany({
      include: {
        _count: { select: { services: true } },
        services: true,
      },
      orderBy: { name: "asc" },
    });
  }

  /**
   * Public: List services, optionally filtered by categoryId.
   */
  async listServices(categoryId?: number) {
    return prisma.service.findMany({
      where: categoryId ? { categoryId } : {},
      include: {
        category: true,
      },
      orderBy: { name: "asc" },
    });
  }

  /**
   * Admin: Create service category.
   */
  async createServiceCategory(input: CreateServiceCategoryInput) {
    return prisma.serviceCategory.create({
      data: {
        name: input.name,
        icon: input.icon ?? null,
      },
    });
  }

  /**
   * Admin: Update service category.
   */
  async updateServiceCategory(id: number, input: UpdateServiceCategoryInput) {
    const existing = await prisma.serviceCategory.findUnique({ where: { id } });
    if (!existing) {
      throw new AppError(404, "CATEGORY_NOT_FOUND", "Service category not found");
    }
    return prisma.serviceCategory.update({
      where: { id },
      data: {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.icon !== undefined && { icon: input.icon }),
      },
    });
  }

  /**
   * Admin: Delete service category.
   * Rejects with 409 CATEGORY_HAS_SERVICES if services exist.
   */
  async deleteServiceCategory(id: number) {
    const serviceCount = await prisma.service.count({ where: { categoryId: id } });
    if (serviceCount > 0) {
      throw new AppError(
        409,
        "CATEGORY_HAS_SERVICES",
        "Cannot delete service category that contains active services"
      );
    }
    await prisma.serviceCategory.delete({ where: { id } });
    return { success: true };
  }

  /**
   * Admin: Create service under a category.
   */
  async createService(input: CreateServiceInput) {
    const category = await prisma.serviceCategory.findUnique({
      where: { id: input.categoryId },
    });
    if (!category) {
      throw new AppError(404, "CATEGORY_NOT_FOUND", "Service category not found");
    }

    const duplicate = await prisma.service.findUnique({
      where: {
        categoryId_name: {
          categoryId: input.categoryId,
          name: input.name,
        },
      },
    });
    if (duplicate) {
      throw new AppError(409, "DUPLICATE_SERVICE", "A service with this name already exists in this category");
    }

    return prisma.service.create({
      data: {
        categoryId: input.categoryId,
        name: input.name,
        description: input.description ?? null,
      },
      include: {
        category: true,
      },
    });
  }

  /**
   * Admin: Update service.
   */
  async updateService(id: number, input: UpdateServiceInput) {
    const existing = await prisma.service.findUnique({ where: { id } });
    if (!existing) {
      throw new AppError(404, "SERVICE_NOT_FOUND", "Service not found");
    }
    return prisma.service.update({
      where: { id },
      data: {
        ...(input.categoryId !== undefined && { categoryId: input.categoryId }),
        ...(input.name !== undefined && { name: input.name }),
        ...(input.description !== undefined && { description: input.description }),
      },
      include: {
        category: true,
      },
    });
  }

  /**
   * Admin: Delete service.
   * Rejects with 409 SERVICE_IN_USE if any company catalog uses it.
   */
  async deleteService(id: number) {
    const inUseCount = await prisma.companyService.count({ where: { serviceId: id } });
    if (inUseCount > 0) {
      throw new AppError(
        409,
        "SERVICE_IN_USE",
        "Cannot delete service that is in use by vendors in their catalog"
      );
    }
    await prisma.service.delete({ where: { id } });
    return { success: true };
  }

  /**
   * Vendor: Add service to own catalog.
   */
  async addCompanyService(vendorUserId: number, input: AddCompanyServiceInput) {
    const service = await prisma.service.findUnique({ where: { id: input.serviceId } });
    if (!service) {
      throw new AppError(404, "SERVICE_NOT_FOUND", "Service not found in catalog");
    }

    const existing = await prisma.companyService.findUnique({
      where: {
        companyId_serviceId: {
          companyId: vendorUserId,
          serviceId: input.serviceId,
        },
      },
    });

    if (existing) {
      throw new AppError(409, "DUPLICATE_CATALOG_ITEM", "Service is already in your company catalog");
    }

    return prisma.companyService.create({
      data: {
        companyId: vendorUserId,
        serviceId: input.serviceId,
        pricingReference: input.pricingReference ?? null,
        description: input.description ?? null,
        isAvailable: input.isAvailable ?? true,
      },
      include: {
        service: {
          include: { category: true },
        },
      },
    });
  }

  /**
   * Vendor: List own catalog services.
   */
  async listCompanyServices(vendorUserId: number) {
    return prisma.companyService.findMany({
      where: { companyId: vendorUserId },
      include: {
        service: {
          include: { category: true },
        },
      },
      orderBy: { id: "asc" },
    });
  }

  /**
   * Vendor: Update catalog service.
   */
  async updateCompanyService(vendorUserId: number, itemId: number, input: UpdateCompanyServiceInput) {
    const item = await prisma.companyService.findUnique({ where: { id: itemId } });
    if (!item || item.companyId !== vendorUserId) {
      throw new AppError(404, "CATALOG_ITEM_NOT_FOUND", "Catalog item not found");
    }

    return prisma.companyService.update({
      where: { id: itemId },
      data: {
        ...(input.pricingReference !== undefined && { pricingReference: input.pricingReference }),
        ...(input.description !== undefined && { description: input.description }),
        ...(input.isAvailable !== undefined && { isAvailable: input.isAvailable }),
      },
      include: {
        service: {
          include: { category: true },
        },
      },
    });
  }

  /**
   * Vendor: Delete catalog service.
   */
  async deleteCompanyService(vendorUserId: number, itemId: number) {
    const item = await prisma.companyService.findUnique({ where: { id: itemId } });
    if (!item || item.companyId !== vendorUserId) {
      throw new AppError(404, "CATALOG_ITEM_NOT_FOUND", "Catalog item not found");
    }

    await prisma.companyService.delete({ where: { id: itemId } });
    return { success: true };
  }

  /**
   * Public: List verified execution companies with optional serviceId, categoryId, location, search filters.
   */
  async listPublicCompanies(query: PublicCompaniesQuery) {
    const where: any = {
      verificationStatus: "VERIFIED",
      ...(query.location && { location: { contains: query.location } }),
      ...(query.search && { companyName: { contains: query.search } }),
      ...(query.serviceId || query.categoryId
        ? {
            services: {
              some: {
                isAvailable: true,
                ...(query.serviceId && { serviceId: query.serviceId }),
                ...(query.categoryId && { service: { categoryId: query.categoryId } }),
              },
            },
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      prisma.executionCompany.findMany({
        where,
        select: {
          userId: true,
          companyName: true,
          contactPerson: true,
          location: true,
          serviceAreasJson: true,
          services: {
            where: { isAvailable: true },
            select: {
              id: true,
              serviceId: true,
              pricingReference: true,
              service: {
                select: {
                  name: true,
                  category: { select: { name: true } },
                },
              },
            },
          },
        },
        orderBy: { userId: "asc" },
        ...toSkipTake(query),
      }),
      prisma.executionCompany.count({ where }),
    ]);

    return {
      items: rows.map((c) => ({
        id: c.userId,
        companyName: c.companyName,
        contactPerson: c.contactPerson,
        location: c.location,
        serviceAreas: c.serviceAreasJson,
        verified: true,
        services: c.services.map((s) => ({
          id: s.id,
          serviceId: s.serviceId,
          serviceName: s.service.name,
          categoryName: s.service.category.name,
          pricingReference: s.pricingReference,
        })),
      })),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
      },
    };
  }

  /**
   * Company profile endpoint:
   * - Public only if VERIFIED.
   * - If PENDING, REVISION_REQUESTED, or REJECTED: only owner and admin can view; everyone else gets 404.
   * - Never exposes file paths or rejection reasons publicly.
   */
  async getCompanyProfile(companyId: number, requestingUser?: AuthenticatedUser) {
    const company = await prisma.executionCompany.findUnique({
      where: { userId: companyId },
      include: {
        services: {
          where: { isAvailable: true },
          include: {
            service: {
              include: { category: true },
            },
          },
        },
      },
    });

    if (!company) {
      throw new AppError(404, "COMPANY_NOT_FOUND", "Company not found");
    }

    const isOwner = requestingUser && requestingUser.id === companyId;
    const isAdmin = requestingUser && requestingUser.role === "ADMIN";

    if (company.verificationStatus !== "VERIFIED" && !isOwner && !isAdmin) {
      throw new AppError(404, "COMPANY_NOT_FOUND", "Company not found");
    }

    // Rating summary for company
    const reviewStats = await prisma.review.aggregate({
      where: { companyId },
      _avg: { ratingOverall: true },
      _count: { id: true },
    });
    const ratingAverage = reviewStats._avg.ratingOverall != null
      ? Number(reviewStats._avg.ratingOverall.toFixed(1))
      : null;
    const reviewsCount = reviewStats._count.id;

    return {
      id: company.userId,
      companyName: company.companyName,
      contactPerson: company.contactPerson,
      location: company.location,
      serviceAreas: company.serviceAreasJson,
      verified: company.verificationStatus === "VERIFIED",
      ratingAverage,
      reviewsCount,
      ...((isOwner || isAdmin) && {
        verificationStatus: company.verificationStatus,
        rejectionReason: company.rejectionReason,
        kycSubmittedAt: company.kycSubmittedAt,
        reviewedAt: company.reviewedAt,
      }),
      catalog: company.services.map((cs) => ({
        id: cs.id,
        serviceId: cs.serviceId,
        serviceName: cs.service.name,
        categoryName: cs.service.category.name,
        pricingReference: cs.pricingReference,
        description: cs.description,
        isAvailable: cs.isAvailable,
      })),
    };
  }
}

export const marketplaceService = new MarketplaceService();
