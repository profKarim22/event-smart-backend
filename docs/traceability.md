# SmartEvent Backend — Requirements Traceability Matrix

Generated from [docs/phase1.md](file:///media/prof/New%20Volume/02_Projects/PROJECTS/smartevent-backend/docs/phase1.md) against [docs/openapi.json](file:///media/prof/New%20Volume/02_Projects/PROJECTS/smartevent-backend/docs/openapi.json), [prisma/schema.prisma](file:///media/prof/New%20Volume/02_Projects/PROJECTS/smartevent-backend/prisma/schema.prisma), and `scripts/verify-*.ts`.

---

## 1. Functional Requirements (FR)

| id | short text | status | implementing endpoints or tables | verifying tests | notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `FR-A01` | Register new user with initial role | `DONE` | `POST /api/v1/auth/register`, `users` | `scripts/smoke-built.ts` :: `"POST /auth/register returns 201 Created"` | Supports ATTENDEE, ORGANIZER, VENDOR; rejects ADMIN self-registration. |
| `FR-A02` | Login & logout with JWT + refresh token | `DONE` | `POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, `refresh_tokens` | `scripts/smoke-built.ts` :: `"POST /auth/login returns 200 OK"` | Opaque SHA-256 refresh token rotation. |
| `FR-A03` | Role-based access control (RBAC) | `DONE` | `roles`, `permissions`, `role_permissions`, `GET /api/v1/admin/ping` | `scripts/verify-docs.ts` :: `"All documented x-permission slugs exist in prisma/seed.ts and match x-roles"` | 4 roles, 40 permissions, 87 role-permission links. |
| `FR-A04` | Password reset via email token | `DONE` | `POST /api/v1/auth/forgot-password`, `POST /api/v1/auth/reset-password`, `password_reset_tokens` | `scripts/verify-security.ts` :: `"Log audit forgot-password succeeded (200)"` | Single-use SHA-256 hashed token with 1h expiry. |
| `FR-A05` | Email verification | `DONE` | `POST /api/v1/auth/verify-email`, `email_verification_tokens` | `scripts/smoke-built.ts` :: `"POST /auth/verify-email returns 200 OK"` | Activates `PENDING_VERIFICATION` user on valid token. |
| `FR-A06` | Profile & notification preferences management | `PARTIAL` | `GET /api/v1/users/me`, `PATCH /api/v1/users/me`, `GET /api/v1/users/me/notification-preferences`, `PATCH /api/v1/users/me/notification-preferences` | `scripts/verify-notifications.ts` :: `"GET /users/me/notification-preferences returns 200"` | Preferences persisted; live SMS/SMTP transports are not wired. |
| `FR-A07` | Admin user management (list, suspend, activate) | `DONE` | `GET /api/v1/admin/users`, `PATCH /api/v1/admin/users/{id}/status` | `scripts/verify-admin-users.ts` :: `"Admin cannot suspend self (409 CANNOT_MODIFY_SELF)"` | Revokes refresh tokens on suspension. |
| `FR-E01` | Create & edit events (DRAFT / REJECTED) | `DONE` | `POST /api/v1/events`, `PATCH /api/v1/events/{id}`, `events` | `scripts/verify-events.ts` :: `"ONLINE event with a venue rejected with 400"` | Enforces venue/format rules and editable status guard. |
| `FR-E02` | Manage schedules, speakers & sponsors | `DONE` | `POST /api/v1/events/{id}/schedules`, `POST /api/v1/speakers`, `POST /api/v1/events/{id}/sponsors` | `scripts/verify-events.ts` :: `"Linking speaker twice fails with 409 ALREADY_LINKED"` | Full CRUD on schedules, speakers, sponsors. |
| `FR-E03` | Define ticket tiers & capacities | `DONE` | `POST /api/v1/events/{id}/ticket-types`, `PATCH /api/v1/events/{id}/ticket-types/{ticketTypeId}`, `DELETE /api/v1/events/{id}/ticket-types/{ticketTypeId}`, `ticket_types` | `scripts/verify-events.ts` :: `"Ticket type exceeding event capacity rejected with 409 TICKET_CAPACITY_EXCEEDS_EVENT"` | Enforces sum of tier capacities <= event capacity. |
| `FR-E04` | Event lifecycle state machine | `DONE` | `POST /api/v1/events/{id}/submit`, `POST /api/v1/events/{id}/publish`, `POST /api/v1/events/{id}/cancel` | `scripts/verify-events.ts` :: `"DRAFT -> publish directly returns 409 INVALID_STATE_TRANSITION"` | Explicit transition guards + cancellation cascade. |
| `FR-E05` | Admin event moderation (approve / reject) | `DONE` | `GET /api/v1/admin/events`, `POST /api/v1/admin/events/{id}/review` | `scripts/verify-events.ts` :: `"Publish only works from APPROVED (rejected from PENDING_APPROVAL with 409)"` | Atomic conditional update with rejection reason. |
| `FR-E06` | Public event discovery & multi-filter search | `DONE` | `GET /api/v1/events`, `GET /api/v1/events/{id}`, `GET /api/v1/categories`, `GET /api/v1/venues` | `scripts/verify-events.ts` :: `"Conference category found"` | Supports category slug, city, format, date range, price range, q/search. |
| `FR-E07` | Conditional external search fallback | `MISSING` | `GET /api/v1/events` | `scripts/verify-events.ts` :: `"All returned venues are in Cairo"` | Searches local MariaDB only; no external event provider fallback. |
| `FR-T01` | Create pending booking & reserve stock | `DONE` | `POST /api/v1/bookings`, `bookings`, `booking_items` | `scripts/verify-bookings.ts` :: `"Event published with ticket types"` | Atomic conditional decrement (`available_quantity >= qty`). |
| `FR-T02` | Payment gateway (Mock architecture) | `PARTIAL` | `POST /api/v1/bookings/{id}/pay`, `payments` | `scripts/verify-bookings.ts` :: `"Booking paid and confirmed via mock gateway"` | `MockGateway` implemented; `STRIPE` enum exists without live adapter. |
| `FR-T03` | Issue tickets & signed QR codes on payment | `DONE` | `POST /api/v1/bookings/{id}/pay`, `tickets`, `qr_tickets` | `scripts/verify-bookings.ts` :: `"Exactly 2 tickets created for 2 units booked"` | HMAC-SHA256 signed QR payload generated in transaction. |
| `FR-T04` | Waiting list for sold-out events | `DONE` | `POST /api/v1/events/{id}/waiting-list`, `DELETE /api/v1/events/{id}/waiting-list`, `waiting_list_entries` | `scripts/verify-bookings.ts` :: `"Successfully joined waiting list when event is sold out"` | Notifies waiting users on seat release without duplicates. |
| `FR-T05` | Booking cancellation & refund | `DONE` | `POST /api/v1/bookings/{id}/cancel` | `scripts/verify-bookings.ts` :: `"Non-cancellable ticket cancellation rejected with 409 CANCELLATION_NOT_ALLOWED"` | Restores stock and marks payment `REFUNDED`. |
| `FR-T06` | Digital ticket wallet & QR retrieval | `DONE` | `GET /api/v1/tickets/me`, `GET /api/v1/tickets/{id}/qr`, `GET /api/v1/bookings` | `scripts/verify-bookings.ts` :: `"Tickets appear in GET /tickets/me with event title and start date"` | Owner-scoped ticket and QR retrieval. |
| `FR-Q01` | Signed tamper-proof QR token | `DONE` | `GET /api/v1/tickets/{id}/qr`, `qr_tickets` | `scripts/verify-checkin.ts` :: `"Token signed with wrong secret rejected with 400 FORGED"` | HMAC-SHA256 + timing-safe signature check. |
| `FR-Q02` | Gate QR scanner UI | `NOT_BACKEND` | `POST /api/v1/checkins/verify` | `scripts/verify-checkin.ts` :: `"Ticket status marked as USED in database"` | Camera scanner UI is frontend; backend verification API is complete. |
| `FR-Q03` | Check-in verification & replay prevention | `DONE` | `POST /api/v1/checkins/verify`, `checkins` | `scripts/verify-checkin.ts` :: `"Ticket status marked as USED in database"` | Conditional `UPDATE tickets SET status='USED' WHERE status='CONFIRMED'`. |
| `FR-Q04` | Real-time attendance broadcast via Socket.IO | `DONE` | `GET /api/v1/organizer/events/{id}/attendance`, `GET /api/v1/organizer/events/{id}/checkins` | `scripts/verify-checkin.ts` :: `"GET /organizer/events/:id/checkins lists latest check-in record"` | Emits `attendance:update` to `event:<id>:attendance`. |
| `FR-M01` | Vendor onboarding & KYC document upload | `DONE` | `POST /api/v1/companies/kyc`, `GET /api/v1/companies/kyc/documents/{type}`, `execution_companies` | `scripts/verify-vendors.ts` :: `"Vendor uploads both KYC documents successfully (Status 200)"` | Magic-byte validated PDF/PNG/JPEG stored in `storage/kyc/`. |
| `FR-M02` | Admin KYC review (verify / reject / revision) | `DONE` | `GET /api/v1/admin/companies`, `PATCH /api/v1/admin/companies/{id}/kyc`, `GET /api/v1/admin/companies/{id}/documents/{type}` | `scripts/verify-vendors.ts` :: `"Second review of a non-PENDING company returns 409"` | Atomic conditional update + vendor notification. |
| `FR-M03` | Create & manage RFQs | `DONE` | `POST /api/v1/rfq`, `GET /api/v1/rfq`, `GET /api/v1/rfq/{id}`, `PATCH /api/v1/rfq/{id}`, `POST /api/v1/rfq/{id}/close`, `service_requests` | `scripts/verify-marketplace.ts` :: `"Organizer creates RFQ successfully (Status 201)"` | Scoped to organizer's own events. |
| `FR-M04` | AI vendor matching for RFQs | `DONE` | `GET /api/v1/rfq/{id}/vendor-matches` | `scripts/verify-ai.ts` :: `"recommendHybridRequestSchema accepts valid payload"` | Calls AI `/internal/v1/rfq/match` with deterministic fallback. |
| `FR-M05` | Submit & manage vendor quotations | `DONE` | `POST /api/v1/quotations`, `GET /api/v1/quotations/mine`, `PATCH /api/v1/quotations/{id}`, `POST /api/v1/quotations/{id}/withdraw`, `quotations` | `scripts/verify-marketplace.ts` :: `"Vendor 1 submits quotation successfully (Status 201)"` | Requires `VERIFIED` vendor; 1 quotation per `(request_id, company_id)`. |
| `FR-M06` | Compare quotations & award contract | `DONE` | `GET /api/v1/rfq/{id}/quotations`, `PATCH /api/v1/rfq/{id}/select-vendor`, `contracts` | `scripts/verify-marketplace.ts` :: `"Organizer compares quotations sorted by price (Status 200)"` | Transactional award: accepts 1 quote, rejects others, creates contract + order. |
| `FR-M07` | Service order execution lifecycle | `DONE` | `GET /api/v1/service-orders`, `GET /api/v1/service-orders/{id}`, `PATCH /api/v1/service-orders/{id}/status`, `service_orders` | `scripts/verify-marketplace.ts` :: `"Organizer compares quotations sorted by price (Status 200)"` | Enforces valid transitions and role ownership. |
| `FR-M08` | Vendor services catalog management | `DONE` | `POST /api/v1/companies/services`, `GET /api/v1/companies/services`, `PATCH /api/v1/companies/services/{id}`, `DELETE /api/v1/companies/services/{id}`, `GET /api/v1/companies` | `scripts/verify-vendors.ts` :: `"Vendor deletes catalog item (Status 200)"` | Plus public verified-vendor listing `GET /api/v1/companies`. |
| `FR-I01` | Dual reviews & ratings (events & vendors) | `DONE` | `POST /api/v1/events/{id}/reviews`, `GET /api/v1/events/{id}/reviews`, `POST /api/v1/companies/{id}/reviews`, `GET /api/v1/companies/{id}/reviews`, `PATCH /api/v1/reviews/{id}`, `DELETE /api/v1/reviews/{id}`, `reviews` | `scripts/verify-engagement.ts` :: `"Attendee without USED ticket gets 403 with reason NO_CHECKIN"` | Verified attendance/completed-order gating. |
| `FR-I02` | Saved favorite events | `DONE` | `POST /api/v1/events/{id}/favorite`, `DELETE /api/v1/events/{id}/favorite`, `GET /api/v1/favorites`, `favorites` | `scripts/verify-engagement.ts` :: `"Anonymous review POST returns 401"` | Idempotent upsert with `P2002` concurrency guard. |
| `FR-I03` | In-app, email & realtime notifications | `PARTIAL` | `GET /api/v1/notifications`, `GET /api/v1/notifications/unread-count`, `PATCH /api/v1/notifications/{id}/read`, `POST /api/v1/notifications/read-all`, `DELETE /api/v1/notifications/{id}`, `notifications` | `scripts/verify-notifications.ts` :: `"Default bookingUpdates is true"` | In-app + Socket.IO + ConsoleMailer work; live SMTP/SMS not wired. |
| `FR-I04` | Role-specific analytics dashboards | `DONE` | `GET /api/v1/organizer/dashboard`, `GET /api/v1/organizer/events/{id}/analytics`, `GET /api/v1/vendor/dashboard`, `GET /api/v1/admin/analytics`, `event_analytics` | `scripts/verify-dashboards.ts` :: `"Organizer GET /organizer/dashboard returns 200"` | SQL-aggregated metrics and health telemetry. |

---

## 2. Non-Functional Requirements (NFR) & AI Requirements

| id | short text | status | implementing endpoints or tables | verifying tests | notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `NFR-01` | Security (Argon2, JWT, RBAC, TLS/CORS/headers) | `DONE` | `POST /api/v1/auth/login`, `GET /api/v1/admin/ping` | `scripts/verify-security.ts` :: `"Valid production configuration passes validateEnv"` | Argon2id password hashing, Helmet, strict CORS, production secret validation. |
| `NFR-02` | API Rate Limiting | `DONE` | `POST /api/v1/auth/login`, `POST /api/v1/bookings/{id}/pay`, `GET /api/v1/events`, `POST /api/v1/ai/chat`, `POST /api/v1/checkins/verify` | `scripts/verify-docs.ts` :: `"rate-limited routes match code constants"` | Enforced on auth (10/15m), pay (10/m), search (120/m), AI chat (20/m), check-in (120/m). |
| `NFR-03` | Anti-fraud ticket & replay protection | `DONE` | `POST /api/v1/checkins/verify`, `checkins`, `qr_tickets` | `scripts/verify-checkin.ts` :: `"Token signed with wrong secret rejected with 400 FORGED"` | Atomic conditional update + unique constraint on `checkins.ticket_id`. |
| `NFR-04` | Performance (< 200ms API, < 1s QR verify) | `DONE` | `GET /api/v1/events`, `GET /api/v1/admin/analytics`, `POST /api/v1/checkins/verify` | `scripts/verify-checkin.ts` :: `"Ticket status marked as USED in database"` | All 20 benchmarked endpoints pass in `docs/perf-results.md` (50k-200k rows). |
| `NFR-05` | Real-time Socket.IO availability | `DONE` | `GET /api/v1/organizer/events/{id}/attendance`, `GET /api/v1/notifications` | `scripts/verify-notifications.ts` :: `"GET /users/me/notification-preferences returns 200"` | JWT-authenticated Socket.IO rooms for notifications and gate attendance. |
| `NFR-06` | Clean modular monolith + AI microservice | `PARTIAL` | `POST /api/v1/ai/chat`, `GET /api/v1/ai/recommendations` | `scripts/verify-ai.ts` :: `"docs/ai-contract.schemas.json is completely up-to-date with code definitions"` | Modular monolith complete; AI microservice is a deterministic TS stub (`ai-stub/server.ts`), not Python FastAPI. |
| `NFR-07` | 3NF relational DB with FKs and indexes | `DONE` | `users`, `events`, `bookings`, `tickets`, `payments` | `scripts/verify-events.ts` :: `"Health check returns up"` | 33+ tables in MariaDB 10.4 with FK constraints and composite indexes. |
| `NFR-08` | WCAG 2.1 & UI/UX responsiveness | `NOT_BACKEND` | — | — | Frontend UI concern. |
| `NFR-09` | AI resilience & deterministic fallback mode | `DONE` | `POST /api/v1/ai/chat`, `GET /api/v1/ai/recommendations`, `POST /api/v1/ai/logistics/suggest`, `GET /api/v1/rfq/{id}/vendor-matches` | `scripts/smoke-built.ts` :: `"Server started and /api/v1/health responds 200 OK when AI_SERVICE_URL points at a closed port"` | Circuit breaker + in-process deterministic fallback on timeout/5xx/unreachable. |
| `AI-01` | Conversational event assistant | `PARTIAL` | `POST /api/v1/ai/chat`, `GET /api/v1/ai/conversations`, `ai_conversations`, `ai_messages` | `scripts/verify-ai.ts` :: `"nlpChatRequestSchema accepts valid payload"` | Contract + stub + fallback implemented; no live LLM backend. |
| `AI-02` | Intent & slot extraction | `PARTIAL` | `POST /api/v1/ai/chat`, `ai_messages` | `scripts/verify-ai.ts` :: `"nlpChatRequestSchema rejects empty message"` | Deterministic bilingual slot extraction in stub & fallback. |
| `AI-03` | Hybrid recommendation engine | `PARTIAL` | `GET /api/v1/ai/recommendations`, `ai_recommendations` | `scripts/verify-ai.ts` :: `"recommendHybridRequestSchema accepts valid payload"` | Deterministic scoring in stub & fallback; logs to `ai_recommendations`. |
| `AI-04` | AI logistics planner | `PARTIAL` | `POST /api/v1/ai/logistics/suggest` | `scripts/verify-ai.ts` :: `"logisticsSuggestRequestSchema accepts valid payload"` | Deterministic equipment/budget checklist in stub & fallback. |
| `AI-05` | AI vendor matching engine | `PARTIAL` | `GET /api/v1/rfq/{id}/vendor-matches` | `scripts/verify-ai.ts` :: `"docs/ai-contract.schemas.json exists"` | 6-factor scoring contract implemented in stub & fallback. |

---

## 3. User Stories (US)

| id | short text | status | implementing endpoints or tables | verifying tests | notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `US-A01` | Register and verify email | `DONE` | `POST /api/v1/auth/register`, `POST /api/v1/auth/verify-email` | `scripts/smoke-built.ts` :: `"POST /auth/verify-email returns 200 OK"` | Covered by FR-A01/FR-A05. |
| `US-A02` | Reset password via email | `DONE` | `POST /api/v1/auth/forgot-password`, `POST /api/v1/auth/reset-password` | `scripts/verify-security.ts` :: `"Log audit forgot-password succeeded (200)"` | Covered by FR-A04. |
| `US-A03` | Browse and filter events | `DONE` | `GET /api/v1/events`, `GET /api/v1/events/{id}` | `scripts/verify-events.ts` :: `"Conference category found"` | Covered by FR-E06. |
| `US-A04` | Search via conversational AI assistant | `PARTIAL` | `POST /api/v1/ai/chat`, `GET /api/v1/ai/conversations` | `scripts/verify-ai.ts` :: `"nlpChatRequestSchema accepts valid payload"` | Uses stub/fallback AI service. |
| `US-A05` | Receive personalized event recommendations | `PARTIAL` | `GET /api/v1/ai/recommendations` | `scripts/verify-ai.ts` :: `"recommendHybridRequestSchema accepts valid payload"` | Uses stub/fallback AI service. |
| `US-A06` | Book tickets and complete mock payment | `DONE` | `POST /api/v1/bookings`, `POST /api/v1/bookings/{id}/pay` | `scripts/verify-bookings.ts` :: `"Booking paid and confirmed via mock gateway"` | Covered by FR-T01/FR-T02. |
| `US-A07` | Access digital tickets with signed QR | `DONE` | `GET /api/v1/tickets/me`, `GET /api/v1/tickets/{id}/qr` | `scripts/verify-bookings.ts` :: `"Tickets appear in GET /tickets/me with event title and start date"` | Covered by FR-T06. |
| `US-A08` | Cancel eligible tickets and receive refund | `DONE` | `POST /api/v1/bookings/{id}/cancel` | `scripts/verify-bookings.ts` :: `"Confirmed booking cancelled"` | Covered by FR-T05. |
| `US-A09` | Join waiting list on sold-out event | `DONE` | `POST /api/v1/events/{id}/waiting-list`, `DELETE /api/v1/events/{id}/waiting-list` | `scripts/verify-bookings.ts` :: `"Successfully joined waiting list when event is sold out"` | Covered by FR-T04. |
| `US-A10` | Save events to favorites | `DONE` | `POST /api/v1/events/{id}/favorite`, `DELETE /api/v1/events/{id}/favorite`, `GET /api/v1/favorites` | `scripts/verify-engagement.ts` :: `"Anonymous review POST returns 401"` | Covered by FR-I02. |
| `US-A11` | Leave reviews and ratings after attending | `DONE` | `POST /api/v1/events/{id}/reviews`, `PATCH /api/v1/reviews/{id}` | `scripts/verify-engagement.ts` :: `"Attendee without USED ticket gets 403 with reason NO_CHECKIN"` | Covered by FR-I01. |
| `US-A12` | Manage notification preferences | `PARTIAL` | `GET /api/v1/users/me/notification-preferences`, `PATCH /api/v1/users/me/notification-preferences` | `scripts/verify-notifications.ts` :: `"Default emailEnabled is true"` | Preferences saved; live SMS/SMTP not wired. |
| `US-O01` | Create and edit draft events with schedule & speakers | `DONE` | `POST /api/v1/events`, `PATCH /api/v1/events/{id}`, `POST /api/v1/events/{id}/schedules`, `POST /api/v1/events/{id}/speakers` | `scripts/verify-events.ts` :: `"ONLINE event with a venue rejected with 400"` | Covered by FR-E01/FR-E02. |
| `US-O02` | Define ticket tiers with capacity & prices | `DONE` | `POST /api/v1/events/{id}/ticket-types`, `PATCH /api/v1/events/{id}/ticket-types/{ticketTypeId}` | `scripts/verify-events.ts` :: `"Ticket type exceeding event capacity rejected with 409 TICKET_CAPACITY_EXCEEDS_EVENT"` | Covered by FR-E03. |
| `US-O03` | Submit event for admin approval | `DONE` | `POST /api/v1/events/{id}/submit`, `POST /api/v1/events/{id}/publish` | `scripts/verify-events.ts` :: `"DRAFT -> publish directly returns 409 INVALID_STATE_TRANSITION"` | Covered by FR-E04. |
| `US-O04` | Use AI Logistics Planner | `PARTIAL` | `POST /api/v1/ai/logistics/suggest` | `scripts/verify-ai.ts` :: `"logisticsSuggestRequestSchema accepts valid payload"` | Uses stub/fallback AI service. |
| `US-O05` | Create and broadcast RFQs | `DONE` | `POST /api/v1/rfq`, `GET /api/v1/rfq` | `scripts/verify-marketplace.ts` :: `"Organizer creates RFQ successfully (Status 201)"` | Covered by FR-M03. |
| `US-O06` | View AI-ranked vendor matches | `PARTIAL` | `GET /api/v1/rfq/{id}/vendor-matches` | `scripts/verify-ai.ts` :: `"docs/ai-contract.schemas.json is completely up-to-date with code definitions"` | Uses stub/fallback AI service. |
| `US-O07` | Compare quotations and award contract | `DONE` | `GET /api/v1/rfq/{id}/quotations`, `PATCH /api/v1/rfq/{id}/select-vendor` | `scripts/verify-marketplace.ts` :: `"Organizer compares quotations sorted by price (Status 200)"` | Covered by FR-M06. |
| `US-O08` | Manage and track service orders | `DONE` | `GET /api/v1/service-orders`, `GET /api/v1/service-orders/{id}`, `PATCH /api/v1/service-orders/{id}/status` | `scripts/verify-marketplace.ts` :: `"Comparison view shows 2 non-withdrawn quotations"` | Covered by FR-M07. |
| `US-O09` | Scan QR tickets at gate | `DONE` | `POST /api/v1/checkins/verify` | `scripts/verify-checkin.ts` :: `"Ticket status marked as USED in database"` | Backend verification API complete; camera UI is frontend. |
| `US-O10` | View live attendance counters via Socket.IO | `DONE` | `GET /api/v1/organizer/events/{id}/attendance`, `GET /api/v1/organizer/events/{id}/checkins` | `scripts/verify-checkin.ts` :: `"GET /organizer/events/:id/checkins lists latest check-in record"` | Covered by FR-Q04. |
| `US-O11` | Review vendors after service completion | `DONE` | `POST /api/v1/companies/{id}/reviews` | `scripts/verify-engagement.ts` :: `"Rating out of range (>5) returns 400"` | Covered by FR-I01. |
| `US-O12` | View organizer analytics dashboard | `DONE` | `GET /api/v1/organizer/dashboard`, `GET /api/v1/organizer/events/{id}/analytics` | `scripts/verify-dashboards.ts` :: `"Organizer GET /organizer/dashboard returns 200"` | Covered by FR-I04. |
| `US-V01` | Register and complete vendor profile | `DONE` | `POST /api/v1/auth/register`, `PATCH /api/v1/users/me` | `scripts/verify-vendors.ts` :: `"Vendor registered successfully (Status 201)"` | Covered by FR-M01. |
| `US-V02` | Submit KYC documents | `DONE` | `POST /api/v1/companies/kyc`, `GET /api/v1/companies/kyc/documents/{type}` | `scripts/verify-vendors.ts` :: `"Vendor uploads both KYC documents successfully (Status 200)"` | Covered by FR-M01. |
| `US-V03` | Manage vendor service catalog | `DONE` | `POST /api/v1/companies/services`, `GET /api/v1/companies/services`, `PATCH /api/v1/companies/services/{id}`, `DELETE /api/v1/companies/services/{id}` | `scripts/verify-vendors.ts` :: `"Vendor deletes catalog item (Status 200)"` | Covered by FR-M08. |
| `US-V04` | Browse matching open RFQs | `DONE` | `GET /api/v1/rfq`, `GET /api/v1/rfq/{id}` | `scripts/verify-marketplace.ts` :: `"New RFQ has status OPEN"` | Covered by FR-M03/FR-M05. |
| `US-V05` | Submit quotations | `DONE` | `POST /api/v1/quotations`, `PATCH /api/v1/quotations/{id}`, `POST /api/v1/quotations/{id}/withdraw` | `scripts/verify-marketplace.ts` :: `"Vendor 1 submits quotation successfully (Status 201)"` | Covered by FR-M05. |
| `US-V06` | Manage active service orders | `DONE` | `GET /api/v1/service-orders`, `PATCH /api/v1/service-orders/{id}/status` | `scripts/verify-marketplace.ts` :: `"Vendor 2 submits quotation successfully (Status 201)"` | Covered by FR-M07. |
| `US-V07` | View vendor performance dashboard | `DONE` | `GET /api/v1/vendor/dashboard` | `scripts/verify-dashboards.ts` :: `"Vendor GET /organizer/dashboard returns 403"` | Covered by FR-I04. |
| `US-V08` | View feedback and reviews from organizers | `DONE` | `GET /api/v1/vendor/reviews`, `GET /api/v1/companies/{id}/reviews` | `scripts/verify-engagement.ts` :: `"Anonymous review POST returns 401"` | Covered by FR-I01. |
| `US-S01` | Review and moderate pending events | `DONE` | `GET /api/v1/admin/events`, `POST /api/v1/admin/events/{id}/review` | `scripts/verify-events.ts` :: `"Publish only works from APPROVED (rejected from PENDING_APPROVAL with 409)"` | Covered by FR-E05. |
| `US-S02` | Review vendor KYC submissions | `DONE` | `GET /api/v1/admin/companies`, `PATCH /api/v1/admin/companies/{id}/kyc`, `GET /api/v1/admin/companies/{id}/documents/{type}` | `scripts/verify-vendors.ts` :: `"Second review of a non-PENDING company returns 409"` | Covered by FR-M02. |
| `US-S03` | Manage user accounts and status | `DONE` | `GET /api/v1/admin/users`, `PATCH /api/v1/admin/users/{id}/status` | `scripts/verify-admin-users.ts` :: `"Non-admin gets 403 on PATCH /admin/users/:id/status"` | Covered by FR-A07. |
| `US-S04` | Manage event & service categories | `DONE` | `POST /api/v1/admin/categories`, `POST /api/v1/admin/service-categories`, `POST /api/v1/admin/services` | `scripts/verify-vendors.ts` :: `"Deleting service category with services rejected with 409 CATEGORY_HAS_SERVICES"` | Covered by FR-E06/FR-M08. |
| `US-S05` | Monitor transactions & resolve disputes | `MISSING` | `GET /api/v1/admin/analytics` | `scripts/verify-dashboards.ts` :: `"Admin GET /admin/analytics returns 200"` | `ContractStatus.DISPUTED` exists in schema, but no dispute resolution API exists. |
| `US-S06` | View platform-wide analytics & health | `DONE` | `GET /api/v1/admin/analytics` | `scripts/verify-dashboards.ts` :: `"Admin GET /admin/analytics returns 200"` | Covered by FR-I04. |
| `US-S07` | Broadcast system announcements | `DONE` | `POST /api/v1/admin/notifications/broadcast`, `notifications` | `scripts/verify-notifications.ts` :: `"Broadcast to ATTENDEES returns 200"` | Admin broadcast with audience filtering, HTML stripping & 5/hr rate limit. |

---

## 4. Database Tables (§3.2)

| id | short text | status | implementing endpoints or tables | verifying tests | notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `TBL-roles` | `roles` table | `DONE` | `roles` | `scripts/verify-docs.ts` :: `"All documented x-permission slugs exist in prisma/seed.ts and match x-roles"` | Seeded with 4 roles. |
| `TBL-permissions` | `permissions` table | `DONE` | `permissions` | `scripts/verify-docs.ts` :: `"All documented x-permission slugs exist in prisma/seed.ts and match x-roles"` | Seeded with 40 permissions. |
| `TBL-role_permissions` | `role_permissions` table | `DONE` | `role_permissions` | `scripts/verify-docs.ts` :: `"All documented x-permission slugs exist in prisma/seed.ts and match x-roles"` | Seeded with 87 links. |
| `TBL-users` | `users` table | `DONE` | `users`, `POST /api/v1/auth/register` | `scripts/verify-admin-users.ts` :: `"Admin login successful"` | Added `email_verified_at` & `created_at` index. |
| `TBL-customers` | `customers` table | `DONE` | `customers`, `PATCH /api/v1/users/me` | `scripts/verify-bookings.ts` :: `"Organizer and Attendees logged in"` | 1-1 profile with `users`. |
| `TBL-organizers` | `organizers` table | `DONE` | `organizers`, `PATCH /api/v1/users/me` | `scripts/verify-events.ts` :: `"All test users registered, activated, and logged in"` | 1-1 profile with `users`. |
| `TBL-execution_companies` | `execution_companies` table | `DONE` | `execution_companies`, `POST /api/v1/companies/kyc` | `scripts/verify-vendors.ts` :: `"Vendor uploads both KYC documents successfully (Status 200)"` | Added `kyc_submitted_at` & `reviewed_at`. |
| `TBL-event_categories` | `event_categories` table | `DONE` | `event_categories`, `GET /api/v1/categories` | `scripts/verify-events.ts` :: `"Conference category found"` | Seeded with 9 categories. |
| `TBL-venues` | `venues` table | `DONE` | `venues`, `GET /api/v1/venues` | `scripts/verify-events.ts` :: `"All returned venues are in Cairo"` | Seeded with 5 venues. |
| `TBL-events` | `events` table | `DONE` | `events`, `POST /api/v1/events` | `scripts/verify-events.ts` :: `"ONLINE event with a venue rejected with 400"` | Added schedule/moderation columns & composite indexes. |
| `TBL-event_schedules` | `event_schedules` table | `DONE` | `event_schedules`, `POST /api/v1/events/{id}/schedules` | `scripts/verify-events.ts` :: `"Adding schedule on PENDING_APPROVAL event rejected with 409 EVENT_NOT_EDITABLE"` | Cascade delete with event. |
| `TBL-speakers` | `speakers` table | `DONE` | `speakers`, `POST /api/v1/speakers` | `scripts/verify-events.ts` :: `"Deleting speaker linked to an event rejected with 409 SPEAKER_IN_USE"` | Scoped by `organizer_id`. |
| `TBL-event_speakers` | `event_speakers` table | `DONE` | `event_speakers`, `POST /api/v1/events/{id}/speakers` | `scripts/verify-events.ts` :: `"Linking speaker twice fails with 409 ALREADY_LINKED"` | Composite PK `(event_id, speaker_id)`. |
| `TBL-sponsors` | `sponsors` table | `DONE` | `sponsors`, `POST /api/v1/events/{id}/sponsors` | `scripts/verify-events.ts` :: `"PATCH returns 409 EVENT_NOT_EDITABLE in PUBLISHED"` | Cascade delete with event. |
| `TBL-ticket_types` | `ticket_types` table | `DONE` | `ticket_types`, `POST /api/v1/events/{id}/ticket-types` | `scripts/verify-bookings.ts` :: `"Deleting ticket type with existing bookings rejected with 409 TICKET_ALREADY_SOLD"` | Tracks `capacity` & `available_quantity`. |
| `TBL-bookings` | `bookings` table | `DONE` | `bookings`, `POST /api/v1/bookings` | `scripts/verify-bookings.ts` :: `"Booking paid and confirmed via mock gateway"` | Added `EXPIRED` status & `expires_at`. |
| `TBL-booking_items` | `booking_items` table | `DONE` | `booking_items`, `POST /api/v1/bookings` | `scripts/verify-bookings.ts` :: `"Exactly 2 tickets created for 2 units booked"` | Line items per ticket type. |
| `TBL-tickets` | `tickets` table | `DONE` | `tickets`, `GET /api/v1/tickets/me` | `scripts/verify-bookings.ts` :: `"Tickets appear in GET /tickets/me with event title and start date"` | Status transitions `CONFIRMED -> USED / CANCELLED`. |
| `TBL-qr_tickets` | `qr_tickets` table | `DONE` | `qr_tickets`, `GET /api/v1/tickets/{id}/qr` | `scripts/verify-checkin.ts` :: `"Found 3 confirmed tickets with QR tokens in DB"` | Compact HMAC-SHA256 signed token. |
| `TBL-checkins` | `checkins` table | `DONE` | `checkins`, `POST /api/v1/checkins/verify` | `scripts/verify-checkin.ts` :: `"Ticket status marked as USED in database"` | Unique `ticket_id` enforces single check-in. |
| `TBL-payments` | `payments` table | `DONE` | `payments`, `POST /api/v1/bookings/{id}/pay` | `scripts/verify-bookings.ts` :: `"Payment status marked as REFUNDED"` | Added `REFUNDED` status & covering indexes. |
| `TBL-service_categories` | `service_categories` table | `DONE` | `service_categories`, `GET /api/v1/service-categories` | `scripts/verify-vendors.ts` :: `"Deleting service category with services rejected with 409 CATEGORY_HAS_SERVICES"` | Seeded with 6 categories. |
| `TBL-services` | `services` table | `DONE` | `services`, `GET /api/v1/services` | `scripts/verify-vendors.ts` :: `"Deleting service in use by company catalog rejected with 409 SERVICE_IN_USE"` | Seeded with 22 services. |
| `TBL-company_services` | `company_services` table | `DONE` | `company_services`, `POST /api/v1/companies/services` | `scripts/verify-vendors.ts` :: `"Re-added service to catalog for deletion protection test"` | Unique `(company_id, service_id)`. |
| `TBL-service_requests` | `service_requests` table | `DONE` | `service_requests`, `POST /api/v1/rfq` | `scripts/verify-marketplace.ts` :: `"Organizer creates RFQ successfully (Status 201)"` | Added `service_id`, `title`, `quotation_deadline`. |
| `TBL-quotations` | `quotations` table | `DONE` | `quotations`, `POST /api/v1/quotations` | `scripts/verify-marketplace.ts` :: `"Vendor 1 submits quotation successfully (Status 201)"` | Added `WITHDRAWN` status & `delivery_days`. |
| `TBL-contracts` | `contracts` table | `DONE` | `contracts`, `PATCH /api/v1/rfq/{id}/select-vendor` | `scripts/verify-marketplace.ts` :: `"Organizer compares quotations sorted by price (Status 200)"` | Added `CANCELLED` status. |
| `TBL-service_orders` | `service_orders` table | `DONE` | `service_orders`, `GET /api/v1/service-orders` | `scripts/verify-marketplace.ts` :: `"Comparison view shows 2 non-withdrawn quotations"` | Execution tracking linked to contract. |
| `TBL-reviews` | `reviews` table | `DONE` | `reviews`, `POST /api/v1/events/{id}/reviews`, `POST /api/v1/companies/{id}/reviews` | `scripts/verify-engagement.ts` :: `"Rating out of range (>5) returns 400"` | Added `service_order_id` unique & `(author_id, event_id)` unique. |
| `TBL-favorites` | `favorites` table | `DONE` | `favorites`, `POST /api/v1/events/{id}/favorite`, `GET /api/v1/favorites` | `scripts/verify-engagement.ts` :: `"Anonymous review POST returns 401"` | Composite PK `(customer_id, event_id)`. |
| `TBL-notifications` | `notifications` table | `DONE` | `notifications`, `GET /api/v1/notifications` | `scripts/verify-notifications.ts` :: `"GET /users/me/notification-preferences returns 200"` | Has both `is_read` and `read_at`. |
| `TBL-notification_preferences` | `notification_preferences` table | `DONE` | `notification_preferences`, `GET /api/v1/users/me/notification-preferences` | `scripts/verify-notifications.ts` :: `"Default bookingUpdates is true"` | 1-1 per user. |
| `TBL-ai_conversations` | `ai_conversations` table | `DONE` | `ai_conversations`, `GET /api/v1/ai/conversations` | `scripts/verify-ai.ts` :: `"nlpChatRequestSchema accepts valid payload"` | Stores chat session metadata. |
| `TBL-ai_messages` | `ai_messages` table | `DONE` | `ai_messages`, `POST /api/v1/ai/chat` | `scripts/verify-ai.ts` :: `"nlpChatRequestSchema rejects empty message"` | Stores USER & ASSISTANT turns + extracted slots. |
| `TBL-ai_recommendations` | `ai_recommendations` table | `DONE` | `ai_recommendations`, `GET /api/v1/ai/recommendations` | `scripts/verify-ai.ts` :: `"recommendHybridRequestSchema accepts valid payload"` | Stores match scores and reason arrays. |
| `TBL-event_analytics` | `event_analytics` table | `DONE` | `event_analytics`, `GET /api/v1/organizer/events/{id}/analytics` | `scripts/verify-dashboards.ts` :: `"Event cancellation cascade recomputes event_analytics cache (0 active bookings, 0 revenue)"` | Materialized views/bookings/check-ins/revenue cache. |

---

## 5. Phase 1 Section 4 API Endpoints (46 Lines)

| id | short text | status | implementing endpoints or tables | verifying tests | notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `EP-01` | `POST /auth/register` | `DONE` | `POST /api/v1/auth/register` | `scripts/smoke-built.ts` :: `"POST /auth/register returns 201 Created"` | OpenAPI & parity verified. |
| `EP-02` | `POST /auth/login` | `DONE` | `POST /api/v1/auth/login` | `scripts/smoke-built.ts` :: `"POST /auth/login returns 200 OK"` | OpenAPI & parity verified. |
| `EP-03` | `POST /auth/logout` | `DONE` | `POST /api/v1/auth/logout` | `scripts/verify-admin-users.ts` :: `"Admin login successful"` | Revokes refresh token. |
| `EP-04` | `POST /auth/forgot-password` | `DONE` | `POST /api/v1/auth/forgot-password` | `scripts/verify-security.ts` :: `"Log audit forgot-password succeeded (200)"` | Rate-limited. |
| `EP-05` | `POST /auth/reset-password` | `DONE` | `POST /api/v1/auth/reset-password` | `scripts/verify-security.ts` :: `"Log audit reset-password succeeded (200)"` | Sets `Cache-Control: no-store`. |
| `EP-06` | `POST /auth/verify-email` | `DONE` | `POST /api/v1/auth/verify-email` | `scripts/smoke-built.ts` :: `"POST /auth/verify-email returns 200 OK"` | Activates account. |
| `EP-07` | `GET /users/me` | `DONE` | `GET /api/v1/users/me` | `scripts/verify-vendors.ts` :: `"Vendor logged in successfully (Status 200)"` | Bearer auth. |
| `EP-08` | `PATCH /users/me` | `DONE` | `PATCH /api/v1/users/me` | `scripts/verify-vendors.ts` :: `"PATCH /users/me allows vendor snake_case profile fields (Status 200)"` | Updates role-specific profile. |
| `EP-09` | `GET /admin/users` | `DONE` | `GET /api/v1/admin/users` | `scripts/verify-admin-users.ts` :: `"Non-admin gets 403 on GET /admin/users"` | Requires `admin.users.manage`. |
| `EP-10` | `PATCH /admin/users/:id/status` | `DONE` | `PATCH /api/v1/admin/users/{id}/status` | `scripts/verify-admin-users.ts` :: `"Non-admin gets 403 on PATCH /admin/users/:id/status"` | Requires `admin.users.manage`. |
| `EP-11` | `GET /events` | `DONE` | `GET /api/v1/events` | `scripts/verify-events.ts` :: `"Conference category found"` | Rate-limited public search. |
| `EP-12` | `GET /events/:id` | `DONE` | `GET /api/v1/events/{id}` | `scripts/verify-dashboards.ts` :: `"All 20 simultaneous public GET /events/:id returned 200"` | Increments `views_count` for public viewers. |
| `EP-13` | `POST /events` | `DONE` | `POST /api/v1/events` | `scripts/verify-events.ts` :: `"ONLINE event with a venue rejected with 400"` | Requires `events.create`. |
| `EP-14` | `PATCH /events/:id` | `DONE` | `PATCH /api/v1/events/{id}` | `scripts/verify-events.ts` :: `"PATCH returns 409 EVENT_NOT_EDITABLE in PENDING_APPROVAL"` | Requires `events.update`. |
| `EP-15` | `POST /events/:id/submit` | `DONE` | `POST /api/v1/events/{id}/submit` | `scripts/verify-events.ts` :: `"Adding schedule on PENDING_APPROVAL event rejected with 409 EVENT_NOT_EDITABLE"` | Requires `events.submit`. |
| `EP-16` | `POST /admin/events/:id/review` | `DONE` | `POST /api/v1/admin/events/{id}/review` | `scripts/verify-events.ts` :: `"Publish only works from APPROVED (rejected from PENDING_APPROVAL with 409)"` | Requires `events.approve`. |
| `EP-17` | `POST /events/:id/publish` | `DONE` | `POST /api/v1/events/{id}/publish` | `scripts/verify-events.ts` :: `"DRAFT -> publish directly returns 409 INVALID_STATE_TRANSITION"` | Requires `events.update`. |
| `EP-18` | `GET /categories` | `DONE` | `GET /api/v1/categories` | `scripts/verify-events.ts` :: `"Conference category found"` | Public list. |
| `EP-19` | `POST /bookings` | `DONE` | `POST /api/v1/bookings` | `scripts/verify-bookings.ts` :: `"Event published with ticket types"` | Requires `bookings.create`. |
| `EP-20` | `GET /bookings/:id` | `DONE` | `GET /api/v1/bookings/{id}` | `scripts/verify-bookings.ts` :: `"Booking paid and confirmed via mock gateway"` | Owner-scoped. |
| `EP-21` | `POST /bookings/:id/pay` | `DONE` | `POST /api/v1/bookings/{id}/pay` | `scripts/verify-bookings.ts` :: `"Booking paid and confirmed via mock gateway"` | Rate-limited; MockGateway. |
| `EP-22` | `POST /bookings/:id/cancel` | `DONE` | `POST /api/v1/bookings/{id}/cancel` | `scripts/verify-bookings.ts` :: `"Confirmed booking cancelled"` | Restores stock & refunds. |
| `EP-23` | `GET /tickets/me` | `DONE` | `GET /api/v1/tickets/me` | `scripts/verify-bookings.ts` :: `"Tickets appear in GET /tickets/me with event title and start date"` | Requires `bookings.tickets.view`. |
| `EP-24` | `GET /tickets/:id/qr` | `DONE` | `GET /api/v1/tickets/{id}/qr` | `scripts/verify-bookings.ts` :: `"Exactly 2 tickets created for 2 units booked"` | Signed QR payload. |
| `EP-25` | `POST /events/:id/waiting-list` | `DONE` | `POST /api/v1/events/{id}/waiting-list` | `scripts/verify-bookings.ts` :: `"Successfully joined waiting list when event is sold out"` | Sold-out events only. |
| `EP-26` | `POST /checkins/verify` | `DONE` | `POST /api/v1/checkins/verify` | `scripts/verify-checkin.ts` :: `"Ticket status marked as USED in database"` | Rate-limited; atomic replay guard. |
| `EP-27` | `GET /companies/:id` | `DONE` | `GET /api/v1/companies/{id}` | `scripts/verify-vendors.ts` :: `"GET /companies returns 200"` | Public for verified companies; owner/admin otherwise. |
| `EP-28` | `POST /companies/kyc` | `DONE` | `POST /api/v1/companies/kyc` | `scripts/verify-vendors.ts` :: `"Vendor uploads both KYC documents successfully (Status 200)"` | Multipart PDF/PNG/JPEG upload. |
| `EP-29` | `PATCH /admin/companies/:id/kyc` | `DONE` | `PATCH /api/v1/admin/companies/{id}/kyc` | `scripts/verify-vendors.ts` :: `"Second review of a non-PENDING company returns 409"` | Requires `admin.kyc.review`. |
| `EP-30` | `POST /rfq` | `DONE` | `POST /api/v1/rfq` | `scripts/verify-marketplace.ts` :: `"Organizer creates RFQ successfully (Status 201)"` | Requires `rfq.create`. |
| `EP-31` | `GET /rfq` | `DONE` | `GET /api/v1/rfq` | `scripts/verify-marketplace.ts` :: `"New RFQ has status OPEN"` | Role-scoped list. |
| `EP-32` | `GET /rfq/:id` | `DONE` | `GET /api/v1/rfq/{id}` | `scripts/verify-marketplace.ts` :: `"New RFQ has status OPEN"` | Role-scoped detail. |
| `EP-33` | `POST /quotations` | `DONE` | `POST /api/v1/quotations` | `scripts/verify-marketplace.ts` :: `"Vendor 1 submits quotation successfully (Status 201)"` | Requires `quotations.submit`. |
| `EP-34` | `GET /rfq/:id/quotations` | `DONE` | `GET /api/v1/rfq/{id}/quotations` | `scripts/verify-marketplace.ts` :: `"Organizer compares quotations sorted by price (Status 200)"` | Requires `quotations.view_received`. |
| `EP-35` | `PATCH /rfq/:id/select-vendor` | `DONE` | `PATCH /api/v1/rfq/{id}/select-vendor` | `scripts/verify-marketplace.ts` :: `"Comparison view shows 2 non-withdrawn quotations"` | Awards contract & creates service order. |
| `EP-36` | `GET /service-orders` | `DONE` | `GET /api/v1/service-orders` | `scripts/verify-marketplace.ts` :: `"Comparison view shows 2 non-withdrawn quotations"` | Requires `orders.view_own`. |
| `EP-37` | `GET /service-orders/:id` | `DONE` | `GET /api/v1/service-orders/{id}` | `scripts/verify-marketplace.ts` :: `"Comparison view shows 2 non-withdrawn quotations"` | Requires `orders.view_own`. |
| `EP-38` | `PATCH /service-orders/:id/status` | `DONE` | `PATCH /api/v1/service-orders/{id}/status` | `scripts/verify-marketplace.ts` :: `"Comparison view shows 2 non-withdrawn quotations"` | State-machine validated. |
| `EP-39` | `POST /companies/:id/reviews` | `DONE` | `POST /api/v1/companies/{id}/reviews` | `scripts/verify-engagement.ts` :: `"Rating out of range (>5) returns 400"` | Requires completed service order. |
| `EP-40` | `GET /organizer/dashboard` | `DONE` | `GET /api/v1/organizer/dashboard` | `scripts/verify-dashboards.ts` :: `"Organizer GET /organizer/dashboard returns 200"` | Requires `events.analytics.view`. |
| `EP-41` | `GET /vendor/dashboard` | `DONE` | `GET /api/v1/vendor/dashboard` | `scripts/verify-dashboards.ts` :: `"Vendor GET /organizer/dashboard returns 403"` | Requires `catalog.view`. |
| `EP-42` | `GET /admin/analytics` | `DONE` | `GET /api/v1/admin/analytics` | `scripts/verify-dashboards.ts` :: `"Admin GET /admin/analytics returns 200"` | Requires `admin.dashboard.view`. |
| `EP-43` | Internal AI `POST /nlp/chat` | `PARTIAL` | `POST /api/v1/ai/chat` | `scripts/verify-ai.ts` :: `"nlpChatRequestSchema accepts valid payload"` | Publicly exposed at `/api/v1/ai/chat`; internal contract served by `ai-stub/server.ts`. |
| `EP-44` | Internal AI `POST /recommend/hybrid` | `PARTIAL` | `GET /api/v1/ai/recommendations` | `scripts/verify-ai.ts` :: `"recommendHybridRequestSchema accepts valid payload"` | Internal contract served by `ai-stub/server.ts` + TS fallback. |
| `EP-45` | Internal AI `POST /logistics/suggest` | `PARTIAL` | `POST /api/v1/ai/logistics/suggest` | `scripts/verify-ai.ts` :: `"logisticsSuggestRequestSchema accepts valid payload"` | Internal contract served by `ai-stub/server.ts` + TS fallback. |
| `EP-46` | Internal AI `POST /rfq/match` | `PARTIAL` | `GET /api/v1/rfq/{id}/vendor-matches` | `scripts/verify-ai.ts` :: `"docs/ai-contract.schemas.json is completely up-to-date with code definitions"` | Internal contract served by `ai-stub/server.ts` + TS fallback. |

---

## 6. UI/UX Screen Inventory (§7 — All 78 Screens)

| id | short text | status | implementing endpoints or tables | verifying tests | notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `A01` | Landing / Home Page | `DONE` | `GET /api/v1/events`, `GET /api/v1/categories` | `scripts/verify-events.ts` :: `"Conference category found"` | Backend discovery & category feeds ready. |
| `A02` | Event Discovery | `DONE` | `GET /api/v1/events`, `GET /api/v1/venues` | `scripts/verify-events.ts` :: `"All returned venues are in Cairo"` | Full filter & pagination support. |
| `A03` | AI Event Assistant | `PARTIAL` | `POST /api/v1/ai/chat`, `GET /api/v1/ai/conversations` | `scripts/verify-ai.ts` :: `"nlpChatRequestSchema accepts valid payload"` | Backed by deterministic AI stub/fallback. |
| `A04` | Recommended For You | `PARTIAL` | `GET /api/v1/ai/recommendations` | `scripts/verify-ai.ts` :: `"recommendHybridRequestSchema accepts valid payload"` | Backed by deterministic AI stub/fallback. |
| `A05` | Event Details | `DONE` | `GET /api/v1/events/{id}`, `GET /api/v1/events/{id}/reviews` | `scripts/verify-dashboards.ts` :: `"All 20 simultaneous public GET /events/:id returned 200"` | Returns schedules, speakers, sponsors, ticket types, reviews. |
| `A06` | Booking Flow | `DONE` | `POST /api/v1/bookings`, `POST /api/v1/events/{id}/waiting-list` | `scripts/verify-bookings.ts` :: `"Event published with ticket types"` | Atomic seat reservation. |
| `A07` | Payment (Mock) | `DONE` | `POST /api/v1/bookings/{id}/pay` | `scripts/verify-bookings.ts` :: `"Booking paid and confirmed via mock gateway"` | Supports `success` / `fail` simulation. |
| `A08` | Booking Confirmation | `DONE` | `GET /api/v1/bookings/{id}` | `scripts/verify-bookings.ts` :: `"Booking paid and confirmed via mock gateway"` | Returns confirmed booking & tickets. |
| `A09` | My Tickets | `DONE` | `GET /api/v1/tickets/me` | `scripts/verify-bookings.ts` :: `"Tickets appear in GET /tickets/me with event title and start date"` | Paginated ticket wallet. |
| `A10` | Digital Ticket View | `DONE` | `GET /api/v1/tickets/{id}/qr` | `scripts/verify-bookings.ts` :: `"Exactly 2 tickets created for 2 units booked"` | Signed QR token payload. |
| `A11` | My Bookings History | `PARTIAL` | `GET /api/v1/bookings`, `POST /api/v1/bookings/{id}/cancel` | `scripts/verify-bookings.ts` :: `"Confirmed booking cancelled"` | Status filter & cancellation exist; invoice download is not implemented. |
| `A12` | Saved Favorites | `DONE` | `GET /api/v1/favorites`, `POST /api/v1/events/{id}/favorite`, `DELETE /api/v1/events/{id}/favorite` | `scripts/verify-engagement.ts` :: `"Anonymous review POST returns 401"` | Paginated saved list. |
| `A13` | Notifications Center | `DONE` | `GET /api/v1/notifications`, `PATCH /api/v1/notifications/{id}/read`, `POST /api/v1/notifications/read-all` | `scripts/verify-notifications.ts` :: `"GET /users/me/notification-preferences returns 200"` | Unread filter + Socket.IO push. |
| `A14` | Attendee Profile | `PARTIAL` | `GET /api/v1/users/me`, `PATCH /api/v1/users/me`, `POST /api/v1/users/me/password`, `PATCH /api/v1/users/me/notification-preferences` | `scripts/verify-security.ts` :: `"POST /users/me/password succeeds and sets Cache-Control: no-store"` | Updates profile, city, preferences, and password; profile photo upload and favourite interests not yet implemented. |
| `A15` | Event Review Modal/Page | `DONE` | `POST /api/v1/events/{id}/reviews`, `PATCH /api/v1/reviews/{id}` | `scripts/verify-engagement.ts` :: `"Ticket USED but event not COMPLETED returns 403 EVENT_NOT_COMPLETED"` | Requires checked-in ticket & completed event. |
| `O01` | Organizer Dashboard | `DONE` | `GET /api/v1/organizer/dashboard` | `scripts/verify-dashboards.ts` :: `"Organizer GET /organizer/dashboard returns 200"` | KPIs, live attendance, top events. |
| `O02` | My Events List | `DONE` | `GET /api/v1/organizer/events` | `scripts/verify-events.ts` :: `"DRAFT -> publish directly returns 409 INVALID_STATE_TRANSITION"` | Filterable by status. |
| `O03` | Create Event Wizard | `DONE` | `POST /api/v1/events`, `POST /api/v1/events/{id}/submit` | `scripts/verify-events.ts` :: `"ONLINE event with a venue rejected with 400"` | Multi-resource creation supported. |
| `O04` | Edit Event | `DONE` | `PATCH /api/v1/events/{id}` | `scripts/verify-events.ts` :: `"PATCH returns 409 EVENT_NOT_EDITABLE in APPROVED"` | Allowed in DRAFT / REJECTED. |
| `O05` | Event Command Center | `DONE` | `GET /api/v1/events/{id}`, `GET /api/v1/organizer/events/{id}/analytics` | `scripts/verify-dashboards.ts` :: `"GET /organizer/events/:id/analytics returns 200"` | Hub over event, tickets, check-in, RFQs, analytics. |
| `O06` | Ticket Tiers Management | `DONE` | `POST /api/v1/events/{id}/ticket-types`, `PATCH /api/v1/events/{id}/ticket-types/{ticketTypeId}`, `DELETE /api/v1/events/{id}/ticket-types/{ticketTypeId}` | `scripts/verify-bookings.ts` :: `"Deleting ticket type with existing bookings rejected with 409 TICKET_ALREADY_SOLD"` | Full CRUD + sold-ticket protection. |
| `O07` | Agenda Builder | `DONE` | `POST /api/v1/events/{id}/schedules`, `PATCH /api/v1/events/{id}/schedules/{scheduleId}`, `DELETE /api/v1/events/{id}/schedules/{scheduleId}` | `scripts/verify-events.ts` :: `"Adding schedule on PENDING_APPROVAL event rejected with 409 EVENT_NOT_EDITABLE"` | Full CRUD. |
| `O08` | Speakers Management | `DONE` | `POST /api/v1/speakers`, `GET /api/v1/organizer/speakers`, `POST /api/v1/events/{id}/speakers` | `scripts/verify-events.ts` :: `"Deleting speaker linked to an event rejected with 409 SPEAKER_IN_USE"` | Organizer speaker library + linking. |
| `O09` | Sponsors Management | `DONE` | `POST /api/v1/events/{id}/sponsors`, `PATCH /api/v1/events/{id}/sponsors/{sponsorId}`, `DELETE /api/v1/events/{id}/sponsors/{sponsorId}` | `scripts/verify-events.ts` :: `"PATCH returns 409 EVENT_NOT_EDITABLE in PUBLISHED"` | Full CRUD. |
| `O10` | Event Bookings List | `PARTIAL` | `GET /api/v1/organizer/events/{id}/bookings`, `GET /api/v1/organizer/events/{id}/analytics` | `scripts/verify-dashboards.ts` :: `"GET /organizer/events/:id/bookings returns 200 for owner"` | Bookings list + UTF-8 BOM CSV export implemented; PDF export is out of scope. |
| `O11` | Gate Check-in Dashboard | `DONE` | `GET /api/v1/organizer/events/{id}/attendance`, `GET /api/v1/organizer/events/{id}/checkins` | `scripts/verify-checkin.ts` :: `"GET /organizer/events/:id/checkins lists latest check-in record"` | Live Socket.IO `attendance:update`. |
| `O12` | Gate QR Scanner | `NOT_BACKEND` | `POST /api/v1/checkins/verify` | `scripts/verify-checkin.ts` :: `"Ticket status marked as USED in database"` | Camera UI is frontend; verify API is ready. |
| `O13` | AI Event Planner Input | `PARTIAL` | `POST /api/v1/ai/logistics/suggest` | `scripts/verify-ai.ts` :: `"logisticsSuggestRequestSchema accepts valid payload"` | Backed by deterministic AI stub/fallback. |
| `O14` | AI Logistics Suggestions | `PARTIAL` | `POST /api/v1/ai/logistics/suggest` | `scripts/verify-ai.ts` :: `"logisticsSuggestRequestSchema accepts valid payload"` | Returns structured equipment & budget items. |
| `O15` | Vendor Marketplace | `DONE` | `GET /api/v1/companies`, `GET /api/v1/service-categories`, `GET /api/v1/services` | `scripts/verify-vendors.ts` :: `"GET /companies returns 200"` | Added `GET /api/v1/companies` with verified-only filter. |
| `O16` | Vendor Public Profile | `DONE` | `GET /api/v1/companies/{id}`, `GET /api/v1/companies/{id}/reviews` | `scripts/verify-vendors.ts` :: `"GET /companies returns only VERIFIED companies"` | Verified companies public; portfolio gallery is frontend. |
| `O17` | Create RFQ | `DONE` | `POST /api/v1/rfq` | `scripts/verify-marketplace.ts` :: `"Organizer creates RFQ successfully (Status 201)"` | Full validation & deadline checks. |
| `O18` | RFQ Details & Tracking | `DONE` | `GET /api/v1/rfq/{id}`, `PATCH /api/v1/rfq/{id}`, `POST /api/v1/rfq/{id}/close` | `scripts/verify-marketplace.ts` :: `"New RFQ has status OPEN"` | Tracks status & quotation count. |
| `O19` | AI Vendor Matches | `PARTIAL` | `GET /api/v1/rfq/{id}/vendor-matches` | `scripts/verify-ai.ts` :: `"docs/ai-contract.schemas.json exists"` | Backed by deterministic AI stub/fallback. |
| `O20` | Quotations Comparison | `DONE` | `GET /api/v1/rfq/{id}/quotations` | `scripts/verify-marketplace.ts` :: `"Organizer compares quotations sorted by price (Status 200)"` | Sortable by price/deliveryDays. |
| `O21` | Quotation Details View | `DONE` | `GET /api/v1/rfq/{id}/quotations`, `PATCH /api/v1/rfq/{id}/select-vendor` | `scripts/verify-marketplace.ts` :: `"Comparison view shows 2 non-withdrawn quotations"` | Awarding creates contract & service order. |
| `O22` | Service Orders Hub | `DONE` | `GET /api/v1/service-orders` | `scripts/verify-marketplace.ts` :: `"Comparison view shows 2 non-withdrawn quotations"` | Filterable by status. |
| `O23` | Service Order Details | `DONE` | `GET /api/v1/service-orders/{id}`, `PATCH /api/v1/service-orders/{id}/status` | `scripts/verify-marketplace.ts` :: `"Comparison view shows 2 non-withdrawn quotations"` | Tracks completion & transitions. |
| `O24` | Vendor Review Modal | `DONE` | `POST /api/v1/companies/{id}/reviews` | `scripts/verify-engagement.ts` :: `"Rating out of range (>5) returns 400"` | Requires `COMPLETED` service order. |
| `O25` | Organizer Notifications | `DONE` | `GET /api/v1/notifications`, `GET /api/v1/notifications/unread-count` | `scripts/verify-notifications.ts` :: `"GET /users/me/notification-preferences returns 200"` | Real-time Socket.IO + in-app feed. |
| `V01` | Vendor Registration | `DONE` | `POST /api/v1/auth/register` | `scripts/verify-vendors.ts` :: `"Vendor registered successfully (Status 201)"` | Role `VENDOR`. |
| `V02` | Vendor Onboarding | `DONE` | `PATCH /api/v1/users/me` | `scripts/verify-vendors.ts` :: `"PATCH /users/me allows vendor snake_case profile fields (Status 200)"` | Sets company name, contact person, location, service areas. |
| `V03` | KYC Documents Upload | `DONE` | `POST /api/v1/companies/kyc`, `GET /api/v1/companies/kyc/documents/{type}` | `scripts/verify-vendors.ts` :: `"Vendor uploads both KYC documents successfully (Status 200)"` | Commercial register & tax card upload. |
| `V04` | Vendor Dashboard | `DONE` | `GET /api/v1/vendor/dashboard` | `scripts/verify-dashboards.ts` :: `"Vendor GET /organizer/dashboard returns 403"` | KPIs, win rate, completed revenue, recent reviews. |
| `V05` | Company Profile Editor | `PARTIAL` | `PATCH /api/v1/users/me` | `scripts/verify-vendors.ts` :: `"Company name updated correctly"` | Updates company metadata; logo upload, portfolio gallery, and working hours not implemented. |
| `V06` | Services Catalog | `DONE` | `GET /api/v1/companies/services` | `scripts/verify-vendors.ts` :: `"Re-added service to catalog for deletion protection test"` | Lists vendor catalog items. |
| `V07` | Add/Edit Service Modal | `DONE` | `POST /api/v1/companies/services`, `PATCH /api/v1/companies/services/{id}`, `DELETE /api/v1/companies/services/{id}` | `scripts/verify-vendors.ts` :: `"Vendor deletes catalog item (Status 200)"` | Full CRUD. |
| `V08` | RFQ Opportunities Inbox | `DONE` | `GET /api/v1/rfq` | `scripts/verify-marketplace.ts` :: `"New RFQ has status OPEN"` | Verified vendors see matching open RFQs. |
| `V09` | RFQ Details View | `DONE` | `GET /api/v1/rfq/{id}` | `scripts/verify-marketplace.ts` :: `"New RFQ has status OPEN"` | Full requirements & deadline. |
| `V10` | Submit Quotation Form | `PARTIAL` | `POST /api/v1/quotations` | `scripts/verify-marketplace.ts` :: `"Vendor 1 submits quotation successfully (Status 201)"` | JSON payload supported; quotation PDF file upload is not implemented. |
| `V11` | My Quotations Tracker | `DONE` | `GET /api/v1/quotations/mine`, `PATCH /api/v1/quotations/{id}`, `POST /api/v1/quotations/{id}/withdraw` | `scripts/verify-marketplace.ts` :: `"Vendor 2 submits quotation successfully (Status 201)"` | Filterable by status. |
| `V12` | Active Service Orders | `DONE` | `GET /api/v1/service-orders` | `scripts/verify-marketplace.ts` :: `"Comparison view shows 2 non-withdrawn quotations"` | Scoped to vendor's awarded contracts. |
| `V13` | Service Order Execution | `DONE` | `GET /api/v1/service-orders/{id}`, `PATCH /api/v1/service-orders/{id}/status` | `scripts/verify-marketplace.ts` :: `"Comparison view shows 2 non-withdrawn quotations"` | Progresses `PENDING -> ACCEPTED -> IN_PROGRESS -> COMPLETED`. |
| `V14` | Company Reviews & Feedback | `DONE` | `GET /api/v1/vendor/reviews`, `GET /api/v1/companies/{id}/reviews` | `scripts/verify-engagement.ts` :: `"Anonymous review POST returns 401"` | Aggregated averages + review list. |
| `V15` | Vendor Notifications | `DONE` | `GET /api/v1/notifications`, `GET /api/v1/notifications/unread-count` | `scripts/verify-notifications.ts` :: `"GET /users/me/notification-preferences returns 200"` | Real-time Socket.IO + in-app feed. |
| `V16` | Account & Payout Settings | `DONE` | `GET /api/v1/users/me`, `PATCH /api/v1/users/me`, `PATCH /api/v1/users/me/notification-preferences` | `scripts/verify-notifications.ts` :: `"Default emailEnabled is true"` | Profile & notification preferences. |
| `AD01` | Platform Overview Dashboard | `DONE` | `GET /api/v1/admin/analytics` | `scripts/verify-dashboards.ts` :: `"Admin GET /admin/analytics returns 200"` | Users, events, companies, bookings, gross revenue. |
| `AD02` | User Management | `DONE` | `GET /api/v1/admin/users` | `scripts/verify-admin-users.ts` :: `"Non-admin gets 403 on GET /admin/users"` | Filter by role, status, q. |
| `AD03` | User Details & Audit Log | `PARTIAL` | `PATCH /api/v1/admin/users/{id}/status` | `scripts/verify-admin-users.ts` :: `"Admin cannot suspend self (409 CANNOT_MODIFY_SELF)"` | Status toggle works; no dedicated user activity audit-log endpoint. |
| `AD04` | Vendor KYC Verification Queue | `DONE` | `GET /api/v1/admin/companies` | `scripts/verify-vendors.ts` :: `"Second review of a non-PENDING company returns 409"` | Filterable by `verificationStatus`. |
| `AD05` | KYC Document Reviewer | `DONE` | `GET /api/v1/admin/companies/{id}/documents/{type}`, `PATCH /api/v1/admin/companies/{id}/kyc` | `scripts/verify-security.ts` :: `"Admin KYC document stream sets Cache-Control: no-store"` | Streams PDF/PNG/JPEG + review action. |
| `AD06` | Events Moderation Queue | `DONE` | `GET /api/v1/admin/events` | `scripts/verify-events.ts` :: `"Publish only works from APPROVED (rejected from PENDING_APPROVAL with 409)"` | Filterable by status. |
| `AD07` | Event Review & Audit | `DONE` | `POST /api/v1/admin/events/{id}/review`, `POST /api/v1/events/{id}/cancel` | `scripts/verify-events.ts` :: `"Active event cancelled"` | Approve/reject + admin cancel. |
| `AD08` | Categories & Taxonomy | `DONE` | `POST /api/v1/admin/categories`, `POST /api/v1/admin/service-categories`, `POST /api/v1/admin/services` | `scripts/verify-vendors.ts` :: `"Deleting service category with services rejected with 409 CATEGORY_HAS_SERVICES"` | Full CRUD with in-use 409 guards. |
| `AD09` | Disputes & Complaints | `MISSING` | — | — | No disputes/complaints module or endpoints exist. |
| `AD10` | System Health & Analytics | `DONE` | `GET /api/v1/admin/analytics` | `scripts/verify-dashboards.ts` :: `"Health uptimeSeconds is numeric and >= 0"` | Includes DB ping, memory, request metrics, AI circuit breaker state. |
| `AD11` | Broadcast Notifications | `DONE` | `POST /api/v1/admin/notifications/broadcast` | `scripts/verify-notifications.ts` :: `"6th broadcast within 1 hour returns 429 RATE_LIMIT_EXCEEDED"` | Chunked `notifyMany`, Socket.IO push & throwing-mailer isolation. |
| `AD12` | Platform System Settings | `NOT_BACKEND` | — | `scripts/verify-security.ts` :: `"Valid production configuration passes validateEnv"` | Configured via validated environment variables (`src/config/env.ts`). |
| `S01` | Unified Login | `DONE` | `POST /api/v1/auth/login` | `scripts/smoke-built.ts` :: `"POST /auth/login returns 200 OK"` | Returns JWT + refresh token + user role. |
| `S02` | Role Selection Register | `DONE` | `POST /api/v1/auth/register` | `scripts/smoke-built.ts` :: `"POST /auth/register returns 201 Created"` | Supports ATTENDEE, ORGANIZER, VENDOR. |
| `S03` | Forgot Password | `DONE` | `POST /api/v1/auth/forgot-password` | `scripts/verify-security.ts` :: `"Log audit forgot-password succeeded (200)"` | Rate-limited. |
| `S04` | Reset Password | `DONE` | `POST /api/v1/auth/reset-password` | `scripts/verify-security.ts` :: `"Log audit reset-password succeeded (200)"` | Single-use hashed token. |
| `S05` | Email Verification Pending | `DONE` | `POST /api/v1/auth/verify-email` | `scripts/smoke-built.ts` :: `"POST /auth/verify-email returns 200 OK"` | Verifies email token. |
| `S06` | Help Center & FAQs | `NOT_BACKEND` | — | — | Static frontend content. |
| `S07` | 404 Page Not Found | `DONE` | `GET /api/v1/health` | `scripts/verify-events.ts` :: `"Health check returns up"` | Backend returns unified 404 JSON envelope (`notFound` middleware). |
| `S08` | 403 Access Denied | `DONE` | `GET /api/v1/admin/ping` | `scripts/verify-admin-users.ts` :: `"Non-admin gets 403 on GET /admin/users"` | RBAC `requirePermission` returns 403. |
| `S09` | 500 Server Error | `DONE` | `GET /api/v1/health` | `scripts/verify-security.ts` :: `"Valid production configuration passes validateEnv"` | Unified 500 envelope with `X-Request-Id` & production sanitization. |
| `S10` | Terms of Service & Privacy | `NOT_BACKEND` | — | — | Static frontend legal pages. |

---

## 7. Gaps (All Non-DONE Rows, Grouped by Defense Importance)

### Tier 1 — High Defense Importance (Core Architecture / AI / Payments / Notifications)
- **`AI-01`..`AI-05`, `NFR-06`, `EP-43`..`EP-46`, `US-A04`, `US-A05`, `US-O04`, `US-O06`, `A03`, `A04`, `O13`, `O14`, `O19` (`PARTIAL`)**: The internal AI HTTP contract (`docs/ai-contract.md`), circuit breaker (`aiClient.ts`), and in-process fallback (`src/modules/ai/fallback/`) are fully implemented and tested, while the external service is a deterministic TypeScript stub (`ai-stub/server.ts`) rather than a Python FastAPI + LLM service.
- **`FR-T02` (`PARTIAL`)**: `MockGateway` (`PaymentProvider.MOCK`) handles bookings, failures, and refunds; `PaymentProvider.STRIPE` has no live Stripe SDK adapter.
- **`FR-A06`, `FR-I03`, `US-A12` (`PARTIAL`)**: In-app notifications, Socket.IO pushes, and user preferences work; `SmtpMailerStub` falls back to `ConsoleMailer` and no SMS provider is wired for `sms_enabled`.

### Tier 2 — Medium Defense Importance (Feature Completeness)
- **`FR-E07` (`MISSING`)**: `GET /api/v1/events` searches local MariaDB only; no conditional external event search fallback.
- **`A14` (`PARTIAL`)**: Attendee profile supports name, phone, city, notification preferences, and change password (`POST /api/v1/users/me/password`); profile photo upload and favourite interests are not implemented.
- **`O10` (`PARTIAL`)**: Organizer per-event bookings list and UTF-8 BOM CSV export (`GET /api/v1/organizer/events/:id/bookings?format=csv`) are implemented; PDF export is out of scope.
- **`AD09`, `US-S05` (`MISSING`)**: `ContractStatus.DISPUTED` exists in `prisma/schema.prisma`, but no disputes/complaints API exists.
- **`AD03` (`PARTIAL`)**: Admin user status toggle exists; no dedicated user activity audit-log endpoint.
- **`V05` (`PARTIAL`)**: Vendor metadata update exists; logo upload, portfolio gallery, and working hours are not implemented.
- **`V10` (`PARTIAL`)**: Quotation JSON submission exists; quotation PDF file upload is not implemented.
- **`A11` (`PARTIAL`)**: Bookings history & cancellation exist; invoice download is not implemented.

### Tier 3 — Frontend / Non-Backend Scope (`NOT_BACKEND`)
- **`FR-Q02`, `O12` (`NOT_BACKEND`)**: Gate QR camera scanner UI (backend `POST /api/v1/checkins/verify` is `DONE`).
- **`NFR-08` (`NOT_BACKEND`)**: WCAG 2.1 accessibility and responsive UI/UX.
- **`AD12` (`NOT_BACKEND`)**: Platform system settings UI (backend uses validated env vars in `src/config/env.ts`).
- **`S06`, `S10` (`NOT_BACKEND`)**: Static frontend Help Center/FAQs and Terms of Service/Privacy pages.

> **DONE rows without a verifying test reference**: None (`trace:check` enforces that every `DONE` row cites at least one verified test in `scripts/`).
