import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { readFile } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { apiRoutes } from './routes/api.js';
import { HttpError } from './utils/errors.js';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

export function createApp(db, reminders, options = {}) {
  const app = express();
  const notificationStreams=new Set();
  app.locals.closeNotificationStreams=()=>{
    for(const response of notificationStreams)response.end();
  };
  const origin = options.origin ?? 'http://localhost:3000';
  if (options.proxy) app.set('trust proxy',1);
  app.disable('x-powered-by');
  app.use(helmet({contentSecurityPolicy:{directives:{
    imgSrc:["'self'"],
    upgradeInsecureRequests: options.proxy ? [] : null
  }},strictTransportSecurity:options.proxy ? undefined : false}));
  app.use(express.json({limit:'128kb',verify:(req,_res,buffer)=>{req.rawBody=Buffer.from(buffer);}}));
  app.get('/health',async(req,res)=>{
    await db.query('SELECT 1');
    res.json({status:'ok'});
  });
  app.use('/api',(req,res,next)=>{
    res.set('Cache-Control','no-store');
    if (!['GET','HEAD','OPTIONS'].includes(req.method) && !['/reminder-runs','/payments/webhook'].includes(req.path)) {
      if(req.get('origin')!==origin) throw new HttpError(403,'Request origin is not allowed.');
      if(req.method!=='DELETE' && !req.is('application/json')) throw new HttpError(400,'Send an application/json request.');
    }
    next();
  },rateLimit({windowMs:60000,limit:240,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Too many requests.'}}),
  apiRoutes(db,reminders,{...options,notificationStreams}),(_req,_res,next)=>next(new HttpError(404,'Endpoint not found.')));
  app.get('/architecture',(req,res,next)=>{
    readFile(join(root,'docs','architecture.html'),(error,html)=>{
      if(error) return next(error);
      res.type('html').send(html);
    });
  });
  app.get('/compare',(req,res)=>res.sendFile(join(root,'docs','compare.html')));
  app.use('/screenshots',express.static(join(root,'docs','screenshots')));
  app.use(express.static(join(root,'public')));
  app.use((_req,_res,next)=>next(new HttpError(404,'Page not found.')));
  app.use((error,req,res,next)=>{
    if(res.headersSent)return next(error);
    if(error instanceof ZodError) return res.status(400).json({error:error.issues.map(issue=>[issue.path.join('.'),issue.message].filter(Boolean).join(' — ')).join(' ')});
    if(error instanceof HttpError) return res.status(error.status).json({error:error.message});
    if(error.code==='23505') return res.status(409).json({error:error.constraint==='books_isbn_key'
      ? 'This ISBN already belongs to a catalog record. Edit the active book or restore it from Archived books.'
      : error.constraint==='users_email_key' ? 'This email is already in use.' : 'A matching record already exists.'});
    if(error.code==='23503') return res.status(409).json({error:'This record is linked to other records, or the selected record no longer exists.'});
    if(error.status===400 || error.status===413) return res.status(error.status).json({error:'Invalid JSON or request size.'});
    console.error('Request failed',req.method,error.code ?? error.name);
    res.status(500).json({error:'Unexpected server error.'});
  });
  return app;
}
