import { readFile } from 'node:fs/promises';
import { createDatabase, transaction } from './index.js';
const db = createDatabase();
try {
  const schema=await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock(61411)');
    await client.query(schema);
  });
  console.log('Schema applied.');
} finally {
  await db.end();
}
