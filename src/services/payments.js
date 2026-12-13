import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { transaction } from '../db/index.js';
import { HttpError, row } from '../utils/errors.js';
import { fineAmount } from './fines.js';
import { publishActivity } from './activity-notifications.js';
const GCashTransactionLimit=10_000_000n;

const dueRows=`SELECT l.id, greatest((${fineAmount})-l.fine_paid_centavos-coalesce((
 SELECT sum(a.amount_centavos) FROM fine_payment_allocations a JOIN fine_payments p ON p.id=a.payment_id
 WHERE a.transaction_id=l.id AND (p.status IN ('pending','paid') OR (p.status='failed' AND p.provider_session_id IS NOT NULL))),0),0)::bigint AS balance
 FROM borrowing_transactions l JOIN borrowing_requests r ON r.id=l.request_id
 WHERE r.borrower_id=$1 AND (${fineAmount})>l.fine_paid_centavos
 ORDER BY l.due_on,l.id FOR UPDATE OF l`;

export async function createFineCheckout(db, borrower, { secretKey, webhookSecret, appOrigin, fetcher=fetch }) {
  if(!secretKey||!webhookSecret) throw new HttpError(503,'Online payment processing and webhook verification are not configured.');
  if(!/^sk_(?:test|live)_/.test(secretKey))throw new HttpError(503,'Configure a valid PayMongo secret key.');
  const prepared=await transaction(db,async client=>{
    await row(client,'SELECT id FROM users WHERE id=$1 AND role=\'borrower\' FOR UPDATE',[borrower.id]);
    const existing=(await client.query(`SELECT * FROM fine_payments WHERE borrower_id=$1 AND status IN('pending','failed')
      AND checkout_url IS NOT NULL ORDER BY id DESC LIMIT 1 FOR UPDATE`,[borrower.id])).rows[0];
    if(existing)return {existing};
    const loans=(await client.query(dueRows,[borrower.id])).rows;
    const outstanding=loans.reduce((sum,loan)=>sum+BigInt(loan.balance),0n);
    if(outstanding<=0n)throw new HttpError(409,'There are no unpaid fines.');
    if(outstanding<100n)throw new HttpError(409,'GCash payments require at least ₱1.00. Contact the library about the remaining balance.');
    let amount=outstanding<GCashTransactionLimit?outstanding:GCashTransactionLimit;
    const remaining=outstanding-amount;
    if(remaining>0n&&remaining<100n)amount-=100n-remaining;
    const reference='LIBTRACK-'+randomUUID().replaceAll('-','').toUpperCase();
    const payment=await row(client,`INSERT INTO fine_payments(borrower_id,amount_centavos,reference,provider_live)
      VALUES($1,$2,$3,$4) RETURNING *`,[borrower.id,amount.toString(),reference,secretKey.startsWith('sk_live_')]);
    let left=amount;
    for(const loan of loans){
      const allocation=BigInt(loan.balance)<left?BigInt(loan.balance):left;
      if(allocation<=0n)break;
      await client.query('INSERT INTO fine_payment_allocations(payment_id,transaction_id,amount_centavos) VALUES($1,$2,$3)',
        [payment.id,loan.id,allocation.toString()]);
      left-=allocation;
    }
    await publishActivity(client,{recipientId:borrower.id,kind:'payment_pending',title:'Fine payment pending',
      message:'Checkout was prepared for ₱'+(Number(amount)/100).toFixed(2)+'. Payment is not complete until the provider verifies it.',destination:'loans',entityId:payment.id});
    await publishActivity(client,{audience:'librarian',kind:'payment_pending',title:'New fine payment checkout',
      message:borrower.name+' started payment '+reference+'.',destination:'loans',entityId:payment.id});
    return {payment};
  });
  if(prepared.existing)return {checkout_url:prepared.existing.checkout_url,payment_id:prepared.existing.id};
  const payment=prepared.payment;
  try{
    const response=await fetcher('https://api.paymongo.com/v2/checkout_sessions',{
      method:'POST',signal:AbortSignal.timeout(10000),
      headers:{Authorization:'Basic '+Buffer.from(secretKey+':').toString('base64'),'Content-Type':'application/json','Idempotency-Key':payment.reference},
      body:JSON.stringify({data:{attributes:{line_items:[{name:'Library overdue fines',amount:Number(payment.amount_centavos),currency:'PHP',quantity:1}],
        payment_method_types:['gcash'],success_url:appOrigin+'/#payments?payment=return',cancel_url:appOrigin+'/#payments?payment=cancel',
        reference_number:payment.reference,send_email_receipt:false,metadata:{libtrack_payment_id:String(payment.id)}}}})
    });
    const body=await response.json();
    const session=body?.data;
    const url=session?.attributes?.checkout_url;
    if(!response.ok||!session?.id||!url)throw new Error('PayMongo checkout creation failed.');
    await db.query(`UPDATE fine_payments SET provider_session_id=$1,checkout_url=$2,expires_at=to_timestamp($3),updated_at=now()
      WHERE id=$4 AND status='pending'`,[session.id,url,session.attributes?.expires_at??null,payment.id]);
    return {checkout_url:url,payment_id:payment.id};
  }catch(error){
    await transaction(db,async client=>{
      await client.query("UPDATE fine_payments SET status='failed',updated_at=now() WHERE id=$1 AND status='pending'",[payment.id]);
      await publishActivity(client,{recipientId:borrower.id,kind:'payment_failed',title:'Fine payment could not start',
        message:'No checkout was created and no payment was taken. Please try again later.',destination:'loans',entityId:payment.id});
      await publishActivity(client,{audience:'librarian',kind:'payment_failed',title:'Fine payment checkout failed',
        message:'A borrower could not start payment '+payment.reference+'.',destination:'loans',entityId:payment.id});
    });
    throw new HttpError(502,'Could not start GCash checkout. No payment was taken.');
  }
}

export async function listPayments(db,user){
  const roleScope=user.role==='borrower'?'WHERE p.borrower_id=$1':'';
  const params=user.role==='borrower'?[user.id]:[];
  return (await db.query(`SELECT p.id,p.borrower_id,u.name AS borrower,p.amount_centavos::text,p.status,p.reference,p.provider_session_id,
    p.provider_payment_id,p.checkout_url,p.created_at,p.paid_at,p.receipt_number,
    coalesce(json_agg(json_build_object('transaction_id',a.transaction_id,'amount_centavos',a.amount_centavos::text))
      FILTER(WHERE a.transaction_id IS NOT NULL),'[]') AS allocations
    FROM fine_payments p JOIN users u ON u.id=p.borrower_id LEFT JOIN fine_payment_allocations a ON a.payment_id=p.id
    ${roleScope} GROUP BY p.id,u.name ORDER BY p.created_at DESC`,params)).rows;
}

export function verifyPaymongoSignature(raw,header,secret,{now=Date.now(),toleranceSeconds=300}={}){
  if(!Buffer.isBuffer(raw)||!header||!secret)return false;
  let liveMode;
  try{liveMode=JSON.parse(raw.toString('utf8'))?.data?.attributes?.livemode;}catch{return false;}
  if(typeof liveMode!=='boolean')return false;
  const parts=Object.fromEntries(header.split(',').map(piece=>piece.trim().split('=')));
  if(!/^\d+$/.test(parts.t??'')||Math.abs(Math.floor(now/1000)-Number(parts.t))>toleranceSeconds)return false;
  const signature=createHmac('sha256',secret).update(parts.t+'.').update(raw).digest('hex');
  const candidate=liveMode?parts.li:parts.te;
  if(!/^[a-f0-9]{64}$/i.test(candidate))return false;
  const a=Buffer.from(signature,'hex'),b=Buffer.from(candidate,'hex');
  return a.length===b.length&&timingSafeEqual(a,b);
}

export async function processPaymentWebhook(db,event){
  const type=event?.data?.attributes?.type;
  const eventId=event?.data?.id;
  if(!eventId||!type)return {received:false};
  const session=event?.data?.attributes?.data;
    const liveMode=event?.data?.attributes?.livemode;
  return transaction(db,async client=>{
    const inserted=await client.query('INSERT INTO payment_webhook_events(event_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING event_id',[eventId]);
    if(!inserted.rows.length)return {duplicate:true};
    if(!['checkout_session.payment.paid','checkout_session.payment.failed'].includes(type))return {ignored:true};
    const paymentResult=await client.query('SELECT * FROM fine_payments WHERE provider_session_id=$1 FOR UPDATE',[session?.id??'']);
    const payment=paymentResult.rows[0];
    if(!payment)return {ignored:true};
    if(typeof liveMode!=='boolean'||liveMode!==payment.provider_live)return {ignored:true};
    if(payment.status==='paid')return {duplicate:true};
    const attrs=session?.attributes??{};
    if(attrs.reference_number!==payment.reference)return {ignored:true};
    const paid=type==='checkout_session.payment.paid';
    const providerPayment=(attrs.payments??[]).find(item=>item?.attributes?.status==='paid');
    if(paid&&(!providerPayment||String(providerPayment.attributes.currency).toUpperCase()!=='PHP'||
      BigInt(providerPayment.attributes.amount)!==BigInt(payment.amount_centavos)))return {ignored:true};
    if(paid){
      await client.query("UPDATE fine_payments SET status='paid',provider_payment_id=$1,paid_at=now(),receipt_number=$2,updated_at=now() WHERE id=$3",
        [providerPayment.id,'RCP-'+payment.reference,payment.id]);
      await client.query(`UPDATE borrowing_transactions l SET fine_paid_centavos=fine_paid_centavos+a.amount_centavos
        FROM fine_payment_allocations a WHERE a.payment_id=$1 AND l.id=a.transaction_id`,[payment.id]);
      await publishActivity(client,{recipientId:payment.borrower_id,kind:'payment_paid',title:'Fine payment received',
        message:'Payment '+payment.reference+' was verified. Your receipt is ready.',destination:'loans',entityId:payment.id});
    } else {
      await client.query("UPDATE fine_payments SET status='failed',updated_at=now() WHERE id=$1",[payment.id]);
      await publishActivity(client,{recipientId:payment.borrower_id,kind:'payment_failed',title:'Fine payment failed',
        message:'Payment '+payment.reference+' was not completed. You can try again.',destination:'loans',entityId:payment.id});
      await publishActivity(client,{audience:'librarian',kind:'payment_failed',title:'Fine payment failed',
        message:'Payment '+payment.reference+' was not completed.',destination:'loans',entityId:payment.id});
    }
    return {processed:true};
  });
}

export async function refreshPaymentFromProvider(db,paymentId,user,{secretKey,fetcher=fetch}){
  const p=user.role==='librarian'?await row(db,'SELECT * FROM fine_payments WHERE id=$1',[paymentId]):
    await row(db,'SELECT * FROM fine_payments WHERE id=$1 AND borrower_id=$2',[paymentId,user.id]);
  if(!['pending','failed'].includes(p.status)||!p.provider_session_id)return p;
  if(!secretKey)throw new HttpError(503,'Payment verification is unavailable.');
  const response=await fetcher('https://api.paymongo.com/v2/checkout_sessions/'+encodeURIComponent(p.provider_session_id),{
    headers:{Authorization:'Basic '+Buffer.from(secretKey+':').toString('base64')},signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw new HttpError(502,'Could not refresh payment status.');
  const body=await response.json(),attrs=body?.data?.attributes??{};
  if(body?.data?.attributes?.livemode!==p.provider_live)throw new HttpError(502,'Payment mode does not match the configured PayMongo account.');
  if(attrs.status==='expired')await transaction(db,async client=>{
    const changed=await client.query("UPDATE fine_payments SET status='expired',updated_at=now() WHERE id=$1 AND status IN('pending','failed') RETURNING id,borrower_id,reference",[p.id]);
    if(changed.rows.length)await publishActivity(client,{recipientId:p.borrower_id,kind:'payment_failed',title:'Payment checkout expired',
      message:'Payment '+p.reference+' expired. You can start a new checkout.',destination:'loans',entityId:p.id});
    if(changed.rows.length)await publishActivity(client,{audience:'librarian',kind:'payment_failed',title:'Payment checkout expired',
      message:'Payment '+p.reference+' expired before completion.',destination:'loans',entityId:p.id});
  });
  const settled=(attrs.payments??[]).find(item=>item?.attributes?.status==='paid');
  if(settled){
    await processPaymentWebhook(db,{data:{id:'poll-'+settled.id,type:'event',attributes:{type:'checkout_session.payment.paid',data:body.data}}});
  }else{
    const lastAttempt=(attrs.payments??[]).at(-1)?.attributes?.status;
    const nextStatus=lastAttempt==='failed'?'failed':'pending';
    if(nextStatus!==p.status)await transaction(db,async client=>{
      const changed=await client.query('UPDATE fine_payments SET status=$1,updated_at=now() WHERE id=$2 AND status=$3 RETURNING id,borrower_id,reference',
        [nextStatus,p.id,p.status]);
      if(changed.rows.length){
        const failed=nextStatus==='failed';
        await publishActivity(client,{recipientId:p.borrower_id,kind:failed?'payment_failed':'payment_pending',
          title:failed?'Fine payment failed':'Fine payment retry in progress',
          message:failed?'The payment attempt failed. You can retry from the same secure checkout.':'A new payment attempt is being processed.',
          destination:'loans',entityId:p.id});
        if(failed)await publishActivity(client,{audience:'librarian',kind:'payment_failed',title:'Fine payment attempt failed',
          message:'Payment '+p.reference+' failed; its checkout remains available for retry.',destination:'loans',entityId:p.id});
      }
    });
  }
  return row(db,'SELECT * FROM fine_payments WHERE id=$1',[p.id]);
}

export async function cancelFineCheckout(db,paymentId,user,{secretKey,fetcher=fetch}){
  const p=user.role==='librarian'?await row(db,'SELECT * FROM fine_payments WHERE id=$1',[paymentId]):
    await row(db,'SELECT * FROM fine_payments WHERE id=$1 AND borrower_id=$2',[paymentId,user.id]);
  if(p.status==='paid')throw new HttpError(409,'A verified payment cannot be cancelled.');
  if(p.status==='expired')return p;
  if(!['pending','failed'].includes(p.status))throw new HttpError(409,'This payment cannot be cancelled.');
  if(!p.provider_session_id){
    await db.query("UPDATE fine_payments SET status='expired',updated_at=now() WHERE id=$1 AND status='pending'",[p.id]);
    return row(db,'SELECT * FROM fine_payments WHERE id=$1',[p.id]);
  }
  if(!secretKey)throw new HttpError(503,'Payment cancellation is unavailable.');
  const response=await fetcher('https://api.paymongo.com/v1/checkout_sessions/'+encodeURIComponent(p.provider_session_id)+'/expire',{
    method:'POST',headers:{Authorization:'Basic '+Buffer.from(secretKey+':').toString('base64')},signal:AbortSignal.timeout(8000)});
  const body=await response.json().catch(()=>({}));
  if(!response.ok||body?.data?.id!==p.provider_session_id||body?.data?.attributes?.status!=='expired'){
    const current=await refreshPaymentFromProvider(db,p.id,user,{secretKey,fetcher});
    if(current.status==='paid'||current.status==='expired')return current;
    throw new HttpError(409,'PayMongo could not expire this checkout. It may be processing; refresh the status before retrying.');
  }
  await transaction(db,async client=>{
    const changed=await client.query("UPDATE fine_payments SET status='expired',updated_at=now() WHERE id=$1 AND status IN('pending','failed') RETURNING id,borrower_id,reference",[p.id]);
    if(changed.rows.length){
      await publishActivity(client,{recipientId:p.borrower_id,kind:'payment_failed',title:'Payment checkout cancelled',message:'Checkout '+p.reference+' was cancelled. You can start a new payment.',destination:'loans',entityId:p.id});
      await publishActivity(client,{audience:'librarian',kind:'payment_failed',title:'Payment checkout cancelled',message:'Checkout '+p.reference+' was cancelled before payment.',destination:'loans',entityId:p.id});
    }
  });
  return row(db,'SELECT * FROM fine_payments WHERE id=$1',[p.id]);
}

export async function paymentReceipt(db,id,user){
  const scope=user.role==='librarian'?'':'AND p.borrower_id=$2';
  return row(db,`SELECT p.*,u.name AS borrower,coalesce(json_agg(json_build_object('title',b.title,'amount_centavos',a.amount_centavos::text))
      FILTER(WHERE a.transaction_id IS NOT NULL),'[]') AS allocations
    FROM fine_payments p JOIN users u ON u.id=p.borrower_id LEFT JOIN fine_payment_allocations a ON a.payment_id=p.id
    LEFT JOIN borrowing_transactions l ON l.id=a.transaction_id LEFT JOIN borrowing_requests r ON r.id=l.request_id LEFT JOIN books b ON b.id=r.book_id
    WHERE p.id=$1 ${scope} GROUP BY p.id,u.name`,user.role==='librarian'?[id]:[id,user.id]);
}

