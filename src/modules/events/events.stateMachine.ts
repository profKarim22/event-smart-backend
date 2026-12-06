/**
 * Event lifecycle state machine: the single source of truth for allowed status transitions.
 *
 *   DRAFT ──submit──▶ PENDING_APPROVAL ──approve──▶ APPROVED ──publish──▶ PUBLISHED ──▶ ACTIVE ──▶ COMPLETED
 *     ▲                     │
 *     └──(organizer edit)── REJECTED ◀──reject──┘
 *
 *   DRAFT | PENDING_APPROVAL | APPROVED | PUBLISHED ──cancel──▶ CANCELLED
 *   COMPLETED and CANCELLED are terminal.
 *
 * PUBLISHED → ACTIVE and ACTIVE → COMPLETED are defined here but not triggered yet
 * (later steps / scheduled jobs will drive them).
 */
import { AppError } from "../../common/errors.js";
import type { EventStatus } from "../../generated/prisma/client.js";

export const EVENT_TRANSITIONS: Readonly<Record<EventStatus, readonly EventStatus[]>> = {
  DRAFT: ["PENDING_APPROVAL", "CANCELLED"],
  PENDING_APPROVAL: ["APPROVED", "REJECTED", "CANCELLED"],
  REJECTED: ["DRAFT", "CANCELLED"],
  APPROVED: ["PUBLISHED", "CANCELLED"],
  PUBLISHED: ["ACTIVE", "CANCELLED"],
  ACTIVE: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

/** Statuses in which the organizer may fully edit the event and ticket types. */
export const EDITABLE_STATUSES: readonly EventStatus[] = ["DRAFT", "REJECTED"];

/** Statuses in which limited edits (and schedule/speaker/sponsor edits) are allowed. */
export const LIMITED_EDITABLE_STATUSES: readonly EventStatus[] = ["APPROVED", "PUBLISHED"];

/** Fields allowed in PATCH /events/:id while APPROVED or PUBLISHED. */
export const LIMITED_EDIT_ALLOWED_FIELDS: ReadonlySet<string> = new Set([
  "description",
  "coverImagePath",
  "endAt",
  "capacity",
]);

/** Statuses visible in public listing (GET /events). */
export const PUBLIC_LIST_STATUSES: readonly EventStatus[] = ["PUBLISHED", "ACTIVE"];

/** Statuses visible in public detail view (GET /events/:id). COMPLETED events are public for reviews. */
export const PUBLIC_DETAIL_STATUSES: readonly EventStatus[] = ["PUBLISHED", "ACTIVE", "COMPLETED"];

/** Alias for backwards compatibility. */
export const PUBLIC_STATUSES = PUBLIC_LIST_STATUSES;

export function canTransition(from: EventStatus, to: EventStatus): boolean {
  return EVENT_TRANSITIONS[from].includes(to);
}

/** Throws 409 INVALID_STATE_TRANSITION if `from → to` is not allowed. */
export function assertTransition(from: EventStatus, to: EventStatus): void {
  if (!canTransition(from, to)) {
    throw new AppError(
      409,
      "INVALID_STATE_TRANSITION",
      `Cannot move event from ${from} to ${to}`
    );
  }
}

export function isEditable(status: EventStatus): boolean {
  return EDITABLE_STATUSES.includes(status);
}

/**
 * Shared helper to assert that an event can be edited (must be in DRAFT or REJECTED status).
 * Throws 409 EVENT_NOT_EDITABLE otherwise.
 */
export function assertEventEditable(status: EventStatus): void {
  if (!isEditable(status)) {
    throw new AppError(
      409,
      "EVENT_NOT_EDITABLE",
      `Events can only be edited in DRAFT or REJECTED status (current: ${status})`
    );
  }
}

/**
 * Single source of truth for PATCH /events/:id field editability by status.
 * - DRAFT / REJECTED: all fields allowed.
 * - APPROVED / PUBLISHED: only LIMITED_EDIT_ALLOWED_FIELDS; any other field rejects
 *   the entire request with 409 EVENT_FIELD_LOCKED and details.fields.
 * - All other statuses: 409 EVENT_NOT_EDITABLE.
 */
export function assertEventPatchable(status: EventStatus, fields: string[]): void {
  if (EDITABLE_STATUSES.includes(status)) {
    return;
  }
  if (LIMITED_EDITABLE_STATUSES.includes(status)) {
    const locked = fields.filter((f) => !LIMITED_EDIT_ALLOWED_FIELDS.has(f));
    if (locked.length > 0) {
      throw new AppError(
        409,
        "EVENT_FIELD_LOCKED",
        `Cannot modify locked field(s) in ${status} status: ${locked.join(", ")}`,
        { fields: locked }
      );
    }
    return;
  }
  throw new AppError(
    409,
    "EVENT_NOT_EDITABLE",
    `Events cannot be edited in ${status} status`
  );
}

/**
 * Single source of truth for event sub-resource editability.
 * - Schedules, speakers, sponsors: DRAFT, REJECTED, APPROVED, PUBLISHED.
 * - Ticket types: DRAFT, REJECTED only.
 */
export function assertEventContentEditable(
  status: EventStatus,
  kind: "schedule" | "speaker" | "sponsor" | "ticketType"
): void {
  if (kind === "ticketType") {
    assertEventEditable(status);
    return;
  }
  if (!EDITABLE_STATUSES.includes(status) && !LIMITED_EDITABLE_STATUSES.includes(status)) {
    throw new AppError(
      409,
      "EVENT_NOT_EDITABLE",
      `Event ${kind}s cannot be modified in ${status} status`
    );
  }
}
