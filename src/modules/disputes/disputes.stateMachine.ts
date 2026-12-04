import { AppError } from "../../common/errors.js";

export type DisputeStatusType = "OPEN" | "UNDER_REVIEW" | "RESOLVED" | "DISMISSED";

const ALLOWED_DISPUTE_TRANSITIONS: Record<DisputeStatusType, DisputeStatusType[]> = {
  OPEN: ["UNDER_REVIEW", "RESOLVED", "DISMISSED"],
  UNDER_REVIEW: ["RESOLVED", "DISMISSED"],
  RESOLVED: [],
  DISMISSED: [],
};

export function validateDisputeTransition(
  current: DisputeStatusType,
  next: DisputeStatusType
): void {
  const allowed = ALLOWED_DISPUTE_TRANSITIONS[current] ?? [];
  if (!allowed.includes(next)) {
    throw new AppError(
      409,
      "INVALID_DISPUTE_TRANSITION",
      `Cannot transition dispute from ${current} to ${next}`
    );
  }
}
