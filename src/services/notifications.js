import { transaction } from '../db/index.js';
import { today } from './circulation.js';
import { publishActivity } from './activity-notifications.js';

export async function generateReminders(db, emailConfigured) {
  let created=(await db.query(`INSERT INTO notifications(transaction_id,kind,email_status)
    SELECT l.id,CASE WHEN l.due_on<${today} THEN 'overdue' ELSE 'due_soon' END,
      CASE WHEN $1::boolean AND u.email NOT LIKE '%.invalid' THEN 'pending' ELSE 'unconfigured' END
    FROM borrowing_transactions l JOIN borrowing_requests r ON r.id=l.request_id JOIN users u ON u.id=r.borrower_id
    WHERE l.returned_on IS NULL AND l.lost_on IS NULL AND l.due_on<=${today}+1
    ORDER BY l.id
    FOR UPDATE OF l
    ON CONFLICT(transaction_id,kind) DO NOTHING RETURNING id`,[emailConfigured])).rows.length;
  created+=(await db.query(`INSERT INTO activity_notifications(recipient_id,kind,title,message,destination,entity_id)
    SELECT r.borrower_id,'pickup_reminder','Upcoming pickup',b.title || ' is scheduled for pickup on ' || r.pickup_on::text || '.','requests',r.id
    FROM borrowing_requests r JOIN books b ON b.id=r.book_id
    WHERE r.status IN('pending','approved') AND r.pickup_on BETWEEN ${today} AND ${today}+1
    ON CONFLICT DO NOTHING RETURNING id`)).rows.length;
  await db.query(`INSERT INTO activity_notifications(audience_role,kind,title,message,destination,entity_id)
    SELECT 'librarian','pickup_reminder','Upcoming scheduled pickup',u.name || ' is scheduled to pick up ' || b.title || ' on ' || r.pickup_on::text || '.','requests',r.id
    FROM borrowing_requests r JOIN books b ON b.id=r.book_id JOIN users u ON u.id=r.borrower_id
    WHERE r.status IN('pending','approved') AND r.pickup_on BETWEEN ${today} AND ${today}+1
    ON CONFLICT DO NOTHING`);
  await db.query(`INSERT INTO activity_notifications(audience_role,kind,title,message,destination,entity_id)
    SELECT 'librarian','loan_overdue','Book overdue',b.title || ' is overdue and has not been returned.','loans',l.id
    FROM notifications n JOIN borrowing_transactions l ON l.id=n.transaction_id
    JOIN borrowing_requests r ON r.id=l.request_id JOIN books b ON b.id=r.book_id
    WHERE n.kind='overdue' AND l.returned_on IS NULL AND l.lost_on IS NULL
    ON CONFLICT DO NOTHING`);
  return created;
}

export function sendReminders(db, { key, from, fetcher = fetch }) {
  if (!key || !from) return Promise.resolve(0);
  return deliver(db, { key, from, fetcher });
}

async function deliver(db, { key, from, fetcher }) {
  const { rows } = await db.query(`SELECT id,transaction_id FROM notifications WHERE email_status IN ('pending','unconfigured')
    ORDER BY email_first_attempt NULLS FIRST,id LIMIT 20`);
  let accepted = 0;
  for (const item of rows) {
    await db.query(`UPDATE notifications SET email_first_attempt=coalesce(email_first_attempt,now())
      WHERE id=$1 AND email_status IN ('pending','unconfigured')`,[item.id]);
    const sent = await transaction(db, async client => {
      const loan = (await client.query(`SELECT l.returned_on,l.lost_on,l.due_on::text,b.title,u.email,u.enabled,coalesce(p.email,true) AS email_enabled,
        l.due_on BETWEEN ${today} AND ${today}+1 AS due_soon FROM borrowing_transactions l
        JOIN borrowing_requests r ON r.id=l.request_id JOIN books b ON b.id=r.book_id JOIN users u ON u.id=r.borrower_id
        LEFT JOIN notification_preferences p ON p.user_id=u.id
        WHERE l.id=$1 FOR UPDATE OF l`,[item.transaction_id])).rows[0];
      const notice = (await client.query("SELECT kind FROM notifications WHERE id=$1 AND email_status IN ('pending','unconfigured') FOR UPDATE",[item.id])).rows[0];
      if (!notice) return false;
      if (loan.returned_on || loan.lost_on || !loan.enabled || !loan.email_enabled || loan.email.endsWith('.invalid') || (notice.kind === 'due_soon' && !loan.due_soon)) {
        await client.query("UPDATE notifications SET email_status='skipped' WHERE id=$1",[item.id]);
        return false;
      }
      // Bound retries to the provider deduplication window.
      const attempt = await client.query(`SELECT email_first_attempt IS NULL OR email_first_attempt>now()-interval '23 hours' AS retry
        FROM notifications WHERE id=$1`,[item.id]);
      if (!attempt.rows[0].retry) {
        await client.query("UPDATE notifications SET email_status='expired' WHERE id=$1",[item.id]);
        await publishActivity(client,{audience:'librarian',kind:'email_failure',title:'Reminder email could not be sent',
          message:'The email retry window ended for '+loan.title+'. The in-app reminder is still available.',
          destination:'loans',entityId:item.id});
        return false;
      }

      try {
        const result = await fetcher('https://api.resend.com/emails', {
          method:'POST', signal:AbortSignal.timeout(5000),
          headers:{ Authorization:'Bearer '+key, 'Content-Type':'application/json', 'Idempotency-Key':'libtrack-reminder-'+item.id },
          body:JSON.stringify({from,to:[loan.email],subject:notice.kind==='overdue'?'Library book overdue':'Library book due date reminder',text:loan.title+' is due '+loan.due_on+' (Asia/Manila).'})
        });
        if (!result.ok) return false;
      } catch {
        return false;
      }
      await client.query("UPDATE notifications SET email_status='accepted' WHERE id=$1",[item.id]);
      return true;
    });
    accepted += Number(sent);
  }
  return accepted;
}

export function reminderRunner(db, options) {
  let running;
  return () => {
    if (!running) running = generateReminders(db,Boolean(options.key && options.from))
      .then(async created => ({ created, accepted: await sendReminders(db,options) }))
      .catch(error => { console.error('Reminder job failed',error.code ?? error.name); throw error; })
      .finally(() => { running = undefined; });
    return running;
  };
}
