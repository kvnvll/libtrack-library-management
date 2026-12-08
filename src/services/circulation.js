import { transaction } from '../db/index.js';
import { HttpError, row } from '../utils/errors.js';
import { peso, overdueDays, fineAmount } from './fines.js';
import { publishActivity } from './activity-notifications.js';

export { today } from './fines.js';
import { today } from './fines.js';
export async function audit(db, actor, action, id) {
  await db.query('INSERT INTO audit_logs(actor_id,action,record_id) VALUES($1,$2,$3)', [actor, action, id]);
}

export async function notifyAvailability(db,book,previousAvailable){
  if(previousAvailable!==0||book.available<1)return;
  await db.query(`INSERT INTO activity_notifications(recipient_id,kind,title,message,destination,entity_id,cover_id)
    SELECT DISTINCT borrower_id,'availability','A requested book is available',$2::text,'catalog',$1::int,$3::int
    FROM borrowing_requests WHERE book_id=$1 AND status IN ('pending','approved')`,
    [book.id,book.title+' has an available copy.',book.cover_id]);
}

const requestDetails = 'SELECT r.*, b.title, u.name AS borrower FROM borrowing_requests r JOIN books b ON b.id=r.book_id JOIN users u ON u.id=r.borrower_id';
export const loanDetails = `SELECT l.id,r.borrower_id,b.id AS book_id,b.title,b.author,b.cover_id,u.name AS borrower,l.issued_on::text,l.due_on::text,l.returned_on::text,
 CASE WHEN l.returned_on IS NOT NULL THEN 'returned' WHEN l.due_on<${today} THEN 'overdue' ELSE 'borrowed' END AS status,
 ${overdueDays} AS overdue_days, l.daily_fine_centavos,
 ${fineAmount}::text AS fine_centavos, l.final_fine_centavos::text
 FROM borrowing_transactions l JOIN borrowing_requests r ON r.id=l.request_id JOIN books b ON b.id=r.book_id JOIN users u ON u.id=r.borrower_id`;

export async function listCirculation(db, user, loans) {
  const base = loans ? loanDetails : requestDetails;
  const borrower = user.role === 'borrower';
  return (await db.query(base + (borrower ? ' WHERE r.borrower_id=$1' : '') + ' ORDER BY 1 DESC', borrower ? [user.id] : [])).rows;
}

export function requestBook(db, userId, bookId) {
  return transaction(db, async client => {
    const borrower=await row(client, 'SELECT id,name FROM users WHERE id=$1 AND enabled FOR UPDATE', [userId]);
    const book = await row(client,'SELECT title,available FROM books WHERE id=$1 AND NOT archived FOR UPDATE', [bookId]);
    if (!book.available) throw new HttpError(409, 'All copies are unavailable.');
    const { rows } = await client.query(`SELECT 1 FROM borrowing_requests r LEFT JOIN borrowing_transactions l ON l.request_id=r.id
      WHERE r.borrower_id=$1 AND r.book_id=$2 AND (r.status IN ('pending','approved') OR (l.id IS NOT NULL AND l.returned_on IS NULL))`, [userId, bookId]);
    if (rows.length) throw new HttpError(409, 'You already have an open request or loan for this book.');
    const record = await row(client, 'INSERT INTO borrowing_requests(borrower_id,book_id) VALUES($1,$2) RETURNING *', [userId, bookId]);
    await audit(client, userId, 'requested', record.id);
    await publishActivity(client,{audience:'librarian',kind:'new_request',title:'New borrowing request',
      message:borrower.name+' requested '+book.title+'.',destination:'requests',entityId:record.id});
    await publishActivity(client,{recipientId:userId,kind:'submitted',title:'Request submitted',
      message:'Your request for '+book.title+' is awaiting review.',destination:'requests',entityId:record.id});
    return record;
  });
}

export function reviewRequest(db, actor, id, decision, reason='') {
  return transaction(db, async client => {
    const record = await row(client,'SELECT * FROM borrowing_requests WHERE id=$1 FOR UPDATE',[id]);
    if (!['approved','rejected','cancelled'].includes(decision)) throw new HttpError(400,'Invalid request decision.');
    if (decision==='cancelled') {
      if (record.status!=='approved') throw new HttpError(409,'Only approved requests can be cancelled.');
    } else if (record.status!=='pending') {
      throw new HttpError(409,'Only pending requests can be reviewed.');
    }
    const updated = await row(client,'UPDATE borrowing_requests SET status=$2 WHERE id=$1 RETURNING *',[id,decision]);
    await audit(client,actor,decision,id);
    const book=await row(client,'SELECT title FROM books WHERE id=$1',[record.book_id]);
    await publishActivity(client,{recipientId:record.borrower_id,kind:decision,title:'Request '+decision,
      message:decision==='approved'?book.title+' was approved. A librarian still needs to issue your copy.':
        'Your request for '+book.title+' was '+decision+'.'+(reason?' Reason: '+reason:''),destination:'requests',entityId:id});
    return updated;
  });
}

export function cancelOwnRequest(db,userId,id){
  return transaction(db,async client=>{
    const record=await row(client,'SELECT * FROM borrowing_requests WHERE id=$1 AND borrower_id=$2 FOR UPDATE',[id,userId]);
    if(!['pending','approved'].includes(record.status))throw new HttpError(409,'Only open requests can be cancelled.');
    const book=await row(client,'SELECT title FROM books WHERE id=$1',[record.book_id]);
    const updated=await row(client,"UPDATE borrowing_requests SET status='cancelled' WHERE id=$1 RETURNING *",[id]);
    await audit(client,userId,'cancelled',id);
    await publishActivity(client,{audience:'librarian',kind:'student_cancelled',title:'Student cancelled a request',
      message:'A borrower cancelled their request for '+book.title+'.',destination:'requests',entityId:id});
    await publishActivity(client,{recipientId:userId,kind:'cancelled',title:'Request cancelled',
      message:'Your request for '+book.title+' was cancelled.',destination:'requests',entityId:id});
    return updated;
  });
}

export function issueBook(db, actor, requestId) {
  return transaction(db, async client => {
    const request = await row(client,'SELECT * FROM borrowing_requests WHERE id=$1 FOR UPDATE',[requestId]);
    if (request.status !== 'approved') throw new HttpError(409,'Only approved requests can be issued.');
    const user = await row(client,'SELECT enabled FROM users WHERE id=$1 FOR UPDATE',[request.borrower_id]);
    if (!user.enabled) throw new HttpError(409,'Borrower account is disabled.');
    const policy = await row(client,'SELECT * FROM policies WHERE id=1');
    const { count } = await row(client,`SELECT count(*)::int AS count FROM borrowing_transactions l JOIN borrowing_requests r ON r.id=l.request_id
      WHERE r.borrower_id=$1 AND l.returned_on IS NULL`,[request.borrower_id]);
    if (count >= policy.max_loans) throw new HttpError(409,'Borrower has reached the active loan limit.');
    const reserved = await client.query('UPDATE books SET available=available-1 WHERE id=$1 AND NOT archived AND available>0 RETURNING title,available',[request.book_id]);
    if (!reserved.rows.length) throw new HttpError(409,'All copies are unavailable.');
    const issued = await row(client,`INSERT INTO borrowing_transactions(request_id,issued_on,due_on,daily_fine_centavos)
      VALUES($1,${today},${today}+$2::int,$3) RETURNING id,issued_on::text,due_on::text,daily_fine_centavos`,
      [requestId,policy.loan_days,policy.fine_enabled ? policy.daily_fine_centavos : 0]);
    await client.query("UPDATE borrowing_requests SET status='issued' WHERE id=$1",[requestId]);
    await audit(client,actor,'issued',issued.id);
    await publishActivity(client,{recipientId:request.borrower_id,kind:'issued',title:'Book issued',
      message:reserved.rows[0].title+' was issued to you. Due '+issued.due_on+' (Philippine time).',destination:'loans',entityId:issued.id});
    const stock=reserved.rows[0];
    if(stock.available===1){
      await publishActivity(client,{audience:'librarian',kind:'stock_low',title:'One copy available',
        message:stock.title+' has one available copy remaining.',destination:'catalog',entityId:request.book_id});
    }
    if(stock.available===0){
      const {rows}=await client.query("SELECT 1 FROM borrowing_requests WHERE book_id=$1 AND status='approved' LIMIT 1",[request.book_id]);
      await publishActivity(client,{audience:'librarian',kind:rows.length?'fulfillment_blocked':'stock_unavailable',
        title:rows.length?'Approved requests need attention':'No copies available',
        message:stock.title+' has no available copies.'+(rows.length?' Check the approved requests.':''),
        destination:rows.length?'requests':'catalog',entityId:request.book_id});
    }
    return issued;
  });
}

export function returnBook(db, actor, id, expectedFine) {
  return transaction(db, async client => {
    const loan = await row(client,`SELECT l.returned_on,r.book_id,r.borrower_id,l.daily_fine_centavos,${fineAmount}::text AS fine_centavos FROM borrowing_transactions l JOIN borrowing_requests r ON r.id=l.request_id
      WHERE l.id=$1 FOR UPDATE OF l`,[id]);
    if (loan.returned_on) throw new HttpError(409,'This loan has already been returned.');
    if (expectedFine !== undefined && expectedFine !== loan.fine_centavos) {
      throw new HttpError(409,'The fine changed. Reopen the return confirmation for the latest amount.');
    }
    const returned = await row(client,`UPDATE borrowing_transactions SET returned_on=${today},
      final_overdue_days=greatest(${today}-due_on,0),
      final_fine_centavos=greatest(${today}-due_on,0)::bigint*daily_fine_centavos
      WHERE id=$1 RETURNING id,returned_on::text,final_overdue_days,final_fine_centavos::text`,[id]);
    const book=await row(client,'UPDATE books SET available=available+1 WHERE id=$1 RETURNING id,title,available,cover_id',[loan.book_id]);
    await client.query("UPDATE notifications SET email_status='skipped' WHERE transaction_id=$1 AND email_status IN ('pending','unconfigured')",[id]);
    await audit(client,actor,'returned',id);
    await publishActivity(client,{recipientId:loan.borrower_id,kind:'returned',title:'Return recorded',
      message:BigInt(returned.final_fine_centavos)>0n
        ? book.title+' was returned. '+returned.final_overdue_days+' overdue days × '+peso(loan.daily_fine_centavos)+' per day. Final late fine: '+peso(returned.final_fine_centavos)+'.'
        : book.title+' was returned. It remains in your borrowing history.',destination:'loans',entityId:id});
    await notifyAvailability(client,book,book.available-1);
    return returned;
  });
}
