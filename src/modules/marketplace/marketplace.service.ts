import { prisma } from "../../lib/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../common/errors.js";
import { toSkipTake } from "../../common/pagination.js";
import type { AuthenticatedUser } from "../../common/middleware/authenticate.js";
import type {
  PublicCompaniesQuery,
  CreateServiceCategoryInput,
  UpdateServiceCategoryInput,
  CreateServiceInput,
  UpdateServiceInput,
  AddCompanyServiceInput,
  UpdateCompanyServiceInput,
} from "./marketplace.schemas.js";

export class MarketplaceService {
  async listServiceCategories() {
    return prisma.serviceCategory.findMany({
      include: {
        _count: { select: { services: true } },
        services: true,
      },
      orderBy: [{ name: "asc" }, { id: "asc" }],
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
      orderBy: [{ name: "asc" }, { id: "asc" }],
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
      throw new AppError(
        409,
        "DUPLICATE_SERVICE",
        "A service with this name already exists in this category"
      );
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
      throw new AppError(
        409,
        "DUPLICATE_CATALOG_ITEM",
        "Service is already in your company catalog"
      );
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
  async updateCompanyService(
    vendorUserId: number,
    itemId: number,
    input: UpdateCompanyServiceInput
  ) {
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
    const where: Prisma.ExecutionCompanyWhereInput = {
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
    const ratingAverage =
      reviewStats._avg.ratingOverall != null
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
