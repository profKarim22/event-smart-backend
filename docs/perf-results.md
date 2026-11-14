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
---
               total        used        free      shared  buff/cache   available
Mem:            30Gi       5.4Gi        22Gi       362Mi       3.8Gi        25Gi
Swap:             0B          0B          0B
```

### Database Server (XAMPP MariaDB)
- **Server Version**: `10.4.32-MariaDB` (XAMPP for Linux)
- **`innodb_buffer_pool_size`**: `16777216` bytes (`16 MB`)
- **Benchmark Database**: `smartevent_perf` (isolated from development/test database `smartevent`)

---

## 2. Benchmark Dataset (`smartevent_perf`)

| Table | Row Count | Notes |
| :--- | ---: | :--- |
| `users` | 20,602 | 1 admin, 100 organizers, 500 vendors, 20,000 attendees (+1 perf admin) |
| `organizers` | 100 | Organizer 1 owns 50 events (including Event 1 with 1,000 bookings & 500 check-ins) |
| `execution_companies` | 500 | 350 `VERIFIED`, 150 `PENDING`/`REJECTED`; across 10 cities |
| `company_services` | 1,500 | 3 services per vendor |
| `customers` | 20,000 | Attendees across 10 cities |
| `events` | 5,000 | 3,500 `PUBLISHED`, 500 `ACTIVE`, 500 `COMPLETED`, 500 `DRAFT`/`CANCELLED` |
| `ticket_types` | 15,000 | 3 tiers per event (`Regular`, `VIP`, `Student`) |
| `bookings` | 60,010 | ~48,000 `CONFIRMED`/`COMPLETED`, ~12,000 `CANCELLED`/`EXPIRED`/`PENDING` |
| `booking_items` | 60,010 | Line items linked to bookings and ticket types |
| `payments` | 55,000 | `SUCCESS`, `REFUNDED`, and `FAILED` payment records |
| `tickets` | 100,200 | Individual issued tickets |
| `qr_tickets` | 100,200 | Signed HMAC-SHA256 QR tokens |
| `checkins` | 30,200 | Gate check-in records (including 500 on Event 1 + 200 replay benchmark tokens) |
| `service_requests` | 2,000 | Marketplace RFQs across statuses |
| `quotations` | 6,000 | 3 vendor quotations per RFQ |
| `contracts` | 1,000 | Awarded vendor contracts |
| `service_orders` | 1,000 | Execution orders across `PENDING`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED` |
| `reviews` | 10,000 | 8,000 event reviews (50 on Event 1) + 2,000 vendor reviews |
| `favorites` | 40,000 | Attendee event bookmarks |
| `notifications` | 200,000 | Including 500 notifications (250 unread) for the benchmarked attendee |
| `event_analytics` | 5,000 | Materialized per-event counters |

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

### 4.2 Optimized (`After` — With Composite/Covering Indexes & SQL Aggregation)

| Endpoint | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Conc p95 (ms) | Target (ms) | Status |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| `GET /events?page=1&limit=20` | 3.84 | 4.93 | 4.85 | **5.98** | 8.67 | 63.12 | < 200 | PASS |
| `GET /events?search=workshop&city=Cairo&page=1&limit=20` | 5.70 | 6.66 | 6.49 | **7.83** | 8.91 | 82.62 | < 200 | PASS |
| `GET /events?categoryId=1&priceMin=0&priceMax=500&sortBy=start_at&sortOrder=asc` | 3.48 | 4.22 | 3.98 | **5.19** | 6.92 | 59.66 | < 200 | PASS |
| `GET /events/:id (Event 1 with schedule, speakers, tickets, 50 reviews)` | 2.70 | 3.13 | 2.96 | **4.17** | 5.52 | 69.25 | < 200 | PASS |
| `GET /events/:id/reviews?page=1&limit=20` | 1.77 | 2.34 | 2.14 | **3.12** | 4.70 | 35.53 | < 200 | PASS |
| `GET /companies?serviceId=1&location=Cairo&page=1&limit=20` | 2.35 | 2.71 | 2.57 | **3.27** | 5.40 | 40.85 | < 200 | PASS |
| `GET /companies/:id (Vendor 102)` | 1.96 | 2.86 | 2.67 | **4.09** | 4.43 | 30.85 | < 200 | PASS |
| `GET /tickets/me (Attendee with 20 tickets)` | 2.63 | 3.30 | 3.04 | **4.41** | 5.85 | 46.16 | < 200 | PASS |
| `GET /bookings?page=1&limit=20` | 2.99 | 3.86 | 3.53 | **4.87** | 8.77 | 68.91 | < 200 | PASS |
| `GET /favorites?page=1&limit=20` | 2.71 | 3.48 | 3.21 | **4.42** | 6.07 | 48.76 | < 200 | PASS |
| `GET /notifications?page=1&limit=20 (User with 500 notifications)` | 1.80 | 2.06 | 1.96 | **2.67** | 3.35 | 29.22 | < 200 | PASS |
| `GET /notifications/unread-count` | 1.43 | 1.85 | 1.66 | **2.71** | 3.01 | 26.26 | < 200 | PASS |
| `GET /organizer/dashboard (50 events, thousands of bookings)` | 15.32 | 17.84 | 16.89 | **22.32** | 22.83 | 198.65 | < 200 | PASS |
| `GET /organizer/events/:id/analytics (1,000 bookings, 500 check-ins)` | 7.64 | 10.09 | 9.51 | **13.21** | 17.13 | 99.97 | < 200 | PASS |
| `GET /vendor/dashboard` | 9.57 | 10.79 | 10.24 | **12.97** | 14.82 | 155.34 | < 200 | PASS |
| `GET /admin/analytics` | 45.38 | 56.83 | 55.28 | **68.29** | 78.24 | 91.88 | < 200 | PASS |
| `POST /bookings (50 iterations)` | 6.00 | 7.25 | 6.69 | **8.83** | 18.77 | 44.44 | < 200 | PASS |
| `POST /bookings/:id/pay (50 iterations)` | 12.95 | 14.81 | 14.36 | **16.58** | 27.13 | 81.06 | < 200 | PASS |
| `POST /checkins/verify (200 distinct valid tokens)` | 11.90 | 14.05 | 13.58 | **15.79** | 30.63 | 120.73 | < 1000 | PASS |
| `POST /checkins/verify (200 replay ALREADY_USED tokens)` | 2.57 | 2.78 | 2.71 | **3.05** | 4.20 | 44.31 | < 1000 | PASS |

---

## 5. `EXPLAIN` Plans (Before vs. After Migration `20261114135235_perf_indexes`)

### 5.1 Gross Revenue Aggregation (`GET /admin/analytics`)
Query: `SELECT SUM(amount) FROM payments WHERE status = 'SUCCESS'`
- **Before**:
  ```text
  id=1 | select_type=SIMPLE | table=payments | type=ALL | key=NULL | rows=54684 | Extra=Using where
  ```
- **After (`payments_status_amount_idx`)**:
  ```text
  id=1 | select_type=SIMPLE | table=payments | type=ref | key=payments_status_amount_idx | rows=27342 | Extra=Using where; Using index
  ```

### 5.2 Per-Event Confirmed Bookings Count (`GET /organizer/dashboard`, `GET /organizer/events/:id/analytics`)
Query: `SELECT COUNT(*) FROM bookings WHERE event_id = 1 AND status IN ('CONFIRMED', 'COMPLETED')`
- **Before**:
  ```text
  id=1 | select_type=SIMPLE | table=bookings | type=ref | key=bookings_event_id_idx | rows=1000 | Extra=Using where
  ```
- **After (`bookings_event_id_status_idx`)**:
  ```text
  id=1 | select_type=SIMPLE | table=bookings | type=range | key=bookings_event_id_status_idx | rows=941 | Extra=Using where; Using index
  ```

### 5.3 Per-Event Revenue & 30-Day Sales (`GET /organizer/dashboard`, `GET /organizer/events/:id/analytics`)
Query: `SELECT SUM(p.amount) FROM payments p INNER JOIN bookings b ON b.id = p.booking_id WHERE b.event_id = 1 AND p.status = 'SUCCESS'`
- **Before**:
  ```text
  table=b | type=ref | key=bookings_event_id_idx   | rows=1000 | Extra=Using index
  table=p | type=ref | key=payments_booking_id_idx | rows=1    | Extra=Using where
  ```
- **After (`payments_booking_id_status_created_at_amount_idx`)**:
  ```text
  table=b | type=ref | key=bookings_event_id_idx                         | rows=1000 | Extra=Using index
  table=p | type=ref | key=payments_booking_id_status_created_at_amount_idx | rows=1 | Extra=Using where; Using index
  ```

### 5.4 Tickets Sold by Ticket Type (`GET /organizer/events/:id/analytics`)
Query: `SELECT ticket_type_id, COUNT(id) FROM tickets t INNER JOIN bookings b ON b.id = t.booking_id WHERE t.ticket_type_id IN (1,2,3) AND t.status != 'CANCELLED' AND b.status IN ('CONFIRMED','COMPLETED') GROUP BY ticket_type_id`
- **Before**:
  ```text
  table=t | type=range  | key=tickets_ticket_type_id_idx | rows=1672 | Extra=Using index condition; Using where
  table=b | type=eq_ref | key=PRIMARY                    | rows=1    | Extra=Using where
  ```
- **After (`tickets_ticket_type_id_status_idx`)**:
  ```text
  table=t | type=range  | key=tickets_ticket_type_id_status_idx | rows=1597 | Extra=Using where; Using index
  table=b | type=eq_ref | key=PRIMARY                           | rows=1    | Extra=Using where
  ```

---

## 6. Summary of Index & Query Optimizations

1. **Migration `20261114135235_perf_indexes` (`prisma/schema.prisma`)**:
   - `events(status, start_at)` and `events(organizer_id, status)`: Accelerates public event listing sorted by `start_at` and organizer dashboard event filtering.
   - `bookings(customer_id, created_at)` and `bookings(event_id, status)`: Provides covering index lookups for per-event booking counts and paginated customer booking history.
   - `tickets(ticket_type_id, status)`: Converts per-tier ticket counts into index-only scans (`Using where; Using index`).
   - `payments(booking_id, status, created_at, amount)` and `payments(status, amount)`: Eliminates full table scans on `payments` and converts both event-level and platform-wide revenue sums into covering index scans.
   - `favorites(customer_id, created_at)`: Eliminates filesort on `GET /favorites?page=1&limit=20`.
2. **SQL Aggregation & Batching (`src/modules/analytics/analytics.service.ts`)**:
   - **`GET /admin/analytics`**: Replaced `prisma.user.findMany` (20,602 rows) and `prisma.booking.findMany` (60,010 rows) with SQL `GROUP BY DATE_FORMAT(created_at, '%Y-%m-%d')`, replaced `ticket.count` with `ticket.groupBy({ by: ['status'] })`, parallelized independent aggregations via `Promise.all`, and added in-flight promise coalescing (singleflight) to prevent concurrent DB stampedes. Reduced sequential p95 from **452.76 ms** to **68.29 ms** and 20x concurrent p95 from **7909.48 ms** to **91.88 ms**.
   - **`GET /organizer/dashboard`**: Replaced the N+1 per-event loop (150+ separate SQL queries for an organizer with 50 events) with 3 batch `GROUP BY` queries across `eventIds`. Reduced sequential p95 from **66.32 ms** to **22.32 ms** and 20x concurrent p95 from **770.07 ms** to **198.65 ms**.
   - **`GET /organizer/events/:id/analytics`**: Replaced `prisma.payment.findMany` (loading 1,000 payments + nested bookings + items into Node.js memory) with grouped SQL queries over `DATE_FORMAT(p.created_at, '%Y-%m-%d')` and parallelized independent queries. Reduced sequential p95 from **43.15 ms** to **13.21 ms** and 20x concurrent p95 from **367.82 ms** to **99.97 ms**.
3. **MariaDB Connection Pool (`src/lib/prisma.ts`)**:
   - Increased `connectionLimit` from `5` to `15` to prevent connection starvation under 20x concurrent request bursts.
