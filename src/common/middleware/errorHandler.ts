import type { ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { AppError } from "../errors.js";
import { fail } from "../response.js";

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof AppError) {
    res.status(err.statusCode).json(fail(err.code, err.message, err.data ?? null));
    return;
  }

  if (err instanceof ZodError) {
    const message = err.issues
      .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
      .join("; ");
    res.status(400).json(fail("VALIDATION_ERROR", message));
    return;
  }

  // Malformed JSON body from express.json()
  if (err instanceof SyntaxError && "body" in err) {
    res.status(400).json(fail("INVALID_JSON", "Request body contains invalid JSON"));
    return;
  }

  // Multer upload errors (e.g. LIMIT_FILE_SIZE)
  if (err && typeof err === "object" && (err as any).name === "MulterError") {
    const multerErr = err as any;
    if (multerErr.code === "LIMIT_FILE_SIZE") {
      res.status(400).json(fail("FILE_TOO_LARGE", "File size exceeds 5 MB limit"));
      return;
    }
    res.status(400).json(fail("UPLOAD_ERROR", multerErr.message || "File upload error"));
    return;
  }


  console.error(err);
  res.status(500).json(fail("INTERNAL_SERVER_ERROR", "Something went wrong"));
};
