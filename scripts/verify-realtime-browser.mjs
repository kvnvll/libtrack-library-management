import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createApp } from '../src/app.js';
import { seedData } from '../src/db/seed-data.js';
import { reminderRunner } from '../src/services/notifications.js';
import { today } from '../src/services/circulation.js';
import { testDatabase } from '../support/database.js';

const origin='http://127.0.0.1:43912';
const password='Local notifications fixture 2026';
const db=await testDatabase();
await seedData(db,password);
const run=reminderRunner(db,{});
const app=createApp(db,run,{origin});
const server=app.listen(43912,'127.0.0.1');
await once(server,'listening');
let browser;
let sequence=0;
const pending=new Map();
function command(method,params={},sessionId){
  return new Promise((resolve,reject)=>{
    const id=++sequence;
    pending.set(id,{resolve,reject});
    browser.send(JSON.stringify({id,method,params,sessionId}));
  });
}

try {
  let endpoint;
  for(let attempt=0;attempt<50&&!endpoint;attempt++){
    try{endpoint=(await (await fetch('http://127.0.0.1:43911/json/version')).json()).webSocketDebuggerUrl;}catch{}
    if(!endpoint)await new Promise(resolve=>setTimeout(resolve,200));
  }
  if(!endpoint)throw new Error('Chrome debugging endpoint unavailable.');
  browser=new WebSocket(endpoint);
  await once(browser,'open');
  browser.addEventListener('message',event=>{
    const response=JSON.parse(event.data);
    const request=pending.get(response.id);
    if(!request)return;
    pending.delete(response.id);
    if(response.error)request.reject(new Error(response.error.message));
    else request.resolve(response.result);
  });
  async function page(email){
    const {browserContextId}=await command('Target.createBrowserContext');
    const {targetId}=await command('Target.createTarget',{url:'about:blank',browserContextId});
    const {sessionId}=await command('Target.attachToTarget',{targetId,flatten:true});
    const send=(method,params)=>command(method,params,sessionId);
    const evaluate=async expression=>{
      const response=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
      if(response.exceptionDetails)throw new Error(response.exceptionDetails.exception?.description??response.exceptionDetails.text);
      return response.result.value;
    };
    const wait=async expression=>{
      for(let attempt=0;attempt<100;attempt++){
        if(await evaluate(expression))return;
        await new Promise(resolve=>setTimeout(resolve,150));
      }
      throw new Error(email+' timed out: '+expression);
    };
    const click=(label,selector='button')=>evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(node=>node.textContent.trim()===${JSON.stringify(label)}).click()`);
    const view=async(path,title)=>{
      await evaluate('location.hash='+JSON.stringify(path));
      await wait('document.querySelector("main h1")?.textContent?.includes('+JSON.stringify(title)+')');
    };
    const toast=title=>wait(`[...document.querySelectorAll('.notification-toast h3')].some(node=>node.textContent===${JSON.stringify(title)})`);
    const shot=async name=>{
      const {data}=await send('Page.captureScreenshot',{format:'png',fromSurface:true});
      await writeFile(new URL('../docs/screenshots/'+name+'.png',import.meta.url),Buffer.from(data,'base64'));
    };
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
    await send('Page.navigate',{url:origin});
    await wait("document.querySelector('[name=password]')");
    await evaluate(`document.querySelector('[name=email]').value=${JSON.stringify(email)};document.querySelector('[name=password]').value=${JSON.stringify(password)};document.querySelector('main form').requestSubmit()`);
    await wait("document.querySelector('#role').textContent.includes('workspace') && !document.querySelector('#shell.signed-out') && document.querySelector('.metric')");
    return {send,evaluate,wait,click,view,toast,shot};
  }

  const student=await page('student01@libtrack.invalid');
  const staff=await page('librarian01@libtrack.invalid');
  await staff.view('notifications','Notifications');
  await staff.wait("document.querySelector('.activity-inbox') || document.querySelector('.empty-state')");
  await student.view('catalog','Book catalog');
  await student.wait("document.querySelector('.book')");
  const title=await student.evaluate("document.querySelector('.book h2').textContent");
  await student.click('Request book','main .book button');
  await student.click('Submit request','dialog button');
  await staff.toast('New borrowing request');
  await staff.shot('realtime-librarian-toast');

  await staff.view('requests','Borrowing requests');
  const requestRow=`label=>[...document.querySelectorAll('tbody tr')].find(row=>row.cells[0].textContent===${JSON.stringify(title)} && row.cells[1].textContent.includes('Jamie Reyes') && [...row.querySelectorAll('button')].some(button=>button.textContent===label))`;
  async function requestAction(label){
    const match=`(${requestRow})(${JSON.stringify(label)})`;
    await staff.wait(match);
    await staff.evaluate(`[...${match}.querySelectorAll('button')].find(button=>button.textContent===${JSON.stringify(label)}).click()`);
  }
  await requestAction('Approve');
  await student.toast('Request approved');
  await student.shot('realtime-student-approval');
  await requestAction('Issue');
  await student.toast('Book issued');
  await staff.view('loans','Loans and returns');
  await requestAction('Record return');
  await staff.click('Record return','dialog button');
  await student.toast('Return recorded');

  await staff.view('catalog','Book catalog');
  await staff.click('Add book','main button');
  await staff.evaluate("document.querySelector('[name=title]').value='Real-time browser fixture';document.querySelector('[name=author]').value='Demo Author';document.querySelector('main form').requestSubmit()");
  await student.toast('New in the catalog');
  async function submitAgain(){
    await student.click('Request book','main .book button');
    await student.click('Submit request','dialog button');
    await student.toast('Request submitted');
    await staff.view('dashboard','Circulation overview');
    await staff.view('requests','Borrowing requests');
  }
  await submitAgain();
  await requestAction('Reject');
  await staff.evaluate("document.querySelector('dialog form').requestSubmit()");
  await student.toast('Request rejected');
  await submitAgain();
  await requestAction('Approve');
  await requestAction('Issue');
  await db.query(`UPDATE borrowing_transactions SET due_on=${today}-1,issued_on=${today}-7
    WHERE id=(SELECT max(l.id) FROM borrowing_transactions l JOIN borrowing_requests r ON r.id=l.request_id
      WHERE l.returned_on IS NULL AND r.borrower_id=(SELECT id FROM users WHERE email='student01@libtrack.invalid'))`);
  await run();
  await student.toast('Book overdue');
  await student.send('Network.enable',{});
  const network=offline=>student.send('Network.emulateNetworkConditions',{offline,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  await network(true);
  await student.send('Page.reload',{});
  const published=await staff.evaluate(`fetch('/api/announcements',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({title:'Browser reconnect fixture',message:'Saved while the borrower was offline.',audience:'borrower'})}).then(response=>response.status)`);
  if(published!==201)throw new Error('Could not publish the reconnect fixture.');
  await network(false);
  await student.send('Page.navigate',{url:origin+'/#notifications'});
  await student.wait("document.querySelector('.activity-inbox')?.textContent.includes('Browser reconnect fixture')");
  await student.view('notifications','Notifications');
  await student.wait("document.querySelector('.activity-inbox')?.textContent.includes('Request approved')");
  await student.wait("!document.querySelector('.unread-count').hidden");
  await student.send('Page.reload',{});
  await student.wait("document.querySelector('.activity-inbox')?.textContent.includes('Request approved')");
  await staff.send('Page.reload',{});
  await staff.wait("document.querySelector('main h1')?.textContent==='Borrowing requests'");
  await student.evaluate("if(document.querySelector('#theme').textContent==='Dark mode') document.querySelector('#theme').click()");
  await student.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await student.wait("(document.documentElement.dataset.theme==='dark'||(!document.documentElement.dataset.theme&&matchMedia('(prefers-color-scheme: dark)').matches)) && document.documentElement.scrollWidth<=innerWidth");
  await student.shot('realtime-inbox-mobile-dark');
  await student.evaluate("document.querySelector('#theme').click()");
  await student.wait("document.documentElement.dataset.theme==='light' && document.documentElement.scrollWidth<=innerWidth");
  console.log('Chrome: separate borrower and librarian sessions, live request/approval/rejection/issue/return/new-book/overdue toasts, unread count, persistence after reload, offline recovery on reopen, and mobile dark and light inbox verified.');
} finally {
  if(browser?.readyState===WebSocket.OPEN)browser.close();
  app.locals.closeNotificationStreams();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await db.close();
}
