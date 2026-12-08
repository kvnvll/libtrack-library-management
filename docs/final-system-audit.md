# LibTrack final system audit

**Audit date** December 8, 2026, Asia/Manila

## 1. Overall status

**GitHub publication verdict: READY WITH MINOR LIMITATIONS.** The project is prepared for review and an authorized initial commit. The repository has no commits or remote, so contributor history and release approval remain open.

**Deployment status: prepared locally, deployment incomplete.** A clean copy, the packaged startup commands, native PostgreSQL migration and seed, and the Windows launcher passed local checks. Render, hosted Supabase, scheduler delivery, and HTTPS behavior behind the real hosting proxy require deployment credentials and authorized verification.

**Instructor compliance: partial.** The local application and submission materials exist. The deployed demo, team contribution evidence, defense, and complete per-function test matrix remain separate requirements.

## 2–4. Findings, corrections, and files modified

| Finding | Correction and files |
| --- | --- |
| SQL-created tables had no row-level security. A hosted database that exposes its public schema through the Supabase Data API could bypass Express access controls if provider roles had table grants. | Enabled RLS on all nine application tables in `src/db/schema.sql`, with no Data API access policies. The table owner continues to serve the backend. The native test asserts all nine flags in `test/native-postgres.test.js`. Disable the Data API on the dedicated Supabase project as well. [Supabase RLS guide](https://supabase.com/docs/guides/database/postgres/row-level-security) |
| An invalid stored password hash could throw during constant-time comparison and yield HTTP 500. | `src/services/auth.js` checks the stored encoding and runs a dummy scrypt comparison for missing or invalid hashes. `test/revisions.test.js` checks malformed data. |
| An expired or revoked session could leave the browser on a protected workspace with no direct recovery. | `public/js/app.js` clears stale state and returns to sign-in when a protected request returns 401. Tests exercise expired sessions; browser evidence checks the recovery screen. |
| Express could attempt another JSON response after headers were already sent. | `src/app.js` delegates that case to Express. |
| Existing publication ignore rules missed common local databases, dumps, key files, cache, and editor artifacts. | Expanded `.gitignore`. The initial-commit review still includes the intended schema, environment example, and evidence. |
| The prior verification harness covered fewer viewport widths and did not collect uncaught browser exceptions and failed requests. | Expanded `scripts/capture-evidence.mjs`. `test/api.test.js` adds duplicate registration and oversized-name checks. |
| Chrome requested `/favicon.ico` and received a 404. | Added the small raster favicon at `public/favicon.ico`. Express serves it through its existing static-file route. |
| Instructor expects current evidence at the canonical test-log path. | Refreshed `docs/test-results.txt`, `docs/baseline-test-results.txt`, and the test capture. Earlier evidence remains available under the revision and premium filenames. |

The original prototype, historical comparison images, existing preview data, and database records were preserved. Generated audit data ran only in disposable fixtures.

## 5. Automated and REST-client results

- **Node suite:** 11 passed, 0 failed, 0 skipped. The full clean-copy run enabled the native PostgreSQL case and checked competing issues of the last copy. [Current TAP output](test-results.txt) · [Browser capture of the test results](screenshots/final-audit-tests.png)
- **Original AI Slop comparison:** one passed and two failed as expected. It blocks checkout of unavailable stock, allows duplicate borrowing, and loses returned history. Local directory prefixes are redacted in the publishable stack traces. [Baseline TAP](baseline-test-results.txt)
- **REST client:** Newman executed 15 requests and 19 assertions with zero failures. [Postman collection](libtrack.postman_collection.json) · [Newman output](rest-client-results.txt)
- **Coverage:** the suites cover authentication, role checks, registration conflicts, expired sessions, catalog and archive operations, foreign keys, circulation, Manila dates, reminder deduplication, provider retries, and Open Library success/failure with mocks. The instructor's exhaustive positive, negative, and boundary matrix for every business function is still partial.

## 6. Browser and UI findings

The Chrome harness starts the actual Express app and uses an isolated seeded PostgreSQL-compatible fixture. It covers librarian and borrower workflows, existing and newly registered users, data mutations, keyboard focus, theme switching, and the comparison and architecture routes. It checks each workspace route for horizontal overflow at 360, 390, 768, 1024, 1440, and 1920 px. Successful browser actions operate against the real local API and database adapter. See the result log for what ran, expected negative HTTP cases, and unexpected errors.

The final run passed. Chrome reported zero uncaught exceptions, zero uncancelled network failures, and zero unexpected HTTP responses. Intentional responses covered unauthenticated or expired sessions, invalid sign-in, duplicate registration and borrowing, and a simulated upstream timeout. The original prototype path returned 404 as intended. [Browser transcript](final-browser-results.txt)

The browser checks do not establish full cross-browser or screen-reader accessibility. The test exercises representative keyboard interactions, theme behavior, badge contrast, and principal action buttons. Alternate states still need manual exploration.

## 7. Database and clean startup

Verified on a clean temporary copy with native PostgreSQL. The existing workspace database was not opened or modified. The seed was run twice and the second run did not generate extra records.

| Table or state | Observed count |
| --- | ---: |
| Librarians | 20 |
| Borrowers | 20 |
| Categories | 20 |
| Books | 20 |
| Borrowing requests | 23 |
| Borrowing transactions | 20 |
| Notifications | 20 |
| Audit logs | 21 |
| Policy configuration | 1 |
| Sessions before sign-in | 0 |
| Active loans within due date | 6 |
| Overdue active loans | 7 |
| Returned loans | 7 |
| Inventory discrepancies | 0 |

Request seed composition is 20 issued, one pending, one approved and one rejected. The schema uses primary and foreign keys, unique request/notice and ISBN rules, date and inventory checks, and partial indexes for open requests and active due dates. Availability equals total copies minus unreturned loans on all seeded books. The test database uses fictional identities and salted password hashes.

Commands verified in the clean copy are `npm ci`, `npm run migrate`, `npm run seed` twice, `npm start`, `npm run dev`, and the Windows launcher. Required scripts and the lockfile remain in the project. A fresh machine needs Node.js 22 LTS or later and npm, an installation network or cache, and a local `.env` with a private demo password. The hosted path additionally needs PostgreSQL configuration. The Windows launcher can use the local preview when a hosted database is unavailable.

## 8. Security audit

- The npm registry advisory scan reported **0 vulnerabilities** across the audited dependency tree. No breaking dependency upgrade was applied.
- Source inspection verified bound SQL values, same-origin mutation checks, per-IP rate limits, Helmet, scoped borrower reads and mutations, hashed eight-hour sessions, and production Secure cookies. Scheduler requests require a separate bearer secret. Application errors return generic details for unexpected failures.
- Demo passwords in automated fixtures are synthetic. The candidate secret-pattern scan found no matches for private keys, common provider-token formats, or credential-bearing PostgreSQL URLs. The scanner is heuristic. The user’s ignored `.env` and local database were excluded.
- Git has no commits or tracked content in this repository. There is no local history to scan for earlier exposure. Hosted grant configuration, proxy settings, TLS, email delivery, and third-party penetration testing remain outside the evidence collected here.

## 9. External integrations

The final audit imported George Orwell’s *1984* (ISBN 9780451524935) from Open Library through LibTrack and displayed its real cover. Tests exercise cache reuse, invalid input, rate-limit and provider failures, and the browser’s manual-entry fallback after a simulated timeout. Resend was exercised with mocked acceptance, retry and returned-book behavior. Live email was not sent. [Import screenshot](screenshots/premium-open-library-import.png) · [Cover screenshot](screenshots/premium-open-library-cover.png)

## 10. Instructor compliance matrix

| Requirement | Status | Evidence | File or function | Remaining issue | Required action |
| --- | --- | --- | --- | --- | --- |
| §1 Presentation-day working system | Partial | Clean startup, browser, local tests and evidence | `Run-LibTrack.cmd`, `test/`, `docs/` | No verified public URL or group presentation | Deploy after approval and rehearse the live borrower and librarian demo |
| §2 Topics in actual code | Partial | README maps language, modules, callbacks, dependencies, middleware, SQL, REST and asynchronous behavior | `README.md` §6, `app.js` architecture handler, `reminderRunner` | Team Git history is absent | Show actual team commits and reviewed PRs |
| §3 Node setup and seed | Complete | Clean install, required scripts, start paths and seeded table counts | `package.json`, `src/db/`, Windows launcher | Hosted counts belong to §13 | Use the same seed and verify the hosted counts |
| §4 Unit testing | Partial | Node runner, HTTP status assertions, asynchronous mocks and genuine captures | `test/`, `docs/test-results.txt` | Exhaustive per-function boundary matrix is incomplete | Extend uncovered paths and run during defense |
| §5 RESTful API | Complete | Documented JSON routes, validation, ownership checks, Postman collection and Newman evidence | `src/routes/api.js`, `docs/libtrack.postman_collection.json` | Hosted verification belongs to §13 | Re-run on the authorized host |
| §6 Free external API | Complete | Current browser verified live Open Library metadata for *1984* and the proxied cover. Mocks verified failure handling | `src/services/lookup.js`, README §8 | Hosted verification belongs to §13 | Verify metadata and cover on the deployed system |
| §7 Payments | Not Applicable | CS-12 has no payment workflow | Project scope | None | None |
| §8 AI Slop comparison | Complete | Original source, matching-size screenshots, borrowing comparison, ten criteria and actual results | `ai-slop/`, `docs/compare.html`, `docs/presentation.html` | Member ownership evidence belongs to §11 | Keep originals and demonstrate both test outcomes |
| §9 Optional AI/design tools | Not Applicable | README discloses tooling and asset sources | README §4 and §15 | None | None |
| §10 Architecture | Partial | Real components, legend, pipeline, workflows, connectivity and local responsive route | `docs/architecture.html`, `src/app.js` | The hosted URL and deployed architecture route are pending | Check the public route after deployment |
| §11 GitHub collaboration | Incomplete | Source and suggested feature-branch plan available | `docs/collaboration.md` | No remote, commits or contribution evidence | Authorized private repo, authentic team contributions and instructor access if private |
| §12 README | Partial | Required 16-section order, setup, diagrams, API, screenshots, seed, test evidence, AI disclosure | `README.md` | Live URL and contributor names remain placeholders | Fill with actual project URL and member identities |
| §13 Deployment | Incomplete | Render configuration, session-pooler guidance, PostgreSQL migration and health endpoint verified locally | `render.yaml`, `.github/workflows/reminders.yml`, `src/db/migrate.js` | No live host, hosted counts or hosted scheduler evidence | Complete the authorized deployment checklist below |
| §14 Defense | Partial | Browser slides, timed runbook and Q&A prompts exist | `docs/presentation.html`, `docs/defense.md` | Presenter assignments and team rehearsal | Assign names and rehearse the full live workflow |
| §15 Rubric | Partial | Local evidence maps the software criteria | This matrix | Group and individual outcomes require the panel | Present and record actual contribution evidence |
| §16 Tutorials and references | Not Applicable | Instructor learning references | Instructor guide | None | None |

## 11. GitHub preparation

The local branch is unborn and no remote is configured. `git status --short`, `git diff --check`, `git remote -v`, `git log --oneline`, and the candidate-path listing were reviewed. `git diff --check` had no tracked changes to inspect. The candidate scan found a small repository dominated by required screenshots and local typography. No candidate exceeded 1 MB during the initial scan. The private preview database, secrets, dependency tree, editor state, temporary files and dumps are excluded.

The app does not serve the original prototype path. A private repository is appropriate for keeping the prototype and preserving instructor access. Keep production credentials out of the repo. Make meaningful team review commits with each member’s real GitHub identity.

## 12. Deployment checklist

1. After approval, create or identify the team GitHub repository and connect it to Render. Use the Free web-service blueprint with `npm ci`, `npm start`, and `/health`.
2. Create a dedicated Supabase PostgreSQL project. Disable its Data API because LibTrack uses Express and a database connection. Use the **Session pooler** connection string when IPv4 access is needed, with certificate verification appropriate for the provider. Set `DATABASE_URL` privately and apply `npm run migrate`, then `npm run seed` with a separate private demonstration password. Keep the owner connection inside the backend.
3. In Render, set `NODE_ENV=production`, the exact HTTPS origin in `APP_ORIGIN`, `DATABASE_URL`, and a generated `REMINDER_SECRET`. Set the optional Open Library contact and Resend sender/key only when available. Render supplies its port. Never rely on the host filesystem for persistent data.
4. After the first healthy deploy, set `LIBTRACK_URL` and the matching scheduler secret in GitHub Actions. Run the workflow manually and verify hosted reminder counts, then confirm scheduled execution after idle sleep. Render Free can sleep after 15 idle minutes. [Render Free](https://render.com/docs/free) · [Supabase session pooler](https://supabase.com/docs/guides/database/connecting-to-postgres)
5. Validate HTTPS cookies, sample row counts, both roles, registration, issue and return, archival restore, notification recovery, production Open Library lookup, cover retrieval, and all required routes on the hosted URL. Test Resend delivery only with an authorized real inbox.
6. Record the verified URL in the README, GitHub About and the group sign-up sheet. Add confirmed contributor identities and grant instructor access if the repository is private.

## 13–14. Remaining limitations and participation required

- Approve the specific destination repository and publication. Authenticate GitHub, Render, and Supabase in their dashboards, and enter secrets privately.
- Assign real contributor roles and presenter names. Use member-owned commits, genuine review activity, and a timed rehearsal.
- Repeat accessibility checks with the presentation machine and assistive technology. Expand direct coverage for remaining helper boundaries and alternate UI states.
- Check the deployed schedule and optionally configure and verify real mail. The free host can sleep and the external metadata provider can return temporary errors.
- Local previews have fictional data. Real student or circulation data requires a separate production policy and authorization.

## 15. Recommended Git commands after authorization

Suggested initial commit message is `feat: prepare LibTrack circulation app and ELEC3 evidence`. Example feature branches are `feature/circulation-workflow`, `feature/catalog-accessibility`, and `test/hosted-smoke-checks`.

```powershell
git status --short
git add --dry-run -- .
git add -- .
git diff --cached --check
git diff --cached --stat
git commit -m "feat: prepare LibTrack circulation app and ELEC3 evidence"
git remote add origin 'https://github.com/OWNER/LibTrack.git'
git push -u origin main
```

No commit, push, remote repository creation, purchase, or deployment took place during the audit.

