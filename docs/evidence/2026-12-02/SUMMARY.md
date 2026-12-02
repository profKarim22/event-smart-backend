# SmartEvent Verification Evidence Summary (2026-12-02)

## Per-Script `grep -c` Counts

| Script | File | PASS (`grep -c`) | FAIL (`grep -c`) | Exit Code |
| :--- | :--- | ---: | ---: | ---: |
| `verify:events` | `verify-events.txt` | 82 | 0 | 0 |
| `verify:bookings` | `verify-bookings.txt` | 44 | 0 | 0 |
| `verify:checkin` | `verify-checkin.txt` | 30 | 0 | 0 |
| `verify:vendors` | `verify-vendors.txt` | 92 | 0 | 0 |
| `verify:admin` | `verify-admin.txt` | 23 | 0 | 0 |
| `verify:compat` | `verify-compat.txt` | 0 | 0 | 0 |
| `verify:marketplace` | `verify-marketplace.txt` | 109 | 0 | 0 |
| `verify:notifications` | `verify-notifications.txt` | 80 | 0 | 0 |
| `verify:smoke` | `verify-smoke.txt` | 11 | 0 | 0 |
| `verify:engagement` | `verify-engagement.txt` | 60 | 0 | 0 |
| `verify:dashboards` | `verify-dashboards.txt` | 101 | 0 | 0 |
| `verify:ai` | `verify-ai.txt` | 117 | 0 | 0 |
| `verify:security` | `verify-security.txt` | 79 | 0 | 0 |
| `verify:docs` | `verify-docs.txt` | 8 | 0 | 0 |
| **GRAND TOTAL** | *(sum check)* | **836** | **0** | — |

## Key Concurrency, Security & Latency Lines

### Booking Concurrency (20 requests for 5 seats) (`verify-bookings.txt`)
- `L696: --- 11. Concurrency Benchmark: 20 Simultaneous Bookings for 5 Seats ---`
- `L1215: Firing 20 simultaneous POST /bookings requests for quantity: 1...`

### Double Pay Protection (`verify-bookings.txt`)
- `L633: --- 6. Double Pay Idempotency & Concurrency ---`
- `L649: ✅ PASS: Double pay concurrency: exactly 2 tickets created (2) and exactly 1 SUCCESS payment (1)`
- `L674: [0mPOST /api/v1/bookings/1312/pay [33m409[0m 10.516 ms - 226[0m`
- `L675: ✅ PASS: Paying expired booking rejected with 409 BOOKING_EXPIRED (Status 409)`
- `L682: [0mPOST /api/v1/bookings/1309/cancel [33m409[0m 10.619 ms - 215[0m`
- `L683: ✅ PASS: Cancelling twice rejected with 409 (Status 409)`

### Check-in Replay (10 simultaneous scans) & p95 (`verify-checkin.txt`)
- `L108: --- 5. Concurrency Benchmark: 10 Simultaneous Scans of Same Token ---`
- `L109: Firing 10 simultaneous POST /checkins/verify requests on ticket 2...`
- `L760: - P95:  54.71 ms`
- `L762: ✅ PASS: 50 distinct successful check-ins executed: P95 is 54.71 ms (target < 1000 ms, PASS)`
- `L816: - P95:  10.74 ms`
- `L818: ✅ PASS: 50 replay check-ins rejected with ALREADY_USED: P95 is 10.74 ms (target < 1000 ms, PASS)`

### Favorites Concurrency (10 simultaneous adds) (`verify-engagement.txt`)
- `L3224: ✅ PASS: All 10 simultaneous favorite POSTs returned 200 (no 500s)`
- `L3225: ✅ PASS: Exactly 1 favorite row in DB after 10 simultaneous POSTs (got 1)`

### Views Concurrency (20 simultaneous) (`verify-dashboards.txt`)
- `L1262: Firing 20 simultaneous public GET /events/:id requests...`
- `L1283: ✅ PASS: All 20 simultaneous public GET /events/:id returned 200`
- `L1284: ✅ PASS: 20 simultaneous public GETs incremented views to exactly 20 (got 20)`

### Duplicate Review Protection (`verify-engagement.txt`)
- `L1389: [0mPOST /api/v1/events/1051/reviews [33m409[0m 3.404 ms - 216[0m`
- `L1390: ✅ PASS: Second review of same event returns 409 ALREADY_REVIEWED`
- `L1391: [0mPOST /api/v1/events/1051/reviews [33m409[0m 35.150 ms - 216[0m`
- `L1402: ✅ PASS: Two simultaneous review POSTs yield exactly one 201 and one 409`
- `L1808: │ To:      ven_ver_1796217409384_1796217409384@test.com`
- `L1936: [0mPOST /api/v1/companies/1911/reviews [33m409[0m 4.559 ms - 224[0m`

### RFQ Award Race (`verify-marketplace.txt`)
- *(no matching lines)*

### Circuit Breaker Timings (`verify-ai.txt`)
- `L257: --- Section 8: Fallback & Resilience ---`
- `L259: ✅ PASS: Timeout injection returns 200 (fallback)`
- `L260: ✅ PASS: Source is FALLBACK on timeout`
- `L261: ✅ PASS: Degraded flag is true on fallback`
- `L263: ✅ PASS: 500 injection returns 200 (fallback)`
- `L264: ✅ PASS: Source is FALLBACK on 500`
