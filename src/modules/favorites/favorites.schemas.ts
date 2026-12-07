import { z } from "zod";
import { extendedPaginationFields } from "../../common/pagination.js";

export const listFavoritesQuerySchema = z.object({
  ...extendedPaginationFields,
});

export type ListFavoritesQuery = z.infer<typeof listFavoritesQuerySchema>;

