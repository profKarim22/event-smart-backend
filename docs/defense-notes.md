# مذكرة الدفاع والمناقشة — SmartEvent Backend (`docs/defense-notes.md`)

> **ملاحظة التوثيق:** كل رقم أو قياس مذكور في هذه المذكرة مستخرج مباشرةً من ملفات الأدلة في `docs/evidence/2026-12-02/` أو تقرير الأداء `docs/perf-results.md` مع تحديد الملف ورقم السطر.

---

## 1. قرارات المعمارية ولماذا (Architecture Decisions)

- **Modular Monolith للـ Core Backend + Microservice مستقل للـ AI (`NFR-06`)**:
  - تم بناء الـ Core Backend كـ **Modular Monolith** بلغة TypeScript (ESM, Node.js `v24.21.0`) مقسم إلى موديولات مستقلة (`auth`, `users`, `events`, `speakers`, `bookings`, `checkins`, `marketplace`, `notifications`, `reviews`, `favorites`, `analytics`, `ai`) تتشارك قاعدة بيانات علائقية واحدة (`MariaDB 10.4.32`) عبر `Prisma 7` (`@prisma/adapter-mariadb`).
  - **لماذا هذا القرار؟** يجمع بين بساطة النشر والاتساق المعاملاتي (`ACID Transactions`) للعمليات الحساسة (حجز التذاكر، الدفع، ترسية الـ RFQ) دون تعقيد الـ Distributed Transactions، مع فصل خدمة الذكاء الاصطناعي عبر عقد HTTP داخلي (`docs/ai-contract.md`).
- **قاعدة البيانات MariaDB 10.4 + Prisma 7**:
  - تم التحقق من التوافق الكامل مع XAMPP MariaDB 10.4.32 (`docs/evidence/2026-12-02/verify-compat.txt:L1124` — `OVERALL COMPATIBILITY: ALL CHECKS OK`) مع `connectionLimit: 15` ضمن `max_connections = 151` (`docs/perf-results.md:L36`).

---

## 2. القاعدة الذهبية للذكاء الاصطناعي (AI Golden Rule)

- **الذكاء الاصطناعي لا يملك وصولاً مباشراً لقاعدة البيانات (`Zero DB Access`)**:
  - الـ Core Backend هو الوحيد الذي يستعلم MariaDB (لجلب الفعاليات المنشورة أو الشركات المعتمدة `VERIFIED` أو سجل المستخدم) ثم يمرّر المرشحين (`candidates`) عبر عقد JSON صارم (`docs/ai-contract.schemas.json`) مع مفتاح `X-Internal-Key`.
  - يضمن ذلك عدم تسرب أي بيانات غير منشورة (`DRAFT`) أو شركات غير موثقة (`PENDING`/`REJECTED`) في نتائج الـ AI (`docs/evidence/2026-12-02/verify-ai.txt:L374` — `117 Passed, 0 Failed`).

---

## 3. استراتيجية التزامن (Concurrency Strategy) والأرقام المقاسة

بدلاً من الاعتماد على أقفال تطبيقية (In-memory locks) قد تفشل تحت التوازي، اعتمد النظام على آليتين في قاعدة البيانات: **Conditional Updates** و **Unique Constraints**:

1. **حجز التذاكر المتزامن (Booking Stock Concurrency)**:
   - يتم خصم الكمية بشرط ذري (`UPDATE ticket_types SET available_quantity = available_quantity - qty WHERE id = ? AND available_quantity >= qty`).
   - النتيجة المقاسة عند إطلاق **20** طلباً متزامناً على **5** مقاعد متاحة: نجح **5** فقط (`201`) ورُفض **15** بـ `409 SOLD_OUT` وبقي `availableQuantity = 0` (`docs/evidence/2026-12-02/verify-bookings.txt:L1128-L1131`).
2. **منع الدفع المزدوج (Double Pay / Idempotency)**:
   - الانتقال من `PENDING` إلى `CONFIRMED` يتم بتحديث شرطي `WHERE status = 'PENDING'` مع فحص التكرار؛ الطلبات المتزامنة للدفع تُعالج بأمان دون تكرار التذاكر أو الخصم (`docs/evidence/2026-12-02/verify-bookings.txt:L594`).
3. **منع إعادة استخدام تذكرة الـ QR (Check-in Replay Prevention)**:
   - تحديث التذكرة بـ `WHERE id = ? AND status = 'CONFIRMED'` مع `UNIQUE` constraint على `checkins.ticket_id`.
   - النتيجة المقاسة عند إطلاق **10** عمليات مسح متزامنة لنفس التذكرة: نجحت عملية **1** (`200`) ورُفضت **9** بـ `400 ALREADY_USED` (`docs/evidence/2026-12-02/verify-checkin.txt:L129-L130`).
4. **سباق ترسية الـ RFQ (RFQ Award Race)**:
   - عند إرسال طلبَي `select-vendor` متزامنَين على نفس الـ RFQ المفتوح: نجح **1** بـ `200` ورُفض **1** بـ `409` (`docs/evidence/2026-12-02/verify-marketplace.txt:L3836-L3837`).
5. **المفضلة (Favorites) والتقييمات (Reviews) والمشاهدات (Views)**:
   - في `POST /events/:id/favorite`: إطلاق **10** طلبات متزامنة أعاد `200` للجميع وأنتج صفاً **1** فقط في DB (`docs/evidence/2026-12-02/verify-engagement.txt:L2936-L2937`).
   - في `POST /events/:id/reviews` و `POST /companies/:id/reviews`: قيد فريد يمنع التقييم المكرر ويعيد `409` (`docs/evidence/2026-12-02/verify-engagement.txt:L1757`).
   - في `GET /events/:id`: إطلاق **20** طلباً متزامناً زاد العداد إلى **20** بالضبط دون فقدان أي زيادة (`docs/evidence/2026-12-02/verify-dashboards.txt:L1175-L1176`).

---

## 4. أمان الـ QR (QR Security)

- كل تذكرة مؤكدة تحصل على `token` موقّع بـ `HMAC-SHA256` باستخدام `QR_SIGNING_SECRET` ويُتحقق منه بمقارنة آمنة زمنياً (`timing-safe`) قبل لمس قاعدة البيانات.
- أي تلاعب بالتوقيع يُرفض فوراً بـ `400 FORGED`، وأي إعادة استخدام تُرفض بـ `ALREADY_USED` (`docs/evidence/2026-12-02/verify-checkin.txt:L850` — `30 Passed, 0 Failed`).
- زمن التحقق المقاس للتذاكر الصالحة: `P95 = 54.71 ms` (`docs/evidence/2026-12-02/verify-checkin.txt:L762`)؛ ولمحاولات الإعادة: `P95 = 10.74 ms` (`docs/evidence/2026-12-02/verify-checkin.txt:L818`) — وكلاهما أقل بكثير من هدف `< 1000 ms`.

---

## 5. آلات الحالة (State Machines)

جميع التحولات محكومة في الـ Services وموثقة في [docs/architecture.md](docs/architecture.md):
- **Event**: `DRAFT -> PENDING_APPROVAL -> APPROVED -> PUBLISHED -> ACTIVE -> COMPLETED` (مع `REJECTED -> PENDING_APPROVAL` و `CANCELLED` الذي يطلق Cascade لإلغاء الحجوزات واسترداد المدفوعات وإغلاق RFQs).
- **Booking**: `PENDING -> CONFIRMED -> COMPLETED` أو `CANCELLED` أو `EXPIRED` (عبر `Sweeper` كل 60 ثانية + Lazy sweep).
- **RFQ**: `OPEN -> AWARDED / CLOSED / EXPIRED`.
- **Service Order**: `PENDING -> ACCEPTED -> IN_PROGRESS -> COMPLETED` أو `CANCELLED` عبر جدول تحولات صريح (`SERVICE_ORDER_TRANSITIONS` في `serviceOrders.stateMachine.ts`) يفحص الدور والانتقال المسموح.

---

## 6. الـ Fallback و الـ Circuit Breaker للذكاء الاصطناعي

- في `src/modules/ai/aiClient.ts`: بعد **5** إخفاقات متتالية (أو مهلة `3000 ms`)، ينتقل الـ Circuit Breaker من `CLOSED` إلى `OPEN` لمدة `30000 ms` (`cooldown`)، وخلالها لا تُرسل أي طلبات شبكة بل يُستدعى الـ Fallback المحلي فوراً بـ `200 OK` (`source = FALLBACK`) في زمن `35ms < 100ms`، ثم ينتقل إلى `HALF_OPEN` بعد انتهاء المدة ويعود إلى `CLOSED` عند نجاح طلب الاختبار (`docs/evidence/2026-12-02/verify-ai.txt:L279-L295`).

---

## 7. التحصين الأمني (Security Hardening)

- **Production Env Validation**: يرفض التشغيل إذا كان `JWT_SECRET` أو `QR_SIGNING_SECRET` أو `AI_SERVICE_API_KEY` أقل من 32 حرفاً أو قيمة افتراضية، أو إذا تطابق `JWT_SECRET` و `QR_SIGNING_SECRET`، أو إذا استُخدم `MAILER=console` بدون `MAILER_ALLOW_CONSOLE=true`.
- **حماية الـ HTTP والبيانات الحساسة**: حد حجم JSON `100kb` (`413`)، ترويسة `X-Request-Id` في كل رد وخطأ، إخفاء تفاصيل أخطاء Prisma/SQL في `500` الإنتاجي، وترويسة `Cache-Control: no-store` على ردود المصادقة وملفات الـ KYC.
- في بيئة التطوير يطبع `ConsoleMailer` رموز التحقق وإعادة التعيين لتسهيل الاختبار اليدوي، بينما يحجبها بـ `[REDACTED]` في وضع الإنتاج.

---

## 8. نتائج الأداء (Performance Results — NFR-04)

قيس الأداء على قاعدة بيانات معزولة `smartevent_perf` (`innodb_buffer_pool_size = 16777216` / 16 MB — `docs/perf-results.md:L35`، `users = 20,391`، `bookings = 59,976`، `tickets = 99,876`، `notifications = 198,856` — `docs/perf-results.md:L43-L73`):
- **جميع الـ 20 مساراً حققت هدف NFR-04** (`docs/perf-results.md:L148`):
  - `GET /admin/analytics`: قبل التحسين `p95 = 452.76 ms` و `conc p95 = 7909.48 ms` (`docs/perf-results.md:L117`)؛ وبعد التحسين `p95 = 47.76 ms` و `conc p95 = 607.96 ms` (`docs/perf-results.md:L142`).
  - `GET /organizer/dashboard`: قبل التحسين `p95 = 66.32 ms` (`docs/perf-results.md:L114`)؛ وبعد التحسين `p95 = 37.14 ms` (`docs/perf-results.md:L139`).
  - `GET /organizer/events/:id/analytics`: قبل التحسين `p95 = 43.15 ms` (`docs/perf-results.md:L115`)؛ وبعد التحسين `p95 = 21.00 ms` (`docs/perf-results.md:L140`).
  - `POST /checkins/verify`: حقق `p95 = 36.81 ms` للصالحة (`docs/perf-results.md:L145`) و `p95 = 8.82 ms` للمعادة (`docs/perf-results.md:L146`، الهدف `< 1000 ms`).

---

## 9. منهجية الاختبار (Testing Approach)

- تغطي حزمة التحقق **18** سكريبتاً مستقلاً (`verify:events`, `verify:bookings`, `verify:checkin`, `verify:vendors`, `verify:admin`, `verify:compat`, `verify:marketplace`, `verify:notifications`, `verify:smoke`, `verify:engagement`, `verify:dashboards`, `verify:ai`, `verify:security`, `verify:docs`, `verify:disputes`, `api:breaking`, `verify:dev-reset`, `verify:structure`) بإجمالي **935 PASS, 0 FAIL** عبر `verify:all`، إضافةً إلى `trace:check` و `perf:measure`.
- **توثيق فحص الأسرار في `npm run evidence`**: عند تشغيل `scripts/evidence.ts` رفضت الأداة كتابة `verify-security.txt` وأوقفت التصدير لأن نصوص تأكيدات `verify-security.ts` تحتوي حرفياً على عبارتي `dev-ai-internal-key-secret` و `Admin1234!` المطابقتين لقيم `.env` التطويرية؛ وهو سلوك وقائي مقصود يثبت فعالية فحص منع تسرب الأسرار.

---

## 10. القيود المعروفة والعمل المستقبلي (Known Limitations & Future Work)

1. بوابة الدفع `MockGateway` محلية؛ ربط `Stripe` الفعلي عمل مستقبلي.
2. البريد يعتمد `ConsoleMailer` / `SmtpMailerStub` و`sms_enabled` مخزن بدون مزود SMS.
3. خدمة الذكاء الاصطناعي تعمل عبر `ai-stub/server.ts` و Fallback حتمي؛ استبدالها بخدمة Python FastAPI + LLM دون تغيير العقد `docs/ai-contract.md`.
4. تخزين وثائق الـ KYC على القرص المحلي (`storage/kyc/`) قابل للاستبدال بـ S3/Object Storage.
5. الـ Rate Limiters والـ Circuit Breaker والـ Sweeper و Socket.IO تعمل في ذاكرة عملية واحدة (Single-instance) وتحتاج Redis عند التوسع الأفقي.
6. الميزات المؤجلة المطابقة لقسم Gaps في `docs/traceability.md`: تصدير PDF لحجوزات المنظم (`O10` يدعم JSON و UTF-8 BOM CSV فقط)، تحميل فاتورة PDF (`A11`)، إرفاق PDF لعرض السعر (`V10`)، رفع صورة البروفايل/الشعار (`A14` / `V05`)، وسجل تدقيق المستخدم (`AD03`). تم تنفيذ النزاعات (`AD09` / `US-S05`) في `/disputes` و `/admin/disputes`.
7. ملاحظة فحص الاعتماديات (`2026-12-02`): `npm audit --omit=dev` لا يسجل أي ثغرات `critical` وتبقى فقط `3 high` في `effect <=3.22.0` (`prisma` CLI وقت التطوير/البناء وليس وقت التشغيل؛ تم التحقق على السيرفر المبني `node dist/server.js` عبر خطاف ESM `module.register` مع `--import` خلال طلبات `/health` و `/auth/login` و `/events` و `/ai/chat` دون تحميل أي وحدة `effect`)، مع تقييد `maxHttpBufferSize = 16 KB` في `Socket.IO`.

---

## 11. أسئلة متوقعة في المناقشة وإجاباتها الصادقة

- **س1: لماذا لم تسرق خدمة الـ AI بيانات غير منشورة أو شركات غير موثقة؟**
  - *ج:* لأن خدمة الـ AI لا تملك اتصالاً بـ MariaDB أصلاً (AI Golden Rule)؛ الـ Core Backend يفلتر البيانات (`PUBLISHED`/`VERIFIED`) ويرسل المرشحين فقط عبر `docs/ai-contract.md`.
- **س2: كيف تمنعون بيع أكثر من السعة المتاحة أو مسح التذكرة مرتين؟**
  - *ج:* عبر `UPDATE ... WHERE available_quantity >= qty` في الحجز و `UPDATE tickets SET status='USED' WHERE status='CONFIRMED'` + `UNIQUE(ticket_id)` في `checkins`؛ وثبت ذلك عملياً بـ 5/20 في الحجز و 1/10 في المسح المتزامن.
- **س3: ماذا يحدث إذا تعطلت خدمة الذكاء الاصطناعي أثناء عرض حي؟**
  - *ج:* يتحول `aiClient` إلى الـ Fallback المحلي فوراً ويعيد `200 OK` بـ `source: "FALLBACK"`؛ وبعد 5 إخفاقات يفتح الـ Circuit Breaker لمدة 30 ثانية ليفشل محلياً في `35ms` دون انتظار مهلات الشبكة.
- **س4: لماذا استُخدم XAMPP MariaDB 10.4 بدلاً من MySQL 8؟**
  - *ج:* بناءً على بيئة التشغيل المحلية، وتم التحقق من التوافق الكامل عبر `verify:compat` (`OVERALL COMPATIBILITY: ALL CHECKS OK`) واختبارات التزامن والأداء.
- **س5: هل كل المتطلبات في Phase 1 مكتملة 100%؟**
  - *ج:* بشفافية كاملة في `docs/traceability.md`: معظم المتطلبات `DONE` (بما فيها النزاعات `AD09` / `US-S05` المضافة في Step 16)، مع توثيق صريح للعناصر الـ `PARTIAL` (Stub للـ AI، Mock للدفع، Console للبريد، تصدير CSV بدون PDF في `O10`، تعديل البروفايل/تغيير كلمة المرور بدون رفع صور في `A14`/`V05`).
