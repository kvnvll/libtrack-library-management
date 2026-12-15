import { Router } from 'express';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { decimalPesos, fineAmount, peso } from '../services/fines.js';
import rateLimit from 'express-rate-limit';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { transaction } from '../db/index.js';
import { listPayments, paymentReceipt } from '../services/payments.js';
import { cancelDemoPayment, createDemoFinePayment, demoPaymentReceipt, generateDemoPaymentQr, getDemoFinePayment,
  listDemoFinePayments, retryDemoPayment, simulateDemoPayment } from '../services/demo-payments.js';
import { listLostBookReports, reportLostBook, requestLostBookCancellation, requestLostBookRecovery,
  reviewLostBookReport } from '../services/lost-books.js';
import { HttpError, row } from '../utils/errors.js';
import { authenticate, requireRole, identity, hashPassword, checkPassword, startSession, digest, sessionToken, cookieOptions } from '../services/auth.js';
import { audit, cancelOwnRequest, issueBook, listCirculation, loanDetails, notifyAvailability, requestBook, requestBooks, returnBook, reviewRequest, today } from '../services/circulation.js';
import { bookCover, bookLookup } from '../services/lookup.js';
import { archiveInbox,getPreferences,inboxSnapshot,listActivity,listInbox,markActivityRead,markAllInboxRead,markInboxRead,publishActivity,savePreferences,unreadCount } from '../services/activity-notifications.js';

const text = max => z.string().trim().min(1).max(max);
const email = z.string().trim().pipe(z.email().max(254)).transform(value => value.toLowerCase());
const password = z.string().min(12).max(128);
const passwordChange = z.object({current_password:z.string().min(1).max(128),new_password:password}).strict();
const demoOutcome = z.object({outcome:z.enum(['successful','failed'])}).strict();
const lostReportInput = z.object({explanation:z.string().trim().max(1000).optional()}).strict();
const lostReviewInput = z.object({
  decision:z.enum(['approved','rejected','cancelled','retain_fee','reversed']),
  replacement_fee_centavos:z.number().int().min(1).max(100000000).optional(),
  notes:z.string().trim().max(2000).optional(),
  book_recovered:z.boolean().optional()
}).strict().refine(data=>data.decision!=='approved'||data.replacement_fee_centavos!==undefined,
  'Set the replacement fee when approving a report.');
const id = z.number().int().min(1).max(2147483647);
const pathId = request => id.parse(Number(request.params.id));
const isbn = z.string().trim().transform(value=>value.replace(/[ -]/g,'').toUpperCase()).pipe(z.string().regex(/^(?:\d{9}[\dX]|\d{13})$/,'Enter a 10- or 13-character ISBN.'));
const named = z.object({ name:text(100) }).strict();
const emptyBody = z.object({}).strict();
const credentials = z.object({ email, password });
const profileUpdate = z.object({ name:text(100).optional(), email:email.optional(), current_password:z.string().max(128).optional() }).strict()
  .refine(data=>data.name!==undefined || data.email!==undefined,'Provide a name or email to update.');
const book = z.object({title:text(200),author:text(200),category_id:id,total:z.number().int().min(1).max(1000),
  isbn:isbn.nullable(),publisher:z.string().trim().max(200),cover_id:id.nullable()}).strict();
const bookUpdate = book.extend({total:z.number().int().min(0).max(1000)});
const librarian = requireRole('librarian');
const borrower = requireRole('borrower');
const catalog = `SELECT b.*,c.name AS category FROM books b JOIN categories c ON c.id=b.category_id`;
const noticeList = `SELECT n.id,n.kind,n.created_at,n.read_at,n.email_status,r.borrower_id,b.title,l.due_on::text
  FROM notifications n JOIN borrowing_transactions l ON l.id=n.transaction_id
  JOIN borrowing_requests r ON r.id=l.request_id JOIN books b ON b.id=r.book_id`;

function csvCell(value) {
  let content = String(value ?? '');
  if (/^[\t\r\n]|^\s*[=+@-]/u.test(content)) content = "'" + content;
  return '"' + content.replaceAll('"','""') + '"';
}
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

export function apiRoutes(db, reminders, { reminderSecret, fetcher, notificationStreams=new Set() } = {}) {
  const api = Router();
  const authThrottle = rateLimit({ windowMs: 15*60000, limit: 40, standardHeaders:'draft-8', legacyHeaders:false,
    message:{error:'Too many sign-in attempts. Try again later.'} });
  const passwordThrottle = rateLimit({windowMs:15*60000,limit:10,keyGenerator:req=>String(req.user.id),
    standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Too many password change attempts. Try again later.'}});
  const lookup = bookLookup(fetcher);
  async function assertPickupOpen(date){
    const day=await row(db,`SELECT $1::date>=${today} AS future,extract(dow from $1::date)::int AS weekday`,[date]);
    const closure=await db.query('SELECT 1 FROM library_closures WHERE closed_on=$1',[date]);
    const opening=await row(db,'SELECT is_open FROM library_operating_days WHERE weekday=$1',[day.weekday]);
    if(!day.future||closure.rows.length||!opening.is_open)throw new HttpError(400,'Choose a future pickup date when the library is open.');
  }

  api.post('/reminder-runs', async (req,res) => {
    const supplied = req.get('authorization') ?? '';
    const expected = 'Bearer ' + reminderSecret;
    if (!reminderSecret || Buffer.byteLength(supplied) !== Buffer.byteLength(expected) ||
      !timingSafeEqual(Buffer.from(supplied),Buffer.from(expected))) throw new HttpError(401,'Invalid scheduler credentials.');
    emptyBody.parse(req.body??{});
    res.json(await reminders());
  });

  api.post('/auth/register', authThrottle, async (req,res) => {
    const data = credentials.extend({name:text(100)}).strict().parse(req.body);
    const hash=await hashPassword(data.password);
    const user=await transaction(db,async client=>{
      const created=await row(client,'INSERT INTO users(name,email,password_hash) VALUES($1,$2,$3) RETURNING '+identity,[data.name,data.email,hash]);
      await publishActivity(client,{audience:'librarian',kind:'registration',title:'New student registered',
        message:created.name+' created a borrower account.',destination:'requests'});
      return created;
    });
    await startSession(db,res,user.id);
    res.status(201).json(user);
  });

  api.post('/auth/login', authThrottle, async (req,res) => {
    const data = credentials.strict().parse(req.body);
    const profile=await transaction(db,async client=>{
      const {rows:[user]}=await client.query('SELECT '+identity+',password_hash FROM users WHERE email=$1 FOR UPDATE',[data.email]);
      if (!await checkPassword(data.password,user?.password_hash) || !user.enabled) throw new HttpError(401,'Invalid sign-in details.');
      const token=sessionToken(req);
      if(token) await client.query('DELETE FROM sessions WHERE token_hash=$1',[digest(token)]);
      await startSession(client,res,user.id);
      const {password_hash,...publicProfile}=user;
      return publicProfile;
    });
    res.json(profile);
  });

  api.use(authenticate(db));
  api.get('/payments',async(req,res)=>res.json(await listPayments(db,req.user)));
  api.get('/payments/demo',async(req,res)=>res.json(await listDemoFinePayments(db,req.user)));
  api.post('/payments/demo',borrower,async(req,res)=>{
    emptyBody.parse(req.body);
    const result=await createDemoFinePayment(db,req.user);
    res.status(201).json({...result,checkout_url:'/gcash-checkout.html?id='+result.payment.id});
  });
  api.get('/payments/demo/:id/qr',async(req,res)=>{
    const {payment,qr}=await generateDemoPaymentQr(db,pathId(req),req.user);
    if(req.query.download==='1')res.set('Content-Disposition','attachment; filename=libtrack-gcash-'+payment.reference+'.png');
    res.type('png').send(qr);
  });
  api.get('/payments/demo/:id/receipt',async(req,res)=>{
    const payment=await demoPaymentReceipt(db,pathId(req),req.user);
    if(req.query.download==='1')res.set('Content-Disposition','attachment; filename=libtrack-'+payment.receipt_number+'.html');
    const fines=(payment.related_fines??[]).map(item=>'<li>'+escapeHtml(item.title)+' — ₱'+(Number(item.amount_centavos)/100).toFixed(2)+'</li>').join('');
    const replacementFees=(payment.related_lost_book_fees??[]).map(item=>'<li>Lost Book Replacement Fee — '+escapeHtml(item.title)+' — ₱'+(Number(item.amount_centavos)/100).toFixed(2)+'</li>').join('');
    res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>GCash payment receipt</title><body><main><p><strong>LIBTRACK · SIMULATED PAYMENT</strong></p><h1>GCash payment receipt</h1><p>This is a simulated payment record. Linked fines and replacement fees are recorded as paid in LibTrack for academic presentation only. No GCash transaction was verified and no money was transferred.</p><hr><p>Receipt: ${escapeHtml(payment.receipt_number)}</p><p>Student: ${escapeHtml(payment.student_name)}</p><p>Reference: ${escapeHtml(payment.reference)}</p><p>Payment method: GCash</p><p>Payment date: ${new Date(payment.paid_at).toLocaleString('en-PH',{timeZone:'Asia/Manila'})}</p><h2>Simulated amount ₱${(Number(payment.amount_centavos)/100).toFixed(2)}</h2><h3>Related fines (paid in LibTrack)</h3><ul>${fines||'<li>No fines were associated.</li>'}</ul><h3>Lost Book Replacement Fees (paid in LibTrack)</h3><ul>${replacementFees||'<li>No replacement fees were associated.</li>'}</ul></main></body></html>`);
  });
  api.get('/payments/demo/:id',async(req,res)=>res.json(await getDemoFinePayment(db,pathId(req),req.user)));
  api.post('/payments/demo/:id/simulate',borrower,async(req,res)=>{
    const {outcome}=demoOutcome.parse(req.body);
    res.json(await simulateDemoPayment(db,pathId(req),req.user,outcome));
  });
  api.post('/payments/demo/:id/retry',borrower,async(req,res)=>{
    emptyBody.parse(req.body);
    res.json(await retryDemoPayment(db,pathId(req),req.user));
  });
  api.post('/payments/demo/:id/cancel',borrower,async(req,res)=>{
    emptyBody.parse(req.body);
    res.json(await cancelDemoPayment(db,pathId(req),req.user));
  });
  api.get('/payments/:id/receipt',async(req,res)=>{
    const payment=await paymentReceipt(db,pathId(req),req.user);
    if(payment.status!=='paid')throw new HttpError(409,'A receipt is available after payment is verified.');
    const allocations=(payment.allocations??[]).map(item=>'<li>'+escapeHtml(item.title)+' — ₱'+(Number(item.amount_centavos)/100).toFixed(2)+'</li>').join('');
    if(req.query.download==='1')res.set('Content-Disposition','attachment; filename=libtrack-'+payment.receipt_number+'.html');
    res.type('html').send(`<!doctype html><html><meta charset="utf-8"><title>LibTrack payment receipt</title><body style="font:16px system-ui;max-width:640px;margin:4rem auto;padding:1rem"><h1>LibTrack payment receipt</h1><p>Receipt: ${escapeHtml(payment.receipt_number)}</p><p>Borrower: ${escapeHtml(payment.borrower)}</p><p>Reference: ${escapeHtml(payment.reference)}</p><p>Payment date: ${new Date(payment.paid_at).toLocaleString('en-PH',{timeZone:'Asia/Manila'})}</p><h2>Paid ₱${(Number(payment.amount_centavos)/100).toFixed(2)}</h2><h3>Fine breakdown</h3><ul>${allocations}</ul><p>Provider transaction: ${escapeHtml(payment.provider_payment_id??'')}</p><button onclick="print()">Print or save as PDF</button></body></html>`);
  });
  api.post('/auth/logout', async (req,res) => {
    emptyBody.parse(req.body??{});
    await db.query('DELETE FROM sessions WHERE token_hash=$1',[digest(sessionToken(req))]);
    res.clearCookie('libtrack',cookieOptions).sendStatus(204);
  });
  api.get('/users/me',(req,res)=>res.json(req.user));
  api.put('/users/me',async (req,res)=>{
    const data=profileUpdate.parse(req.body);
    const profile=await transaction(db,async client=>{
      const account=await row(client,'SELECT email,password_hash FROM users WHERE id=$1 AND enabled FOR UPDATE',[req.user.id]);
      const emailChanged=data.email!==undefined && data.email!==account.email;
      if(emailChanged){
        if(!data.current_password)throw new HttpError(400,'Enter your current password to change your email.');
        if(!await checkPassword(data.current_password,account.password_hash))throw new HttpError(403,'Current password is incorrect.');
      }
      const updated=await row(client,'UPDATE users SET name=coalesce($1,name),email=coalesce($2,email) WHERE id=$3 RETURNING '+identity,
        [data.name??null,data.email??null,req.user.id]);
      if(emailChanged){
        await client.query('DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2',[req.user.id,digest(sessionToken(req))]);
        await audit(client,req.user.id,'changed_email',req.user.id);
      }
      return updated;
    });
    res.json(profile);
  });
  api.get('/users/me/password',(_req,res)=>res.sendStatus(204));
  api.put('/users/me/password',passwordThrottle,async (req,res)=>{
    const {current_password:current,new_password:next}=passwordChange.parse(req.body);
    await transaction(db,async client=>{
      const {password_hash:previous}=await row(client,'SELECT password_hash FROM users WHERE id=$1 AND enabled FOR UPDATE',[req.user.id]);
      if(!await checkPassword(current,previous))throw new HttpError(403,'Current password is incorrect.');
      if(current===next)throw new HttpError(400,'Choose a password different from your current password.');
      await client.query('UPDATE users SET password_hash=$1 WHERE id=$2',[await hashPassword(next),req.user.id]);
      await client.query('DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2',[req.user.id,digest(sessionToken(req))]);
      await audit(client,req.user.id,'changed_password',req.user.id);
    });
    res.sendStatus(204);
  });
  api.get('/users',librarian,async (req,res)=>res.json((await db.query("SELECT "+identity+" FROM users WHERE role='borrower' ORDER BY name,id")).rows));
  api.patch('/users/:id',librarian,async (req,res)=>{
    const {enabled}=z.object({enabled:z.boolean()}).strict().parse(req.body);
    const result = await transaction(db, async client => {
      const userId=pathId(req);
      const previous=await row(client,"SELECT "+identity+" FROM users WHERE id=$1 AND role='borrower' FOR UPDATE",[userId]);
      if(previous.enabled===enabled)return previous;
      const profile=await row(client,'UPDATE users SET enabled=$1 WHERE id=$2 RETURNING '+identity,[enabled,userId]);
      if (!enabled) await client.query('DELETE FROM sessions WHERE user_id=$1',[profile.id]);
      await audit(client,req.user.id,enabled?'enabled_user':'disabled_user',profile.id);
      await publishActivity(client,{recipientId:profile.id,kind:'account',title:'Borrower account updated',
        message:enabled?'Your borrower account was re-enabled.':'Your borrower account was disabled.',destination:'requests'});
      return profile;
    });
    res.json(result);
  });

  api.get('/categories',async (req,res)=>res.json((await db.query('SELECT * FROM categories ORDER BY name')).rows));
  api.post('/categories',librarian,async (req,res)=>{
    const {name}=named.parse(req.body);
    res.status(201).json(await row(db,'INSERT INTO categories(name) VALUES($1) RETURNING *',[name]));
  });
  api.put('/categories/:id',librarian,async (req,res)=>{
    const {name}=named.parse(req.body);
    res.json(await row(db,'UPDATE categories SET name=$1 WHERE id=$2 RETURNING *',[name,pathId(req)]));
  });
  api.delete('/categories/:id',librarian,async (req,res)=>{
    await row(db,'DELETE FROM categories WHERE id=$1 RETURNING id',[pathId(req)]);
    res.sendStatus(204);
  });

  api.get('/books',async (req,res)=>{
    const q=z.string().trim().max(100).optional().parse(req.query.q) ?? '';
    res.json((await db.query(catalog+" WHERE NOT b.archived AND (b.title ILIKE $1 OR b.author ILIKE $1 OR b.isbn ILIKE $1) ORDER BY b.title,b.id",['%'+q+'%'])).rows);
  });
  api.get('/books/archived',librarian,async (_req,res)=>{
    res.json((await db.query(catalog+' WHERE b.archived ORDER BY b.title,b.id')).rows);
  });
  api.get('/books/:id',async (req,res)=>res.json(await row(db,catalog+' WHERE b.id=$1 AND NOT b.archived',[pathId(req)])));
  api.post('/books',librarian,async (req,res)=>{
    const data=book.parse(req.body);
    const added=await transaction(db,async client=>{
      const record=await row(client,`INSERT INTO books(title,author,category_id,total,available,isbn,publisher,cover_id)
        VALUES($1,$2,$3,$4,$4,$5,$6,$7) RETURNING *`,[data.title,data.author,data.category_id,data.total,data.isbn,data.publisher,data.cover_id]);
      await publishActivity(client,{audience:'borrower',kind:'new_book',title:'New in the catalog',
        message:record.title+' by '+record.author+' is available. '+record.available+' copies in stock.',
        destination:'catalog',entityId:record.id,coverId:record.cover_id});
      return record;
    });
    res.status(201).json(added);
  });
  api.put('/books/:id',librarian,async (req,res)=>{
    const data=bookUpdate.parse(req.body);
    const updated=await transaction(db,async client=>{
      const existing=await row(client,'SELECT total,available FROM books WHERE id=$1 AND NOT archived FOR UPDATE',[pathId(req)]);
      const active=existing.total-existing.available;
      if(data.total<active) throw new HttpError(409,'Total copies cannot be below the number currently loaned.');
      const record=await row(client,`UPDATE books SET title=$1,author=$2,category_id=$3,total=$4,available=$5,isbn=$6,publisher=$7,cover_id=$8
        WHERE id=$9 RETURNING *`,[data.title,data.author,data.category_id,data.total,data.total-active,data.isbn,data.publisher,data.cover_id,pathId(req)]);
      await notifyAvailability(client,record,existing.available);
      return record;
    });
    res.json(updated);
  });
  api.delete('/books/:id',librarian,async (req,res)=>{
    await transaction(db,async client=>{
      const result=await row(client,'SELECT * FROM books WHERE id=$1 AND NOT archived FOR UPDATE',[pathId(req)]);
      if(result.total!==result.available) throw new HttpError(409,'Return active loans before deleting this book.');
      const open=await client.query("SELECT 1 FROM borrowing_requests WHERE book_id=$1 AND status IN ('pending','approved')",[pathId(req)]);
      if(open.rows.length) throw new HttpError(409,'Resolve open requests before deleting this book.');
      await client.query('UPDATE books SET archived=true WHERE id=$1',[pathId(req)]);
      await audit(client,req.user.id,'archived_book',pathId(req));
    });
    res.sendStatus(204);
  });
  api.patch('/books/:id/restore',librarian,async (req,res)=>{
    emptyBody.parse(req.body);
    const bookId=pathId(req);
    const restored=await transaction(db,async client=>{
      const existing=await row(client,'SELECT archived FROM books WHERE id=$1 FOR UPDATE',[bookId]);
      if(!existing.archived)throw new HttpError(409,'This book is already in the active catalog.');
      const record=await row(client,'UPDATE books SET archived=false WHERE id=$1 RETURNING *',[bookId]);
      await audit(client,req.user.id,'restored_book',bookId);
      return record;
    });
    res.json(restored);
  });
  api.get('/external/books/:isbn',librarian,async(req,res)=>res.json(await lookup(isbn.parse(req.params.isbn))));
  api.get('/external/covers/:id',async(req,res)=>{
    const coverId=pathId(req);
    await row(db,'SELECT id FROM books WHERE cover_id=$1 AND NOT archived LIMIT 1',[coverId]);
    const cover=await bookCover(coverId,fetcher);
    res.set('Cache-Control','private, max-age=86400').type(cover.type).send(cover.data);
  });

  api.get('/calendar',async(_req,res)=>{
    const [closures,days]=await Promise.all([db.query('SELECT id,closed_on::text,name,kind FROM library_closures ORDER BY closed_on'),db.query('SELECT weekday,is_open FROM library_operating_days ORDER BY weekday')]);
    res.json({closures:closures.rows,operating_days:days.rows});
  });
  api.post('/calendar/closures',librarian,async(req,res)=>{
    const data=z.object({closed_on:z.iso.date(),name:text(100),kind:z.enum(['holiday','closure'])}).strict().parse(req.body);
    res.status(201).json(await row(db,'INSERT INTO library_closures(closed_on,name,kind) VALUES($1,$2,$3) RETURNING id,closed_on::text,name,kind',[data.closed_on,data.name,data.kind]));
  });
  api.delete('/calendar/closures/:id',librarian,async(req,res)=>{await row(db,'DELETE FROM library_closures WHERE id=$1 RETURNING id',[pathId(req)]);res.sendStatus(204);});
  api.put('/calendar/operating-days',librarian,async(req,res)=>{
    const {days}=z.object({days:z.array(z.object({weekday:z.number().int().min(0).max(6),is_open:z.boolean()}).strict()).length(7)}).strict().parse(req.body);
    if(new Set(days.map(d=>d.weekday)).size!==7)throw new HttpError(400,'Provide each weekday exactly once.');
    await transaction(db,async client=>{for(const day of days)await client.query('INSERT INTO library_operating_days(weekday,is_open) VALUES($1,$2) ON CONFLICT(weekday) DO UPDATE SET is_open=excluded.is_open',[day.weekday,day.is_open]);});
    res.json({days});
  });

  api.get('/borrowing-requests',async(req,res)=>res.json(await listCirculation(db,req.user,false)));
  api.post('/borrowing-requests',borrower,async(req,res)=>{
    const input=z.object({book_id:id.optional(),book_ids:z.array(id).min(1).max(20).optional(),pickup_on:z.iso.date().optional(),expected_return_on:z.iso.date().optional()}).strict()
      .refine(data=>Boolean(data.book_id||data.book_ids),'Select at least one book.')
      .refine(data=>!(data.book_id&&data.book_ids),'Send either book_id or book_ids.').parse(req.body);
    const ids=input.book_ids??[input.book_id];
    if(input.pickup_on)await assertPickupOpen(input.pickup_on);
    if(input.expected_return_on){
      const valid=await row(db,`SELECT $1::date>=${today} AS valid`,[input.expected_return_on]);
      if(!valid.valid)throw new HttpError(400,'Expected return date cannot be in the past.');
    }
    if(input.expected_return_on&&input.pickup_on&&input.expected_return_on<input.pickup_on)throw new HttpError(400,'Expected return date must be on or after pickup.');
    const options={pickup_on:input.pickup_on,expected_return_on:input.expected_return_on};
    if(input.book_id)return res.status(201).json(await requestBook(db,req.user.id,input.book_id,options));
    res.status(201).json(await requestBooks(db,req.user.id,ids,options));
  });
  api.patch('/borrowing-requests/:id',librarian,async(req,res)=>{
    const {status,reason}=z.object({status:z.enum(['approved','rejected','cancelled']),reason:z.string().trim().max(400).optional()}).strict().parse(req.body);
    if(reason&&status!=='rejected')throw new HttpError(400,'A reason is supported for rejected requests.');
    res.json(await reviewRequest(db,req.user.id,pathId(req),status,reason));
  });
  api.post('/borrowing-requests/:id/cancel',borrower,async(req,res)=>{
    emptyBody.parse(req.body);
    res.json(await cancelOwnRequest(db,req.user.id,pathId(req)));
  });
  api.post('/borrowing-requests/:id/reschedule',borrower,async(req,res)=>{
    const data=z.object({pickup_on:z.iso.date(),expected_return_on:z.iso.date().nullable().optional()}).strict().parse(req.body);
    await assertPickupOpen(data.pickup_on);
    if(data.expected_return_on){
      const date=await row(db,`SELECT $1::date>=${today} AS valid`,[data.expected_return_on]);
      if(!date.valid||data.expected_return_on<data.pickup_on)throw new HttpError(400,'Expected return must be on or after the pickup date.');
    }
    const updated=await transaction(db,async client=>{
      const request=await row(client,'SELECT * FROM borrowing_requests WHERE id=$1 AND borrower_id=$2 FOR UPDATE',[pathId(req),req.user.id]);
      if(!['pending','approved'].includes(request.status))throw new HttpError(409,'Only open requests can be rescheduled.');
      if(request.request_group_id){
        await client.query("UPDATE borrowing_requests SET pickup_on=$1,expected_return_on=$2,status=CASE WHEN status='approved' THEN 'pending' ELSE status END WHERE request_group_id=$3 AND borrower_id=$4 AND status IN('pending','approved')",
          [data.pickup_on,data.expected_return_on??null,request.request_group_id,req.user.id]);
        await client.query("UPDATE borrowing_request_groups SET pickup_on=$1,expected_return_on=$2,status='pending' WHERE id=$3",
          [data.pickup_on,data.expected_return_on??null,request.request_group_id]);
      }else await client.query("UPDATE borrowing_requests SET pickup_on=$1,expected_return_on=$2,status=CASE WHEN status='approved' THEN 'pending' ELSE status END WHERE id=$3",
        [data.pickup_on,data.expected_return_on??null,request.id]);
      const result=await row(client,'SELECT * FROM borrowing_requests WHERE id=$1',[request.id]);
      await publishActivity(client,{recipientId:req.user.id,kind:'rescheduled',title:'Pickup schedule changed',message:'Your schedule for the request was updated. Librarian review may be required.',destination:'requests',entityId:request.id});
      await publishActivity(client,{audience:'librarian',kind:'rescheduled',title:'Borrower requested a schedule change',message:'A borrowing request pickup or return date changed and may need approval.',destination:'requests',entityId:request.id});
      return result;
    });
    res.json(updated);
  });
  api.get('/borrowing-transactions',async(req,res)=>res.json(await listCirculation(db,req.user,true)));
  api.post('/borrowing-transactions',librarian,async(req,res)=>{
    const {request_id}=z.object({request_id:id}).strict().parse(req.body);
    res.status(201).json(await issueBook(db,req.user.id,request_id));
  });
  api.get('/lost-books',async(req,res)=>res.json(await listLostBookReports(db,req.user)));
  api.post('/borrowing-transactions/:id/lost-report',borrower,async(req,res)=>{
    const {explanation=''}=lostReportInput.parse(req.body??{});
    res.status(201).json(await reportLostBook(db,req.user,pathId(req),explanation));
  });
  api.post('/lost-book-reports/:id/cancellation-request',borrower,async(req,res)=>{
    emptyBody.parse(req.body??{});
    res.json(await requestLostBookCancellation(db,req.user,pathId(req)));
  });
  api.post('/lost-book-reports/:id/recovery-request',borrower,async(req,res)=>{
    emptyBody.parse(req.body??{});
    res.json(await requestLostBookRecovery(db,req.user,pathId(req)));
  });
  api.patch('/lost-book-reports/:id/review',librarian,async(req,res)=>{
    const input=lostReviewInput.parse(req.body);
    res.json(await reviewLostBookReport(db,req.user,pathId(req),{
      decision:input.decision,replacementFeeCentavos:input.replacement_fee_centavos,
      notes:input.notes??'',bookRecovered:input.book_recovered??false
    }));
  });
  api.get('/returns/:id/preview',librarian,async(req,res)=>{
    const loan=await row(db,loanDetails+' WHERE l.id=$1',[pathId(req)]);
    if(loan.returned_on||loan.status==='lost'||loan.status==='lost_pending_review')
      throw new HttpError(409,'This loan cannot be returned while its lost-book report is unresolved.');
    res.json(loan);
  });
  api.get('/users/:id/loans',librarian,async(req,res)=>{
    const borrowerId=pathId(req);
    await row(db,"SELECT id FROM users WHERE id=$1 AND role='borrower'",[borrowerId]);
    res.json(await listCirculation(db,{role:'borrower',id:borrowerId},true));
  });
  api.post('/returns',librarian,async(req,res)=>{
    const {transaction_id,expected_fine_centavos}=z.object({transaction_id:id,
      expected_fine_centavos:z.string().regex(/^\d{1,18}$/).optional()}).strict().parse(req.body);
    res.status(201).json(await returnBook(db,req.user.id,transaction_id,expected_fine_centavos));
  });

  api.post('/notifications/runs',librarian,async(req,res)=>{
    emptyBody.parse(req.body);
    res.json(await reminders());
  });
  api.get('/notifications',async(req,res)=>{
    const own=req.user.role==='borrower';
    res.json((await db.query(noticeList+(own?' WHERE r.borrower_id=$1':'')+' ORDER BY n.id DESC',own?[req.user.id]:[])).rows);
  });
  api.get('/notifications/activity',async(req,res)=>res.json(await listActivity(db,req.user)));
  api.get('/notifications/unread',async(req,res)=>res.json({count:await unreadCount(db,req.user)}));
  api.get('/notifications/state',async(req,res)=>res.json(await inboxSnapshot(db,req.user)));
  api.get('/notifications/inbox',async(req,res)=>{
    const query=z.object({status:z.enum(['all','unread','read','archived']).default('all'),
      category:z.string().max(32).default(''),search:z.string().trim().max(100).default(''),
      limit:z.coerce.number().int().min(1).max(50).default(20),offset:z.coerce.number().int().min(0).max(100000).default(0)}).strict().parse(req.query);
    res.json(await listInbox(db,req.user,query));
  });
  api.get('/notifications/stream',async(req,res)=>{
    res.set({'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'});
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    notificationStreams.add(res);
    const tokenHash=digest(sessionToken(req));
    let previous;
    let timer;
    let closed=false;
    res.on('close',()=>{closed=true;clearTimeout(timer);notificationStreams.delete(res);});
    async function tick(){
      if(closed)return;
      try{
        const {rows}=await db.query(`SELECT 1 FROM sessions s JOIN users u ON u.id=s.user_id
          WHERE s.token_hash=$1 AND s.expires_at>now() AND u.enabled`,[tokenHash]);
        if(!rows.length){res.end('event: session-ended\ndata: {}\n\n');return;}
        const state=JSON.stringify(await inboxSnapshot(db,req.user));
        if(closed)return;
        if(state!==previous){res.write('event: inbox\ndata: '+state+'\n\n');previous=state;}
        else res.write(': heartbeat\n\n');
      }catch{
        if(!closed)res.end();
        return;
      }
      timer=setTimeout(tick,2500);
    }
    await tick();
  });
  api.get('/notifications/preferences',async(req,res)=>res.json(await getPreferences(db,req.user)));
  api.put('/notifications/preferences',async(req,res)=>{
    const settings=z.object({popups:z.boolean(),new_books:z.boolean(),availability:z.boolean(),announcements:z.boolean(),sound:z.boolean(),email:z.boolean()}).strict().parse(req.body);
    res.json(await savePreferences(db,req.user,settings));
  });
  api.patch('/notifications/inbox/:source/:id',async(req,res)=>{
    const source=z.enum(['activity','reminder']).parse(req.params.source);
    const action=z.object({action:z.enum(['read','archive'])}).strict().parse(req.body).action;
    if(source==='reminder'&&req.user.role!=='borrower')throw new HttpError(404,'Record not found.');
    res.json(await (action==='read'?markInboxRead:archiveInbox)(db,req.user,source,pathId(req)));
  });
  api.post('/notifications/read-all',async(req,res)=>{
    emptyBody.parse(req.body);
    await transaction(db,client=>markAllInboxRead(client,req.user));
    res.sendStatus(204);
  });

  api.get('/announcements',librarian,async(req,res)=>{
    const offset=z.coerce.number().int().min(0).max(100000).default(0).parse(req.query.offset);
    res.json((await db.query('SELECT id,title,message,audience,created_at,archived_at FROM library_announcements ORDER BY id DESC LIMIT 20 OFFSET $1',[offset])).rows);
  });
  api.post('/announcements',librarian,async(req,res)=>{
    const input=z.object({title:text(120),message:text(1200),audience:z.enum(['borrower','librarian','all'])}).strict().parse(req.body);
    const announcement=await transaction(db,async client=>{
      const published=await row(client,`INSERT INTO library_announcements(title,message,audience,author_id)
        VALUES($1,$2,$3,$4) RETURNING id,title,message,audience,created_at,archived_at`,
        [input.title,input.message,input.audience,req.user.id]);
      for(const audience of input.audience==='all'?['borrower','librarian']:[input.audience]){
        await publishActivity(client,{audience,kind:'announcement',title:input.title,message:input.message,
          destination:'catalog',announcementId:published.id});
      }
      return published;
    });
    res.status(201).json(announcement);
  });
  api.patch('/announcements/:id',librarian,async(req,res)=>{
    z.object({archived:z.literal(true)}).strict().parse(req.body);
    res.json(await row(db,`UPDATE library_announcements SET archived_at=coalesce(archived_at,now())
      WHERE id=$1 RETURNING id,archived_at`,[pathId(req)]));
  });
  api.patch('/notifications/activity/:id',async(req,res)=>{
    z.object({read:z.literal(true)}).strict().parse(req.body);
    res.json(await markActivityRead(db,req.user,pathId(req)));
  });
  api.patch('/notifications/:id',borrower,async(req,res)=>{
    z.object({read:z.literal(true)}).strict().parse(req.body);
    res.json(await row(db,`UPDATE notifications n SET read_at=coalesce(read_at,now()) FROM borrowing_transactions l, borrowing_requests r
      WHERE n.id=$1 AND l.id=n.transaction_id AND r.id=l.request_id AND r.borrower_id=$2 RETURNING n.id,n.read_at`,[pathId(req),req.user.id]));
  });
  api.get('/policy',async(req,res)=>res.json(await row(db,'SELECT loan_days,max_loans,fine_enabled,daily_fine_centavos FROM policies WHERE id=1')));
  api.put('/policy',librarian,async(req,res)=>{
    const data=z.object({loan_days:z.number().int().min(1).max(90),max_loans:z.number().int().min(1).max(20),
      fine_enabled:z.boolean().optional(),daily_fine_centavos:z.number().int().min(0).max(1000000).optional()}).strict().parse(req.body);
    const policy=await transaction(db,async client=>{
      const current=await row(client,'SELECT loan_days,max_loans,fine_enabled,daily_fine_centavos FROM policies WHERE id=1 FOR UPDATE');
      const enabled=data.fine_enabled??current.fine_enabled;
      const rate=data.daily_fine_centavos??current.daily_fine_centavos;
      if(current.loan_days===data.loan_days&&current.max_loans===data.max_loans&&current.fine_enabled===enabled&&current.daily_fine_centavos===rate)return current;
      const updated=await row(client,`UPDATE policies SET loan_days=$1,max_loans=$2,fine_enabled=$3,daily_fine_centavos=$4
        WHERE id=1 RETURNING loan_days,max_loans,fine_enabled,daily_fine_centavos`,[data.loan_days,data.max_loans,enabled,rate]);
      await publishActivity(client,{audience:'borrower',kind:'policy',title:'Borrowing policy updated',
        message:'New loans are due in '+updated.loan_days+' days. The active loan limit is '+updated.max_loans+'. '+(enabled?'New loans accrue '+peso(rate)+' per overdue day.':'New loans do not accrue late fines.')+' Existing loan rates stay the same.',destination:'loans'});
      return updated;
    });
    res.json(policy);
  });
  api.get('/reports/circulation',librarian,async(req,res)=>{
    const report=await listCirculation(db,req.user,true);
    if(req.query.format!=='csv') return res.json(report);
    const keys=['id','borrower','title','status','issued_on','due_on','returned_on','overdue_days'];
    keys.push('daily_fine_php','late_fine_php','final_fine_php');
    const directory=await mkdtemp(join(tmpdir(),'libtrack-report-'));
    try {
      const reportFile=join(directory,'libtrack-circulation.csv');
      const rows=report.map(record=>({...record,daily_fine_php:decimalPesos(record.daily_fine_centavos),
        late_fine_php:decimalPesos(record.fine_centavos),
        final_fine_php:record.final_fine_centavos===null?'':decimalPesos(record.final_fine_centavos)}));
      await writeFile(reportFile,[keys.join(','),...rows.map(record=>keys.map(key=>csvCell(record[key])).join(','))].join('\r\n'),{mode:0o600,flag:'wx'});
      res.set('Cache-Control','private, no-store');
      await new Promise((resolve,reject)=>res.download(reportFile,error=>error?reject(error):resolve()));
    } finally {
      await rm(directory,{recursive:true,force:true,maxRetries:3});
    }
  });
  api.get('/reports/payments',librarian,async(req,res)=>{
    const records=await listPayments(db,req.user);
    if(req.query.format!=='csv')return res.json(records);
    const keys=['reference','borrower','amount_php','status','provider_session_id','provider_payment_id','created_at','paid_at','receipt_number'];
    const rows=records.map(item=>({...item,amount_php:decimalPesos(item.amount_centavos),provider_session_id:item.provider_session_id??'',provider_payment_id:item.provider_payment_id??'',paid_at:item.paid_at??''}));
    const directory=await mkdtemp(join(tmpdir(),'libtrack-payments-'));
    try{
      const reportFile=join(directory,'libtrack-payments.csv');
      await writeFile(reportFile,[keys.join(','),...rows.map(record=>keys.map(key=>csvCell(record[key])).join(','))].join('\r\n'),{mode:0o600,flag:'wx'});
      res.set('Cache-Control','private, no-store');
      await new Promise((resolve,reject)=>res.download(reportFile,error=>error?reject(error):resolve()));
    }finally{await rm(directory,{recursive:true,force:true,maxRetries:3});}
  });
  api.get('/dashboard',async(req,res)=>{
    const own=req.user.role==='borrower';
    const params=own?[req.user.id]:[];
    const condition=own?' WHERE r.borrower_id=$1':'';
    const totals=await row(db,`SELECT count(*) FILTER(WHERE l.id IS NOT NULL AND l.returned_on IS NULL AND l.lost_on IS NULL)::int AS active,
      count(*) FILTER(WHERE l.returned_on IS NULL AND l.lost_on IS NULL AND l.due_on<${today})::int AS overdue,
      count(*) FILTER(WHERE r.status='pending')::int AS pending,
      count(*) FILTER(WHERE l.returned_on IS NULL AND l.lost_on IS NULL AND l.due_on<${today} AND l.daily_fine_centavos>0)::int AS overdue_with_fines,
      coalesce(sum(greatest(${fineAmount}-l.fine_paid_centavos,0)) FILTER(WHERE l.id IS NOT NULL AND l.returned_on IS NULL AND l.lost_on IS NULL),0)::text AS active_fine_centavos,
      coalesce(sum(greatest(${fineAmount}-l.fine_paid_centavos,0)) FILTER(WHERE l.id IS NOT NULL),0)::text AS total_fine_centavos
      FROM borrowing_requests r LEFT JOIN borrowing_transactions l ON l.request_id=r.id`+condition,params);
    const lostFees=await row(db,`SELECT coalesce(sum(amount_centavos),0)::text AS outstanding_replacement_fee_centavos
      FROM lost_book_fees WHERE status='due'${own?' AND borrower_id=$1':''}`,params);
    const inventory=await row(db,'SELECT count(*)::int AS titles,coalesce(sum(available),0)::int AS available FROM books WHERE NOT archived');
    res.json({...totals,...lostFees,...inventory});
  });
  return api;
}
