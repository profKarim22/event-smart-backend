import type { LogisticsSuggestRequest, LogisticsSuggestResponse } from "../ai.contract.js";

/**
 * Deterministic rule-based logistics planner used as fallback when AI service is unavailable.
 * Shares the exact same business heuristics as the AI stub.
 */
export function suggestLogisticsFallback(req: LogisticsSuggestRequest): LogisticsSuggestResponse {
  const { event, services } = req;
  const capacity = event.capacity || 100;
  const isOnline = event.format === "ONLINE";

  const suggestions: LogisticsSuggestResponse["suggestions"] = [];
  let totalCost = 0;

  for (const s of services) {
    const sName = s.name.toLowerCase();
    const cName = s.categoryName.toLowerCase();

    // 1. Audio Visual / Sound / Stage
    if (cName.includes("audio") || sName.includes("sound") || sName.includes("stage")) {
      const cost = isOnline ? 2000 : capacity > 500 ? 15000 : capacity > 200 ? 8000 : 3500;
      suggestions.push({
        serviceId: s.id,
        priority: "HIGH",
        quantity: 1,
        estimatedCost: cost,
        rationale: isOnline
          ? "High quality streaming broadcast and digital audio encoding."
          : `Dedicated PA sound system scaled for ${capacity} attendees.`,
      });
      totalCost += cost;
    }
    // 2. Security Personnel (In Person)
    else if (
      !isOnline &&
      (cName.includes("security") || sName.includes("security") || sName.includes("guard"))
    ) {
      const guards = Math.max(1, Math.ceil(capacity / 100));
      const cost = guards * 800;
      suggestions.push({
        serviceId: s.id,
        priority: capacity > 100 ? "HIGH" : "MEDIUM",
        quantity: guards,
        estimatedCost: cost,
        rationale: `Standard event safety ratio of 1 guard per 100 attendees (${guards} required).`,
      });
      totalCost += cost;
    }
    // 3. Catering / Coffee Break
    else if (
      !isOnline &&
      (cName.includes("cater") ||
        sName.includes("catering") ||
        sName.includes("coffee") ||
        sName.includes("buffet"))
    ) {
      const unitCost = 50;
      const cost = capacity * unitCost;
      suggestions.push({
        serviceId: s.id,
        priority: "MEDIUM",
        quantity: capacity,
        estimatedCost: cost,
        rationale: `Full event beverage and snack catering for ${capacity} participants.`,
      });
      totalCost += cost;
    }
    // 4. Photography & Videography
    else if (cName.includes("photo") || sName.includes("photo") || sName.includes("video")) {
      const cost = 4000;
      suggestions.push({
        serviceId: s.id,
        priority: "LOW",
        quantity: 1,
        estimatedCost: cost,
        rationale: "Professional media coverage, recap video and photo highlights.",
      });
      totalCost += cost;
    }
  }

  // Fallback if no matching categories in services
  if (suggestions.length === 0 && services.length > 0) {
    const firstService = services[0];
    suggestions.push({
      serviceId: firstService.id,
      priority: "MEDIUM",
      quantity: 1,
      estimatedCost: 1000,
      rationale: "Recommended general service setup for event execution.",
    });
    totalCost += 1000;
  }

  return {
    suggestions: suggestions.slice(0, 50),
    estimatedTotal: totalCost,
  };
}
