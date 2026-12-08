# Team collaboration

LibTrack's default branch is `main`. Before starting a contribution, update your local `main` from `origin/main` and create a feature branch. Push your branch and open a pull request targeting `main` so a teammate can review the changes.

| Proposed branch | Review scope |
| --- | --- |
| feature/circulation | Inventory transactions, request lifecycle, role scoping and SQL tests |
| feature/catalog-and-ui | Catalog, Open Library, accessible forms and responsive screens |
| feature/reminders-and-deploy | Outbox, email, scheduling, setup and live verification |

Each member uses their own GitHub account and configured commit identity. Open pull requests from feature branches and have a teammate review code and evidence. Add the instructor to a private repository through its owner. Populate the README Contributors section with confirmed names, usernames and roles.

Suggested first review commits cover actual team changes, such as tightening the reminder retry window or adding a live smoke test. Keep the original prototype private and avoid including it in any public deployment. The app serves comparison screenshots only.
