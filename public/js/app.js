import { themeLabel, toggleTheme } from './theme.js';

const main=document.querySelector('#main');
const nav=document.querySelector('#nav');
const account=document.querySelector('#account');
const feedback=document.querySelector('#feedback');
const shell=document.querySelector('#shell');
const sidebarToggle=document.querySelector('#sidebar-toggle');
const inbox=element('button','',{type:'button',className:'inbox-link',hidden:true});
const unreadBadge=element('span','',{className:'unread-count',hidden:true});
const inboxPanel=element('section','',{id:'notification-menu',className:'notification-menu',hidden:true});
const toastStack=element('div','',{className:'notification-toasts'});
toastStack.setAttribute('aria-live','polite');
document.body.append(toastStack);
inbox.replaceChildren(element('span','🔔',{ariaHidden:'true'}),unreadBadge);
inbox.setAttribute('aria-label','Notifications');
inbox.setAttribute('aria-controls',inboxPanel.id);
inbox.setAttribute('aria-expanded','false');
document.querySelector('.workspace-label').append(inbox,inboxPanel);
inbox.addEventListener('click',()=>{
  if(!inboxPanel.hidden){closeInboxMenu();return;}
  inboxPanel.hidden=false;
  inbox.setAttribute('aria-expanded','true');
  void renderInboxMenu();
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!inboxPanel.hidden){closeInboxMenu();inbox.focus();}
});
document.addEventListener('pointerdown',event=>{
  if(!inbox.contains(event.target)&&!inboxPanel.contains(event.target))closeInboxMenu();
});
const compact=matchMedia('(max-width:760px)');
function setSidebar(collapsed){
  shell.classList.toggle('sidebar-collapsed',collapsed);
  sidebarToggle.setAttribute('aria-expanded',String(!collapsed));
  sidebarToggle.setAttribute('aria-label',collapsed?'Expand sidebar':'Collapse sidebar');
}
setSidebar(compact.matches);
compact.addEventListener('change',event=>setSidebar(event.matches));
sidebarToggle.addEventListener('click',()=>setSidebar(!shell.classList.contains('sidebar-collapsed')));
let user;
let pageVersion=0;
let unreadVersion=0;
let stream;
let streamOwner;
let inboxRevision;
let legacyInbox=false;
let reloadInbox;
let menuVersion=0;
const isStaff=()=>user?.role==='librarian';

function element(tag, content='', props={}) {
  const node=document.createElement(tag);
  Object.assign(node,props);
  for(const item of [content].flat(Infinity)) {
    if(item!==null && item!==undefined) node.append(item instanceof Node?item:String(item));
  }
  return node;
}
function box(content,css='panel') {return element('section',content,{className:css});}
function button(label,action,css='secondary') {
  const node=element('button',label,{type:'button',className:css});
  node.addEventListener('click',()=>void perform(node,action));
  return node;
}
function notice(message,error=false) {
  feedback.replaceChildren(element('p',message,{className:'notice'+(error?' error':'')}));
}
async function api(path,method='GET',data) {
  const options={method};
  if(method!=='GET' && method!=='DELETE'){
    options.headers={'Content-Type':'application/json'};
    options.body=JSON.stringify(data??{});
  }
  const response=await fetch('/api'+path,options);
  if(response.status===204)return;
  const result=await response.json();
  if(!response.ok){
    if(response.status===401 && user && path!=='/auth/login' && path!=='/auth/register'){
      user=undefined;
      pageVersion++;
      authScreen();
      notice('Your session ended. Sign in to continue.',true);
    }
    throw Object.assign(new Error(result.error??'Request failed.'),{status:response.status});
  }
  return result;
}
async function perform(control, action) {
  const hadFocus=document.activeElement===control;
  feedback.replaceChildren();
  const inline=control.closest('form')?.querySelector('.form-error');
  if(inline){inline.hidden=true;inline.textContent='';}
  control.disabled=true;
  control.setAttribute('aria-busy','true');
  try {await action();} catch(error) {
    if(inline){inline.textContent=error.message;inline.hidden=false;}
    else notice(error.message,true);
  } finally {
    control.disabled=false;
    control.removeAttribute('aria-busy');
    if(hadFocus && control.isConnected && document.activeElement===document.body && !document.querySelector('dialog[open]')){
      control.focus();
    }
  }
}
function field(label,name,value='',options={}) {
  const input=element('input','',{name,value,required:true,...options});
  return element('label',[label,input]);
}
function passwordField(label,name,id,options={}) {
  const input=element('input','',{id,name,type:'password',required:true,maxLength:128,...options});
  const reveal=element('button',element('i','',{className:'eye-icon',ariaHidden:'true'}),{
    type:'button',className:'secondary reveal',ariaLabel:'Show '+label.toLowerCase(),ariaPressed:'false',title:'Show '+label.toLowerCase()
  });
  reveal.setAttribute('aria-controls',id);
  reveal.addEventListener('click',()=>{
    const visible=input.type==='password';
    input.type=visible?'text':'password';
    reveal.ariaPressed=String(visible);
    reveal.title=(visible?'Hide ':'Show ')+label.toLowerCase();
  });
  return element('div',[element('label',label,{htmlFor:id}),element('span',[input,reveal],{className:'password-control'})],
    {className:'password-field'});
}
function form(fields,label,action) {
  const submit=element('button',label,{type:'submit'});
  const node=element('form',[fields,element('div',submit,{className:'form-actions'})],{className:'grid'});
  node.addEventListener('submit',event=>{
    event.preventDefault();
    const data=Object.fromEntries(new FormData(node));
    void perform(submit,()=>action(data,node));
  });
  return node;
}
function table(columns, records) {
  if(!records.length)return element('p','No records to display.',{className:'muted'});
  const header=element('thead',element('tr',columns.map(([label])=>element('th',label,{scope:'col'}))));
  const body=element('tbody',records.map(record=>element('tr',columns.map(([,value])=>element('td',value(record))))));
  const wrapper=element('div',element('table',[header,body]),{className:'table-wrap',tabIndex:0});
  wrapper.setAttribute('aria-label','Scrollable records');
  return wrapper;
}
const actions=(...items)=>element('div',items,{className:'actions'});
const statusLabels={lost_pending_review:'Lost – Pending Review',reversal_requested:'Recovery Review Requested'};
const pill=status=>element('span',statusLabels[status]??status.replaceAll('_',' '),{className:'pill '+status});
const intro=(title,description)=>element('div',[element('h1',title),element('p',description)],{className:'intro'});
const dateFormat=new Intl.DateTimeFormat('en-PH',{day:'numeric',month:'short',year:'numeric',timeZone:'Asia/Manila'});
const formatDate=value=>value?dateFormat.format(new Date(value)):'—';

function filterSelect(label,options) {
  const input=element('select',options.map(([value,name])=>element('option',name,{value})));
  return {input,label:element('label',[label,input])};
}

function recordBrowser(records,options,renderRecords,empty) {
  const filter=filterSelect('Status',options);
  const sort=filterSelect('Order',[['newest','Newest first'],['oldest','Oldest first'],['title','Book title']]);
  const search=field('Search records','record-search','',{type:'search',required:false,placeholder:'Book or borrower'});
  const query=search.querySelector('input');
  const summary=element('p','',{className:'muted'});
  summary.setAttribute('role','status');
  const results=element('div');
  const pager=element('div','',{className:'pagination'});
  const pageSize=15;
  let page=0;
  const update=()=>{
    const term=query.value.trim().toLowerCase();
    const shown=records.filter(record=>(!filter.input.value||record.status===filter.input.value)
      && [record.title,record.borrower].some(value=>value?.toLowerCase().includes(term)));
    if(sort.input.value==='oldest')shown.reverse();
    if(sort.input.value==='title')shown.sort((a,b)=>a.title.localeCompare(b.title));
    summary.textContent=shown.length+' of '+records.length+' records';
    results.replaceChildren(shown.length?renderRecords(shown.slice(page*pageSize,(page+1)*pageSize)):element('p',empty,{className:'empty-state'}));
    const pages=Math.ceil(shown.length/pageSize);
    const jump=offset=>{
      page+=offset;
      update();
      pager.querySelector('button:not(:disabled)')?.focus();
    };
    const previous=button('Previous',()=>jump(-1));
    const next=button('Next',()=>jump(1));
    previous.disabled=page===0;
    next.disabled=page+1>=pages;
    pager.replaceChildren(...(pages>1?[previous,element('span','Page '+(page+1)+' of '+pages),next]:[]));
  };
  const reset=()=>{page=0;update();};
  filter.input.addEventListener('change',reset);
  sort.input.addEventListener('change',reset);
  query.addEventListener('input',reset);
  update();
  return box([element('div',[filter.label,sort.label,search,summary],{className:'record-tools'}),results,pager]);
}
const change=(path,method,data,message)=>async()=>{
  await api(path,method,data);
  await render();
  notice(message);
};
function authScreen(register=false) {
  shell.classList.add('signed-out');
  main.removeAttribute('aria-busy');
  nav.replaceChildren();
  account.replaceChildren();
  inbox.hidden=true;
  unreadBadge.hidden=true;
  closeInboxMenu();
  stream?.close();
  stream=undefined;
  streamOwner=undefined;
  inboxRevision=undefined;
  legacyInbox=false;
  toastStack.replaceChildren();
  document.querySelector('#role').textContent='Library workspace';
  const password=passwordField('Password','password','auth-password',{autocomplete:register?'new-password':'current-password',minLength:12});
  const passwordInput=password.querySelector('input');
  const strength=element('small','Use at least 12 characters.',{id:'password-strength'});
  if(register){
    passwordInput.setAttribute('aria-describedby',strength.id);
    passwordInput.addEventListener('input',()=>{
      const value=passwordInput.value;
      strength.textContent=value.length<12?'Use at least 12 characters.':value.length>=16||(/\d/.test(value)&&/[^\w\s]/.test(value))
        ?'Password strength: strong.':'Password strength: fair. A longer passphrase is harder to guess.';
    });
  }
  const error=element('p','',{className:'form-error',hidden:true});
  error.setAttribute('role','alert');
  const fields=[
    register?field('Full name','name','',{maxLength:100,autocomplete:'name'}):null,
    field('Email','email','',{type:'email',autocomplete:'email',maxLength:254}),
    element('div',[password,register?strength:null]),
    error
  ];
  const auth=form(fields,register?'Create borrower account':'Sign in',async data=>{
    user=await api(register?'/auth/register':'/auth/login','POST',data);
    history.replaceState(null,'','#dashboard');
    await render();
  });
  const brand=element('div',[element('span',element('i'),{className:'mark'}),'LibTrack'],{className:'auth-brand'});
  const theme=button(themeLabel(),()=>{
    toggleTheme();
    theme.textContent=themeLabel();
  },'auth-theme');
  main.replaceChildren(element('div',[
    element('div',[brand,element('div',[element('p','THE LIBRARY WORKSPACE',{className:'auth-kicker'}),
      element('p','A place for every reader.',{className:'auth-photo-title'})],{className:'auth-caption'})],{className:'auth-photo'}),
    element('section',[
      element('div',[intro(register?'Create your account':'Welcome to LibTrack',register?'Join as a borrower to request books and keep track of your loans.':'Sign in to access your library workspace.'),auth,
        actions(button(register?'Back to sign in':'Register as a borrower',()=>{
          authScreen(!register);
          main.querySelector('input').focus();
        })),element('div',[element('a','Architecture',{href:'/architecture'}),element('a','Compare versions',{href:'/compare'}),theme],{className:'auth-links'})],{className:'auth-content'})
    ],{className:'auth auth-form-panel'})
  ],{className:'auth-layout'}));
}
function navigation(page) {
  shell.classList.remove('signed-out');
  const pages=[['dashboard','Overview','⌂'],['catalog','Catalog','▤'],['requests','Requests','⌕'],['calendar','Calendar','▦'],['loans','Loans','≡'],['payments','Payments','＄'],['notifications','Notifications','◉']];
  if(isStaff())pages.push(['categories','Categories','▦'],['borrowers','Borrowers','♙'],['reports','Reports','↗'],['policy','Loan policy','⚙']);
  pages.push(['profile','Profile','○']);
  nav.replaceChildren(...pages.map(([id,label,icon])=>{
    const link=element('a',[element('span',icon),label],{href:'#'+id});
    link.firstChild.setAttribute('aria-hidden','true');
    if(id===page)link.setAttribute('aria-current','page');
    link.addEventListener('click',()=>{if(compact.matches)setSidebar(true);});
    return link;
  }));
  document.querySelector('#role').textContent=isStaff()?'Librarian workspace':'Borrower workspace';
  inbox.hidden=false;
  if(page==='notifications')inbox.setAttribute('aria-current','page');
  else inbox.removeAttribute('aria-current');
  void refreshUnread();
  account.replaceChildren(element('span',user.name),button('Sign out',async()=>{
    await api('/auth/logout','POST');
    user=undefined;
    pageVersion++;
    authScreen();
  }));
}

async function refreshUnread(){
  if(!user)return;
  const version=++unreadVersion;
  const ownerId=user.id;
  try{
    let items;
    const state=await api('/notifications/state').catch(async error=>{
      if(error.status!==404)throw error;
      items=await legacyActivity();
      return {count:items.filter(item=>!item.read_at).length,activity:items[0]?.id??0,reminder:0,total:items.length};
    });
    if(version!==unreadVersion||user?.id!==ownerId)return;
    legacyInbox=Boolean(items);
    await applyInboxState(state,items);
    if(!legacyInbox)connectInbox();
  }catch{
    // The inbox remains available while its badge is temporarily unavailable.
  }
}

function connectInbox(){
  if(!user||!window.EventSource||streamOwner===user.id)return;
  stream?.close();
  streamOwner=user.id;
  stream=new EventSource('/api/notifications/stream');
  stream.addEventListener('inbox',event=>void applyInboxState(JSON.parse(event.data)).catch(()=>{}));
  stream.addEventListener('session-ended',()=>{
    stream?.close();
    void api('/users/me').catch(()=>{});
  });
}

async function legacyActivity(){
  const activity=await api('/notifications/activity').catch(error=>{
    if(error.status!==404)throw error;
    return [];
  });
  return activity.map(item=>({...item,source:'activity'}));
}

async function applyInboxState(state,legacyItems){
  const previous=inboxRevision;
  inboxRevision=state;
  unreadBadge.hidden=state.count===0;
  unreadBadge.textContent=state.count>99?'99+':String(state.count);
  inbox.setAttribute('aria-label',state.count?'Notifications, '+state.count+' unread':'Notifications');
  if(previous&&['count','activity','reminder','total'].every(key=>state[key]===previous[key]))return;
  if(!inboxPanel.hidden)void renderInboxMenu();
  reloadInbox?.();
  if(!previous||state.activity<=previous.activity&&state.reminder<=previous.reminder)return;
  const owner=user?.id;
  const [settings,items]=legacyItems?[{popups:true},legacyItems.filter(item=>!item.read_at)]:
    await Promise.all([api('/notifications/preferences'),api('/notifications/inbox?status=unread&limit=10')]);
  if(!settings.popups||user?.id!==owner)return;
  const newest=items.filter(item=>item.id>previous[item.source]).slice(0,3).reverse();
  for(const item of newest){
    const key='libtrack-toast-'+owner+'-'+item.source;
    const show=()=>{
      if(user?.id!==owner)return;
      try {
        if(Number(localStorage.getItem(key))>=item.id)return;
        localStorage.setItem(key,String(item.id));
      }catch{}
      showNotificationToast(item,settings.sound);
    };
    if(navigator.locks)await navigator.locks.request(key,show);
    else show();
  }
}

function closeInboxMenu(){
  menuVersion++;
  inboxPanel.hidden=true;
  inbox.setAttribute('aria-expanded','false');
}

function notificationLink(item){
  const bookId=item.destination==='catalog'&&item.entity_id;
  const label=item.destination==='catalog'?(bookId?'View book':'View catalog'):item.destination==='requests'?'View requests':item.destination==='payments'?'View payments':'View loans';
  const link=element('a',label,{href:'#'+item.destination+(bookId?'?book='+bookId:''),className:'button secondary'});
  link.addEventListener('click',closeInboxMenu);
  return link;
}

const inboxPath=item=>'/notifications/inbox/'+item.source+'/'+item.id;
const timestamp=new Intl.DateTimeFormat('en-PH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Manila'});
const categoryIcons={overdue:'!',loan_overdue:'!',due_soon:'◷',pickup_reminder:'◷',payment_paid:'✓',payment_pending:'◷',payment_failed:'!',demo_payment_successful:'✓',demo_payment_pending:'◷',demo_payment_failed:'!',demo_payment_cancelled:'×',new_book:'▤',availability:'▦',announcement:'◉',approved:'✓',issued:'↗',returned:'↩',rejected:'×'};
const iconFor=item=>element('span',categoryIcons[item.kind]??'•',{className:'notification-symbol',ariaHidden:'true'});
const notificationCopy=(item,value)=>item.kind?.startsWith('demo_payment_')
  ?value.replace(/^DEMO:\s*/i,'').replace(/\bdemo\b/gi,'simulated'):value;

function showNotificationToast(item,sound){
  if(toastStack.children.length>=3)toastStack.firstElementChild.dismiss();
  const severity=['overdue','loan_overdue','email_failure','payment_failed','demo_payment_failed'].includes(item.kind)?'danger':
    ['rejected','due_soon','cancelled','demo_payment_cancelled','fulfillment_blocked','stock_unavailable'].includes(item.kind)?'warning':
      ['approved','issued','returned','demo_payment_successful'].includes(item.kind)?'success':'info';
  const node=element('article',[iconFor(item),element('div',[element('h3',notificationCopy(item,item.title)),element('p',notificationCopy(item,item.message)),
    element('small',timestamp.format(new Date(item.created_at))),notificationLink(item)])],{className:'notification-toast '+severity});
  const important=severity==='danger';
  const bar=element('span','',{className:'toast-progress',hidden:important});
  let remaining=6500;
  let started;
  let timer;
  let paused=false;
  const dismiss=()=>{
    clearTimeout(timer);
    node.classList.add('dismissing');
    node.removeAttribute('role');
    setTimeout(()=>node.remove(),200);
  };
  node.dismiss=dismiss;
  const pause=()=>{
    if(important||paused)return;
    paused=true;
    clearTimeout(timer);
    remaining-=performance.now()-started;
    node.classList.add('paused');
  };
  const resume=()=>{
    if(important||node.classList.contains('dismissing'))return;
    paused=false;
    started=performance.now();
    node.classList.remove('paused');
    timer=setTimeout(dismiss,Math.max(0,remaining));
  };
  const close=element('button','×',{type:'button',className:'toast-close'});
  close.setAttribute('aria-label','Dismiss notification');
  close.addEventListener('click',dismiss);
  node.append(close,bar);
  node.addEventListener('pointerenter',pause);
  node.addEventListener('pointerleave',()=>{if(!node.contains(document.activeElement))resume();});
  node.addEventListener('focusin',pause);
  node.addEventListener('focusout',event=>{
    if(!node.contains(event.relatedTarget)&&!node.matches(':hover'))resume();
  });
  toastStack.append(node);
  resume();
  if(sound&&window.AudioContext){
    try{
      const audio=new AudioContext();
      const tone=audio.createOscillator();
      const gain=audio.createGain();
      gain.gain.value=0.025;
      tone.frequency.value=620;
      tone.connect(gain).connect(audio.destination);
      tone.onended=()=>void audio.close().catch(()=>{});
      tone.start();
      tone.stop(audio.currentTime+0.12);
      if(audio.state==='suspended')void audio.close().catch(()=>{});
    }catch{}
  }
}

async function renderInboxMenu(){
  const version=++menuVersion;
  const heading=element('h2','Notifications');
  const all=element('a','View all notifications',{href:'#notifications'});
  all.addEventListener('click',closeInboxMenu);
  if(!inboxPanel.childNodes.length)inboxPanel.append(heading,element('p','Loading…'),all);
  try{
    const items=legacyInbox?(await legacyActivity()).slice(0,5):
      await api('/notifications/inbox?limit=5').catch(async error=>{
        if(error.status!==404)throw error;
        return (await legacyActivity()).slice(0,5);
      });
    if(version!==menuVersion||inboxPanel.hidden)return;
    inboxPanel.replaceChildren(heading,items.length?element('ul',items.map(item=>element('li',[
      iconFor(item),element('div',[element('strong',notificationCopy(item,item.title)),element('small',timestamp.format(new Date(item.created_at))),
        notificationLink(item),item.read_at?element('small','Read'):button('Mark read',async()=>{
          if(legacyInbox)await api('/notifications/activity/'+item.id,'PATCH',{read:true});
          else await api(inboxPath(item),'PATCH',{action:'read'});
          await refreshUnread();
          await renderInboxMenu();
        })])
    ],{className:item.read_at?'':'unread'}))):element('p','No notifications yet.'),actions(all,button('Mark all as read',markAll)));
  }catch(error){
    if(version===menuVersion&&!inboxPanel.hidden)inboxPanel.replaceChildren(heading,
      element('p',error.status===404?'Open the notification page to see available reminders.':'Notifications could not load.'),all);
  }
}

async function markAll(){
  if(legacyInbox){
    const items=await legacyActivity();
    await Promise.all(items.filter(item=>!item.read_at).map(item=>api('/notifications/activity/'+item.id,'PATCH',{read:true})));
  }else await api('/notifications/read-all','POST');
  await refreshUnread();
}
async function dashboard() {
  const [stats,loans,books,lostReports]=await Promise.all([
    api('/dashboard'),api('/borrowing-transactions'),api('/books'),api('/lost-books')
  ]);
  const active=loans.filter(loan=>!['returned','lost'].includes(loan.status)).sort((a,b)=>a.due_on.localeCompare(b.due_on));
  const staff=isStaff();
  const returned=loans.filter(loan=>loan.returned_on).length;
  const recentBooks=[...books].sort((a,b)=>b.id-a.id).slice(0,4);
  const recentIds=new Set(recentBooks.map(book=>book.id));
  const featured=books.filter(book=>book.available>0&&!recentIds.has(book.id))
    .sort((a,b)=>Number(Boolean(b.cover_id))-Number(Boolean(a.cover_id))||b.available-a.available).slice(0,4);
  const metrics=[
    ...(staff?[['Catalog titles',stats.titles,'catalog','▤'],['Available copies',stats.available,'catalog','▦']]:[]),
    ['Active loans',stats.active,'loans','≡'],
    ['Pending requests',stats.pending,'requests','◷'],
    ['Returned books',returned,'loans','↩'],
    ['Overdue loans',stats.overdue,'loans','!']
  ];
  const primary=element('a',staff?'Review requests':'Browse catalog',{href:staff?'#requests':'#catalog',className:'button'});
  const secondary=element('a',staff?'Manage catalog':'View reminders',{href:staff?'#catalog':'#notifications',className:'button hero-secondary'});
  const upcoming=active.find(loan=>loan.status!=='overdue');
  return [
    box([element('div',[element('p',formatDate(new Date()),{className:'dashboard-date'}),
      element('h1',staff?'Circulation overview':'Welcome, '+user.name.split(' ')[0]),
      element('p',staff?'Review requests, manage your collection, and keep track of books due back.':'Find your next book and keep track of your loans, requests, and due dates.'),
      actions(primary,secondary)]),element('div',[
        element('strong',stats.overdue||(!staff&&upcoming?formatDate(upcoming.due_on):'0')),
        element('span',staff?'Overdue across the library':stats.overdue?'Your overdue loans':upcoming?'Next due date':'Your overdue loans'),
        element('a',staff?'Open loan records':'View borrowing history',{href:'#loans'})
      ],{className:'hero-summary'})],'dashboard-hero'),
    element('section',metrics.map(([label,value,path,icon])=>element('a',[
      element('span',[element('i',icon,{ariaHidden:'true'}),label],{className:'metric-label'}),counter(value),
      element('small','View records →')
    ],{href:'#'+path,className:'metric'})),{className:'metrics'}),
    box([element('div',[element('h2',staff?'Accumulated late fines':'Your current late fines'),
      element('strong',formatFine(staff?stats.total_fine_centavos:stats.active_fine_centavos))]),
      element('p',stats.overdue_with_fines+' overdue loans with fines · '+formatFine(stats.active_fine_centavos)+' on open loans'),
      element('a','View loan fines',{href:'#loans'})]),
    staff?lostBookManagement(lostReports):studentLostBookFees(lostReports),
    staff?element('div',[weeklyActivity(loans),rankedBooks(loans)],{className:'dashboard-grid'}):null,
    box([element('div',[element('div',[element('h2',staff?'Overdue and upcoming':'Your borrowed books'),element('p','Earliest due dates first.',{className:'muted'})]),
      element('a',staff?'View all loans →':'Borrowing history →',{href:'#loans'})],{className:'panel-heading'}),
      active.length?(staff?loanTable(active.slice(0,5)):element('div',active.slice(0,6).map(loan=>element('article',[
        coverFor(loan),element('div',[element('h3',loan.title),element('p',loan.author??''),element('small','Due '+formatDate(loan.due_on))]),pill(loan.status)
      ],{className:'dashboard-book'})),{className:'dashboard-shelf'})):element('p','No books are currently on loan.',{className:'empty-state'})]),
    staff?recentActivity(loans):null,
    dashboardShelf('Recently added',recentBooks),
    !staff&&featured.length?dashboardShelf('Featured books available now',featured):null
  ];
}

function dashboardShelf(title,books){
  return box([element('div',[element('h2',title),element('a','Browse catalog →',{href:'#catalog'})],{className:'panel-heading'}),
    books.length?element('div',books.map(book=>element('article',[coverFor(book),element('div',[
      element('h3',book.title),element('p',book.author),element('small',book.available+' available')
    ])],{className:'dashboard-book'})),{className:'dashboard-shelf'}):element('p','The catalog is empty.',{className:'empty-state'})]);
}

function coverFor(book) {
  const initials=book.title.split(/\s+/).slice(0,2).map(word=>word[0]).join('').toUpperCase();
  const fallback=element('span',initials,{className:'cover-initials'});
  const cover=element('div',fallback,{className:'cover',ariaHidden:'true'});
  if(book.cover_id){
    const image=element('img','',{alt:'',loading:'lazy',decoding:'async',width:120,height:180});
    image.addEventListener('load',()=>{fallback.hidden=true;image.classList.add('loaded');},{once:true});
    image.addEventListener('error',()=>image.remove(),{once:true});
    image.classList.add('cover-image');
    image.src='/api/external/covers/'+book.cover_id;
    cover.append(image);
  }
  return cover;
}

function counter(value) {
  const node=element('strong',value);
  if(matchMedia('(prefers-reduced-motion: reduce)').matches||value===0)return node;
  node.setAttribute('aria-label',String(value));
  const start=performance.now();
  function frame(now){
    if(!node.isConnected)return;
    const portion=Math.min(1,(now-start)/300);
    node.textContent=Math.round(value*(1-(1-portion)**3));
    if(portion<1)requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  return node;
}

function weeklyActivity(loans) {
  const localDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const weekday=new Intl.DateTimeFormat('en',{weekday:'short',timeZone:'UTC'});
  const today=Date.parse(localDay+'T00:00:00Z');
  const buckets=Array.from({length:7},(_,index)=>{
    const date=new Date(today-(6-index)*86400000);
    const key=date.toISOString().slice(0,10);
    return {label:weekday.format(date),key,issued:loans.filter(loan=>loan.issued_on===key).length,returned:loans.filter(loan=>loan.returned_on===key).length};
  });
  const peak=Math.max(1,...buckets.flatMap(day=>[day.issued,day.returned]));
  const bars=element('div',buckets.map(day=>element('div',[
    element('div',[
      element('span','',{className:'chart-bar issued level-'+Math.ceil(day.issued/peak*10)}),
      element('span','',{className:'chart-bar returned level-'+Math.ceil(day.returned/peak*10)})
    ],{className:'chart-day-bars'}),
    element('small',day.label)
  ],{className:'chart-day',title:day.key+' · '+day.issued+' issued · '+day.returned+' returned'})),{className:'activity-chart',ariaHidden:'true'});
  const totals=buckets.reduce((sum,day)=>({issued:sum.issued+day.issued,returned:sum.returned+day.returned}),{issued:0,returned:0});
  return box([element('div',[element('h2','Circulation activity'),element('small','Last 7 days · '+totals.issued+' issued · '+totals.returned+' returned')],{className:'chart-heading'}),
    bars,element('div',[element('span','Issued',{className:'chart-key issued'}),element('span','Returned',{className:'chart-key returned'})],{className:'chart-legend'}),
    element('details',[element('summary','View daily totals'),table([['Date',day=>formatDate(day.key)],['Issued',day=>day.issued],['Returned',day=>day.returned]],buckets)],{className:'chart-data'})]);
}

function rankedBooks(loans) {
  const counts=new Map();
  for(const loan of loans){
    const key=loan.book_id??loan.title;
    const entry=counts.get(key)??{title:loan.title,author:loan.author,count:0};
    entry.count++;
    counts.set(key,entry);
  }
  const ranked=[...counts.values()].sort((a,b)=>b.count-a.count||a.title.localeCompare(b.title)).slice(0,5);
  return box([element('h2','Most borrowed'),element('small','All recorded issuances'),
    ranked.length?element('ol',ranked.map(book=>element('li',[
      element('div',[element('strong',book.title),element('small',book.author??'')]),
      element('span',book.count+' '+(book.count===1?'loan':'loans'),{className:'pill'})
    ])),{className:'rank-list'}):element('p','No books have been issued.',{className:'empty-state'})]);
}

function recentActivity(loans) {
  const events=loans.flatMap(loan=>[
    {date:loan.issued_on,title:loan.title,borrower:loan.borrower,status:'issued',id:loan.id},
    ...(loan.returned_on?[{date:loan.returned_on,title:loan.title,borrower:loan.borrower,status:'returned',id:loan.id}]:[])
  ]).sort((a,b)=>b.date.localeCompare(a.date)||b.id-a.id).slice(0,6);
  return box([element('h2','Recent borrowing activity'),
    table([['Book',entry=>entry.title],['Borrower',entry=>entry.borrower],['Activity',entry=>pill(entry.status)],['Date',entry=>formatDate(entry.date)]],events)]);
}

let dialogCount=0;
function openDialog(title,content){
  const heading=element('h2',title,{id:'dialog-title-'+ ++dialogCount});
  const dialog=element('dialog',[heading,content],{className:'library-dialog'});
  dialog.setAttribute('aria-labelledby',heading.id);
  dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});
  dialog.addEventListener('close',async()=>{
    await Promise.allSettled(dialog.getAnimations().map(animation=>animation.finished));
    dialog.remove();
  },{once:true});
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

function confirmAction(title,message,label='Confirm'){
  return new Promise(resolve=>{
    const controls=element('div','',{className:'actions'});
    const dialog=openDialog(title,[element('p',message),controls]);
    const cancel=button('Cancel',()=>dialog.close());
    controls.append(cancel,button(label,()=>dialog.close('confirm'),''));
    dialog.addEventListener('close',()=>resolve(dialog.returnValue==='confirm'),{once:true});
    cancel.focus();
  });
}

function bookDetails(book,request,trigger){
  const close=button('Close',()=>dialog.close());
  const dialog=openDialog(book.title,[
    element('div',[coverFor(book),element('dl',[
      ['Author',book.author],['Category',book.category],['Publication',book.publisher||'Unlisted'],
      ['ISBN',book.isbn||'Unlisted'],['Availability',book.available+' of '+book.total+' copies']
    ].flatMap(([label,value])=>[element('dt',label),element('dd',value)]))],{className:'book-detail'}),
    actions(close,request&&(book.available||cart.has(book.id))?button(cart.has(book.id)?'Remove from list':'Add to borrowing list',async()=>{
      dialog.close();
      await request();
    },''):null)
  ]);
  dialog.addEventListener('close',()=>{if(trigger.isConnected)trigger.focus();},{once:true});
  close.focus();
}
function editor(categories,record) {
  const {id,title='',author='',isbn='',publisher='',cover_id='',total=1,category_id}=record??{};
  const select=element('select',categories.map(category=>element('option',category.name,{value:category.id,selected:category.id===category_id})),{name:'category_id',required:true});
  const edit=form([field('Title','title',title,{maxLength:200}),field('Author','author',author,{maxLength:200}),
    field('ISBN','isbn',isbn??'',{required:false,maxLength:24}),field('Publication','publisher',publisher,{required:false,maxLength:200}),
    element('label',['Category',select]),field('Total copies','total',total,{type:'number',min:record?0:1,max:1000}),
    field('Open Library cover ID','cover_id',cover_id??'',{type:'number',min:1,required:false})],
    id?'Save changes':'Add book',async data=>{
      await api('/books'+(id?'/'+id:''),id?'PUT':'POST',{...data,category_id:Number(data.category_id),total:Number(data.total),isbn:data.isbn||null,cover_id:Number(data.cover_id)||null});
      await render();
      notice(id?'Book updated.':'Book added.');
    });
  const lookup=button('Look up ISBN',async()=>{
    const value=edit.elements.isbn.value.trim();
    if(!value)throw new Error('Enter an ISBN first.');
    notice('Looking up ISBN…');
    const data=await api('/external/books/'+encodeURIComponent(value));
    for(const [key,value] of Object.entries(data)) if(edit.elements[key] && value)edit.elements[key].value=value;
    notice('Metadata loaded. Review the fields and save.');
  });
  return box([element('h2',id?'Edit book':'Add a book'),edit,element('p','Enter the details manually or fill them from an ISBN.'),
    actions(lookup,button('Cancel',()=>render()))]);
}
async function catalog() {
  const [books,categories,archived]=await Promise.all([api('/books'),api('/categories'),isStaff()?api('/books/archived'):[]]);
  const cards=element('div','',{className:'cards'});
  const editorSlot=element('div');
  const cartSlot=element('div');
  const cartKey='libtrack-borrow-cart-'+user.id;
  let cart=new Set(JSON.parse(localStorage.getItem(cartKey)||'[]').map(Number));
  const saveCart=()=>localStorage.setItem(cartKey,JSON.stringify([...cart]));
  const search=field('Search catalog','q','',{type:'search',required:false,maxLength:100,placeholder:'Title, author or ISBN'});
  const category=filterSelect('Category',[['','All categories'],...categories.map(item=>[item.id,item.name])]);
  const availability=filterSelect('Availability',[['','All books'],['available','Available now'],['unavailable','Checked out']]);
  const sort=filterSelect('Sort by',[['title','Title'],['recent','Recently added'],['available','Most available']]);
  const summary=element('p','',{className:'muted'});
  const pagination=element('div','',{className:'pagination'});
  let page=0;
  const pageSize=12;
  summary.setAttribute('role','status');
  const display=results=>cards.replaceChildren(...(results.length?results.map(book=>{
    const request=isStaff()?null:async()=>{
      if(await confirmAction('Request this book?','Submit a request for '+book.title+'?','Submit request')){
        await change('/borrowing-requests','POST',{book_id:book.id},'Borrowing request submitted.')();
      }
    };
    const commands=isStaff()?actions(button('Edit',()=>{
      editorSlot.replaceChildren(editor(categories,book));editorSlot.querySelector('input').focus();
    }),button('Archive',async()=>{
      if(await confirmAction('Archive book?','Archive '+book.title+' and keep its borrowing history?','Archive'))await change('/books/'+book.id,'DELETE',undefined,'Book archived.')();
    },'secondary danger')):button(cart.has(book.id)?'Remove from list':'Add to borrowing list',async()=>{
      if(!book.available)throw new Error('This book is currently unavailable.');
      if(cart.has(book.id))cart.delete(book.id);else cart.add(book.id);
      saveCart();update();
    },'');
    if(!isStaff()&&!book.available&&!cart.has(book.id)){
      commands.disabled=true;
      commands.textContent='Unavailable';
    }
    const trigger=button(book.title,()=>bookDetails(book,request,trigger),'book-title');
    const title=element('h2',trigger);
    return element('article',[coverFor(book),element('div',[pill(book.category),title,element('p',book.author),
      element('small',[book.publisher,book.isbn?'ISBN '+book.isbn:''].filter(Boolean).join(' · ')),element('p',book.available+' of '+book.total+' copies available'),commands],{className:'details'})],{className:'book'});
  }):[element('p','No books match these filters. Try a different search or clear the filters.',{className:'empty-state'})]));
  const query=search.querySelector('input');
  const [,parameters]=location.hash.split('?');
  const linkedId=Number(new URLSearchParams(parameters).get('book'));
  const linkedBook=books.find(book=>book.id===linkedId);
  if(linkedBook)query.value=linkedBook.isbn||linkedBook.title;
  const update=()=>{
    const term=query.value.trim().toLowerCase();
    const results=books.filter(book=>{
      const match=[book.title,book.author,book.isbn??''].some(value=>value.toLowerCase().includes(term));
      return match && (!category.input.value||String(book.category_id)===category.input.value)
        && (!availability.input.value||(availability.input.value==='available')===Boolean(book.available));
    });
    if(sort.input.value==='recent')results.sort((a,b)=>b.id-a.id);
    if(sort.input.value==='available')results.sort((a,b)=>b.available-a.available);
    const pages=Math.ceil(results.length/pageSize);
    summary.textContent=results.length+' of '+books.length+' titles';
    display(results.slice(page*pageSize,(page+1)*pageSize));
    const move=increment=>{
      page+=increment;
      update();
      pagination.querySelector(page===0?'button:last-child':'button:first-child')?.focus();
    };
    const previous=button('Previous',()=>move(-1));
    const next=button('Next',()=>move(1));
    previous.disabled=page===0;
    next.disabled=page+1>=pages;
    pagination.replaceChildren(...(pages>1?[previous,element('span','Page '+(page+1)+' of '+pages),next]:[]));
  };
  const reset=()=>{page=0;update();};
  query.addEventListener('input',reset);
  for(const filter of [category,availability,sort])filter.input.addEventListener('change',reset);
  update();
  const renderCart=async()=>{
    const selected=books.filter(book=>cart.has(book.id));
    if(!selected.length){cartSlot.replaceChildren();return;}
    const calendar=await api('/calendar');
    const pickup=field('Preferred pickup date','pickup_on','',{type:'date'});
    const expected=field('Expected return date (optional)','expected_return_on','',{type:'date',required:false});
    const closureDates=new Set(calendar.closures.map(date=>date.closed_on));
    const openDays=new Set(calendar.operating_days.filter(day=>day.is_open).map(day=>day.weekday));
    const todayManila=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    pickup.querySelector('input').min=todayManila;expected.querySelector('input').min=todayManila;
    pickup.querySelector('input').addEventListener('change',()=>{
      const value=pickup.querySelector('input').value;
      if(value)expected.querySelector('input').min=value;
      if(value&&(closureDates.has(value)||!openDays.has(new Date(value+'T12:00:00Z').getUTCDay())))pickup.querySelector('input').setCustomValidity('The library is closed on that date.');
      else pickup.querySelector('input').setCustomValidity('');
    });
    const submit=button('Submit borrowing request',async()=>{
      const pickupDate=pickup.querySelector('input').value;
      if(!pickupDate)throw new Error('Choose a pickup date.');
      if(!pickup.querySelector('input').reportValidity())return;
      const returnDate=expected.querySelector('input').value;
      await api('/borrowing-requests','POST',{book_ids:[...cart],pickup_on:pickupDate,...(returnDate?{expected_return_on:returnDate}:{})});
      cart.clear();saveCart();cartSlot.replaceChildren();update();notice('Multi-book request submitted.');
    },'button');
    const cartPanel=box([
      element('h2','Borrowing list ('+selected.length+')'),
      table([['Book',b=>b.title],['Author',b=>b.author],['Available',b=>b.available+' copies'],
        ['Action',b=>button('Remove',()=>{cart.delete(b.id);saveCart();void renderCart();update();})]],selected),
      element('p','Pickup dates must be future library operating days. A selected return date becomes the approved due date; otherwise the configured loan duration applies from issuance.'),
      pickup,expected,element('div',[element('small','Closed dates: '+calendar.closures.map(c=>c.closed_on+' · '+c.name).join(', ')||'none listed'),submit])
    ]);
    cartSlot.replaceChildren(cartPanel);
  };
  void renderCart();
  const add=isStaff()?button('Add book',()=>{
      if(!categories.length)throw new Error('Create a category first.');
      editorSlot.replaceChildren(editor(categories));editorSlot.querySelector('input').focus();
    },''):null;
  const clear=button('Clear filters',()=>{
    query.value='';
    category.input.value='';
    availability.input.value='';
    sort.input.value='title';
    reset();
    query.focus();
  });
  const archive=isStaff()?element('details',[
    element('summary','Archived books ('+archived.length+')'),
    archived.length?table([
      ['Title',book=>book.title],['Author',book=>book.author],['ISBN',book=>book.isbn??'—'],
      ['Action',book=>button('Restore',change('/books/'+book.id+'/restore','PATCH',{},'Book restored.'))]
    ],archived):element('p','No books are archived.',{className:'empty-state'})
  ],{className:'panel'}):null;
  return [intro('Book catalog','Search by title, author or ISBN, then narrow your results by category or availability.'),cartSlot,
    box([element('div',[search,category.label,availability.label,sort.label],{className:'catalog-tools'}),
      element('div',[summary,actions(clear,add)],{className:'panel-heading catalog-summary'})]),editorSlot,archive,cards,pagination];
}
async function requests() {
  const records=await api('/borrowing-requests');
  const columns=[['Book',r=>r.title],...(isStaff()?[['Borrower',r=>r.borrower]]:[]),['Requested',r=>formatDate(r.created_at)],['Pickup',r=>formatDate(r.pickup_on)],['Expected return',r=>formatDate(r.expected_return_on)],['Status',r=>pill(r.status)]];
  if(isStaff())columns.push(['Actions',r=>{
    if(r.status==='pending')return actions(
      button('Approve',change('/borrowing-requests/'+r.id,'PATCH',{status:'approved'},'Request approved.')),
      button('Reject',()=>{
        const reason=field('Reason (optional)','reason','',{maxLength:400,required:false});
        const dialog=openDialog('Reject borrowing request',form([reason],'Reject request',async data=>{
          await api('/borrowing-requests/'+r.id,'PATCH',{status:'rejected',reason:data.reason});
          dialog.close();
          await render();
          notice('Request rejected.');
        }));
      }));
    if(r.status==='approved')return actions(
      button('Issue',change('/borrowing-transactions','POST',{request_id:r.id},'Book issued.')),
      button('Cancel request',async()=>{
        if(await confirmAction('Cancel approved request?','Close the request for '+r.title+'?','Cancel request')){
          await change('/borrowing-requests/'+r.id,'PATCH',{status:'cancelled'},'Request cancelled.')();
        }
      },'secondary danger')
    );
    return '—';
  }]);
  else columns.push(['Actions',r=>['pending','approved'].includes(r.status)?actions(
    button('Change schedule',()=>{
      const pickup=field('Pickup date','pickup_on',r.pickup_on?.slice(0,10)??'',{type:'date'});
      const expected=field('Expected return date (optional)','expected_return_on',r.expected_return_on?.slice(0,10)??'',{type:'date',required:false});
      const dialog=openDialog('Change pickup schedule',form([pickup,expected],'Request change',async data=>{
        await api('/borrowing-requests/'+r.id+'/reschedule','POST',{pickup_on:data.pickup_on,expected_return_on:data.expected_return_on||null});
        dialog.close();await render();notice('Schedule change submitted.');
      }));
    }),
    button('Cancel request',async()=>{
      if(await confirmAction('Cancel your request?','Cancel your request for '+r.title+'?','Cancel request'))
        await change('/borrowing-requests/'+r.id+'/cancel','POST',{},'Request cancelled.')();
    })
  ): '—']);
  return [intro('Borrowing requests',isStaff()?'Review incoming requests and issue approved copies.':'Follow your requests from submission to issuance.'),
    recordBrowser(records,[['','All requests'],['pending','Pending review'],['approved','Ready to issue'],['issued','Issued'],['rejected','Rejected'],['cancelled','Cancelled']],
      shown=>table(columns,shown),'No borrowing requests match this status.')];
}
async function calendarPage(){
  const [calendar,requestsList]=await Promise.all([api('/calendar'),api('/borrowing-requests')]);
  const closures=box([element('h2','Holidays and closures'),calendar.closures.length?table([
    ['Date',item=>formatDate(item.closed_on)],['Name',item=>item.name],['Type',item=>item.kind],
    ...(isStaff()?[['Action',item=>button('Remove',change('/calendar/closures/'+item.id,'DELETE',undefined,'Closure removed.'))]]:[])
  ],calendar.closures):element('p','No closures are listed.',{className:'empty-state'})]);
  const days=box([element('h2','Library operating days'),table([['Weekday',d=>['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][d.weekday]],['Status',d=>d.is_open?'Open':'Closed']],calendar.operating_days)]);
  const scheduleColumns=[['Book',r=>r.title],...(isStaff()?[['Borrower',r=>r.borrower]]:[]),['Pickup',r=>formatDate(r.pickup_on)],
    ['Expected return',r=>formatDate(r.expected_return_on)],['Status',r=>pill(r.status)]];
  const scheduled=requestsList.filter(r=>r.pickup_on||['pending','approved'].includes(r.status));
  let schedules;
  if(isStaff()){
    const period=filterSelect('View',[['day','Daily'],['week','Weekly'],['month','Monthly']]);
    const anchor=field('Reference date','schedule_date',new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila'}).format(new Date()),{type:'date'});
    const result=element('div');
    const update=()=>{
      const selected=anchor.querySelector('input').value;
      const start=new Date(selected+'T12:00:00Z');
      if(period.input.value==='week')start.setUTCDate(start.getUTCDate()-((start.getUTCDay()+6)%7));
      const end=new Date(start);end.setUTCDate(start.getUTCDate()+6);
      const filtered=scheduled.filter(item=>{
        if(!item.pickup_on)return false;
        if(period.input.value==='day')return item.pickup_on===selected;
        if(period.input.value==='month')return item.pickup_on.slice(0,7)===selected.slice(0,7);
        const date=new Date(item.pickup_on+'T12:00:00Z');
        return date>=start&&date<=end;
      });
      result.replaceChildren(filtered.length?table(scheduleColumns,filtered):element('p','No pickups are scheduled in this period.',{className:'empty-state'}));
    };
    period.input.addEventListener('change',update);anchor.querySelector('input').addEventListener('change',update);update();
    schedules=box([element('h2','Borrowing schedule'),element('div',[period.label,anchor],{className:'record-tools'}),result]);
  }else schedules=box([element('h2','Your borrowing schedule'),table(scheduleColumns,scheduled)]);
  const sections=[intro('Library calendar','Choose an open pickup date from the catalog borrowing list. Holidays and closed days are checked by the server.'),closures,days,schedules];
  if(isStaff()){
    const kind=element('select',[element('option','Holiday',{value:'holiday'}),element('option','Temporary closure',{value:'closure'})],{name:'kind'});
    const add=form([field('Closed date','closed_on','',{type:'date'}),field('Name','name','',{maxLength:100}),element('label',['Type',kind])],'Add closure',async data=>{
      await api('/calendar/closures','POST',{closed_on:data.closed_on,name:data.name,kind:data.kind});await render();notice('Closure added.');
    });
    const dayInputs=calendar.operating_days.map(day=>{const input=element('input','',{type:'checkbox',checked:day.is_open});input.dataset.weekday=String(day.weekday);return element('label',[['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][day.weekday],input]);});
    const saveDays=button('Save operating days',async()=>{
      const values=[...main.querySelectorAll('[data-weekday]')].map(input=>({weekday:Number(input.dataset.weekday),is_open:input.checked}));
      await api('/calendar/operating-days','PUT',{days:values});await render();notice('Operating days saved.');
    });
    sections.push(box([element('h2','Manage closures'),add]),box([element('h2','Set weekly hours'),element('div',dayInputs,{className:'grid'}),saveDays]));
  }
  return sections;
}

const formatFine = centavos => {
  const amount=BigInt(centavos??0);
  return '₱'+(amount/100n).toLocaleString('en-PH')+'.'+String(amount%100n).padStart(2,'0');
};
const finePolicyText = policy => policy.fine_enabled
  ? formatFine(policy.daily_fine_centavos)+' per overdue day for newly issued loans.'
  : 'Late fines are disabled for newly issued loans.';

function lostBookStatus(report){
  if(report.status==='approved')return report.fee_status==='paid'?'Paid':'Approved – Unpaid';
  return ({pending_review:'Pending Review',cancellation_requested:'Cancellation Requested',
    reversal_requested:'Recovery Review Requested',
    rejected:'Rejected',cancelled:'Cancelled',reversed:'Reversed'})[report.status]??report.status;
}

async function startGcashCheckout(){
  const started=await api('/payments/demo','POST',{});
  location.assign(started.checkout_url);
}

function reportLostLoan(loan){
  const confirmation=element('input','',{type:'checkbox',name:'confirm_lost',required:true});
  const reportForm=form([
    element('p','Report '+loan.title+' as lost? A librarian will review the report before any replacement fee is assigned.'),
    field('Explanation (optional)','explanation','',{required:false,maxLength:1000}),
    element('label',[confirmation,' I confirm that this book is lost.'])
  ],'Submit report',async(data)=>{
    if(data.confirm_lost!=='on')throw new Error('Confirm that the book is lost before submitting.');
    await api('/borrowing-transactions/'+loan.id+'/lost-report','POST',{explanation:data.explanation??''});
    dialog.close();
    await render();
    notice('Lost-book report submitted for librarian review.');
  });
  const dialog=openDialog('Report lost book',[reportForm,button('Cancel',()=>dialog.close(),'secondary')]);
  confirmation.focus();
}

async function requestLostReportCancellation(report){
  if(!await confirmAction('Request report cancellation?',
    'Ask the librarian to review whether '+report.title+' has been found. The report remains pending until reviewed.','Request review'))return;
  await api('/lost-book-reports/'+report.id+'/cancellation-request','POST',{});
  await render();
  notice('Cancellation request sent to the librarian.');
}

async function requestLostBookRecovery(report){
  if(!await confirmAction('Report book found?',
    'Ask the librarian to review the recovered copy and replacement fee. The fee will not be included in a new checkout while this review is pending.',
    'Request review'))return;
  await api('/lost-book-reports/'+report.id+'/recovery-request','POST',{});
  await render();
  notice('Recovery review request sent to the librarian.');
}

function reviewLostBook(report){
  const options=report.status==='approved'
    ?[['reversed','Reverse replacement fee']]
    :report.status==='reversal_requested'
      ?[['reversed','Reverse replacement fee'],['retain_fee','Keep replacement fee due']]
    :[['approved','Approve and set replacement fee'],['rejected','Reject report'],
      ...(report.status==='cancellation_requested'?[['cancelled','Approve cancellation request']]:[])];
  const decision=element('select',options.map(([value,label])=>element('option',label,{value})),{name:'decision'});
  const cost=field('Replacement fee (PHP)','replacement_fee_php','',
    {type:'number',step:'0.01',min:'0.01',max:'1000000',required:false});
  const note=field('Administrative notes (optional)','notes','',{required:false,maxLength:2000});
  const recovered=element('input','',{type:'checkbox',name:'book_recovered'});
  const recoveredLabel=element('label',[recovered,' I confirm the recovered copy was physically returned to the library.']);
  const updateFields=()=>{
    cost.hidden=decision.value!=='approved';
    recoveredLabel.hidden=decision.value!=='reversed';
  };
  decision.addEventListener('change',updateFields);
  const reviewForm=form([
    element('p',report.student_name+' · '+report.title),
    element('label',['Decision',decision]),cost,note,recoveredLabel
  ],'Save review',async(data)=>{
    const body={decision:data.decision,notes:data.notes??''};
    if(data.decision==='approved'){
      const amount=Number(data.replacement_fee_php);
      const cents=Math.round(amount*100);
      if(!Number.isSafeInteger(cents)||cents<1||cents>100000000)
        throw new Error('Enter a replacement fee from ₱0.01 to ₱1,000,000.00.');
      body.replacement_fee_centavos=cents;
    }
    if(data.book_recovered==='on')body.book_recovered=true;
    await api('/lost-book-reports/'+report.id+'/review','PATCH',body);
    dialog.close();
    await render();
    notice(data.decision==='approved'?'Report approved and replacement fee recorded.':'Lost-book review saved.');
  });
  const dialog=openDialog('Review lost-book report',[reviewForm,button('Cancel',()=>dialog.close(),'secondary')]);
  updateFields();
  decision.focus();
}

function studentLostBookFees(reports){
  const outstanding=reports.reduce((total,report)=>total+(report.fee_status==='due'?BigInt(report.replacement_fee_centavos):0n),0n);
  const rows=reports.map(report=>[
    report.title,report.replacement_fee_centavos?formatFine(report.replacement_fee_centavos):'Not set',
    element('span',lostBookStatus(report),{className:'pill '+(report.fee_status==='paid'?'paid':report.status)}),
    formatDate(report.reported_at),
    report.administrative_notes||(['pending_review','cancellation_requested'].includes(report.status)?'Awaiting librarian review':'—'),
    report.fee_status==='due'&&report.status==='approved'?actions(
      button('Pay with GCash',startGcashCheckout),
      button('Report book found',()=>requestLostBookRecovery(report),'secondary')
    ):
      report.status==='reversal_requested'?'Recovery review pending':
      report.fee_status==='paid'?element('a','View receipt',{
        href:'/api/payments/demo/'+report.payment_id+'/receipt?download=1',
        download:'libtrack-replacement-receipt.html',className:'button secondary'
      }):report.status==='pending_review'?button('Request cancellation review',
        ()=>requestLostReportCancellation(report),'secondary'):
        report.status==='cancellation_requested'?'Cancellation review pending':'—'
  ]);
  return box([element('div',[element('h2','Lost Book Fees'),
      element('p','Outstanding replacement fees · '+formatFine(outstanding),{className:'muted'})],{className:'panel-heading'}),
    reports.length?table([
      ['Book',row=>row[0]],['Replacement fee',row=>row[1]],['Payment status',row=>row[2]],
      ['Date reported',row=>row[3]],['Librarian decision',row=>row[4]],['Actions',row=>row[5]]
    ],rows):element('p','You have no lost-book reports or replacement fees.',{className:'empty-state'})]);
}

function lostBookManagement(reports){
  const filter=filterSelect('Review status',[['','All reports'],['pending_review','Pending review'],
    ['cancellation_requested','Cancellation requested'],['reversal_requested','Recovery review requested'],
    ['approved','Approved'],['paid','Paid'],
    ['rejected','Rejected'],['cancelled','Cancelled'],['reversed','Reversed']]);
  const results=element('div');
  const update=()=>{
    const shown=reports.filter(report=>!filter.input.value||
      (filter.input.value==='paid'?report.fee_status==='paid':report.status===filter.input.value));
    results.replaceChildren(shown.length?table([
      ['Student',report=>report.student_name],['Book',report=>report.title+' · '+report.author],
      ['ISBN',report=>report.isbn||'—'],['Borrowed',report=>formatDate(report.issued_on)],
      ['Original due date',report=>formatDate(report.due_on)],['Reported lost',report=>formatDate(report.reported_at)],
      ['Replacement cost',report=>report.replacement_fee_centavos?formatFine(report.replacement_fee_centavos):'—'],
      ['Review status',report=>element('span',lostBookStatus(report),{className:'pill '+report.status})],
      ['Administrative notes',report=>report.administrative_notes||'—'],
      ['Actions',report=>['pending_review','cancellation_requested','reversal_requested'].includes(report.status)
        ?button('Review report',()=>reviewLostBook(report))
        :report.status==='approved'&&report.fee_status==='due'
          ?button('Review / reverse fee',()=>reviewLostBook(report),'secondary')
          :'—']
    ],shown):element('p','No lost-book reports match this filter.',{className:'empty-state'}));
  };
  filter.input.addEventListener('change',update);
  update();
  return box([element('div',[element('div',[element('h2','Lost Books'),element('p','Review student reports, set replacement fees, and resolve found-copy requests.',{className:'muted'})]),filter.label],{className:'record-tools'}),results]);
}

function loanTable(records,staffActions=false) {
  const fineState=r=>{
    const remaining=BigInt(r.unpaid_fine_centavos??r.fine_centavos??0);
    const paid=BigInt(r.fine_paid_centavos??0);
    return remaining===0n&&paid>0n?' Paid':paid>0n?' Remaining after payment':r.returned_on?' Final':' Current';
  };
  const cols=[['Book',r=>r.title],...(isStaff()?[['Borrower',r=>r.borrower]]:[]),['Issued',r=>formatDate(r.issued_on)],['Due',r=>formatDate(r.due_on)],
    ['Returned',r=>formatDate(r.returned_on)],['Status',r=>pill(r.status)],['Late days',r=>r.overdue_days],
    ['Daily fine',r=>formatFine(r.daily_fine_centavos)],
    ['Fine outstanding',r=>element('span',[formatFine(r.unpaid_fine_centavos??r.fine_centavos),element('small',fineState(r),{className:'muted'})])]];
  if(staffActions)cols.push(['Actions',r=>r.returned_on||r.status==='lost'||r.status==='lost_pending_review'?'—':button('Record return',async()=>{
    const quote=await api('/returns/'+r.id+'/preview');
    const message='Confirm the return of '+r.title+'. '+quote.overdue_days+' overdue days × '+formatFine(quote.daily_fine_centavos)+' per day. Final late fine: '+formatFine(quote.fine_centavos)+'.';
    if(await confirmAction('Record return?',message,'Record return')){
      const result=await api('/returns','POST',{transaction_id:r.id,expected_fine_centavos:quote.fine_centavos});
      await render();
      notice('Return recorded. Final fine: '+formatFine(result.final_fine_centavos)+'.');
    }
  },'secondary return-loan')]);
  else if(!isStaff())cols.push(['Actions',r=>r.lost_book_report_id||!['borrowed','overdue'].includes(r.status)?'—':
    button('Report Lost Book',()=>reportLostLoan(r),'secondary')]);
  return table(cols,records);
}
async function loans() {
  const records=await api('/borrowing-transactions');
  const [policy,stats,lostReports]=await Promise.all([api('/policy'),api('/dashboard'),api('/lost-books')]);
  return [intro('Loans and returns','Due dates and overdue days use Asia/Manila calendar dates.'),
    isStaff()?lostBookManagement(lostReports):studentLostBookFees(lostReports),
    box([element('h2','Current late fines · '+formatFine(stats.active_fine_centavos)),
      element('p',finePolicyText(policy)+' Each loan keeps the daily rate set when it was issued.'),
      element('p','Late fine = overdue days × daily fine. Returned loans show the final amount.',{className:'muted'})]),
    recordBrowser(records,[['','All loans'],['borrowed','On loan'],['overdue','Overdue'],
      ['lost_pending_review','Lost · Pending Review'],['lost','Lost'],['returned','Returned']],
      shown=>loanTable(shown,isStaff()),'No loans match this status.')];
}
async function notifications() {
  let preferences;
  try{preferences=await api('/notifications/preferences');}
  catch(error){
    if(error.status!==404)throw error;
    return legacyNotifications();
  }
  const status=filterSelect('Status',[['all','All'],['unread','Unread'],['read','Read'],['archived','Archived']]);
  const category=filterSelect('Category',[['','All categories'],['approved','Approvals'],['rejected','Rejections'],['submitted','Request confirmations'],
    ['new_request','New requests'],['cancelled','Cancellations'],['student_cancelled','Student cancellations'],['issued','Book issued'],
    ['returned','Returns'],['new_book','New books'],['availability','Availability'],['due_soon','Due soon'],['overdue','Overdue'],
    ['pickup_reminder','Scheduled pickup'],['payment_pending','Payment pending'],['payment_paid','Payment successful'],['payment_failed','Payment failed'],
    ['demo_payment_pending','Simulated payment pending'],['demo_payment_successful','Simulated payment successful'],['demo_payment_failed','Simulated payment failed'],['demo_payment_cancelled','Simulated payment cancelled'],
    ['lost_book_reported','Lost-book reports'],['lost_book_cancellation_requested','Lost-book cancellation requests'],
    ['lost_book_approved','Lost-book approvals'],['lost_book_rejected','Lost-book rejections'],
    ['lost_book_cancelled','Lost-book cancellations'],['lost_book_recovery_requested','Recovered-book reviews'],
    ['lost_book_recovery_declined','Replacement fee remains due'],['lost_book_reversed','Replacement fee reversals'],
    ['rescheduled','Schedule changes'],['loan_overdue','Overdue monitoring'],['registration','New students'],['announcement','Announcements'],['policy','Policy'],['account','Account'],
    ['stock_low','Low stock'],['stock_unavailable','Unavailable stock'],['fulfillment_blocked','Blocked requests'],['email_failure','Email failures']]);
  const search=field('Search notifications','search','',{type:'search',required:false,maxLength:100});
  const results=element('div',element('p','Loading notifications…'));
  const more=element('button','Load more',{type:'button',className:'secondary',hidden:true});
  let limit=20;
  let version=0;
  async function load(reset=false){
    if(reset)limit=20;
    const current=++version;
    const query=new URLSearchParams({status:status.input.value,category:category.input.value,search:search.querySelector('input').value});
    try{
      // The endpoint caps individual pages. Loading additional pages retains the existing filter and ordering.
      const pages=await Promise.all(Array.from({length:limit/20},(_,index)=>api('/notifications/inbox?'+query+'&offset='+index*20)));
      if(current!==version)return;
      const entries=pages.flat();
      more.hidden=pages.at(-1).length<20;
      results.replaceChildren(entries.length?element('ul',entries.map(item=>element('li',[
        iconFor(item),element('div',[element('h3',notificationCopy(item,item.title)),element('p',notificationCopy(item,item.message)),
          element('small',timestamp.format(new Date(item.created_at))),item.cover_id?coverFor({title:item.title,cover_id:item.cover_id}):null]),
        actions(notificationLink(item),item.read_at?element('small','Read'):button('Mark read',async()=>{
          await api(inboxPath(item),'PATCH',{action:'read'});await refreshUnread();await load();
        }),item.archived?null:button('Archive',async()=>{
          await api(inboxPath(item),'PATCH',{action:'archive'});await refreshUnread();await load();
        }))
      ],{className:'activity-card'+(item.read_at?'':' unread')})),{className:'activity-inbox'}):
        element('p','No notifications match your filters.',{className:'empty-state'}));
    }catch(error){
      if(current!==version)return;
      more.hidden=true;
      results.replaceChildren(element('p',error.message,{className:'notice error'}),button('Retry',()=>load()));
    }
  }
  const panel=box([actions(status.label,category.label,search,button('Mark all as read',async()=>{await markAll();await load();})),results,more]);
  reloadInbox=()=>{if(panel.isConnected)void load();};
  status.input.addEventListener('change',()=>void load(true));
  category.input.addEventListener('change',()=>void load(true));
  let debounce;
  search.querySelector('input').addEventListener('input',()=>{
    clearTimeout(debounce);
    debounce=setTimeout(()=>void load(true),180);
  });
  more.addEventListener('click',()=>{limit+=20;void load();});
  void load();
  return [intro('Notifications','Manage borrowing updates, books, reminders and announcements.'),panel,preferencePanel(preferences),
    isStaff()?await announcementPanel():null,isStaff()?await reminderMonitor():null];
}

function preferencePanel(settings){
  const labels={popups:'Pop-up notifications',new_books:'New books',availability:'Book availability',announcements:'Library announcements',sound:'Notification sound',email:'Email reminders when configured'};
  return element('details',[element('summary','Notification preferences'),form(Object.entries(labels).map(([key,label])=>
    element('label',[element('input','',{type:'checkbox',name:key,checked:settings[key]}),label],{className:'preference-option'})),
  'Save preferences',async data=>{
    const settings=Object.fromEntries(Object.keys(labels).map(key=>[key,Object.hasOwn(data,key)]));
    await api('/notifications/preferences','PUT',settings);
    await refreshUnread();
    reloadInbox?.();
    notice('Notification preferences saved.');
  })],{className:'panel'});
}

async function announcementPanel(){
  const entries=await api('/announcements');
  const audience=filterSelect('Audience',[['borrower','All students'],['librarian','All librarians'],['all','All users']]);
  audience.input.name='audience';
  const message=element('label',['Message',element('textarea','',{name:'message',maxLength:1200,required:true,rows:4})]);
  const labels={borrower:'All students',librarian:'All librarians',all:'All users'};
  const publish=form([field('Title','title','',{maxLength:120}),message,audience.label],'Preview announcement',async(data,node)=>{
    const preview=element('div',[element('p',labels[data.audience]),element('p',data.message)],{className:'announcement-preview'});
    const dialog=openDialog(data.title,[preview,actions(button('Back to edit',()=>dialog.close()),button('Publish announcement',async()=>{
      await api('/announcements','POST',data);
      dialog.close();
      node.reset();
      await render();
      notice('Announcement published.');
    },''))]);
  });
  const history=element('div');
  let page=0;
  const draw=records=>{
    const move=async direction=>{
      const target=page+direction;
      const records=await api('/announcements?offset='+target*20);
      page=target;
      draw(records);
    };
    const previous=button('Previous',()=>move(-1));
    previous.disabled=page===0;
    const next=button('Next',()=>move(1));
    next.disabled=records.length<20;
    history.replaceChildren(table([['Title',item=>item.title],['Audience',item=>labels[item.audience]],['Published',item=>formatDate(item.created_at)],
      ['Status',item=>item.archived_at?'Archived':button('Archive announcement',change('/announcements/'+item.id,'PATCH',{archived:true},'Announcement archived.'))]],records),actions(previous,next));
  };
  draw(entries);
  return element('details',[element('summary','Manage library announcements'),publish,element('h2','Announcement history'),history],{className:'panel'});
}

async function reminderMonitor(){
  const records=await api('/notifications');
  return element('details',[element('summary','Reminder delivery status'),button('Generate reminders',async()=>{
    const result=await api('/notifications/runs','POST');
    await render();
    notice(result.created+' reminders created.');
  }),table([['Book',r=>r.title],['Reminder',r=>pill(r.kind)],['Due',r=>r.due_on],['Email',r=>pill(r.email_status)]],records)],{className:'panel'});
}

async function legacyNotifications() {
  const [reminders,activity]=await Promise.all([
    api('/notifications'),
    api('/notifications/activity').catch(error=>{
      if(error.status!==404)throw error;
      return null;
    })
  ]);
  const columns=[['Book',r=>r.title],['Reminder',r=>pill(r.kind)],['Due',r=>r.due_on],['Email',r=>pill(r.email_status)]];
  if(!isStaff())columns.push(['Read status',r=>r.read_at?'Read':button('Mark read',change('/notifications/'+r.id,'PATCH',{read:true},'Notification marked read.'))]);
  const liveInbox=element('a','Open the updated local preview',{href:'http://localhost:3002/#notifications'});
  const localPreview=['localhost','127.0.0.1'].includes(location.hostname);
  return [intro('Notifications',activity?'Activity and due-date reminders from this preview. Refresh this page for new activity.':'This preview only supports due-date reminders.'),
    localPreview?element('p',liveInbox):null,
    activity?box([element('h2','Recent activity'),activity.length?table([
      ['Notification',item=>notificationCopy(item,item.title)],['Details',item=>notificationCopy(item,item.message)],
      ['Received',item=>timestamp.format(new Date(item.created_at))],
      ['Status',item=>item.read_at?'Read':button('Mark read',change('/notifications/activity/'+item.id,'PATCH',{read:true},'Notification marked read.'))]
    ],activity):element('p','No activity notifications yet.')]):null,
    box(table(columns,reminders))];
}
async function categories() {
  const records=await api('/categories');
  const editorSlot=element('div');
  const makeForm=record=>form([field('Category name','name',record?.name??'',{maxLength:100})],record?'Save category':'Add category',
    data=>change('/categories'+(record?'/'+record.id:''),record?'PUT':'POST',data,'Category saved.')());
  return [intro('Categories','Organize books by subject.'),box([editorSlot,makeForm()]),box(table([
    ['Name',r=>r.name],['Actions',r=>actions(button('Edit',()=>{
      editorSlot.replaceChildren(makeForm(r));editorSlot.querySelector('input').focus();
    }),button('Delete',async()=>{
      if(await confirmAction('Delete category?','Remove '+r.name+' from the category list?','Delete'))await change('/categories/'+r.id,'DELETE',undefined,'Category deleted.')();
    },'secondary danger'))]],records))];
}
async function borrowers() {
  return [intro('Borrowers','Manage borrower account access.'),box(table([
    ['Name',r=>r.name],['Email',r=>r.email],['Status',r=>pill(r.enabled?'enabled':'disabled')],
    ['Loans',r=>button('View loans and fines',async()=>{
      const records=await api('/users/'+r.id+'/loans');
      openDialog(r.name+' · Loans and fines',loanTable(records));
    })],
    ['Action',r=>button(r.enabled?'Disable':'Enable',async()=>{
      if(!r.enabled||await confirmAction('Disable borrower?','Disable sign-in for '+r.name+'?','Disable'))await change('/users/'+r.id,'PATCH',{enabled:!r.enabled},'Account updated.')();
    })]],await api('/users')))];
}
async function reports() {
  const exportLink=element('a','Download CSV',{href:'/api/reports/circulation?format=csv',className:'button'});
  return [intro('Circulation report','Review active and historical loans or export the report as CSV.'),exportLink,box(loanTable(await api('/reports/circulation')))];
}
async function payments() {
  const [records,stats,loans,demoRecords,lostReports]=await Promise.all([
    api('/payments'),api('/dashboard'),isStaff()?Promise.resolve([]):api('/borrowing-transactions'),
    api('/payments/demo'),api('/lost-books')
  ]);
  const heading=isStaff()?'Payment management':'Fine payments';
  const gcash=isStaff()?null:button('Pay with GCash',startGcashCheckout);
  const cols=[['Reference',r=>r.reference],...(isStaff()?[['Borrower',r=>r.borrower]]:[]),
    ['Amount',r=>'₱'+(Number(r.amount_centavos)/100).toFixed(2)],['Status',r=>pill(r.status)],
    ['Created',r=>formatDate(r.created_at)],['Transaction',r=>r.provider_payment_id??'—'],
    ['Receipt',r=>r.status==='paid'?actions(
      element('a','View / print',{href:'/api/payments/'+r.id+'/receipt',target:'_blank',rel:'noopener'}),
      element('a','Download receipt',{href:'/api/payments/'+r.id+'/receipt?download=1',download:'libtrack-receipt.html'})):'—']];
  let recordsPanel;
  if(isStaff()){
    const status=filterSelect('Status',[['','All'],['pending','Pending'],['paid','Paid'],['failed','Failed'],['expired','Expired']]);
    const borrowerSearch=field('Borrower','borrower_search','',{type:'search',required:false});
    const from=field('From','from','',{type:'date',required:false}),to=field('To','to','',{type:'date',required:false});
    const results=element('div');
    const update=()=>{
      const filtered=records.filter(item=>(!status.input.value||item.status===status.input.value)
        &&item.borrower.toLowerCase().includes(borrowerSearch.querySelector('input').value.toLowerCase())
        &&(!from.querySelector('input').value||item.created_at.slice(0,10)>=from.querySelector('input').value)
        &&(!to.querySelector('input').value||item.created_at.slice(0,10)<=to.querySelector('input').value));
      results.replaceChildren(filtered.length?table(cols,filtered):element('p','No payment records match these filters.',{className:'empty-state'}));
    };
    for(const input of [status.input,borrowerSearch.querySelector('input'),from.querySelector('input'),to.querySelector('input')])input.addEventListener('input',update);
    const report=element('a','Download payment report',{href:'/api/reports/payments?format=csv',className:'button'});
    recordsPanel=box([element('h2',heading),element('div',[status.label,borrowerSearch,from,to],{className:'record-tools'}),report,results]);update();
  }else recordsPanel=recordBrowser(records,[['','All payments'],['pending','Pending'],['paid','Paid'],['failed','Failed'],['expired','Expired']],
    shown=>table(cols,shown),'No payment records match this status.');
  const filterBox=box([recordsPanel]);
  if(isStaff())return [intro(heading,'Review payment history and simulated GCash records. Simulated payments are not verified GCash transactions and do not represent money received.'),filterBox,simulatedPaymentsPanel(demoRecords)];
  const balances=loans.filter(loan=>BigInt(loan.unpaid_fine_centavos??loan.fine_centavos)>0n);
  const disclosure=element('details',[element('summary','About simulated GCash payments'),
    element('p','Confirming payment updates linked fines and approved replacement fees to Paid in LibTrack for this demonstration only. No GCash transaction is created, no money is transferred, and the result is not verified by GCash.')],{className:'simulation-disclosure'});
  return [intro(heading,'Review your library fines and payment history.'),
    box([element('h2','Outstanding fines · ₱'+(Number(stats.total_fine_centavos)/100).toFixed(2)),
      element('p','Amounts are assigned to your oldest unpaid fines.'),
      balances.length?table([['Book',item=>item.title],['Due',item=>formatDate(item.due_on)],['Fine remaining',item=>formatFine(item.unpaid_fine_centavos)]],balances):element('p','You have no unpaid fines.',{className:'empty-state'}),
      actions(gcash),disclosure]),studentLostBookFees(lostReports),filterBox,simulatedPaymentsPanel(demoRecords)];
}

function simulatedPaymentsPanel(records){
  const status=filterSelect('Status',[['','All Payments'],['successful','Successful'],['pending','Pending'],['failed','Failed'],['cancelled','Cancelled']]);
  const search=field('Student or reference','simulated_payment_search','',{type:'search',required:false,placeholder:'Name or reference'});
  const results=element('div');
  const update=()=>{
    const term=search.querySelector('input').value.trim().toLowerCase();
    const filtered=records.filter(payment=>(!status.input.value||payment.status===status.input.value)
      &&(payment.student_name.toLowerCase().includes(term)||payment.reference.toLowerCase().includes(term)));
    results.replaceChildren(filtered.length?table([
      ...(isStaff()?[['Student',payment=>payment.student_name]]:[]),['Reference',payment=>payment.reference],
      ['Amount',payment=>'₱'+(Number(payment.amount_centavos)/100).toFixed(2)],
      ['Method',payment=>payment.payment_method],['Payment date',payment=>formatDate(payment.paid_at??payment.created_at)],
      ['Status',payment=>element('span',payment.status==='successful'?'Paid · simulated':payment.status[0].toUpperCase()+payment.status.slice(1),{className:'pill '+(payment.status==='successful'?'paid':payment.status)})],
      ['Related fine / transaction',payment=>[
        ...payment.related_fines.map(fine=>fine.title),
        ...payment.related_lost_book_fees.map(fee=>'Lost Book Replacement Fee: '+fee.title)
      ].join(', ')||payment.description],
      ['Actions',payment=>actions(
        element('a','View payment',{href:'/gcash-checkout.html?id='+payment.id,target:'_blank',rel:'noopener',className:'button secondary'}),
        payment.status==='successful'?element('a','Download receipt',{
          href:'/api/payments/demo/'+payment.id+'/receipt?download=1',download:'libtrack-gcash-receipt.html',className:'button secondary'
        }):null
      )]
    ],filtered):element('p','No simulated GCash payments match these filters.',{className:'empty-state'}));
  };
  status.input.addEventListener('change',update);
  search.querySelector('input').addEventListener('input',update);
  update();
  return box([element('div',[element('div',[element('h2','Simulated GCash payment history'),element('p','These records are not verified by GCash and do not represent money received.',{className:'muted'})]),status.label,search],{className:'record-tools'}),
    results]);
}
async function policy() {
  const record=await api('/policy');
  const fineEnabled=filterSelect('Late fines',[['yes','Enabled'],['no','Disabled']]);
  fineEnabled.input.name='fine_enabled';
  fineEnabled.input.value=record.fine_enabled?'yes':'no';
  return [intro('Loan policy','Changes apply when a librarian issues a book.'),
    box([element('p',finePolicyText(record)),
      form([field('Loan length in days','loan_days',record.loan_days,{type:'number',min:1,max:90}),
        field('Maximum active loans','max_loans',record.max_loans,{type:'number',min:1,max:20}),
        fineEnabled.label,
        field('Daily late fine (PHP)','fine_pesos',String(record.daily_fine_centavos/100),
          {inputMode:'decimal',pattern:'[0-9]+(\\.[0-9]{1,2})?',maxLength:8})
      ],'Save policy',async data=>{
        const [whole,fraction='']=data.fine_pesos.split('.');
        const rate=Number(whole)*100+Number(fraction.padEnd(2,'0'));
        if(!Number.isSafeInteger(rate)||rate<0||rate>1000000)throw new Error('Enter a daily fine from ₱0.00 to ₱10,000.00.');
        const enabled=data.fine_enabled==='yes';
        if((enabled!==record.fine_enabled||rate!==record.daily_fine_centavos)&&
          !await confirmAction('Update fine policy?',finePolicyText({fine_enabled:enabled,daily_fine_centavos:rate})+' Existing loan rates stay the same.','Save policy'))return;
        await change('/policy','PUT',{loan_days:Number(data.loan_days),max_loans:Number(data.max_loans),
          fine_enabled:enabled,daily_fine_centavos:rate},'Policy saved.')();
      })])];
}
async function profile() {
  const nameForm=form([field('Full name','name',user.name,{maxLength:100,autocomplete:'name'})],'Save name',async data=>{
    user=await api('/users/me','PUT',data);
    await render();
    notice('Name saved.');
  });
  const emailError=element('p','',{className:'form-error',hidden:true,role:'alert'});
  const emailForm=form([
    field('Email','email',user.email,{type:'email',autocomplete:'email',maxLength:254}),
    passwordField('Current password','current_password','email-current-password',{autocomplete:'current-password'}),
    emailError
  ],'Save email',async data=>{
    user=await api('/users/me','PUT',data);
    await render();
    notice('Email saved. Use this address the next time you sign in.');
  });
  const updateRequired='This LibTrack server needs to be restarted with the latest version before you can change your password.';
  let passwordOptions;
  try{
    await api('/users/me/password');
    const passwordError=element('p','',{className:'form-error',hidden:true,role:'alert'});
    const passwordForm=form([
      passwordField('Current password','current_password','profile-current-password',{autocomplete:'current-password'}),
      passwordField('New password','new_password','profile-new-password',{autocomplete:'new-password',minLength:12}),
      passwordField('Confirm new password','confirmation','profile-confirm-password',{autocomplete:'new-password',minLength:12}),
      passwordError
    ],'Change password',async (data,node)=>{
      if(data.new_password!==data.confirmation)throw new Error('The new passwords do not match.');
      try{
        await api('/users/me/password','PUT',{current_password:data.current_password,new_password:data.new_password});
      }catch(error){
        if(error.status===404)throw new Error(updateRequired);
        throw error;
      }
      node.reset();
      node.querySelectorAll('button[aria-pressed="true"]').forEach(toggle=>toggle.click());
      notice('Password changed. Use your new password the next time you sign in.');
    });
    passwordForm.classList.add('password-settings');
    passwordOptions=[element('p','Use 12 to 128 characters. Changing your password signs you out on other devices.'),passwordForm];
  }catch(error){
    if(error.status!==404)throw error;
    passwordOptions=element('p',updateRequired,{className:'muted'});
  }
  return [intro('Profile','Manage your display name, sign-in email, and password.'),
    box([element('h2','Display name'),nameForm]),
    box([element('h2','Sign-in email'),element('p','Enter your current password to change your email. An email change signs you out on other devices.'),emailForm]),
    box([element('h2','Password'),passwordOptions])];
}
const views={dashboard,catalog,requests,calendar:calendarPage,loans,payments,notifications,profile};
const staffViews={categories,borrowers,reports,policy};
async function render() {
  const version=++pageVersion;
  if(!user)return authScreen();
  const available={...views,...(isStaff()?staffViews:{})};
  const target=location.hash.slice(1).split('?')[0];
  const page=Object.hasOwn(available,target)?target:'dashboard';
  navigation(page);
  main.setAttribute('aria-busy','true');
  main.replaceChildren(element('div',[element('p','Loading…',{className:'loading-text'}),
    ...Array.from({length:page==='catalog'?8:4},()=>element('span','',{className:'skeleton',ariaHidden:'true'}))
  ],{className:'loading-grid '+page}));
  try{
    const content=await available[page]();
    if(version===pageVersion){
      main.replaceChildren(...content.filter(item=>item!=null));
      if(page==='catalog'&&location.hash.includes('?book=')){
        main.querySelector('.book-title')?.focus();
      }
    }
  }catch(error){
    if(version===pageVersion)main.replaceChildren(intro('Workspace unavailable',error.message),button('Retry',()=>render()));
  }finally{
    if(version===pageVersion)main.removeAttribute('aria-busy');
  }
}
window.addEventListener('hashchange',()=>{
  feedback.replaceChildren();
  closeInboxMenu();
  void render().then(()=>{if(!main.contains(document.activeElement))main.focus();});
});
try{user=await api('/users/me');}catch{}
await render();
setInterval(()=>{if(stream?.readyState!==1)void refreshUnread();},15000);
setInterval(()=>{if(legacyInbox)void refreshUnread();},3000);
document.addEventListener('visibilitychange',()=>void refreshUnread());
