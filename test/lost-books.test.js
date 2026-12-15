import test from 'node:test';
import assert from 'node:assert/strict';
import { testDatabase } from '../support/database.js';
import { createDemoFinePayment, demoPaymentReceipt, retryDemoPayment, simulateDemoPayment } from '../src/services/demo-payments.js';
import { listCirculation, requestBook, returnBook, today } from '../src/services/circulation.js';
import { listLostBookReports, reportLostBook, requestLostBookCancellation, requestLostBookRecovery,
  reviewLostBookReport } from '../src/services/lost-books.js';

async function fixture(t,{dueOffset=-2,total=2,available=1}={}){
  const db=await testDatabase();t.after(()=>db.close());
  await db.query(`INSERT INTO users(name,email,password_hash,role) VALUES
    ('Student','student@lost.invalid','unused','borrower'),
    ('Other student','other@lost.invalid','unused','borrower'),
    ('Librarian','staff@lost.invalid','unused','librarian')`);
  await db.query("INSERT INTO categories(name) VALUES('Lost book fixture')");
  await db.query('INSERT INTO books(category_id,title,author,isbn,total,available) VALUES(1,$1,$2,$3,$4,$5)',
    ['Lost copy title','Fixture author','9780306406157',total,available]);
  await db.query("INSERT INTO borrowing_requests(borrower_id,book_id,status) VALUES(1,1,'issued')");
  await db.query(`INSERT INTO borrowing_transactions(request_id,issued_on,due_on,daily_fine_centavos)
    VALUES(1,${today}-10,${today}+$1::int,500)`,[dueOffset]);
  return {db,student:{id:1,role:'borrower',name:'Student'},other:{id:2,role:'borrower',name:'Other student'},
    librarian:{id:3,role:'librarian',name:'Librarian'}};
}

test('lost reports require ownership, librarian approval and one fee paid through simulated GCash',async t=>{
  const {db,student,other,librarian}=await fixture(t);
  const report=await reportLostBook(db,student,1,'I misplaced the book during a move.');
  assert.equal(report.status,'pending_review');
  assert.equal(report.explanation,'I misplaced the book during a move.');
  assert.equal((await listCirculation(db,student,true))[0].status,'lost_pending_review');
  assert.equal((await listLostBookReports(db,other)).length,0);
  await assert.rejects(reportLostBook(db,other,1),{status:404});
  await assert.rejects(reportLostBook(db,student,1),{status:409});
  assert.equal((await db.query("SELECT count(*)::int AS count FROM activity_notifications WHERE audience_role='librarian' AND kind='lost_book_reported'")).rows[0].count,1);

  const approved=await reviewLostBookReport(db,librarian,report.id,{
    decision:'approved',replacementFeeCentavos:8000,notes:'Replacement cost confirmed.'
  });
  assert.equal(approved.status,'approved');
  assert.equal(approved.replacement_fee_centavos,'8000');
  assert.equal(approved.fee_status,'due');
  assert.equal(approved.administrative_notes,'Replacement cost confirmed.');
  assert.equal((await db.query('SELECT total,available FROM books WHERE id=1')).rows[0].total,1);
  assert.equal((await db.query('SELECT available FROM books WHERE id=1')).rows[0].available,1);
  const lostLoan=(await listCirculation(db,student,true))[0];
  assert.equal(lostLoan.status,'lost');
  assert.equal(lostLoan.fine_centavos,'1000');
  await db.query(`UPDATE borrowing_transactions SET issued_on=${today}-60,due_on=${today}-50 WHERE id=1`);
  assert.equal((await listCirculation(db,student,true))[0].fine_centavos,'1000','lost-loan fine stops changing after approval');
  assert.ok(await requestBook(db,student.id,1),'lost copy no longer occupies a loan slot');
  await assert.rejects(reviewLostBookReport(db,librarian,report.id,{
    decision:'approved',replacementFeeCentavos:9000
  }),{status:409});

  const {payment}=await createDemoFinePayment(db,student);
  assert.equal(payment.amount_centavos,'9000');
  assert.equal(payment.related_fines[0].title,'Lost copy title');
  assert.equal(payment.related_lost_book_fees[0].title,'Lost copy title');
  assert.match(payment.description,/Lost Book Replacement Fee/);
  assert.equal((await simulateDemoPayment(db,payment.id,student,'failed')).status,'failed');
  assert.equal((await db.query('SELECT status FROM lost_book_fees WHERE report_id=$1',[report.id])).rows[0].status,'due');
  assert.equal((await retryDemoPayment(db,payment.id,student)).status,'pending');
  const paid=await simulateDemoPayment(db,payment.id,student,'successful');
  assert.equal(paid.status,'successful');
  assert.equal(paid.related_lost_book_fees[0].amount_centavos,'8000');
  assert.equal((await demoPaymentReceipt(db,payment.id,student)).receipt_number,paid.receipt_number);
  assert.equal((await db.query('SELECT status,payment_id FROM lost_book_fees WHERE report_id=$1',[report.id])).rows[0].status,'paid');
  assert.equal((await db.query('SELECT fine_paid_centavos::text FROM borrowing_transactions WHERE id=1')).rows[0].fine_paid_centavos,'1000');
  await assert.rejects(reviewLostBookReport(db,librarian,report.id,{decision:'reversed',bookRecovered:true}),{status:409});
});

test('cancellation requests require librarian review and rejection leaves inventory untouched',async t=>{
  const {db,student,librarian}=await fixture(t,{dueOffset:2});
  const report=await reportLostBook(db,student,1);
  const requested=await requestLostBookCancellation(db,student,report.id);
  assert.equal(requested.status,'cancellation_requested');
  await assert.rejects(requestLostBookCancellation(db,student,report.id),{status:409});
  await assert.rejects(reviewLostBookReport(db,librarian,report.id,{decision:'approved'}),{status:400});
  const cancelled=await reviewLostBookReport(db,librarian,report.id,{
    decision:'cancelled',notes:'Book was returned to the student.'
  });
  assert.equal(cancelled.status,'cancelled');
  assert.equal((await db.query('SELECT total,available FROM books WHERE id=1')).rows[0].total,2);
  assert.equal((await listCirculation(db,student,true))[0].status,'borrowed');
  await assert.rejects(requestBook(db,student.id,1),{status:409});
  await returnBook(db,librarian.id,1);
  assert.equal((await db.query('SELECT available FROM books WHERE id=1')).rows[0].available,2);

  await db.query("INSERT INTO books(category_id,title,author,total,available) VALUES(1,'Rejected copy','Fixture author',1,0)");
  await db.query("INSERT INTO borrowing_requests(borrower_id,book_id,status) VALUES(1,2,'issued')");
  await db.query(`INSERT INTO borrowing_transactions(request_id,issued_on,due_on,daily_fine_centavos)
    VALUES(2,${today},${today}+7,0)`);
  const rejectedReport=await reportLostBook(db,student,2);
  const rejected=await reviewLostBookReport(db,librarian,rejectedReport.id,{decision:'rejected',notes:'Please return the copy.'});
  assert.equal(rejected.status,'rejected');
  assert.equal(rejected.fee_id,null);
  assert.equal((await db.query('SELECT total,available FROM books WHERE id=2')).rows[0].total,1);
});

test('reversing an unpaid fee cancels checkout and restores inventory only when recovered',async t=>{
  const {db,student,librarian}=await fixture(t,{dueOffset:7});
  const report=await reportLostBook(db,student,1);
  await reviewLostBookReport(db,librarian,report.id,{decision:'approved',replacementFeeCentavos:4500});
  const firstPayment=(await createDemoFinePayment(db,student)).payment;
  assert.equal(firstPayment.amount_centavos,'4500');
  const recovery=await requestLostBookRecovery(db,student,report.id);
  assert.equal(recovery.status,'reversal_requested');
  assert.equal((await db.query('SELECT status FROM demo_fine_payments WHERE id=$1',[firstPayment.id])).rows[0].status,'cancelled');
  const retained=await reviewLostBookReport(db,librarian,report.id,{decision:'retain_fee',notes:'Copy was not returned.'});
  assert.equal(retained.status,'approved');
  const payment=(await createDemoFinePayment(db,student)).payment;
  const secondRecovery=await requestLostBookRecovery(db,student,report.id);
  assert.equal(secondRecovery.status,'reversal_requested');
  const reversed=await reviewLostBookReport(db,librarian,report.id,{
    decision:'reversed',notes:'Student returned the recovered copy.',bookRecovered:true
  });
  const expectedToday=(await db.query(`SELECT ${today}::text AS today`)).rows[0].today;
  assert.equal(reversed.status,'reversed');
  assert.equal(reversed.fee_status,'reversed');
  assert.equal(reversed.book_recovered,true);
  assert.equal(reversed.returned_on,expectedToday);
  assert.deepEqual((await db.query('SELECT status FROM demo_fine_payments ORDER BY id')).rows.map(row=>row.status),['cancelled','cancelled']);
  assert.deepEqual((await db.query('SELECT total,available FROM books WHERE id=1')).rows[0],{total:2,available:2});
  assert.equal((await listCirculation(db,student,true))[0].status,'returned');
  await assert.rejects(simulateDemoPayment(db,payment.id,student,'successful'),{status:409});
});
