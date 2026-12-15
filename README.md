# LibTrack — Library Borrowing and Overdue Notification System

CS-12 · ELEC3 · A circulation workspace for campus librarians and borrowers.

**Live URL:** [LibTrack on Render](https://libtrack-library-management.onrender.com). The local preview runs at http://localhost:3000.

## 2. Problem statement, objectives and intended users

Manual circulation makes copy availability, due dates and overdue follow-up difficult to reconcile. LibTrack tracks one lifecycle from borrower request through staff review, issuance and return. Librarians maintain inventory and review reports. Borrowers browse titles, request available books and see their own activity.

## 3. Features with screenshots

Late fines use **Manila calendar days overdue × the rate saved when the loan was issued**. The initial policy is enabled at **₱5.00 per day**. Librarians can switch it off for new loans or set a daily rate from ₱0.00 to ₱10,000.00. Existing loans without a saved rate are grandfathered at zero. Returns store the final overdue days and exact amount in centavos. A loan returned by its due date has a zero fine.

- **Librarian:** Dashboard totals, fine-bearing overdue count, loan balances, borrower details, CSV, and a current fine quote before confirming a return.
- **Student:** Own current and final fines, the applicable rate on each loan, and the current policy for new loans. The existing inbox reports the fine as of the overdue reminder, then records the final amount at return.
- **Reports:** The staff-only export writes a CSV with daily, current, and final fine amounts to a private temporary directory using asynchronous Node file I/O and removes it after the download.

- Borrower-only public registration and role-specific dashboards with shortcuts and the earliest upcoming or overdue loans.
- Live catalog search, category and availability filters, Open Library metadata lookup, manual entry and inventory editing. Librarians can archive and restore the same catalog record.
- Request and loan status filters, result counts, and reader-friendly Manila dates.
- Staff approval, rejection, cancellation, issuance and return. Approval leaves stock available until issuance. The issuance transaction checks and decrements inventory atomically.
- Manila-calendar due dates, in-app reminders, optional Resend and configurable loan length and limit.
- Borrower access controls, profiles and CSV circulation reports.
- A shared notification center with personal circulation updates, staff alerts, library announcements, unread badges, and optional live popups. Each reader can mark or archive notices independently.
- Grouped multi-title borrowing requests with pickup-date selection, optional custom return dates, librarian holiday closures and weekly operating days.
- PayMongo hosted GCash checkout for outstanding fines, signed webhook verification, idempotent settlement, payment history and printable receipts. Payment creation is disabled until server-side PayMongo credentials are configured.

### GCash sandbox setup

The Payments page provides a **Preview GCash demo** with sample checkout and confirmation screens, including on hosted deployments. It is separate from the real payment button and does not contact PayMongo, create a payment or receipt, or change any fine balance. On `localhost`, the primary checkout button also opens the demo.

Set `PAYMONGO_SECRET_KEY` to a PayMongo **test secret key** and `PAYMONGO_WEBHOOK_SECRET` to the signing secret for a test-mode webhook. In PayMongo Developers → Webhooks, point an endpoint at `https://<your-public-host>/api/payments/webhook` and subscribe to `checkout_session.payment.paid`. Keep both values in the host's secret environment settings; never put them in browser code. The app requests GCash-only hosted checkout, allocates the server-calculated amount against outstanding fines, and marks an allocation paid only after a signed webhook or server-side session refresh confirms a paid provider transaction with matching currency and amount. The return URL alone never settles a fine. Payment attempts are refreshed against the Checkout Session; active checkouts can be retried or explicitly cancelled. Receipts can be viewed and downloaded at `/api/payments/:id/receipt` after verification.

The sandbox flow must be exercised with PayMongo's current test-mode payment instructions and a reachable webhook URL. This workspace cannot confirm merchant eligibility, GCash activation, or an actual PayMongo transaction because it has no provider credentials or public webhook endpoint. A production secret key and live webhook secret are required before accepting live payments.

Requests may contain `book_ids` (up to 20) plus `pickup_on` and optional `expected_return_on`; the legacy `book_id` request remains supported. Pickup dates must be future open days and cannot fall on a configured closure. An approved custom return date is used at issuance; otherwise the policy duration (seven days by default) is counted from actual issuance. Calendar closures and operating days are managed by librarians in Calendar.

![Librarian dashboard at desktop size](docs/screenshots/premium-dashboard-desktop.png)

[Phone dashboard](docs/screenshots/premium-dashboard-mobile.png) · [Borrowing requests](docs/screenshots/premium-request-desktop.png)

[Sign-in](docs/screenshots/premium-login-desktop.png) · [Phone sign-in](docs/screenshots/premium-login-mobile.png) · [Student workspace](docs/screenshots/premium-student-desktop.png) · [Phone student workspace](docs/screenshots/premium-student-mobile.png) · [Dark theme](docs/screenshots/premium-student-dark.png) · [Catalog](docs/screenshots/premium-catalog-desktop.png)

[Live librarian request popup](docs/screenshots/realtime-librarian-toast.png) · [Live borrower approval popup](docs/screenshots/realtime-student-approval.png) · [Phone notification inbox](docs/screenshots/realtime-inbox-mobile-dark.png)

Implemented the librarian dashboard with six key inventory and circulation statistics, weekly borrowing and return summaries, popular book listings, and recent activities. Added borrower features for viewing personal due dates, accessing borrowing history, and browsing featured available books. Enhanced the catalog with sorting, pagination, book detail dialogs, keyboard-accessible confirmations, and fallback cover images.

## 4. Technology stack

Node.js 22 LTS or newer, ES modules, Express 5, PostgreSQL via pg, Zod, Helmet, express-rate-limit, native HTML/CSS/JavaScript, built-in fetch and node:test. Tests use PGlite to execute PostgreSQL SQL locally. Render and Supabase are the proposed free-tier hosts.

The refreshed interface uses native dialogs, CSS-based charts and transitions, and the browser reduced-motion preference. Inter and Playfair Display are served locally with their [Inter license](public/assets/inter-OFL.txt) and [Playfair Display license](public/assets/playfair-OFL.txt). The local WebP sign-in photo is by Priscilla Du Preez and is used under the Unsplash License. [Photo source](https://unsplash.com/photos/shallow-focus-photography-of-bookshelfs-ggeZ9oyI-PE) · [Unsplash License](https://unsplash.com/license)

Dashboard charts and rankings derive from authenticated loan records. The seven-day window uses Philippine time. Recent catalog additions use insertion order. Catalog entries with an Open Library cover ID display the proxied cover when available and fall back to initials on missing images or upstream errors.

## 5. System architecture

[Architecture source](docs/architecture.html) · local route [architecture](http://localhost:3000/architecture).

```mermaid
flowchart LR
  B[Borrower browser] <-->|JSON and server-sent events| E[Express]
  L[Librarian browser] <-->|JSON and server-sent events| E
  E -->|Parameterized SQL| P[(PostgreSQL)]
  E -->|ISBN metadata| O[Open Library]
  E -->|Optional reminder email| R[Resend]
  E <-->|Hosted GCash checkout and signed webhook| M[PayMongo]
  G[Scheduled GitHub workflow] -->|Authorized HTTPS| E
```

## 6. Course topics map

| Topic | Working code |
| --- | --- |
| Variables, types, operators, conditions, arrays and objects | `public/js/app.js` — dashboard metrics and role views |
| Conditional workflows and transactions | `src/services/circulation.js` — `reviewRequest` enforces valid status transitions and `issueBook` updates stock inside a transaction |
| Loops and methods | `src/services/notifications.js` — delivery loop; `public/js/app.js` — table renderers |
| Functions, arrow functions and callbacks | `public/js/app.js` — form handlers, map callbacks |
| Node callback API and built-in fs/path | `src/app.js` — architecture route uses `readFile(path, callback)` and `join` |
| Sync vs async and blocking vs non-blocking | `src/routes/api.js` — formats the CSV, awaits `mkdtemp`, `writeFile` and `rm` from `node:fs/promises`, and uses `node:path` to assemble the temporary file name |
| Promise chain and async/await | `src/services/notifications.js` — `reminderRunner` chains then/catch/finally; `deliver` awaits SQL and fetch |
| Streaming HTTP and browser events | `src/routes/api.js` writes authenticated SSE frames. `public/js/app.js` handles EventSource events and polling fallback. |
| Throw and try/catch/finally | `src/db/index.js` — rollback, propagate and release; `src/utils/errors.js` — 404 |
| ES modules and CommonJS awareness | `src/db/index.js` uses ES module syntax and Node's default-import interoperability with the pg package. In CommonJS the equivalent package load is `require('pg')`. |
| npm dependencies and devDependencies | `package.json` — runtime Express/pg and development PGlite |
| HTTP methods, REST, JSON | `src/routes/api.js` — resource handlers for GET, POST, PUT, PATCH and DELETE |
| Built-in, custom, third-party, error middleware | `src/app.js` — express.json, origin check, Helmet/rate limit and JSON error handler |
| Git and GitHub collaboration | [Team workflow](docs/collaboration.md) and scheduled workflow source; group contributions remain pending |

## 7. RESTful API endpoint documentation

All paths below start with `/api`. Protected routes use the session cookie. Browser mutations require an Origin matching APP_ORIGIN and a JSON content type for POST, PUT and PATCH. Responses below are abbreviated. Errors use `{"error":"Record not found."}` with 400 for invalid input, 401 for missing authentication, 403 for role/origin checks, 404 for missing records, 409 for conflicts, and 429 for rate limits.

| Method | Path | Purpose | Body | Sample response | Role |
| --- | --- | --- | --- | --- | --- |
| POST | /auth/register | Register borrower | `{"name":"Student","email":"student@example.invalid","password":"example long password"}` | 201 `{"id":41,"role":"borrower"}` | Public |
| POST | /auth/login | Start session | `{"email":"student@example.invalid","password":"example long password"}` | 200 `{"id":41,"role":"borrower"}` | Public |
| POST | /auth/logout | End session | `{}` | 204 | Signed in |
| PUT | /users/me/password | Change the signed-in account password | `{"current_password":"<current password>","new_password":"<new password>"}` | 204. The new password must have 12 to 128 characters. | Signed in |
| GET | /users/me | Current profile | — | 200 `{"id":41,"name":"Student"}` | Signed in |
| PUT | /users/me | Change display name or sign-in email | `{"name":"Jamie Student"}` or `{"email":"jamie@example.com","current_password":"<current password>"}` | 200 updated profile. Email conflicts return 409. | Signed in. Email changes require the current password. |
| GET | /users | Borrower accounts | — | 200 `[{"id":41,"enabled":true}]` | Librarian |
| PATCH | /users/:id | Update borrower access | `{"enabled":false}` | 200 `{"id":41,"enabled":false}` | Librarian |
| GET | /categories | Categories | — | 200 `[{"id":1,"name":"Literature"}]` | Signed in |
| POST | /categories | Create category | `{"name":"Drama"}` | 201 `{"id":21,"name":"Drama"}` | Librarian |
| PUT | /categories/:id | Rename category | `{"name":"Theatre"}` | 200 `{"id":21,"name":"Theatre"}` | Librarian |
| DELETE | /categories/:id | Delete unused category | — | 204 | Librarian |
| GET | /books?q=title | Search catalog | — | 200 `[{"id":1,"available":4}]` | Signed in |
| GET | /books/archived | List archived titles | — | 200 `[{"id":21,"archived":true}]` | Librarian |
| GET | /books/:id | Read one title | — | 200 `{"id":1,"title":"Example"}` | Signed in |
| POST | /books | Create book | Book object below | 201 `{"id":21,"available":2}` | Librarian |
| PUT | /books/:id | Update book | Book object below | 200 `{"id":21,"total":2}` | Librarian |
| DELETE | /books/:id | Archive title | — | 204 | Librarian |
| PATCH | /books/:id/restore | Restore archived title | `{}` | 200 `{"id":21,"archived":false}` | Librarian |
| GET | /external/books/:isbn | Look up metadata | — | 200 `{"title":"Example","cover_id":123}` | Librarian |
| GET | /external/covers/:id | Retrieve a catalog cover | — | 200 image | Signed in |
| GET | /borrowing-requests | List requests | — | 200 `[{"id":1,"status":"pending"}]` | Signed in, scoped |
| POST | /borrowing-requests | Request a book | `{"book_id":21}` | 201 `{"id":25,"status":"pending"}` | Borrower |
| POST | /borrowing-requests | Submit a grouped request with optional schedule | `{"book_ids":[21,22],"pickup_on":"2026-12-16","expected_return_on":"2026-12-22"}` | 201 group ID and request records | Borrower |
| POST | /borrowing-requests/:id/reschedule | Change a pending or approved pickup schedule | `{"pickup_on":"2026-12-17","expected_return_on":null}` | 200 updated request | Borrower, scoped |
| GET | /calendar | Read closures and operating days | — | 200 calendar data | Signed in |
| POST · DELETE | /calendar/closures | Add or remove a closure | POST accepts `closed_on`, `name`, `kind` | 201 or 204 | Librarian |
| PUT | /calendar/operating-days | Set weekly opening days | `{"days":[{"weekday":0,"is_open":false}]}` (all seven days required) | 200 saved days | Librarian |
| PATCH | /borrowing-requests/:id | Approve or reject pending requests, or cancel approved requests | `{"status":"approved"}`, `{"status":"rejected"}`, or `{"status":"cancelled"}` | 200 `{"id":25,"status":"cancelled"}` | Librarian |
| POST | /borrowing-requests/:id/cancel | Cancel own pending or approved request | `{}` | 200 cancelled request | Borrower |
| GET | /borrowing-transactions | List loans and history | — | 200 `[{"id":1,"status":"returned"}]` | Signed in, scoped |
| POST | /borrowing-transactions | Issue approved book | `{"request_id":25}` | 201 `{"id":21,"due_on":"2026-12-13"}` | Librarian |
| GET | /returns/{id}/preview | Get a fresh fine quote for an open loan | — | 200 loan with `fine_centavos` | Librarian |
| GET | /users/{id}/loans | Borrower loan and fine details | — | 200 scoped loan rows | Librarian |
| POST | /returns | Record return | `{"transaction_id":21,"expected_fine_centavos":"1500"}` | 201 `{"id":21,"returned_on":"2026-12-07"}` | Librarian |
| POST | /payments/gcash | Create or reuse a checkout for server-calculated unpaid fines | `{}` | 201 checkout URL and payment ID | Borrower |
| GET | /payments | List scoped payments | — | 200 payment records | Signed in, borrowers scoped |
| GET | /payments/:id/refresh | Refresh a pending payment from PayMongo | — | 200 verified local status | Signed in, scoped |
| POST | /payments/:id/cancel | Expire a pending provider checkout | `{}` | 200 expired or latest verified status | Signed in, scoped |
| GET | /payments/:id/receipt | View/print verified receipt | — | 200 HTML receipt | Signed in, scoped |
| POST | /payments/webhook | Receive signed PayMongo event | Provider webhook payload | 200 acknowledged event | PayMongo signature |
| GET | /notifications | List notices | — | 200 `[{"id":1,"kind":"overdue"}]` | Signed in, scoped |
| GET | /notifications/activity | List role announcements and personal activity | — | 200 `[{"id":1,"kind":"new_book","read_at":null}]` | Signed in, scoped |
| GET | /notifications/unread | Count unread activity and personal reminders | — | 200 `{"count":2}` | Signed in, scoped |
| GET | /notifications/state | Fetch unread and change counters | — | 200 inbox snapshot | Signed in, scoped |
| GET | /notifications/inbox | List notices with optional status, category, search, limit and offset | — | 200 array of inbox items | Signed in, scoped |
| GET | /notifications/stream | Receive inbox state changes over SSE | — | 200 `text/event-stream` | Signed in, scoped |
| GET · PUT | /notifications/preferences | Read or save notification preferences | PUT accepts boolean `popups`, `new_books`, `availability`, `announcements`, `sound`, and `email` | 200 preferences | Signed in |
| PATCH | /notifications/inbox/:source/:id | Read or archive an activity or reminder | `{"action":"read"}` or `{"action":"archive"}` | 200 updated receipt | Signed in, scoped |
| POST | /notifications/read-all | Mark visible inbox notices read | `{}` | 204 | Signed in, scoped |
| GET · POST | /announcements | List or publish announcements | POST accepts `title`, `message`, `audience` | 200 list or 201 announcement | Librarian |
| PATCH | /announcements/:id | Archive an announcement | `{"archived":true}` | 200 archived announcement | Librarian |
| PATCH | /notifications/activity/:id | Mark a visible activity notification read | `{"read":true}` | 200 `{"id":1,"read_at":"2026-12-08T00:00:00Z"}` | Signed in, scoped |
| PATCH | /notifications/:id | Mark own notice read | `{"read":true}` | 200 `{"id":1,"read_at":"2026-12-06T00:00:00Z"}` | Borrower |
| POST | /notifications/runs | Generate reminders | `{}` | 200 `{"created":1,"accepted":0}` | Librarian |
| POST | /reminder-runs | Trigger scheduled job | — | 200 `{"created":1,"accepted":0}` | Scheduler bearer secret |
| GET | /policy | Read loan limits | — | 200 `{"loan_days":7,"max_loans":3}` | Signed in |
| PUT | /policy | Set loan limits | `{"loan_days":7,"max_loans":3}` | 200 `{"loan_days":7,"max_loans":3}` | Librarian |
| GET | /reports/circulation | Read loan report | — | 200 `[{"id":1,"status":"borrowed"}]` | Librarian |
| GET | /reports/payments?format=csv | Download payment transactions | — | 200 CSV attachment | Librarian |
| GET | /reports/circulation?format=csv | Download CSV | — | 200 CSV attachment | Librarian |
| GET | /dashboard | Read workspace totals | — | 200 `{"titles":20,"active":13,"overdue":7}` | Signed in, scoped |

Book object: `{"title":"Example","author":"Sample Author","category_id":1,"total":2,"isbn":null,"publisher":"","cover_id":null}`.

The [Postman collection](docs/libtrack.postman_collection.json) uses local variables for the base URL, demo password, and scheduler secret. Run it against a seeded QA environment because it creates and archives a fixture title. [Actual Newman output](docs/rest-client-results.txt) records 15 requests and 19 assertions with zero failures.

## 8. External API integrations

| API | Use | Credentials |
| --- | --- | --- |
| [Open Library Books API](https://openlibrary.org/dev/docs/api/books) and [usage guide](https://openlibrary.org/developers/api) | Backend metadata lookup and catalog cover proxy | None |
| [Resend Email API](https://resend.com/docs/api-reference/emails/send-email) | Optional due-soon and overdue email | API key and authorized sender |

ISBN and cover requests time out after eight seconds. Metadata uses a bounded one-hour cache. Manual entry is available on upstream failure or no match. Resend attempts have a five-second timeout. Provider acceptance is recorded as `accepted`. User receipt requires separate delivery confirmation. A missing email configuration is displayed as `unconfigured`, while in-app reminders persist.

Browser verification imported George Orwell's *1984* (ISBN 9780451524935) through LibTrack, saved the book, and displayed its cover from the app's proxy. An earlier ISBN lookup returned the temporary-unavailable message, and the simulated timeout exercise verified that manual entry can still save. [Metadata import](docs/screenshots/open-library-import.png) · [Catalog cover](docs/screenshots/open-library-cover.png)

During the premium UI verification, live ISBN metadata requests returned temporary errors. The browser confirmed manual entry after a simulated timeout, and the previously verified edition of *1984* loaded its real cover through the redesigned catalog. [Refreshed catalog cover evidence](docs/screenshots/premium-open-library-cover.png)

### Local PayMongo sandbox run

1. Start with a non-production database and run `npm run migrate`, then set `PAYMONGO_SECRET_KEY=sk_test_...` in `.env` and restart LibTrack.
2. Expose the local port through an HTTPS tunnel and register `https://<tunnel-host>/api/payments/webhook` in PayMongo Developers → Webhooks. Subscribe to `checkout_session.payment.paid`; set the endpoint's signing secret as `PAYMONGO_WEBHOOK_SECRET` and restart again.
3. Sign in as a seeded borrower with an overdue loan, open **Payments**, and start GCash checkout. PayMongo redirects back to LibTrack, but only a valid signed webhook or server-side provider refresh changes a payment to Paid.
4. Check **Payments** for status/reference; use **Refresh status** to query PayMongo while a checkout is pending. Open **View / print receipt** after it is verified.
5. Use PayMongo's test-mode checkout instructions to exercise success and failure. To check signature rejection, replay a webhook with a changed body or signature. Automated tests cover local provider responses, invalid amounts, duplicate delivery, failed checkout, pending status, expiration, and single settlement.

Never use a live key or real borrower fines for sandbox checks. GCash sandbox availability depends on the PayMongo test account and enabled payment methods.

### Deploying to Render

1. Back up the Supabase database and apply the additive migration to the intended database with `npm run migrate` using that database's secure `DATABASE_URL` and TLS settings.
2. Deploy the code to Render only after confirming the migration succeeded. Keep `DATABASE_URL`, `PAYMONGO_SECRET_KEY`, and `PAYMONGO_WEBHOOK_SECRET` in Render's private environment settings. Set production PayMongo live credentials only after merchant and GCash eligibility are confirmed.
3. Register `https://<your-render-host>/api/payments/webhook` in the matching PayMongo mode and subscribe to the paid and failed Checkout Session events. Configure `APP_ORIGIN` if using a custom domain.
4. Verify `/health`, borrower and librarian sign-in, scheduled requests, and a sandbox payment before enabling live payment credentials. Do not deploy or migrate production automatically as part of this change.

## 9. Installation and run commands

```powershell
Copy-Item .env.example .env
npm install
# Set DATABASE_URL, APP_ORIGIN and DEMO_PASSWORD in .env.
npm run migrate
npm run seed
npm start
# In a separate development session, stop the first server before using the same port.
npm run dev
npm test
```

In **Profile**, both roles can update their display name and sign-in email. Email changes require the current password, take effect at the next sign-in, and end other sessions. Use an inbox you control if you want to receive library reminders there. Email ownership is not verified by this form.

Both roles can also change their password under **Profile → Password**. Enter the current password, then enter the new password twice. The current session stays signed in and other sessions end.

The demo password applies when a database is first seeded. Setting a new `DEMO_PASSWORD` does not change existing accounts. Check that the browser is on the port for the database you intend to use.

On Windows, double-click `Run-LibTrack.cmd` to start the local preview. From PowerShell, run `node scripts/preview.mjs` or `npm.cmd start`. Development startup uses the preview automatically when DATABASE_URL is blank. With dependencies installed, the launcher can start without contacting npm. The preview uses embedded PostgreSQL in the ignored `.preview-db/` folder, seeds once, and disables email delivery. Log in with the same demo account names and the DEMO_PASSWORD from your local `.env`.

## 10. Environment variables

| Variable | Purpose |
| --- | --- |
| PORT | Listen port, default 3000 |
| DATABASE_URL | PostgreSQL connection string. Use TLS with hosted databases. |
| APP_ORIGIN | Exact browser origin. Use HTTPS in production and omit trailing slash. |
| NODE_ENV | Development or production. Production enables Secure cookies and Render proxy support. |
| REMINDER_SECRET | Random secret shared with the optional scheduled job |
| PAYMONGO_SECRET_KEY | Optional PayMongo secret key (`sk_test_...` for sandbox; keep server-side) |
| PAYMONGO_WEBHOOK_SECRET | Optional signing secret for the PayMongo webhook endpoint |
| RESEND_API_KEY | Optional Resend server key |
| MAIL_FROM | Verified Resend sender |
| OPEN_LIBRARY_CONTACT | Contact email for identification during regular Open Library use. Optional for low-volume lookup. |
| DEMO_PASSWORD | Private 12–128 character seed password. Share with authorized demonstration users only. |

## 11. Database setup, ERD, sample data and test accounts

`policies` stores `fine_enabled` and `daily_fine_centavos`. Each `borrowing_transactions` record stores its own rate plus nullable `final_overdue_days` and `final_fine_centavos`. The additive migration preserves prior users, catalog, circulation and notifications. Existing returned loans retain their historic dates and are finalized at the grandfathered zero rate.

The same additive schema migration creates `fine_payments`, `fine_payment_allocations`, webhook event idempotency records, `library_closures`, `library_operating_days`, and request group records. Apply `npm run migrate` before deploying new application code. No production database was migrated by this change.

Apply `npm run migrate` before startup. Seed data is inserted in one transaction with a marker that makes reruns safe. Use a demo database with fictional identities. A successful seed creates the following records in a fresh database.

| Table | Records |
| --- | ---: |
| Users | 40 (20 librarians and 20 borrowers) |
| Categories | 20 |
| Books | 20 |
| Borrowing requests | 23 |
| Borrowing transactions | 20 |
| Notifications | 20 |
| Audit logs | 21 |
| Policies | 1 singleton |
| Sessions | Created on sign-in |

Demo logins are `librarian01@libtrack.invalid` and `student01@libtrack.invalid` through `librarian20@libtrack.invalid` and `student20@libtrack.invalid`. Use the value supplied privately as DEMO_PASSWORD when running the seed. Passwords are salted and hashed with scrypt. Librarians are provisioned through authorized database administration or demo seeding.

```mermaid
erDiagram
  USERS ||--o{ SESSIONS : owns
  USERS ||--o{ BORROWING_REQUESTS : submits
  USERS ||--o{ AUDIT_LOGS : performs
  CATEGORIES ||--o{ BOOKS : groups
  BOOKS ||--o{ BORROWING_REQUESTS : requested_for
  BORROWING_REQUESTS ||--o| BORROWING_TRANSACTIONS : issues
  BORROWING_TRANSACTIONS ||--o{ NOTIFICATIONS : generates
  USERS ||--o{ ACTIVITY_NOTIFICATIONS : receives
  USERS ||--o{ ACTIVITY_NOTIFICATION_READS : tracks
  ACTIVITY_NOTIFICATIONS ||--o{ ACTIVITY_NOTIFICATION_READS : records
  USERS ||--o{ LIBRARY_ANNOUNCEMENTS : authors
  LIBRARY_ANNOUNCEMENTS ||--o{ ACTIVITY_NOTIFICATIONS : publishes
  USERS ||--o| NOTIFICATION_PREFERENCES : configures
  USERS ||--o{ NOTIFICATION_ARCHIVES : archives
  BOOKS {
    int id PK
    int category_id FK
    text isbn UK
    int total
    int available
    boolean archived
  }
  BORROWING_REQUESTS {
    int id PK
    int borrower_id FK
    int book_id FK
    text status
  }
  BORROWING_TRANSACTIONS {
    int id PK
    int request_id FK
    int daily_fine_centavos
    int final_overdue_days
    bigint final_fine_centavos
  }
  POLICIES {
    int id PK
    int loan_days
    int max_loans
    boolean fine_enabled
    int daily_fine_centavos
  }
```

See [schema.sql](src/db/schema.sql) for constraints and indexes. The schema can update the original request-status constraint in place. Copies are allocated at issuance. An approved request can be cancelled to close an unfulfillable request and allow a later request. Archived titles retain their ISBN, record ID, and circulation history. Restore the original title to use its ISBN again.

The migration enables row-level security on the application tables. The Express server connects through the database owner. On a dedicated Supabase deployment, disable the Data API and use a verified TLS connection from the server.

## 12. Automated testing and actual test results

The notification release passed all 12 Node tests with a temporary native PostgreSQL instance, including concurrent issuance. The default run passed 11 tests and skipped the optional native case. See the [native runner output](docs/realtime-native-test-results.txt), [default runner output](docs/realtime-test-results.txt) and [notification release notes](docs/realtime-notifications.md).
For the late-fine release, `npm test` recorded **13 passed, 0 failed, 1 skipped**. The skipped test requires a disposable native PostgreSQL URL. See the [suite output](docs/late-fine-test-results.txt) and [browser evidence](docs/late-fine-browser-results.md).

Run `npm test` for HTTP and role checks, catalog archive and restore, account disabling, policy limits, reminder recovery, concurrent requests, and upstream boundaries. The optional native PostgreSQL concurrency test uses `LIBTRACK_TEST_DATABASE_URL` and creates and drops a uniquely named schema in a disposable QA database. It is skipped if that variable is blank. The email tests use mocked provider responses.

The full local run passed **11 tests**, including the concurrent issuance check against a temporary PostgreSQL 18 instance. The native server also passed migration, seed, migration reapplication, seed rerun, and the app's health check.

The premium UI regression run also passed all **11 tests** with native PostgreSQL. Chrome exercised the principal actions for both roles, verified dialog dismissal and focus return, and checked workspace routes at 390, 820, and 1440 pixels. The browser also loaded the updated comparison and presentation.

A separate `npm test` run without the native database URL passed ten tests and skipped the native case. The baseline rerun reproduced its original two failures. For the complete requirement-by-requirement status, see the [compliance audit](docs/compliance.md).

- [Final audit test output](docs/test-results.txt)
- [UI regression runner output](docs/premium-test-results.txt)
- [Previous workflow regression output](docs/revised-test-results.txt)
- [Original prototype runner output](docs/baseline-test-results.txt)
- [Final audit test capture](docs/screenshots/final-audit-tests.png)
- [UI regression test capture](docs/screenshots/premium-test-results.png)
- [Original captured test output](docs/screenshots/test-results.png)

Run `node --test scripts/compare-baseline.mjs` to reproduce original prototype failures for duplicate borrowing and lost return history. The unavailable-copy behavior passes.

## 13. Deployment

1. After publication is authorized, connect a team GitHub repo to a free Render web service.
2. Create a Supabase PostgreSQL database. Use its TLS-compatible session pooler URL where IPv4 is required. Apply the schema and seed once with the local scripts pointed at the hosted database.
3. Set the production variables in Render. Use `npm ci` to build and `npm start` to launch. Set the health check to `/health`.
4. Set GitHub Actions variable `LIBTRACK_URL` and secret `REMINDER_SECRET`. The hourly HTTP job can wake the Render service. Startup and fifteen-minute checks catch up on open loans. The due-soon notice can recover on the due date. If service resumes later, the job generates an overdue notice. All boundaries use Asia/Manila calendar dates.
5. Verify registration, both roles, edit/delete, issuance/return, persistence, Open Library and the scheduler over HTTPS. Verify Resend delivery with a verified sender and an authorized inbox if configured.
6. Put the verified URL in this README, GitHub About and the approved group signup record.

Apply migrations before restarting an existing server for the notification release. Verify that the host forwards authenticated `text/event-stream` responses without buffering. The browser falls back to fetching a JSON snapshot every 15 seconds when the stream is unavailable.

Render documents 750 free instance hours per workspace per month, idle spin-down after 15 minutes, and ephemeral disk. Supabase lists a 500 MB free database and pauses free projects after a week of inactivity. Resend lists a 100-message daily free limit. [Render](https://render.com/docs/free) · [Supabase](https://supabase.com/pricing) · [Resend](https://resend.com/pricing)

The [final audit](docs/final-system-audit.md) records the actual local release checks, remaining hosted-verification steps, publication commands, and instructor compliance matrix.

Use a separate hosted demonstration database. Follow the [Supabase and Render setup](docs/production-deployment.md). Store the connection string and scheduler/email secrets in provider settings. Use verified TLS for hosted PostgreSQL. Apply the migration before deploying an upgrade. Keep `DEMO_PASSWORD` in the environment that runs the seed. Changing it later leaves existing seeded account passwords unchanged. The Render deployment passed the public database health check, both sign-ins, secure session cookies, and the librarian CSV download over HTTPS. The scheduled GitHub workflow and real email delivery still require live verification.

## 14. AI Slop vs. engineered comparison

Original prompt: “Create a basic library borrowing and overdue notification system with a dashboard, book management, borrowing and returning functionality.”

[Compare page](http://localhost:3000/compare) · [Original desktop](docs/screenshots/before-desktop.png) · [Original phone](docs/screenshots/before-mobile.png) · [Original borrowing](docs/screenshots/before-feature.png)

| Criterion | Original | Engineered |
| --- | --- | --- |
| Code structure | One HTML file and one circulation module | Separate UI, routes, services and SQL schema |
| Readability | Short functions and direct DOM updates | Named domain operations and database constraints |
| Validation | Name and available-copy checks | Role, request status, copy count, duplicate and loan-limit checks |
| Error handling | Inline checkout errors | Consistent JSON errors, status codes and UI feedback |
| Security | Shared in-memory page | Scrypt, cookie sessions, origin checks and role-scoped queries |
| Accessibility | Native controls and placeholder text | Visible labels, live feedback, keyboard focus and semantic tables |
| Responsiveness | Flexible desktop and phone layout | Responsive navigation, catalog and scrollable tables |
| Performance | In-memory operations | Indexed circulation queries and bounded lookup cache. Comparative timing was not measured. |
| Tests | Shared rules expose duplicate checkout and lost history | PostgreSQL-backed tests cover circulation rules, REST and mocked lookup |
| Documentation | Original runnable prototype | Setup, API contract, schema and deployment instructions |

## 15. AI usage disclosure

Codex generated the original private prototype from the short prompt, then assisted with implementation, documentation, tests and browser evidence. The documents skill was used to read the instructor guide. The presentation guidance informed the project-local defense material. The team must review and understand the code before presenting it.

Codex also assisted with the notification center, SSE and polling, schema changes, and the notification regression and browser runners.

## 16. Contributors

Group names, GitHub usernames, roles, and verified contribution links are pending. See [collaboration tasks](docs/collaboration.md), the [defense runbook](docs/defense.md), and the [browser presentation](docs/presentation.html).
