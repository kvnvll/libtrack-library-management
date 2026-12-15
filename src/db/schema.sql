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
 cover_id integer, total integer NOT NULL CONSTRAINT books_total_nonnegative_check CHECK(total >= 0),
 available integer NOT NULL CHECK(available BETWEEN 0 AND total),
 archived boolean NOT NULL DEFAULT false
);
ALTER TABLE books DROP CONSTRAINT IF EXISTS books_total_check;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='books'::regclass AND conname='books_total_nonnegative_check') THEN
  ALTER TABLE books ADD CONSTRAINT books_total_nonnegative_check CHECK(total >= 0);
 END IF;
END $$;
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
ALTER TABLE borrowing_transactions ADD COLUMN IF NOT EXISTS lost_on date CHECK(lost_on>=issued_on);
UPDATE borrowing_transactions
 SET final_overdue_days=greatest(returned_on-due_on,0),
     final_fine_centavos=greatest(returned_on-due_on,0)::bigint*daily_fine_centavos
 WHERE returned_on IS NOT NULL AND final_fine_centavos IS NULL;
CREATE INDEX IF NOT EXISTS active_due ON borrowing_transactions(due_on) WHERE returned_on IS NULL;
CREATE INDEX IF NOT EXISTS active_due_not_lost ON borrowing_transactions(due_on)
 WHERE returned_on IS NULL AND lost_on IS NULL;
CREATE TABLE IF NOT EXISTS lost_book_reports (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 transaction_id integer NOT NULL UNIQUE REFERENCES borrowing_transactions(id),
 borrower_id integer NOT NULL REFERENCES users(id),
 status text NOT NULL DEFAULT 'pending_review'
  CHECK(status IN ('pending_review','cancellation_requested','reversal_requested','approved','rejected','cancelled','reversed')),
 explanation text NOT NULL DEFAULT '' CHECK(length(explanation)<=1000),
 reported_at timestamptz NOT NULL DEFAULT now(),
 cancellation_requested_at timestamptz,
 recovery_requested_at timestamptz,
 reviewed_by integer REFERENCES users(id),
 reviewed_at timestamptz,
 administrative_notes text NOT NULL DEFAULT '' CHECK(length(administrative_notes)<=2000),
 book_recovered boolean NOT NULL DEFAULT false
);
ALTER TABLE lost_book_reports ADD COLUMN IF NOT EXISTS recovery_requested_at timestamptz;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='lost_book_reports'::regclass
   AND conname='lost_book_reports_status_check'
   AND position('reversal_requested' in pg_get_constraintdef(oid))=0) THEN
  ALTER TABLE lost_book_reports DROP CONSTRAINT lost_book_reports_status_check;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='lost_book_reports'::regclass
   AND conname='lost_book_reports_status_check') THEN
  ALTER TABLE lost_book_reports ADD CONSTRAINT lost_book_reports_status_check
   CHECK(status IN ('pending_review','cancellation_requested','reversal_requested','approved','rejected','cancelled','reversed'));
 END IF;
END $$;
CREATE INDEX IF NOT EXISTS lost_book_reports_review
 ON lost_book_reports(status,reported_at DESC);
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
 destination text NOT NULL CHECK(destination IN ('catalog','requests','loans','payments')),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((recipient_id IS NULL) <> (audience_role IS NULL))
);
ALTER TABLE activity_notifications DROP CONSTRAINT IF EXISTS activity_notifications_destination_check;
ALTER TABLE activity_notifications ADD CONSTRAINT activity_notifications_destination_check
 CHECK(destination IN ('catalog','requests','loans','payments'));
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
CREATE UNIQUE INDEX IF NOT EXISTS borrower_pickup_event ON activity_notifications(kind,entity_id,recipient_id)
 WHERE recipient_id IS NOT NULL AND kind='pickup_reminder';
CREATE UNIQUE INDEX IF NOT EXISTS staff_pickup_event ON activity_notifications(kind,entity_id)
 WHERE audience_role='librarian' AND kind='pickup_reminder';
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

-- Additive circulation scheduling and payment records. Fine balances are
-- calculated from the finalized fine less successful allocations.
ALTER TABLE borrowing_requests ADD COLUMN IF NOT EXISTS expected_return_on date;
ALTER TABLE borrowing_requests ADD COLUMN IF NOT EXISTS pickup_on date;
ALTER TABLE borrowing_requests ADD COLUMN IF NOT EXISTS request_group_id integer;
ALTER TABLE borrowing_transactions ADD COLUMN IF NOT EXISTS fine_paid_centavos bigint NOT NULL DEFAULT 0 CHECK(fine_paid_centavos>=0);
CREATE TABLE IF NOT EXISTS borrowing_request_groups (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, borrower_id integer NOT NULL REFERENCES users(id),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','cancelled','partial','issued')),
 pickup_on date, expected_return_on date, created_at timestamptz NOT NULL DEFAULT now()
);
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='borrowing_requests'::regclass AND conname='borrowing_requests_group_fk') THEN
  ALTER TABLE borrowing_requests ADD CONSTRAINT borrowing_requests_group_fk
   FOREIGN KEY(request_group_id) REFERENCES borrowing_request_groups(id);
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS library_closures (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, closed_on date NOT NULL UNIQUE,
 name text NOT NULL, kind text NOT NULL DEFAULT 'closure' CHECK(kind IN ('holiday','closure'))
);
CREATE TABLE IF NOT EXISTS library_operating_days (
 weekday smallint PRIMARY KEY CHECK(weekday BETWEEN 0 AND 6), is_open boolean NOT NULL DEFAULT true,
 opens_at time NOT NULL DEFAULT '09:00', closes_at time NOT NULL DEFAULT '17:00',
 CHECK(closes_at>opens_at)
);
ALTER TABLE library_operating_days ADD COLUMN IF NOT EXISTS opens_at time NOT NULL DEFAULT '09:00';
ALTER TABLE library_operating_days ADD COLUMN IF NOT EXISTS closes_at time NOT NULL DEFAULT '17:00';
CREATE TABLE IF NOT EXISTS library_special_days (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, special_on date NOT NULL UNIQUE,
 is_open boolean NOT NULL, opens_at time, closes_at time, reason text NOT NULL,
 CHECK((is_open AND opens_at IS NOT NULL AND closes_at IS NOT NULL AND closes_at>opens_at)
    OR (NOT is_open AND opens_at IS NULL AND closes_at IS NULL))
);
CREATE TABLE IF NOT EXISTS public_holiday_cache (
 country_code char(2) NOT NULL, holiday_year smallint NOT NULL CHECK(holiday_year BETWEEN 2000 AND 2100),
 payload jsonb NOT NULL, fetched_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
 PRIMARY KEY(country_code,holiday_year)
);
INSERT INTO library_operating_days(weekday,is_open) VALUES(0,false),(1,true),(2,true),(3,true),(4,true),(5,true),(6,false) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS fine_payments (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, borrower_id integer NOT NULL REFERENCES users(id),
 amount_centavos bigint NOT NULL CHECK(amount_centavos>0), status text NOT NULL DEFAULT 'pending'
 CHECK(status IN ('pending','paid','failed','expired')), provider text NOT NULL DEFAULT 'paymongo',
 provider_session_id text UNIQUE, provider_payment_id text, reference text NOT NULL UNIQUE,
 provider_live boolean NOT NULL DEFAULT false,
 checkout_url text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 paid_at timestamptz, expires_at timestamptz, receipt_number text UNIQUE
);
CREATE INDEX IF NOT EXISTS fine_payments_borrower ON fine_payments(borrower_id,created_at DESC);
ALTER TABLE fine_payments ADD COLUMN IF NOT EXISTS provider_live boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS fine_payment_allocations (
 payment_id integer NOT NULL REFERENCES fine_payments(id), transaction_id integer NOT NULL REFERENCES borrowing_transactions(id),
 amount_centavos bigint NOT NULL CHECK(amount_centavos>0), PRIMARY KEY(payment_id,transaction_id)
);
CREATE TABLE IF NOT EXISTS payment_webhook_events (
 event_id text PRIMARY KEY, received_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS demo_fine_payments (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 borrower_id integer NOT NULL REFERENCES users(id),
 amount_centavos bigint NOT NULL CHECK(amount_centavos>0),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','successful','failed','cancelled')),
 payment_method text NOT NULL DEFAULT 'GCash' CHECK(payment_method='GCash'),
 reference text NOT NULL UNIQUE,
 description text NOT NULL,
 attempt_count integer NOT NULL DEFAULT 1 CHECK(attempt_count>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 paid_at timestamptz,
 receipt_number text UNIQUE
);
ALTER TABLE demo_fine_payments DROP CONSTRAINT IF EXISTS demo_fine_payments_payment_method_check;
UPDATE demo_fine_payments
 SET payment_method='GCash',
     reference=replace(reference,'LIBTRACK-DEMO-','LIBTRACK-GCASH-'),
     description=replace(replace(description,'DEMO only; simulation does not settle fines','simulated GCash payment'),
       'DEMO only; no real charge or fine settlement','simulated GCash payment'),
     receipt_number=replace(receipt_number,'DEMO-RCP-LIBTRACK-DEMO-','RCP-LIBTRACK-GCASH-');
ALTER TABLE demo_fine_payments ALTER COLUMN payment_method SET DEFAULT 'GCash';
ALTER TABLE demo_fine_payments ADD CONSTRAINT demo_fine_payments_payment_method_check CHECK(payment_method='GCash');
CREATE INDEX IF NOT EXISTS demo_fine_payments_borrower ON demo_fine_payments(borrower_id,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS demo_fine_payments_one_pending_per_borrower
 ON demo_fine_payments(borrower_id) WHERE status='pending';
CREATE TABLE IF NOT EXISTS demo_fine_payment_links (
 demo_payment_id integer NOT NULL REFERENCES demo_fine_payments(id) ON DELETE CASCADE,
 transaction_id integer NOT NULL REFERENCES borrowing_transactions(id),
 fine_amount_centavos bigint NOT NULL CHECK(fine_amount_centavos>0),
 PRIMARY KEY(demo_payment_id,transaction_id)
);
CREATE TABLE IF NOT EXISTS lost_book_fees (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 report_id integer NOT NULL UNIQUE REFERENCES lost_book_reports(id),
 borrower_id integer NOT NULL REFERENCES users(id),
 amount_centavos bigint NOT NULL CHECK(amount_centavos>0),
 status text NOT NULL DEFAULT 'due' CHECK(status IN ('due','paid','reversed')),
 created_by integer NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 paid_at timestamptz,
 payment_id integer REFERENCES demo_fine_payments(id),
 reversed_at timestamptz,
 reversed_by integer REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS lost_book_fees_borrower
 ON lost_book_fees(borrower_id,status,created_at DESC);
CREATE TABLE IF NOT EXISTS demo_lost_book_payment_links (
 demo_payment_id integer NOT NULL REFERENCES demo_fine_payments(id) ON DELETE CASCADE,
 lost_book_fee_id integer NOT NULL REFERENCES lost_book_fees(id),
 fee_amount_centavos bigint NOT NULL CHECK(fee_amount_centavos>0),
 PRIMARY KEY(demo_payment_id,lost_book_fee_id)
);
ALTER TABLE borrowing_request_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE library_closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE library_operating_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE library_special_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public_holiday_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE fine_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE fine_payment_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_fine_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_fine_payment_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE lost_book_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE lost_book_fees ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_lost_book_payment_links ENABLE ROW LEVEL SECURITY;
