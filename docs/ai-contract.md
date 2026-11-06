# SmartEvent AI Service Internal Contract

This document defines the strict HTTP/REST contract between the **SmartEvent Node.js Backend** and the **External AI Service (FastAPI)**.

---

## 🌟 The Golden Rule of AI Integration

> **The AI only suggests. The backend validates and enforces.**
>
> 1. **AI output is untrusted data**: The backend treats every payload returned from the AI service with the same scrutiny as raw user input.
> 2. **No autonomous mutations**: The AI service never creates, updates, or deletes business rows (events, bookings, tickets, RFQs, quotations, contracts, or service orders).
> 3. **Validation & Sanitization**:
>    - Unknown entity IDs (categories, venues, services, vendors) returned by the AI are dropped.
>    - Extracted text is stripped of HTML tags and truncated.
>    - Extra fields (e.g. `{"action": "create_rfq"}`) are ignored.
>    - Numbers are range-checked and clamped.
> 4. **Resilience**: If the AI service is unreachable, times out, returns malformed data, or triggers circuit-breaker trips, the backend seamlessly falls back to deterministic rule-based algorithms. The backend **never** returns HTTP 500 because the AI service failed.

---

## Architecture & Design Rules

1. **Stateless Operations**:
   Every request provides all reference and contextual data required for inference (e.g. taxonomy service list, allowed category slugs, valid Egyptian cities, historical interaction summaries). The AI service maintains no persistent database of SmartEvent entities.

2. **Privacy & Zero-PII**:
   Requests **never** contain user emails, phone numbers, full names, passwords, tokens, or JWTs. All entity identifiers are numeric or anonymous tokens.

3. **Bounded Size Constraints**:
   - All string fields are constrained to at most 1,000 characters.
   - All list/array payloads are capped at at most 50 items.

4. **Service Versioning & Path**:
   All endpoints reside under `/internal/v1`.

5. **Timeout & Circuit Breaker**:
   - HTTP Timeout: `3000 ms` (configured via `AI_TIMEOUT_MS`).
   - Consecutive Failure Threshold: `5` failures before opening the circuit breaker (`AI_BREAKER_FAILURES`).
   - Breaker Cooldown: `30,000 ms` (`AI_BREAKER_COOLDOWN_MS`) before half-open probe.

---

## Authentication & Headers

Every request from the SmartEvent backend includes:

| Header | Description | Example |
|---|---|---|
| `x-internal-key` | Shared secret key for internal service-to-service auth | `dev-ai-internal-key-secret` |
| `x-request-id` | Distributed tracing UUID for request correlation | `c7a8b412-8819-4a9f-a89c-d40b49f9910c` |
| `Content-Type` | Payload format | `application/json` |

If `x-internal-key` does not match the configured secret, the AI service must respond with HTTP `401 Unauthorized`.

---

## Standard Error Format

When a request cannot be processed, the AI service returns:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Detailed description of error",
    "details": {}
  }
}
```

---

## Endpoints Specification

### 1. NLP Event Search & Chat (`POST /internal/v1/nlp/chat`)

Extracts structured search slots from user chat messages in English or Arabic.

#### Request
```json
{
  "message": "عايز مؤتمر تقني في القاهرة الشهر الجاي بميزانية 500 جنيه",
  "language": "ar",
  "history": [
    { "sender": "user", "text": "مرحبا" },
    { "sender": "assistant", "text": "أهلاً بك! كيف أساعدك اليوم في فعاليات سمارت إيفنت؟" }
  ],
  "currentSlots": {},
  "reference": {
    "categories": ["technology", "business", "arts-culture", "sports"],
    "cities": ["Cairo", "Giza", "Alexandria", "Fayoum"]
  }
}
```

#### Response
```json
{
  "reply": "وجدت لك مؤتمرات تقنية في القاهرة ضمن ميزانية 500 جنيه.",
  "slots": {
    "category": "technology",
    "city": "Cairo",
    "maxBudget": 500,
    "format": "IN_PERSON"
  },
  "intent": "SEARCH"
}
```

---

### 2. Hybrid Event Recommendations (`POST /internal/v1/recommend/hybrid`)

Scores candidate upcoming events based on customer history, favorites, previous bookings, and event popularity.

#### Request
```json
{
  "customerId": 105,
  "history": {
    "categoryCounts": { "technology": 5, "business": 2 },
    "cityCounts": { "Cairo": 6, "Giza": 1 },
    "favoriteEventIds": [12, 45],
    "ratedEvents": [
      { "eventId": 12, "rating": 5 }
    ],
    "bookedEventIds": [12, 18]
  },
  "candidates": [
    {
      "eventId": 50,
      "categorySlug": "technology",
      "city": "Cairo",
      "startAt": "2027-11-20T10:00:00.000Z",
      "minPrice": 150,
      "popularity": {
        "bookings": 42,
        "views": 380,
        "ratingAverage": 4.8,
        "reviewsCount": 15
      }
    }
  ],
  "limit": 10
}
```

#### Response
```json
{
  "items": [
    {
      "eventId": 50,
      "score": 0.8950,
      "reasons": [
        { "code": "CATEGORY_MATCH", "weight": 0.4 },
        { "code": "LOCATION_MATCH", "weight": 0.3 },
        { "code": "POPULARITY_TRENDING", "weight": 0.2 }
      ]
    }
  ]
}
```

---

### 3. Event Logistics Planning (`POST /internal/v1/logistics/suggest`)

Recommends service requirements, quantities, and cost estimates for an event based on category, format, and venue capacity.

#### Request
```json
{
  "event": {
    "category": "technology",
    "format": "IN_PERSON",
    "capacity": 500,
    "durationHours": 8,
    "city": "Cairo",
    "venueCapacity": 600
  },
  "estimatedBudget": 50000,
  "services": [
    { "id": 1, "name": "Stage Sound & PA System", "categoryName": "Audio Visual" },
    { "id": 2, "name": "Event Security Personnel", "categoryName": "Security" },
    { "id": 3, "name": "Coffee Break Catering", "categoryName": "Catering" }
  ]
}
```

#### Response
```json
{
  "suggestions": [
    {
      "serviceId": 1,
      "priority": "HIGH",
      "quantity": 1,
      "estimatedCost": 12000,
      "rationale": "High-powered audio required for 500-attendee conference hall."
    },
    {
      "serviceId": 2,
      "priority": "HIGH",
      "quantity": 5,
      "estimatedCost": 5000,
      "rationale": "Standard 1 guard per 100 attendees safety ratio."
    },
    {
      "serviceId": 3,
      "priority": "MEDIUM",
      "quantity": 500,
      "estimatedCost": 25000,
      "rationale": "Full day beverage and snack catering for all attendees."
    }
  ],
  "estimatedTotal": 42000
}
```

---

### 4. RFQ Vendor Matching (`POST /internal/v1/rfq/match`)

Scores verified vendor candidates for an RFQ using 6 weighted criteria (servicesMatch, locationProximity, availability, rating, experience, estimatedCost).

#### Request
```json
{
  "rfq": {
    "serviceId": 1,
    "city": "Cairo",
    "executionDate": "2027-11-20T10:00:00.000Z",
    "estimatedBudget": 15000
  },
  "vendors": [
    {
      "companyId": 40,
      "servicesMatch": true,
      "city": "Cairo",
      "busyOnDate": false,
      "ratingAverage": 4.9,
      "reviewsCount": 24,
      "completedOrders": 18,
      "pricingReference": 14000
    },
    {
      "companyId": 41,
      "servicesMatch": true,
      "city": "Alexandria",
      "busyOnDate": true,
      "ratingAverage": null,
      "reviewsCount": 0,
      "completedOrders": 2,
      "pricingReference": 18000
    }
  ]
}
```

#### Response
```json
{
  "matches": [
    {
      "companyId": 40,
      "score": 98.7,
      "breakdown": {
        "servicesMatch": 30.0,
        "locationProximity": 20.0,
        "availability": 15.0,
        "rating": 14.7,
        "experience": 10.0,
        "estimatedCost": 10.0
      }
    },
    {
      "companyId": 41,
      "score": 45.4,
      "breakdown": {
        "servicesMatch": 30.0,
        "locationProximity": 0.0,
        "availability": 0.0,
        "rating": 9.0,
        "experience": 2.0,
        "estimatedCost": 4.4
      }
    }
  ]
}
```
