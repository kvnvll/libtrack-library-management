# Late-fine demo and business rules

1. Sign in as librarian and open **Loan policy**. Enable fines at a daily rate of ₱5.00.
2. In a disposable demo database, issue a book and use an overdue fixture to demonstrate three late calendar days. The student sees ₱15.00 on the loan and in the overdue reminder snapshot.
3. As librarian, open Loans, choose **Record return**, inspect the server quote, and confirm. The history and report show the final amount. A duplicate return is rejected.
4. Export the report CSV and open the borrower's loan details from Borrowers. The student can access only their own loans.
5. Change the policy and issue another loan to show that the new rate applies prospectively.

The calculation uses Asia/Manila dates and integer centavos in PostgreSQL. Disablement or a zero daily rate produces a zero rate snapshot at issuance. Existing pre-upgrade loans are grandfathered at zero. Returns save the days and amount atomically with stock restoration. The preview uses the current date, and a stale amount is rejected at confirmation. The overdue reminder keeps its original date and is deduplicated by loan and notice kind.

Policy JSON uses integer `daily_fine_centavos` plus `fine_enabled`. Loan JSON includes the rate and overdue days, and represents aggregate fine amounts as decimal strings of centavos. CSV monetary columns are in PHP. Staff CSV downloads are generated in a private temporary directory and cleaned up after transfer.

See the [test output](late-fine-test-results.txt) and [browser evidence](late-fine-browser-results.md). For Render, run `npm run migrate` against the intended PostgreSQL database before rolling out this version. The checked-in free web service uses `npm ci`, `npm start`, and `/health`. Apply the migration separately from an authorized environment with access to the database.
