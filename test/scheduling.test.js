import test from 'node:test';
import assert from 'node:assert/strict';
import { testDatabase } from '../support/database.js';
import { requestBooks, requestBook, reviewRequest, issueBook } from '../src/services/circulation.js';
import { today } from '../src/services/fines.js';

test('grouped requests preserve inventory and selected due dates override the seven-day fallback at issuance',async t=>{
  const db=await testDatabase();t.after(()=>db.close());
  await db.query("INSERT INTO users(name,email,password_hash,role) VALUES('Staff','staff@date.invalid','unused','librarian'),('Borrower','borrower@date.invalid','unused','borrower')");
  await db.query("INSERT INTO categories(name) VALUES('Dates')");
  await db.query("INSERT INTO books(category_id,title,author,total,available) VALUES(1,'Selected due','Author',1,1),(1,'Also selected','Author',1,1),(1,'Default due','Author',1,1)");
  const dates=(await db.query(`SELECT (${today}+1)::text AS pickup,(${today}+5)::text AS custom_due`)).rows[0];
  const group=await requestBooks(db,2,[1,2],{pickup_on:dates.pickup,expected_return_on:dates.custom_due});
  assert.equal(group.requests.length,2);
  assert.equal((await db.query('SELECT sum(available)::int AS count FROM books')).rows[0].count,3);
  for(const request of group.requests)await reviewRequest(db,1,request.id,'approved');
  const fallbackRequest=await requestBook(db,2,3);
  await reviewRequest(db,1,fallbackRequest.id,'approved');
  const custom=await issueBook(db,1,group.requests[0].id);
  const fallback=await issueBook(db,1,fallbackRequest.id);
  assert.equal(custom.due_on,dates.custom_due);
  assert.equal(fallback.due_on,(await db.query(`SELECT (${today}+7)::text AS date`)).rows[0].date);
  assert.equal(custom.issued_on,(await db.query(`SELECT ${today}::text AS date`)).rows[0].date);
});

