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
