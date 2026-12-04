# SmartEvent Demo Accounts (`smartevent_demo`)

> **WARNING**: These credentials exist **ONLY** in the isolated local `smartevent_demo` database. Never use them in `smartevent` or production.

- **Demo Password (all accounts below)**: `Demo12345!`

| Role | User ID | Email | What to Show |
| :--- | ---: | :--- | :--- |
| ADMIN | 1 | `admin@smartevent.com` | Approve pending event (#8), review pending vendor KYC (#34), view `/admin/analytics`, send broadcast. |
| ORGANIZER | 2 | `demo.organizer1@demo.smartevent.local` | Owns Active Event (#10) for `demo:checkin`, Open RFQ (#1) for `demo:market`, Flagship Event (#1). |
| ORGANIZER | 3 | `demo.organizer2@demo.smartevent.local` | Owns Free Event (#3), Draft Event (#9), Cancelled Event (#12). |
| ATTENDEE | 29 | `sara.mansour@demo.smartevent.local` | Walkthrough attendee ("سارة منصور"): has confirmed ticket (#8) on Active Event, favorites, waiting list on Sold-Out Event (#4), AI chat history. |
| ATTENDEE | 4–28 | `demo.attendee01@demo.smartevent.local` .. `demo.attendee25@demo.smartevent.local` | 25 deterministic attendees used by `demo:concurrency` and event bookings. |
| VENDOR (VERIFIED) | 30 | `vendor.catering@demo.smartevent.local` | Catering vendor; has completed order (#2) + 5-star review + quotation on Open RFQ (#1). |
| VENDOR (VERIFIED) | 31 | `vendor.audio@demo.smartevent.local` | Audio & Lighting vendor; lowest-price quotation on Open RFQ (#1). |
| VENDOR (VERIFIED) | 32 | `vendor.security@demo.smartevent.local` | Security vendor; has `IN_PROGRESS` order (#1). |
| VENDOR (VERIFIED) | 33 | `vendor.photo@demo.smartevent.local` | Photography vendor in Alexandria. |
| VENDOR (PENDING) | 34 | `vendor.pending@demo.smartevent.local` | Pending KYC queue item for live admin KYC review. |
| VENDOR (REJECTED) | 35 | `vendor.rejected@demo.smartevent.local` | Rejected KYC example with rejection reason. |

## Key Demo Entity IDs
- **Active Event (for `demo:checkin`)**: `10`
- **Open RFQ (for `demo:market`)**: `1`
- **Pending Approval Event (for admin review)**: `8`
- **Sold-Out Event (with waiting list)**: `4`
- **Completed Event (with check-ins & reviews)**: `11`
- **Cancelled Event (with refunded bookings)**: `12`
