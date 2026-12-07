import jwt from "jsonwebtoken";
import QRCode from "qrcode";
import { env } from "../config/env.js";
import { AppError } from "../common/errors.js";

export interface QrTokenPayload {
  tid: number;
  eid: number;
  code: string;
}

/**
 * Signs a tamper-proof QR code token using HS256 and QR_SIGNING_SECRET.
 * No expiry in the token itself; validity is checked against DB at check-in time.
 */
export function signQrToken(payload: QrTokenPayload): string {
  return jwt.sign(payload, env.QR_SIGNING_SECRET, { algorithm: "HS256" });
}

/**
 * Verifies a QR token against QR_SIGNING_SECRET.
 * Throws 400 INVALID_QR_TOKEN if forged or malformed.
 */
export function verifyQrToken(token: string): QrTokenPayload {
  try {
    const decoded = jwt.verify(token, env.QR_SIGNING_SECRET, {
      algorithms: ["HS256"],
    }) as QrTokenPayload;

    if (!decoded.tid || !decoded.eid || !decoded.code) {
      throw new Error("Missing required QR payload fields");
    }

    return {
      tid: decoded.tid,
      eid: decoded.eid,
      code: decoded.code,
    };
  } catch {
    throw new AppError(
      400,
      "INVALID_QR_TOKEN",
      "QR token verification failed: invalid or forged token"
    );
  }
}

/**
 * Generates an on-demand PNG Data URL from a QR token.
 */
export async function generateQrDataUrl(token: string): Promise<string> {
  return QRCode.toDataURL(token, {
    errorCorrectionLevel: "M",
    margin: 2,
    width: 300,
  });
}
