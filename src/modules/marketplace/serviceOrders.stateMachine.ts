import { AppError } from "../../common/errors.js";

export type ServiceOrderRole = "ORGANIZER" | "VENDOR" | "ADMIN";
export type ServiceOrderStatusType =
  | "PENDING"
  | "ACCEPTED"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "CANCELLED";

export interface OrderTransitionRule {
  from: ServiceOrderStatusType;
  to: ServiceOrderStatusType;
  allowedRoles: ServiceOrderRole[];
}

/**
 * Service Order State Machine Transition Map
 *
 * Vendor allowed moves:
 *  - PENDING -> ACCEPTED
 *  - ACCEPTED -> IN_PROGRESS
 *  - IN_PROGRESS -> COMPLETED
 *  - PENDING -> CANCELLED (decline order)
 *
 * Organizer allowed moves:
 *  - PENDING -> CANCELLED (cancel before work starts)
 *  - ACCEPTED -> CANCELLED (cancel before work starts)
 *
 * Admin allowed moves:
 *  - Can perform any valid state transition on behalf of users for administrative resolution.
 */
export const SERVICE_ORDER_TRANSITIONS: OrderTransitionRule[] = [
  { from: "PENDING", to: "ACCEPTED", allowedRoles: ["VENDOR", "ADMIN"] },
  { from: "ACCEPTED", to: "IN_PROGRESS", allowedRoles: ["VENDOR", "ADMIN"] },
  { from: "IN_PROGRESS", to: "COMPLETED", allowedRoles: ["VENDOR", "ADMIN"] },
  { from: "PENDING", to: "CANCELLED", allowedRoles: ["VENDOR", "ORGANIZER", "ADMIN"] },
  { from: "ACCEPTED", to: "CANCELLED", allowedRoles: ["ORGANIZER", "ADMIN"] },
];

/**
 * Validates whether an actor role can transition an order from currentStatus to targetStatus.
 * Throws AppError(409, "INVALID_STATE_TRANSITION") if the transition is impossible.
 * Throws AppError(403, "FORBIDDEN") if the actor is not allowed for that transition.
 */
export function validateServiceOrderTransition(
  currentStatus: ServiceOrderStatusType,
  targetStatus: ServiceOrderStatusType,
  actorRole: ServiceOrderRole
): void {
  if (currentStatus === targetStatus) {
    throw new AppError(
      409,
      "INVALID_STATE_TRANSITION",
      `Service order is already in status ${currentStatus}`
    );
  }

  const matchingTransitions = SERVICE_ORDER_TRANSITIONS.filter(
    (t) => t.from === currentStatus && t.to === targetStatus
  );

  if (matchingTransitions.length === 0) {
    throw new AppError(
      409,
      "INVALID_STATE_TRANSITION",
      `Cannot transition service order from ${currentStatus} to ${targetStatus}`
    );
  }

  const roleAllowed = matchingTransitions.some((t) =>
    t.allowedRoles.includes(actorRole)
  );

  if (!roleAllowed) {
    throw new AppError(
      403,
      "FORBIDDEN",
      `Role ${actorRole} is not permitted to transition service order from ${currentStatus} to ${targetStatus}`
    );
  }
}
