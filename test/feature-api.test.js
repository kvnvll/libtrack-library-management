import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import net from 'node:net';
import { createApp } from '../src/app.js';
import { testDatabase } from '../support/database.js';
import { hashPassword } from '../src/services/auth.js';
import { today } from '../src/services/fines.js';

async function start(db,t,optionsForOrigin){
  const probe=net.createServer().listen(0,'127.0.0.1');
  await new Promise((resolve,reject)=>{probe.once('listening',resolve);probe.once('error',reject);});
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const server=createApp(db,async()=>({created:0,accepted:0}),optionsForOrigin(origin)).listen(port,'127.0.0.1');
  await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return origin;
}
test('calendar and payment APIs enforce roles, verify a signed settlement, and issue scoped receipts',async t=>{
  const db=await testDatabase();t.after(()=>db.close());
  const password='LibTrack test password';
  const hash=await hashPassword(password);
  await db.query("INSERT INTO users(name,email,password_hash,role) VALUES('Librarian','staff@api.invalid',$1,'librarian'),('Borrower','borrower@api.invalid',$1,'borrower'),('Other','other@api.invalid',$1,'borrower')",[hash]);
  await db.query("INSERT INTO categories(name) VALUES('API fixture')");
  await db.query("INSERT INTO books(category_id,title,author,total,available) VALUES(1,'Overdue fine','Author',2,1),(1,'Scheduled title','Author',1,1)");
  await db.query("INSERT INTO borrowing_requests(borrower_id,book_id,status) VALUES(2,1,'issued')");
  await db.query(`INSERT INTO borrowing_transactions(request_id,issued_on,due_on,daily_fine_centavos) VALUES(1,${today}-10,${today}-2,500)`);
  let checkoutBody;
  const webhookSecret='webhook-test-secret';
  const origin=await start(db,t,origin=>({origin,appOrigin:origin,paymongoSecretKey:'sk_test_api',paymongoWebhookSecret:webhookSecret,
    fetcher:async(_url,options)=>{checkoutBody=JSON.parse(options.body);return Response.json({data:{id:'cs_api',attributes:{checkout_url:'https://checkout.paymongo.com/api'}}});}}));
  async function login(email){
    const response=await fetch(origin+'/api/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({email,password})});
    assert.equal(response.status,200);
    return /libtrack=[a-f0-9]{64}/.exec(response.headers.get('set-cookie'))[0];
  }
  const borrower=await login('borrower@api.invalid');
  const staff=await login('staff@api.invalid');
  const headers=cookie=>({Cookie:cookie,Origin:origin,'Content-Type':'application/json'});
  const closedDate=(await db.query(`SELECT (${today}+1)::text AS date`)).rows[0].date;
  await db.query('INSERT INTO library_closures(closed_on,name,kind) VALUES($1,$2,$3)',[closedDate,'Fixture closure','closure']);
  const closedRequest=await fetch(origin+'/api/borrowing-requests',{method:'POST',headers:headers(borrower),
    body:JSON.stringify({book_ids:[2],pickup_on:closedDate})});
  assert.equal(closedRequest.status,400);
  const days=new Map((await db.query('SELECT weekday,is_open FROM library_operating_days')).rows.map(day=>[day.weekday,day.is_open]));
  const closureSet=new Set((await db.query('SELECT closed_on::text FROM library_closures')).rows.map(row=>row.closed_on));
  let pickup=new Date(closedDate+'T12:00:00Z');
  do{pickup.setUTCDate(pickup.getUTCDate()+1);}while(!days.get(pickup.getUTCDay())||closureSet.has(pickup.toISOString().slice(0,10)));
  const pickupDate=pickup.toISOString().slice(0,10),returnDate=new Date(pickup.getTime()+5*86400000).toISOString().slice(0,10);
  const requested=await fetch(origin+'/api/borrowing-requests',{method:'POST',headers:headers(borrower),
    body:JSON.stringify({book_ids:[2],pickup_on:pickupDate,expected_return_on:returnDate})});
  assert.equal(requested.status,201);
  const requestGroup=await requested.json();
  assert.equal(requestGroup.requests.length,1);
  assert.equal((await db.query('SELECT available FROM books WHERE id=2')).rows[0].available,1);
  const approved=await fetch(origin+'/api/borrowing-requests/'+requestGroup.requests[0].id,{method:'PATCH',headers:headers(staff),body:JSON.stringify({status:'approved'})});
  assert.equal(approved.status,200);
  const issued=await fetch(origin+'/api/borrowing-transactions',{method:'POST',headers:headers(staff),body:JSON.stringify({request_id:requestGroup.requests[0].id})});
  assert.equal(issued.status,201);
  assert.equal((await issued.json()).due_on,returnDate);

  const startPay=await fetch(origin+'/api/payments/gcash',{method:'POST',headers:headers(borrower),body:'{}'});
  assert.equal(startPay.status,201);
  assert.equal((await startPay.json()).checkout_url,'https://checkout.paymongo.com/api');
  assert.equal(checkoutBody.data.attributes.line_items[0].amount,1000);
  const reference=checkoutBody.data.attributes.reference_number;
  const event={data:{id:'evt_api',type:'event',attributes:{type:'checkout_session.payment.paid',livemode:false,data:{id:'cs_api',attributes:{reference_number:reference,payments:[{id:'pay_api',attributes:{status:'paid',amount:1000,currency:'PHP'}}]}}}}};
  const raw=Buffer.from(JSON.stringify(event)),timestamp=String(Math.floor(Date.now()/1000));
  const signature=createHmac('sha256',webhookSecret).update(timestamp+'.').update(raw).digest('hex');
  const webhook=await fetch(origin+'/api/payments/webhook',{method:'POST',headers:{'Content-Type':'application/json','Paymongo-Signature':`t=${timestamp},te=${signature},li=`},body:raw});
  assert.equal(webhook.status,200);
  const payments=await (await fetch(origin+'/api/payments',{headers:{Cookie:borrower}})).json();
  assert.equal(payments[0].status,'paid');
  const receipt=await fetch(origin+'/api/payments/'+payments[0].id+'/receipt',{headers:{Cookie:borrower}});
  assert.equal(receipt.status,200);
  assert.match(await receipt.text(),/Fine breakdown/);
  const other=await login('other@api.invalid');
  const hiddenReceipt=await fetch(origin+'/api/payments/'+payments[0].id+'/receipt',{headers:{Cookie:other}});
  assert.equal(hiddenReceipt.status,404);
  const forged=await fetch(origin+'/api/payments/webhook',{method:'POST',headers:{'Content-Type':'application/json','Paymongo-Signature':`t=${timestamp},te=bad,li=`},body:raw});
  assert.equal(forged.status,400);
});

