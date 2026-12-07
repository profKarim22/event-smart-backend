import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { Prisma } from "../../generated/prisma/client.js";
import type {
  CreateCategoryInput,
  UpdateCategoryInput,
  VenuesQuery,
  CreateVenueInput,
} from "./categories.schemas.js";

import { sanitizeSingleLineText as sanitizeVenueText } from "../../common/sanitize.js";

const PUBLIC_VENUE_SELECT = {
  id: true,
  name: true,
  address: true,
  city: true,
  latitude: true,
  longitude: true,
  capacity: true,
} satisfies Prisma.VenueSelect;

export class CategoriesService {
  async listCategories() {
    return prisma.eventCategory.findMany({
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
  }

  async getCategoryById(id: number) {
    const category = await prisma.eventCategory.findUnique({
      where: { id },
    });
    if (!category) {
      throw new AppError(404, "CATEGORY_NOT_FOUND", `Category ${id} not found`);
    }
    return category;
  }

  async createCategory(input: CreateCategoryInput) {
    const existing = await prisma.eventCategory.findUnique({
      where: { slug: input.slug },
    });
    if (existing) {
      throw new AppError(
        409,
        "CATEGORY_SLUG_EXISTS",
        `Category slug "${input.slug}" already exists`
      );
    }

    return prisma.eventCategory.create({
      data: {
        name: input.name,
        slug: input.slug,
        icon: input.icon ?? null,
      },
    });
  }

  async updateCategory(id: number, input: UpdateCategoryInput) {
    await this.getCategoryById(id);

    if (input.slug) {
      const existing = await prisma.eventCategory.findFirst({
        where: { slug: input.slug, NOT: { id } },
      });
      if (existing) {
        throw new AppError(
          409,
          "CATEGORY_SLUG_EXISTS",
          `Category slug "${input.slug}" already exists`
        );
      }
    }

    return prisma.eventCategory.update({
      where: { id },
      data: input,
    });
  }

  async deleteCategory(id: number) {
    await this.getCategoryById(id);

    const eventCount = await prisma.event.count({
      where: { categoryId: id },
    });
    if (eventCount > 0) {
      throw new AppError(
        409,
        "CATEGORY_HAS_EVENTS",
        `Cannot delete category with ${eventCount} associated event(s)`
      );
    }

    await prisma.eventCategory.delete({
      where: { id },
    });

    return { message: "Category deleted successfully" };
  }

  async listVenues(query: VenuesQuery) {
    return prisma.venue.findMany({
      where: {
        ...(query.city && { city: { contains: query.city } }),
      },
      select: PUBLIC_VENUE_SELECT,
      orderBy: [{ city: "asc" }, { name: "asc" }, { id: "asc" }],
    });
  }

  async createVenue(userId: number, input: CreateVenueInput) {
    const name = sanitizeVenueText(input.name);
    const address = sanitizeVenueText(input.address);
    const city = sanitizeVenueText(input.city);

    if (name.length < 2 || name.length > 200) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Venue name must be 2..200 characters after sanitization"
      );
    }
    if (address.length < 2 || address.length > 255) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Venue address must be 2..255 characters after sanitization"
      );
    }
    if (city.length < 2 || city.length > 100) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Venue city must be 2..100 characters after sanitization"
      );
    }

    const existing = await prisma.venue.findFirst({
      where: { name, city },
      select: PUBLIC_VENUE_SELECT,
    });
    if (existing) {
      return { venue: existing, created: false };
    }

    try {
      const venue = await prisma.venue.create({
        data: {
          name,
          address,
          city,
          capacity: input.capacity ?? null,
          latitude: input.latitude ?? null,
          longitude: input.longitude ?? null,
          createdById: userId,
        },
        select: PUBLIC_VENUE_SELECT,
      });
      return { venue, created: true };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        const winner = await prisma.venue.findFirst({
          where: { name, city },
          select: PUBLIC_VENUE_SELECT,
        });
        if (winner) {
          return { venue: winner, created: false };
        }
      }
      throw err;
    }
  }
}

export const categoriesService = new CategoriesService();
