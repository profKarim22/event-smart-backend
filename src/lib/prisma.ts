import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "../generated/prisma/client.js";
import { env } from "../config/env.js";

// Prisma 7 requires a driver adapter. For MySQL the official adapter is @prisma/adapter-mariadb.
// We derive the pool config from DATABASE_URL so there is a single source of truth.
const url = new URL(env.DATABASE_URL);

const adapter = new PrismaMariaDb({
  host: url.hostname,
  port: url.port ? Number(url.port) : 3306,
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: url.pathname.replace(/^\//, ""),
  connectionLimit: 15,
  // MySQL 8 users default to caching_sha2_password. Over a non-SSL connection, the first login
  // after a server restart needs the server's RSA public key. Allow fetching it locally only;
  // in production use SSL instead (public key retrieval is open to MITM key substitution).
  allowPublicKeyRetrieval: env.NODE_ENV !== "production",
});

export const prisma = new PrismaClient({ adapter });
