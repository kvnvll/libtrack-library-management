import {checkServerIdentity} from 'node:tls';
import {createDatabase} from '../src/db/index.js';

let pool;
try {
  pool=createDatabase();
  const client=await pool.connect();
  try {
    const socket=client.connection.stream;
    if(!socket.encrypted || !socket.authorized || checkServerIdentity(client.connectionParameters.host,socket.getPeerCertificate())){
      throw Object.assign(new Error(),{code:'TLS_NOT_VERIFIED'});
    }
    await client.query('SELECT 1');
    console.log('PostgreSQL connection OK. Server certificate and hostname verified ('+socket.getProtocol()+').');
    if(process.argv.includes('--pooler-tls')){
      const {rows:[backend]}=await client.query('SELECT ssl,version FROM pg_stat_ssl WHERE pid=pg_backend_pid()');
      if(!backend?.ssl)throw Object.assign(new Error(),{code:'DATABASE_BACKEND_TLS_NOT_VERIFIED'});
      console.log('Pooler-to-PostgreSQL TLS verified ('+backend.version+').');
    }
    if(process.argv.includes('--counts')){
      const {rows:[counts]}=await client.query(`SELECT
        (SELECT count(*)::int FROM users WHERE role='librarian' AND enabled) AS librarians,
        (SELECT count(*)::int FROM users WHERE role='borrower' AND enabled) AS students,
        (SELECT count(*)::int FROM categories) AS categories,
        (SELECT count(*)::int FROM books) AS books,
        (SELECT count(*)::int FROM borrowing_requests) AS requests,
        (SELECT count(*)::int FROM borrowing_transactions) AS loans,
        (SELECT count(*)::int FROM notifications) AS reminders,
        (SELECT count(*)::int FROM activity_notifications) AS activity_notices,
        (SELECT count(*)::int FROM audit_logs) AS audit_entries`);
      console.table(counts);
      if(Object.values(counts).some(count=>count<20)) process.exitCode=1;
    }
  } finally {client.release();}
} catch(error) {
  console.error('Database check failed ('+(error.code??error.name)+').');
  process.exitCode=1;
} finally {await pool?.end();}
