import pg from 'pg';
import { loadEnvFile } from 'node:process';

try { loadEnvFile(); } catch (error) { if (error.code !== 'ENOENT') throw error; }

export function createDatabase(url = process.env.DATABASE_URL) {
  if (!url) throw new Error('Set DATABASE_URL to a PostgreSQL connection string.');
  return new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 5000 });
}

export async function transaction(db, work) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
