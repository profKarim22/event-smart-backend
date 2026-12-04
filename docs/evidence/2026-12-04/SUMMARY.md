# SmartEvent Verification Evidence Summary (2026-12-04)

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
- `L795: --- 11. Concurrency Benchmark: 20 Simultaneous Bookings for 5 Seats ---`
- `L1413: Firing 20 simultaneous POST /bookings requests for quantity: 1...`

### Double Pay Protection (`verify-bookings.txt`)
- `L59: │ Token: 7267282e9c7e572913a40940fd74ce9da74e5da61252910a36effb84f9e7f098`
- `L60: │ Link:  http://localhost:4000/api/v1/auth/verify-email?token=7267282e9c7e572913a40940fd74ce9da74e5da61252910a36effb84f9e7f098`
- `L732: --- 6. Double Pay Idempotency & Concurrency ---`
- `L748: ✅ PASS: Double pay concurrency: exactly 2 tickets created (2) and exactly 1 SUCCESS payment (1)`
- `L773: [0mPOST /api/v1/bookings/1504/pay [33m409[0m 4.149 ms - 226[0m`
- `L774: ✅ PASS: Paying expired booking rejected with 409 BOOKING_EXPIRED (Status 409)`

### Check-in Replay (10 simultaneous scans) & p95 (`verify-checkin.txt`)
- `L108: --- 5. Concurrency Benchmark: 10 Simultaneous Scans of Same Token ---`
- `L109: Firing 10 simultaneous POST /checkins/verify requests on ticket 2...`
- `L760: - P95:  18.07 ms`
- `L762: ✅ PASS: 50 distinct successful check-ins executed: P95 is 18.07 ms (target < 1000 ms, PASS)`
- `L816: - P95:  6.36 ms`
- `L818: ✅ PASS: 50 replay check-ins rejected with ALREADY_USED: P95 is 6.36 ms (target < 1000 ms, PASS)`

### Favorites Concurrency (10 simultaneous adds) (`verify-engagement.txt`)
- `L3692: ✅ PASS: All 10 simultaneous favorite POSTs returned 200 (no 500s)`
- `L3693: ✅ PASS: Exactly 1 favorite row in DB after 10 simultaneous POSTs (got 1)`

### Views Concurrency (20 simultaneous) (`verify-dashboards.txt`)
- `L1460: Firing 20 simultaneous public GET /events/:id requests...`
- `L1481: ✅ PASS: All 20 simultaneous public GET /events/:id returned 200`
- `L1482: ✅ PASS: 20 simultaneous public GETs incremented views to exactly 20 (got 20)`

### Duplicate Review Protection (`verify-engagement.txt`)
- `L98: │ Token: 8a3efa10b3d2e5c87167b07c102b0c14a1dae4f1cbc6682cafc7420ea65409a4`
- `L99: │ Link:  http://localhost:4000/api/v1/auth/verify-email?token=8a3efa10b3d2e5c87167b07c102b0c14a1dae4f1cbc6682cafc7420ea65409a4`
- `L1587: [0mPOST /api/v1/events/1203/reviews [33m409[0m 4.693 ms - 216[0m`
- `L1588: ✅ PASS: Second review of same event returns 409 ALREADY_REVIEWED`
- `L1589: [0mPOST /api/v1/events/1203/reviews [33m409[0m 41.552 ms - 216[0m`
- `L1600: ✅ PASS: Two simultaneous review POSTs yield exactly one 201 and one 409`

### RFQ Award Race (`verify-marketplace.txt`)
- *(no matching lines)*

### Circuit Breaker Timings (`verify-ai.txt`)
- `L257: --- Section 8: Fallback & Resilience ---`
- `L259: ✅ PASS: Timeout injection returns 200 (fallback)`
- `L260: ✅ PASS: Source is FALLBACK on timeout`
- `L261: ✅ PASS: Degraded flag is true on fallback`
- `L263: ✅ PASS: 500 injection returns 200 (fallback)`
- `L264: ✅ PASS: Source is FALLBACK on 500`
