import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { issueBook, requestBook, returnBook, reviewRequest } from '../src/services/circulation.js';

const url=process.env.LIBTRACK_TEST_DATABASE_URL;

test('native PostgreSQL serializes competing issues and preserves inventory', {skip:!url}, async t=>{
  const db=new pg.Pool({connectionString:url,connectionTimeoutMillis:30000,max:4});
  const namespace='libtrack_test_'+randomUUID().replaceAll('-','');
  let created=false;
  t.after(async()=>{
    try {
      if(created)await db.query('DROP SCHEMA '+namespace+' CASCADE');
    } finally {
      await db.end();
    }
  });
  await db.query('CREATE SCHEMA '+namespace);
  created=true;
  const scoped={
    async connect() {
      const client=await db.connect();
      try {
        await client.query('SET search_path TO '+namespace);
        return client;
      } catch(error) {
        client.release();
        throw error;
      }
    }
  };
  const setup=await scoped.connect();
  try {
    await setup.query(await readFile(new URL('../src/db/schema.sql',import.meta.url),'utf8'));
    const {rows}=await setup.query("SELECT count(*)::int AS count FROM pg_class WHERE relnamespace=$1::regnamespace AND relkind='r' AND relrowsecurity",[namespace]);
    assert.equal(rows[0].count,14);
    await setup.query("INSERT INTO users(name,email,password_hash,role) VALUES('Staff','staff@fixture.invalid','unused','librarian'),('A','a@fixture.invalid','unused','borrower'),('B','b@fixture.invalid','unused','borrower')");
    await setup.query("INSERT INTO categories(name) VALUES('Fixture')");
    await setup.query("INSERT INTO books(category_id,title,author,total,available) VALUES(1,'Last copy','Author',1,1)");
  } finally {
    setup.release();
  }
  const requests=await Promise.all([requestBook(scoped,2,1),requestBook(scoped,3,1)]);
  await Promise.all(requests.map(request=>reviewRequest(scoped,1,request.id,'approved')));
  const results=await Promise.allSettled(requests.map(request=>issueBook(scoped,1,request.id)));
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  const loser=results.findIndex(result=>result.status==='rejected');
  assert.equal(results[loser].reason.status,409);
  assert.equal((await reviewRequest(scoped,1,requests[loser].id,'cancelled')).status,'cancelled');
  const winner=results[1-loser].value;
  const {rows:[issued]}=await db.query('SELECT available FROM '+namespace+'.books');
  assert.equal(issued.available,0);
  await returnBook(scoped,1,winner.id);
  const {rows:[returned]}=await db.query('SELECT available FROM '+namespace+'.books');
  assert.equal(returned.available,1);
});
