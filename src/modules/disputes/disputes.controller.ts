import type { Request, Response } from "express";
import { AppError } from "../../common/errors.js";
import { ok } from "../../common/response.js";

function parsePositiveInt(raw: unknown, label: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new AppError(400, "VALIDATION_ERROR", `Invalid ${label}`);
  }
  return n;
}
import {
  createDisputeSchema,
  queryDisputesSchema,
  resolveDisputeSchema,
} from "./disputes.schemas.js";
import {
  createDispute,
  listMyDisputes,
  getDisputeById,
  adminListDisputes,
  adminResolveDispute,
} from "./disputes.service.js";

function parseSchema<T>(
  schema: { safeParse: (input: unknown) => { success: boolean; data?: T; error?: { issues: Array<{ message: string; path: PropertyKey[] }> } } },
  input: unknown
): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      parsed.error?.issues.map((i) => i.message).join("; ") || "Validation error",
      parsed.error?.issues
    );
  }
  return parsed.data as T;
}

export async function postDispute(req: Request, res: Response) {
  const data = parseSchema(createDisputeSchema, req.body);
  const dispute = await createDispute(req.user!.id, data);
  res.status(201).json(ok(dispute, req.id));
}

export async function getMyDisputes(req: Request, res: Response) {
  const query = parseSchema(queryDisputesSchema, req.query);
  const result = await listMyDisputes(req.user!.id, query);
  res.json(ok(result.items, req.id, { pagination: result.pagination }));
}

export async function getDispute(req: Request, res: Response) {
  const id = parsePositiveInt(req.params.id, "dispute id");
  const dispute = await getDisputeById(req.user!.id, req.user!.role, id);
  res.json(ok(dispute, req.id));
}

export async function getAdminDisputes(req: Request, res: Response) {
  const query = parseSchema(queryDisputesSchema, req.query);
  const result = await adminListDisputes(query);
  res.json(ok(result.items, req.id, { pagination: result.pagination }));
}

export async function patchAdminDispute(req: Request, res: Response) {
  const id = parsePositiveInt(req.params.id, "dispute id");
  const data = parseSchema(resolveDisputeSchema, req.body);
  const updated = await adminResolveDispute(req.user!.id, id, data);
  res.json(ok(updated, req.id));
}
