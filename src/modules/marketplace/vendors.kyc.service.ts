import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { prisma } from "../../lib/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../common/errors.js";
import { toSkipTake, type PageMeta } from "../../common/pagination.js";
import type { AuthenticatedUser } from "../../common/middleware/authenticate.js";
import { detectFileType } from "./magicBytes.js";
import type {
  AdminCompaniesQuery,
  KycReviewInput,
} from "./marketplace.schemas.js";
import { notificationsService } from "../notifications/notifications.service.js";
import { notificationTemplates } from "../notifications/notifications.templates.js";
import { NotificationType } from "../notifications/notifications.types.js";

export class VendorsKycService {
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

    const where: Prisma.ExecutionCompanyWhereInput = { verificationStatus: status };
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
        orderBy: [{ kycSubmittedAt: "desc" }, { userId: "desc" }],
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
}

export const vendorsKycService = new VendorsKycService();
