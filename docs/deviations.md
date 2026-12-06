# SmartEvent Backend — Phase 1 to Implementation Deviations

This document compares the Phase 1 analysis specification ([docs/phase1.md](file:///media/prof/New%20Volume/02_Projects/PROJECTS/smartevent-backend/docs/phase1.md)) against the implemented codebase and Prisma schema ([prisma/schema.prisma](file:///media/prof/New%20Volume/02_Projects/PROJECTS/smartevent-backend/prisma/schema.prisma)).

---

## Part 1: Database Schema Deviations (Phase 1 §3.2 vs. `prisma/schema.prisma`)

| Phase 1 Item (§3.2) | Implementation (`prisma/schema.prisma`) | Kind | Step / Migration | Reason |
| :--- | :--- | :--- | :--- | :--- |
| *(Not in §3.2)* | `refresh_tokens` (`id`, `user_id`, `token_hash` UK, `expires_at`, `revoked_at`, `created_at`) | `ADDED_TABLE` | Step 3 (`20261027135907_init_identity`) | Supports opaque refresh token rotation, revocation, and logout. |
| *(Not in §3.2)* | `email_verification_tokens` (`id`, `user_id`, `token_hash` UK, `expires_at`, `used_at`, `created_at`) | `ADDED_TABLE` | Step 3 (`20261027135907_init_identity`) | Supports hashed single-use email verification tokens (FR-A01). |
| *(Not in §3.2)* | `password_reset_tokens` (`id`, `user_id`, `token_hash` UK, `expires_at`, `used_at`, `created_at`) | `ADDED_TABLE` | Step 3 (`20261027135907_init_identity`) | Supports hashed single-use password reset tokens (FR-A04). |
| *(Not in §3.2)* | `waiting_list_entries` (`id`, `event_id`, `customer_id`, `status`, `created_at`; UK `(event_id, customer_id)`) | `ADDED_TABLE` | Step 6 (`20261027231727_bookings_tickets_payments`) | Supports FR-B06 waiting list join/leave and seat-release notifications. |
| `users` | Added `email_verified_at` (`DateTime?`) | `ADDED_COLUMN` | Step 3 (`20261027135907_init_identity`) | Records timestamp when email verification completes. |
| `execution_companies` | Added `kyc_submitted_at` (`DateTime?`), `reviewed_at` (`DateTime?`) | `ADDED_COLUMN` | Step 8 (`20261028001953_vendor_onboarding`) | Audit timestamps for KYC submission and admin review. |
| `events` | Added `start_at`, `end_at`, `rejection_reason`, `cancellation_reason`, `published_at`, `updated_at` | `ADDED_COLUMN` | Step 4 (`20261027224221_events_core`) | Core event scheduling window, moderation feedback, cancellation reason, and timestamps. |
| `venues` | Added `created_by_id` (`Int?` FK to `users`, `ON DELETE SET NULL`) and `@@unique([name, city])` | `ADDED_COLUMN` | Step 18 (`20261206030000_venues_create_and_unique`) | Tracks organizer/admin venue creator and enforces case-insensitive `(name, city)` deduplication for `POST /api/v1/venues`. |
| `events` | Added `cancelled_by_id` (`Int?` FK to `users`, `ON DELETE SET NULL`) | `ADDED_COLUMN` | Step 18 (`20261206030500_event_cancelled_by_id`) | Records the organizer or admin actor who cancelled an event via `POST /api/v1/events/:id/cancel`. |
| `speakers` | Added `organizer_id` (FK to `organizers`), `created_at` | `ADDED_COLUMN` | Step 5 (`20261027230007_event_content_and_tickets`) | Scopes speaker ownership to the creating organizer so speakers can be reused safely across their events. |
| `ticket_types` | Added `created_at`, `updated_at` | `ADDED_COLUMN` | Step 5 (`20261027230007_event_content_and_tickets`) | Audit timestamps; also enforces `@@unique([eventId, name])`. |
| `bookings` | Added `expires_at` (`DateTime?`), `updated_at` | `ADDED_COLUMN` | Step 6 (`20261027231727_bookings_tickets_payments`) | Supports 15-minute unpaid booking hold expiration. |
| `bookings.status` | Added `EXPIRED` to `BookingStatus` | `ADDED_ENUM_VALUE` | Step 6 (`20261027231727_bookings_tickets_payments`) | Distinguishes timed-out unpaid holds from user-initiated `CANCELLED` bookings. |
| `tickets` | Added `created_at`, `updated_at` | `ADDED_COLUMN` | Step 6 (`20261027231727_bookings_tickets_payments`) | Audit timestamps on issued tickets. |
| `qr_tickets.token` | Compact HMAC-SHA256 signed payload (`String @db.VarChar(500)`) instead of JWT | `CHANGED` | Step 6 (`20261027231727_bookings_tickets_payments`) | Shorter QR payload for reliable scanning while preserving cryptographic signature verification. |
| `payments` | Added `created_at` | `ADDED_COLUMN` | Step 6 (`20261027231727_bookings_tickets_payments`) | Supports 30-day revenue time-series queries. |
| `payments.status` | Added `REFUNDED` to `PaymentStatus` | `ADDED_ENUM_VALUE` | Step 6 (`20261027231727_bookings_tickets_payments`) | Records refunded payments on booking or event cancellation. |
| `service_requests` | Added `service_id` (FK to `services`), `title`, `quotation_deadline`, `updated_at` | `ADDED_COLUMN` | Step 9 (`20261028011953_marketplace_rfq`) | Links RFQs to a concrete service taxonomy item, adds title, and enforces quotation submission deadlines. |
| `quotations.duration` | Renamed/typed as `delivery_days` (`Int`), plus `updated_at` | `CHANGED` | Step 9 (`20261028011953_marketplace_rfq`) | Explicit integer days for unambiguous validation; enforces `@@unique([requestId, companyId])`. |
| `quotations.status` | Added `WITHDRAWN` to `QuotationStatus` | `ADDED_ENUM_VALUE` | Step 9 (`20261028011953_marketplace_rfq`) | Allows vendors to withdraw pending quotations before award. |
| `contracts` | Added `updated_at` | `ADDED_COLUMN` | Step 9 (`20261028011953_marketplace_rfq`) | Audit timestamp on contract updates. |
| `contracts.status` | Added `CANCELLED` to `ContractStatus` | `ADDED_ENUM_VALUE` | Step 10 (`20261028114542_notifications` / event cancel cascade) | Required for cascading contract cancellation when an event is cancelled. |
| `service_orders` | Added `created_at`, `updated_at` | `ADDED_COLUMN` | Step 9 (`20261028011953_marketplace_rfq`) | Audit timestamps on execution orders. |
| `reviews` | Added `service_order_id` (`Int? @unique`), `updated_at`, and `@@unique([authorId, eventId])` | `ADDED_COLUMN` | Step 11 (`20261104191505_reviews_favorites_analytics`) | Links vendor reviews to completed service orders (1 review per order) and prevents duplicate event reviews per author. |
| `favorites` | Added `created_at` | `ADDED_COLUMN` | Step 11 (`20261104191505_reviews_favorites_analytics`) | Enables deterministic reverse-chronological sorting (`GET /favorites`). |
| `notifications` | Added `read_at` (`DateTime?`) alongside `is_read` | `ADDED_COLUMN` | Step 10 (`20261028114542_notifications`) | Retains `is_read` for indexed unread counts while recording when a notification was read. |
| `event_analytics` | Added `updated_at` | `ADDED_COLUMN` | Step 11 (`20261104191505_reviews_favorites_analytics`) | Tracks last cache refresh timestamp. |
| `ai_conversations` | Added `updated_at` | `ADDED_COLUMN` | Step 12 (`20261106123644_ai_logs`) | Tracks last conversation activity. |
| Analytics & discovery indexes | Added 10 composite/covering indexes across `users`, `events`, `bookings`, `tickets`, `payments`, `favorites` | `CHANGED` | Step 13 (`20261114135235_perf_indexes`) | Eliminates full table scans and filesorts under NFR-04 load benchmarks. |
| *(None)* | *(No Phase 1 §3.2 tables or columns removed)* | `REMOVED` | — | All Phase 1 §3.2 entities are preserved. |

---

## Part 2: Implementation & API Choices

| Area | File(s) | Phase 1 Expectation | Implementation Choice & Justification |
| :--- | :--- | :--- | :--- |
| **Database Engine** | `src/lib/prisma.ts`, `prisma7.config.ts` | MySQL 8 | XAMPP MariaDB 10.4.32 via `@prisma/adapter-mariadb` (`connectionLimit: 15`). Compatibility verified via `npm run verify:compat`. |
| **Payment Gateway** | `src/modules/bookings/payment.gateway.ts` | `MOCK` / `STRIPE` | Pluggable `PaymentGateway` interface with deterministic `MockGateway` (`PaymentProvider.MOCK`) supporting `simulate: "success" | "fail"` and idempotent refunds. |
| **Email Transport** | `src/lib/mailer.ts` | SMTP / transactional email | `ConsoleMailer` prints emails (including verification/reset tokens in dev/test for manual testing). Production startup refuses `MAILER=console` unless `MAILER_ALLOW_CONSOLE=true`, in which case tokens are redacted (`[REDACTED]`). `SmtpMailerStub` logs via `ConsoleMailer` pending real SMTP wiring. |
| **KYC File Storage** | `src/common/middleware/upload.ts`, `src/modules/marketplace/marketplace.controller.ts` | Document upload & admin review | KYC files only are stored on local disk under `storage/kyc/` with magic-byte verification (PDF/PNG/JPEG) and streamed through authenticated `GET /companies/kyc/documents/:docType` with `Cache-Control: no-store`. |
| **Booking Expiry** | `src/modules/bookings/bookings.sweeper.ts` | 15-minute unpaid hold expiry | 60-second interval sweeper (`startBookingSweeper`) plus lazy on-demand sweep (`expireStaleBookings`) on booking/event reads and writes; releases seats and triggers waiting-list notifications. |
| **Realtime Push** | `src/realtime/socket.ts` | Real-time attendance & notifications | Socket.IO server with JWT handshake verification, `ACTIVE` user check, and per-user (`user:${id}`) and per-event (`event:${id}:attendance`) rooms. |
| **Check-in Rate Limit** | `src/modules/checkins/checkins.router.ts` | Anti-abuse rate limiting | `CHECKIN_RATE_LIMIT_MAX` defaults to `120` requests/minute/user in production (overridable via env var for 200-request benchmark suites). |
| **AI Microservice** | `ai-stub/server.ts`, `src/modules/ai/aiClient.ts`, `src/modules/ai/fallback/` | External Python FastAPI service | Deterministic TypeScript HTTP stub (`ai-stub/server.ts`) implementing the full `docs/ai-contract.md` contract (`X-Internal-Key`, circuit breaker, timeouts) plus in-process TypeScript fallback algorithms. `X-Stub-Mode` fault injection header is only forwarded when `NODE_ENV !== "production" && AI_STUB_MODE_PASSTHROUGH === "true"`. |
| **Public Vendor List** | `src/modules/marketplace/marketplace.router.ts` | §4.5 only listed `GET /companies/:id` | Added `GET /api/v1/companies` to support UI screen O15 ("Vendor Marketplace": browse verified vendors with `serviceId`, `categoryId`, `location`, `search` filters and `limit <= 50`). Returns only `VERIFIED` companies and omits `email`, `phone`, `commercialRegisterPath`, `taxCardPath`, and `rejectionReason`. |
| **Security & Env Hardening** | `src/config/env.ts`, `src/app.ts`, `src/common/middleware/errorHandler.ts` | NFR-05 to NFR-08 | Fail-fast production validation (`JWT_SECRET`, `QR_SIGNING_SECRET`, `AI_SERVICE_API_KEY` >= 32 chars & non-default; `JWT_SECRET !== QR_SIGNING_SECRET`; `ADMIN_PASSWORD` >= 12 chars & non-default), `X-Request-Id`, `100kb` JSON body cap (`413`), `Cache-Control: no-store` on auth & KYC streams, and production 500 error sanitization. |
| **Analytics Queries** | `src/modules/analytics/analytics.service.ts` | NFR-04 (< 200 ms) | Replaced per-event N+1 loops and in-memory JS 30-day grouping with SQL `GROUP BY DATE_FORMAT(...)` and batch `GROUP BY event_id` queries. |
| **Admin Broadcast** | `src/modules/notifications/notifications.router.ts` | `AD11` / `US-S07` | Implemented `POST /api/v1/admin/notifications/broadcast` (reusing `admin.users.manage`), chunked `createMany(1000)`, HTML stripping, Socket.IO push, and 5/hr rate limit. |
| **Change Password** | `src/modules/users/users.router.ts` | `A14` | Implemented `POST /api/v1/users/me/password` with `authRateLimiter`, Argon2id rehash, full refresh-token revocation + fresh pair, and `Cache-Control: no-store`. |
| **Event Bookings CSV** | `src/modules/analytics/analytics.service.ts` | `O10` (Excel/PDF export) | Implemented `GET /api/v1/organizer/events/:id/bookings` with JSON pagination and UTF-8 BOM CSV (`?format=csv`, formula-injection neutralized); PDF export is out of scope. |
| **External Event Search** | `src/modules/events/external/externalSearch.ts` | `FR-E07` | Added `ExternalEventProvider` interface + deterministic `LocalStubExternalEventProvider` (no real network), gated by `EXTERNAL_SEARCH_ENABLED=false` and `total < 3`. |
| **Socket.IO Hardening** | `src/realtime/socket.ts` | `NFR-01` / `NFR-05` | Configured `maxHttpBufferSize: 16 * 1024` (16 KB), `pingTimeout: 20000`, `pingInterval: 25000` on `SocketIOServer`. |
| **Dispute Status Names** | `prisma/schema.prisma`, `src/modules/disputes/` | `AD09` / `US-S05` | Uses `OPEN`, `UNDER_REVIEW`, `RESOLVED`, `DISMISSED` instead of `IN_REVIEW` and `REJECTED`; OpenAPI (`docs/openapi.json`) and endpoints use the same enum names consistently. |
| **Frontend Share URL** | `src/config/env.ts`, `src/modules/events/events.service.ts` | Mobile/web sharing | Added `FRONTEND_URL` (defaults to `http://localhost:5173` in dev/test; required `https://` in production) and additive `shareUrl` on `GET /api/v1/events/:id` for publicly visible events (`PUBLISHED`, `ACTIVE`, `COMPLETED`). |
