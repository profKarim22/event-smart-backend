# SmartEvent Backend — Code Structure & Engineering Conventions

This document defines the directory layout, layering rules, module anatomy, naming conventions, known cross-module couplings, and the checklist for adding new API endpoints.

---

## 1. Folder Map

```text
smartevent-backend/
├── src/
│   ├── app.ts                    # Express 5 app assembly, CORS, Helmet, Swagger, router mounting
│   ├── server.ts                 # HTTP + Socket.IO startup, background sweepers, graceful shutdown
│   ├── config/env.ts             # Zod-validated environment configuration & production guards
│   ├── common/                   # Shared HTTP & domain-agnostic helpers
│   │   ├── errors.ts             # AppError class
│   │   ├── pagination.ts         # paginationSchema, extendedPaginationFields, toSkipTake, idParamSchema
│   │   ├── response.ts           # ok() and fail() unified response envelopes
│   │   ├── sanitize.ts           # stripHtml, stripHtmlLoose, sanitizeSingleLineText, stripHtmlNullable
│   │   ├── security.ts           # Argon2id hashing, SHA-256 token hashing, JWT signing
│   │   └── middleware/           # authenticate, rbac, rateLimiter, errorHandler, notFound
│   ├── docs/                     # OpenAPI 3.1 builder (byte-identical to docs/openapi.json)
│   │   ├── openapi.ts            # Top-level spec assembler
│   │   ├── openapi.helpers.ts    # op(), pathParam(), Zod-to-JSON-Schema helpers, rate-limit metadata
│   │   └── paths/                # Domain path modules (core, events, bookings, marketplace, platform)
│   ├── lib/                      # External I/O adapters
│   │   ├── prisma.ts             # Prisma 7 client with @prisma/adapter-mariadb
│   │   ├── mailer.ts             # ConsoleMailer / SmtpMailerStub & swappable mailer facade
│   │   ├── qr.ts                 # HMAC-SHA256 QR token signing & QR PNG data URL generation
│   │   └── payments/paymentGateway.ts  # PaymentGateway interface + MockPaymentGateway
│   ├── realtime/                 # Socket.IO server (/realtime) & shared event/room constants
│   ├── modules/                  # Domain modules (14 cohesive business domains)
│   ├── scripts/db-check.ts       # Connectivity check CLI (`npm run db:check`)
│   └── generated/prisma/         # Auto-generated Prisma 7 client (gitignored, excluded from checks)
├── prisma/                       # schema.prisma, migrations/, seed.ts
├── scripts/                      # Verification suites, evidence packer, demo kit, perf benchmarks, dev/test resets
├── ai-stub/                      # Deterministic local AI microservice stub (port 8000)
├── docs/                         # OpenAPI snapshots, changelog, architecture, traceability, deviations, evidence
└── requests/                     # VS Code REST Client (.http) collections
```

---

## 2. Standard Module Anatomy (`src/modules/<domain>/`)

Each domain module follows a 4-layer file structure:

| File | Responsibility | Allowed Dependencies |
| :--- | :--- | :--- |
| `<domain>.router.ts` | Express route paths, `authenticate`, `requirePermission`, rate limiters. | Controllers, `common/middleware/*`. **Never** imports Prisma or services. |
| `<domain>.controller.ts` | Parse/validate `req` via Zod schemas, call specific service(s), return `ok(...)`. | Schemas, domain services, `common/*`. **Never** imports Prisma. |
| `<domain>.service.ts` *(and cohesive sibling services)* | Business logic, authorization checks, state machines, Prisma transactions. | `lib/prisma`, `lib/*`, `common/*`, other modules' services. |
| `<domain>.schemas.ts` | Zod 4 request/query/param schemas and inferred TypeScript types. | `zod`, `common/pagination.ts`. |

Optional cohesive sibling files inside a module (used instead of pass-through facades when a service grows):
- `<domain>.presenters.ts` — Prisma `select` shapes and DTO formatters.
- `<domain>.stateMachine.ts` — Explicit transition tables and guard assertions.
- `<domain>.sweeper.ts` — Periodic background cleanup / expiry jobs.
- `<domain>.<subfeature>.service.ts` — Dedicated service imported directly by the controller (e.g., `events.cancel.service.ts`, `events.discovery.service.ts`, `bookings.payment.service.ts`, `users.admin.service.ts`, `auth.recovery.service.ts`).

---

## 3. Layering Rules & Automated Enforcement (`npm run verify:structure`)

The following rules are enforced automatically on every run of `npm run verify:structure` (part of `npm run verify:all`) and `npm run check`:

1. **No controller imports Prisma**: `src/modules/*/*.controller.ts` must never import `lib/prisma.js`.
2. **No router imports Prisma**: `src/modules/*/*.router.ts` must never import `lib/prisma.js`.
3. **450-line file ceiling**: No handwritten TypeScript file under `src/` (excluding `src/generated/`) may exceed **450 lines**.
   - **Exemptions**: `scripts/`, `prisma/`, and `ai-stub/` are exempt from the 450-line limit.
4. **Zero circular imports**: Handwritten `src/` (excluding `src/generated/`) must have 0 circular dependencies (`npm run check:cycles` via `madge`, plus offline DFS check in `verify:structure`).
5. **Naming convention**: Every `.ts` file under `src/` (excluding `src/generated/` and the CLI script `src/scripts/db-check.ts`) must use `camelCase` or dotted-`camelCase` (e.g., `paymentGateway.ts`, `magicBytes.ts`, `serviceOrders.stateMachine.ts`).
6. **Strict TypeScript & Lint**:
   - `tsconfig.json` enforces `strict`, `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`, `noFallthroughCasesInSwitch`.
   - `tsconfig.scripts.json` type-checks `scripts/`, `prisma/`, and `ai-stub/` (`npm run typecheck:scripts`).
   - ESLint (`eslint.config.mjs`) enforces `no-unused-vars`, `consistent-type-imports`, `no-console` (except `server.ts`, `mailer.ts`, `paymentGateway.ts`, `db-check.ts`), and `@typescript-eslint/no-explicit-any` ratcheted via `--max-warnings 35`.

---

## 4. Known Cross-Module Couplings

**Rule**: Services may **READ** another module's tables via Prisma for reporting, dashboards, eligibility checks, and cascades, and must **not** import another module's controller, router, or non-service internals. Cross-module **WRITES** are restricted to the documented transactional exceptions below:

| Source File | Target Model(s) Written | Owning Module | Reason |
| :--- | :--- | :--- | :--- |
| `src/modules/events/events.cancel.service.ts` | `booking`, `ticket`, `payment`, `waitingListEntry`, `serviceRequest`, `quotation`, `contract`, `serviceOrder` | `bookings`, `marketplace` | Atomic event cancellation cascade (refunds, seat release, RFQ/contract/order cancellation) in a single DB transaction. |
| `src/modules/events/events.sweeper.ts` | `booking` | `bookings` | Marks `CONFIRMED` bookings as `COMPLETED` when their event finishes. |
| `src/modules/events/events.discovery.service.ts` | `eventAnalytics` | `analytics` | Atomic `views_count` increment on public `GET /events/:id`. |
| `src/modules/bookings/bookings.service.ts`, `bookings.payment.service.ts`, `bookings.sweeper.ts` | `ticketType` | `events` | Atomic conditional stock decrement (`availableQuantity >= qty`) and release on cancel/expiry. |
| `src/modules/checkins/checkins.service.ts` | `ticket` | `bookings` | Atomic conditional `CONFIRMED -> USED` status transition during gate QR scan. |
| `src/modules/disputes/disputes.service.ts` | `contract` | `marketplace` | Transitions `ACTIVE -> DISPUTED` when a service-order dispute is opened. |
| `src/modules/auth/auth.service.ts`, `src/modules/users/users.service.ts`, `users.admin.service.ts` | `customer`, `organizer`, `executionCompany`, `refreshToken`, `passwordResetToken` | `users`, `marketplace`, `auth` | 1-1 role profile creation during registration / admin user creation; refresh-token revocation on password change or suspension; 48h set-password token on passwordless admin user creation. |

---

## 5. Naming Conventions

- **Files**: `camelCase.ts` or `<domain>.<role>.ts` (no kebab-case or PascalCase in `src/`, except `src/scripts/db-check.ts`).
- **Error codes**: `UPPER_SNAKE_CASE` passed to `new AppError(statusCode, "ERROR_CODE", "Human message", details?)`.
- **Prisma models & columns**: `PascalCase` models, `camelCase` fields in TS, `snake_case` tables/columns in MariaDB via `@map` / `@@map`.
- **Enums**: `UPPER_SNAKE_CASE` values across Prisma, Zod schemas, and OpenAPI.
- **Permissions**: `<module>.<action>` slugs (e.g., `events.create`, `admin.users.manage`) seeded in `prisma/seed.ts`.

---

## 6. Checklist: How to Add a New Endpoint

1. **Schema** (`src/modules/<domain>/<domain>.schemas.ts`): Define Zod 4 request body, query, and param schemas (reuse `extendedPaginationFields` / `idParamSchema` from `src/common/pagination.ts` and `stripHtml` from `src/common/sanitize.ts`).
2. **Service** (`src/modules/<domain>/<domain>.service.ts` or cohesive sibling): Implement business rules, ownership/status guards, and Prisma queries; throw `AppError` with `UPPER_SNAKE_CASE` codes. Keep the file `<= 450` lines.
3. **Controller** (`src/modules/<domain>/<domain>.controller.ts`): Parse `req.body` / `req.query` / `req.params`, call the specific service directly (no Prisma import), return `res.status(...).json(ok(result, meta))`.
4. **Router** (`src/modules/<domain>/<domain>.router.ts`): Wire route with `authenticate`, `requirePermission("<slug>")`, and any rate limiter from `src/common/middleware/rateLimiter.ts`. Mount in `src/app.ts` if introducing a new base path.
5. **Permission Slug** (`prisma/seed.ts`): If adding a new permission slug, add it to `prisma/seed.ts` and map it to the appropriate roles; verify idempotency by running `npm run db:seed` twice.
6. **OpenAPI Spec** (`src/docs/paths/<group>.paths.ts`): Add the route entry using `op(...)` with matching `auth`, `roles`, `permission`, `rateLimit`, `query`/`body` schemas, and error codes. Run `npm run verify:docs` (regenerates `docs/openapi.json` and verifies 100% route/permission/rate-limit parity) and `npm run api:breaking`.
7. **Traceability & Changelog**: Update `docs/traceability.md` (verify with `npm run trace:check`) and document client-facing additions in `docs/CHANGELOG-API.md` (and `requests/*.http`).
8. **Verification Tests**: Add end-to-end assertions in the domain's `scripts/verify-*.ts` suite (isolated to `smartevent_test`) and run `npm run check && npm run verify:all`.
9. **README**: If the endpoint introduces a new env var, script, or major capability, document it in `README.md`.

