import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import type {
  CreateCategoryInput,
  UpdateCategoryInput,
  VenuesQuery,
} from "./categories.schemas.js";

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
      throw new AppError(409, "CATEGORY_SLUG_EXISTS", `Category slug "${input.slug}" already exists`);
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
        throw new AppError(409, "CATEGORY_SLUG_EXISTS", `Category slug "${input.slug}" already exists`);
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
      orderBy: [{ city: "asc" }, { name: "asc" }, { id: "asc" }],
    });
  }
}

export const categoriesService = new CategoriesService();
