import { transaction } from '../db/index.js';
import { HttpError, row } from '../utils/errors.js';
import { fineAmount, today } from './fines.js';
import { publishActivity } from './activity-notifications.js';
import { cancelPendingDemoPaymentForBorrower, cancelDemoPaymentsForLostBookFee } from './demo-payments.js';
import { audit, notifyAvailability } from './circulation.js';

const lostBookSelect=`SELECT report.id,report.transaction_id,report.borrower_id,report.status,report.explanation,
  report.reported_at,report.cancellation_requested_at,report.reviewed_by,report.reviewed_at,
  report.administrative_notes,report.book_recovered,u.name AS student_name,b.title,b.author,b.isbn,
  l.issued_on::text,l.due_on::text,l.lost_on::text,l.returned_on::text,
  fee.id AS fee_id,fee.amount_centavos::text AS replacement_fee_centavos,fee.status AS fee_status,
  fee.created_at AS fee_created_at,fee.paid_at,fee.payment_id
  FROM lost_book_reports report
  JOIN borrowing_transactions l ON l.id=report.transaction_id
  JOIN borrowing_requests request ON request.id=l.request_id
  JOIN books b ON b.id=request.book_id
  JOIN users u ON u.id=report.borrower_id
  LEFT JOIN lost_book_fees fee ON fee.report_id=report.id`;

async function getReport(db,id){
  return row(db,lostBookSelect+' WHERE report.id=$1',[id]);
}

export async function listLostBookReports(db,user){
  const own=user.role==='borrower';
  return (await db.query(lostBookSelect+(own?' WHERE report.borrower_id=$1':'')+
    ' ORDER BY report.reported_at DESC,report.id DESC',own?[user.id]:[])).rows;
}

export async function reportLostBook(db,borrower,transactionId,explanation=''){
  if(borrower.role!=='borrower')throw new HttpError(403,'Only students can report a lost book.');
  return transaction(db,async client=>{
    await row(client,"SELECT id FROM users WHERE id=$1 AND role='borrower' AND enabled FOR UPDATE",[borrower.id]);
    const loan=await row(client,`SELECT l.id,l.returned_on,l.lost_on,b.title
      FROM borrowing_transactions l JOIN borrowing_requests r ON r.id=l.request_id
      JOIN books b ON b.id=r.book_id WHERE l.id=$1 AND r.borrower_id=$2 FOR UPDATE OF l`,
    [transactionId,borrower.id]);
    if(loan.returned_on||loan.lost_on)throw new HttpError(409,'Only an active loan can be reported lost.');
    const existing=await client.query('SELECT id FROM lost_book_reports WHERE transaction_id=$1',[transactionId]);
    if(existing.rows.length)throw new HttpError(409,'A lost-book report already exists for this loan.');
    const report=await row(client,`INSERT INTO lost_book_reports(transaction_id,borrower_id,explanation)
      VALUES($1,$2,$3) RETURNING id,status`,[transactionId,borrower.id,explanation]);
    await audit(client,borrower.id,'lost_book_reported',report.id);
    await publishActivity(client,{audience:'librarian',kind:'lost_book_reported',title:'Lost book reported',
      message:borrower.name+' reported '+loan.title+' lost. Review the report and determine any replacement fee.',
      destination:'loans',entityId:report.id});
    await publishActivity(client,{recipientId:borrower.id,kind:'lost_book_reported',title:'Lost-book report submitted',
      message:'Your report for '+loan.title+' is awaiting librarian review.',destination:'loans',entityId:report.id});
    return report;
  }).then(report=>getReport(db,report.id));
}

export async function requestLostBookCancellation(db,borrower,reportId){
  if(borrower.role!=='borrower')throw new HttpError(403,'Only students can request report cancellation.');
  const updated=await transaction(db,async client=>{
    await row(client,"SELECT id FROM users WHERE id=$1 AND role='borrower' AND enabled FOR UPDATE",[borrower.id]);
    const report=await row(client,'SELECT id,transaction_id,status FROM lost_book_reports WHERE id=$1 AND borrower_id=$2 FOR UPDATE',
      [reportId,borrower.id]);
    if(report.status!=='pending_review')throw new HttpError(409,'Only a report pending review can be cancelled.');
    await client.query(`UPDATE lost_book_reports SET status='cancellation_requested',
      cancellation_requested_at=now() WHERE id=$1`,[reportId]);
    const book=await row(client,`SELECT b.title FROM borrowing_transactions l
      JOIN borrowing_requests r ON r.id=l.request_id JOIN books b ON b.id=r.book_id WHERE l.id=$1`,
    [report.transaction_id]);
    await audit(client,borrower.id,'lost_book_cancellation_requested',reportId);
    await publishActivity(client,{audience:'librarian',kind:'lost_book_cancellation_requested',
      title:'Lost-book report cancellation requested',
      message:borrower.name+' says '+book.title+' may have been found. Review the cancellation request.',
      destination:'loans',entityId:reportId});
    await publishActivity(client,{recipientId:borrower.id,kind:'lost_book_cancellation_requested',
      title:'Cancellation request submitted',message:'A librarian will review your request for '+book.title+'.',
      destination:'loans',entityId:reportId});
    return reportId;
  });
  return getReport(db,updated);
}

export async function requestLostBookRecovery(db,borrower,reportId){
  if(borrower.role!=='borrower')throw new HttpError(403,'Only students can report a recovered book.');
  const updated=await transaction(db,async client=>{
    await row(client,"SELECT id FROM users WHERE id=$1 AND role='borrower' AND enabled FOR UPDATE",[borrower.id]);
    const report=await row(client,`SELECT report.id,report.transaction_id,report.status,fee.id AS fee_id,fee.status AS fee_status,
      b.title FROM lost_book_reports report JOIN lost_book_fees fee ON fee.report_id=report.id
      JOIN borrowing_transactions l ON l.id=report.transaction_id JOIN borrowing_requests r ON r.id=l.request_id
      JOIN books b ON b.id=r.book_id WHERE report.id=$1 AND report.borrower_id=$2 FOR UPDATE OF report,fee`,
    [reportId,borrower.id]);
    if(report.status!=='approved'||report.fee_status!=='due')
      throw new HttpError(409,'Only an approved, unpaid replacement fee can be reviewed as recovered.');
    await cancelDemoPaymentsForLostBookFee(client,report.fee_id,
      'The student reported this book recovered. Wait for librarian review before starting a replacement-fee payment.');
    await client.query(`UPDATE lost_book_reports SET status='reversal_requested',recovery_requested_at=now()
      WHERE id=$1`,[reportId]);
    await audit(client,borrower.id,'lost_book_recovery_requested',reportId);
    await publishActivity(client,{audience:'librarian',kind:'lost_book_recovery_requested',
      title:'Recovered book reported',message:borrower.name+' reported '+report.title+
        ' found before the replacement fee was paid. Review whether to reverse the charge.',
      destination:'loans',entityId:reportId});
    await publishActivity(client,{recipientId:borrower.id,kind:'lost_book_recovery_requested',
      title:'Recovery review requested',message:'A librarian will review the recovered copy and replacement fee for '+report.title+'.',
      destination:'loans',entityId:reportId});
    return reportId;
  });
  return getReport(db,updated);
}

export async function reviewLostBookReport(db,librarian,reportId,{decision,replacementFeeCentavos,notes='',bookRecovered=false}){
  if(librarian.role!=='librarian')throw new HttpError(403,'Only librarians can review lost-book reports.');
  if(!['approved','rejected','cancelled','retain_fee','reversed'].includes(decision))
    throw new HttpError(400,'Choose an available lost-book review decision.');
  if(decision==='approved'&&(!Number.isSafeInteger(replacementFeeCentavos)||replacementFeeCentavos<1||replacementFeeCentavos>100000000))
    throw new HttpError(400,'Set a replacement fee from ₱0.01 to ₱1,000,000.00.');
  const updated=await transaction(db,async client=>{
    const owner=await row(client,'SELECT borrower_id FROM lost_book_reports WHERE id=$1',[reportId]);
    await row(client,"SELECT id FROM users WHERE id=$1 AND role='borrower' FOR UPDATE",[owner.borrower_id]);
    const report=await row(client,`SELECT report.*,l.id AS loan_id,l.returned_on,l.lost_on,
      r.book_id,b.title FROM lost_book_reports report
      JOIN borrowing_transactions l ON l.id=report.transaction_id
      JOIN borrowing_requests r ON r.id=l.request_id
      JOIN books b ON b.id=r.book_id WHERE report.id=$1 FOR UPDATE OF report,l`,
    [reportId]);
    const reviewer=await row(client,"SELECT id FROM users WHERE id=$1 AND role='librarian' AND enabled",[librarian.id]);
    if(decision==='approved'){
      if(!['pending_review','cancellation_requested'].includes(report.status))
        throw new HttpError(409,'Only an unreviewed lost-book report can be approved.');
      const book=await row(client,'SELECT id,total,available FROM books WHERE id=$1 FOR UPDATE',[report.book_id]);
      if(book.total<1||book.available>book.total-1)
        throw new HttpError(409,'The inventory count cannot be reduced safely for this lost copy.');
      await cancelPendingDemoPaymentForBorrower(client,report.borrower_id,
        'The library balance changed after this checkout was created. Start a new checkout to see the current balance.');
      await client.query(`UPDATE borrowing_transactions SET lost_on=${today},
        final_overdue_days=greatest(${today}-due_on,0),
        final_fine_centavos=greatest(${today}-due_on,0)::bigint*daily_fine_centavos
        WHERE id=$1`,[report.loan_id]);
      await client.query('UPDATE books SET total=total-1 WHERE id=$1',[report.book_id]);
      await client.query(`UPDATE lost_book_reports SET status='approved',reviewed_by=$2,reviewed_at=now(),
        administrative_notes=$3,book_recovered=false WHERE id=$1`,[reportId,reviewer.id,notes]);
      await client.query(`INSERT INTO lost_book_fees(report_id,borrower_id,amount_centavos,created_by)
        VALUES($1,$2,$3,$4)`,[reportId,report.borrower_id,replacementFeeCentavos,reviewer.id]);
      await client.query("UPDATE notifications SET email_status='skipped' WHERE transaction_id=$1 AND email_status IN ('pending','unconfigured')",
        [report.loan_id]);
      await audit(client,librarian.id,'lost_book_approved',reportId);
      await publishActivity(client,{recipientId:report.borrower_id,kind:'lost_book_approved',
        title:'Lost-book report approved',message:report.title+' was confirmed lost. A replacement fee of ₱'+
          (replacementFeeCentavos/100).toFixed(2)+' is due.',destination:'loans',entityId:reportId});
      await publishActivity(client,{audience:'librarian',kind:'lost_book_approved',
        title:'Lost-book report approved',message:report.title+' was confirmed lost and its replacement fee was recorded.',
        destination:'loans',entityId:reportId});
    }else if(decision==='rejected'){
      if(!['pending_review','cancellation_requested'].includes(report.status))
        throw new HttpError(409,'Only an unreviewed lost-book report can be rejected.');
      await client.query(`UPDATE lost_book_reports SET status='rejected',reviewed_by=$2,reviewed_at=now(),
        administrative_notes=$3 WHERE id=$1`,[reportId,reviewer.id,notes]);
      await audit(client,librarian.id,'lost_book_rejected',reportId);
      await publishActivity(client,{recipientId:report.borrower_id,kind:'lost_book_rejected',
        title:'Lost-book report rejected',message:'Your report for '+report.title+' was rejected.'+(notes?' Librarian note: '+notes:''),
        destination:'loans',entityId:reportId});
    }else if(decision==='cancelled'){
      if(report.status!=='cancellation_requested')
        throw new HttpError(409,'The student has not requested cancellation of this report.');
      await client.query(`UPDATE lost_book_reports SET status='cancelled',reviewed_by=$2,reviewed_at=now(),
        administrative_notes=$3 WHERE id=$1`,[reportId,reviewer.id,notes]);
      await audit(client,librarian.id,'lost_book_cancelled',reportId);
      await publishActivity(client,{recipientId:report.borrower_id,kind:'lost_book_cancelled',
        title:'Lost-book report cancelled',message:'The cancellation request for '+report.title+' was approved.',
        destination:'loans',entityId:reportId});
    }else if(decision==='retain_fee'){
      if(report.status!=='reversal_requested')
        throw new HttpError(409,'The student has not requested review of a recovered book.');
      await client.query(`UPDATE lost_book_reports SET status='approved',reviewed_by=$2,reviewed_at=now(),
        administrative_notes=$3 WHERE id=$1`,[reportId,reviewer.id,notes]);
      await audit(client,librarian.id,'lost_book_recovery_declined',reportId);
      await publishActivity(client,{recipientId:report.borrower_id,kind:'lost_book_recovery_declined',
        title:'Replacement fee remains due',message:'The librarian reviewed the recovered-book request for '+report.title+
          ' and kept the replacement fee due.'+(notes?' Librarian note: '+notes:''),
        destination:'loans',entityId:reportId});
    }else{
      if(!['approved','reversal_requested'].includes(report.status))
        throw new HttpError(409,'Only an approved, unpaid replacement fee can be reversed.');
      const fee=await row(client,'SELECT * FROM lost_book_fees WHERE report_id=$1 FOR UPDATE',[reportId]);
      if(fee.status!=='due')throw new HttpError(409,'A paid or previously reversed replacement fee cannot be reversed.');
      await cancelDemoPaymentsForLostBookFee(client,fee.id,
        'This replacement fee was reversed by the librarian. Start a new checkout for any remaining balance.');
      await client.query(`UPDATE lost_book_fees SET status='reversed',reversed_at=now(),reversed_by=$2
        WHERE id=$1`,[fee.id,reviewer.id]);
      await client.query(`UPDATE lost_book_reports SET status='reversed',reviewed_by=$2,reviewed_at=now(),
        administrative_notes=$3,book_recovered=$4 WHERE id=$1`,
      [reportId,reviewer.id,notes,bookRecovered]);
      if(bookRecovered){
        const returned=await row(client,`UPDATE borrowing_transactions SET returned_on=${today},
          final_overdue_days=greatest(${today}-due_on,0),
          final_fine_centavos=greatest(${today}-due_on,0)::bigint*daily_fine_centavos
          WHERE id=$1 AND returned_on IS NULL RETURNING id`,[report.loan_id]);
        const book=await row(client,'UPDATE books SET total=total+1,available=available+1 WHERE id=$1 RETURNING id,title,available,cover_id',
          [report.book_id]);
        await notifyAvailability(client,book,book.available-1);
        await client.query("UPDATE notifications SET email_status='skipped' WHERE transaction_id=$1 AND email_status IN ('pending','unconfigured')",
          [returned.id]);
      }
      await audit(client,librarian.id,'lost_book_reversed',reportId);
      await publishActivity(client,{recipientId:report.borrower_id,kind:'lost_book_reversed',
        title:'Replacement fee reversed',message:report.title+' replacement fee was reversed.'+
          (bookRecovered?' The recovered copy was returned to inventory.':''),
        destination:'loans',entityId:reportId});
    }
    if(decision!=='reversed'){
      await client.query('UPDATE lost_book_reports SET reviewed_by=$2,reviewed_at=now(),administrative_notes=$3 WHERE id=$1',
        [reportId,reviewer.id,notes]);
    }
    return reportId;
  });
  return getReport(db,updated);
}
