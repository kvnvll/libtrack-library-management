import { resolve } from 'node:path';
import { createApp } from '../src/app.js';
import { seedData } from '../src/db/seed-data.js';
import { reminderRunner } from '../src/services/notifications.js';
import { testDatabase } from '../support/database.js';

async function startPreview() {
  if(process.env.NODE_ENV==='production')throw new Error('The local preview requires development mode.');
  const port=Number(process.env.PORT ?? 3000);
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Set PORT to a number from 1 to 65535.');
  const origin='http://localhost:'+port;
  let running;
  try {
    running=await fetch(origin,{signal:AbortSignal.timeout(1500)});
  } catch {
    // No responding server. Continue with startup.
  }
  if(running){
    if(running.ok && (await running.text()).includes('<title>LibTrack')){
      console.log('LibTrack is already running. Open '+origin);
      return;
    }
    throw new Error('Port '+port+' is in use. Set a different PORT in .env and retry.');
  }

  const password=process.env.DEMO_PASSWORD;
  if(!password || password.length<12 || password.length>128){
    throw new Error('Set DEMO_PASSWORD to 12–128 characters in your local .env file.');
  }
  const db=await testDatabase(resolve(process.env.LIBTRACK_PREVIEW_DIR||'.preview-db'));
  let server;
  let timer;
  let app;
  try {
    await seedData(db,password);
    const reminders=reminderRunner(db,{});
    app=createApp(db,reminders,{origin,paymongoSecretKey:process.env.PAYMONGO_SECRET_KEY,
      paymongoWebhookSecret:process.env.PAYMONGO_WEBHOOK_SECRET,appOrigin:origin});
    await new Promise((ready,failed)=>{
      server=app.listen(port,'localhost',ready);
      server.once('error',failed);
    });
    console.log('LibTrack is ready. Open '+origin);
    void reminders().catch(()=>{});
    timer=setInterval(()=>void reminders().catch(()=>{}),15*60000);
  } catch(error) {
    await db.close();
    if(error.code==='EADDRINUSE')throw new Error('Port '+port+' is in use. Set a different PORT in .env and retry.');
    throw error;
  }
  for(const signal of ['SIGINT','SIGTERM']){
    process.once(signal,()=>{
      clearInterval(timer);
      app.locals.closeNotificationStreams();
      server.close(()=>void db.close());
    });
  }
}

try {
  await startPreview();
} catch(error) {
  console.error('LibTrack could not start. '+error.message);
  process.exitCode=1;
}
