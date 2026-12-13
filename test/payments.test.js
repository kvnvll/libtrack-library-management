import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { testDatabase } from '../support/database.js';
import { cancelFineCheckout, createFineCheckout, listPayments, paymentReceipt, processPaymentWebhook, refreshPaymentFromProvider, verifyPaymongoSignature } from '../src/services/payments.js';
import { today } from '../src/services/fines.js';

async function paymentFixture(t){
  const db=await testDatabase();t.after(()=>db.close());
  await db.query("INSERT INTO users(name,email,password_hash) VALUES('Borrower','pay@fixture.invalid','unused')");
  await db.query("INSERT INTO categories(name) VALUES('Payment fixture')");
  await db.query("INSERT INTO books(category_id,title,author,total,available) VALUES(1,'Fine book','Author',1,0)");
  await db.query("INSERT INTO borrowing_requests(borrower_id,book_id,status) VALUES(1,1,'issued')");
  await db.query(`INSERT INTO borrowing_transactions(request_id,issued_on,due_on,daily_fine_centavos) VALUES(1,${today}-10,${today}-2,500)`);
  return {db,user:{id:1,role:'borrower'},secretKey:'sk_test_fixture',webhookSecret:'whsec_fixture'};
}
function successEvent(reference,sessionId,amount,paymentId='pay_fixture',eventId='evt_fixture'){
  return {data:{id:eventId,type:'event',attributes:{type:'checkout_session.payment.paid',livemode:false,data:{
    id:sessionId,attributes:{reference_number:reference,payments:[{id:paymentId,attributes:{status:'paid',amount,currency:'PHP'}}]}
  }}}};
}

test('PayMongo checkout calculates amount, signed webhook settles once and issues receipt',async t=>{
  const {db,user,secretKey,webhookSecret}=await paymentFixture(t);
  let submitted;
  const result=await createFineCheckout(db,user,{secretKey,webhookSecret,appOrigin:'https://libtrack.example',fetcher:async(_url,options)=>{
    submitted=JSON.parse(options.body);
    return Response.json({data:{id:'cs_fixture',attributes:{checkout_url:'https://checkout.paymongo.com/fixture',expires_at:1900000000}}});
  }});
  assert.equal(submitted.data.attributes.line_items[0].amount,1000);
  assert.deepEqual(submitted.data.attributes.payment_method_types,['gcash']);
  assert.match(submitted.data.attributes.reference_number,/^LIBTRACK-/);
  assert.equal(result.checkout_url,'https://checkout.paymongo.com/fixture');
  assert.equal((await listPayments(db,user))[0].status,'pending');
  const event=successEvent(submitted.data.attributes.reference_number,'cs_fixture',1000);
  const raw=Buffer.from(JSON.stringify(event)),timestamp=String(Math.floor(Date.now()/1000));
  const signature=createHmac('sha256',webhookSecret).update(timestamp+'.').update(raw).digest('hex');
  assert.equal(verifyPaymongoSignature(raw,`t=${timestamp},te=${signature},li=`,webhookSecret),true);
  assert.equal(verifyPaymongoSignature(Buffer.from(raw.toString()+' '),`t=${timestamp},te=${signature},li=`,webhookSecret),false);
  assert.deepEqual(await processPaymentWebhook(db,event),{processed:true});
  assert.deepEqual(await processPaymentWebhook(db,event),{duplicate:true});
  assert.deepEqual(await processPaymentWebhook(db,successEvent(submitted.data.attributes.reference_number,'cs_fixture',1000,'pay_second','evt_second')),{duplicate:true});
  assert.equal((await db.query('SELECT fine_paid_centavos::text FROM borrowing_transactions WHERE id=1')).rows[0].fine_paid_centavos,'1000');
  const payments=await listPayments(db,user);
  assert.equal(payments[0].status,'paid');
  assert.equal(payments[0].provider_payment_id,'pay_fixture');
  const receipt=await paymentReceipt(db,payments[0].id,user);
  assert.equal(receipt.receipt_number,'RCP-'+receipt.reference);
  await assert.rejects(createFineCheckout(db,user,{secretKey,webhookSecret,appOrigin:'https://libtrack.example',fetcher:async()=>{throw Error('should not call provider');}}),{status:409});
});

test('failed checkout is not settled and can be retried; mismatched webhook does not settle',async t=>{
  const {db,user,secretKey,webhookSecret}=await paymentFixture(t);
  await assert.rejects(createFineCheckout(db,user,{secretKey,webhookSecret,appOrigin:'https://libtrack.example',fetcher:async()=>{throw Error('provider unavailable');}}),{status:502});
  assert.equal((await listPayments(db,user))[0].status,'failed');
  const started=await createFineCheckout(db,user,{secretKey,webhookSecret,appOrigin:'https://libtrack.example',fetcher:async()=>Response.json({data:{id:'cs_retry',attributes:{checkout_url:'https://checkout.paymongo.com/retry'}}})});
  const payment=(await listPayments(db,user))[0];
  const bad=successEvent(payment.reference,'cs_retry',999);
  assert.deepEqual(await processPaymentWebhook(db,bad),{ignored:true});
  assert.equal((await listPayments(db,user))[0].status,'pending');
  assert.equal(started.payment_id,payment.id);
});

test('pending checkout stays pending until provider refresh; expiry and failure release reserved fine allocations',async t=>{
  const {db,user,secretKey,webhookSecret}=await paymentFixture(t);
  await createFineCheckout(db,user,{secretKey,webhookSecret,appOrigin:'https://libtrack.example',fetcher:async()=>Response.json({data:{id:'cs_state',attributes:{checkout_url:'https://checkout.paymongo.com/state'}}})});
  const pending=await refreshPaymentFromProvider(db,1,user,{secretKey,fetcher:async()=>Response.json({data:{id:'cs_state',attributes:{status:'active',livemode:false,payments:[]}}})});
  assert.equal(pending.status,'pending');
  const failedAttempt=await refreshPaymentFromProvider(db,1,user,{secretKey,fetcher:async()=>Response.json({data:{id:'cs_state',attributes:{status:'active',livemode:false,payments:[{id:'pay_failed',attributes:{status:'failed'}}]}}})});
  assert.equal(failedAttempt.status,'failed');
  const reused=await createFineCheckout(db,user,{secretKey,webhookSecret,appOrigin:'https://libtrack.example',fetcher:async()=>{throw Error('must reuse active provider session');}});
  assert.equal(reused.checkout_url,'https://checkout.paymongo.com/state');
  const canceled=await cancelFineCheckout(db,1,user,{secretKey,fetcher:async()=>Response.json({data:{id:'cs_state',attributes:{status:'expired'}}})});
  assert.equal(canceled.status,'expired');
  const expired=await refreshPaymentFromProvider(db,1,user,{secretKey,fetcher:async()=>Response.json({data:{id:'cs_state',attributes:{status:'expired',livemode:false,payments:[]}}})});
  assert.equal(expired.status,'expired');
  await createFineCheckout(db,user,{secretKey,webhookSecret,appOrigin:'https://libtrack.example',fetcher:async()=>Response.json({data:{id:'cs_fail',attributes:{checkout_url:'https://checkout.paymongo.com/fail'}}})});
  const failed={data:{id:'evt_fail',type:'event',attributes:{type:'checkout_session.payment.failed',livemode:false,data:{id:'cs_fail',attributes:{reference_number:(await listPayments(db,user))[0].reference}}}}};
  assert.deepEqual(await processPaymentWebhook(db,failed),{processed:true});
  assert.equal((await listPayments(db,user))[0].status,'failed');
  assert.equal((await db.query('SELECT fine_paid_centavos::text FROM borrowing_transactions WHERE id=1')).rows[0].fine_paid_centavos,'0');
});

