import type {
  NlpChatRequest,
  NlpChatResponse,
  RecommendHybridRequest,
  RecommendHybridResponse,
  LogisticsSuggestRequest,
  LogisticsSuggestResponse,
  RfqMatchRequest,
  RfqMatchResponse,
} from "../src/modules/ai/ai.contract.js";
import { scoreVendorMatch } from "../src/modules/ai/fallback/vendorScoring.js";

// =============================================================================
// NLP Chat Logic
// =============================================================================

const CATEGORY_KEYWORDS: Record<string, string[]> = {
  conference: ["conference", "مؤتمر", "مؤتمرات"],
  workshop: ["workshop", "ورشة", "ورش"],
  webinar: ["webinar", "ندوة", "ندوات"],
  concert: ["concert", "حفلة", "حفلات", "موسيقى", "music"],
  exhibition: ["exhibition", "معرض", "معارض"],
  festival: ["festival", "مهرجان", "مهرجانات"],
  sports: ["sports", "sport", "رياضة", "مباراة"],
  networking: ["networking", "تشبيك", "تعارف", "لقاء"],
};

const CITY_KEYWORDS: Record<string, string[]> = {
  Cairo: ["cairo", "القاهرة", "قاهرة"],
  Giza: ["giza", "الجيزة", "جيزة"],
  Alexandria: ["alexandria", "alex", "الإسكندرية", "اسكندرية"],
  Fayoum: ["fayoum", "الفيوم", "فيوم"],
};

export function handleNlpChat(req: NlpChatRequest): NlpChatResponse {
  const msgLower = req.message.toLowerCase();
  const current = req.currentSlots || {};

  let detectedCategory = current.category;
  let detectedCity = current.city;
  let detectedBudget = current.maxBudget;
  let detectedFormat = current.format;

  // 1. Detect Category from message or reference list
  for (const catSlug of req.reference.categories) {
    const slugLower = catSlug.toLowerCase();
    if (msgLower.includes(slugLower)) {
      detectedCategory = catSlug;
      break;
    }
    const keywords = CATEGORY_KEYWORDS[slugLower] || [];
    if (keywords.some((k) => msgLower.includes(k.toLowerCase()))) {
      detectedCategory = catSlug;
      break;
    }
  }

  // 2. Detect City
  for (const city of req.reference.cities) {
    const cityLower = city.toLowerCase();
    if (msgLower.includes(cityLower)) {
      detectedCity = city;
      break;
    }
    const keywords = CITY_KEYWORDS[city] || [cityLower];
    if (keywords.some((k) => msgLower.includes(k.toLowerCase()))) {
      detectedCity = city;
      break;
    }
  }

  // 3. Detect Budget (e.g. "500", "1000 L.E", "budget 200")
  const budgetMatch = req.message.match(/(\d+(?:\.\d+)?)\s*(?:egp|le|جنيه|ج\.م|\$|dollars)?/i);
  if (budgetMatch) {
    const val = parseFloat(budgetMatch[1]);
    if (!isNaN(val) && val > 0) {
      detectedBudget = val;
    }
  }

  // 4. Detect Format
  if (
    msgLower.includes("online") ||
    msgLower.includes("أونلاين") ||
    msgLower.includes("اون لاين")
  ) {
    detectedFormat = "ONLINE";
  } else if (
    msgLower.includes("in person") ||
    msgLower.includes("in-person") ||
    msgLower.includes("حضوري")
  ) {
    detectedFormat = "IN_PERSON";
  } else if (msgLower.includes("hybrid") || msgLower.includes("هجين")) {
    detectedFormat = "HYBRID";
  }

  const hasSearchSlots = Boolean(
    detectedCategory || detectedCity || detectedBudget || detectedFormat
  );

  const greetings = [
    "hi",
    "hello",
    "hey",
    "مرحبا",
    "أهلا",
    "اهلا",
    "السلام عليكم",
    "صباح الخير",
    "مساء الخير",
  ];
  const isGreeting = greetings.some((g) => msgLower.includes(g));

  let intent: "SEARCH" | "SMALLTALK" | "UNKNOWN" = "UNKNOWN";
  let reply = "I can help you find events in Egypt. What are you looking for?";

  if (hasSearchSlots) {
    intent = "SEARCH";
    const isArabic = req.language === "ar" || /[\u0600-\u06FF]/.test(req.message);
    if (isArabic) {
      reply = `وجدت لك فعاليات تطابق طلبك${detectedCategory ? ` في تصنيف ${detectedCategory}` : ""}${
        detectedCity ? ` في مدينة ${detectedCity}` : ""
      }${detectedBudget ? ` بميزانية ${detectedBudget} جنيه` : ""}.`;
    } else {
      reply = `Here are matching events${detectedCategory ? ` in ${detectedCategory}` : ""}${
        detectedCity ? ` located in ${detectedCity}` : ""
      }${detectedBudget ? ` under \$${detectedBudget}` : ""}.`;
    }
  } else if (isGreeting) {
    intent = "SMALLTALK";
    const isArabic = req.language === "ar" || /[\u0600-\u06FF]/.test(req.message);
    reply = isArabic
      ? "أهلاً بك في سمارت إيفنت! كيف يمكنني مساعدتك في استكشاف الفعاليات اليوم؟"
      : "Hello! Welcome to SmartEvent. How can I help you find exciting events today?";
  }

  return {
    reply,
    slots: {
      category: detectedCategory,
      city: detectedCity,
      dateFrom: current.dateFrom,
      dateTo: current.dateTo,
      maxBudget: detectedBudget,
      format: detectedFormat,
    },
    intent,
  };
}

// =============================================================================
// Hybrid Recommendations Logic
// =============================================================================

export function handleRecommendHybrid(req: RecommendHybridRequest): RecommendHybridResponse {
  const { history, candidates, limit } = req;

  const scored = candidates.map((cand) => {
    let score = 0.1; // baseline
    const reasons: Array<{ code: string; weight: number }> = [];

    // 1. Category match
    const catCount = history.categoryCounts[cand.categorySlug] || 0;
    if (catCount > 0) {
      const w = Math.min(catCount * 0.15, 0.4);
      score += w;
      reasons.push({ code: "CATEGORY_MATCH", weight: Number(w.toFixed(2)) });
    }

    // 2. City match
    const cityCount = history.cityCounts[cand.city] || 0;
    if (cityCount > 0) {
      const w = Math.min(cityCount * 0.1, 0.25);
      score += w;
      reasons.push({ code: "LOCATION_MATCH", weight: Number(w.toFixed(2)) });
    }

    // 3. Favorite category match
    if (history.favoriteEventIds.includes(cand.eventId)) {
      score += 0.2;
      reasons.push({ code: "SAVED_IN_FAVORITES", weight: 0.2 });
    }

    // 4. Popularity
    const popBookings = cand.popularity.bookings || 0;
    const popViews = cand.popularity.views || 0;
    const popWeight = Math.min((popBookings * 2 + popViews) / 500, 0.2);
    if (popWeight > 0.05) {
      score += popWeight;
      reasons.push({ code: "POPULAR_TRENDING", weight: Number(popWeight.toFixed(2)) });
    }

    // Ensure reasons array is non-empty
    if (reasons.length === 0) {
      reasons.push({ code: "DISCOVER_NEW", weight: 0.1 });
    }

    const clampedScore = Number(Math.min(Math.max(score, 0.01), 0.99).toFixed(4));
    return {
      eventId: cand.eventId,
      score: clampedScore,
      reasons,
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return {
    items: scored.slice(0, limit),
  };
}

// =============================================================================
// Logistics Planning Logic
// =============================================================================

export function handleLogisticsSuggest(req: LogisticsSuggestRequest): LogisticsSuggestResponse {
  const { event, estimatedBudget, services } = req;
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

// =============================================================================
// RFQ Vendor Matching Logic
// =============================================================================

export function handleRfqMatch(req: RfqMatchRequest): RfqMatchResponse {
  const { rfq, vendors } = req;

  const matches = vendors.map((v) => scoreVendorMatch(rfq, v));
  matches.sort((a, b) => b.score - a.score);

  return {
    matches: matches.slice(0, 50),
  };
}
