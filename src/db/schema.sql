CREATE TABLE IF NOT EXISTS users (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL, email text UNIQUE NOT NULL,
 password_hash text NOT NULL, role text NOT NULL DEFAULT 'borrower' CHECK(role IN ('borrower','librarian')),
 enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash text PRIMARY KEY, user_id integer REFERENCES users(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS categories (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS books (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, category_id integer NOT NULL REFERENCES categories(id),
 title text NOT NULL, author text NOT NULL, isbn text UNIQUE, publisher text NOT NULL DEFAULT '',
 cover_id integer, total integer NOT NULL CHECK(total > 0), available integer NOT NULL CHECK(available BETWEEN 0 AND total),
 archived boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS active_covers ON books(cover_id) WHERE NOT archived AND cover_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS policies (
 id integer PRIMARY KEY CHECK(id=1), loan_days integer NOT NULL CHECK(loan_days BETWEEN 1 AND 90),
 max_loans integer NOT NULL CHECK(max_loans BETWEEN 1 AND 20)
);
INSERT INTO policies(id,loan_days,max_loans) VALUES(1,7,3) ON CONFLICT DO NOTHING;
ALTER TABLE policies ADD COLUMN IF NOT EXISTS fine_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE policies ADD COLUMN IF NOT EXISTS daily_fine_centavos integer NOT NULL DEFAULT 500 CHECK(daily_fine_centavos BETWEEN 0 AND 1000000);
CREATE TABLE IF NOT EXISTS borrowing_requests (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, borrower_id integer NOT NULL REFERENCES users(id),
 book_id integer NOT NULL REFERENCES books(id), status text NOT NULL DEFAULT 'pending'
 CHECK(status IN ('pending','approved','rejected','issued','cancelled')), created_at timestamptz NOT NULL DEFAULT now()
);
DO $$
BEGIN
 IF EXISTS (
  SELECT 1 FROM pg_constraint
  WHERE conrelid='borrowing_requests'::regclass AND conname='borrowing_requests_status_check'
  AND position('cancelled' in pg_get_constraintdef(oid))=0
 ) THEN
  ALTER TABLE borrowing_requests DROP CONSTRAINT borrowing_requests_status_check;
  ALTER TABLE borrowing_requests ADD CONSTRAINT borrowing_requests_status_check
   CHECK(status IN ('pending','approved','rejected','issued','cancelled'));
 END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS open_request ON borrowing_requests(borrower_id,book_id) WHERE status IN ('pending','approved');
CREATE TABLE IF NOT EXISTS borrowing_transactions (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, request_id integer NOT NULL UNIQUE REFERENCES borrowing_requests(id),
 issued_on date NOT NULL, due_on date NOT NULL CHECK(due_on>=issued_on), returned_on date CHECK(returned_on>=issued_on)
);
ALTER TABLE borrowing_transactions ADD COLUMN IF NOT EXISTS daily_fine_centavos integer NOT NULL DEFAULT 0 CHECK(daily_fine_centavos BETWEEN 0 AND 1000000);
ALTER TABLE borrowing_transactions ADD COLUMN IF NOT EXISTS final_overdue_days integer CHECK(final_overdue_days >= 0);
ALTER TABLE borrowing_transactions ADD COLUMN IF NOT EXISTS final_fine_centavos bigint CHECK(final_fine_centavos >= 0);
UPDATE borrowing_transactions
 SET final_overdue_days=greatest(returned_on-due_on,0),
     final_fine_centavos=greatest(returned_on-due_on,0)::bigint*daily_fine_centavos
 WHERE returned_on IS NOT NULL AND final_fine_centavos IS NULL;
CREATE INDEX IF NOT EXISTS active_due ON borrowing_transactions(due_on) WHERE returned_on IS NULL;
CREATE TABLE IF NOT EXISTS notifications (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, transaction_id integer NOT NULL REFERENCES borrowing_transactions(id),
 kind text NOT NULL CHECK(kind IN ('due_soon','overdue')), created_at timestamptz NOT NULL DEFAULT now(),
 read_at timestamptz, email_status text NOT NULL DEFAULT 'pending'
 CHECK(email_status IN ('pending','accepted','unconfigured','skipped','expired')),
 email_first_attempt timestamptz,
 UNIQUE(transaction_id,kind)
);
CREATE TABLE IF NOT EXISTS audit_logs (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor_id integer REFERENCES users(id),
 action text NOT NULL, record_id integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS activity_notifications (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 recipient_id integer REFERENCES users(id),
 audience_role text CHECK (audience_role IN ('borrower','librarian')),
 kind text NOT NULL,
 title text NOT NULL,
 message text NOT NULL,
 destination text NOT NULL CHECK(destination IN ('catalog','requests','loans')),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((recipient_id IS NULL) <> (audience_role IS NULL))
);
CREATE INDEX IF NOT EXISTS activity_notice_recipient ON activity_notifications(recipient_id,id DESC) WHERE recipient_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS activity_notice_role ON activity_notifications(audience_role,id DESC) WHERE audience_role IS NOT NULL;
CREATE TABLE IF NOT EXISTS activity_notification_reads (
 notification_id integer NOT NULL REFERENCES activity_notifications(id) ON DELETE CASCADE,
 user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 read_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(notification_id,user_id)
);
CREATE TABLE IF NOT EXISTS library_announcements (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 title text NOT NULL, message text NOT NULL,
 audience text NOT NULL CHECK(audience IN ('all','borrower','librarian')),
 author_id integer NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(), archived_at timestamptz
);
ALTER TABLE activity_notifications ADD COLUMN IF NOT EXISTS announcement_id integer REFERENCES library_announcements(id);
ALTER TABLE activity_notifications ADD COLUMN IF NOT EXISTS entity_id integer;
ALTER TABLE activity_notifications ADD COLUMN IF NOT EXISTS cover_id integer;
CREATE UNIQUE INDEX IF NOT EXISTS staff_reminder_event ON activity_notifications(kind,entity_id)
 WHERE audience_role='librarian' AND kind IN ('loan_overdue','email_failure');
CREATE TABLE IF NOT EXISTS notification_preferences (
 user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 popups boolean NOT NULL DEFAULT true, new_books boolean NOT NULL DEFAULT true,
 availability boolean NOT NULL DEFAULT true, announcements boolean NOT NULL DEFAULT true,
 sound boolean NOT NULL DEFAULT false, email boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS notification_archives (
 user_id integer REFERENCES users(id) ON DELETE CASCADE,
 source text CHECK(source IN ('activity','reminder')),
 notice_id integer CHECK(notice_id>0),
 PRIMARY KEY (user_id,source,notice_id)
);

-- On Supabase, keep these tables behind the Express API. The database owner
-- used by the server can access them. Data API roles have no access policies.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE books ENABLE ROW LEVEL SECURITY;
ALTER TABLE policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE borrowing_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE borrowing_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_notification_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE library_announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_archives ENABLE ROW LEVEL SECURITY;
