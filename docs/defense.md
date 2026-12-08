# ELEC3 defense runbook

## Late fines
- Demonstrate an illustrative three-day overdue loan at ₱5.00 per day, confirm the ₱15.00 return quote, then open the finalized borrowing history and CSV.
- Explain Manila dates, integer centavos, the rate snapshot, and why a change in policy affects subsequent issues.
- Show the overdue notice once, the return notice, and the async temporary CSV lifecycle.

## Timed presentation

| Time | Demo |
| --- | --- |
| 0:00–1:30 | Explain the circulation problem, borrower and librarian roles, and objectives. |
| 1:30–3:30 | Open Architecture and walk through Express, PostgreSQL and the reminder job. |
| 3:30–8:30 | Show live registration, ISBN import and cover, borrowing request, librarian approval and issue, due date, return, invalid input, and editing. Show a seeded overdue notice. Archive and restore a disposable title to demonstrate preserved records. |
| 8:30–10:00 | Run npm test and show npm start and npm run dev in separate server sessions. |
| 10:00–11:30 | Open Compare, show the matched viewport screenshots and demonstrate the rules that failed on the original. |
| 11:30–13:00 | Show GitHub contributors, reviewed pull requests and README. |

Assign each segment to a confirmed group member. Rehearse twice against the verified deployed URL and on the presentation machine.

## Code paths for practice

- A borrower request starts in the catalog view in public/js/app.js. The API validates the payload, authenticates the cookie and calls requestBook.
- Issuance and returns live in src/services/circulation.js. Explain what the database transaction locks and which state updates commit together.
- Approval does not reserve a copy. Two approvals may compete at issuance, but only the transaction that updates an available copy can issue it. Staff can cancel an approved request when it cannot be fulfilled.
- Late days use the Manila date in SQL. On the due date the loan remains borrowed. The next calendar date is the first overdue day.
- Explain 201 for creation, 400 for invalid input, 403 for denied access, 404 for missing records, and 409 for a valid request that conflicts with the current state.
- Open Library is mocked so tests stay deterministic. Show a timeout or 429 test and the manual-entry fallback.
- Show why the original prototype lost return history and accepted duplicates. Open the corresponding engineered assertions.
- Bring the real URL, names, PR evidence and authorized demo credentials after the team has completed setup.
