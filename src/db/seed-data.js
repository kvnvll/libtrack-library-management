import { transaction } from './index.js';
import { hashPassword } from '../services/auth.js';
import { today } from '../services/circulation.js';

const subjects=['Literature','History','Science','Mathematics','Computing','Art','Music','Education','Philosophy','Language',
  'Anthropology','Geography','Economics','Psychology','Sociology','Architecture','Agriculture','Astronomy','Law','Health'];
const titles=['Tales from the Northern Coast','An Atlas of Early Trade','A Field Guide to Local Rivers','Patterns and Proofs',
  'Practical Data Structures','Sketching with Light','The Listening Room','The Community Classroom','Questions of Knowledge',
  'Philippine Languages in Context','Invented Traditions of an Island Town','Maps of the Monsoon','Household Economics',
  'Learning and Memory','Neighborhood Networks','Designing Cooler Homes','Seeds and Soil','A Night Sky Almanac',
  'Introduction to Campus Policies','Community Health Practices'];
const surnames=['Reyes','Mendoza','Cruz','Flores','Ramos','Bautista','Aquino','Navarro','Garcia','Dizon',
  'Rivera','Santos','Mercado','Lopez','Tan','Castro','Marquez','Lim','Torres','Molina'];

function seedActivity(client) {
  return client.query(`INSERT INTO activity_notifications(recipient_id,kind,title,message,destination,entity_id,created_at)
    SELECT request.borrower_id,'issued','Book issued',b.title || ' was issued for the demo.','loans',loan.id,a.created_at
    FROM borrowing_transactions loan
    JOIN borrowing_requests request ON request.id=loan.request_id
    JOIN books b ON b.id=request.book_id
    JOIN audit_logs a ON a.action='seeded_loan' AND a.record_id=loan.id
    WHERE NOT EXISTS (SELECT 1 FROM activity_notifications notice
      WHERE notice.recipient_id=request.borrower_id AND notice.kind='issued' AND notice.entity_id=loan.id)
    ON CONFLICT DO NOTHING`);
}

export async function seedData(db,password) {
  if(!password || password.length<12 || password.length>128) throw new Error('Set DEMO_PASSWORD to 12–128 characters.');
  const hashes=await Promise.all(Array.from({length:40},()=>hashPassword(password)));
  return transaction(db,async client=>{
    await client.query("SELECT pg_advisory_xact_lock(61412)");
    const existing=await client.query("SELECT 1 FROM audit_logs WHERE action='seed_v1'");
    if(existing.rows.length){
      await seedActivity(client);
      return false;
    }
    let firstTitle;
    for(let index=0;index<20;index++){
      const n=String(index+1).padStart(2,'0');
      const staff=await client.query("INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,'librarian') RETURNING id",
        ['Librarian Robin '+surnames[index],'librarian'+n+'@libtrack.invalid',hashes[index]]);
      const user=await client.query("INSERT INTO users(name,email,password_hash) VALUES($1,$2,$3) RETURNING id",
        ['Student Jamie '+surnames[index],'student'+n+'@libtrack.invalid',hashes[index+20]]);
      const category=await client.query('INSERT INTO categories(name) VALUES($1) ON CONFLICT(name) DO UPDATE SET name=excluded.name RETURNING id',[subjects[index]]);
      const active=index%3!==0;
      const book=await client.query('INSERT INTO books(category_id,title,author,publisher,total,available) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
        [category.rows[0].id,titles[index],'Taylor '+surnames[index],'Campus Learning Press',5,active?4:5]);
      firstTitle ??= book.rows[0].id;
      const borrower=user.rows[0].id;
      const bookId=book.rows[0].id;
      const request=await client.query("INSERT INTO borrowing_requests(borrower_id,book_id,status) VALUES($1,$2,'issued') RETURNING id",[borrower,bookId]);
      const due=!active?-2:index%3===1?-2:1;
      const loan=await client.query(`INSERT INTO borrowing_transactions(request_id,issued_on,due_on,returned_on)
        VALUES($1,${today}+$2::int-7,${today}+$2::int,CASE WHEN $3::boolean THEN NULL ELSE ${today}-1 END) RETURNING id`,[request.rows[0].id,due,active]);
      await client.query("INSERT INTO notifications(transaction_id,kind,email_status) VALUES($1,$2,'unconfigured')",
        [loan.rows[0].id,due<0?'overdue':'due_soon']);
      if(index<3) await client.query('INSERT INTO borrowing_requests(borrower_id,book_id,status) VALUES($1,$2,$3)',
        [borrower,firstTitle,['pending','approved','rejected'][index]]);
      await client.query('INSERT INTO audit_logs(actor_id,action,record_id) VALUES($1,$2,$3)',
        [staff.rows[0].id,'seeded_loan',loan.rows[0].id]);
    }
    await seedActivity(client);
    await client.query("INSERT INTO audit_logs(action,record_id) VALUES('seed_v1',0)");
    return true;
  });
}
