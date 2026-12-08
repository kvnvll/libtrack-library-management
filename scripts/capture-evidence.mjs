import express from 'express';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { testDatabase } from '../support/database.js';
import { createApp } from '../src/app.js';
import { seedData } from '../src/db/seed-data.js';
import { reminderRunner } from '../src/services/notifications.js';

const database=await testDatabase();
const password='Local browser fixture 2026';
const origin='http://127.0.0.1:43912';
await seedData(database,password);
const app=express();
app.get('/defense-evidence',async(_req,res)=>{
  res.type('html').send(await readFile(new URL('../docs/presentation.html',import.meta.url),'utf8'));
});
app.get('/test-evidence',async(_req,res)=>{
  const output=await Promise.all(['test-results.txt','baseline-test-results.txt'].map(name=>readFile(new URL('../docs/'+name,import.meta.url),'utf8')));
  const escape=value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const summary=value=>value.split(/\r?\n/).filter(line=>/^(ok |not ok |# (tests|suites|pass|fail|cancelled|skipped|todo| duration_ms)|TAP version|1\.\.)/.test(line)).join('\n');
  res.send('<!doctype html><html lang="en"><meta charset="utf-8"><title>Local test runner output</title><body style="background:#112822;color:#def2e8;padding:16px"><h1>LibTrack · Local test runner output</h1><div style="display:grid;grid-template-columns:1fr 1fr;gap:24px"><section><h2>Engineered suite</h2><pre style="white-space:pre-wrap">'+escape(summary(output[0]))+'</pre></section><section><h2>Prototype comparison</h2><pre style="white-space:pre-wrap">'+escape(summary(output[1]))+'</pre></section></div></body></html>');
});
const runner=reminderRunner(database,{});
const timeoutIsbn='9780000000002';
const fetcher=async(url,options)=>{
  if(url.endsWith('ISBN:'+timeoutIsbn)){
    await new Promise(resolve=>setTimeout(resolve,300));
    throw new DOMException('Simulated timeout','TimeoutError');
  }
  return fetch(url,options);
};
app.use(createApp(database,runner,{origin,fetcher}));
const server=app.listen(43912,'127.0.0.1');
await once(server,'listening');
let socket;

try {
  if((await fetch(origin+'/ai-slop/index.html')).status!==404)throw new Error('Prototype source is served by the app.');
  let endpoint;
  for(let attempt=0;attempt<50;attempt++){
    try {endpoint=(await (await fetch('http://127.0.0.1:43911/json/list')).json()).find(tab=>tab.type==='page')?.webSocketDebuggerUrl;}catch{}
    if(endpoint)break;
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  if(!endpoint)throw new Error('Chrome debugging endpoint unavailable.');
  socket=new WebSocket(endpoint);
  await once(socket,'open');
  let sequence=0;
  const pending=new Map();
  const runtimeErrors=[];
  const failedRequests=[];
  const networkFailures=new Map();
  socket.addEventListener('message',event=>{
    const data=JSON.parse(event.data);
    if(data.method==='Runtime.exceptionThrown')runtimeErrors.push(data.params.exceptionDetails.text);
    if(data.method==='Network.responseReceived' && data.params.response.status>=400){
      const {status,url}=data.params.response;
      const path=new URL(url).pathname;
      const key=status+' '+path;
      networkFailures.set(key,(networkFailures.get(key)??0)+1);
    }
    if(data.method==='Network.loadingFailed' && !data.params.canceled)failedRequests.push(data.params.errorText);
    const item=pending.get(data.id);
    if(!item)return;
    pending.delete(data.id);
    if(data.error)item.reject(new Error(data.error.message));
    else item.resolve(data.result);
  });
  const cdp=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++sequence;
    pending.set(id,{resolve,reject});
    socket.send(JSON.stringify({id,method,params}));
  });
  const evaluate=async expression=>{
    const result=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(result.exceptionDetails)throw new Error('Browser script failed: '+(result.exceptionDetails.exception?.description??result.exceptionDetails.text));
    return result.result.value;
  };
  async function waitFor(expression){
    for(let attempt=0;attempt<80;attempt++){
      try{if(await evaluate(expression))return;}catch{}
      await new Promise(resolve=>setTimeout(resolve,150));
    }
    throw new Error('Browser check timed out: '+expression);
  }
  async function navigate(path,ready){
    await cdp('Page.navigate',{url:origin+path});
    await waitFor(ready);
  }
  async function shot(name,width,height,ready){
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<500});
    if(ready)await waitFor(ready);
    const {data}=await cdp('Page.captureScreenshot',{format:'png',fromSurface:true});
    await writeFile(new URL('../docs/screenshots/'+name+'.png',import.meta.url),Buffer.from(data,'base64'));
  }
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  await cdp('Network.enable');
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`document.addEventListener('DOMContentLoaded',()=>{
    const confirmed=new WeakSet();
    new MutationObserver(()=>{
      for(const dialog of document.querySelectorAll('dialog[open]')){
        const action=dialog.querySelector('.actions button:last-child');
        if(!confirmed.has(dialog)&&['Archive','Cancel request','Record return','Delete','Disable','Submit request'].includes(action?.textContent)){
          confirmed.add(dialog);
          action.click();
        }
      }
    }).observe(document.body,{attributes:true,subtree:true,childList:true,attributeFilter:['open']});
  });`});
  await cdp('Emulation.setEmulatedMedia',{features:[
    {name:'prefers-color-scheme',value:'light'},{name:'prefers-reduced-motion',value:'reduce'}
  ]});
  await navigate('/',"document.querySelector('h1')?.textContent==='Welcome to LibTrack'");
  await waitFor('document.fonts.status==="loaded"');
  await shot('premium-login-desktop',1440,1000);
  await shot('premium-login-mobile',390,844);
  await cdp('Emulation.setDeviceMetricsOverride',{width:820,height:1024,deviceScaleFactor:1,mobile:false});
  await waitFor('document.documentElement.scrollWidth<=innerWidth');
  await evaluate("document.querySelector('.reveal').click()");
  await waitFor("document.querySelector('[name=password]').type==='text'");
  await evaluate("document.querySelector('.reveal').click()");
  await evaluate("document.querySelector('[name=email]').value='librarian01@libtrack.invalid';document.querySelector('[name=password]').value='incorrect fixture password';document.querySelector('main form').requestSubmit()");
  await waitFor("document.querySelector('.form-error').textContent.includes('Invalid sign-in details')");
  await evaluate(`document.querySelector('[name=email]').value='librarian01@libtrack.invalid';document.querySelector('[name=password]').value=${JSON.stringify(password)};document.querySelector('main form').requestSubmit()`);
  await waitFor("document.querySelector('main h1')?.textContent==='Circulation overview' && document.querySelectorAll('.metric').length===6");
  await shot('premium-dashboard-desktop',1440,1000);
  await shot('premium-dashboard-mobile',390,844);
  if(!await evaluate('document.documentElement.scrollWidth===innerWidth'))throw new Error('Dashboard overflows mobile viewport.');
  await cdp('Emulation.setDeviceMetricsOverride',{width:820,height:1024,deviceScaleFactor:1,mobile:false});
  if(!await evaluate('document.documentElement.scrollWidth<=innerWidth'))throw new Error('Dashboard overflows tablet viewport.');
  await evaluate("location.hash='requests'");
  await waitFor("document.querySelector('main h1')?.textContent==='Borrowing requests' && document.querySelectorAll('tbody tr').length===15");
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  function click(label,scope='button') {
    return evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(scope)})).find(node=>node.textContent.trim()===${JSON.stringify(label)}).click()`);
  }
  async function view(hash,title) {
    await evaluate('location.hash='+JSON.stringify(hash));
    await waitFor('document.querySelector("main h1")?.textContent==='+JSON.stringify(title));
  }
  async function checkWidths(){
    for(const [width,height] of [[360,800],[390,844],[768,1024],[1024,900],[1440,1000],[1920,1080]]){
      await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<500});
      await waitFor('document.documentElement.scrollWidth<=innerWidth');
    }
  }
  async function checkLayouts(routes){
    for(const [hash,title] of routes){
      await view(hash,title);
      await checkWidths();
    }
  }
  async function submit(fields,selector='main form') {
    await evaluate(`(() => {
      const form = document.querySelector(${JSON.stringify(selector)});
      for(const [key,value] of Object.entries(${JSON.stringify(fields)}))form.elements[key].value=value;
      form.requestSubmit();
    })()`);
  }
  await checkLayouts([
    ['dashboard','Circulation overview'],['catalog','Book catalog'],['requests','Borrowing requests'],
    ['loans','Loans and returns'],['notifications','Notifications'],['categories','Categories'],
    ['borrowers','Borrowers'],['reports','Circulation report'],['policy','Loan policy'],['profile','Profile']
  ]);
  await view('categories','Categories');
  await submit({name:'Browser QA category'});
  await waitFor("document.querySelector('tbody')?.textContent.includes('Browser QA category')");
  await evaluate("Array.from(document.querySelectorAll('tbody tr')).find(row=>row.textContent.includes('Browser QA category')).querySelector('button').click()");
  await submit({name:'Browser QA revised'},'main form');
  await waitFor("document.querySelector('tbody')?.textContent.includes('Browser QA revised')");
  socket.addEventListener('message',event=>{
    if(JSON.parse(event.data).method==='Page.javascriptDialogOpening')void cdp('Page.handleJavaScriptDialog',{accept:true});
  });
  await evaluate("Array.from(document.querySelectorAll('tbody tr')).find(row=>row.textContent.includes('Browser QA revised')).querySelectorAll('button')[1].click()");
  await waitFor("document.querySelector('#feedback').textContent.includes('Category deleted')");
  await view('requests','Borrowing requests');
  await evaluate("{const status=document.querySelector('.record-tools select');status.value='approved';status.dispatchEvent(new Event('change'));}");
  await click('Cancel request');
  await waitFor("document.querySelector('#feedback').textContent.includes('Request cancelled')");
  await shot('premium-cancellation',1440,1000);
  await view('catalog','Book catalog');
  await click('Add book');
  await evaluate(`document.querySelector('[name=isbn]').value=${JSON.stringify(timeoutIsbn)}`);
  await click('Look up ISBN');
  await waitFor("document.querySelector('#feedback').textContent.includes('Looking up ISBN')");
  await waitFor("document.querySelector('#feedback').textContent.includes('enter the book manually')");
  if(!await evaluate("document.querySelector('[name=title]').matches(':invalid')"))throw new Error('Required title validation missing.');
  await submit({title:'Browser manual entry',author:'Fixture Author',isbn:''});
  await waitFor("document.querySelector('#feedback').textContent.includes('Book added')");
  const manualCard="Array.from(document.querySelectorAll('.book')).find(book=>book.querySelector('h2').textContent==='Browser manual entry')";
  await evaluate(manualCard+".querySelectorAll('.actions button')[1].click()");
  await waitFor("document.querySelector('#feedback').textContent.includes('Book archived')");
  await click('Archived books (1)','summary');
  await click('Restore');
  await waitFor("document.querySelector('#feedback').textContent.includes('Book restored')");
  await evaluate(manualCard+".querySelector('.actions button').click()");
  await submit({author:'Revised Fixture Author'});
  await waitFor(manualCard+"?.textContent.includes('Revised Fixture Author')");
  await evaluate(manualCard+".querySelectorAll('.actions button')[1].click()");
  await waitFor("document.querySelector('#feedback').textContent.includes('Book archived')");
  await click('Sign out');
  await waitFor("document.querySelector('main h1')?.textContent==='Welcome to LibTrack'");
  await click('Register as a borrower');
  await waitFor("document.querySelector('#password-strength')");
  await checkWidths();
  await submit({name:'Browser duplicate',email:'student01@libtrack.invalid',password});
  await waitFor("document.querySelector('.form-error').textContent.includes('matching record')");
  await submit({name:'Browser QA Student',email:'browser-qa@demo.invalid',password});
  await waitFor("document.querySelector('#role').textContent==='Borrower workspace'");
  await view('catalog','Book catalog');
  await evaluate("const search=document.querySelector('[name=q]');search.value='ZZZ no matching book';search.dispatchEvent(new Event('input'))");
  await waitFor("document.querySelector('.cards .empty-state')?.textContent.includes('No books')");
  await click('Clear filters');
  await waitFor("document.querySelectorAll('.cards article').length===12");
  await click('Next');
  await waitFor("document.querySelector('.pagination').textContent.includes('Page 2 of 2')");
  await click('Previous');
  await waitFor("document.querySelector('.pagination').textContent.includes('Page 1 of 2')");
  await evaluate("const select=document.querySelector('.catalog-tools select');select.selectedIndex=1;select.dispatchEvent(new Event('change'))");
  await waitFor("document.querySelectorAll('.cards article').length===1");
  await click('Clear filters');
  await evaluate("{const title=document.querySelector('.book-title');title.focus();title.click();}");
  await waitFor("document.querySelector('.library-dialog[open] .book-detail')");
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await waitFor("!document.querySelector('dialog[open]')");
  await waitFor("document.activeElement.matches('.book-title')");
  await shot('premium-catalog-desktop',1440,1000);
  await click('Request book');
  await waitFor("document.querySelector('#feedback').textContent.includes('Borrowing request submitted')");
  await click('Request book');
  await waitFor("document.querySelector('#feedback').textContent.includes('already have an open request')");
  await view('requests','Borrowing requests');
  await waitFor("document.querySelectorAll('tbody tr').length===1");
  await shot('premium-request-desktop',1440,1000);
  await click('Sign out');
  await waitFor("document.querySelector('main h1')?.textContent==='Welcome to LibTrack'");
  await submit({email:'librarian01@libtrack.invalid',password});
  await waitFor("document.querySelector('main h1')?.textContent==='Circulation overview'");
  await view('requests','Borrowing requests');
  const studentButtons="Array.from(document.querySelectorAll('tbody tr')).find(row=>row.textContent.includes('Browser QA Student'))";
  await evaluate(studentButtons+".querySelector('button').click()");
  await waitFor(studentButtons+"?.textContent.includes('approved')");
  await evaluate(studentButtons+".querySelector('button').click()");
  await waitFor(studentButtons+"?.textContent.includes('issued')");
  await view('loans','Loans and returns');
  await evaluate("{const filter=document.querySelector('.record-tools select');filter.value='overdue';filter.dispatchEvent(new Event('change'))}");
  await waitFor("document.querySelectorAll('tbody .pill').length>0 && [...document.querySelectorAll('tbody .pill')].every(status=>status.textContent==='overdue')");
  await evaluate("{const filter=document.querySelector('.record-tools select');filter.value='';filter.dispatchEvent(new Event('change'))}");
  await evaluate(studentButtons+".querySelector('button').click()");
  await waitFor(studentButtons+"?.textContent.includes('returned')");
  await view('notifications','Notifications');
  await click('Generate reminders');
  await waitFor("document.querySelector('#feedback').textContent.includes('reminders created')");
  for(const [path,heading] of [['borrowers','Borrowers'],['reports','Circulation report'],['policy','Loan policy'],['profile','Profile']]){
    await evaluate('document.querySelector('+JSON.stringify('nav a[href="#'+path+'"]')+').click()');
    await waitFor('document.querySelector("main h1")?.textContent==='+JSON.stringify(heading));
    if(path==='borrowers'){
      const fixture="Array.from(document.querySelectorAll('tbody tr')).find(row=>row.textContent.includes('student03@libtrack.invalid'))";
      await evaluate(fixture+".querySelector('button').click()");
      await waitFor(fixture+"?.querySelector('button').textContent==='Enable'");
      await evaluate(fixture+".querySelector('button').click()");
      await waitFor(fixture+"?.querySelector('button').textContent==='Disable'");
    }
    if(path==='reports'){
      const csv=await evaluate("fetch(document.querySelector('main a.button').href).then(response=>response.text())");
      if(!csv.includes('borrower,title,status'))throw new Error('CSV download link failed.');
    }
    if(path==='policy'){
      await submit({loan_days:8,max_loans:4});
      await waitFor("document.querySelector('#feedback').textContent.includes('Policy saved')");
      await submit({loan_days:7,max_loans:3});
      await waitFor("document.querySelector('[name=loan_days]').value==='7' && document.querySelector('#feedback').textContent.includes('Policy saved')");
    }
    if(path==='profile'){
      await submit({name:'Browser QA Librarian'});
      await waitFor("document.querySelector('#account').textContent.includes('Browser QA Librarian')");
    }
  }
  await click('Sign out');
  await waitFor("document.querySelector('main h1')?.textContent==='Welcome to LibTrack'");
  await submit({email:'student02@libtrack.invalid',password});
  await waitFor("document.querySelector('main h1')?.textContent.startsWith('Welcome,')");
  await shot('premium-student-desktop',1440,1000);
  await shot('premium-student-mobile',390,844);
  const greeting=await evaluate("document.querySelector('main h1').textContent");
  await checkLayouts([
    ['dashboard',greeting],['catalog','Book catalog'],['requests','Borrowing requests'],
    ['loans','Loans and returns'],['notifications','Notifications'],['profile','Profile']
  ]);
  await view('dashboard',greeting);
  await click('Dark mode','#theme');
  await waitFor("document.documentElement.dataset.theme==='dark'");
  await shot('premium-student-dark',1440,1000);
  await click('Light mode','#theme');
  await view('notifications','Notifications');
  await waitFor("document.querySelector('tbody')?.textContent.includes('overdue')");
  await click('Mark read');
  await waitFor("document.querySelector('#feedback').textContent.includes('marked read')");
  await navigate('/test-evidence',"document.title==='Local test runner output' && document.readyState==='complete'");
  await shot('final-audit-tests',1440,1000);
  await navigate('/architecture',"document.querySelector('h1')?.textContent==='System architecture' && document.readyState==='complete'");
  await checkWidths();
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  if(!await evaluate("document.activeElement.matches('.toolbar a')"))throw new Error('Architecture keyboard navigation did not focus a link.');
  const contrast=`(() => {
    const luminance=color=>{
      const values=color.match(/\\d+/g).slice(0,3).map(Number).map(value=>value/255)
        .map(value=>value<=0.04045?value/12.92:((value+0.055)/1.055)**2.4);
      return 0.2126*values[0]+0.7152*values[1]+0.0722*values[2];
    };
    return Array.from(document.querySelectorAll('.architecture-status .pill')).map(node=>{
      const style=getComputedStyle(node);
      const pair=[luminance(style.color),luminance(style.backgroundColor)].sort((a,b)=>b-a);
      return (pair[0]+0.05)/(pair[1]+0.05);
    });
  })()`;
  if((await evaluate(contrast)).some(ratio=>ratio<4.5))throw new Error('Architecture light badge contrast below 4.5:1.');
  await shot('architecture-light',1440,1000);
  await evaluate("if(document.querySelector('#theme').textContent==='Dark mode')document.querySelector('#theme').click()");
  if(!await evaluate("document.documentElement.dataset.theme==='dark'"))throw new Error('Dark theme did not activate.');
  if((await evaluate(contrast)).some(ratio=>ratio<4.5))throw new Error('Architecture dark badge contrast below 4.5:1.');
  await shot('architecture-dark-mobile',390,844);
  if(!await evaluate('document.documentElement.scrollWidth===innerWidth'))throw new Error('Architecture overflows mobile viewport.');
  await navigate('/compare',"document.querySelector('h1')?.textContent==='Prototype and engineered version'");
  await waitFor("Array.from(document.images).every(image=>image.complete && image.naturalWidth>0)");
  await checkWidths();
  await navigate('/defense-evidence',"document.title==='LibTrack · ELEC3 defense'");
  await waitFor("Array.from(document.images).every(image=>image.complete && image.naturalWidth>0)");
  await click('Next','#next');
  await waitFor("document.querySelector('.slide:not([hidden]) h2')?.textContent==='Circulation workflow'");
  console.log('Verified cancellation, timeout fallback, book edit/archive/restore, catalog filters, registration, approval, issuance, return, categories, notifications, borrower access, CSV, policy and profile. Checked architecture keyboard focus, contrast, themes and mobile layout.');
  if(process.argv.includes('--live-lookup')){
    await navigate('/',"document.querySelector('main h1')?.textContent.startsWith('Welcome,')");
    await click('Sign out');
    await waitFor("document.querySelector('main h1')?.textContent==='Welcome to LibTrack'");
    await submit({email:'librarian01@libtrack.invalid',password});
    await waitFor("document.querySelector('main h1')?.textContent==='Circulation overview'");
    await view('catalog','Book catalog');
    await click('Add book');
    let imported=false;
    for(const isbn of ['9780451524935','9780141439518','9780439064873']){
      await evaluate(`{document.querySelector('[name=isbn]').value=${JSON.stringify(isbn)};document.querySelector('[name=title]').value='';document.querySelector('[name=cover_id]').value='';}`);
      await click('Look up ISBN');
      await waitFor("document.querySelector('#feedback').textContent.includes('Metadata loaded') || document.querySelector('#feedback .error')");
      if(await evaluate("document.querySelector('[name=title]').value && Number(document.querySelector('[name=cover_id]').value)>0")){
        imported=true;
        break;
      }
      console.log('Live ISBN '+isbn+': '+await evaluate("document.querySelector('#feedback').textContent"));
    }
    let title;
    if(imported){
      title=await evaluate("document.querySelector('[name=title]').value");
      await shot('premium-open-library-import',1440,1000);
      await evaluate("document.querySelector('main form').requestSubmit()");
      await waitFor("document.querySelector('#feedback').textContent.includes('Book added')");
    }else{
      // The earlier live evidence records this edition and cover ID.
      title='1984';
      await database.query("INSERT INTO books(category_id,title,author,total,available,isbn,publisher,cover_id) VALUES(1,$1,'George Orwell',1,1,'9780451524935','New American Library, 1961',15286255)",[title]);
      await click('Cancel');
      await waitFor("document.querySelector('.cards .book')");
      console.log('Live metadata unavailable; using the previously verified edition in the isolated browser fixture to test its live cover.');
    }
    await evaluate(`{const input=document.querySelector('[name=q]');input.value=${JSON.stringify(title)};input.dispatchEvent(new Event('input'));}`);
    await waitFor("Array.from(document.querySelectorAll('.book img')).some(img=>img.complete&&img.naturalWidth>0)");
    await shot('premium-open-library-cover',1440,1000);
    console.log('Verified live Open Library '+(imported?'import and cover':'cover')+' through LibTrack: '+title);
  }
  if(!process.argv.includes('--live-lookup')){
    await navigate('/',"document.querySelector('main h1')?.textContent.startsWith('Welcome,')");
  }
  await database.query("UPDATE sessions SET expires_at=now()-interval '1 second'");
  await evaluate("location.hash='requests'");
  await waitFor("document.querySelector('main h1')?.textContent==='Welcome to LibTrack' && document.querySelector('#feedback').textContent.includes('session ended')");
  console.log('Expired-session browser recovery verified.');
  console.log('Browser HTTP negative responses:',JSON.stringify(Object.fromEntries(networkFailures)));
  console.log('Browser uncaught exceptions:',JSON.stringify(runtimeErrors));
  console.log('Browser uncancelled network failures:',JSON.stringify(failedRequests));
  if(runtimeErrors.length||failedRequests.length)throw new Error('Unexpected browser errors.');
  for(const key of networkFailures.keys()){
    if(!/^(401 \/api\/(?:users\/me|auth\/login|borrowing-requests)|409 \/api\/(?:auth\/register|borrowing-requests)|503 \/api\/external\/books\/\d+)$/.test(key)){
      throw new Error('Unexpected HTTP error: '+key);
    }
  }
}finally{
  socket?.close();
  await new Promise(resolve=>server.close(resolve));
  await database.close();
}
