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

/** Statuses in which the organizer may edit the event or its sub-resources. */
export const EDITABLE_STATUSES: readonly EventStatus[] = ["DRAFT", "REJECTED"];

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
