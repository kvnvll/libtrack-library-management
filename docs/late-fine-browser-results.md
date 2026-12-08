# Late-fine browser verification

Chrome ran against a fresh disposable PGlite database for each viewport on December 8, 2026. The two viewports were 1440 × 1000 and 390 × 844.

Both runs verified Student and Librarian sign-in, the student’s three-day overdue loan at ₱5.00 per day, the ₱15.00 overdue notification, the librarian’s return quote and confirmation, the finalized amount in loan history, the student’s return notification, and the downloaded CSV with 5.00 daily, 15.00 calculated, and 15.00 final. A report view and student loan view fit within both viewport widths. The notifications were delivered through the running application; the reminder runner was triggered against disposable data.

| View | Desktop | Mobile |
| --- | --- | --- |
| Student loans and overdue notification | [Screenshot](screenshots/late-fines-student-desktop.png) | [Screenshot](screenshots/late-fines-student-phone.png) |
| Librarian return confirmation | [Screenshot](screenshots/late-fines-return-desktop.png) | [Screenshot](screenshots/late-fines-return-phone.png) |

Hosted PostgreSQL, public Render deployment, and production email delivery remain unverified.
