import { HttpError, row } from '../utils/errors.js';
import { today } from './fines.js';

const isoDate=/^\d{4}-\d{2}-\d{2}$/;
const isHoliday=holiday=>Array.isArray(holiday.types)&&holiday.types.includes('Public');

export async function publicHolidays(db,year,fetcher=fetch){
  const cached=(await db.query('SELECT payload,expires_at>now() AS fresh FROM public_holiday_cache WHERE country_code=$1 AND holiday_year=$2',['PH',year])).rows[0];
  if(cached?.fresh)return {holidays:cached.payload,stale:false};
  try{
    const response=await fetcher('https://date.nager.at/api/v3/PublicHolidays/'+year+'/PH',{
      headers:{Accept:'application/json'},signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw new Error('holiday service returned '+response.status);
    const holidays=await response.json();
    if(!Array.isArray(holidays)||holidays.some(item=>!isoDate.test(item?.date)||!item?.name||item.countryCode!=='PH'))
      throw new Error('holiday service returned an invalid response');
    await db.query(`INSERT INTO public_holiday_cache(country_code,holiday_year,payload,fetched_at,expires_at)
      VALUES('PH',$1,$2::jsonb,now(),now()+interval '30 days') ON CONFLICT(country_code,holiday_year)
      DO UPDATE SET payload=excluded.payload,fetched_at=now(),expires_at=excluded.expires_at`,[year,JSON.stringify(holidays)]);
    return {holidays,stale:false};
  }catch(error){
    if(cached)return {holidays:cached.payload,stale:true};
    throw new HttpError(503,'Philippine holiday data is temporarily unavailable. Try again shortly.');
  }
}

async function calendarRules(db,date){
  const [closureResult,specialResult,day,holidayResult]=await Promise.all([
    db.query('SELECT id,closed_on::text,name,kind FROM library_closures WHERE closed_on=$1',[date]),
    db.query('SELECT id,special_on::text,is_open,to_char(opens_at,\'HH24:MI\') AS opens_at,to_char(closes_at,\'HH24:MI\') AS closes_at,reason FROM library_special_days WHERE special_on=$1',[date]),
    row(db,'SELECT weekday,is_open,to_char(opens_at,\'HH24:MI\') AS opens_at,to_char(closes_at,\'HH24:MI\') AS closes_at FROM library_operating_days WHERE weekday=extract(dow from $1::date)::int',[date]),
    publicHolidays(db,Number(date.slice(0,4)))
  ]);
  const special=specialResult.rows[0]??null;
  const closure=closureResult.rows[0]??null;
  const holiday=holidayResult.holidays.find(item=>item.date===date&&isHoliday(item))??null;
  let open,reason=null,openAt=null,closeAt=null,source;
  if(special){
    open=special.is_open;reason=special.reason;source='special';
    openAt=special.opens_at;closeAt=special.closes_at;
  }else if(closure){open=false;reason=closure.name;source='closure';}
  else if(holiday){open=false;reason=holiday.name;source='holiday';}
  else if(!day.is_open){open=false;reason='The library is closed on this weekday.';source='weekly';}
  else {open=true;source='weekly';openAt=day.opens_at;closeAt=day.closes_at;}
  return {date,is_open:open,available:open,reason,source,opens_at:openAt,closes_at:closeAt,
    holiday,closure,special,holiday_data_stale:holidayResult.stale};
}

export async function calendarAvailability(db,date){
  const availability=await calendarRules(db,date);
  const reservations=await row(db,`SELECT count(*)::int AS count FROM borrowing_requests
    WHERE pickup_on=$1 AND status IN('pending','approved')`,[date]);
  return {...availability,reservation_count:reservations.count};
}

export async function calendarConfiguration(db){
  const [closures,specialDays,operatingDays]=await Promise.all([
    db.query('SELECT id,closed_on::text,name,kind FROM library_closures ORDER BY closed_on'),
    db.query('SELECT id,special_on::text,is_open,to_char(opens_at,\'HH24:MI\') AS opens_at,to_char(closes_at,\'HH24:MI\') AS closes_at,reason FROM library_special_days ORDER BY special_on'),
    db.query('SELECT weekday,is_open,to_char(opens_at,\'HH24:MI\') AS opens_at,to_char(closes_at,\'HH24:MI\') AS closes_at FROM library_operating_days ORDER BY weekday')
  ]);
  return {closures:closures.rows,special_days:specialDays.rows,operating_days:operatingDays.rows};
}

export async function calendarEvents(db,user,start,end,fetcher=fetch){
  if(!isoDate.test(start)||!isoDate.test(end)||start>=end)throw new HttpError(400,'Use a valid start and end date range.');
  const startDate=new Date(start+'T12:00:00Z'),endDate=new Date(end+'T12:00:00Z');
  if((endDate-startDate)/86400000>93)throw new HttpError(400,'Calendar event ranges cannot exceed 93 days.');
  const years=new Set();
  for(let d=new Date(startDate);d<endDate;d.setUTCDate(d.getUTCDate()+1))years.add(d.getUTCFullYear());
  const holidayLists=await Promise.all([...years].map(year=>publicHolidays(db,year,fetcher)));
  const holidays=holidayLists.flatMap(result=>result.holidays.filter(isHoliday));
  const [closures,specials,days,reservations,loans]=await Promise.all([
    db.query('SELECT id,closed_on::text,name,kind FROM library_closures WHERE closed_on >= $1 AND closed_on < $2',[start,end]),
    db.query('SELECT id,special_on::text,is_open,to_char(opens_at,\'HH24:MI\') AS opens_at,to_char(closes_at,\'HH24:MI\') AS closes_at,reason FROM library_special_days WHERE special_on >= $1 AND special_on < $2',[start,end]),
    db.query('SELECT weekday,is_open FROM library_operating_days'),
    db.query(`SELECT r.id,r.pickup_on::text,r.status,b.title,CASE WHEN $1='librarian' THEN u.name ELSE NULL END AS borrower
      FROM borrowing_requests r JOIN books b ON b.id=r.book_id JOIN users u ON u.id=r.borrower_id
      WHERE r.pickup_on >= $2 AND r.pickup_on < $3 AND r.status IN('pending','approved')
      AND ($1='librarian' OR r.borrower_id=$4) ORDER BY r.pickup_on,r.id`,[user.role,start,end,user.id]),
    db.query(`SELECT l.id,l.due_on::text,b.title,CASE WHEN $1='librarian' THEN u.name ELSE NULL END AS borrower
      FROM borrowing_transactions l JOIN borrowing_requests r ON r.id=l.request_id JOIN books b ON b.id=r.book_id JOIN users u ON u.id=r.borrower_id
      WHERE l.due_on >= $2 AND l.due_on < $3 AND l.returned_on IS NULL AND l.lost_on IS NULL
      AND ($1='librarian' OR r.borrower_id=$4)
      ORDER BY l.due_on,l.id`,[user.role,start,end,user.id])
  ]);
  const closureByDate=new Map(closures.rows.map(item=>[item.closed_on,item]));
  const specialByDate=new Map(specials.rows.map(item=>[item.special_on,item]));
  const dayByWeekday=new Map(days.rows.map(item=>[item.weekday,item]));
  const holidayByDate=new Map(holidays.map(item=>[item.date,item]));
  const events=[];
  for(let d=new Date(startDate);d<endDate;d.setUTCDate(d.getUTCDate()+1)){
    const date=d.toISOString().slice(0,10),special=specialByDate.get(date),closure=closureByDate.get(date),holiday=holidayByDate.get(date);
    const weekday=dayByWeekday.get(d.getUTCDay());
    let available,reason;
    if(special){available=special.is_open;reason=special.reason;}
    else if(closure){available=false;reason=closure.name;}
    else if(holiday){available=false;reason=holiday.name;}
    else{available=weekday?.is_open??false;reason=available?null:'The library is closed on this weekday.';}
    if(!available)events.push({id:'closed-'+date,title:reason||'Library closed',start:date,allDay:true,
      backgroundColor:'#fee8e6',borderColor:'#e0524d',textColor:'#9b2925',extendedProps:{kind:'closure',reason,holiday:holiday??null}});
    else if(date>=todayDate()){
      events.push({id:'available-'+date,title:'Available for pickup',start:date,allDay:true,
        display:'background',backgroundColor:'#dff4e8',extendedProps:{kind:'available',opens_at:special?.opens_at??weekday?.opens_at,
          closes_at:special?.closes_at??weekday?.closes_at,reason:special?.reason??null}});
    }
    if(holiday)events.push({id:'holiday-'+date,title:holiday.localName||holiday.name,start:date,allDay:true,
      backgroundColor:'#fee8e6',borderColor:'#e0524d',textColor:'#9b2925',extendedProps:{kind:'holiday',holiday}});
    if(closure)events.push({id:'manual-closure-'+closure.id,title:closure.name,start:date,allDay:true,
      backgroundColor:'#fee8e6',borderColor:'#e0524d',textColor:'#9b2925',extendedProps:{kind:'closure',closure}});
    if(special)events.push({id:'special-'+special.id,title:special.reason,start:date,allDay:true,
      backgroundColor:special.is_open?'#e9f5ff':'#fee8e6',borderColor:special.is_open?'#4e92ce':'#e0524d',
      textColor:special.is_open?'#24659e':'#9b2925',extendedProps:{kind:special.is_open?'special_open':'closure',special}});
  }
  for(const item of reservations.rows)events.push({id:'reservation-'+item.id,title:(item.borrower?item.borrower+' · ':'')+item.title,start:item.pickup_on,allDay:true,
    backgroundColor:item.status==='approved'?'#e8f1ff':'#fff0dd',borderColor:item.status==='approved'?'#4f83d1':'#e99637',
    textColor:item.status==='approved'?'#315f9f':'#9a5b10',extendedProps:{kind:item.status==='approved'?'approved':'pending',reservation_id:item.id,status:item.status}});
  for(const item of loans.rows)events.push({id:'return-'+item.id,title:(item.borrower?item.borrower+' · ':'')+item.title+' · Return due',start:item.due_on,allDay:true,
    backgroundColor:'#f0e9ff',borderColor:'#8a69c2',textColor:'#594388',extendedProps:{kind:'return',transaction_id:item.id}});
  return events;
}

export async function calendarReservations(db,user,start,end){
  if(start&&!isoDate.test(start)||end&&!isoDate.test(end)||start&&end&&start>=end)throw new HttpError(400,'Use a valid reservation date range.');
  const scoped=user.role==='borrower'?'AND r.borrower_id=$3':'';
  const params=user.role==='borrower'?[start??null,end??null,user.id]:[start??null,end??null];
  return (await db.query(`SELECT r.id,r.request_group_id,r.status,r.created_at,r.pickup_on::text,r.expected_return_on::text,
      b.id AS book_id,b.title,b.author,u.id AS borrower_id,CASE WHEN $4='librarian' THEN u.name ELSE NULL END AS borrower
    FROM borrowing_requests r JOIN books b ON b.id=r.book_id JOIN users u ON u.id=r.borrower_id
    WHERE ($1::date IS NULL OR r.pickup_on >= $1::date) AND ($2::date IS NULL OR r.pickup_on < $2::date)
    ${scoped} ORDER BY r.pickup_on NULLS LAST,r.id`,[...params,user.role])).rows;
}
function todayDate(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila'}).format(new Date());}

