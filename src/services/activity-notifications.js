import { row } from '../utils/errors.js';

export function publishActivity(db,{recipientId=null,audience=null,kind,title,message,destination,entityId=null,coverId=null,announcementId=null}){
  return db.query(`INSERT INTO activity_notifications(recipient_id,audience_role,kind,title,message,destination,entity_id,cover_id,announcement_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,[recipientId,audience,kind,title,message,destination,entityId,coverId,announcementId]);
}

const visible='(a.recipient_id=$1 OR (a.recipient_id IS NULL AND a.audience_role=$2))';
const readJoin='LEFT JOIN activity_notification_reads r ON r.notification_id=a.id AND r.user_id=$1';
const activeAnnouncement='(a.announcement_id IS NULL OR EXISTS(SELECT 1 FROM library_announcements p WHERE p.id=a.announcement_id AND p.archived_at IS NULL))';
const activityScope=visible+' AND '+activeAnnouncement;

export async function listActivity(db,user){
  const {rows}=await db.query(`SELECT a.id,a.kind,a.title,a.message,a.destination,a.created_at,r.read_at
    FROM activity_notifications a ${readJoin} WHERE ${activityScope}
    ORDER BY a.id DESC`,[user.id,user.role]);
  return rows;
}

export function markActivityRead(db,user,id){
  return row(db,`INSERT INTO activity_notification_reads(notification_id,user_id)
    SELECT a.id,$1 FROM activity_notifications a WHERE ${activityScope} AND a.id=$3
    ON CONFLICT(notification_id,user_id) DO UPDATE SET read_at=activity_notification_reads.read_at
    RETURNING notification_id AS id,read_at`,[user.id,user.role,id]);
}

export async function unreadCount(db,user){
  return (await inboxSnapshot(db,user)).count;
}

const inboxQuery=`
  SELECT 'activity' AS source,a.id,a.kind,a.title,a.message,a.destination,a.entity_id,a.cover_id,a.created_at,r.read_at
  FROM activity_notifications a ${readJoin}
  LEFT JOIN notification_preferences p ON p.user_id=$1
  WHERE ${activityScope} AND CASE a.kind
    WHEN 'new_book' THEN coalesce(p.new_books,true)
    WHEN 'availability' THEN coalesce(p.availability,true)
    WHEN 'announcement' THEN coalesce(p.announcements,true)
    ELSE true END
  UNION ALL
  SELECT 'reminder',n.id,n.kind,
    CASE WHEN n.kind='overdue' AND l.daily_fine_centavos>0 THEN 'Overdue book — late fine applied'
         WHEN n.kind='overdue' THEN 'Book overdue' ELSE 'Due date reminder' END,
    CASE WHEN n.kind='overdue' AND l.daily_fine_centavos>0 THEN
      b.title || ' was ' || ((n.created_at AT TIME ZONE 'Asia/Manila')::date-l.due_on) ||
      ' days overdue when this notice was created. Fine then: ₱' ||
      to_char(((n.created_at AT TIME ZONE 'Asia/Manila')::date-l.due_on)::numeric*l.daily_fine_centavos/100,'FM999999999999990.00') ||
      ' at ₱' || to_char(l.daily_fine_centavos::numeric/100,'FM999990.00') || ' per day. Open Loans for the latest amount.'
    ELSE b.title || ' is due ' || l.due_on::text || ' (Philippine time).' END,'loans',l.id,NULL,n.created_at,n.read_at
  FROM notifications n JOIN borrowing_transactions l ON l.id=n.transaction_id
  JOIN borrowing_requests q ON q.id=l.request_id JOIN books b ON b.id=q.book_id
  WHERE $2='borrower' AND q.borrower_id=$1`;
const inboxCte=`WITH visible_items AS (${inboxQuery}), inbox AS (
 SELECT i.*, ar.notice_id IS NOT NULL AS archived FROM visible_items i
 LEFT JOIN notification_archives ar ON ar.user_id=$1 AND ar.source=i.source AND ar.notice_id=i.id
)`;

export async function inboxSnapshot(db,user){
  return row(db,`${inboxCte} SELECT count(*) FILTER(WHERE read_at IS NULL)::int AS count,
    coalesce(max(id) FILTER(WHERE source='activity'),0) AS activity,
    coalesce(max(id) FILTER(WHERE source='reminder'),0) AS reminder,
    count(*)::int AS total FROM inbox WHERE NOT archived`,[user.id,user.role]);
}

export async function listInbox(db,user,{status='all',category='',search='',limit=20,offset=0}={}){
  const {rows}=await db.query(`${inboxCte} SELECT * FROM inbox
    WHERE archived=($3='archived') AND ($3 NOT IN ('unread','read') OR (read_at IS NULL)=($3='unread'))
    AND ($4='' OR kind=$4) AND ($5='' OR strpos(lower(title || ' ' || message),lower($5))>0)
    ORDER BY created_at DESC,source,id DESC LIMIT $6 OFFSET $7`,[user.id,user.role,status,category,search,limit,offset]);
  return rows;
}

export async function markInboxRead(db,user,source,id){
  if(source==='activity')return markActivityRead(db,user,id);
  return row(db,`UPDATE notifications n SET read_at=coalesce(n.read_at,now())
    FROM borrowing_transactions l,borrowing_requests q WHERE n.id=$2 AND l.id=n.transaction_id
    AND q.id=l.request_id AND q.borrower_id=$1 RETURNING n.id,n.read_at`,[user.id,id]);
}

export async function markAllInboxRead(client,user){
  const scope=[user.id,user.role];
  await client.query(`${inboxCte} INSERT INTO activity_notification_reads(notification_id,user_id)
    SELECT id,$1 FROM inbox WHERE NOT archived AND read_at IS NULL AND source='activity'
    ON CONFLICT DO NOTHING`,scope);
  await client.query(`${inboxCte} UPDATE notifications SET read_at=now()
    WHERE read_at IS NULL AND id IN(SELECT id FROM inbox WHERE NOT archived AND source='reminder')`,scope);
}

export async function archiveInbox(db,user,source,id){
  return row(db,`${inboxCte} INSERT INTO notification_archives(user_id,source,notice_id)
    SELECT $1,source,id FROM inbox WHERE id=$3 AND source=$4
    ON CONFLICT(user_id,source,notice_id) DO UPDATE SET notice_id=excluded.notice_id RETURNING notice_id AS id`,
    [user.id,user.role,id,source]);
}

export const defaultPreferences={popups:true,new_books:true,availability:true,announcements:true,sound:false,email:true};
export async function getPreferences(db,user){
  const {rows}=await db.query('SELECT popups,new_books,availability,announcements,sound,email FROM notification_preferences WHERE user_id=$1',[user.id]);
  return rows[0]??defaultPreferences;
}

export function savePreferences(db,user,settings){
  return row(db,`INSERT INTO notification_preferences(user_id,popups,new_books,availability,announcements,sound,email)
    VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(user_id) DO UPDATE SET popups=excluded.popups,new_books=excluded.new_books,
    availability=excluded.availability,announcements=excluded.announcements,sound=excluded.sound,email=excluded.email
    RETURNING popups,new_books,availability,announcements,sound,email`,
    [user.id,settings.popups,settings.new_books,settings.availability,settings.announcements,settings.sound,settings.email]);
}
