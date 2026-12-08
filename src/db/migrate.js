import { readFile } from 'node:fs/promises';
import { createDatabase, transaction } from './index.js';
let db;
try {
  db=createDatabase();
  const schema=await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock(61411)');
    await client.query(schema);
  });
  console.log('Schema applied.');
} catch(error){
  console.error('Migration failed ('+(error.code??error.name)+'). Check the secure database settings.');
  process.exitCode=1;
} finally {
  await db?.end();
}
