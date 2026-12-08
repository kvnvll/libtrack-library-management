import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { bookLookup } from '../src/services/lookup.js';
import { testDatabase } from '../support/database.js';
import { seedData } from '../src/db/seed-data.js';

test('HTTP validation, role checks, registration, access scope and repeatable seed',async t=>{
  const db=await testDatabase();
  t.after(()=>db.close());
  assert.equal(await seedData(db,'For testing only 2026'),true);
  assert.equal(await seedData(db,'For testing only 2026'),false);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM activity_notifications')).rows[0].count,20);
  const rows=await db.query('SELECT role,count(*)::int AS count FROM users GROUP BY role ORDER BY role');
  assert.deepEqual(rows.rows,[{role:'borrower',count:20},{role:'librarian',count:20}]);
  const origin='http://localhost:3000';
  const server=createApp(db,async()=>({created:0,accepted:0}),{origin}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const send=(path,method='GET',body,cookie,source=origin)=>fetch(base+'/api'+path,{
    method,headers:{Origin:source,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},
    body:body===undefined?undefined:JSON.stringify(body)
  });
  assert.equal((await send('/books')).status,401);
  assert.equal((await send('/auth/register','POST',{},undefined,'https://other.invalid')).status,403);
  const invalid=await send('/auth/register','POST',{name:'Student',email:'invalid',password:'bad'});
  assert.equal(invalid.status,400);
  assert.equal(typeof (await invalid.json()).error,'string');
  assert.equal((await send('/auth/register','POST',{name:'Student',email:'new@demo.invalid',password:'For testing only 2026',role:'librarian'})).status,400);
  const signUp=await send('/auth/register','POST',{name:'New Student',email:'new@demo.invalid',password:'For testing only 2026'});
  assert.equal(signUp.status,201);
  assert.equal((await signUp.json()).role,'borrower');
  const cookie=signUp.headers.get('set-cookie').split(';')[0];
  assert.equal((await send('/auth/register','POST',{name:'Duplicate',email:'NEW@demo.invalid',password:'For testing only 2026'})).status,409);
  assert.equal((await send('/auth/register','POST',{name:'x'.repeat(101),email:'long@demo.invalid',password:'For testing only 2026'})).status,400);
  assert.equal((await send('/books/99999','GET',undefined,cookie)).status,404);
  assert.equal((await send('/categories','POST',{name:'Forbidden'},cookie)).status,403);
  assert.deepEqual(await (await send('/borrowing-transactions','GET',undefined,cookie)).json(),[]);
  assert.equal((await send('/notifications/1','PATCH',{read:true},cookie)).status,404);
  const login=await send('/auth/login','POST',{email:'librarian01@libtrack.invalid',password:'For testing only 2026'});
  assert.equal(login.status,200);
  assert.equal((await login.json()).role,'librarian');
  const staff=login.headers.get('set-cookie').split(';')[0];
  const create=await send('/categories','POST',{name:'QA category'},staff);
  assert.equal(create.status,201);
  const {id}=await create.json();
  assert.equal((await send('/categories/'+id,'PUT',{name:'Updated'},staff)).status,200);
  assert.equal((await send('/categories/'+id,'DELETE',undefined,staff)).status,204);
  assert.equal((await send('/auth/logout','POST',{},cookie)).status,204);
  assert.equal((await send('/users/me','GET',undefined,cookie)).status,401);
});

test('lookup caches resolved requests and handles missing, rate-limited and rejected responses',async()=>{
  const fetcher=mock.fn(async()=>new Response(JSON.stringify({'ISBN:1234567890':{title:'Example',authors:[{name:'Author'}],cover:{medium:'https://covers.openlibrary.org/b/id/123-M.jpg'}}})));
  const lookup=bookLookup(fetcher);
  assert.equal((await lookup('1234567890')).cover_id,123);
  assert.equal((await lookup('1234567890')).author,'Author');
  assert.equal(fetcher.mock.callCount(),1);
  await assert.rejects(lookup('0000000000'),{status:404});
  await assert.rejects(bookLookup(async()=>new Response(null,{status:429}))('1234567890'),{status:503});
  await assert.rejects(bookLookup(async()=>{throw new Error('timeout');})('1234567890'),{status:503});
});
