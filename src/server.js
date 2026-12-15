import { createDatabase } from './db/index.js';
import { migrateDatabase } from './db/migrate.js';
import { createApp } from './app.js';
import { reminderRunner } from './services/notifications.js';

if(!process.env.DATABASE_URL && process.env.NODE_ENV!=='production'){
  await import('../scripts/preview.mjs');
} else {
  await startHostedServer();
}

async function startHostedServer() {
  const port = Number(process.env.PORT ?? 3000);
  const proxy = process.env.NODE_ENV==='production';
  const origin=process.env.APP_ORIGIN || process.env.RENDER_EXTERNAL_URL || (!proxy?'http://localhost:'+port:'');
  if(proxy){
    let parsed;
    try { parsed=new URL(origin); } catch {}
    if(parsed?.protocol!=='https:' || parsed.origin!==origin) throw new Error('Set APP_ORIGIN to the exact HTTPS service origin without a trailing slash.');
  }
  const db = createDatabase();
  db.on('error',error=>console.error('Idle database connection failed',error.code ?? error.name));
  try {
    await migrateDatabase(db);
    const {rowCount}=await db.query(`SELECT 1 FROM policies p WHERE p.id=1
      AND p.fine_enabled IS NOT NULL AND p.daily_fine_centavos IS NOT NULL
      AND to_regclass('notification_archives') IS NOT NULL
      AND to_regclass('library_announcements') IS NOT NULL
      AND to_regclass('fine_payments') IS NOT NULL
      AND to_regclass('demo_fine_payments') IS NOT NULL
      AND to_regclass('library_closures') IS NOT NULL`);
    if(rowCount!==1)throw Object.assign(new Error(),{code:'SCHEMA_NOT_READY'});
  } catch(error) {
    await db.end();
    throw new Error('Automatic database migration or startup check failed ('+(error.code??error.name)+'). Verify DATABASE_URL and TLS settings.');
  }
  const run = reminderRunner(db,{key:process.env.RESEND_API_KEY,from:process.env.MAIL_FROM});
  const catchUp = () => run().catch(()=>{});
  const app=createApp(db,run,{origin,proxy,
    reminderSecret:process.env.REMINDER_SECRET});
  const server = app.listen(port,proxy?'0.0.0.0':'localhost',()=>{
    console.log('LibTrack listening on port '+port);
    void catchUp();
  });
  const timer = setInterval(catchUp,15*60000);
  for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{
    clearInterval(timer);
    app.locals.closeNotificationStreams();
    server.close(()=>void db.end());
  });
}
