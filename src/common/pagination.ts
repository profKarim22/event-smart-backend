import { z } from "zod";

export const MAX_PAGE_LIMIT = 50;
export const DEFAULT_PAGE_LIMIT = 20;

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT),
});

/** Reusable pagination query fields (limit up to 100, positive integers). */
export const extendedPaginationFields = {
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(DEFAULT_PAGE_LIMIT),
};

export type Pagination = z.infer<typeof paginationSchema>;

export interface PageMeta {
  page: number;
  limit: number;
  total: number;
  externalResults?: unknown[];
}

export function toSkipTake({ page, limit }: Pagination) {
  return { skip: (page - 1) * limit, take: limit };
}

/** Route param `:id` parser (positive integer). */
export const idParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});
