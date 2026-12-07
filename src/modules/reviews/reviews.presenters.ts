/**
 * Format author display name:
 * First name only plus initial of last name if there is one; never email or phone.
 */
function formatAuthorDisplayName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "Anonymous";
  if (parts.length === 1) return parts[0];
  const first = parts[0];
  const lastInitial = parts[parts.length - 1][0].toUpperCase();
  return `${first} ${lastInitial}.`;
}

export function presentReview(r: {
  id: number;
  authorId: number;
  eventId: number | null;
  companyId: number | null;
  serviceOrderId: number | null;
  ratingOverall: number;
  qualityScore: number | null;
  communicationScore: number | null;
  valueScore: number | null;
  comment: string | null;
  createdAt: Date;
  updatedAt: Date;
  author?: { name: string } | null;
}) {
  return {
    id: r.id,
    author: {
      displayName: formatAuthorDisplayName(r.author?.name || ""),
    },
    eventId: r.eventId,
    companyId: r.companyId,
    serviceOrderId: r.serviceOrderId,
    ratingOverall: r.ratingOverall,
    qualityScore: r.qualityScore,
    communicationScore: r.communicationScore,
    valueScore: r.valueScore,
    comment: r.comment,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}
