import type { Request, Response, NextFunction } from "express";
import { ok } from "../../common/response.js";
import {
  createRfqSchema,
  updateRfqSchema,
  queryRfqSchema,
  createQuotationSchema,
  updateQuotationSchema,
  queryQuotationsSchema,
  queryRfqQuotationsSchema,
  selectVendorSchema,
  queryServiceOrdersSchema,
  updateServiceOrderStatusSchema,
} from "./rfq.schemas.js";
import {
  createRfq,
  listRfqs,
  getRfqById,
  updateRfq,
  closeRfq,
} from "./rfq.service.js";
import {
  submitQuotation,
  updateQuotation,
  withdrawQuotation,
  listMyQuotations,
  getRfqQuotationsComparison,
} from "./quotations.service.js";
import {
  selectVendor,
  listServiceOrders,
  getServiceOrderById,
  updateServiceOrderStatus,
} from "./serviceOrders.service.js";

// ---------------------------------------------------------------------------
// RFQ Controllers
// ---------------------------------------------------------------------------

export async function handleCreateRfq(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const body = createRfqSchema.parse(req.body);
    const result = await createRfq(req.user!.id, body);
    res.status(201).json(ok(result));
  } catch (err) {
    next(err);
  }
}

export async function handleListRfqs(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const query = queryRfqSchema.parse(req.query);
    const result = await listRfqs(req.user as any, query);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
}

export async function handleGetRfqById(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const id = Number(req.params.id);
    const result = await getRfqById(id, req.user as any);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
}

export async function handleUpdateRfq(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const id = Number(req.params.id);
    const body = updateRfqSchema.parse(req.body);
    const result = await updateRfq(id, req.user!.id, body);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
}

export async function handleCloseRfq(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const id = Number(req.params.id);
    const result = await closeRfq(id, req.user!.id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
}

export async function handleGetRfqQuotations(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const id = Number(req.params.id);
    const query = queryRfqQuotationsSchema.parse(req.query);
    const result = await getRfqQuotationsComparison(id, req.user as any, query.sort);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
}

export async function handleSelectVendor(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const id = Number(req.params.id);
    const body = selectVendorSchema.parse(req.body);
    const result = await selectVendor(id, req.user!.id, body);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// Quotations Controllers
// ---------------------------------------------------------------------------

export async function handleSubmitQuotation(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const body = createQuotationSchema.parse(req.body);
    const result = await submitQuotation(req.user!.id, body);
    res.status(201).json(ok(result));
  } catch (err) {
    next(err);
  }
}

export async function handleUpdateQuotation(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const id = Number(req.params.id);
    const body = updateQuotationSchema.parse(req.body);
    const result = await updateQuotation(id, req.user!.id, body);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
}

export async function handleWithdrawQuotation(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const id = Number(req.params.id);
    const result = await withdrawQuotation(id, req.user!.id);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
}

export async function handleListMyQuotations(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const query = queryQuotationsSchema.parse(req.query);
    const result = await listMyQuotations(req.user!.id, query);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// Service Orders Controllers
// ---------------------------------------------------------------------------

export async function handleListServiceOrders(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const query = queryServiceOrdersSchema.parse(req.query);
    const result = await listServiceOrders(req.user as any, query);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
}

export async function handleGetServiceOrderById(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const id = Number(req.params.id);
    const result = await getServiceOrderById(id, req.user as any);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
}

export async function handleUpdateServiceOrderStatus(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const id = Number(req.params.id);
    const body = updateServiceOrderStatusSchema.parse(req.body);
    const result = await updateServiceOrderStatus(id, req.user as any, body.status);
    res.json(ok(result));
  } catch (err) {
    next(err);
  }
}
