import { row } from '../utils/errors.js';

export async function listPayments(db,user){
  const roleScope=user.role==='borrower'?'WHERE p.borrower_id=$1':'';
  const params=user.role==='borrower'?[user.id]:[];
  return (await db.query(`SELECT p.id,p.borrower_id,u.name AS borrower,p.amount_centavos::text,p.status,p.reference,p.provider_session_id,
    p.provider_payment_id,p.created_at,p.paid_at,p.receipt_number,
    coalesce(json_agg(json_build_object('transaction_id',a.transaction_id,'amount_centavos',a.amount_centavos::text))
      FILTER(WHERE a.transaction_id IS NOT NULL),'[]') AS allocations
    FROM fine_payments p JOIN users u ON u.id=p.borrower_id LEFT JOIN fine_payment_allocations a ON a.payment_id=p.id
    ${roleScope} GROUP BY p.id,u.name ORDER BY p.created_at DESC`,params)).rows;
}

export async function paymentReceipt(db,id,user){
  const scope=user.role==='librarian'?'':'AND p.borrower_id=$2';
  return row(db,`SELECT p.*,u.name AS borrower,coalesce(json_agg(json_build_object('title',b.title,'amount_centavos',a.amount_centavos::text))
      FILTER(WHERE a.transaction_id IS NOT NULL),'[]') AS allocations
    FROM fine_payments p JOIN users u ON u.id=p.borrower_id LEFT JOIN fine_payment_allocations a ON a.payment_id=p.id
    LEFT JOIN borrowing_transactions l ON l.id=a.transaction_id LEFT JOIN borrowing_requests r ON r.id=l.request_id LEFT JOIN books b ON b.id=r.book_id
    WHERE p.id=$1 ${scope} GROUP BY p.id,u.name`,user.role==='librarian'?[id]:[id,user.id]);
}
