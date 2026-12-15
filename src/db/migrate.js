import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createDatabase, transaction } from './index.js';
const directlyExecuted=process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href;

export async function migrateDatabase(db){
  const schema=await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock(61411)');
    if(typeof client.exec==='function')await client.exec(schema);
    else await client.query(schema);
  });
}

if(directlyExecuted){
  let db;
  try {
    db=createDatabase();
    await migrateDatabase(db);
    console.log('Schema applied.');
  } catch(error){
    console.error('Migration failed ('+(error.code??error.name)+'). Check the secure database settings.');
    process.exitCode=1;
  } finally {
    await db?.end();
  }
}
