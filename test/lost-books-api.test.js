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

test('lost-book API enforces ownership and librarian decisions, then settles the fee in GCash history',async t=>{
  const db=await testDatabase();t.after(()=>db.close());
  const password='Lost book API test password';
  const hash=await hashPassword(password);
  await db.query(`INSERT INTO users(name,email,password_hash,role) VALUES
    ('Student','student@lost-api.invalid',$1,'borrower'),
    ('Other student','other@lost-api.invalid',$1,'borrower'),
    ('Librarian','staff@lost-api.invalid',$1,'librarian')`,[hash]);
  await db.query("INSERT INTO categories(name) VALUES('Lost API fixture')");
  await db.query("INSERT INTO books(category_id,title,author,isbn,total,available) VALUES(1,'Lost API title','API author','9780306406157',1,0)");
  await db.query("INSERT INTO borrowing_requests(borrower_id,book_id,status) VALUES(1,1,'issued')");
  await db.query(`INSERT INTO borrowing_transactions(request_id,issued_on,due_on,daily_fine_centavos)
    VALUES(1,${today},${today}+7,0)`);
  const origin=await start(db,t);
  async function login(email){
    const response=await fetch(origin+'/api/auth/login',{method:'POST',
      headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({email,password})});
    assert.equal(response.status,200);
    return /libtrack=[a-f0-9]{64}/.exec(response.headers.get('set-cookie'))[0];
  }
  const student=await login('student@lost-api.invalid');
  const other=await login('other@lost-api.invalid');
  const staff=await login('staff@lost-api.invalid');
  const headers=cookie=>({Cookie:cookie,Origin:origin,'Content-Type':'application/json'});
  const request=async(cookie,path,method='GET',body)=>{
    const response=await fetch(origin+'/api'+path,{method,headers:headers(cookie),
      ...(method==='GET'?{}:{body:JSON.stringify(body??{})})});
    const data=response.headers.get('content-type')?.includes('application/json')
      ?await response.json():await response.text();
    return {response,data};
  };
  assert.equal((await request(student,'/lost-books')).data.length,0);
  assert.equal((await request(other,'/borrowing-transactions/1/lost-report','POST',{explanation:'Not mine'})).response.status,404);
  const reportResponse=await request(student,'/borrowing-transactions/1/lost-report','POST',{explanation:'Lost during travel.'});
  assert.equal(reportResponse.response.status,201);
  assert.equal(reportResponse.data.status,'pending_review');
  assert.equal((await request(student,'/borrowing-transactions/1/lost-report','POST',{})).response.status,409);
  assert.equal((await request(other,'/lost-books')).data.length,0);
  assert.equal((await request(student,'/lost-book-reports/'+reportResponse.data.id+'/review','PATCH',
    {decision:'approved',replacement_fee_centavos:3500})).response.status,403);
  assert.equal((await request(staff,'/lost-book-reports/'+reportResponse.data.id+'/review','PATCH',
    {decision:'approved'})).response.status,400);
  const approved=await request(staff,'/lost-book-reports/'+reportResponse.data.id+'/review','PATCH',
    {decision:'approved',replacement_fee_centavos:3500,notes:'Replacement cost approved.'});
  assert.equal(approved.response.status,200);
  assert.equal(approved.data.fee_status,'due');
  assert.equal((await request(student,'/dashboard')).data.active,0);
  const fees=(await request(student,'/lost-books')).data;
  assert.equal(fees[0].replacement_fee_centavos,'3500');
  assert.equal(fees[0].status,'approved');
  const book=(await request(staff,'/books/1')).data;
  assert.equal(book.total,0);
  const edited=await request(staff,'/books/1','PUT',{
    title:book.title,author:book.author,category_id:book.category_id,total:book.total,
    isbn:book.isbn,publisher:book.publisher,cover_id:book.cover_id
  });
  assert.equal(edited.response.status,200);
  assert.equal(edited.data.available,0);

  const started=await request(student,'/payments/demo','POST',{});
  assert.equal(started.response.status,201);
  assert.equal(started.data.payment.amount_centavos,'3500');
  assert.equal(started.data.payment.related_lost_book_fees[0].title,'Lost API title');
  const hidden=await request(other,'/payments/demo/'+started.data.payment.id);
  assert.equal(hidden.response.status,404);
  const settled=await request(student,'/payments/demo/'+started.data.payment.id+'/simulate','POST',{outcome:'successful'});
  assert.equal(settled.data.status,'successful');
  assert.equal((await request(student,'/lost-books')).data[0].fee_status,'paid');
  const receipt=await request(student,'/payments/demo/'+started.data.payment.id+'/receipt');
  assert.equal(receipt.response.status,200);
  assert.match(receipt.data,/Lost Book Replacement Fee/);
  assert.match(receipt.data,/No GCash transaction was verified and no money was transferred/);
  const staffReports=await request(staff,'/lost-books');
  assert.equal(staffReports.data[0].student_name,'Student');
  const staffPayments=await request(staff,'/payments/demo');
  assert.equal(staffPayments.data[0].related_lost_book_fees[0].title,'Lost API title');
  assert.equal(staffPayments.data[0].status,'successful');
});
