# SmartEvent Backend — System Architecture

## 1. Component Architecture

```mermaid
flowchart TB
  subgraph Clients
    Web["Web / Mobile App"]
    Gate["Gate QR Scanner"]
  end

  subgraph CoreBackend["SmartEvent Core Backend (Node.js / Express 5)"]
    GW["Middleware: RequestId, Helmet, CORS, RateLimit, Auth/RBAC"]
    Auth["Auth & Users"]
    Events["Events, Categories, Speakers, Sponsors"]
    Bookings["Bookings, Payments (MockGateway), Tickets, Sweeper"]
    Checkins["QR Check-ins (HMAC-SHA256)"]
    Marketplace["Vendors, KYC, Catalog, RFQs, Quotations, Service Orders"]
    Engagement["Reviews, Favorites, Notifications"]
    Analytics["Organizer, Vendor & Admin Dashboards"]
    AIModule["AI Module + Circuit Breaker + Fallback"]
    Socket["Socket.IO Server (src/realtime/socket.ts)"]
  end

  subgraph External["Data & External Services"]
    DB[("MariaDB 10.4 (Prisma 7 + @prisma/adapter-mariadb)")]
    KYCStore[("storage/kyc/ (Local Disk)")]
    AIStub["AI Service / Stub (:8000/internal/v1)"]
  end

  Web -->|REST /api/v1| GW
  Gate -->|POST /api/v1/checkins/verify| GW
  Web <-->|WebSocket| Socket
  Gate <-->|WebSocket| Socket
  GW --> Auth & Events & Bookings & Checkins & Marketplace & Engagement & Analytics & AIModule
  Auth & Events & Bookings & Checkins & Marketplace & Engagement & Analytics & AIModule --> DB
  Marketplace --> KYCStore
  AIModule -->|X-Internal-Key| AIStub
  Checkins -->|attendance:update| Socket
  Engagement -->|notification| Socket
```

---

## 2. Booking & Payment Sequence

```mermaid
sequenceDiagram
  actor Attendee
  participant API as Bookings API
  participant DB as MariaDB
  participant Gateway as MockGateway
  participant Notify as Notifications + Socket.IO

  Attendee->>API: POST /api/v1/bookings { eventId, items }
  API->>DB: UPDATE ticket_types SET available_quantity = available_quantity - qty WHERE id=? AND available_quantity >= qty
  alt Insufficient stock
    DB-->>API: 0 rows affected
    API-->>Attendee: 409 INSUFFICIENT_STOCK
  else Stock reserved
    API->>DB: INSERT bookings (PENDING, expires_at = now + 15m) + booking_items
    API-->>Attendee: 201 Created { booking }
  end

  Attendee->>API: POST /api/v1/bookings/:id/pay { simulate: "success" }
  API->>Gateway: charge(bookingId, amount)
  Gateway-->>API: { status: "SUCCESS", providerReference }
  API->>DB: TX: UPDATE bookings SET status='CONFIRMED' WHERE status='PENDING', INSERT payment, tickets, qr_tickets (HMAC-SHA256)
  API->>Notify: notify(BOOKING_CONFIRMED)
  API-->>Attendee: 200 OK { booking, tickets }
```

---

## 3. QR Check-in Sequence

```mermaid
sequenceDiagram
  actor Staff as Organizer / Gate Staff
  participant API as Checkins API
  participant Crypto as HMAC-SHA256 Verifier
  participant DB as MariaDB
  participant Socket as Socket.IO

  Staff->>API: POST /api/v1/checkins/verify { token, gateNumber }
  API->>Crypto: verifyQrToken(token, QR_SIGNING_SECRET)
  alt Invalid / tampered signature
    Crypto-->>API: Error
    API-->>Staff: 400 INVALID_QR_TOKEN (FORGED)
  else Valid signature
    API->>DB: TX: UPDATE tickets SET status='USED' WHERE id=? AND status='CONFIRMED'
    alt 0 rows affected (already USED or CANCELLED)
      API-->>Staff: 409 ALREADY_USED / TICKET_NOT_VALID
    else 1 row updated
      API->>DB: INSERT checkins (ticket_id UK, event_id, checked_in_by, gate_number)
      API->>Socket: emit "attendance:update" to room event:<id>:attendance
      API-->>Staff: 200 OK { checkin, attendance }
    end
  end
```

---

## 4. AI Golden-Rule Sequence with Fallback

```mermaid
sequenceDiagram
  actor User
  participant API as AI / RFQ API
  participant DB as MariaDB
  participant Breaker as Circuit Breaker (aiClient)
  participant AIService as AI Service (:8000)
  participant Fallback as In-Process TS Fallback

  User->>API: POST /api/v1/ai/chat (or /recommendations, /logistics/suggest, /rfq/:id/vendor-matches)
  API->>DB: Query local candidate events / verified vendors / history
  API->>Breaker: requestWithFallback(payload)
  alt AI_ENABLED=false or Circuit OPEN
    Breaker->>Fallback: compute deterministic result
    Fallback-->>API: result (fallbackUsed: true)
  else Circuit CLOSED / HALF_OPEN
    Breaker->>AIService: POST /internal/v1/... (X-Internal-Key, timeout=3000ms)
    alt 200 OK
      AIService-->>Breaker: AI response
      Breaker-->>API: result (fallbackUsed: false)
    else Timeout / 5xx / Network error
      Breaker->>Breaker: recordFailure() (opens after 5 failures for 30s)
      Breaker->>Fallback: compute deterministic result
      Fallback-->>API: result (fallbackUsed: true)
    end
  end
  API->>DB: Persist ai_conversations / ai_messages / ai_recommendations
  API-->>User: 200 OK { ...result, fallbackUsed }
```

---

## 5. Domain State Machines (Derived from Code)

### 5.1 Event Lifecycle (`src/modules/events/events.service.ts`)
```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> PENDING_APPROVAL: POST /events/:id/submit
  PENDING_APPROVAL --> APPROVED: POST /admin/events/:id/review (APPROVE)
  PENDING_APPROVAL --> REJECTED: POST /admin/events/:id/review (REJECT)
  REJECTED --> PENDING_APPROVAL: POST /events/:id/submit
  APPROVED --> PUBLISHED: POST /events/:id/publish
  PUBLISHED --> ACTIVE: Start window / manual
  ACTIVE --> COMPLETED: End window
  DRAFT --> CANCELLED: POST /events/:id/cancel
  APPROVED --> CANCELLED: POST /events/:id/cancel
  PUBLISHED --> CANCELLED: POST /events/:id/cancel
  ACTIVE --> CANCELLED: POST /events/:id/cancel
```

### 5.2 Booking Lifecycle (`src/modules/bookings/bookings.service.ts` & `bookings.sweeper.ts`)
```mermaid
stateDiagram-v2
  [*] --> PENDING: POST /bookings (15m hold)
  PENDING --> CONFIRMED: POST /bookings/:id/pay (SUCCESS)
  PENDING --> CANCELLED: POST /bookings/:id/cancel or Event Cancelled
  PENDING --> EXPIRED: Sweeper / Lazy expiry (> 15m unpaid)
  CONFIRMED --> CANCELLED: POST /bookings/:id/cancel (refund) or Event Cancelled
  CONFIRMED --> COMPLETED: Event Completed
```

### 5.3 RFQ Lifecycle (`src/modules/marketplace/rfq.service.ts`)
```mermaid
stateDiagram-v2
  [*] --> OPEN: POST /rfq
  OPEN --> CLOSED: POST /rfq/:id/close or Event Cancelled
  OPEN --> AWARDED: PATCH /rfq/:id/select-vendor
  OPEN --> EXPIRED: quotation_deadline passed
```

### 5.4 Service Order Lifecycle (`src/modules/marketplace/serviceOrders.stateMachine.ts`)
```mermaid
stateDiagram-v2
  [*] --> PENDING: Created on RFQ award
  PENDING --> ACCEPTED: VENDOR / ADMIN
  PENDING --> CANCELLED: VENDOR / ORGANIZER / ADMIN
  ACCEPTED --> IN_PROGRESS: VENDOR / ADMIN
  ACCEPTED --> CANCELLED: ORGANIZER / ADMIN (or Event Cancelled)
  IN_PROGRESS --> COMPLETED: VENDOR / ADMIN
```
