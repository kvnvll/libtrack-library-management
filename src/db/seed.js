import { createDatabase } from './index.js';
import { seedData } from './seed-data.js';

const db=createDatabase();
try {
  const created=await seedData(db,process.env.DEMO_PASSWORD);
  console.log(created?'Fictional circulation data created.':'Fictional data already present.');
} finally {
  await db.end();
}
