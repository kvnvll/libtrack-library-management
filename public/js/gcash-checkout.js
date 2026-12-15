const root=document.querySelector('#payment-content');
const id=new URLSearchParams(location.search).get('id');
const currency=new Intl.NumberFormat('en-PH',{style:'currency',currency:'PHP'});
const dateTime=new Intl.DateTimeFormat('en-PH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Manila'});
const paymentWindowMs=10*60*1000;
let countdownTimer;

function node(tag,text='',props={}){
  const item=document.createElement(tag);
  for(const [key,value] of Object.entries(props)){
    if(key.startsWith('aria-')||key.startsWith('data-'))item.setAttribute(key,String(value));
    else item[key]=value;
  }
  if(Array.isArray(text))item.append(...text.filter(child=>child!==null&&child!==undefined).map(child=>child instanceof Node?child:document.createTextNode(String(child))));
  else if(text instanceof Node)item.append(text);
  else if(text!==null&&text!==undefined)item.textContent=String(text);
  return item;
}
function button(label,handler,kind='secondary-button'){
  const item=node('button',label,{type:'button',className:kind});
  item.addEventListener('click',handler);
  return item;
}
function actionLink(label,href,kind='secondary-button',download=''){
  return node('a',label,{href,className:kind,...(download?{download}:{})});
}
function row(label,value){
  return node('div',[node('dt',label),node('dd',value)],{className:'detail-row'});
}
function amount(value){return currency.format(Number(value)/100);}
async function api(path,method='GET',body){
  const options={method,credentials:'same-origin',headers:method==='GET'?{}:{'Content-Type':'application/json'}};
  if(method!=='GET')options.body=JSON.stringify(body??{});
  const response=await fetch('/api'+path,options);
  if(response.status===204)return;
  const result=response.headers.get('content-type')?.includes('application/json')?await response.json():null;
  if(!response.ok)throw new Error(result?.error??'Could not load this GCash payment.');
  return result;
}
function delay(milliseconds){return new Promise(resolve=>setTimeout(resolve,milliseconds));}
function stopCountdown(){if(countdownTimer)clearInterval(countdownTimer);countdownTimer=undefined;}
function showError(message){
  stopCountdown();
  root.replaceChildren(node('section',[node('h2','Payment unavailable'),node('p',message),
    actionLink('Back to LibTrack','/#payments','primary-button')],{className:'error-card'}));
}
function statusPill(status){
  const label={pending:'Payment Pending',successful:'Payment Successful',failed:'Payment Failed',cancelled:'Payment Cancelled'}[status]??status;
  return node('span',label,{className:'payment-state '+status});
}
function detailList(payment){
  const reference=node('span',[node('span',payment.reference),button('Copy',async event=>{
    try{
      await navigator.clipboard.writeText(payment.reference);
      event.currentTarget.textContent='Copied';
    }catch{
      event.currentTarget.textContent='Select reference to copy';
    }
  },'copy-button')],{className:'reference-value'});
  const details=node('dl');
  details.append(
    row('Student',payment.student_name),
    row('Description',payment.description),
    row('Reference',reference),
    row('Payment method',payment.payment_method),
    row('Created',dateTime.format(new Date(payment.created_at))),
    row('Attempt',String(payment.attempt_count))
  );
  return details;
}
function fineSummary(payment){
  const section=node('section',[],{className:'related-fines'});
  const fines=payment.related_fines??[];
  const fees=payment.related_lost_book_fees??[];
  if(fines.length){
    section.append(node('h2','Related fines'),node('ul',fines.map(fine=>node('li',fine.title+' · '+amount(fine.amount_centavos)))));
  }
  if(fees.length){
    section.append(node('h2','Lost Book Replacement Fee'),node('ul',fees.map(fee=>node('li',fee.title+' · '+amount(fee.amount_centavos)))));
  }
  if(!fines.length&&!fees.length){
    section.append(node('h2','Related fee'),node('p','Sample fee only; no library fine is associated with this payment.'));
  }
  return section;
}
function notice(){
  return node('aside',[node('span','i',{className:'notice-icon','aria-hidden':'true'}),
    node('div',[node('strong','Simulated payment'),
      node('span','No GCash transaction is created or money transferred. This result is not verified by GCash.')])],
  {className:'simulation-notice'});
}
function renderPending(payment,allowActions){
  stopCountdown();
  const details=node('section',[
    node('p','Payment details',{className:'section-label'}),
    node('p',amount(payment.amount_centavos),{className:'amount'}),
    statusPill(payment.status),node('p','',{className:'countdown','aria-live':'polite'}),detailList(payment),fineSummary(payment)
  ],{className:'payment-card payment-details'});
  const timer=details.querySelector('.countdown');
  const image=node('img','',{src:'/api/payments/demo/'+payment.id+'/qr',alt:'Unique LibTrack reference QR code for '+payment.reference,width:360,height:360});
  const qr=node('section',[
    node('h2','Payment QR code'),
    node('p','A unique reference code is generated for this payment.'),
    node('div',image,{className:'qr-image-wrap'}),
    node('div',[
      actionLink('Download QR code','/api/payments/demo/'+payment.id+'/qr?download=1','secondary-button','libtrack-gcash-'+payment.reference+'.png'),
      button('Copy reference',async event=>{
        try{await navigator.clipboard.writeText(payment.reference);event.currentTarget.textContent='Reference copied';}
        catch{event.currentTarget.textContent='Copy unavailable';}
      })
    ],{className:'qr-actions'}),
    node('p','This QR contains a LibTrack reference only. It cannot initiate a GCash or wallet payment.',{className:'qr-instructions'})
  ],{className:'payment-card qr-card'});
  const grid=node('div',[details,qr],{className:'checkout-grid'});
  const content=[notice(),grid];
  if(allowActions){
    const confirm=button('Confirm Payment',()=>simulate(payment,'successful'),'primary-button');
    const failed=button('Simulate Failed Payment',()=>simulate(payment,'failed'),'secondary-button');
    const controls=node('section',[
      node('h2','Confirm your payment'),
      node('div',[confirm,button('Cancel Payment',()=>cancel(payment),'secondary-button')],{className:'actions'}),
      node('details',[node('summary','Other payment outcomes'),
        node('p','Use this option to present an unsuccessful simulated attempt.'),
        failed],{className:'simulation-outcomes'})
    ],{className:'payment-card payment-details payment-controls'});
    content.push(controls);
    const terms=node('details',[node('summary','How this payment works'),
      node('p','Confirming simulates a successful payment and marks linked fines and Lost Book Replacement Fees Paid in LibTrack for academic presentation only. It does not create a GCash transaction, transfer money, or represent a GCash-verified payment.')],
    {className:'simulation-disclosure'});
    content.push(terms);
    const startedAt=payment.attempt_count>1?payment.updated_at:payment.created_at;
    const expiresAt=new Date(startedAt).getTime()+paymentWindowMs;
    const updateCountdown=()=>{
      const secondsLeft=Math.max(0,Math.ceil((expiresAt-Date.now())/1000));
      timer.textContent=secondsLeft
        ?'Checkout expires in '+String(Math.floor(secondsLeft/60)).padStart(2,'0')+':'+String(secondsLeft%60).padStart(2,'0')
        :'Checkout expired. Cancel and start a new GCash payment.';
      timer.classList.toggle('expired',secondsLeft===0);
      confirm.disabled=secondsLeft===0;
      failed.disabled=secondsLeft===0;
      if(secondsLeft===0)stopCountdown();
    };
    updateCountdown();
    if(!confirm.disabled)countdownTimer=setInterval(updateCountdown,1000);
  }
  root.replaceChildren(...content);
}
function renderState(payment,status,allowActions=false){
  stopCountdown();
  const success=status==='successful';
  const failed=status==='failed';
  const cancelled=status==='cancelled';
  const card=node('section',[],{className:'payment-card state-card'});
  card.append(node('span',success?'✓':failed?'!':cancelled?'×':'…',
    {className:'state-icon '+(success?'success':failed?'failure':cancelled?'cancelled':'pending'),'aria-hidden':'true'}));
  if(success){
    card.append(node('p','GCASH PAYMENT CONFIRMATION',{className:'eyebrow'}),
      node('h2','Payment Successful'),
    node('p','This simulated payment records linked fines and replacement fees as Paid in LibTrack for academic presentation only. No GCash transaction was verified and no money was transferred.'));
    const receipt=node('div',[
      row('Amount',amount(payment.amount_centavos)),
      row('Student',payment.student_name),
      row('Transaction reference',payment.reference),
      row('Payment date and time',dateTime.format(new Date(payment.paid_at))),
      row('Payment method','GCash')
    ],{className:'receipt-summary'});
    card.append(receipt,node('div',[
      actionLink('Download Receipt','/api/payments/demo/'+payment.id+'/receipt?download=1','primary-button','libtrack-gcash-receipt.html'),
      actionLink('Return to Dashboard','/#dashboard')
    ],{className:'state-actions'}));
  }else if(failed){
    card.append(node('p','GCASH PAYMENT',{className:'eyebrow'}),node('h2','Payment Failed'),
      node('p','The simulated attempt failed. No GCash transaction was verified and your fine balance was not changed.'));
    if(allowActions&&payment.status==='failed'){
      card.append(node('div',[
        button('Retry Payment',()=>retry(payment),'primary-button'),
        button('Cancel Payment',()=>cancel(payment),'danger-button')
      ],{className:'state-actions'}));
    }
  }else{
    card.append(node('p','GCASH PAYMENT',{className:'eyebrow'}),
      node('h2',cancelled?'Payment Cancelled':'Payment Pending'),
      node('p',cancelled?'This simulated attempt was cancelled. No GCash transaction was verified and your fine balance was not changed.':
        'The simulated payment is waiting for confirmation. No money is being transferred.'));
    if(allowActions&&!cancelled)card.append(node('div',[
      button('Return to Pending Payment',()=>renderPending(payment,true),'primary-button'),
      button('Cancel Payment',()=>cancel(payment),'danger-button')
    ],{className:'state-actions'}));
  }
  root.replaceChildren(notice(),card);
}
function renderProcessing(outcome){
  stopCountdown();
  root.replaceChildren(notice(),node('section',[
    node('span','',{className:'processing-icon','aria-hidden':'true'}),
    node('h2',outcome==='successful'?'Processing payment…':'Processing payment result…'),
    node('p','Please wait while LibTrack records the simulated payment result.')
  ],{className:'payment-card state-card'}));
}
async function simulate(payment,outcome){
  renderProcessing(outcome);
  await delay(900);
  try{
    const result=await api('/payments/demo/'+payment.id+'/simulate','POST',{outcome});
    renderState(result,result.status,true);
  }catch(error){showError(error.message);}
}
async function retry(payment){
  stopCountdown();
  root.replaceChildren(node('section',[node('span','',{className:'processing-icon','aria-hidden':'true'}),
    node('h2','Preparing a new attempt…')],{className:'payment-card state-card'}));
  try{
    const result=await api('/payments/demo/'+payment.id+'/retry','POST',{});
    renderPending(result,true);
  }catch(error){showError(error.message);}
}
async function cancel(payment){
  try{
    const result=await api('/payments/demo/'+payment.id+'/cancel','POST',{});
    renderState(result,result.status,true);
  }catch(error){showError(error.message);}
}
async function start(){
  window.scrollTo(0,0);
  if(!/^[1-9]\d*$/.test(id??'')){showError('A valid payment reference is required.');return;}
  try{
    const [payment,currentUser]=await Promise.all([api('/payments/demo/'+id),api('/users/me')]);
    const canControl=currentUser.role==='borrower'&&currentUser.id===payment.borrower_id;
    if(payment.status==='pending'&&canControl)renderPending(payment,true);
    else renderState(payment,payment.status,canControl);
  }catch(error){showError(error.message);}
}
void start();
