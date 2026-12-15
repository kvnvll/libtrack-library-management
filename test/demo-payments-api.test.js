import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createApp } from '../src/app.js';
import { testDatabase } from '../support/database.js';
import { hashPassword } from '../src/services/auth.js';
import { today } from '../src/services/fines.js';

async function start(db,t){
  const probe=net.createServer().listen(0,'127.0.0.1');
  await new Promise((resolve,reject)=>{probe.once('listening',resolve);probe.once('error',reject);});
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const server=createApp(db,async()=>({created:0,accepted:0}),{origin}).listen(port,'127.0.0.1');
  await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return origin;
}

test('simulated GCash API scopes ownership, updates linked fines and issues disclosed receipts',async t=>{
  const db=await testDatabase();t.after(()=>db.close());
  const password='Demo payment API test password';
  const hash=await hashPassword(password);
  await db.query(`INSERT INTO users(name,email,password_hash,role) VALUES
    ('Student','student@demo-api.invalid',$1,'borrower'),
    ('Other student','other@demo-api.invalid',$1,'borrower'),
    ('Librarian','staff@demo-api.invalid',$1,'librarian')`,[hash]);
  await db.query("INSERT INTO categories(name) VALUES('Demo API fixture')");
  await db.query("INSERT INTO books(category_id,title,author,total,available) VALUES(1,'Overdue API title','Author',1,0)");
  await db.query("INSERT INTO borrowing_requests(borrower_id,book_id,status) VALUES(1,1,'issued')");
  await db.query(`INSERT INTO borrowing_transactions(request_id,issued_on,due_on,daily_fine_centavos)
    VALUES(1,${today}-10,${today}-2,500)`);
  const origin=await start(db,t);
  async function login(email){
    const response=await fetch(origin+'/api/auth/login',{method:'POST',
      headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({email,password})});
    assert.equal(response.status,200);
    return /libtrack=[a-f0-9]{64}/.exec(response.headers.get('set-cookie'))[0];
  }
  const student=await login('student@demo-api.invalid');
  const other=await login('other@demo-api.invalid');
  const librarian=await login('staff@demo-api.invalid');
  const headers=cookie=>({Cookie:cookie,Origin:origin,'Content-Type':'application/json'});
  const startResponse=await fetch(origin+'/api/payments/demo',{method:'POST',headers:headers(student),body:'{}'});
  assert.equal(startResponse.status,201);
  const created=await startResponse.json();
  assert.equal(created.payment.status,'pending');
  assert.equal(created.checkout_url,'/gcash-checkout.html?id='+created.payment.id);
  const checkoutPage=await fetch(origin+created.checkout_url);
  assert.equal(checkoutPage.status,200);
  const checkoutMarkup=await checkoutPage.text();
  assert.match(checkoutMarkup,/<title>GCash Payment · LibTrack<\/title>/);
  assert.doesNotMatch(checkoutMarkup,/DEMO/i);
  const checkoutScript=await fetch(origin+'/js/gcash-checkout.js');
  assert.match(await checkoutScript.text(),/Confirm Payment/);
  const duplicate=await fetch(origin+'/api/payments/demo',{method:'POST',headers:headers(student),body:'{}'});
  assert.equal((await duplicate.json()).payment.id,created.payment.id);

  const qr=await fetch(origin+'/api/payments/demo/'+created.payment.id+'/qr',{headers:{Cookie:student}});
  assert.equal(qr.status,200);
  assert.equal(qr.headers.get('content-type'),'image/png');
  assert.deepEqual([...new Uint8Array(await qr.arrayBuffer()).slice(0,8)],[137,80,78,71,13,10,26,10]);

  const forged=await fetch(origin+'/api/payments/demo/'+created.payment.id+'/simulate',{method:'POST',headers:headers(student),
    body:JSON.stringify({status:'successful'})});
  assert.equal(forged.status,400);
  const hidden=await fetch(origin+'/api/payments/demo/'+created.payment.id,{headers:{Cookie:other}});
  assert.equal(hidden.status,404);
  const foreignSimulation=await fetch(origin+'/api/payments/demo/'+created.payment.id+'/simulate',{method:'POST',headers:headers(other),
    body:JSON.stringify({outcome:'successful'})});
  assert.equal(foreignSimulation.status,404);
  const staffSimulation=await fetch(origin+'/api/payments/demo/'+created.payment.id+'/simulate',{method:'POST',headers:headers(librarian),
    body:JSON.stringify({outcome:'successful'})});
  assert.equal(staffSimulation.status,403);

  const failed=await fetch(origin+'/api/payments/demo/'+created.payment.id+'/simulate',{method:'POST',headers:headers(student),
    body:JSON.stringify({outcome:'failed'})});
  assert.equal((await failed.json()).status,'failed');
  const retried=await fetch(origin+'/api/payments/demo/'+created.payment.id+'/retry',{method:'POST',headers:headers(student),body:'{}'});
  assert.equal((await retried.json()).attempt_count,2);
  const cancelled=await fetch(origin+'/api/payments/demo/'+created.payment.id+'/cancel',{method:'POST',headers:headers(student),body:'{}'});
  assert.equal((await cancelled.json()).status,'cancelled');

  const next=await fetch(origin+'/api/payments/demo',{method:'POST',headers:headers(student),body:'{}'});
  const second=await next.json();
  const success=await fetch(origin+'/api/payments/demo/'+second.payment.id+'/simulate',{method:'POST',headers:headers(student),
    body:JSON.stringify({outcome:'successful'})});
  assert.equal((await success.json()).status,'successful');
  const receipt=await fetch(origin+'/api/payments/demo/'+second.payment.id+'/receipt?download=1',{headers:{Cookie:student}});
  assert.equal(receipt.status,200);
  assert.match(receipt.headers.get('content-disposition'),/attachment; filename=libtrack-RCP-LT-GCASH-/);
  const receiptText=await receipt.text();
  assert.match(receiptText,/SIMULATED PAYMENT/);
  assert.match(receiptText,/No GCash transaction was verified and no money was transferred/);
  assert.doesNotMatch(receiptText,/DEMO/);
  const otherReceipt=await fetch(origin+'/api/payments/demo/'+second.payment.id+'/receipt',{headers:{Cookie:other}});
  assert.equal(otherReceipt.status,404);
  const librarianPayments=await fetch(origin+'/api/payments/demo',{headers:{Cookie:librarian}});
  const payments=await librarianPayments.json();
  assert.equal(payments.length,2);
  assert.deepEqual(new Set(payments.map(payment=>payment.status)),new Set(['cancelled','successful']));
  const studentPayments=await fetch(origin+'/api/payments/demo',{headers:{Cookie:student}});
  assert.equal((await studentPayments.json()).length,2);
  assert.equal((await db.query('SELECT fine_paid_centavos::text FROM borrowing_transactions')).rows[0].fine_paid_centavos,'1000');
});
