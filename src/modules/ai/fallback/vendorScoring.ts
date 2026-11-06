import type {
  RfqVendorCandidate,
  RfqMatchRequest,
  RfqVendorMatchItem,
} from "../ai.contract.js";

/**
 * Computes deterministic match score for a vendor against an RFQ using fixed weights.
 *
 * Fixed Criteria & Weights:
 * - Services Match (weight 30):
 *     1.0 if vendor offers the requested taxonomy service (servicesMatch === true), else 0.0.
 * - Location Proximity (weight 20):
 *     1.0 if vendor city equals RFQ venue city (case-insensitive trim), else 0.0.
 * - Availability (weight 15):
 *     1.0 if vendor is not busy on the execution date (busyOnDate === false), else 0.0.
 * - Rating (weight 15):
 *     Normalized on 1..5 scale (ratingAverage / 5.0).
 *     Missing rating (ratingAverage === null or reviewsCount === 0) is treated as neutral baseline 3.0 / 5.0 = 0.6.
 * - Experience (weight 10):
 *     Normalized by completed orders: min(completedOrders / 10.0, 1.0). 10+ orders gets 1.0.
 * - Estimated Cost (weight 10):
 *     Compared against RFQ estimated budget:
 *     - If pricingReference <= estimatedBudget: 1.0 (within budget).
 *     - If pricingReference > estimatedBudget: max(0, 1 - (pricingReference - budget) / budget).
 *     - If either pricingReference or estimatedBudget is missing/zero: neutral baseline 0.7.
 *
 * Returns a score between 0.0 and 100.0 rounded to 1 decimal place, alongside the per-criterion breakdown.
 */
export function scoreVendorMatch(
  rfq: RfqMatchRequest["rfq"],
  vendor: RfqVendorCandidate
): RfqVendorMatchItem {
  // 1. Services Match (30 pts)
  const servicesNorm = vendor.servicesMatch ? 1.0 : 0.0;
  const servicesMatch = Number((servicesNorm * 30).toFixed(1));

  // 2. Location Proximity (20 pts)
  const rfqCity = (rfq.city || "").trim().toLowerCase();
  const vendorCity = (vendor.city || "").trim().toLowerCase();
  const locationNorm = rfqCity && vendorCity && rfqCity === vendorCity ? 1.0 : 0.0;
  const locationProximity = Number((locationNorm * 20).toFixed(1));

  // 3. Availability (15 pts)
  const availNorm = vendor.busyOnDate ? 0.0 : 1.0;
  const availability = Number((availNorm * 15).toFixed(1));

  // 4. Rating (15 pts)
  let ratingNorm = 0.6; // default neutral 3/5 stars for unrated vendors
  if (vendor.ratingAverage !== null && vendor.reviewsCount > 0) {
    ratingNorm = Math.min(Math.max(vendor.ratingAverage / 5.0, 0), 1.0);
  }
  const rating = Number((ratingNorm * 15).toFixed(1));

  // 5. Experience (10 pts)
  const expNorm = Math.min(Math.max((vendor.completedOrders || 0) / 10.0, 0), 1.0);
  const experience = Number((expNorm * 10).toFixed(1));

  // 6. Estimated Cost (10 pts)
  let costNorm = 0.7; // default neutral baseline
  if (
    vendor.pricingReference !== undefined &&
    rfq.estimatedBudget !== undefined &&
    rfq.estimatedBudget > 0
  ) {
    if (vendor.pricingReference <= rfq.estimatedBudget) {
      costNorm = 1.0;
    } else {
      const overRatio = (vendor.pricingReference - rfq.estimatedBudget) / rfq.estimatedBudget;
      costNorm = Math.max(0, 1.0 - overRatio);
    }
  }
  const estimatedCost = Number((costNorm * 10).toFixed(1));

  const total = Number(
    Math.min(
      100,
      Math.max(
        0,
        servicesMatch + locationProximity + availability + rating + experience + estimatedCost
      )
    ).toFixed(1)
  );

  return {
    companyId: vendor.companyId,
    score: total,
    breakdown: {
      servicesMatch,
      locationProximity,
      availability,
      rating,
      experience,
      estimatedCost,
    },
  };
}
