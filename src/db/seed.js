import { createDatabase } from './index.js';
import { seedData } from './seed-data.js';

let db;
try {
  db=createDatabase();
  const created=await seedData(db,process.env.DEMO_PASSWORD);
  console.log(created?'Fictional circulation data created.':'Fictional data already present.');
} catch(error){
  console.error('Seed failed ('+(error.code??error.name)+'). Check the database, seed password, and any conflicting demo emails.');
  process.exitCode=1;
} finally {
  await db?.end();
}
