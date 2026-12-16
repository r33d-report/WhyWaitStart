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
const lessonsTable = '/rest/v1/wws_lessons';
const accessTable = '/rest/v1/wws_course_access';
const progressTable = '/rest/v1/wws_lesson_progress';
const courseSalesEnabled = c => c.mode === 'test' || env().WWS_COURSE_CHECKOUT_LIVE === 'true';

async function saleCourses(c) {
  const list = await db(c, '/rest/v1/wws_content?select=id,title,price_cents,payload&kind=eq.course&status=eq.published&price_cents=gte.50');
  if (!list.length) return [];
  const lessons = await db(c, lessonsTable + '?select=course_id,position&published=eq.true&course_id=in.(' + list.map(course => course.id).join(',') + ')');
  return list.filter(course => {
    const modules = course.payload?.modules;
    return Array.isArray(modules) && modules.length > 0 &&
      lessons.filter(lesson => lesson.course_id === course.id).length === modules.length &&
      modules.every((_, index) => lessons.some(lesson => lesson.course_id === course.id && lesson.position === index + 1));
  });
}

async function courseItem(c, id) {
  if (!courseSalesEnabled(c)) fail(409, 'Course enrollment has not opened.');
  const course = (await saleCourses(c)).find(item => item.id === id);
  if (!course) fail(409, 'This course is not ready for enrollment.');
  return { id: course.id, title: course.title, price_cents: course.price_cents, kind: 'course' };
}

async function grantCourseAccess(c, order, session) {
  const courses = order.items.filter(item => item.kind === 'course');
  if (!courses.length) return;
  const email = String(session.customer_details?.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    fail(502, 'Course enrollment needs the email used at checkout. Contact support for help.');
  }
  await db(c, accessTable + '?on_conflict=order_id,course_id', {
    method: 'POST', prefer: 'resolution=ignore-duplicates,return=minimal',
    body: courses.map(course => ({ order_id: order.id, course_id: course.id, buyer_email: email, mode: c.mode })),
  });
}

async function verifiedStudent(c, req) {
  const auth = req.headers.get('Authorization');
  const key = env().SUPABASE_PUBLISHABLE_KEY;
  if (!key || !auth?.startsWith('Bearer ')) fail(401, 'Sign in to open your purchases.');
  const result = await fetch(c.base + '/auth/v1/user', {
    headers: { apikey: key, Authorization: auth },
    cache: 'no-store', signal: AbortSignal.timeout(12000),
  });
  if (result.status === 401 || result.status === 403) fail(401, 'Your sign-in expired. Sign in again.');
  if (!result.ok) fail(502, 'We could not verify your sign-in. Please retry.');
  const user = await result.json();
  if (!uuid.test(user.id || '') || !user.email_confirmed_at || !user.email) {
    fail(403, 'Confirm your email to open your purchases.');
  }
  return { id: user.id, email: user.email.trim().toLowerCase() };
}

async function studentOrders(c, student) {
  // Claim unclaimed purchases only. An order claimed by a verified account is never reassigned.
  await db(c, accessTable + '?mode=eq.' + c.mode + '&student_id=is.null&buyer_email=eq.' + encodeURIComponent(student.email), {
    method: 'PATCH', body: { student_id: student.id }, prefer: 'return=minimal',
  });
  return db(c, accessTable + '?select=order_id,course_id&student_id=eq.' + student.id + '&mode=eq.' + c.mode);
}

async function hasPaidCourse(c, grants, courseId) {
  for (const grant of grants.filter(row => row.course_id === courseId)) {
    try {
      const order = await getOrder(c, grant.order_id);
      if (order.items.some(item => item.kind === 'course' && item.id === courseId) &&
          await paidSession(c, order, order.stripe_session_id)) return true;
    } catch (error) {
      if (error.status !== 403 && error.status !== 404) throw error;
    }
  }
  return false;
}

function worksheetFile(course, lesson) {
  if (course !== '00000000-0000-4000-8000-000000000007' ||
      !lesson?.worksheet || ![1,2,3,4,5,6].includes(lesson.position)) return null;
  return lesson.position === 5 ? 'module-5-budget.xlsx' : 'module-' + lesson.position + '.pdf';
}

async function learn(c, req, action) {
  const student = await verifiedStudent(c, req);
  const grants = await studentOrders(c, student);
  if (action === 'library') {
    const ids = [...new Set(grants.map(row => row.course_id))];
    if (!ids.length) return response({ courses: [] });
    const courses = await db(c, '/rest/v1/wws_content?select=id,title,description&kind=eq.course&id=in.(' + ids.join(',') + ')');
    return response({ courses:await Promise.all(courses.map(async course => ({
      ...course, unavailable: !await hasPaidCourse(c, grants, course.id)
    }))) });
  }
  const input = await req.json().catch(() => null);
  if (!uuid.test(input?.course || '')) fail(400, 'Choose a course.');
  const course = input.course;
  if (!await hasPaidCourse(c, grants, course)) fail(403, 'This course is not available to your account.');
  const lessons = await db(c, lessonsTable + '?select=id,position,title,body,worksheet&published=eq.true&order=position&course_id=eq.' + course);
  if (action === 'worksheet') {
    const filename = worksheetFile(course, lessons.find(row => row.id === input.lesson));
    if (!filename) fail(404, 'Worksheet not found.');
    const path = course + '/worksheets-v1/' + filename;
    const signed = await db(c, '/storage/v1/object/sign/wws-private/' + path, {
      method:'POST', body:{expiresIn:60},
    });
    if (!signed?.signedURL?.startsWith('/object/sign/wws-private/' + path + '?')) {
      fail(502, 'Unable to prepare your worksheet.');
    }
    const url = new URL(c.base + '/storage/v1' + signed.signedURL);
    url.searchParams.set('download', 'Why-Wait-Start-' + filename);
    return response({url:url.href});
  }
  if (action === 'progress') {
    const lesson = lessons.find(row => row.id === input.lesson);
    if (!lesson) fail(404, 'Lesson not found.');
    await db(c, progressTable + '?on_conflict=student_id,mode,lesson_id', {
      method: 'POST', prefer: 'resolution=ignore-duplicates,return=minimal',
      body: { student_id: student.id, course_id: course, lesson_id: lesson.id, mode: c.mode },
    });
    return response({ complete: true });
  }
  const completed = await db(c, progressTable + '?select=lesson_id&student_id=eq.' + student.id + '&mode=eq.' + c.mode + '&course_id=eq.' + course);
  return response({
    lessons: lessons.map(row => ({...row, file:worksheetFile(course, row)})),
    completed: completed.map(row => row.lesson_id),
  });
}
function liveCodes() {
  try {
    const codes = JSON.parse(env().WWS_LIVE_TAX_CODES || '{}');
    if (codes && Object.keys(codes).length && Object.entries(codes).every(([id,code]) =>
      uuid.test(id) && typeof code === 'string' && /^txcd_[0-9]{8}$/.test(code))) return codes;
  } catch { /* Unconfigured catalog. */ }
  return null;
}
async function checkout(c,req){
 if(c.mode==='test'&&!await admin(c,req))fail(403,'Test checkout is available to administrators only.');
 const body=await req.json().catch(()=>null),ids=body?.ids;
 const version='2026-12-15';
 if(body?.acceptedTerms!==version)fail(400,'Please refresh the page and accept the current checkout policies.');
 if(!Array.isArray(ids)||ids.length<1||ids.length>10||ids.some(id=>typeof id!=='string'||!uuid.test(id))||new Set(ids).size!==ids.length)fail(400,'Invalid shopping bag.');
 if (body.kind !== undefined && (body.kind !== 'course' || ids.length !== 1)) fail(400,'Select one course to enroll.');
 const items=body.kind==='course'?[await courseItem(c,ids[0])]:await products(c,ids);
 const codes = c.mode === 'live' ? liveCodes() : null;
 for (const item of items) {
   item.tax_code = c.mode === 'test' ? 'txcd_10000000' : codes?.[item.id];
   if (!item.tax_code) fail(409,'Checkout is unavailable for this item.');
 }
 const amount=items.reduce((s,p)=>s+p.price_cents,0),id=randomUUID(),receipt=randomBytes(32).toString('hex');
 await db(c,'/rest/v1/wws_orders',{method:'POST',body:{id,receipt_hash:sha(receipt),mode:c.mode,amount_cents:amount,tax_behavior:'exclusive',items},prefer:'return=minimal'});
 const form=new URLSearchParams({mode:'payment', 'allowed_payment_method_types[0]':'card', 'managed_payments[enabled]':'false', 'metadata[wws_order_id]':id,'metadata[terms_version]':version,success_url:c.site+'/purchase?order='+id+'&session_id={CHECKOUT_SESSION_ID}#receipt='+receipt,cancel_url:c.site+(body.kind==='course'?'/#courses':'/#shop')});
 form.set('automatic_tax[enabled]','true');
 form.set('shipping_address_collection[allowed_countries][0]','US');
 form.set('custom_text[shipping_address][message]','Enter your US address for tax calculation. Your purchase is delivered online only.');
 form.set('payment_intent_data[metadata][wws_order_id]',id);
 items.forEach((item,i)=>form.set('payment_intent_data[metadata][wws_item_'+(i+1)+']',
   item.id+' | '+item.price_cents+' cents | '+item.title.slice(0,180)));
 items.forEach((item,i) => {
   const line = 'line_items['+i+']';
   const price = line+'[price_data]';
   form.set(line+'[quantity]','1');
   form.set(price+'[currency]','usd');
   form.set(price+'[unit_amount]',String(item.price_cents));
   form.set(price+'[tax_behavior]','exclusive');
   form.set(price+'[product_data][name]',item.title);
   form.set(price+'[product_data][tax_code]',item.tax_code);
   form.set(price+'[product_data][metadata][wws_item_id]',item.id);
 });
 const session=await stripe(c,'/checkout/sessions',form);
 if(session.livemode!==(c.mode==='live')||!session.url?.startsWith('https://checkout.stripe.com/'))fail(502,'Unexpected checkout response.');
 await db(c,'/rest/v1/wws_orders?id=eq.'+id,{method:'PATCH',body:{stripe_session_id:session.id},prefer:'return=minimal'});
 return response({url:session.url});
}
// Stripe refunds are charge-level. Only apply explicitly allocated successful refunds.
// Support can set wws_refund_<refund ID> on the payment to comma-separated item UUIDs.
async function refundAccess(c, order, pi) {
  const charge = pi.latest_charge;
  const removed = new Set();
  const result = {removed, review:false, refunded:0};
  if (!charge.refunded && !charge.amount_refunded) return result;
  if (!charge.id) fail(403, 'Payment status could not be verified.');
  let cursor = '';
  const seen = new Set();
  do {
    const page = await stripe(c, '/refunds?limit=100&charge=' + encodeURIComponent(charge.id) + cursor);
    if (!Array.isArray(page?.data) || (page.has_more && !page.data.length)) fail(502, 'Refund status unavailable.');
    for (const r of page.data) {
      if (r.charge !== charge.id || r.currency !== order.currency || !r.id || seen.has(r.id) ||
          !Number.isSafeInteger(r.amount) || r.amount <= 0) fail(502, 'Refund verification failed.');
      seen.add(r.id);
      if (r.status !== 'succeeded') continue;
      result.refunded += r.amount;
      const key = 'wws_refund_' + r.id;
      const allocation = pi.metadata?.[key] ?? charge.metadata?.[key] ?? r.metadata?.wws_item_ids ?? '';
      if (allocation === 'credit') continue;
      const ids = allocation.split(',').map(x => x.trim());
      const items = ids.map(id => order.items.find(item => item.id === id));
      if (new Set(ids).size !== ids.length || items.some(item => !item || removed.has(item.id)) ||
          items.reduce((sum,item) => sum + (item.total_cents ?? item.price_cents),0) !== r.amount) {
        result.review = true;
        continue;
      }
      ids.forEach(id => removed.add(id));
    }
    cursor = page.has_more ? '&starting_after=' + encodeURIComponent(page.data.at(-1).id) : '';
  } while (cursor);
  if (result.refunded >= (order.total_cents ?? order.amount_cents)) fail(403, 'This order has been refunded.');
  if (result.review) console.warn('Review partial refund allocation for order', order.id);
  return result;
}
// Match each Stripe line to the server-side price snapshot, regardless of display order.
function verifyTax(order, session) {
  const reject = () => fail(403, 'Order totals could not be verified. Contact support.');
  const address = session.collected_information?.shipping_details?.address;
  const details = session.total_details;
  const tax = details?.amount_tax;
  const total = session.amount_total;
  const pi = session.payment_intent;
  const charge = pi.latest_charge;
  const lines = session.line_items;
  if (address?.country !== 'US' || !address.state || !session.automatic_tax?.enabled ||
      session.automatic_tax.status !== 'complete' || !Number.isSafeInteger(tax) || tax < 0 ||
      details.amount_discount !== 0 || (details.amount_shipping ?? 0) !== 0 ||
      session.amount_subtotal !== order.amount_cents || total !== order.amount_cents + tax ||
      pi.amount_received !== total || charge.amount !== total ||
      pi.currency !== order.currency || charge.currency !== order.currency ||
      !Array.isArray(lines?.data) || lines.has_more || lines.data.length !== order.items.length) reject();
  const byId = new Map(lines.data.map(line => [line.price?.product?.metadata?.wws_item_id,line]));
  let subtotal = 0, taxes = 0;
  const items = order.items.map(item => {
    const line = byId.get(item.id);
    const code = line?.price?.product?.tax_code;
    if (!line || line.quantity !== 1 || line.currency !== order.currency ||
        line.price.tax_behavior !== 'exclusive' || (code?.id ?? code) !== item.tax_code ||
        line.price.unit_amount !== item.price_cents || line.amount_subtotal !== item.price_cents ||
        line.amount_discount !== 0 || !Number.isSafeInteger(line.amount_tax) || line.amount_tax < 0 ||
        line.amount_total !== item.price_cents + line.amount_tax ||
        (order.status === 'paid' && (item.tax_cents !== line.amount_tax || item.total_cents !== line.amount_total))) reject();
    byId.delete(item.id);
    subtotal += item.price_cents;
    taxes += line.amount_tax;
    return {...item,tax_cents:line.amount_tax,total_cents:line.amount_total};
  });
  if (subtotal !== order.amount_cents || taxes !== tax || (order.status === 'paid' &&
      (order.total_cents !== total || order.tax_cents !== tax || order.tax_state !== address.state))) reject();
  return {items,tax_cents:tax,total_cents:total,tax_state:address.state};
}
async function paidSession(c,o,id){
 if(typeof id!=='string'||!/^cs_(test|live)_[A-Za-z0-9_]+$/.test(id)||id!==o.stripe_session_id)fail(403,'Invalid purchase reference.');
 const s=await stripe(c,'/checkout/sessions/'+encodeURIComponent(id)+'?expand[]=payment_intent.latest_charge'+(o.tax_behavior?'&expand[]=line_items.data.price.product':''));
 if(s.metadata?.wws_order_id!==o.id||s.mode!=='payment'||s.livemode!==(c.mode==='live')||(!o.tax_behavior&&s.amount_total!==o.amount_cents)||s.currency!==o.currency)fail(403,'Purchase could not be verified.');
 if(s.payment_status!=='paid'||s.status!=='complete')return false;
 const pi=s.payment_intent,charge=pi?.latest_charge;
 if(pi?.status!=='succeeded'||!charge||charge.disputed)fail(403,'This purchase is not currently available. Contact support.');
 const totals = o.tax_behavior ? verifyTax(o,s) : {};
 s.access = await refundAccess(c,{...o,...totals},pi);
 const email = s.customer_details?.email?.trim().toLowerCase();
 const changes = o.status === 'paid' ? {} : {...totals,status:'paid', paid_at:new Date().toISOString()};
 if (email && !o.document_email_hash && o.items.some(item => item.kind !== 'course')) {
   changes.document_email_hash = sha(email);
 }
 if (Object.keys(changes).length) {
   await db(c,'/rest/v1/wws_orders?id=eq.'+o.id+'&status=eq.'+o.status,
     {method:'PATCH',body:changes,prefer:'return=minimal'});
 }
 return s;
}
async function documents(c, req) {
  const buyer = await verifiedStudent(c, req);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') fail(400, 'Invalid request.');
  const orders = '/rest/v1/wws_orders?mode=eq.' + c.mode + '&status=eq.paid';
  const owned = orders + '&document_owner=eq.' + buyer.id;
  if (body.order || body.item) {
    if (typeof body.order !== 'string' || typeof body.item !== 'string' ||
        !uuid.test(body.order) || !uuid.test(body.item)) fail(404, 'File not found.');
    const [order] = await db(c, owned + '&id=eq.' + body.order + '&select=*');
    if (!order || order.document_owner !== buyer.id || order.mode !== c.mode ||
        order.id !== body.order || order.status !== 'paid') fail(404, 'File not found.');
    const session = await paidSession(c, order, order.stripe_session_id);
    if (!session) fail(403, 'Payment is pending.');
    return download(c, order, body.item, session.access);
  }
  // Only the verified account can claim unassigned orders. Never reassign on email change.
  await db(c, orders + '&document_owner=is.null&document_email_hash=eq.' + sha(buyer.email),
    {method:'PATCH',body:{document_owner:buyer.id},prefer:'return=minimal'});
  const rows = await db(c, owned + '&select=id,paid_at,items,status,mode,document_email_hash,amount_cents,tax_behavior,tax_state,tax_cents,total_cents,currency,stripe_session_id&order=paid_at.desc');
  const files = [];
  for (let i=0; i<rows.length; i+=4) {
    const groups = await Promise.all(rows.slice(i,i+4).map(async row => {
      let session, unavailable;
      try {
        session = await paidSession(c,row,row.stripe_session_id);
        if (!session) unavailable = 'Payment pending';
      } catch (e) {
        unavailable = e.status === 403 ? e.message : 'Unable to check access. Try again later.';
      }
      return row.items.filter(item => item.kind !== 'course').map(({id,title,filename}) => ({
        order:row.id,paid:row.paid_at,id,title,filename,
        unavailable:unavailable || (session.access.removed.has(id) ? 'Refunded' : undefined)
      }));
    }));
    files.push(...groups.flat());
  }
  return response({files});
}
async function download(c, order, item, access) {
  if (access.removed.has(item)) fail(403,'This product has been refunded.');
  const product = order.items.find(x => x.id === item && x.kind !== 'course');
  if (!product) fail(404, 'File not found.');
  const path = product.path.split('/').map(encodeURIComponent).join('/');
  const signed = await db(c, '/storage/v1/object/sign/wws-private/' + path, {
    method:'POST', body:{expiresIn:60},
  });
  if (typeof signed?.signedURL !== 'string' || !signed.signedURL.startsWith('/object/sign/wws-private/')) {
    fail(502, 'Unable to prepare your download.');
  }
  const url = new URL(c.base + '/storage/v1' + signed.signedURL);
  url.searchParams.set('download', product.filename);
  return response({url:url.href});
}
async function receipt(c,req){
 const b=await req.json().catch(()=>null);if(!b||typeof b.receipt!=='string'||!/^[0-9a-f]{64}$/.test(b.receipt))fail(403,'Invalid purchase reference.');
 const o=await getOrder(c,b.order);if(!equal(sha(b.receipt),o.receipt_hash))fail(403,'Invalid purchase reference.');
 const session=await paidSession(c,o,b.session);
 if(!session)return response({status:'pending'});
 if(b.item)return download(c,o,b.item,session.access);
 await grantCourseAccess(c,o,session);
 return response({status:'paid',mode:o.mode,subtotal:o.amount_cents,tax:session.amount_total-o.amount_cents,amount:session.amount_total,refunded:session.access.refunded,
   items:o.items.map(({id,title,filename,kind})=>({id,title,filename,kind,refunded:session.access.removed.has(id)}))});
}
function verifiedEvent(c,raw,header){const parts=(header||'').split(','),t=parts.find(x=>x.startsWith('t='))?.slice(2);if(!/^\d+$/.test(t||'')||Math.abs(Date.now()/1000-Number(t))>300)fail(400,'Invalid webhook.');const sig=createHmac('sha256',c.webhook).update(t+'.').update(raw).digest('hex');if(!parts.filter(x=>x.startsWith('v1=')).some(x=>equal(x.slice(3),sig)))fail(400,'Invalid webhook.');try{return JSON.parse(raw)}catch{fail(400,'Invalid webhook.')}}
async function webhook(c,req){const event=verifiedEvent(c,await req.text(),req.headers.get('stripe-signature'));if(['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type)){const s=event.data?.object,id=s?.metadata?.wws_order_id;if(id&&uuid.test(id)){const o=await getOrder(c,id);if(!o.stripe_session_id)fail(503,'Order still initializing.');const verified=await paidSession(c,o,s.id);if(verified)await grantCourseAccess(c,o,verified);}}return response({received:true});}
export async function GET(req){
 const c=config();if(!c)return response({mode:'disabled'});
 const testAllowed=c.mode==='test'&&await admin(c,req);
 const mode=c.mode==='live'&&liveCodes()?'live':testAllowed?'test':'disabled';
 let courseIds=[];
 if(mode!=='disabled'&&courseSalesEnabled(c)) {
   try { courseIds=(await saleCourses(c)).map(course=>course.id); }
   catch { /* Document checkout remains available if learning tables are not deployed. */ }
 }
 return response({mode,courseIds});
}
export async function POST(req){try{const c=config();if(!c)fail(503,'Checkout has not been configured.');const action=new URL(req.url).searchParams.get('action');if(action==='webhook')return await webhook(c,req);if(req.headers.get('origin')!==c.site)fail(403,'Invalid request origin.');if(action==='checkout')return await checkout(c,req);if(action==='documents')return await documents(c,req);if(action==='receipt')return await receipt(c,req);if(['library','course','progress','worksheet'].includes(action))return await learn(c,req,action);fail(404,'Unknown action.');}catch(e){if(!e.status)console.error('Commerce request failed',e.name);return response({error:e.status?e.message:'Something went wrong. Please try again.'},e.status||500);}}
