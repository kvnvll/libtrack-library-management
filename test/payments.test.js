import test from 'node:test';
import assert from 'node:assert/strict';
import { testDatabase } from '../support/database.js';
import { today } from '../src/services/fines.js';
import { listPayments, paymentReceipt } from '../src/services/payments.js';

async function paymentFixture(t){
  const db=await testDatabase();t.after(()=>db.close());
  await db.query(`INSERT INTO users(name,email,password_hash,role) VALUES
    ('Borrower','pay@fixture.invalid','unused','borrower'),
    ('Other borrower','other-pay@fixture.invalid','unused','borrower'),
    ('Librarian','staff-pay@fixture.invalid','unused','librarian')`);
  await db.query("INSERT INTO categories(name) VALUES('Payment fixture')");
  await db.query("INSERT INTO books(category_id,title,author,total,available) VALUES(1,'Fine book','Author',1,0)");
  await db.query("INSERT INTO borrowing_requests(borrower_id,book_id,status) VALUES(1,1,'issued')");
  await db.query(`INSERT INTO borrowing_transactions(request_id,issued_on,due_on,daily_fine_centavos)
    VALUES(1,${today}-10,${today}-2,500)`);
  await db.query(`INSERT INTO fine_payments(borrower_id,amount_centavos,status,provider_session_id,provider_payment_id,reference,paid_at,receipt_number)
    VALUES(1,1000,'paid','legacy-session','legacy-payment','LEGACY-REF',now(),'RCP-LEGACY')`);
  await db.query('INSERT INTO fine_payment_allocations(payment_id,transaction_id,amount_centavos) VALUES(1,1,1000)');
  await db.query("INSERT INTO fine_payments(borrower_id,amount_centavos,status,reference) VALUES(2,500,'pending','OTHER-REF')");
  return {db,borrower:{id:1,role:'borrower'},other:{id:2,role:'borrower'},librarian:{id:3,role:'librarian'}};
}

test('historical payment records and scoped receipts remain readable without checkout URLs',async t=>{
  const {db,borrower,other,librarian}=await paymentFixture(t);
  const borrowerPayments=await listPayments(db,borrower);
  assert.equal(borrowerPayments.length,1);
  assert.equal(borrowerPayments[0].reference,'LEGACY-REF');
  assert.equal(borrowerPayments[0].provider_payment_id,'legacy-payment');
  assert.equal('checkout_url' in borrowerPayments[0],false);
  assert.equal((await listPayments(db,other))[0].reference,'OTHER-REF');
  assert.equal((await listPayments(db,librarian)).length,2);

  const receipt=await paymentReceipt(db,1,borrower);
  assert.equal(receipt.receipt_number,'RCP-LEGACY');
  assert.equal(receipt.allocations[0].title,'Fine book');
  await assert.rejects(paymentReceipt(db,1,other),{status:404});
});
