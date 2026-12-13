import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createApp } from '../src/app.js';
import { seedData } from '../src/db/seed-data.js';
import { testDatabase } from '../support/database.js';
import { hashPassword, checkPassword } from '../src/services/auth.js';
import { issueBook, requestBook, returnBook, reviewRequest, today } from '../src/services/circulation.js';
import { reminderRunner } from '../src/services/notifications.js';
import { bookCover, bookLookup } from '../src/services/lookup.js';

const password='Revision fixture only 2026';
const origin='http://localhost:3000';
const secret='scheduler-test-fixture';
const librarian='librarian01@libtrack.invalid';
const borrower='student01@libtrack.invalid';

async function fixture(t, fetcher) {
  const db=await testDatabase();
  await seedData(db,password);
  const run=reminderRunner(db,{});
  const server=createApp(db,run,{origin,reminderSecret:secret,fetcher}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    await db.close();
  });
  async function send(method,path,expected,{cookie,body,token,source=origin}={}) {
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api'+path,{
      method,
      headers:{Origin:source,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...(token?{Authorization:'Bearer '+token}:{})},
      body:body===undefined?undefined:JSON.stringify(body)
    });
    const type=response.headers.get('content-type')??'';
    const data=type.includes('json')?await response.json():Buffer.from(await response.arrayBuffer());
    assert.equal(response.status,expected,method+' '+path+' '+JSON.stringify(data));
    if(expected>=400)assert.equal(typeof data.error,'string');
    return {data,response};
  }
  async function signIn(email) {
    const {response}=await send('POST','/auth/login',200,{body:{email,password}});
    const cookie=response.headers.get('set-cookie');
    assert.match(cookie,/HttpOnly/i);
    assert.match(cookie,/SameSite=Lax/i);
    return cookie.split(';')[0];
  }
  return {db,send,signIn,base:'http://127.0.0.1:'+server.address().port};
}

test('fine policy and centavo amounts stay scoped and are frozen at return',async t=>{
  const {db,send,signIn}=await fixture(t);
  const staff=await signIn(librarian);
  const student=await signIn(borrower);
  const other=await signIn('student02@libtrack.invalid');
  const options=(cookie,body)=>({cookie,body});
  const policy={loan_days:7,max_loans:3,fine_enabled:true,daily_fine_centavos:500};
  for(const rate of [-1,500.5,'500',1000001]){
    await send('PUT','/policy',400,options(staff,{...policy,daily_fine_centavos:rate}));
  }
  await send('PUT','/policy',403,options(student,policy));
  const reader=(await db.query("SELECT id FROM users WHERE email=$1",[borrower])).rows[0].id;
  const actor=(await db.query("SELECT id FROM users WHERE email=$1",[librarian])).rows[0].id;
  const books=(await db.query('SELECT id FROM books ORDER BY id LIMIT 4')).rows;
  async function issue(book){
    const request=await requestBook(db,reader,book);
    await reviewRequest(db,actor,request.id,'approved');
    return issueBook(db,actor,request.id);
  }
  const loan=await issue(books[1].id);
  assert.equal(loan.daily_fine_centavos,500);
  await send('PUT','/policy',200,options(staff,{...policy,daily_fine_centavos:900,fine_enabled:false}));
  const noFine=await issue(books[2].id);
  assert.equal(noFine.daily_fine_centavos,0);
  const noticesBefore=(await db.query("SELECT count(*)::int AS count FROM activity_notifications WHERE kind='policy'")).rows[0].count;
  await send('PUT','/policy',200,options(staff,{...policy,daily_fine_centavos:900,fine_enabled:false}));
  assert.equal((await db.query("SELECT count(*)::int AS count FROM activity_notifications WHERE kind='policy'")).rows[0].count,noticesBefore);
  await send('PUT','/policy',200,options(staff,{...policy,daily_fine_centavos:0}));
  const getLoan=async loanId=>(await send('GET','/borrowing-transactions',200,options(student))).data.find(record=>record.id===loanId);
  for(const [late,wanted] of [[-1,'0'],[0,'0'],[1,'500'],[3,'1500'],[7,'3500'],[30,'15000']]){
    await db.query(`UPDATE borrowing_transactions SET issued_on=${today}-40,due_on=${today}-$2::int WHERE id=$1`,[loan.id,late]);
    assert.equal((await getLoan(loan.id)).fine_centavos,wanted);
  }
  await db.query(`UPDATE borrowing_transactions SET issued_on=${today}-40,due_on=${today}-3 WHERE id IN ($1,$2)`,[loan.id,noFine.id]);
  assert.equal((await getLoan(noFine.id)).fine_centavos,'0');
  assert.equal((await getLoan(loan.id)).daily_fine_centavos,500);
  const days=(await db.query(`SELECT
    ('2026-12-08 15:59:59+00'::timestamptz AT TIME ZONE 'Asia/Manila')::date::text AS before,
    ('2026-12-08 16:00:00+00'::timestamptz AT TIME ZONE 'Asia/Manila')::date::text AS after`)).rows[0];
  assert.deepEqual(days,{before:'2026-12-08',after:'2026-12-09'});
  assert.equal((await send('GET','/borrowing-transactions',200,options(other))).data.some(r=>r.id===loan.id),false);
  await send('GET','/users/'+reader+'/loans',403,options(other));
  assert((await send('GET','/users/'+reader+'/loans',200,options(staff))).data.some(r=>r.id===loan.id));
  await send('GET','/returns/'+loan.id+'/preview',403,options(student));
  const quote=(await send('GET','/returns/'+loan.id+'/preview',200,options(staff))).data;
  assert.equal(quote.fine_centavos,'1500');
  assert.equal((await send('GET','/dashboard',200,options(student))).data.active_fine_centavos,'1500');
  await send('POST','/notifications/runs',200,options(staff,{}));
  await send('POST','/notifications/runs',200,options(staff,{}));
  const overdue=(await send('GET','/notifications/inbox?category=overdue',200,options(student))).data
    .filter(notice=>notice.entity_id===loan.id);
  assert.equal(overdue.length,1);
  assert.match(overdue[0].message,/₱15\.00/);
  await send('POST','/returns',409,options(staff,{transaction_id:loan.id,expected_fine_centavos:'999'}));
  const result=(await send('POST','/returns',201,options(staff,{transaction_id:loan.id,expected_fine_centavos:'1500'}))).data;
  assert.equal(result.final_overdue_days,3);
  assert.equal(result.final_fine_centavos,'1500');
  await send('POST','/returns',409,options(staff,{transaction_id:loan.id}));
  await db.query(`UPDATE borrowing_transactions SET due_on=${today}-10 WHERE id=$1`,[loan.id]);
  assert.equal((await getLoan(loan.id)).fine_centavos,'1500');
  assert.equal((await send('GET','/dashboard',200,options(student))).data.active_fine_centavos,'0');
  const zeroRateLoan=await issue(books[3].id);
  await db.query(`UPDATE borrowing_transactions SET issued_on=${today}-40,due_on=${today}-3 WHERE id=$1`,[zeroRateLoan.id]);
  const zeroRateDetails=await getLoan(zeroRateLoan.id);
  assert.equal(zeroRateDetails.daily_fine_centavos,0);
  assert.equal(zeroRateDetails.overdue_days,3);
  assert.equal(zeroRateDetails.fine_centavos,'0');
  const csv=(await send('GET','/reports/circulation?format=csv',200,options(staff))).data.toString();
  assert.match(csv,/daily_fine_php,late_fine_php,final_fine_php/);
  assert.match(csv,/"5\.00","15\.00","15\.00"/);
});

test('actual returns before and on the Manila due date finalize zero',async t=>{
  const {db,send,signIn}=await fixture(t);
  const staff=await signIn(librarian);
  const records=(await db.query('SELECT id FROM borrowing_transactions WHERE returned_on IS NULL ORDER BY id LIMIT 2')).rows;
  for(const [index,loan] of records.entries()){
    await db.query(`UPDATE borrowing_transactions SET due_on=${today}+$2::int, daily_fine_centavos=500 WHERE id=$1`,[loan.id,index]);
    const {data}=await send('POST','/returns',201,{cookie:staff,body:{transaction_id:loan.id}});
    assert.equal(data.final_fine_centavos,'0');
    assert.equal(data.final_overdue_days,0);
  }
});

test('authenticated notification stream, reconnect, preferences, bulk read, archive and announcements',async t=>{
  const {base,send,signIn}=await fixture(t);
  const student=await signIn(borrower);
  const staff=await signIn(librarian);
  const other=await signIn('student02@libtrack.invalid');
  await send('GET','/notifications/stream',401);
  const controllers=[];
  async function connect(cookie){
    const controller=new AbortController();
    controllers.push(controller);
    const response=await fetch(base+'/api/notifications/stream',{headers:{Cookie:cookie},
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(16000)])});
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-type'),/text\/event-stream/);
    const reader=response.body.getReader();
    const decoder=new TextDecoder();
    let buffer='';
    return {close:()=>controller.abort(),async next(){
      while(true){
        for(let boundary;(boundary=buffer.indexOf('\n\n'))>=0;){
          const event=buffer.slice(0,boundary);
          buffer=buffer.slice(boundary+2);
          if(event.startsWith('event: inbox\n'))return JSON.parse(event.split('\ndata: ')[1]);
        }
        const chunk=await reader.read();
        assert.equal(chunk.done,false,'Event stream closed before delivering state');
        buffer+=decoder.decode(chunk.value,{stream:true});
      }
    }};
  }
  try{
    const viewer=(method,path,status,body)=>send(method,path,status,{cookie:student,body});
    const admin=(method,path,status,body)=>send(method,path,status,{cookie:staff,body});
    const live=await connect(staff);
    const initial=await live.next();
    const {data:request}=await viewer('POST','/borrowing-requests',201,{book_id:3});
    assert.equal((await live.next()).count,initial.count+1);
    live.close();
    await admin('PATCH','/borrowing-requests/'+request.id,200,{status:'rejected',reason:'The edition is under review.'});
    const reopened=await connect(student);
    const recovered=await reopened.next();
    reopened.close();
    assert.ok(recovered.count>=2);
    const {data:messages}=await viewer('GET','/notifications/inbox?category=rejected',200);
    assert.equal(messages.length,1);
    assert.match(messages[0].message,/edition is under review/);
    const path='/notifications/inbox/activity/'+messages[0].id;
    await send('PATCH',path,404,{cookie:other,body:{action:'archive'}});
    await viewer('GET','/notifications/inbox?limit=51',400);
    await viewer('PATCH',path,200,{action:'archive'});
    assert.equal((await viewer('GET','/notifications/inbox?status=archived',200)).data[0].id,messages[0].id);
    await viewer('POST','/notifications/read-all',204,{});
    assert.equal((await viewer('GET','/notifications/unread',200)).data.count,0);
    assert.equal((await viewer('GET','/notifications/preferences',200)).data.sound,false);
    const preferences={popups:false,new_books:true,availability:true,announcements:false,sound:false,email:false};
    assert.deepEqual((await viewer('PUT','/notifications/preferences',200,preferences)).data,preferences);
    const announcement={title:'Library hours',message:'The library opens at eight.',audience:'all'};
    await viewer('POST','/announcements',403,announcement);
    const {data:published}=await admin('POST','/announcements',201,announcement);
    assert.equal((await viewer('GET','/notifications/inbox?category=announcement',200)).data.length,0);
    assert.equal((await send('GET','/notifications/inbox?category=announcement',200,{cookie:other})).data.length,1);
    assert.equal((await admin('GET','/notifications/inbox?category=announcement',200)).data.length,1);
    await admin('PATCH','/announcements/'+published.id,200,{archived:true});
    assert.equal((await admin('GET','/notifications/inbox?category=announcement',200)).data.length,0);
  }finally{
    for(const controller of controllers)controller.abort();
  }
});

test('catalog CRUD, duplicate ISBN ownership, role checks, history and archive restoration',async t=>{
  const upstream=mock.fn(async url=>{
    if(url.includes('covers.openlibrary.org'))return new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'image/jpeg'}});
    return Response.json({'ISBN:9780141439518':{title:'Pride and Prejudice',authors:[{name:'Jane Austen'}]}});
  });
  const {send,signIn}=await fixture(t,upstream);
  const staff=await signIn(librarian);
  const student=await signIn(borrower);
  const otherStudent=await signIn('student02@libtrack.invalid');
  const staffRequest=(method,path,status,body)=>send(method,path,status,{cookie:staff,body});
  const studentRequest=(method,path,status,body)=>send(method,path,status,{cookie:student,body});
  const {data:categories}=await studentRequest('GET','/categories',200);
  const draft={title:'Audit catalog book',author:'Jane Austen',category_id:categories[0].id,total:1,isbn:'9780141439518',publisher:'Penguin',cover_id:33};
  await studentRequest('GET','/books/archived',403);
  await studentRequest('POST','/books',403,draft);
  await staffRequest('POST','/books',400,{...draft,total:0});
  await staffRequest('POST','/books',409,{...draft,category_id:9999});
  const {data:book}=await staffRequest('POST','/books',201,draft);
  const {data:[announcement]}=await studentRequest('GET','/notifications/activity',200);
  assert.equal(announcement.kind,'new_book');
  assert.equal(announcement.read_at,null);
  const {data:beforeReads}=await studentRequest('GET','/notifications/unread',200);
  assert.ok((await studentRequest('PATCH','/notifications/activity/'+announcement.id,200,{read:true})).data.read_at);
  assert.equal((await studentRequest('GET','/notifications/unread',200)).data.count,beforeReads.count-1);
  assert.equal((await send('GET','/notifications/activity',200,{cookie:otherStudent})).data[0].read_at,null);
  const path='/books/'+book.id;
  await staffRequest('POST','/books',409,{...draft,isbn:'978-0-14-143951-8'});
  assert.equal((await studentRequest('GET',path,200)).data.available,1);
  assert.equal((await staffRequest('GET','/books?q=Audit%20catalog',200)).data.length,1);
  await staffRequest('GET','/books?q='+('x'.repeat(101)),400);
  await studentRequest('GET','/external/books/'+draft.isbn,403);
  assert.equal((await staffRequest('GET','/external/books/'+draft.isbn,200)).data.title,'Pride and Prejudice');
  await staffRequest('GET','/external/books/bad',400);
  await studentRequest('GET','/external/covers/999',404);
  assert.deepEqual((await studentRequest('GET','/external/covers/33',200)).data,Buffer.from([1,2,3]));
  const {data:request}=await studentRequest('POST','/borrowing-requests',201,{book_id:book.id});
  const {data:[staffAlert]}=await staffRequest('GET','/notifications/activity',200);
  assert.equal(staffAlert.kind,'new_request');
  await studentRequest('PATCH','/notifications/activity/'+staffAlert.id,404,{read:true});
  await staffRequest('DELETE',path,409);
  await staffRequest('PATCH','/borrowing-requests/'+request.id,200,{status:'approved'});
  const {data:[approval]}=await studentRequest('GET','/notifications/activity',200);
  assert.equal(approval.kind,'approved');
  await send('PATCH','/notifications/activity/'+approval.id,404,{cookie:otherStudent,body:{read:true}});
  const {data:loan}=await staffRequest('POST','/borrowing-transactions',201,{request_id:request.id});
  await staffRequest('DELETE',path,409);
  assert.equal((await staffRequest('PUT',path,200,{...draft,total:2})).data.available,1);
  await staffRequest('PUT',path,400,{...draft,total:1001});
  await staffRequest('POST','/returns',201,{transaction_id:loan.id});
  assert.deepEqual((await studentRequest('GET','/notifications/activity',200)).data.map(item=>item.kind),
    ['returned','issued','approved','submitted','new_book','issued']);
  await staffRequest('DELETE',path,204);
  await studentRequest('GET',path,404);
  await studentRequest('GET','/external/covers/33',404);
  assert.equal((await staffRequest('GET','/books/archived',200)).data[0].id,book.id);
  assert.equal((await staffRequest('POST','/books',409,draft)).data.error.includes('restore'),true);
  await studentRequest('PATCH',path+'/restore',403,{});
  await staffRequest('PATCH',path+'/restore',400,{isbn:'forged'});
  await staffRequest('PATCH','/books/99999/restore',404,{});
  assert.equal((await staffRequest('PATCH',path+'/restore',200,{})).data.available,2);
  await staffRequest('PATCH',path+'/restore',409,{});
  assert.ok((await studentRequest('GET','/borrowing-transactions',200)).data.some(entry=>entry.id===loan.id&&entry.status==='returned'));
  assert.match((await staffRequest('GET','/reports/circulation?format=csv',200)).data.toString(),/Audit catalog book/);
  await studentRequest('GET','/reports/circulation',403);
});

test('both roles can change their own sign-in email with their current password',async t=>{
  const {db,send,signIn}=await fixture(t);
  const student=await signIn(borrower);
  const otherSession=await signIn(borrower);
  const staff=await signIn(librarian);
  const update=(cookie,body,status)=>send('PUT','/users/me',status,{cookie,body});
  const newEmail='student.updated@libtrack.invalid';
  const newStaffEmail='librarian.updated@libtrack.invalid';
  const {data:previous}=await send('GET','/users/me',200,{cookie:student});
  await update(undefined,{email:newEmail,current_password:password},401);
  await update(student,{email:'not-an-address',current_password:password},400);
  await update(student,{email:newEmail},400);
  await update(student,{email:newEmail,current_password:'wrong current password'},403);
  await update(student,{email:librarian,current_password:password},409);
  await update(student,{email:newEmail,current_password:password,role:'librarian'},400);
  const {data:unchanged}=await send('GET','/users/me',200,{cookie:student});
  assert.deepEqual(unchanged,previous);
  const loanIds=async cookie=>(await send('GET','/borrowing-transactions',200,{cookie})).data.map(loan=>loan.id);
  const existingLoans=await loanIds(student);
  const {data:updated}=await update(student,{email:' STUDENT.UPDATED@libtrack.invalid ',current_password:password},200);
  assert.deepEqual(updated,{...previous,email:newEmail});
  await send('GET','/users/me',401,{cookie:otherSession});
  await send('POST','/auth/login',401,{body:{email:borrower,password}});
  const studentNew=await signIn(newEmail);
  assert.deepEqual(await loanIds(studentNew),existingLoans);
  await update(staff,{email:newStaffEmail,current_password:password},200);
  const staffNew=await signIn(newStaffEmail);
  assert.equal((await send('GET','/users/me',200,{cookie:staffNew})).data.role,'librarian');
  assert.equal((await db.query("SELECT count(*)::int AS count FROM audit_logs WHERE action='changed_email'")).rows[0].count,2);
});

test('both roles can change their own password and invalidate other sessions',async t=>{
  const {db,send,signIn}=await fixture(t);
  const path='/users/me/password';
  const replacement='An isolated replacement password';
  const body={current_password:password,new_password:replacement};
  await send('GET',path,401);
  await send('PUT',path,401,{body});
  for(const [email,role] of [[borrower,'borrower'],[librarian,'librarian']]){
    const cookie=await signIn(email);
    const other=await signIn(email);
    const update=(body,status)=>send('PUT',path,status,{cookie,body});
    await send('GET',path,204,{cookie});
    await update({...body,current_password:'incorrect password'},403);
    await update({...body,new_password:'too short'},400);
    await update({...body,new_password:'x'.repeat(129)},400);
    await update({...body,new_password:password},400);
    await update({...body,user_id:1},400);
    await update(body,204);
    await send('GET','/users/me',200,{cookie});
    await send('GET','/users/me',401,{cookie:other});
    await send('POST','/auth/login',401,{body:{email,password}});
    const {data}=await send('POST','/auth/login',200,{body:{email,password:replacement}});
    assert.equal(data.role,role);
    assert.equal(data.password_hash,undefined);
    const {rows:[stored]}=await db.query('SELECT password_hash FROM users WHERE email=$1',[email]);
    assert.notEqual(stored.password_hash,replacement);
    assert(await checkPassword(replacement,stored.password_hash));
  }
  assert.equal((await db.query("SELECT count(*)::int AS count FROM audit_logs WHERE action='changed_password'")).rows[0].count,2);
  await signIn('student02@libtrack.invalid');
});

test('profile, account disable, policy boundaries and scheduler recovery over HTTP',async t=>{
  const {db,send,signIn}=await fixture(t);
  const staff=await signIn(librarian);
  const student=await signIn(borrower);
  const own=(method,path,status,body)=>send(method,path,status,{cookie:student,body});
  const admin=(method,path,status,body)=>send(method,path,status,{cookie:staff,body});
  const {data:profile}=await own('GET','/users/me',200);
  await own('GET','/users',403);
  await own('PUT','/users/me',400,{name:' '});
  await own('PUT','/users/me',400,{name:'Valid',role:'librarian'});
  assert.equal((await own('PUT','/users/me',200,{name:'X'.repeat(100)})).data.name.length,100);
  await own('PUT','/users/me',400,{name:'X'.repeat(101)});
  await admin('GET','/users',200);
  await admin('PATCH','/users/99999',404,{enabled:false});
  await admin('PATCH','/users/1',404,{enabled:false});
  await admin('PATCH','/users/'+profile.id,400,{enabled:'false'});
  await admin('PATCH','/users/'+profile.id,200,{enabled:false});
  await own('GET','/users/me',401);
  await send('POST','/auth/login',401,{body:{email:borrower,password}});
  await admin('PATCH','/users/'+profile.id,200,{enabled:true});
  const freshCookie=await signIn(borrower);
  await db.query("UPDATE sessions SET expires_at=now()-interval '1 second' WHERE user_id=$1",[profile.id]);
  await send('GET','/users/me',401,{cookie:freshCookie});
  await send('POST','/auth/login',401,{body:{email:librarian,password:'incorrect fixture password'}});
  assert.deepEqual((await admin('GET','/policy',200)).data,{loan_days:7,max_loans:3,fine_enabled:true,daily_fine_centavos:500});
  await admin('PUT','/policy',400,{loan_days:0,max_loans:1});
  await admin('PUT','/policy',400,{loan_days:90,max_loans:21});
  await admin('PUT','/policy',200,{loan_days:1,max_loans:1});
  assert.deepEqual((await admin('PUT','/policy',200,{loan_days:90,max_loans:20})).data,{loan_days:90,max_loans:20,fine_enabled:true,daily_fine_centavos:500});
  await send('POST','/reminder-runs',401);
  await send('POST','/reminder-runs',401,{token:'invalid-token'});
  await send('POST','/reminder-runs',401,{token:secret.replace(/.$/,'x')});
  await send('POST','/reminder-runs',400,{token:secret,body:{extra:true}});
  await admin('POST','/auth/logout',400,{extra:true});
  await admin('POST','/notifications/runs',400,{extra:true});
  await db.query('DELETE FROM notifications');
  await db.query(`UPDATE borrowing_transactions SET due_on=${today},issued_on=${today}-7 WHERE id=2`);
  const first=(await send('POST','/reminder-runs',200,{token:secret,source:'https://scheduler.invalid'})).data;
  assert.ok(first.created>0);
  assert.equal(first.accepted,0);
  assert.deepEqual((await send('POST','/reminder-runs',200,{token:secret})).data,{created:0,accepted:0});
  assert.deepEqual((await db.query('SELECT transaction_id,kind FROM notifications WHERE transaction_id IN (1,2)')).rows,[{transaction_id:2,kind:'due_soon'}]);
  await db.query(`UPDATE borrowing_transactions SET due_on=${today}-1 WHERE id=2`);
  assert.equal((await send('POST','/reminder-runs',200,{token:secret})).data.created,1);
});

test('competing approvals can be resolved without over-issuing or losing inventory',async t=>{
  const db=await testDatabase();
  t.after(()=>db.close());
  await db.query("INSERT INTO users(name,email,password_hash,role) VALUES('Staff','staff@fixture.invalid','unused','librarian'),('A','a@fixture.invalid','unused','borrower'),('B','b@fixture.invalid','unused','borrower')");
  await db.query("INSERT INTO categories(name) VALUES('Fixture')");
  await db.query("INSERT INTO books(category_id,title,author,total,available) VALUES(1,'Only copy','Author',1,1)");
  const [a,b]=await Promise.all([requestBook(db,2,1),requestBook(db,3,1)]);
  await assert.rejects(reviewRequest(db,1,a.id,'cancelled'),{status:409});
  await assert.rejects(reviewRequest(db,1,a.id,'invalid'),{status:400});
  await assert.rejects(reviewRequest(db,1,999,'cancelled'),{status:404});
  await reviewRequest(db,1,a.id,'approved');
  await assert.rejects(reviewRequest(db,1,b.id,'approved'),{status:409});
  // Simulate legacy/pre-approved records to keep exercising the issuance lock.
  await db.query("UPDATE borrowing_requests SET status='approved' WHERE id=$1",[b.id]);
  const outcomes=await Promise.allSettled([issueBook(db,1,a.id),issueBook(db,1,b.id)]);
  assert.equal(outcomes.filter(result=>result.status==='fulfilled').length,1);
  const failed=outcomes.findIndex(result=>result.status==='rejected');
  assert.equal(outcomes[failed].reason.status,409);
  assert.equal((await db.query('SELECT available FROM books')).rows[0].available,0);
  const blocked=[a,b][failed];
  assert.equal((await reviewRequest(db,1,blocked.id,'cancelled')).status,'cancelled');
  await assert.rejects(reviewRequest(db,1,blocked.id,'cancelled'),{status:409});
  await assert.rejects(issueBook(db,1,blocked.id),{status:409});
  await assert.rejects(requestBook(db,blocked.borrower_id,1),{status:409});
  await returnBook(db,1,outcomes[1-failed].value.id);
  assert.equal((await db.query('SELECT available FROM books')).rows[0].available,1);
  assert.equal((await requestBook(db,blocked.borrower_id,1)).status,'pending');
});

test('password and upstream boundaries contain bad input and failed responses',async()=>{
  const encoded=await hashPassword('x'.repeat(128));
  assert.equal(await checkPassword('x'.repeat(128),encoded),true);
  assert.equal(await checkPassword('x'.repeat(127),encoded),false);
  assert.equal(await checkPassword('x'.repeat(128),undefined),false);
  assert.equal(await checkPassword('x'.repeat(128),'invalid:00'),false);
  await assert.rejects(bookLookup(async()=>new Response('bad JSON'))('9780141439518'),{status:503});
  await assert.rejects(bookLookup(async()=>Response.json({'ISBN:9780141439518':{title:'Book',authors:{name:'Invalid'}}}))('9780141439518'),{status:503});
  const cover=(length,type='image/jpeg')=>async()=>new Response(new Uint8Array(length),{headers:{'content-type':type}});
  assert.equal((await bookCover(1,cover(512000))).data.length,512000);
  await assert.rejects(bookCover(1,cover(512001)),{status:503});
  await assert.rejects(bookCover(1,cover(1,'text/html')),{status:503});
  await assert.rejects(bookCover(1,async()=>new Response(null,{status:404})),{status:404});
  await assert.rejects(bookCover(1,async()=>{throw new DOMException('Timeout','TimeoutError');}),{status:503});
});

test('legacy request constraint upgrades in place and schema reapplication preserves rows',async t=>{
  const db=await testDatabase();
  t.after(()=>db.close());
  const schema=await readFile(new URL('../src/db/schema.sql',import.meta.url),'utf8');
  await db.query('ALTER TABLE borrowing_requests DROP CONSTRAINT borrowing_requests_status_check');
  await db.query("ALTER TABLE borrowing_requests ADD CONSTRAINT borrowing_requests_status_check CHECK(status IN ('pending','approved','rejected','issued'))");
  await db.query("INSERT INTO users(name,email,password_hash) VALUES ('Fixture','fixture@demo.invalid','unused')");
  await db.query("INSERT INTO categories(name) VALUES ('Fixture')");
  await db.query("INSERT INTO books(category_id,title,author,total,available) VALUES (1,'Legacy title','Author',1,1)");
  await db.query("INSERT INTO borrowing_requests(borrower_id,book_id,status) VALUES (1,1,'approved')");
  await assert.rejects(db.query("UPDATE borrowing_requests SET status='cancelled'"),{code:'23514'});
  await db.query('ALTER TABLE policies DROP COLUMN fine_enabled, DROP COLUMN daily_fine_centavos');
  await db.query('ALTER TABLE borrowing_transactions DROP COLUMN daily_fine_centavos, DROP COLUMN final_overdue_days, DROP COLUMN final_fine_centavos');
  await db.query("INSERT INTO borrowing_transactions(request_id,issued_on,due_on,returned_on) VALUES (1,'2026-10-01','2026-10-08','2026-10-11')");
  const migration=async()=>{
    const connection=await db.connect();
    try {await connection.exec(schema);} finally {connection.release();}
  };
  await migration();
  await migration();
  assert.equal((await reviewRequest(db,1,1,'cancelled')).status,'cancelled');
  assert.equal((await db.query('SELECT count(*)::int AS count FROM borrowing_requests')).rows[0].count,1);
  assert.deepEqual((await db.query('SELECT fine_enabled,daily_fine_centavos FROM policies')).rows[0],
    {fine_enabled:true,daily_fine_centavos:500});
  const historical=(await db.query('SELECT returned_on::text,daily_fine_centavos,final_overdue_days,final_fine_centavos::text FROM borrowing_transactions')).rows[0];
  assert.deepEqual(historical,{returned_on:'2026-10-11',daily_fine_centavos:0,final_overdue_days:3,final_fine_centavos:'0'});
});
