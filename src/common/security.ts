import crypto from "node:crypto";
import argon2 from "argon2";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

export interface AccessTokenPayload {
  sub: number;
  role: string;
}

/**
 * Hash a plain password using Argon2id.
 */
export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
  });
}

/**
 * Verify a plain password against an Argon2 hash.
 */
export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

/**
 * Generate a cryptographically secure random token (hex string).
 */
export function generateRandomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("hex");
}

/**
 * Compute SHA-256 hex digest of a token string.
 * We only ever store token hashes in the database.
 */
export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/**
 * Sign an access token JWT with user id (`sub`) and role.
 */
export function signAccessToken(userId: number, role: string): string {
  // Cast expiresIn to jwt.SignOptions['expiresIn']
  return jwt.sign(
    { sub: userId, role },
    env.JWT_SECRET,
    { expiresIn: env.JWT_ACCESS_EXPIRES_IN as jwt.SignOptions["expiresIn"] }
  );
}

/**
 * Verify and decode an access token JWT.
 */
export function verifyAccessToken(token: string): AccessTokenPayload {
  const decoded = jwt.verify(token, env.JWT_SECRET) as jwt.JwtPayload;
  if (!decoded || typeof decoded !== "object" || !decoded.sub) {
    throw new Error("Invalid token payload");
  }
  return {
    sub: Number(decoded.sub),
    role: String(decoded.role),
  };
}
