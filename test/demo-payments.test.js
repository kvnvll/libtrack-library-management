import test from 'node:test';
import assert from 'node:assert/strict';
import { testDatabase } from '../support/database.js';
import { today } from '../src/services/fines.js';
import { cancelDemoPayment, createDemoFinePayment, demoPaymentQrPayload, demoPaymentReceipt, generateDemoPaymentQr,
  getDemoFinePayment, listDemoFinePayments, retryDemoPayment, simulateDemoPayment } from '../src/services/demo-payments.js';

async function fixture(t){
  const db=await testDatabase();t.after(()=>db.close());
  await db.query(`INSERT INTO users(name,email,password_hash,role) VALUES
    ('Student','student@demo.invalid','unused','borrower'),
    ('Other student','other@demo.invalid','unused','borrower'),
    ('Librarian','staff@demo.invalid','unused','librarian')`);
  await db.query("INSERT INTO categories(name) VALUES('Demo payment fixture')");
  await db.query("INSERT INTO books(category_id,title,author,total,available) VALUES(1,'Overdue demo title','Author',1,0)");
  await db.query("INSERT INTO borrowing_requests(borrower_id,book_id,status) VALUES(1,1,'issued')");
  await db.query(`INSERT INTO borrowing_transactions(request_id,issued_on,due_on,daily_fine_centavos)
    VALUES(1,${today}-10,${today}-2,500)`);
  return {db,student:{id:1,role:'borrower'},other:{id:2,role:'borrower'},librarian:{id:3,role:'librarian'}};
}

test('DEMO payments create unique QR transactions, simulate safely, and issue scoped receipts',async t=>{
  const {db,student,other,librarian}=await fixture(t);
  const created=await createDemoFinePayment(db,student);
  const payment=created.payment;
  assert.equal(created.created,true);
  assert.equal(payment.amount_centavos,'1000');
  assert.equal(payment.status,'pending');
  assert.match(payment.reference,/^LT-GCASH-[A-F0-9]{32}$/);
  assert.equal(payment.related_fines[0].title,'Overdue demo title');
  assert.match(demoPaymentQrPayload(payment.reference),/^LIBTRACK-SIMULATED\|NO-MONEY-TRANSFER\|/);

  const duplicate=await createDemoFinePayment(db,student);
  assert.equal(duplicate.created,false);
  assert.equal(duplicate.payment.id,payment.id);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM demo_fine_payments')).rows[0].count,1);

  const qr=await generateDemoPaymentQr(db,payment.id,student);
  assert.deepEqual([...qr.qr.subarray(0,8)],[137,80,78,71,13,10,26,10]);
  assert.equal(qr.payment.reference,payment.reference);
  await assert.rejects(getDemoFinePayment(db,payment.id,other),{status:404});
  await assert.rejects(demoPaymentReceipt(db,payment.id,other),{status:404});

  const successful=await simulateDemoPayment(db,payment.id,student,'successful');
  assert.equal(successful.status,'successful');
  assert.match(successful.receipt_number,/^RCP-LT-GCASH-/);
  assert.equal((await demoPaymentReceipt(db,payment.id,student)).receipt_number,successful.receipt_number);
  assert.deepEqual(await simulateDemoPayment(db,payment.id,student,'successful'),successful);
  await assert.rejects(simulateDemoPayment(db,payment.id,student,'failed'),{status:409});
  await assert.rejects(simulateDemoPayment(db,payment.id,librarian,'successful'),{status:403});
  assert.equal((await db.query('SELECT fine_paid_centavos::text FROM borrowing_transactions WHERE id=1')).rows[0].fine_paid_centavos,'1000');
  assert.equal((await db.query("SELECT count(*)::int AS count FROM activity_notifications WHERE audience_role='librarian' AND kind='demo_payment_successful'")).rows[0].count,1);

  const failedPayment=(await createDemoFinePayment(db,student)).payment;
  assert.equal((await simulateDemoPayment(db,failedPayment.id,student,'failed')).status,'failed');
  const retried=await retryDemoPayment(db,failedPayment.id,student);
  assert.equal(retried.status,'pending');
  assert.equal(retried.attempt_count,2);
  assert.equal((await simulateDemoPayment(db,failedPayment.id,student,'failed')).status,'failed');
  const another=(await createDemoFinePayment(db,student)).payment;
  await assert.rejects(retryDemoPayment(db,failedPayment.id,student),{status:409});
  assert.equal((await cancelDemoPayment(db,failedPayment.id,student)).status,'cancelled');
  await assert.rejects(demoPaymentReceipt(db,failedPayment.id,student),{status:409});

  const secondQr=await generateDemoPaymentQr(db,another.id,student);
  assert.notDeepEqual(secondQr.qr,qr.qr);
  assert.notEqual(secondQr.payment.reference,payment.reference);
  assert.equal((await listDemoFinePayments(db,student)).length,3);
  assert.equal((await listDemoFinePayments(db,other)).length,0);
  assert.equal((await listDemoFinePayments(db,librarian)).length,3);
});

test('expired simulated checkout cannot change the fine balance',async t=>{
  const {db,student}=await fixture(t);
  const {payment}=await createDemoFinePayment(db,student);
  await db.query("UPDATE demo_fine_payments SET created_at=now()-interval '11 minutes' WHERE id=$1",[payment.id]);
  await assert.rejects(simulateDemoPayment(db,payment.id,student,'successful'),{status:409});
  assert.equal((await db.query('SELECT fine_paid_centavos::text FROM borrowing_transactions WHERE id=1')).rows[0].fine_paid_centavos,'0');
});

test('DEMO payment without fines uses an explicitly labeled sample fee',async t=>{
  const {db,student}=await fixture(t);
  await db.query('UPDATE borrowing_transactions SET returned_on='+today);
  await db.query('UPDATE borrowing_transactions SET fine_paid_centavos=1000');
  const {payment}=await createDemoFinePayment(db,student);
  assert.equal(payment.amount_centavos,'1000');
  assert.match(payment.description,/Sample library fee \(simulated GCash payment\)/);
  assert.deepEqual(payment.related_fines,[]);
});
