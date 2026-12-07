# SmartEvent Backend

A modular-monolith REST & WebSocket backend for **SmartEvent** — an AI-assisted Event Management, Ticketing, QR Check-in, and B2B Vendor Logistics Marketplace platform.

---

## Architecture Overview

```mermaid
flowchart LR
  Client["Web / Mobile / Gate Scanner"] -->|HTTP REST /api/v1| Express["Express 5 API"]
  Client -->|WebSocket| SocketIO["Socket.IO (src/realtime/socket.ts)"]
  Express --> Modules["Domain Modules (Auth, Events, Bookings, Checkins, Marketplace, Notifications, Reviews, Favorites, Analytics, AI)"]
  Modules -->|Prisma 7 + mariadb adapter| MariaDB[("MariaDB 10.4 / MySQL 8")]
  Modules -->|X-Internal-Key + Circuit Breaker| AIService["AI Microservice / Stub (ai-stub/server.ts)"]
  Modules -.->|Fallback on timeout/5xx| Fallback["In-Process TS Fallback"]
  Modules -->|KYC PDF/PNG/JPEG| LocalDisk[("storage/kyc/")]
```

For detailed sequence diagrams and state machines, see [docs/architecture.md](docs/architecture.md).

## Project Structure

- `src/app.ts` & `src/server.ts` — Express 5 app assembly, Socket.IO (`/realtime`), and background sweepers.
- `src/common/` — Shared error handling, `ok()`/`fail()` envelopes, pagination, sanitization, security, and middleware (auth, RBAC, centralized rate limiters).
- `src/lib/` — External I/O adapters (`prisma.ts`, `mailer.ts`, `qr.ts`, `payments/paymentGateway.ts`).
- `src/docs/` — Modular OpenAPI 3.1 specification builder (`openapi.ts`, `openapi.helpers.ts`, `paths/*.paths.ts`).
- `src/modules/` — 14 domain modules (`ai`, `analytics`, `auth`, `bookings`, `categories`, `checkins`, `disputes`, `events`, `favorites`, `marketplace`, `notifications`, `reviews`, `speakers`, `users`) following `router -> controller -> service -> prisma` with a 450-line ceiling per handwritten `src/` file.
- `scripts/`, `prisma/`, `ai-stub/`, `docs/`, `requests/` — Verification suites, Prisma schema/migrations/seed, local AI stub, documentation/evidence packs, and `.http` request collections.

See [docs/code-structure.md](docs/code-structure.md) for layering rules, known cross-module couplings, naming conventions, and the "How to Add an Endpoint" checklist.

---

## Tech Stack

- **Runtime**: Node.js `>=24.21.0` (ESM, strict TypeScript 5)
- **Framework**: Express 5, Socket.IO 4, Helmet, CORS, Express Rate Limit
- **Validation**: Zod 4 + OpenAPI 3.1 (`swagger-ui-express`)
- **Database / ORM**: MariaDB 10.4 (or MySQL 8) with Prisma 7 (`@prisma/adapter-mariadb`)
- **Auth & Security**: Argon2id password hashing, JWT access tokens, SHA-256 opaque refresh tokens, HMAC-SHA256 signed QR tokens

---

## Prerequisites

- **Node.js**: `v24.21.0` or newer (`node -v`)
- **Database**: MariaDB 10.4+ (e.g., XAMPP MariaDB) or MySQL 8.0+

---

## Setup & Running Locally

1. **Clone the repository and install dependencies**:
   ```bash
   git clone <repo-url> smartevent-backend
   cd smartevent-backend
   npm ci
   ```

2. **Create `.env` from `.env.example`**:
   ```bash
   cp .env.example .env
   ```
   Edit `.env` and ensure `DATABASE_URL`, `JWT_SECRET`, `QR_SIGNING_SECRET`, and `ADMIN_PASSWORD` are set. For local development, `MAILER=console` prints email verification and password reset tokens to stdout.

3. **Create the database and user** (skip if already created):
   ```sql
   CREATE DATABASE IF NOT EXISTS smartevent CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   CREATE USER IF NOT EXISTS 'smartevent'@'localhost' IDENTIFIED BY 'smartevent';
   GRANT ALL PRIVILEGES ON smartevent.* TO 'smartevent'@'localhost';
   FLUSH PRIVILEGES;
   ```

4. **Apply migrations and seed the database**:
   ```bash
   npx prisma migrate deploy
   npm run db:seed
   ```

5. **Run the API server and (optionally) the AI stub**:
   ```bash
   # Terminal 1: Start API in watch mode
   npm run dev

   # Terminal 2: Start deterministic AI microservice stub on port 8000
   npm run ai:stub
   ```

6. **Run verification suites**:
   ```bash
   npm run build
   npm run verify:smoke
   npm run verify:security
   npm run verify:docs
   ```
   To run all 18 verification suites (**935 PASS, 0 FAIL** across `verify:all`, isolated to `smartevent_test`):
   ```bash
   npm run verify:all
   ```

---

## Environment Variables (`src/config/env.ts`)

| Variable | Default | Required in Production | Meaning |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | `development` | Yes (`production`) | Runtime mode: `development`, `test`, or `production`. |
| `PORT` | `4000` | No | HTTP & Socket.IO listening port. |
| `DATABASE_URL` | *(none)* | Yes | MySQL/MariaDB connection string starting with `mysql://`. |
| `TEST_DATABASE_URL` | `.../smartevent_test` | No | Isolated test database URL (`smartevent_test` only); used automatically by `test:db:reset` and all `verify:*` suites. |
| `JWT_SECRET` | *(none)* | Yes (`>= 32` chars) | HMAC secret for signing JWT access tokens (must differ from `QR_SIGNING_SECRET`). |
| `JWT_ACCESS_EXPIRES_IN` | `15m` | No | Access token TTL. |
| `REFRESH_TOKEN_DAYS` | `30` | No | Opaque refresh token lifetime in days. |
| `APP_BASE_URL` | `http://localhost:4000` | No | Base URL used in verification and password reset links. |
| `FRONTEND_URL` | `http://localhost:5173` (dev/test) / *(none)* (prod) | Yes (`https://`) | Frontend base URL used to build `shareUrl` on public `GET /api/v1/events/:id` responses. |
| `ADMIN_EMAIL` | *(optional)* | No (for seed) | Initial admin email used by `prisma/seed.ts`. |
| `ADMIN_PASSWORD` | *(optional)* | Yes for seed (`>= 12` chars) | Initial admin password; production seed rejects known defaults. |
| `QR_SIGNING_SECRET` | *(none)* | Yes (`>= 32` chars) | HMAC-SHA256 secret for signing and verifying QR ticket tokens. |
| `BOOKING_HOLD_MINUTES` | `15` | No | Unpaid `PENDING` booking hold expiration in minutes. |
| `MAX_TICKETS_PER_BOOKING` | `10` | No | Maximum total ticket quantity per booking request. |
| `CHECKIN_OPENS_BEFORE_MINUTES` | `120` | No | Minutes before `event.startAt` when gate check-in opens. |
| `AI_ENABLED` | `true` | No | Enables outbound calls to `AI_SERVICE_URL`; if `false`, uses fallback directly. |
| `AI_SERVICE_URL` | `http://localhost:8000/internal/v1` | No | Internal AI microservice base URL. |
| `AI_SERVICE_API_KEY` | `dev-ai-internal-key-secret` | Yes (`>= 32` chars) | Shared secret sent in `X-Internal-Key` header; dev default rejected in production. |
| `AI_TIMEOUT_MS` | `3000` | No | Per-request timeout to AI service before falling back. |
| `AI_BREAKER_FAILURES` | `5` | No | Consecutive AI failures before opening the circuit breaker. |
| `AI_BREAKER_COOLDOWN_MS` | `30000` | No | Circuit breaker open cooldown window in milliseconds. |
| `AI_STUB_MODE_PASSTHROUGH` | `false` | No | Allows forwarding `X-Stub-Mode` header only when `NODE_ENV !== "production"`. |
| `CORS_ORIGINS` | `http://localhost:5173` (dev) / `""` (prod) | No | Comma-separated CORS allowlist (`*` is forbidden). Empty disables cross-origin access. |
| `MAILER` | `console` | Yes (`smtp` unless allowed) | Email transport (`console` or `smtp`). |
| `MAILER_ALLOW_CONSOLE` | `false` | No | Explicitly permits `MAILER=console` in production (tokens are redacted). |
| `API_DOCS_ENABLED` | `false` | No | Serves `/api/docs` and `/api/docs.json` in production when `true`. |
| `EXTERNAL_SEARCH_ENABLED` | `false` | No | Enables conditional external event fallback when `GET /events?q=...` returns fewer than `EXTERNAL_SEARCH_MIN_RESULTS` internal results. |
| `EXTERNAL_SEARCH_MIN_RESULTS` | `3` | No | Minimum internal search total before calling `ExternalEventProvider`. |
| `EXTERNAL_SEARCH_TIMEOUT_MS` | `2000` | No | Timeout in milliseconds for external event provider calls. |
| `TRUST_PROXY` | `false` | No | Express `trust proxy` setting (`false`, `true`, or hop count integer). |

---

## Available `npm` Scripts (`package.json`)

| Script | Command | Purpose |
| :--- | :--- | :--- |
| `dev` | `tsx watch src/server.ts` | Start development server with hot reload. |
| `build` | `tsc` | Compile TypeScript (`src/`) into `dist/` with strict flags. |
| `typecheck:scripts` | `tsc -p tsconfig.scripts.json --noEmit` | Type-check `scripts/`, `prisma/`, and `ai-stub/`. |
| `lint` / `lint:fix` | `eslint src --max-warnings 35` | Lint `src/` with `typescript-eslint` and the explicit-`any` warning ratchet. |
| `format` / `format:check` | `prettier --write` / `--check` | Format or verify Prettier code style across `src/`, `scripts/`, `prisma/`, `ai-stub/`. |
| `check:cycles` | `npx --yes madge --circular ... src` | Verify zero circular imports in handwritten `src/`. |
| `check` | `build && typecheck:scripts && lint && format:check && check:cycles` | Full static quality gate. |
| `start` | `node dist/server.js` | Run compiled production entrypoint. |
| `prisma:migrate` | `prisma migrate dev` | Create and apply development migrations. |
| `prisma:studio` | `prisma studio` | Open Prisma visual database browser. |
| `prisma:generate` | `prisma generate` | Regenerate Prisma Client into `src/generated/prisma`. |
| `db:check` | `tsx src/scripts/db-check.ts` | Verify MariaDB/MySQL connectivity and version. |
| `db:seed` | `prisma db seed` | Idempotently seed roles, permissions, categories, venues, services, and admin. |
| `docs:ai` | `tsx scripts/generate-ai-docs.ts` | Regenerate `docs/ai-contract.schemas.json`. |
| `ai:stub` | `tsx ai-stub/server.ts` | Run the deterministic AI microservice stub on port 8000. |
| `test:db:reset` | `tsx scripts/test-db-reset.ts` | Drop/recreate `smartevent_test`, apply migrations, and run base seed. |
| `verify:events` | `tsx scripts/verify-events.ts` | Verify categories, venues, events, schedules, speakers, sponsors, ticket types, cancel cascade. |
| `verify:bookings` | `tsx scripts/verify-bookings.ts` | Verify bookings, stock concurrency, mock payments, cancellations, waiting list. |
| `verify:checkin` | `tsx scripts/verify-checkin.ts` | Verify signed QR check-in, replay protection, attendance, latency. |
| `verify:vendors` | `tsx scripts/verify-vendors.ts` | Verify vendor onboarding, KYC, catalog, public `/companies` list. |
| `verify:admin` | `tsx scripts/verify-admin-users.ts` | Verify admin user listing and suspension/reactivation. |
| `verify:compat` | `tsx scripts/verify-compat.ts` | Verify MariaDB 10.4 compatibility and schema constraints. |
| `verify:marketplace` | `tsx scripts/verify-marketplace.ts` | Verify RFQs, quotations, award races, contracts, service orders. |
| `verify:notifications` | `tsx scripts/verify-notifications.ts` | Verify notifications, preferences, waiting-list alerts, mailer isolation, Socket.IO. |
| `verify:smoke` | `tsx scripts/smoke-built.ts` | Smoke test compiled `node dist/server.js` entrypoint. |
| `verify:engagement` | `tsx scripts/verify-engagement.ts` | Verify event/vendor reviews, ratings, and favorites concurrency. |
| `verify:dashboards` | `tsx scripts/verify-dashboards.ts` | Verify organizer, vendor, and admin analytics dashboards. |
| `verify:ai` | `tsx scripts/verify-ai.ts` | Verify AI contract schemas, chat, recommendations, logistics, vendor matches, circuit breaker. |
| `verify:security` | `tsx scripts/verify-security.ts` | Verify production env validation, CORS, 100 KB limit, log redaction, error sanitization. |
| `verify:docs` | `tsx scripts/verify-docs.ts` | Verify OpenAPI 3.1 validity, 130-route Express parity, RBAC slugs, rate limits, auth, Socket.IO events. |
| `verify:disputes` | `tsx scripts/verify-disputes.ts` | Verify booking & service-order disputes, contract DISPUTED transition, admin resolution. |
| `api:breaking` | `tsx scripts/check-breaking.ts` | Verify zero breaking OpenAPI changes against `docs/openapi.baseline.json` (plus 5 self-tests). |
| `trace:check` | `tsx scripts/trace-check.ts` | Verify all endpoint & test references in `docs/traceability.md`. |
| `docs:citations` | `tsx scripts/check-citations.ts` | Verify all `file:line` citations in docs and `SUMMARY.md` sum check. |
| `evidence` | `tsx scripts/evidence.ts` | Run all 18 verification suites, scan for secrets, and write `docs/evidence/<UTC date>/`. |
| `audit:prod` | `npm audit --omit=dev` | Run npm vulnerability audit on production dependencies. |
| `verify:all` | *(runs all 18 verification scripts)* | Full end-to-end verification suite. |
| `perf:seed` | `tsx scripts/perf/seed-perf.ts` | Seed isolated benchmark dataset (~20k users, 60k bookings, 200k notifications). |
| `perf:measure` | `tsx scripts/perf/measure.ts` | Run NFR-04 sequential and 20x concurrent latency benchmarks. |
| `dev:reset` | `tsx scripts/dev-reset.ts` | Recreate the development `smartevent` database from migrations + base seed only (requires `--yes`; refuses `NODE_ENV=production` or any database other than `smartevent`). Note: `smartevent` currently contains thousands of leftover test rows; use `demo:reset` (`smartevent_demo`) as the recommended database for frontend work. |
| `verify:dev-reset` | `tsx scripts/verify-dev-reset.ts` | Verify `dev:reset` safety guards (missing `--yes`, wrong DB name, `NODE_ENV=production`, empty URL) without touching `smartevent`. |
| `verify:structure` | `tsx scripts/verify-structure.ts` | Verify layering (no Prisma in controllers/routers), 450-line ceiling, 0 circular imports, and file naming in `src/`. |
| `demo:reset` | `tsx scripts/demo/reset.ts` | Reset & deterministically seed isolated `smartevent_demo` database + `docs/demo-accounts.md` (recommended database for frontend work). |
| `demo:server` | `tsx scripts/demo/server.ts` | Start isolated demo API (4000) + AI stub (8000) + Swagger UI (`/api/docs`) on `smartevent_demo`. |
| `demo:check` | `tsx scripts/demo/check.ts` | Verify `smartevent_demo` counts, health, and sample API queries. |
| `demo:concurrency` | `tsx scripts/demo/concurrency.ts` | Live 20-thread atomic seat race on a 5-seat event (`5x 201`, `15x 409`). |
| `demo:checkin` | `tsx scripts/demo/checkin.ts` | Live QR PNG generation, Socket.IO `attendance_update`, valid/replay/forged scans. |
| `demo:listen` | `tsx scripts/demo/listen.ts` | Stream realtime Socket.IO `notification` events for a demo user. |
| `demo:ai` | `tsx scripts/demo/ai.ts` | Live Arabic/English AI chat, circuit breaker opening, fallback, and recovery. |
| `demo:market` | `tsx scripts/demo/market.ts` | Live B2B RFQ bidding, vendor matching, award, and service order lifecycle. |

See [docs/demo-script.md](docs/demo-script.md) (Arabic defense walkthrough) and [docs/demo-accounts.md](docs/demo-accounts.md).

---

## API Documentation

- **Swagger UI**: `http://localhost:4000/api/docs` (available when `NODE_ENV !== "production"` or `API_DOCS_ENABLED=true`)
- **OpenAPI 3.1 JSON**: `http://localhost:4000/api/docs.json` and [docs/openapi.json](docs/openapi.json)
- **API Changelog & Baseline**: [docs/CHANGELOG-API.md](docs/CHANGELOG-API.md) and [docs/openapi.baseline.json](docs/openapi.baseline.json) (`api-v1.0`)
- **Internal AI Contract**: [docs/ai-contract.md](docs/ai-contract.md) and [docs/ai-contract.schemas.json](docs/ai-contract.schemas.json)
- **Requirements Traceability**: [docs/traceability.md](docs/traceability.md)
- **Phase 1 Deviations**: [docs/deviations.md](docs/deviations.md)

---

## Security Notes

- Passwords are hashed with **Argon2id**; refresh tokens, email verification tokens, and password reset tokens are stored as **SHA-256** hashes.
- Production startup (`NODE_ENV=production`) fails fast on short (`< 32` chars) or default secrets, identical `JWT_SECRET` / `QR_SIGNING_SECRET`, wildcard `*` in `CORS_ORIGINS`, or `MAILER=console` without `MAILER_ALLOW_CONSOLE=true`.
- JSON bodies are capped at `100kb` (`413 PAYLOAD_TOO_LARGE`).
- Every response includes `X-Request-Id`; production `500` errors omit stack traces and database details.
- Auth endpoints and KYC document download streams emit `Cache-Control: no-store`.
- **Dependency Audit (`2026-12-02`)**: `npm run audit:prod` (`npm audit --omit=dev`) reports **0 critical** and **3 high** advisories, all inside `effect <=3.22.0` (`prisma -> @prisma/config -> effect`, used only by the Prisma CLI at build/migrate/seed time, not at runtime). Verified on the compiled ESM server (`node --import <hook-register> dist/server.js` via `node:module` `register()` `resolve` hook logging any specifier containing `"effect"` across `/health`, `/auth/login`, `/events`, and `/ai/chat` — zero `effect` specifiers resolved). Socket.IO server (`socket.io@4.8.4`) uses patched `ws@8.23.1` and `engine.io@6.6.13` with `maxHttpBufferSize: 16 KB`.

---

## Performance Suite (NFR-04)

Run benchmarks against an isolated database (`smartevent_perf`) so development data is untouched:

```bash
DATABASE_URL="mysql://smartevent:smartevent@localhost:3306/smartevent_perf" npx prisma migrate deploy
DATABASE_URL="mysql://smartevent:smartevent@localhost:3306/smartevent_perf" npm run perf:seed
DATABASE_URL="mysql://smartevent:smartevent@localhost:3306/smartevent_perf" npm run perf:measure
```

Latest measurements and `EXPLAIN` plans are recorded in [docs/perf-results.md](docs/perf-results.md).

---

## Known Limitations

- **Mock Payments**: `MockGateway` (`PaymentProvider.MOCK`) simulates success/failure; live Stripe integration is not wired.
- **Console Mailer / No SMS**: `SmtpMailerStub` falls back to `ConsoleMailer` (real SMTP transport is a TODO); `sms_enabled` preference is persisted without an SMS provider.
- **Local-Disk KYC Storage**: Vendor KYC documents are stored under `storage/kyc/` on local disk rather than cloud object storage.
- **Event Views**: `event_analytics.views_count` increments per public `GET /events/:id` request and is not deduplicated per unique visitor/IP.
- **AI Microservice**: Implemented via a deterministic TypeScript HTTP stub (`ai-stub/server.ts`) and in-process fallback rather than a live Python/LLM service.
- **Single-Instance Assumptions**: Rate-limit counters, the AI circuit breaker, the 60-second booking expiry sweeper, and Socket.IO rooms are in-memory (single Node.js process).
- **Deferred Features**: No PDF export for organizer bookings (`O10` provides JSON + UTF-8 BOM CSV), no invoice PDF download (`A11`), no quotation PDF upload (`V10`), and no profile photo upload (`A14` / `V05`). Disputes (`AD09` / `US-S05`) are implemented under `/disputes` and `/admin/disputes`.
- **New Step 15 Endpoints**: `POST /api/v1/admin/notifications/broadcast` (5/hr rate limit), `POST /api/v1/users/me/password` (auth rate limit + `Cache-Control: no-store`), `GET /api/v1/organizer/events/:id/bookings?format=csv` (UTF-8 BOM CSV), and conditional `meta.externalResults` on `GET /api/v1/events?q=...`.
- **New Step 18 Endpoints & Capabilities**: `POST /api/v1/venues` (20/hr rate limit, `(name, city)` deduplication), `POST /api/v1/admin/users` (optional password with 48h reset link), `POST /api/v1/auth/resend-verification` (anti-enumeration, 60s cooldown, 5/hr per-email + IP limit), limited `PATCH /api/v1/events/:id` in `APPROVED`/`PUBLISHED`, admin `POST /api/v1/events/:id/cancel` with `cancelledById`, and `shareUrl` on public `GET /api/v1/events/:id`.
