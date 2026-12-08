import { createDatabase } from './db/index.js';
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
  if(proxy && !process.env.APP_ORIGIN?.startsWith('https://')) throw new Error('Set an HTTPS APP_ORIGIN for production.');
  const db = createDatabase();
  db.on('error',error=>console.error('Idle database connection failed',error.code ?? error.name));
  const {rowCount}=await db.query('SELECT 1 FROM policies WHERE id=1');
  if(rowCount!==1)throw new Error('Apply the LibTrack schema with npm run migrate before starting.');
  const run = reminderRunner(db,{key:process.env.RESEND_API_KEY,from:process.env.MAIL_FROM});
  const catchUp = () => run().catch(()=>{});
  const app=createApp(db,run,{origin:process.env.APP_ORIGIN ?? 'http://localhost:'+port,proxy,
    reminderSecret:process.env.REMINDER_SECRET});
  const server = app.listen(port,()=>{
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
