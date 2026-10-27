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
  REJECTED: ["DRAFT"],
  APPROVED: ["PUBLISHED", "CANCELLED"],
  PUBLISHED: ["ACTIVE", "CANCELLED"],
  ACTIVE: ["COMPLETED"],
  COMPLETED: [],
  CANCELLED: [],
};

/** Statuses in which the organizer may edit the event. */
export const EDITABLE_STATUSES: readonly EventStatus[] = ["DRAFT", "REJECTED"];

/** Statuses visible to the public (anonymous discovery). */
export const PUBLIC_STATUSES: readonly EventStatus[] = ["PUBLISHED", "ACTIVE"];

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
