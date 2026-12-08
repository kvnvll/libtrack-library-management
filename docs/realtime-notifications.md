# LibTrack real-time notification release

The existing borrower and librarian workspaces now have a notification bell, recent items, unread counts, popups, and an inbox with search, filters, read actions, archives and preferences. Librarians can preview, publish and archive announcements for borrowers, librarians, or both.

| Recipient | Triggers |
| --- | --- |
| Borrower | Request submitted, approved, rejected or cancelled, copy issued or returned, new catalog title, requested title back in stock, due or overdue reminder, borrower access change or loan policy update, and announcements for their audience. |
| Librarian | New borrower registration, request submission and borrower cancellation, low or unavailable stock, blocked fulfillment, overdue loans, final reminder email failure, and announcements for their audience. |

Circulation operations persist their notifications with their business changes. The authenticated SSE endpoint sends unread counts and change counters at most once per 2.5-second database check. The browser loads scoped rows through JSON and falls back to a 15-second state check while disconnected. PostgreSQL retains entries across reconnects and restarts. An older preview without these endpoints can still show its existing reminders.

The migration adds `library_announcements`, `notification_preferences` and `notification_archives`. It extends the existing activity table to associate messages with an announcement or a linked record, and adds a deduplication index. Existing loan reminders and read receipts carry forward. The [README endpoint table](../README.md#7-restful-api-endpoint-documentation) describes the inbox, state, stream, preference, bulk read, announcement and borrower cancellation routes.

| Area | Changed files |
| --- | --- |
| UI | `public/js/app.js`, `public/css/premium.css` |
| Server and persistence | `src/app.js`, `src/server.js`, `src/routes/api.js`, `src/db/schema.sql`, `src/services/activity-notifications.js`, `src/services/circulation.js`, `src/services/notifications.js` |
| Preview and verification | `scripts/preview.mjs`, `scripts/verify-realtime-browser.mjs`, `test/revisions.test.js` |
| Documentation | `README.md`, `docs/architecture.html`, this release report and the evidence below |

All 12 tests passed with a temporary native PostgreSQL instance. The default run passed 11 tests, with zero failures and one optional native PostgreSQL test skipped. Email responses in the suite were mocked. [Native runner output](realtime-native-test-results.txt) · [Default runner output](realtime-test-results.txt)

Chrome used separate sessions for borrowers and librarians. It verified live request, approval, rejection, issuance, return, new-book and overdue popups, unread counts, persistence after refreshing the borrower inbox, offline recovery when reopening the page, and a phone-width inbox in both themes. The overdue case adjusts an active fixture loan before invoking the reminder job. Automatic SSE reconnection was exercised by the Node suite. [Chrome runner output](realtime-browser-results.txt) · [Librarian popup](screenshots/realtime-librarian-toast.png) · [Borrower popup](screenshots/realtime-student-approval.png) · [Phone inbox](screenshots/realtime-inbox-mobile-dark.png)

Apply migrations and restart Express when updating an existing PostgreSQL deployment. Test SSE forwarding and reconnection through the host proxy. The polling fallback can recover from an interrupted connection. Hosted streaming capacity, remote scheduler behavior and real email delivery still need verification. The app has no distinct pickup-ready or due-date-change operation. Approaching due dates notify borrowers, and overdue loans notify staff. A staff-only advance alert threshold has yet to be defined. The local preview launched on port 3002 uses separate seeded demo data. GitHub publication and deployment await authorization.
