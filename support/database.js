import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createDatabase } from '../src/db/index.js';

export async function testDatabase(directory) {
  if(!directory && process.env.LIBTRACK_TEST_DATABASE_URL) return isolatedPostgres();
  const engine=await PGlite.create(directory);
  await engine.exec(await readFile(new URL('../src/db/schema.sql',import.meta.url),'utf8'));
  let tail=Promise.resolve();
  async function connect() {
    const previous=tail;
    let release;
    tail=new Promise(resolve=>{release=resolve;});
    await previous;
    return {query:(sql,params)=>engine.query(sql,params),exec:sql=>engine.exec(sql),release};
  }
  return {
    connect,
    async close() {
      await tail;
      await engine.close();
    },
    async query(sql,params) {
      const client=await connect();
      try {
        return await client.query(sql,params);
      } finally {
        client.release();
      }
    }
  };
}

async function isolatedPostgres() {
  const pool=createDatabase(process.env.LIBTRACK_TEST_DATABASE_URL);
  const namespace='libtrack_test_'+randomUUID().replaceAll('-','');
  let created=false;
  async function connect() {
    const client=await pool.connect();
    try {
      await client.query('SET search_path TO '+namespace);
      return {query:(sql,params)=>client.query(sql,params),exec:sql=>client.query(sql),release:()=>client.release()};
    } catch(error){
      client.release();
      throw error;
    }
  }
  async function query(sql,params){
    const client=await connect();
    try {return await client.query(sql,params);}
    finally {client.release();}
  }
  async function close(){
    try {if(created)await pool.query('DROP SCHEMA '+namespace+' CASCADE');}
    finally {await pool.end();}
  }
  try {
    await pool.query('CREATE SCHEMA '+namespace);
    created=true;
    await query(await readFile(new URL('../src/db/schema.sql',import.meta.url),'utf8'));
    return {connect,query,close};
  } catch(error){
    await close();
    throw error;
  }
}
