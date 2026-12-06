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
  - **Path**: `/realtime` (handshake auth: `{ auth: { token: "<JWT>" } }`; every connected user automatically joins `user:<userId>`).
  - **Client → Server `join_event`**:
    - Payload: `{ "eventId": 42 }`
    - Acknowledgement shape (joins room `event:<eventId>`, allowed for owning organizer or `ADMIN`):
      - Success: `{ "success": true }`
      - Failure: `{ "success": false, "error": "Invalid eventId" | "Event not found" | "Not authorized to join event room" | "Failed to join event room" }`
  - **Server → Client `attendance_update`** (emitted to room `event:<eventId>`):
    ```json
    {
      "eventId": 42,
      "checkedInCount": 18,
      "totalCapacity": 200
    }
    ```
  - **Server → Client `notification`** (emitted to room `user:<userId>`):
    - Single-user notification (`notifyUser`):
      ```json
      {
        "id": 105,
        "type": "BOOKING_CONFIRMED",
        "title": "Booking Confirmed",
        "message": "Your booking #12 is confirmed.",
        "actionUrl": "/bookings/12",
        "createdAt": "2026-12-06T03:00:00.000Z"
      }
      ```
    - Broadcast notification (`broadcastToUsers`, uses `createMany` so `id` is omitted):
      ```json
      {
        "type": "EVENT_UPDATED",
        "title": "Event Schedule Updated",
        "message": "The schedule for Tech Summit has been updated.",
        "actionUrl": "/events/42",
        "createdAt": "2026-12-06T03:00:00.000Z"
      }
      ```
  - Removed erroneous `join:event`, `leave:event`, and `attendance:update` doc references.

## 2026-12-06 — Item 2: Limited Event Edits After Approval
- **Behaviour Change**: `PATCH /api/v1/events/:id` in `APPROVED` and `PUBLISHED` now permits editing `description`, `coverImagePath`, `endAt` (strictly later than current `endAt`), and `capacity` (non-decreasing, `>= sold`, `>= sum(ticketType.capacity)`), without changing event status.
- Any request in `APPROVED` or `PUBLISHED` containing a locked field (`title`, `categoryId`, `format`, `venueId`, `startAt`, etc.) is rejected atomically with `409 EVENT_FIELD_LOCKED` and `error.details.fields`.
- Schedules, speakers, and sponsors endpoints are now writable in `APPROVED` and `PUBLISHED`; ticket types remain editable only in `DRAFT` and `REJECTED`.
- Updating `endAt` or schedules on a `PUBLISHED` event notifies attendees with `CONFIRMED` bookings (`type: "EVENT_UPDATED"`).
- **New Error Codes (Raw HTTP 409 Examples)**:
  - `EVENT_FIELD_LOCKED` (`409`):
    ```json
    {
      "success": false,
      "data": {
        "fields": ["title"]
      },
      "error": {
        "code": "EVENT_FIELD_LOCKED",
        "message": "Cannot modify locked field(s) in PUBLISHED status: title",
        "details": {
          "fields": ["title"]
        },
        "requestId": "677ca2b5-7cd4-409c-bb7c-340bd15e635c"
      },
      "requestId": "677ca2b5-7cd4-409c-bb7c-340bd15e635c"
    }
    ```
  - `INVALID_EVENT_EDIT` (`409`):
    ```json
    {
      "success": false,
      "data": null,
      "error": {
        "code": "INVALID_EVENT_EDIT",
        "message": "endAt must be strictly later than the current endAt for approved/published events",
        "requestId": "27695b8a-4a22-4c72-8f0d-211d3f522226"
      },
      "requestId": "27695b8a-4a22-4c72-8f0d-211d3f522226"
    }
    ```
  - `CAPACITY_BELOW_SOLD` (`409`):
    ```json
    {
      "success": false,
      "data": null,
      "error": {
        "code": "CAPACITY_BELOW_SOLD",
        "message": "Event capacity (1) cannot be below tickets already sold (2)",
        "requestId": "abb05d69-f0e9-4357-863a-e7c682270c9a"
      },
      "requestId": "abb05d69-f0e9-4357-863a-e7c682270c9a"
    }
    ```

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

---

## How to Upgrade (Frontend & Mobile Developers)

1. Pull the latest backend changes:
   ```bash
   git pull
   ```
2. Add `FRONTEND_URL` to your `.env` (optional in local dev where it defaults to `http://localhost:5173`; required and must start with `https://` in production):
   ```env
   FRONTEND_URL=http://localhost:5173
   ```
3. Apply the new database migrations and seed:
   ```bash
   npx prisma migrate deploy
   npm run db:seed
   ```
   Or, for the recommended clean frontend/demo dataset (`smartevent_demo`):
   ```bash
   npm run demo:reset
   npm run demo:server
   ```
