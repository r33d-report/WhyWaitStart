import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const env = () => process.env;
const noStore = {'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};
const response = (data,status=200) => Response.json(data,{status,headers:noStore});
const fail = (status,message) => {throw Object.assign(new Error(message),{status})};
const sha = v => createHash('sha256').update(v).digest('hex');
const equal = (a,b) => typeof a==='string'&&typeof b==='string'&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function config(){
 const e=env(),mode=e.WWS_COMMERCE_MODE, stripe=(mode==='live'?e.STRIPE_LIVE_SECRET_KEY:e.STRIPE_SECRET_KEY)||'',webhook=mode==='live'?e.STRIPE_LIVE_WEBHOOK_SECRET:e.STRIPE_WEBHOOK_SECRET,key=e.SUPABASE_SERVER_KEY||'',base=(e.SUPABASE_URL||'').replace(/\/$/,'');
 const site=(e.WWS_SITE_URL||'').replace(/\/$/,'');
 if(!['test','live'].includes(mode)||!new RegExp('^(sk|rk)_'+mode+'_').test(stripe)||!key||!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(base)||!/^https:\/\/[a-z0-9.-]+$/.test(site)||!webhook?.startsWith('whsec_'))return null;
 return {mode,stripe,key,base,site,webhook};
}
async function call(url,options){const r=await fetch(url,{...options,cache:'no-store',signal:AbortSignal.timeout(12000)});let data;try{data=await r.json()}catch{data=null}if(!r.ok){console.error('Commerce upstream failure',new URL(url).hostname,r.status);fail(502,'Payment service temporarily unavailable.')}return data;}
async function db(c,path,{method='GET',body,prefer,token}={}){
 const key=token?env().SUPABASE_PUBLISHABLE_KEY:c.key;
 const headers={apikey:key,'Content-Type':'application/json'};
 if(token||key.split('.').length===3)headers.Authorization='Bearer '+(token||key);
 if(prefer)headers.Prefer=prefer;
 return call(c.base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
}
async function stripe(c,path,form){return call('https://api.stripe.com/v1'+path,{method:form?'POST':'GET',headers:{Authorization:'Bearer '+c.stripe,'Stripe-Version':'2026-11-18.endive',...(form?{'Content-Type':'application/x-www-form-urlencoded'}:{})},body:form});}
async function admin(c,req){const token=req.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1];if(!token||!env().SUPABASE_PUBLISHABLE_KEY)return false;try{return await db(c,'/rest/v1/rpc/is_wws_admin',{method:'POST',body:{},token})===true}catch{return false}}
async function getOrder(c,id){if(!uuid.test(id||''))fail(404,'Order not found.');const rows=await db(c,'/rest/v1/wws_orders?id=eq.'+id+'&select=*');if(!rows?.length||rows[0].mode!==c.mode)fail(404,'Order not found.');return rows[0];}
async function products(c,ids){const query='&id=in.('+ids.join(',')+')';const [rows,files]=await Promise.all([db(c,'/rest/v1/wws_content?select=id,title,price_cents&kind=eq.product&status=eq.published'+query),db(c,'/rest/v1/wws_product_files?select=product_id,object_path,filename&product_id=in.('+ids.join(',')+')')]);return ids.map(id=>{const p=rows.find(r=>r.id===id),f=files.find(r=>r.product_id===id);if(!p||!f||!f.object_path.startsWith(id+'/')||!Number.isInteger(p.price_cents)||p.price_cents<50)fail(409,'One or more items are not yet available for purchase. Please remove unavailable items.');return {id,title:p.title,price_cents:p.price_cents,path:f.object_path,filename:f.filename};});}
async function checkout(c,req){
 if(c.mode==='test'&&!await admin(c,req))fail(403,'Test checkout is available to administrators only.');
 const body=await req.json().catch(()=>null),ids=body?.ids;
 if(body?.acceptedTerms!=='2026-12-14')fail(400,'Please review and accept the checkout policies first.');
 if(!Array.isArray(ids)||ids.length<1||ids.length>10||ids.some(id=>typeof id!=='string'||!uuid.test(id))||new Set(ids).size!==ids.length)fail(400,'Invalid shopping bag.');
 const items=await products(c,ids),amount=items.reduce((s,p)=>s+p.price_cents,0),id=randomUUID(),receipt=randomBytes(32).toString('hex');
 await db(c,'/rest/v1/wws_orders',{method:'POST',body:{id,receipt_hash:sha(receipt),mode:c.mode,amount_cents:amount,items},prefer:'return=minimal'});
 const form=new URLSearchParams({mode:'payment', 'allowed_payment_method_types[0]':'card', 'managed_payments[enabled]':'false', 'metadata[wws_order_id]':id,'metadata[terms_version]':'2026-12-14',success_url:c.site+'/purchase?order='+id+'&session_id={CHECKOUT_SESSION_ID}#receipt='+receipt,cancel_url:c.site+'/#shop'});
 items.forEach((p,i)=>{const pre='line_items['+i+']';form.set(pre+'[quantity]','1');form.set(pre+'[price_data][currency]','usd');form.set(pre+'[price_data][unit_amount]',String(p.price_cents));form.set(pre+'[price_data][product_data][name]',p.title);});
 const session=await stripe(c,'/checkout/sessions',form);
 if(session.livemode!==(c.mode==='live')||!session.url?.startsWith('https://checkout.stripe.com/'))fail(502,'Unexpected checkout response.');
 await db(c,'/rest/v1/wws_orders?id=eq.'+id,{method:'PATCH',body:{stripe_session_id:session.id},prefer:'return=minimal'});
 return response({url:session.url});
}
async function paidSession(c,o,id){
 if(typeof id!=='string'||!/^cs_(test|live)_[A-Za-z0-9_]+$/.test(id)||id!==o.stripe_session_id)fail(403,'Invalid purchase reference.');
 const s=await stripe(c,'/checkout/sessions/'+encodeURIComponent(id)+'?expand[]=payment_intent.latest_charge');
 if(s.metadata?.wws_order_id!==o.id||s.mode!=='payment'||s.livemode!==(c.mode==='live')||s.amount_total!==o.amount_cents||s.currency!==o.currency)fail(403,'Purchase could not be verified.');
 if(s.payment_status!=='paid'||s.status!=='complete')return false;
 const pi=s.payment_intent,charge=pi?.latest_charge;
 if(pi?.status!=='succeeded'||!charge||charge.refunded||charge.amount_refunded>0||charge.disputed)fail(403,'This purchase is no longer eligible for download.');
 if(o.status!=='paid')await db(c,'/rest/v1/wws_orders?id=eq.'+o.id+'&status=eq.pending',{method:'PATCH',body:{status:'paid',paid_at:new Date().toISOString()},prefer:'return=minimal'});
 return true;
}
async function receipt(c,req){
 const b=await req.json().catch(()=>null);if(!b||typeof b.receipt!=='string'||!/^[0-9a-f]{64}$/.test(b.receipt))fail(403,'Invalid purchase reference.');
 const o=await getOrder(c,b.order);if(!equal(sha(b.receipt),o.receipt_hash))fail(403,'Invalid purchase reference.');
 if(!await paidSession(c,o,b.session))return response({status:'pending'});
 if(b.item){const p=o.items.find(x=>x.id===b.item);if(!p)fail(404,'File not found.');const signed=await db(c,'/storage/v1/object/sign/wws-private/'+p.path.split('/').map(encodeURIComponent).join('/'),{method:'POST',body:{expiresIn:60}});if(typeof signed?.signedURL!=='string'||!signed.signedURL.startsWith('/object/sign/wws-private/'))fail(502,'Unable to prepare your download.');const url=new URL(c.base+'/storage/v1'+signed.signedURL);url.searchParams.set('download',p.filename);return response({url:url.href});}
 return response({status:'paid',mode:o.mode,amount:o.amount_cents,items:o.items.map(({id,title,filename})=>({id,title,filename}))});
}
function verifiedEvent(c,raw,header){const parts=(header||'').split(','),t=parts.find(x=>x.startsWith('t='))?.slice(2);if(!/^\d+$/.test(t||'')||Math.abs(Date.now()/1000-Number(t))>300)fail(400,'Invalid webhook.');const sig=createHmac('sha256',c.webhook).update(t+'.').update(raw).digest('hex');if(!parts.filter(x=>x.startsWith('v1=')).some(x=>equal(x.slice(3),sig)))fail(400,'Invalid webhook.');try{return JSON.parse(raw)}catch{fail(400,'Invalid webhook.')}}
async function webhook(c,req){const event=verifiedEvent(c,await req.text(),req.headers.get('stripe-signature'));if(['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type)){const s=event.data?.object,id=s?.metadata?.wws_order_id;if(id&&uuid.test(id)){const o=await getOrder(c,id);if(!o.stripe_session_id)fail(503,'Order still initializing.');await paidSession(c,o,s.id);}}return response({received:true});}
export async function GET(req){const c=config();if(!c)return response({mode:'disabled'});const testAllowed=c.mode==='test'&&await admin(c,req);return response({mode:c.mode==='live'?'live':testAllowed?'test':'disabled'});}
export async function POST(req){try{const c=config();if(!c)fail(503,'Checkout has not been configured.');const action=new URL(req.url).searchParams.get('action');if(action==='webhook')return await webhook(c,req);if(req.headers.get('origin')!==c.site)fail(403,'Invalid request origin.');if(action==='checkout')return await checkout(c,req);if(action==='receipt')return await receipt(c,req);fail(404,'Unknown action.');}catch(e){if(!e.status)console.error('Commerce request failed',e.name);return response({error:e.status?e.message:'Something went wrong. Please try again.'},e.status||500);}}
