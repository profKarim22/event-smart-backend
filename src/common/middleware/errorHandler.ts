import crypto from "node:crypto";
import type { ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { AppError } from "../errors.js";
import { fail } from "../response.js";

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const existingReqId =
    (req as any)?.requestId ||
    (typeof res.getHeader === "function" ? res.getHeader("X-Request-Id") : undefined);
  const requestId =
    typeof existingReqId === "string" && existingReqId.length > 0
      ? existingReqId
      : crypto.randomUUID();

  if (typeof res.setHeader === "function") {
    res.setHeader("X-Request-Id", requestId);
  }

  const isProduction = process.env.NODE_ENV === "production";

  if (err instanceof AppError) {
    if (isProduction && err.statusCode >= 500) {
      console.error(`[Error][requestId=${requestId}]`, err);
      res
        .status(500)
        .json(
          fail(
            "INTERNAL_ERROR",
            "An unexpected internal error occurred",
            null,
            requestId
          )
        );
      return;
    }
    res
      .status(err.statusCode)
      .json(fail(err.code, err.message, err.data ?? null, requestId));
    return;
  }

  if (err instanceof ZodError) {
    const message = err.issues
      .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
      .join("; ");
    res.status(400).json(fail("VALIDATION_ERROR", message, null, requestId));
    return;
  }

  // Payload too large from express.json({ limit: "100kb" })
  if (
    err &&
    typeof err === "object" &&
    ((err as any).type === "entity.too.large" ||
      (err as any).status === 413 ||
      (err as any).statusCode === 413)
  ) {
    res
      .status(413)
      .json(
        fail(
          "PAYLOAD_TOO_LARGE",
          "Request body exceeds the 100kb size limit",
          null,
          requestId
        )
      );
    return;
  }

  // Malformed JSON body from express.json()
  if (err instanceof SyntaxError && "body" in err) {
    res
      .status(400)
      .json(
        fail("INVALID_JSON", "Request body contains invalid JSON", null, requestId)
      );
    return;
  }

  // Multer upload errors (e.g. LIMIT_FILE_SIZE)
  if (err && typeof err === "object" && (err as any).name === "MulterError") {
    const multerErr = err as any;
    if (multerErr.code === "LIMIT_FILE_SIZE") {
      res
        .status(400)
        .json(fail("FILE_TOO_LARGE", "File size exceeds 5 MB limit", null, requestId));
      return;
    }
    res
      .status(400)
      .json(
        fail(
          "UPLOAD_ERROR",
          multerErr.message || "File upload error",
          null,
          requestId
        )
      );
    return;
  }

  console.error(`[Error][requestId=${requestId}]`, err);

  if (isProduction) {
    res
      .status(500)
      .json(
        fail(
          "INTERNAL_ERROR",
          "An unexpected internal error occurred",
          null,
          requestId
        )
      );
    return;
  }

  const devMessage =
    err instanceof Error && err.message ? err.message : "Something went wrong";
  res.status(500).json(fail("INTERNAL_ERROR", devMessage, null, requestId));
};
