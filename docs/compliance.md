# ELEC3 compliance audit

Revised LibTrack was evaluated against the instructor's 16 sections. Complete means the local deliverable and its supporting evidence are present. Hosted and team requirements remain open where authorization, accounts, or real participation are required.

| Section | Status | Evidence and outstanding work |
| --- | --- | --- |
| 1. Presentation-day checklist | Partial | The project runs locally and the principal circulation workflow has browser evidence. The required public demo, hosted sample data, team GitHub evidence, and panel presentation are outstanding. |
| 2. Course topics | Partial | Working code covers JavaScript fundamentals, async functions and promise chains, Node callbacks and built-ins, Express middleware, REST, errors, ES modules, and package scripts. The README maps those topics. Genuine team Git and GitHub collaboration remains outstanding. |
| 3. Setup and seed | Partial | Required scripts, environment examples, Node 22+, configurable port, and a repeatable fictional sample seed are present. Rehearse a clean clone and both start commands on the presentation PC. Hosted counts remain unverified. |
| 4. Unit testing | Partial | The full Node run passed 11 tests, including a genuine concurrent issuance test on native PostgreSQL. Coverage includes HTTP, asynchronous failures, mocks, restoration, cancellation, and recovery. The tests do not assert every positive, negative, and boundary combination independently for every helper. The instructor's live test run remains outstanding. |
| 5. REST and client verification | Complete | Documented method, path, input, response, and role. Node HTTP tests and the Newman collection provide local evidence. The Newman run passed 15 requests and 19 assertions. |
| 6. External API integration | Complete | A live local Open Library lookup for ISBN 9780451524935 imported *1984* and displayed the proxied cover. Manual entry worked after a simulated timeout, and a live request also reproduced the temporary-unavailable message. Hosted lookup and Resend delivery remain unverified. |
| 7. Payments | Not Applicable | CS-12 has no payment workflow. |
| 8. AI Slop vs. engineered | Complete | Original files and verified comparison images are retained. README, Compare, and the browser slides have the required ten comparison dimensions, matched views, and the borrowing examples. Comparative runtime was not benchmarked. The public app routes expose the comparison evidence only. |
| 9. AI and design tools | Not Applicable | Additional tools are optional. README discloses Codex use. |
| 10. Architecture | Partial | The local page has distinct status colors, layers, connectors, pipeline, two runtime flows, and pending items. Chrome exercised keyboard focus, badge contrast, dark mode, and the phone viewport. It remains to verify the public route after deployment. |
| 11. GitHub and contributors | Incomplete | Genuine member commits, feature branches, reviewed PRs, contributor listings, a remote, and instructor access if private require the group. |
| 12. README | Partial | All 16 sections remain in order. The live URL and actual contributor identities are pending. |
| 13. Deployment | Incomplete | Render blueprint, required environment variables and scheduler workflow are prepared. Migration, repeatable seeding, and the app health check ran on a temporary native PostgreSQL instance. Render, Supabase and GitHub Actions remain unconfigured for the project. |
| 14. Presentation and defense | Partial | Browser slides, a timed runbook and practice prompts exist. Assign presenter names, rehearse on the presentation PC and the deployed URL, and complete the defense. |
| 15. Evaluation rubric | Partial | Source and verification evidence support an audit of the development work. Team and individual scores depend on the live evaluation and peer participation. |
| 16. Tutorials and references | Not Applicable | Reference materials have no independent software deliverable. |

## CS-12 late-fine requirements

- The local build includes due-date and centavo-based fine calculation, per-loan policy snapshots, frozen return amounts, borrower-scoped history, librarian quotes, and overdue/return notification integration.
- The CSV export uses asynchronous Node file I/O and path handling in the authenticated staff workflow.
- Hosted PostgreSQL migration, Render smoke test, and real email delivery remain deployment checks.

## Remaining checks

- Use authorized GitHub, Render and Supabase accounts. Apply the migration and run the seed on a dedicated demo database before deployment. Verify HTTPS, sample counts, the full borrower and librarian workflow, and externally scheduled catch-up.
- Verify the live URL in the README, repository About section, and group sign-up Remarks field. Add each real contributor and instructor access where applicable.
- Configure Resend only if the team will demonstrate email. Provider acceptance and inbox delivery remain separate checks. Use an authorized inbox because demo addresses end in `.invalid`.
- Chrome exercised both role dashboards, circulation and catalog controls, category CRUD, account access, CSV, policy and profile forms, notifications, and both themes. The refreshed routes were checked for horizontal overflow at phone, tablet, and desktop widths. An exhaustive keyboard and screen-reader pass and every alternate button state remain outstanding.
- An approved request is non-reserving. Staff can issue it when a copy is available or cancel it without modifying stock. Duplicate ISBNs across active and archived records are intentional. Restore the existing record to preserve its history.
- Due-soon reminders recover up to the end of the Manila due date. A later recovery produces an overdue notice. Scheduled invocation and eventual email delivery depend on the host and provider availability.

