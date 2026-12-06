# SmartEvent Verification Evidence Summary (2026-12-06)

## Per-Script `grep -c` Counts

| Script | File | PASS (`grep -c`) | FAIL (`grep -c`) | Exit Code |
| :--- | :--- | ---: | ---: | ---: |
| `verify:events` | `verify-events.txt` | 115 | 0 | 0 |
| `verify:bookings` | `verify-bookings.txt` | 44 | 0 | 0 |
| `verify:checkin` | `verify-checkin.txt` | 30 | 0 | 0 |
| `verify:vendors` | `verify-vendors.txt` | 92 | 0 | 0 |
| `verify:admin` | `verify-admin.txt` | 33 | 0 | 0 |
| `verify:compat` | `verify-compat.txt` | 0 | 0 | 0 |
| `verify:marketplace` | `verify-marketplace.txt` | 109 | 0 | 0 |
| `verify:notifications` | `verify-notifications.txt` | 84 | 0 | 0 |
| `verify:smoke` | `verify-smoke.txt` | 11 | 0 | 0 |
| `verify:engagement` | `verify-engagement.txt` | 60 | 0 | 0 |
| `verify:dashboards` | `verify-dashboards.txt` | 101 | 0 | 0 |
| `verify:ai` | `verify-ai.txt` | 117 | 0 | 0 |
| `verify:security` | `verify-security.txt` | 93 | 0 | 0 |
| `verify:docs` | `verify-docs.txt` | 9 | 0 | 0 |
| `verify:disputes` | `verify-disputes.txt` | 18 | 0 | 0 |
| `api:breaking` | `api-breaking.txt` | 6 | 0 | 0 |
| **GRAND TOTAL** | *(sum check)* | **922** | **0** | — |

## Key Concurrency, Security & Latency Lines

### Booking Concurrency (20 requests for 5 seats) (`verify-bookings.txt`)
- `L201: --- 11. Concurrency Benchmark: 20 Simultaneous Bookings for 5 Seats ---`
- `L225: Firing 20 simultaneous POST /bookings requests for quantity: 1...`

### Double Pay Protection (`verify-bookings.txt`)
- `L138: --- 6. Double Pay Idempotency & Concurrency ---`
- `L154: ✅ PASS: Double pay concurrency: exactly 2 tickets created (2) and exactly 1 SUCCESS payment (1)`
- `L179: [0mPOST /api/v1/bookings/11/pay [33m409[0m 6.637 ms - 226[0m`
- `L180: ✅ PASS: Paying expired booking rejected with 409 BOOKING_EXPIRED (Status 409)`
- `L187: [0mPOST /api/v1/bookings/8/cancel [33m409[0m 5.548 ms - 215[0m`
- `L188: ✅ PASS: Cancelling twice rejected with 409 (Status 409)`

### Check-in Replay (10 simultaneous scans) & p95 (`verify-checkin.txt`)
- `L108: --- 5. Concurrency Benchmark: 10 Simultaneous Scans of Same Token ---`
- `L109: Firing 10 simultaneous POST /checkins/verify requests on ticket 2...`
- `L760: - P95:  236.16 ms`
- `L762: ✅ PASS: 50 distinct successful check-ins executed: P95 is 236.16 ms (target < 1000 ms, PASS)`
- `L816: - P95:  6.07 ms`
- `L818: ✅ PASS: 50 replay check-ins rejected with ALREADY_USED: P95 is 6.07 ms (target < 1000 ms, PASS)`

### Favorites Concurrency (10 simultaneous adds) (`verify-engagement.txt`)
- `L803: ✅ PASS: All 10 simultaneous favorite POSTs returned 200 (no 500s)`
- `L804: ✅ PASS: Exactly 1 favorite row in DB after 10 simultaneous POSTs (got 1)`

### Views Concurrency (20 simultaneous) (`verify-dashboards.txt`)
- `L290: Firing 20 simultaneous public GET /events/:id requests...`
- `L311: ✅ PASS: All 20 simultaneous public GET /events/:id returned 200`
- `L312: ✅ PASS: 20 simultaneous public GETs incremented views to exactly 20 (got 20)`

### Duplicate Review Protection (`verify-engagement.txt`)
- `L14: │ To:      org1_1796527540960_1796527540960@test.com`
- `L17: │ Hello org1_1796527540960 User,`
- `L33: │ To:      org2_1796527540960_1796527540960@test.com`
- `L36: │ Hello org2_1796527540960 User,`
- `L52: │ To:      att1_1796527540960_1796527540960@test.com`
- `L71: │ To:      att2_1796527540960_1796527540960@test.com`

### RFQ Award Race (`verify-marketplace.txt`)
- *(no matching lines)*

### Circuit Breaker Timings (`verify-ai.txt`)
- `L257: --- Section 8: Fallback & Resilience ---`
- `L259: ✅ PASS: Timeout injection returns 200 (fallback)`
- `L260: ✅ PASS: Source is FALLBACK on timeout`
- `L261: ✅ PASS: Degraded flag is true on fallback`
- `L263: ✅ PASS: 500 injection returns 200 (fallback)`
- `L264: ✅ PASS: Source is FALLBACK on 500`

