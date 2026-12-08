import pg from 'pg';
import { loadEnvFile } from 'node:process';

try { loadEnvFile(); } catch (error) { if (error.code !== 'ENOENT') throw error; }

export function createDatabase(url = process.env.DATABASE_URL) {
  if (!url) throw new Error('Set DATABASE_URL to a PostgreSQL connection string.');
  let connection;
  try { connection=new URL(url); } catch { throw new Error('DATABASE_URL must be a valid PostgreSQL URI.'); }
  if(connection.hostname.endsWith('.supabase.com')){
    connection.searchParams.set('sslmode','verify-full');
    connection.searchParams.delete('uselibpqcompat');
    connection.searchParams.delete('sslcert');
    connection.searchParams.delete('sslkey');
    if(process.env.DATABASE_CA_FILE)connection.searchParams.set('sslrootcert',process.env.DATABASE_CA_FILE);
  }
  return new pg.Pool({connectionString:connection.toString(),max:5,connectionTimeoutMillis:12000});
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
