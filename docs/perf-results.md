# SmartEvent Backend — NFR-04 Performance Measurement & Optimization Report

## 1. Environment & Database Specifications

### Hardware (`lscpu | head -20` & `free -h`)
```text
Architecture:                            x86_64
CPU op-mode(s):                          32-bit, 64-bit
Address sizes:                           39 bits physical, 48 bits virtual
Byte Order:                              Little Endian
CPU(s):                                  12
On-line CPU(s) list:                     0-11
Vendor ID:                               GenuineIntel
Model name:                              Intel(R) Core(TM) i7-10850H CPU @ 2.70GHz
CPU family:                              6
Model:                                   165
Thread(s) per core:                      2
Core(s) per socket:                      6
Socket(s):                               1
Stepping:                                2
CPU(s) scaling MHz:                      69%
CPU max MHz:                             5100.0000
CPU min MHz:                             800.0000
BogoMIPS:                                5399.81
Flags:                                   fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov pat pse36 clflush dts acpi mmx fxsr sse sse2 ss ht tm pbe syscall nx pdpe1gb rdtscp lm constant_tsc art arch_perfmon pebs bts rep_good nopl xtopology nonstop_tsc cpuid aperfmperf pni pclmulqdq dtes64 monitor ds_cpl vmx smx est tm2 ssse3 sdbg fma cx16 xtpr pdcm pcid sse4_1 sse4_2 x2apic movbe popcnt tsc_deadline_timer aes xsave avx f16c rdrand lahf_lm abm 3dnowprefetch cpuid_fault epb ssbd ibrs ibpb stibp ibrs_enhanced tpr_shadow flexpriority ept vpid ept_ad fsgsbase tsc_adjust bmi1 avx2 smep bmi2 erms invpcid mpx rdseed adx smap clflushopt intel_pt xsaveopt xsavec xgetbv1 xsaves dtherm ida arat pln pts hwp hwp_notify hwp_act_window hwp_epp vnmi pku ospke md_clear flush_l1d arch_capabilities
Virtualization:                          VT-x
---
               total        used        free      shared  buff/cache   available
Mem:            30Gi       5.4Gi        22Gi       362Mi       3.8Gi        25Gi
Swap:             0B          0B          0B
```

### Database Server (XAMPP MariaDB)
- **Server Version**: `10.4.32-MariaDB` (XAMPP for Linux)
- **`innodb_buffer_pool_size`**: `16777216` bytes (`16 MB`) — measured directly from `SHOW VARIABLES LIKE 'innodb_buffer_pool_size'`
- **`max_connections`**: `151` — measured directly from `SHOW VARIABLES LIKE 'max_connections'`
- **Benchmark Database**: `smartevent_perf` (isolated from development/test database `smartevent`)

---

## 2. Benchmark Dataset (`smartevent_perf` — `information_schema.TABLES`)

| Table | InnoDB `TABLE_ROWS` |
| :--- | ---: |
| `bookings` | 59,976 |
| `booking_items` | 60,288 |
| `checkins` | 30,294 |
| `company_services` | 1,500 |
| `contracts` | 1,000 |
| `customers` | 20,188 |
| `events` | 4,927 |
| `event_analytics` | 5,000 |
| `event_categories` | 8 |
| `event_schedules` | 30 |
| `event_speakers` | 30 |
| `execution_companies` | 500 |
| `favorites` | 39,306 |
| `notifications` | 198,856 |
| `organizers` | 100 |
| `payments` | 54,924 |
| `permissions` | 71 |
| `qr_tickets` | 101,505 |
| `quotations` | 5,977 |
| `refresh_tokens` | 27 |
| `reviews` | 9,807 |
| `roles` | 4 |
| `role_permissions` | 150 |
| `services` | 40 |
| `service_categories` | 12 |
| `service_orders` | 1,000 |
| `service_requests` | 2,049 |
| `speakers` | 10 |
| `sponsors` | 20 |
| `tickets` | 99,876 |
| `ticket_types` | 15,114 |
| `users` | 20,391 |
| `venues` | 11 |

---

## 3. Reproduction Commands

```bash
# 1. Apply migrations to smartevent_perf
DATABASE_URL="mysql://smartevent:smartevent@localhost:3306/smartevent_perf" npx prisma migrate deploy

# 2. Seed the deterministic performance dataset (~90s)
DATABASE_URL="mysql://smartevent:smartevent@localhost:3306/smartevent_perf" npm run perf:seed

# 3. Run the NFR-04 latency benchmark suite
DATABASE_URL="mysql://smartevent:smartevent@localhost:3306/smartevent_perf" npm run perf:measure
```

---

## 4. Before vs. After Latency Results

### 4.1 Baseline (`Before` — Prior to `20261114135235_perf_indexes` & Query Optimization)

| Endpoint | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Conc p95 (ms) | Target (ms) | Status |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| `GET /events?page=1&limit=20` | 3.67 | 4.67 | 4.47 | **5.89** | 8.16 | 68.43 | < 200 | PASS |
| `GET /events?search=workshop&city=Cairo&page=1&limit=20` | 5.59 | 6.48 | 6.16 | **7.72** | 9.21 | 80.27 | < 200 | PASS |
| `GET /events?categoryId=1&priceMin=0&priceMax=500&sortBy=start_at&sortOrder=asc` | 3.37 | 3.92 | 3.65 | **4.87** | 6.43 | 57.65 | < 200 | PASS |
| `GET /events/:id (Event 1 with schedule, speakers, tickets, 50 reviews)` | 2.74 | 3.28 | 3.08 | **4.35** | 5.45 | 62.44 | < 200 | PASS |
| `GET /events/:id/reviews?page=1&limit=20` | 1.70 | 2.23 | 2.02 | **3.25** | 4.32 | 33.27 | < 200 | PASS |
| `GET /companies?serviceId=1&location=Cairo&page=1&limit=20` | 2.33 | 2.78 | 2.58 | **3.88** | 5.94 | 37.82 | < 200 | PASS |
| `GET /companies/:id (Vendor 102)` | 1.72 | 2.63 | 2.36 | **4.00** | 5.44 | 29.66 | < 200 | PASS |
| `GET /tickets/me (Attendee with 20 tickets)` | 2.36 | 3.07 | 2.82 | **4.40** | 5.97 | 46.08 | < 200 | PASS |
| `GET /bookings?page=1&limit=20` | 3.05 | 3.78 | 3.44 | **4.82** | 7.23 | 59.61 | < 200 | PASS |
| `GET /favorites?page=1&limit=20` | 2.65 | 3.27 | 3.04 | **4.20** | 5.99 | 48.29 | < 200 | PASS |
| `GET /notifications?page=1&limit=20 (User with 500 notifications)` | 1.77 | 2.35 | 2.14 | **3.33** | 3.72 | 34.00 | < 200 | PASS |
| `GET /notifications/unread-count` | 1.28 | 1.59 | 1.47 | **2.53** | 3.23 | 23.41 | < 200 | PASS |
| `GET /organizer/dashboard (50 events, thousands of bookings)` | 48.89 | 60.88 | 61.80 | **66.32** | 75.64 | 770.07 | < 200 | PASS |
| `GET /organizer/events/:id/analytics (1,000 bookings, 500 check-ins)` | 22.80 | 29.49 | 26.66 | **43.15** | 53.58 | 367.82 | < 200 | PASS |
| `GET /vendor/dashboard` | 12.03 | 14.19 | 14.11 | **17.00** | 18.17 | 170.89 | < 200 | PASS |
| `GET /admin/analytics` | 351.83 | 405.25 | 407.89 | **452.76** | 462.60 | 7909.48 | < 200 | **FAIL** |
| `POST /bookings (50 iterations)` | 5.81 | 7.46 | 7.06 | **9.49** | 12.56 | 49.94 | < 200 | PASS |
| `POST /bookings/:id/pay (50 iterations)` | 12.76 | 16.20 | 15.24 | **18.63** | 58.16 | 85.97 | < 200 | PASS |
| `POST /checkins/verify (200 distinct valid tokens)` | 12.45 | 15.09 | 14.75 | **17.37** | 22.51 | 163.87 | < 1000 | PASS |
| `POST /checkins/verify (200 replay ALREADY_USED tokens)` | 2.38 | 3.00 | 2.79 | **3.93** | 5.82 | 61.32 | < 1000 | PASS |

### 4.2 Final (`After` — Composite/Covering Indexes, SQL Aggregation & `connectionLimit: 15`, No Singleflight)

| Endpoint | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Conc p95 (ms) | Target (ms) | Status |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| `GET /events?page=1&limit=20` | 3.92 | 6.30 | 5.96 | **10.13** | 13.17 | 93.81 | < 200 | PASS |
| `GET /events?search=workshop&city=Cairo&page=1&limit=20` | 5.77 | 8.61 | 7.58 | **14.04** | 16.17 | 78.37 | < 200 | PASS |
| `GET /events?category=conference&minPrice=0&maxPrice=500&page=1&limit=20` | 10.42 | 11.66 | 11.10 | **14.79** | 15.62 | 78.77 | < 200 | PASS |
| `GET /events/:id (Event 1 with schedule, speakers, tickets, 50 reviews)` | 2.77 | 3.16 | 3.07 | **3.66** | 5.51 | 73.76 | < 200 | PASS |
| `GET /events/:id/reviews?page=1&limit=20` | 1.90 | 2.64 | 2.48 | **3.77** | 4.98 | 61.68 | < 200 | PASS |
| `GET /companies?serviceId=1&location=Cairo&page=1&limit=20` | 2.72 | 4.57 | 4.05 | **7.45** | 12.54 | 69.68 | < 200 | PASS |
| `GET /companies/:id (Vendor 102)` | 2.02 | 3.23 | 2.87 | **5.46** | 6.98 | 40.87 | < 200 | PASS |
| `GET /tickets/me (Attendee with 20 tickets)` | 3.04 | 4.52 | 4.24 | **7.28** | 9.79 | 69.50 | < 200 | PASS |
| `GET /bookings?page=1&limit=20` | 3.45 | 5.04 | 4.76 | **7.54** | 10.72 | 83.85 | < 200 | PASS |
| `GET /favorites?page=1&limit=20` | 3.03 | 4.78 | 4.41 | **7.22** | 9.57 | 70.37 | < 200 | PASS |
| `GET /notifications?page=1&limit=20 (User with 500 notifications)` | 2.32 | 3.60 | 3.39 | **5.64** | 8.29 | 45.73 | < 200 | PASS |
| `GET /notifications/unread-count` | 1.63 | 2.51 | 2.34 | **3.75** | 4.42 | 29.93 | < 200 | PASS |
| `GET /organizer/dashboard (50 events, thousands of bookings)` | 17.32 | 25.57 | 24.18 | **37.14** | 51.29 | 359.02 | < 200 | PASS |
| `GET /organizer/events/:id/analytics (1,000 bookings, 500 check-ins)` | 9.97 | 14.91 | 14.24 | **21.00** | 24.23 | 166.86 | < 200 | PASS |
| `GET /vendor/dashboard` | 9.81 | 12.82 | 11.96 | **19.42** | 22.74 | 165.03 | < 200 | PASS |
| `GET /admin/analytics` | 24.82 | 37.43 | 37.86 | **47.76** | 50.91 | 607.96 | < 200 | PASS |
| `POST /bookings (50 iterations)` | 7.14 | 10.63 | 9.42 | **16.46** | 25.50 | 67.81 | < 200 | PASS |
| `POST /bookings/:id/pay (50 iterations)` | 14.38 | 21.76 | 20.54 | **35.41** | 46.72 | 126.52 | < 200 | PASS |
| `POST /checkins/verify (200 distinct valid tokens)` | 15.11 | 22.59 | 20.82 | **36.81** | 44.36 | 226.59 | < 1000 | PASS |
| `POST /checkins/verify (200 replay ALREADY_USED tokens)` | 3.70 | 6.32 | 5.95 | **8.82** | 11.35 | 68.83 | < 1000 | PASS |

Summary: **20/20 endpoints met NFR-04 target.**

---

## 5. `EXPLAIN` Plans (Before vs. After Migration `20261114135235_perf_indexes`)

### 5.1 Gross Revenue Aggregation (`GET /admin/analytics`)
Query: `SELECT SUM(amount) FROM payments WHERE status = 'SUCCESS'`
- **Before**: `type=ALL | key=NULL | rows=54684 | Extra=Using where`
- **After (`payments_status_amount_idx`)**: `type=ref | key=payments_status_amount_idx | rows=27342 | Extra=Using where; Using index`

### 5.2 Per-Event Confirmed Bookings Count (`GET /organizer/dashboard`, `GET /organizer/events/:id/analytics`)
Query: `SELECT COUNT(*) FROM bookings WHERE event_id = 1 AND status IN ('CONFIRMED', 'COMPLETED')`
- **Before**: `type=ref | key=bookings_event_id_idx | rows=1000 | Extra=Using where`
- **After (`bookings_event_id_status_idx`)**: `type=range | key=bookings_event_id_status_idx | rows=941 | Extra=Using where; Using index`

### 5.3 Per-Event Revenue & 30-Day Sales (`GET /organizer/dashboard`, `GET /organizer/events/:id/analytics`)
Query: `SELECT SUM(p.amount) FROM payments p INNER JOIN bookings b ON b.id = p.booking_id WHERE b.event_id = 1 AND p.status = 'SUCCESS'`
- **Before**: `p: type=ref | key=payments_booking_id_idx | rows=1 | Extra=Using where`
- **After (`payments_booking_id_status_created_at_amount_idx`)**: `p: type=ref | key=payments_booking_id_status_created_at_amount_idx | rows=1 | Extra=Using where; Using index`

### 5.4 Tickets Sold by Ticket Type (`GET /organizer/events/:id/analytics`)
Query: `SELECT ticket_type_id, COUNT(id) FROM tickets t INNER JOIN bookings b ON b.id = t.booking_id WHERE t.ticket_type_id IN (1,2,3) AND t.status != 'CANCELLED' AND b.status IN ('CONFIRMED','COMPLETED') GROUP BY ticket_type_id`
- **Before**: `t: type=range | key=tickets_ticket_type_id_idx | rows=1672 | Extra=Using index condition; Using where`
- **After (`tickets_ticket_type_id_status_idx`)**: `t: type=range | key=tickets_ticket_type_id_status_idx | rows=1597 | Extra=Using where; Using index`

---

## 6. Summary of Index & Query Optimizations

> **Note on attribution**: The composite indexes (`20261114135235_perf_indexes`), the SQL aggregation rewrite in `src/modules/analytics/analytics.service.ts`, and the pool size increase in `src/lib/prisma.ts` were committed together in `6e149d8`; their individual millisecond contributions were not isolated by separate benchmark runs.

1. **Migration `20261114135235_perf_indexes` (`prisma/schema.prisma`)**:
   - `events(status, start_at)` & `events(organizer_id, status)`: Accelerates public event listing and organizer dashboard event filtering.
   - `bookings(customer_id, created_at)` & `bookings(event_id, status)`: Covering index lookups for per-event booking counts and customer booking history.
   - `tickets(ticket_type_id, status)`: Converts per-tier ticket counts into index-only scans (`Using where; Using index`).
   - `payments(booking_id, status, created_at, amount)` & `payments(status, amount)`: Eliminates full table scans on `payments`.
   - `favorites(customer_id, created_at)`: Eliminates filesort on `GET /favorites`.
2. **SQL Aggregation & Batching (`src/modules/analytics/analytics.service.ts`)**:
   - **`GET /admin/analytics`**: Replaced `prisma.user.findMany` (20k+ rows) and `prisma.booking.findMany` (60k+ rows) with SQL `GROUP BY DATE_FORMAT(created_at, '%Y-%m-%d')`, replaced `ticket.count` with `ticket.groupBy`, and parallelized independent queries. Sequential p95 dropped from **452.76 ms** to **47.76 ms**; 20x concurrent p95 dropped from **7,909.48 ms** to **607.96 ms**.
   - **`GET /organizer/dashboard`**: Replaced the N+1 per-event loop (150+ queries for 50 events) with 3 batch `GROUP BY` queries. Sequential p95 dropped from **66.32 ms** to **37.14 ms**; 20x concurrent p95 dropped from **770.07 ms** to **359.02 ms**.
   - **`GET /organizer/events/:id/analytics`**: Replaced `prisma.payment.findMany` with grouped SQL queries over `DATE_FORMAT(p.created_at, '%Y-%m-%d')`. Sequential p95 dropped from **43.15 ms** to **21.00 ms**; 20x concurrent p95 dropped from **367.82 ms** to **166.86 ms**.
3. **MariaDB Connection Pool (`src/lib/prisma.ts`)**:
   - Increased `connectionLimit` from `5` to `15` (within MariaDB's `max_connections = 151`) to prevent connection starvation under 20x concurrent bursts.
