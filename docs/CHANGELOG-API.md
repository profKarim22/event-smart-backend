# SmartEvent API Changelog

All notable API changes for mobile and web clients are documented here.
Baseline snapshot: tag `api-v1.0` (`83f2185`), saved at `docs/openapi.baseline.json`.

---

## 2026-12-06 — Baseline (`api-v1.0`)
- Tagged commit `83f2185` as `api-v1.0` (127 documented OpenAPI 3.1 operations).
- Added automated breaking-change gate (`npm run api:breaking`, `scripts/check-breaking.ts`) comparing `docs/openapi.json` against `docs/openapi.baseline.json`.

## 2026-12-06 — Item 1: Socket.IO Event Documentation Alignment
- **No runtime breaking change** (code already used `join_event`, `attendance_update`, `notification`).
- Updated OpenAPI description (`src/docs/openapi.ts` / `docs/openapi.json`) from shared constants (`src/realtime/events.ts`):
  - Path: `/realtime`
  - Client → Server: `join_event` (`{ eventId }`, ack `{ success, error? }`) joining room `event:<id>`
  - Server → Client: `attendance_update` (`{ eventId, checkedInCount, totalCapacity }`) on `event:<id>`
  - Server → Client: `notification` (`{ id?, type, title, message, actionUrl, createdAt }`) on `user:<id>`
  - Removed erroneous `join:event`, `leave:event`, and `attendance:update` doc references.

## 2026-12-06 — Item 2: Limited Event Edits After Approval
- **Behaviour Change**: `PATCH /api/v1/events/:id` in `APPROVED` and `PUBLISHED` now permits editing `description`, `coverImagePath`, `endAt` (strictly later than current `endAt`), and `capacity` (non-decreasing, `>= sold`, `>= sum(ticketType.capacity)`), without changing event status.
- Any request in `APPROVED` or `PUBLISHED` containing a locked field (`title`, `categoryId`, `format`, `venueId`, `startAt`, etc.) is rejected atomically with `409 EVENT_FIELD_LOCKED` and `error.details.fields`.
- Schedules, speakers, and sponsors endpoints are now writable in `APPROVED` and `PUBLISHED`; ticket types remain editable only in `DRAFT` and `REJECTED`.
- Updating `endAt` or schedules on a `PUBLISHED` event notifies attendees with `CONFIRMED` bookings (`type: "EVENT_UPDATED"`).
- **New Error Codes**: `EVENT_FIELD_LOCKED` (`409`), `INVALID_EVENT_EDIT` (`409`), `CAPACITY_BELOW_SOLD` (`409`).

## 2026-12-06 — Item 3: Create Venue (`POST /api/v1/venues`)
- **New Endpoint**: `POST /api/v1/venues` (roles: `ORGANIZER`, `ADMIN`; permission: `events.create`; rate limit: 20/hour per user, override `VENUE_CREATE_RATE_LIMIT_MAX`).
- **Request**: `{ "name": "Nile Hall", "address": "10 Corniche Rd", "city": "Cairo", "capacity": 500, "latitude": 30.0444, "longitude": 31.2357 }` (`latitude` and `longitude` must be sent together or both omitted; HTML stripped and whitespace collapsed).
- **Response**: `201 Created` on insert, or `200 OK` returning the existing venue if `(name, city)` already exists (case- and whitespace-insensitive, enforced via unique index `venues_name_city_key`).
- **Schema**: Added nullable `venues.created_by_id` FK → `users(id)` (`ON DELETE SET NULL`), stored internally in the database only and omitted from `GET /venues`, `POST /venues`, and `GET /events/:id` venue responses.

## 2026-12-06 — Item 4: Admin Cancels Any Event (`POST /api/v1/events/:id/cancel`)
- **Behaviour Extension**: `POST /api/v1/events/:id/cancel` now allows `ADMIN` users to cancel any cancellable event (in addition to the owning organizer), requiring `reason` (3..500 chars).
- Reuses the full booking/payment/waiting-list/RFQ/contract/service-order cascade (including leaving `USED`-ticket bookings untouched on `ACTIVE` events).
- Notifies the event's organizer (`EVENT_CANCELLED`) when cancelled by an admin.
- **Schema**: Added nullable `events.cancelled_by_id` FK → `users(id)` (`ON DELETE SET NULL`), exposed as `cancelledById` on event responses.

## 2026-12-06 — Item 5: Admin Creates Users (`POST /api/v1/admin/users`)
- **New Endpoint**: `POST /api/v1/admin/users` (role: `ADMIN`; permission: `admin.users.manage`).
- **Request**: `{ "name": "Jane Doe", "email": "jane@example.com", "phone": "+201001112233", "role": "ATTENDEE|ORGANIZER|VENDOR|ADMIN", "password": "OptionalStrongPassword1!" }`.
- **Behaviour**: Lowercases email (`409 EMAIL_ALREADY_EXISTS` on duplicate), creates user `ACTIVE` with `emailVerifiedAt` set and matching role profile (`VENDOR` starts with `KYC PENDING`). When `password` is omitted, stores a random unusable hash and emails a 48-hour set-password link via `POST /api/v1/auth/reset-password`. Never returns, logs, or emails plaintext passwords. Creating an `ADMIN` notifies other active admins (`type: "ADMIN_CREATED"`).
- **Response**: `201 Created` with the same user shape as one item of `GET /api/v1/admin/users` and `Cache-Control: no-store`.

## 2026-12-06 — Item 7: Resend Verification Email (`POST /api/v1/auth/resend-verification`)
- **New Endpoint**: `POST /api/v1/auth/resend-verification` (public; rate-limited per IP via `authRateLimiter` and per email at 5 requests/hour via `RESEND_VERIFICATION_EMAIL_LIMIT_MAX`, plus a 60-second per-email cooldown).
- **Request**: `{ "email": "user@example.com" }`.
- **Behaviour**: Always returns the exact same `200 OK` payload (`{ "message": "If an unverified account exists for that email, a new verification link has been sent." }`) with `Cache-Control: no-store` regardless of whether the email exists, is already verified, or is within the 60-second cooldown. For `PENDING_VERIFICATION` accounts outside cooldown, invalidates earlier unused verification tokens, creates a fresh 24-hour token, and sends the verification email (mailer errors are caught and logged without failing the response).

## 2026-12-06 — Item 26: Event `shareUrl` and `FRONTEND_URL`
- **Additive Field**: `GET /api/v1/events/:id` now includes `shareUrl` (built via the `URL` class against `FRONTEND_URL` with no double slashes, e.g. `https://smartevent.example.com/events/42`) for publicly visible events (`PUBLISHED`, `ACTIVE`, `COMPLETED`), and omits `shareUrl` for non-public statuses (`DRAFT`, `PENDING_APPROVAL`, `REJECTED`, `APPROVED`, `CANCELLED`).
- **Environment Variable**: Added `FRONTEND_URL` (defaults to `http://localhost:5173` in development/test; required and must use `https://` when `NODE_ENV=production`).
