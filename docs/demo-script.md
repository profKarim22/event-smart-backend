# سيناريو العرض الحي لمناقشة مشروع التخرج (SmartEvent Backend Live Demo Script)

> **المدة الإجمالية المقترحة:** 15 – 20 دقيقة  
> **قاعدة البيانات المعزولة:** `smartevent_demo` فقط (كل السكربتات ترفض العمل إذا لم يكن اسم القاعدة `smartevent_demo` أو إذا كان `NODE_ENV=production`).  
> **مرجع الحسابات:** [docs/demo-accounts.md](demo-accounts.md) (كلمة المرور الموحدة لحسابات العرض: `Demo12345!`).

---

## 0. التحضير قبل دخول اللجنة (Pre-Flight — دقيقتان)

1. تأكد أن MariaDB في XAMPP يعمل على `127.0.0.1:3306`.
2. أعد ضبط وتعبئة قاعدة بيانات العرض المعزولة `smartevent_demo` عبر API الحقيقي:

```bash
npm run demo:reset
```

المخرج المتوقع (نسخة فعلية من التشغيل):
```text
✅ Demo database 'smartevent_demo' seeded cleanly in 13.62s.
📄 Accounts written to docs/demo-accounts.md
DEMO OK
```

3. افتح **نافذتين (Terminals)** على الشاشة:
   - **النافذة الأولى:** تشغيل السيرفر والـ AI Stub معاً:
     ```bash
     npm run demo:server
     ```
     ```text
     =================================================================
     SmartEvent Live Demo Server (ISOLATED DEMO MODE)
     Target Database       : smartevent_demo
     API_DOCS_ENABLED      : true
     AI_BREAKER_FAILURES   : 5
     AI_BREAKER_COOLDOWN   : 30000ms
     WARNING: AUTH_RATE_LIMIT_MAX raised to 500 for live demo walkthroughs (production default is 10).
     =================================================================
     🤖 AI Stub listening on http://localhost:8000/internal/v1
     🚀 Demo API listening on http://localhost:4000/api/v1
     📚 OpenAPI Docs at     http://localhost:4000/api/docs
     Press Ctrl+C to shut down cleanly.
     ```
   - **النافذة الثانية:** تشغيل سكربت الفحص السريع قبل البدء:
     ```bash
     npm run demo:check
     ```
     ```text
     Database smartevent_demo counts: {
       users: 35,
       events: 12,
       companies: 6,
       bookings: 19,
       rfqs: 3,
       orders: 2,
       aiConversations: 2
     }
     GET /api/v1/health 200 2.243 ms - 52
     POST /api/v1/auth/login 200 195.329 ms - 441
     GET /api/v1/events?limit=5 200 19.351 ms - 4282
     GET /api/v1/notifications 200 9.054 ms - 1354
     Health: 200 (ephemeral in-process)
     Events returned: 5, Sara notifications: 4
     DEMO OK
     ```
   - افتح المتصفح على Swagger UI: `http://localhost:4000/api/docs`.

---

## 1. المقدمة والمعمارية وتوثيق API (الدقيقة 0 – 2)

**ما تقوله للجنة:**
- نظام **SmartEvent** مبني بـ Node.js + Express + TypeScript (ESM) + Prisma 7 + MariaDB 10.4 + Socket.IO، مع فصل تام لخدمة الذكاء الاصطناعي عبر عقد HTTP داخلي ومصادقة `X-Internal-Key`.
- اعرض Swagger UI على `http://localhost:4000/api/docs` وأشر إلى أن كل نقطة نهاية (Endpoint) موثقة بـ OpenAPI 3.1 ومطابقة آلياً مع Express عبر `npm run verify:docs`.

---

## 2. رحلة المستخدم وإشعارات الوقت الحقيقي Real-Time (الدقيقة 2 – 5)

**ما تقوله للجنة:**
- نبدأ بشخصية الحاضرة **سارة منصور** (`sara.mansour@demo.smartevent.local`)، وفي نافذة ثالثة (أو قبل الحجز) نشغل مستمع الإشعارات الفورية عبر WebSocket (`/realtime`):

```bash
npm run demo:listen -- sara.mansour@demo.smartevent.local
```

المخرج الفعلي:
```text
POST /api/v1/auth/login 200 247.031 ms - 441
📡 Listening for realtime notifications on http://localhost:37389/realtime as sara.mansour@demo.smartevent.local (userId=29)...
```

*(للاختبار السريع بدون انتظار `Ctrl+C`: `npm run demo:listen -- --timeout 1500` -> `DEMO OK`).*

- اعرض في Swagger UI أو عبر `curl`:
  - `GET /api/v1/events` (الفعاليات المنشورة المتنوعة: IN_PERSON، ONLINE، HYBRID، مجانية، ومكتملة).
  - `POST /api/v1/auth/login` لحساب سارة، ثم `GET /api/v1/notifications` لعرض الإشعارات المخزنة في قاعدة البيانات.

---

## 3. منع البيع الزائد تحت الضغط المتزامن Concurrency Race (الدقيقة 5 – 8)

**ما تقوله للجنة:**
- من أهم التحديات في أنظمة التذاكر: لو بقيت **5 مقاعد فقط** وحجز **20 مستخدماً في نفس اللحظة** (`Promise.all`)، كيف نمنع Overbooking بدون قفل بطيء على الجدول كله؟
- نستخدم تحديثاً ذرياً مشروطاً (`UPDATE ticket_types SET available_quantity = available_quantity - ? WHERE id = ? AND available_quantity >= ?`) داخل معاملة Prisma.

نفذ الأمر:
```bash
npm run demo:concurrency
```

المخرج الفعلي المسجل:
```text
Firing 20 simultaneous POST /bookings for event #14 (ticketType #16, capacity = 5)...
POST /api/v1/bookings 201 115.238 ms - 483
... (5 requests return 201 Created, 15 requests return 409 Conflict) ...
Completed 20 parallel bookings in 147ms
HTTP status breakdown: { '201': 5, '409': 15 }
DB TicketType capacity=5, availableQuantity=0, bookings=5
DEMO OK
```

**نقطة القوة للجنة:** 5 حجوزات فقط نجحت (`201`)، و15 طلباً متزامناً رُفضت فوراً بـ `409 Conflict` خلال `147ms`، والرصيد المتبقي في قاعدة البيانات `availableQuantity=0` بدون أي حجز زائد.

---

## 4. بوابة الدخول وتذاكر QR الموقعة + التحديث الفوري (الدقيقة 8 – 11)

**ما تقوله للجنة:**
- عند دفع الحجز، يتم توليد تذكرة برمز QR موقع رقمياً بـ HMAC-SHA256، ولا يمكن تزويره أو إعادة استخدامه عند البوابة.
- المنظم ينضم لغرفة الفعالية على Socket.IO (`join_event`) ويتلقى `attendance_update` لحظياً فور مسح التذكرة.

نفذ الأمر:
```bash
npm run demo:checkin
```

المخرج الفعلي المسجل:
```text
POST /api/v1/bookings/39/pay 200 40.316 ms - 854
QR PNG saved: /media/prof/New Volume/02_Projects/PROJECTS/smartevent-backend/demo-out/ticket-SE-A0C70981.png
POST /api/v1/checkins/verify 200 21.211 ms - 212
1. Valid QR scan   -> HTTP 200 | valid=true | ticket=SE-A0C70981 | checkedIn=6/100
   Socket.IO attendance_update received: {"eventId":10,"checkedInCount":6,"totalCapacity":100}
POST /api/v1/checkins/verify 400 17.624 ms - 308
2. Replay QR scan  -> HTTP 400 | reason=ALREADY_USED
POST /api/v1/checkins/verify 400 5.533 ms - 235
3. Forged QR scan  -> HTTP 400 | reason=FORGED
DEMO OK
```

*(يمكنك فتح صورة الـ QR المحفوظة في `demo-out/ticket-*.png` لإظهار التذكرة الفعلية للجنة).*

---

## 5. مرونة الذكاء الاصطناعي، قاطع الدائرة Circuit Breaker، والتراجع الآمن Fallback (الدقيقة 11 – 14)

**ما تقوله للجنة:**
- خدمة الذكاء الاصطناعي منفصلة، ومحمية بـ **Circuit Breaker** مع مهلة زمنية محددة.
- لو تعطلت خدمة الذكاء الاصطناعي، النظام لا يتوقف:
  1. يرجع المساعد نتائج من محرك التراجع الحتمي (`source: "FALLBACK"`) مع استمرار كود `200`.
  2. بعد 3 إخفاقات يُفتح القاطع (`breakerState: OPEN`) فلا يهدر النظام وقتاً في انتظار خدمة معطلة.
  3. الحجز والدفع والدخول يستمرون بشكل طبيعي 100% أثناء تعطل AI.
  4. بعد انتهاء فترة التهدئة (`cooldown`) وإعادة تشغيل الخدمة، يتعافى القاطع تلقائياً (`CLOSED`).

نفذ الأمر:
```bash
npm run demo:ai
```

المخرج الفعلي المسجل:
```text
[1/4] Calling POST /ai/chat (Arabic & English) with AI Stub UP...
Arabic chat  -> HTTP 200 | source=AI | recommendations=0
English chat -> HTTP 200 | source=AI | recommendations=0
AI Stub request counter: 2

[2/4] Stopping AI Stub to demonstrate circuit breaker & graceful fallback...
Attempt #1 -> HTTP 200 | source=FALLBACK | latency=26ms | breakerState=CLOSED
Attempt #2 -> HTTP 200 | source=FALLBACK | latency=18ms | breakerState=CLOSED
Attempt #3 -> HTTP 200 | source=FALLBACK | latency=16ms | breakerState=OPEN
Attempt #4 -> HTTP 200 | source=FALLBACK | latency=16ms | breakerState=OPEN
AI Stub request counter unchanged while down: 2 (was 2)

[3/4] Verifying core booking & payment still work while AI is DOWN...
Booking while AI down -> HTTP 201 | Payment -> HTTP 200

[4/4] Restarting AI Stub on port 8099 and waiting 3.2s cooldown...
Recovery chat -> HTTP 200 | source=AI | breakerState=CLOSED | stubTotal=3

DEMO OK
```

---

## 6. سوق الخدمات B2B Marketplace وسير عمل طلبات الأسعار RFQ (الدقيقة 14 – 17)

**ما تقوله للجنة:**
- المنظم ينشر طلب عرض سعر (`POST /rfq`) لفعالية منشورة، الموردون المعتمدون فقط (`VERIFIED KYC` + الخدمة في كتالوجهم) يقدمون عروضاً، والنظام يقترح الموردين (`GET /rfq/:id/vendor-matches`)، ثم يختار المنظم العرض الفائز لتنشأ **Service Order** وتنتقل عبر آلة الحالة (`PENDING -> ACCEPTED -> IN_PROGRESS -> COMPLETED`) مع إشعارات تلقائية.

نفذ الأمر:
```bash
npm run demo:market
```

المخرج الفعلي المسجل:
```text
1. Created RFQ #7: "Live Demo Marketplace RFQ 12:07:00"
2. Quotations compared (2):
   - Quotation #11 by Vendor #undefined: 19500 EGP (2d)
   - Quotation #12 by Vendor #undefined: 22500 EGP (3d)
GET /api/v1/rfq/7/vendor-matches 200 18.781 ms - 640
3. AI/Rule Vendor Matches (200): 2 candidates
4. Awarded Quotation #13 -> Service Order SO-C961111B (id=6, status=PENDING)
   -> Transitioned to ACCEPTED
   -> Transitioned to IN_PROGRESS
   -> Transitioned to COMPLETED
5. Recent Organizer notifications (5), Vendor notifications (5)
DEMO OK
```

---

## 7. الخاتمة: الاختبارات والأمان والأداء (الدقيقة 17 – 20)

- أشر إلى نتائج التحقق الآلي المجمعة في [docs/defense-notes.md](defense-notes.md) و[docs/perf-results.md](perf-results.md):
  - اختبارات شاملة (`npm run verify:all`) تغطي الأمان (`verify:security`)، التوثيق (`verify:docs`)، التتبع (`trace:check`)، واختبارات الأداء `NFR-04` على 20 ألف مستخدم و60 ألف حجز.

---

## جدول استكشاف الأخطاء أثناء العرض (Troubleshooting)

| المشكلة المحتملة | السبب | الحل الفوري |
| :--- | :--- | :--- |
| `DEMO REFUSED: Database name must be 'smartevent_demo'` | متغير `DEMO_DATABASE_URL` أو `DATABASE_URL` يشير لقاعدة أخرى | لا تعدّل `smartevent`؛ شغّل بدون تعيين `DEMO_DATABASE_URL` ليستخدم `smartevent_demo` افتراضياً |
| `ECONNREFUSED 127.0.0.1:3306` | خادم MariaDB في XAMPP متوقف | شغّل MySQL من لوحة XAMPP ثم أعد `npm run demo:check` |
| `EADDRINUSE` على المنفذ `4000` أو `8000` | نسخة قديمة من `demo:server` أو `dev` ما زالت تعمل | أوقف السيرفر الآخر بـ `Ctrl+C`؛ ملاحظة: سكربتات `demo:concurrency` و`demo:checkin` و`demo:market` تكتشف السيرفر العامل وتعيد استخدامه، أو تشغل سيرفراً مؤقتاً على منفذ حر إذا كان متوقفاً |
| `smartevent_demo appears unseeded` | لم يتم تشغيل `demo:reset` بعد | نفّذ `npm run demo:reset` (يستغرق ~13 ثانية) |
| تحذير `AUTH_RATE_LIMIT_MAX raised to 500` | إعداد مقصود فقط في `demo:server` لتسهيل تسجيلات الدخول المتعددة أثناء العرض | في الإنتاج الافتراضي هو `10` محاولات كل 15 دقيقة |
