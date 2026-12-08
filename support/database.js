import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';

export async function testDatabase(directory) {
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
