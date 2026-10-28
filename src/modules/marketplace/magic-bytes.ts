import { AppError } from "../../common/errors.js";

export interface FileTypeInfo {
  ext: string;
  mimeType: string;
}

/**
 * Validates file magic bytes. Accepts only PDF, PNG, and JPEG.
 * Throws 400 INVALID_FILE_TYPE if magic bytes do not match.
 */
export function detectFileType(buffer: Buffer): FileTypeInfo {
  if (!buffer || buffer.length < 3) {
    throw new AppError(
      400,
      "INVALID_FILE_TYPE",
      "Invalid or empty file. Only PDF, PNG, and JPEG files are accepted based on file contents."
    );
  }

  // 1. PDF: starts with %PDF- (hex: 25 50 44 46 2d)
  if (
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return { ext: ".pdf", mimeType: "application/pdf" };
  }

  // 2. PNG: starts with 89 50 4e 47 0d 0a 1a 0a
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: ".png", mimeType: "image/png" };
  }

  // 3. JPEG: starts with ff d8 ff
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: ".jpg", mimeType: "image/jpeg" };
  }

  throw new AppError(
    400,
    "INVALID_FILE_TYPE",
    "Invalid file content. Only real PDF, PNG, and JPEG files are accepted based on file magic bytes."
  );
}
