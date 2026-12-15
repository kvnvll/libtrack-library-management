import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { transaction } from '../db/index.js';
import { HttpError, row } from '../utils/errors.js';
import { fineAmount } from './fines.js';
import { publishActivity } from './activity-notifications.js';

const demoQrPayload=reference=>'LIBTRACK-SIMULATED|NO-MONEY-TRANSFER|'+reference;
const paymentWindowMs=10*60*1000;
const qrOptions={type:'png',errorCorrectionLevel:'Q',width:360,margin:2,color:{dark:'#123b78',light:'#ffffff'}};
const paymentSelect=`SELECT p.id,p.borrower_id,u.name AS student_name,p.amount_centavos::text,p.status,p.payment_method,
  p.reference,p.description,p.attempt_count,p.created_at,p.updated_at,p.paid_at,p.receipt_number,
  coalesce((SELECT json_agg(json_build_object('transaction_id',link.transaction_id,'title',book.title,
    'amount_centavos',link.fine_amount_centavos::text))
    FROM demo_fine_payment_links link JOIN borrowing_transactions loan ON loan.id=link.transaction_id
    JOIN borrowing_requests request ON request.id=loan.request_id JOIN books book ON book.id=request.book_id
    WHERE link.demo_payment_id=p.id),'[]'::json) AS related_fines,
  coalesce((SELECT json_agg(json_build_object('fee_id',fee.id,'report_id',report.id,'title',book.title,
    'amount_centavos',link.fee_amount_centavos::text))
    FROM demo_lost_book_payment_links link JOIN lost_book_fees fee ON fee.id=link.lost_book_fee_id
    JOIN lost_book_reports report ON report.id=fee.report_id
    JOIN borrowing_transactions loan ON loan.id=report.transaction_id
    JOIN borrowing_requests request ON request.id=loan.request_id JOIN books book ON book.id=request.book_id
    WHERE link.demo_payment_id=p.id),'[]'::json) AS related_lost_book_fees
  FROM demo_fine_payments p JOIN users u ON u.id=p.borrower_id`;

async function findDemoPayment(db,paymentId,user){
  const scope=user.role==='librarian'?'':' AND p.borrower_id=$2';
  const params=user.role==='librarian'?[paymentId]:[paymentId,user.id];
  const result=await db.query(`${paymentSelect} WHERE p.id=$1${scope}`,params);
  if(!result.rows[0])throw new HttpError(404,'Payment not found.');
  return result.rows[0];
}

async function lockDemoPayment(client,paymentId,user){
  const scope=user.role==='librarian'?'':' AND p.borrower_id=$2';
  return row(client,`SELECT p.*,u.name AS student_name FROM demo_fine_payments p
    JOIN users u ON u.id=p.borrower_id WHERE p.id=$1${scope} FOR UPDATE OF p`,
  user.role==='librarian'?[paymentId]:[paymentId,user.id]);
}

async function lockBorrower(client,user){
  await row(client,"SELECT id FROM users WHERE id=$1 AND role='borrower' FOR UPDATE",[user.id]);
}

async function notifyPayment(client,payment,{status,title,message}){
  await publishActivity(client,{recipientId:payment.borrower_id,kind:'demo_payment_'+status,title,
    message,destination:'payments',entityId:payment.id});
  await publishActivity(client,{audience:'librarian',kind:'demo_payment_'+status,title,
    message:payment.student_name+': '+message,destination:'payments',entityId:payment.id});
}

export async function cancelPendingDemoPaymentForBorrower(client,borrowerId,reason){
  const pending=(await client.query(`SELECT p.id,p.borrower_id,p.reference,u.name AS student_name
    FROM demo_fine_payments p JOIN users u ON u.id=p.borrower_id
    WHERE p.borrower_id=$1 AND p.status='pending' FOR UPDATE OF p`,[borrowerId])).rows;
  for(const payment of pending){
    await client.query("UPDATE demo_fine_payments SET status='cancelled',updated_at=now() WHERE id=$1",[payment.id]);
    await notifyPayment(client,payment,{status:'cancelled',title:'Simulated GCash checkout cancelled',
      message:'Simulated GCash payment '+payment.reference+' was cancelled. '+reason+' No GCash transaction or money transfer occurred.'});
  }
}

export async function cancelDemoPaymentsForLostBookFee(client,feeId,reason){
  const payments=(await client.query(`SELECT p.id,p.borrower_id,p.reference,u.name AS student_name
    FROM demo_fine_payments p JOIN users u ON u.id=p.borrower_id
    JOIN demo_lost_book_payment_links link ON link.demo_payment_id=p.id
    WHERE link.lost_book_fee_id=$1 AND p.status IN ('pending','failed') FOR UPDATE OF p`,[feeId])).rows;
  for(const payment of payments){
    await client.query("UPDATE demo_fine_payments SET status='cancelled',updated_at=now() WHERE id=$1",[payment.id]);
    await notifyPayment(client,payment,{status:'cancelled',title:'Simulated GCash checkout cancelled',
      message:'Simulated GCash payment '+payment.reference+' was cancelled. '+reason+' No GCash transaction or money transfer occurred.'});
  }
}

export async function createDemoFinePayment(db,borrower){
  if(borrower.role!=='borrower')throw new HttpError(403,'Only students can start a simulated GCash payment.');
  const prepared=await transaction(db,async client=>{
    const account=await row(client,"SELECT id,name FROM users WHERE id=$1 AND role='borrower' AND enabled FOR UPDATE",[borrower.id]);
    const existing=await client.query("SELECT id FROM demo_fine_payments WHERE borrower_id=$1 AND status='pending' FOR UPDATE",[borrower.id]);
    if(existing.rows[0])return {id:existing.rows[0].id,created:false};
    const balances=await client.query(`SELECT l.id AS transaction_id,b.title,
      greatest(${fineAmount}-l.fine_paid_centavos,0)::bigint AS fine_amount_centavos
      FROM borrowing_transactions l JOIN borrowing_requests r ON r.id=l.request_id
      JOIN books b ON b.id=r.book_id WHERE r.borrower_id=$1
      AND greatest(${fineAmount}-l.fine_paid_centavos,0)>0 ORDER BY l.due_on,l.id`,[borrower.id]);
    const fees=await client.query(`SELECT fee.id AS fee_id,b.title,fee.amount_centavos
      FROM lost_book_fees fee JOIN lost_book_reports report ON report.id=fee.report_id
      JOIN borrowing_transactions loan ON loan.id=report.transaction_id
      JOIN borrowing_requests request ON request.id=loan.request_id JOIN books b ON b.id=request.book_id
      WHERE fee.borrower_id=$1 AND fee.status='due' AND report.status='approved'
      ORDER BY fee.created_at,fee.id`,[borrower.id]);
    const fineTotal=balances.rows.reduce((sum,item)=>sum+BigInt(item.fine_amount_centavos),0n);
    const feeTotal=fees.rows.reduce((sum,item)=>sum+BigInt(item.amount_centavos),0n);
    const outstanding=fineTotal+feeTotal;
    const amount=outstanding>0n?outstanding:1000n;
    const description=outstanding>0n
      ?fineTotal>0n&&feeTotal>0n
        ?'Outstanding library fines and Lost Book Replacement Fees (simulated GCash payment).'
        :feeTotal>0n?'Lost Book Replacement Fee (simulated GCash payment).'
          :'Outstanding library fines (simulated GCash payment).'
      :'Sample library fee (simulated GCash payment).';
    const reference='LT-GCASH-'+randomUUID().replaceAll('-','').toUpperCase();
    const payment=await row(client,`INSERT INTO demo_fine_payments(borrower_id,amount_centavos,reference,description)
      VALUES($1,$2,$3,$4) RETURNING id,borrower_id,amount_centavos::text,status,reference,description`,
      [borrower.id,amount.toString(),reference,description]);
    for(const balance of balances.rows){
      await client.query(`INSERT INTO demo_fine_payment_links(demo_payment_id,transaction_id,fine_amount_centavos)
        VALUES($1,$2,$3)`,[payment.id,balance.transaction_id,String(balance.fine_amount_centavos)]);
    }
    for(const fee of fees.rows){
      await client.query(`INSERT INTO demo_lost_book_payment_links(demo_payment_id,lost_book_fee_id,fee_amount_centavos)
        VALUES($1,$2,$3)`,[payment.id,fee.fee_id,String(fee.amount_centavos)]);
    }
    const detail={...payment,student_name:account.name};
    await notifyPayment(client,detail,{status:'pending',title:'Simulated GCash payment started',
      message:'Simulated GCash payment '+reference+' is pending. No GCash transaction or money transfer occurred.'});
    return {id:payment.id,created:true};
  });
  return {payment:await findDemoPayment(db,prepared.id,borrower),created:prepared.created};
}

export async function getDemoFinePayment(db,paymentId,user){
  return findDemoPayment(db,paymentId,user);
}

export async function generateDemoPaymentQr(db,paymentId,user){
  const payment=await findDemoPayment(db,paymentId,user);
  return {payment,qr:await QRCode.toBuffer(demoQrPayload(payment.reference),qrOptions)};
}

export async function listDemoFinePayments(db,user){
  const scope=user.role==='borrower'?'WHERE p.borrower_id=$1':'';
  const params=user.role==='borrower'?[user.id]:[];
  return (await db.query(`${paymentSelect} ${scope} ORDER BY p.created_at DESC,p.id DESC`,params)).rows;
}

export async function simulateDemoPayment(db,paymentId,user,outcome){
  if(user.role!=='borrower')throw new HttpError(403,'Only the student can confirm this simulated GCash payment.');
  if(!['successful','failed'].includes(outcome))throw new HttpError(400,'Choose a supported payment result.');
  await transaction(db,async client=>{
    await lockBorrower(client,user);
    const payment=await lockDemoPayment(client,paymentId,user);
    if(payment.status===outcome)return;
    if(payment.status!=='pending')throw new HttpError(409,'Only a pending payment can be confirmed.');
    const attemptStartedAt=payment.attempt_count>1?payment.updated_at:payment.created_at;
    if(Date.now()-new Date(attemptStartedAt).getTime()>=paymentWindowMs)
      throw new HttpError(409,'This GCash checkout expired. Cancel it and start a new payment.');
    const paid=outcome==='successful';
    const linkedFees=paid?await client.query(`SELECT fee.id,fee.status,report.status AS report_status
      FROM demo_lost_book_payment_links link JOIN lost_book_fees fee ON fee.id=link.lost_book_fee_id
      JOIN lost_book_reports report ON report.id=fee.report_id
      WHERE link.demo_payment_id=$1 FOR UPDATE OF fee`,[paymentId]):{rows:[]};
    if(linkedFees.rows.some(fee=>fee.status!=='due'||fee.report_status!=='approved'))
      throw new HttpError(409,'A linked Lost Book Replacement Fee has changed. Cancel this checkout and start a new payment.');
    const updated=await row(client,`UPDATE demo_fine_payments
      SET status=$1,paid_at=CASE WHEN $1='successful' THEN now() ELSE NULL END,
      receipt_number=CASE WHEN $1='successful' THEN 'RCP-'||reference ELSE NULL END,updated_at=now()
      WHERE id=$2 RETURNING id,borrower_id,reference`,[outcome,paymentId]);
    if(paid)await client.query(`UPDATE borrowing_transactions l
      SET fine_paid_centavos=LEAST(${fineAmount},l.fine_paid_centavos+link.fine_amount_centavos)
      FROM demo_fine_payment_links link WHERE link.demo_payment_id=$1 AND l.id=link.transaction_id`,[paymentId]);
    if(paid&&linkedFees.rows.length){
      const settled=await client.query(`UPDATE lost_book_fees fee SET status='paid',paid_at=now(),payment_id=$1
        FROM demo_lost_book_payment_links link
        WHERE link.demo_payment_id=$1 AND fee.id=link.lost_book_fee_id AND fee.status='due' RETURNING fee.id`,[paymentId]);
      if(settled.rows.length!==linkedFees.rows.length)
        throw new HttpError(409,'A linked Lost Book Replacement Fee has changed. The payment was not recorded.');
    }
    const details={...updated,student_name:payment.student_name};
    await notifyPayment(client,details,paid
      ?{status:'successful',title:'Simulated GCash payment successful',
        message:'The simulated GCash payment '+payment.reference+' was recorded. Linked fines and replacement fees are marked Paid in LibTrack for academic presentation only; no GCash transaction or money transfer occurred.'}
      :{status:'failed',title:'Simulated GCash payment failed',
        message:'The simulated GCash payment '+payment.reference+' failed. No GCash transaction or money transfer occurred.'});
  });
  return findDemoPayment(db,paymentId,user);
}

export async function retryDemoPayment(db,paymentId,user){
  if(user.role!=='borrower')throw new HttpError(403,'Only the student can retry this payment.');
  await transaction(db,async client=>{
    await lockBorrower(client,user);
    const payment=await lockDemoPayment(client,paymentId,user);
    if(payment.status==='pending')return;
    if(payment.status!=='failed')throw new HttpError(409,'Only a failed payment can be retried.');
    const staleFees=await client.query(`SELECT fee.id FROM demo_lost_book_payment_links link
      JOIN lost_book_fees fee ON fee.id=link.lost_book_fee_id JOIN lost_book_reports report ON report.id=fee.report_id
      WHERE link.demo_payment_id=$1 AND (fee.status<>'due' OR report.status<>'approved')`,[paymentId]);
    if(staleFees.rows.length)throw new HttpError(409,'A linked Lost Book Replacement Fee has changed. Start a new payment instead.');
    const active=await client.query("SELECT id FROM demo_fine_payments WHERE borrower_id=$1 AND status='pending' AND id<>$2",
      [user.id,paymentId]);
    if(active.rows.length)throw new HttpError(409,'Another payment is already pending. Continue or cancel it before retrying.');
    await client.query(`UPDATE demo_fine_payments SET status='pending',attempt_count=attempt_count+1,updated_at=now()
      WHERE id=$1`,[paymentId]);
    await notifyPayment(client,payment,{status:'pending',title:'Simulated GCash payment retry started',
      message:'Simulated GCash payment '+payment.reference+' is pending again. No GCash transaction or money transfer occurred.'});
  });
  return findDemoPayment(db,paymentId,user);
}

export async function cancelDemoPayment(db,paymentId,user){
  if(user.role!=='borrower')throw new HttpError(403,'Only the student can cancel this payment.');
  await transaction(db,async client=>{
    await lockBorrower(client,user);
    const payment=await lockDemoPayment(client,paymentId,user);
    if(payment.status==='cancelled')return;
    if(!['pending','failed'].includes(payment.status))throw new HttpError(409,'This payment cannot be cancelled.');
    await client.query("UPDATE demo_fine_payments SET status='cancelled',updated_at=now() WHERE id=$1",[paymentId]);
    await notifyPayment(client,payment,{status:'cancelled',title:'Simulated GCash payment cancelled',
      message:'Simulated GCash payment '+payment.reference+' was cancelled. No GCash transaction or money transfer occurred.'});
  });
  return findDemoPayment(db,paymentId,user);
}

export async function demoPaymentReceipt(db,paymentId,user){
  const payment=await findDemoPayment(db,paymentId,user);
  if(payment.status!=='successful')throw new HttpError(409,'A receipt is available after a successful simulation.');
  return payment;
}

export function demoPaymentQrPayload(reference){
  return demoQrPayload(reference);
}
