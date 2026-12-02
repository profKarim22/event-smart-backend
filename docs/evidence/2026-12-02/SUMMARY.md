# SmartEvent Verification Evidence Summary (2026-12-02)

## Per-Script `grep -c` Counts

| Script | File | PASS (`grep -c`) | FAIL (`grep -c`) | Exit Code |
| :--- | :--- | ---: | ---: | ---: |
| `verify:events` | `verify-events.txt` | 75 | 0 | 0 |
| `verify:bookings` | `verify-bookings.txt` | 44 | 0 | 0 |
| `verify:checkin` | `verify-checkin.txt` | 30 | 0 | 0 |
| `verify:vendors` | `verify-vendors.txt` | 92 | 0 | 0 |
| `verify:admin` | `verify-admin.txt` | 23 | 0 | 0 |
| `verify:compat` | `verify-compat.txt` | 0 | 0 | 0 |
| `verify:marketplace` | `verify-marketplace.txt` | 109 | 0 | 0 |
| `verify:notifications` | `verify-notifications.txt` | 68 | 0 | 0 |
| `verify:smoke` | `verify-smoke.txt` | 11 | 0 | 0 |
| `verify:engagement` | `verify-engagement.txt` | 60 | 0 | 0 |
| `verify:dashboards` | `verify-dashboards.txt` | 87 | 0 | 0 |
| `verify:ai` | `verify-ai.txt` | 117 | 0 | 0 |
| `verify:security` | `verify-security.txt` | 67 | 0 | 0 |
| `verify:docs` | `verify-docs.txt` | 8 | 0 | 0 |
| **GRAND TOTAL** | *(sum check)* | **791** | **0** | — |

## Key Concurrency, Security & Latency Lines

### Booking Concurrency (20 requests for 5 seats) (`verify-bookings.txt`)
- `L678: --- 11. Concurrency Benchmark: 20 Simultaneous Bookings for 5 Seats ---`
- `L1179: Firing 20 simultaneous POST /bookings requests for quantity: 1...`

### Double Pay Protection (`verify-bookings.txt`)
- `L615: --- 6. Double Pay Idempotency & Concurrency ---`
- `L631: ✅ PASS: Double pay concurrency: exactly 2 tickets created (2) and exactly 1 SUCCESS payment (1)`
- `L656: [0mPOST /api/v1/bookings/1245/pay [33m409[0m 3.155 ms - 226[0m`
- `L657: ✅ PASS: Paying expired booking rejected with 409 BOOKING_EXPIRED (Status 409)`
- `L664: [0mPOST /api/v1/bookings/1242/cancel [33m409[0m 2.485 ms - 215[0m`
- `L665: ✅ PASS: Cancelling twice rejected with 409 (Status 409)`

### Check-in Replay (10 simultaneous scans) & p95 (`verify-checkin.txt`)
- `L108: --- 5. Concurrency Benchmark: 10 Simultaneous Scans of Same Token ---`
- `L109: Firing 10 simultaneous POST /checkins/verify requests on ticket 2...`
- `L760: - P95:  14.82 ms`
- `L762: ✅ PASS: 50 distinct successful check-ins executed: P95 is 14.82 ms (target < 1000 ms, PASS)`
- `L816: - P95:  4.57 ms`
- `L818: ✅ PASS: 50 replay check-ins rejected with ALREADY_USED: P95 is 4.57 ms (target < 1000 ms, PASS)`

### Favorites Concurrency (10 simultaneous adds) (`verify-engagement.txt`)
- `L3116: ✅ PASS: All 10 simultaneous favorite POSTs returned 200 (no 500s)`
- `L3117: ✅ PASS: Exactly 1 favorite row in DB after 10 simultaneous POSTs (got 1)`

### Views Concurrency (20 simultaneous) (`verify-dashboards.txt`)
- `L1226: Firing 20 simultaneous public GET /events/:id requests...`
- `L1247: ✅ PASS: All 20 simultaneous public GET /events/:id returned 200`
- `L1248: ✅ PASS: 20 simultaneous public GETs incremented views to exactly 20 (got 20)`

### Duplicate Review Protection (`verify-engagement.txt`)
- `L79: │ Token: ca92f61c4cce34f4ec51645b29fc4b44f04f8e45e988409e12192c962253e13a`
- `L80: │ Link:  http://localhost:4000/api/v1/auth/verify-email?token=ca92f61c4cce34f4ec51645b29fc4b44f04f8e45e988409e12192c962253e13a`
- `L1353: [0mPOST /api/v1/events/990/reviews [33m409[0m 2.905 ms - 216[0m`
- `L1354: ✅ PASS: Second review of same event returns 409 ALREADY_REVIEWED`
- `L1355: [0mPOST /api/v1/events/990/reviews [33m409[0m 29.980 ms - 216[0m`
- `L1366: ✅ PASS: Two simultaneous review POSTs yield exactly one 201 and one 409`

### RFQ Award Race (`verify-marketplace.txt`)
- *(no matching lines)*

### Circuit Breaker Timings (`verify-ai.txt`)
- `L257: --- Section 8: Fallback & Resilience ---`
- `L259: ✅ PASS: Timeout injection returns 200 (fallback)`
- `L260: ✅ PASS: Source is FALLBACK on timeout`
- `L261: ✅ PASS: Degraded flag is true on fallback`
- `L263: ✅ PASS: 500 injection returns 200 (fallback)`
- `L264: ✅ PASS: Source is FALLBACK on 500`
