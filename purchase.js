'use strict';
const $=s=>document.querySelector(s);let purchase=null;
const q=new URLSearchParams(location.search),hash=new URLSearchParams(location.hash.slice(1));
if(q.has('order')&&q.has('session_id')&&hash.has('receipt')){purchase={order:q.get('order'),session:q.get('session_id'),receipt:hash.get('receipt')};history.replaceState(null,'',location.pathname);try{sessionStorage.setItem('wws_receipt',JSON.stringify(purchase))}catch{}}
else{try{purchase=JSON.parse(sessionStorage.getItem('wws_receipt')||'null')}catch{}}
async function call(item){const r=await fetch('/api/commerce?action=receipt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...purchase,...(item?{item}:{})}),cache:'no-store'});const d=await r.json();if(!r.ok)throw Error(d.error||'Unable to verify your purchase.');return d}
async function verify(){const status=$('#receiptStatus'),retry=$('#retry'),downloads=$('#downloads');retry.disabled=true;$('#download-note').hidden=true;downloads.replaceChildren();if(!purchase){$('#receiptTitle').textContent='Purchase reference unavailable.';status.textContent='Open My Purchases below and sign in with your checkout email.';retry.hidden=true;return}try{const d=await call();if(d.status!=='paid'){$('#receiptTitle').textContent='Payment is processing.';status.textContent='Your payment has not yet been confirmed. Check again shortly.';retry.hidden=false;return}$('#receiptTitle').textContent=d.mode==='test'?'Test purchase confirmed.':'Payment confirmed.';status.textContent=(d.mode==='test'?'No real money was charged. ':'')+'Your one-time purchase of $'+(d.amount/100).toFixed(2)+' is ready. '+(d.items.some(item=>item.kind==='course')?'Select Open My Purchases and enter your checkout email. Open the newest email link within 15 minutes on this device in the same browser.':'Download your files below.');$('#download-note').hidden=!d.items.some(item=>item.kind!=='course');retry.hidden=true;try{localStorage.removeItem('wws-managed-bag')}catch{}
const dollars = cents => '$'+(cents/100).toFixed(2);
if(d.refunded)status.textContent=(d.mode==='test'?'Test order. ':'')+'Original payment '+dollars(d.amount)+'. Refunded '+dollars(d.refunded)+'. Net paid '+dollars(d.amount-d.refunded)+'.';
if(Number.isInteger(d.tax)){
 const summary=document.createElement('span');
 summary.style.display='block';
 summary.textContent='Subtotal '+dollars(d.subtotal)+' / Sales tax '+dollars(d.tax)+' / Total '+dollars(d.amount);
 status.append(summary);
}
for(const item of d.items){
if(item.refunded){const p=document.createElement('p');p.textContent=item.title+' (refunded)';downloads.append(p);continue}
if(item.kind==='course'){const link=document.createElement('a');link.href='/learn';link.className='btn dark';link.textContent='Open My Purchases';downloads.append(link);continue}const b=document.createElement('button');b.className='btn dark';b.type='button';b.style.cssText='display:block;width:100%;margin:12px 0';b.textContent='Download '+item.title;b.onclick=async()=>{b.disabled=true;try{const d=await call(item.id);if(!/^https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/sign\/wws-private\//.test(d.url||''))throw Error('Invalid download link.');location.assign(d.url)}catch(e){status.textContent=e.message}finally{b.disabled=false}};downloads.append(b)}}catch(e){$('#receiptTitle').textContent='Unable to verify payment.';status.textContent=e.message;retry.hidden=false}finally{retry.disabled=false}}
$('#retry').onclick=verify;verify();
