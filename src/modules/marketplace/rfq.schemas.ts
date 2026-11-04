import { z } from "zod";

// ---------------------------------------------------------------------------
// RFQ (Service Request) Schemas
// ---------------------------------------------------------------------------

export const createRfqSchema = z.object({
  eventId: z.coerce.number().int().positive("Event ID must be a positive integer"),
  serviceId: z.coerce.number().int().positive("Service ID must be a positive integer"),
  title: z.string().trim().min(3, "Title must be at least 3 characters").max(200, "Title cannot exceed 200 characters"),
  requirementsText: z.string().trim().min(10, "Requirements text must be at least 10 characters"),
  estimatedBudget: z.coerce.number().min(0, "Estimated budget cannot be negative").optional(),
  executionDate: z.string().datetime({ message: "Execution date must be a valid ISO 8601 datetime" }),
  quotationDeadline: z.string().datetime({ message: "Quotation deadline must be a valid ISO 8601 datetime" }),
});

export const updateRfqSchema = z.object({
  title: z.string().trim().min(3).max(200).optional(),
  requirementsText: z.string().trim().min(10).optional(),
  estimatedBudget: z.coerce.number().min(0, "Estimated budget cannot be negative").optional(),
  executionDate: z.string().datetime().optional(),
  quotationDeadline: z.string().datetime().optional(),
});

export const queryRfqSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
  status: z.enum(["OPEN", "CLOSED", "AWARDED", "EXPIRED"]).optional(),
});

// ---------------------------------------------------------------------------
// Quotation Schemas
// ---------------------------------------------------------------------------

export const createQuotationSchema = z.object({
  requestId: z.coerce.number().int().positive("Request ID must be a positive integer"),
  proposedPrice: z.coerce.number().gt(0, "Proposed price must be greater than zero"),
  scopeOfWork: z.string().trim().min(10, "Scope of work must be at least 10 characters"),
  deliveryDays: z.coerce.number().int().min(1, "Delivery days must be at least 1"),
  terms: z.string().trim().optional(),
  deliverables: z.any().optional(),
});

export const updateQuotationSchema = z.object({
  proposedPrice: z.coerce.number().gt(0, "Proposed price must be greater than zero").optional(),
  scopeOfWork: z.string().trim().min(10).optional(),
  deliveryDays: z.coerce.number().int().min(1).optional(),
  terms: z.string().trim().optional(),
  deliverables: z.any().optional(),
});

export const queryQuotationsSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
  status: z.enum(["PENDING", "ACCEPTED", "REJECTED", "EXPIRED", "WITHDRAWN"]).optional(),
});

export const queryRfqQuotationsSchema = z.object({
  sort: z.enum(["price", "deliveryDays", "rating"]).default("price"),
});

// ---------------------------------------------------------------------------
// Awarding Schema
// ---------------------------------------------------------------------------

export const selectVendorSchema = z.object({
  quotationId: z.coerce.number().int().positive("Quotation ID is required"),
  termsText: z.string().trim().optional(),
});

// ---------------------------------------------------------------------------
// Service Order Schemas
// ---------------------------------------------------------------------------

export const updateServiceOrderStatusSchema = z.object({
  status: z.enum(["PENDING", "ACCEPTED", "IN_PROGRESS", "COMPLETED", "CANCELLED"], {
    message: "Invalid service order status",
  }),
});

export const queryServiceOrdersSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
  status: z.enum(["PENDING", "ACCEPTED", "IN_PROGRESS", "COMPLETED", "CANCELLED"]).optional(),
});
