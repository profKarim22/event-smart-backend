import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import type { RoleName } from "../../generated/prisma/client.js";
import type { UpdateMeInput } from "./users.schemas.js";

export class UsersService {
  /**
   * Retrieve current user profile and role details.
   */
  async getMe(userId: number) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        phone: true,
        status: true,
        emailVerifiedAt: true,
        createdAt: true,
        updatedAt: true,
        role: {
          select: {
            id: true,
            name: true,
          },
        },
        customer: true,
        organizer: true,
        executionCompany: true,
      },
    });

    if (!user) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }

    // Return the user with role name and role-relevant profile
    let profile: unknown = null;
    if (user.role.name === "ATTENDEE") {
      profile = user.customer;
    } else if (user.role.name === "ORGANIZER") {
      profile = user.organizer;
    } else if (user.role.name === "VENDOR") {
      profile = user.executionCompany;
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      phone: user.phone,
      status: user.status,
      role: user.role.name,
      emailVerifiedAt: user.emailVerifiedAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      profile,
      // Also provide the raw profile objects for full clarity
      customer: user.customer,
      organizer: user.organizer,
      executionCompany: user.executionCompany,
    };
  }

  /**
   * Update current user details and role-specific profile fields.
   */
  async updateMe(userId: number, role: RoleName, input: UpdateMeInput) {
    await prisma.$transaction(async (tx) => {
      // 1. Update base user fields
      const userUpdate: { name?: string; phone?: string | null } = {};
      if (input.name !== undefined) userUpdate.name = input.name;
      if (input.phone !== undefined) userUpdate.phone = input.phone;

      if (Object.keys(userUpdate).length > 0) {
        await tx.user.update({
          where: { id: userId },
          data: userUpdate,
        });
      }

      // 2. Update role-specific profile fields
      if (role === "ATTENDEE") {
        const customerData: { preferencesJson?: any; city?: string | null } = {};
        if (input.preferencesJson !== undefined) {
          customerData.preferencesJson = input.preferencesJson;
        }
        if (input.city !== undefined) {
          customerData.city = input.city;
        }

        if (Object.keys(customerData).length > 0) {
          await tx.customer.upsert({
            where: { userId },
            create: { userId, ...customerData },
            update: customerData,
          });
        }
      } else if (role === "ORGANIZER") {
        const organizerData: {
          organizationName?: string;
          bio?: string | null;
          website?: string | null;
          logoPath?: string | null;
        } = {};
        if (input.organizationName !== undefined) {
          organizerData.organizationName = input.organizationName;
        }
        if (input.bio !== undefined) {
          organizerData.bio = input.bio;
        }
        if (input.website !== undefined) {
          organizerData.website = input.website;
        }
        if (input.logoPath !== undefined) {
          organizerData.logoPath = input.logoPath;
        }

        if (Object.keys(organizerData).length > 0) {
          await tx.organizer.upsert({
            where: { userId },
            create: {
              userId,
              organizationName: input.organizationName ?? input.name ?? "Organization",
              ...organizerData,
            },
            update: organizerData,
          });
        }
      } else if (role === "VENDOR") {
        const companyData: {
          companyName?: string;
          contactPerson?: string;
          location?: string;
          serviceAreasJson?: any;
          commercialRegisterPath?: string | null;
          taxCardPath?: string | null;
        } = {};
        if (input.companyName !== undefined) companyData.companyName = input.companyName;
        if (input.contactPerson !== undefined) companyData.contactPerson = input.contactPerson;
        if (input.location !== undefined) companyData.location = input.location;
        if (input.serviceAreasJson !== undefined) companyData.serviceAreasJson = input.serviceAreasJson;
        if (input.commercialRegisterPath !== undefined) {
          companyData.commercialRegisterPath = input.commercialRegisterPath;
        }
        if (input.taxCardPath !== undefined) companyData.taxCardPath = input.taxCardPath;

        if (Object.keys(companyData).length > 0) {
          await tx.executionCompany.upsert({
            where: { userId },
            create: {
              userId,
              companyName: input.companyName ?? input.name ?? "Company",
              contactPerson: input.contactPerson ?? input.name ?? "Contact Person",
              location: input.location ?? "Not specified",
              ...companyData,
            },
            update: companyData,
          });
        }
      }
    });

    return this.getMe(userId);
  }
}

export const usersService = new UsersService();
