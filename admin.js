'use strict';
const $=s=>document.querySelector(s), form=$('#itemForm'), f=form.elements;
const categories={product:['Startup','Documents','Finance'],guide:['Startup','Money','Sales','Operations'],course:['Business','Finance','Operations']};
let token='',items=[],selected=null,filter='all',fileRow=null,epoch=0;
function text(id,value){$(id).textContent=value}
function msg(id,value){const n=$(id);n.textContent=value;n.hidden=!value}
function screen(id){for(const s of ['setup','login','workspace','recoverRequest','recoverPassword'])$('#'+s).hidden=s!==id}
function kindChange(){const k=f.kind.value,cat=f.category.value;f.category.replaceChildren(...categories[k].map(x=>new Option(x,x)));if(categories[k].includes(cat))f.category.value=cat;$('#priceField').hidden=k==='guide';$('#productFields').hidden=k!=='product';$('#guideFields').hidden=k!=='guide';$('#courseFields').hidden=k!=='course';$('#files').hidden=!(selected&&k==='product');}
function stateLabel(s){text('#recordState',s);$('#recordState').className='state '+s}
function list(){const query=$('#search').value.toLowerCase();const rows=items.filter(x=>(filter==='all'||filter===x.kind)&&x.title.toLowerCase().includes(query));const nodes=rows.map(x=>{let b=document.createElement('button');b.className='record'+(x.id===selected?.id?' active':'');b.type='button';let left=document.createElement('span'),title=document.createElement('strong'),sub=document.createElement('small'),st=document.createElement('span');title.textContent=x.title;sub.textContent=x.kind+' • '+x.category;left.append(title,sub);st.className='state '+x.status;st.textContent=x.status;b.append(left,st);b.onclick=()=>edit(x);return b});if(!nodes.length){const p=document.createElement('p');p.textContent='No matching items.';nodes.push(p)}$('#list').replaceChildren(...nodes);for(const k of ['product','guide','course'])text('#'+k+'Count',items.filter(x=>x.kind===k).length);text('#publishedCount',items.filter(x=>x.status==='published').length)}
function lines(v){return String(v||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean)}
function edit(row=null){epoch++;selected=row;fileRow=null;form.reset();f.kind.disabled=false;f.kind.value=row?.kind||'product';kindChange();let p=row?.payload||{};f.kind.disabled=!!row;f.category.value=row?.category||categories[f.kind.value][0];f.status.value=row?.status||'draft';f.title.value=row?.title||'';f.description.value=row?.description||'';f.price.value=(row?.price_cents||0)/100;f.cover.value=p.cover||'';f.color.value=p.color||'g';f.sort_order.value=row?.sort_order??100;f.format.value=p.format||'';f.contents.value=(p.contents||[]).join('\n');f.time.value=p.time||'';f.intro.value=p.intro||'';f.steps.value=(p.steps||[]).map(s=>s[0]+' | '+s[1]).join('\n');f.task.value=p.task||'';f.meta.value=p.meta||'';f.modules.value=(p.modules||[]).join('\n');text('#editorTitle',row?'Edit content':'New content');stateLabel(f.status.value);msg('#message','');$('#fileInput').value='';text('#fileInfo','');$('#filePreview').hidden=true;list();if(row?.kind==='product')loadFile(row.id,epoch);refreshLessonEditor(row,epoch)}
async function loadFile(id,e){try{let rows=await WWS.request('/rest/v1/wws_product_files?product_id=eq.'+encodeURIComponent(id)+'&select=product_id,object_path,filename,size_bytes',{token});if(e!==epoch)return;fileRow=rows[0]||null;text('#fileInfo',fileRow?fileRow.filename+' • '+(fileRow.size_bytes/1048576).toFixed(2)+' MB':'No file attached.');$('#filePreview').hidden=!fileRow}catch(err){if(e===epoch)msg('#message',err.message)}}
async function refresh(){items=await WWS.records(token);list()}
function buttonBusy(b,working){b.disabled=working}
async function validateAndEnter(t){try{let user=await WWS.request('/auth/v1/user',{token:t});let allowed=await WWS.request('/rest/v1/rpc/is_wws_admin',{token:t,method:'POST',body:{}});if(allowed!==true)throw new Error('This account has not been authorized as a Why Wait Start administrator.');token=t;text('#account',user.email||'Administrator');await refresh();sessionStorage.setItem('wws_admin_session',t);screen('workspace');edit()}catch(e){token='';sessionStorage.removeItem('wws_admin_session');screen('login');msg('#loginMsg',e.message)}}
$('#loginForm').onsubmit=async e=>{e.preventDefault();const loginForm=e.currentTarget,b=loginForm.querySelector('button'),fields=new FormData(loginForm);buttonBusy(b,true);msg('#loginMsg','');try{const session=await WWS.request('/auth/v1/token?grant_type=password',{method:'POST',body:{email:fields.get('email'),password:fields.get('password')}});loginForm.reset();await validateAndEnter(session.access_token)}catch(err){msg('#loginMsg',err.message)}finally{buttonBusy(b,false)}};
$('#logout').onclick=async()=>{try{await WWS.request('/auth/v1/logout',{token,method:'POST'})}catch{}token='';items=[];sessionStorage.removeItem('wws_admin_session');screen('login');edit();msg('#loginMsg','Signed out.')};
f.kind.onchange=kindChange;f.status.onchange=()=>stateLabel(f.status.value);$('#newItem').onclick=()=>edit();$('#search').oninput=list;
document.querySelectorAll('[data-kind]').forEach(b=>b.onclick=()=>{filter=b.dataset.kind;document.querySelectorAll('[data-kind]').forEach(x=>x.classList.toggle('selected',x===b));list()});
function payload(){const k=f.kind.value,p={cover:f.cover.value.trim(),color:f.color.value};if(k==='guide'){p.time=f.time.value.trim()||'5 min read';p.intro=f.intro.value.trim();p.steps=lines(f.steps.value).map(x=>{let i=x.indexOf('|');if(i<1)throw new Error('Each article section must use heading | text.');return [x.slice(0,i).trim(),x.slice(i+1).trim()]});p.task=f.task.value.trim();if(!p.steps.length)throw new Error('Add at least one article section.')}else if(k==='product'){p.format=f.format.value.trim()||'Digital download';p.contents=lines(f.contents.value)}else{p.meta=f.meta.value.trim()||'Course preview';p.modules=lines(f.modules.value)}return p}
form.onsubmit=async e=>{e.preventDefault();let b=$('#save'),editing=selected,eid=epoch;buttonBusy(b,true);msg('#message','');try{let row={id:editing?.id||crypto.randomUUID(),kind:f.kind.value,title:f.title.value.trim(),description:f.description.value.trim(),category:f.category.value,price_cents:f.kind.value==='guide'?0:Math.round(Number(f.price.value)*100),status:f.status.value,sort_order:Number(f.sort_order.value),payload:payload()};if(!row.title||!row.description||!row.payload.cover)throw new Error('Title, description and card headline are required.');let saved=await WWS.request(editing?'/rest/v1/wws_content?id=eq.'+encodeURIComponent(row.id):'/rest/v1/wws_content',{token,method:editing?'PATCH':'POST',headers:{Prefer:'return=representation'},body:row});await refresh();if(eid===epoch){edit(saved[0]);msg('#message','Saved. '+(row.status==='published'?'Visible in the public catalog.':'Not visible publicly.'))}}catch(err){msg('#message',err.message)}finally{buttonBusy(b,false)}};
$('#upload').onclick=async()=>{let item=selected,file=$('#fileInput').files[0],eid=epoch,b=$('#upload');if(!item||!file)return msg('#message','Select a file first.');if(file.size===0||file.size>25*1024*1024)return msg('#message','File must be between 1 byte and 25 MB.');let ext=file.name.split('.').pop().toLowerCase();if(!['pdf','doc','docx','xls','xlsx','csv','txt','zip','ppt','pptx'].includes(ext))return msg('#message','Unsupported file type.');buttonBusy(b,true);msg('#message','Uploading securely...');try{const path=item.id+'/'+crypto.randomUUID()+'.'+ext;await WWS.request('/storage/v1/object/wws-private/'+path,{token,method:'POST',headers:{'Content-Type':file.type||'application/octet-stream','x-upsert':'false'},body:file});await WWS.request('/rest/v1/wws_product_files?on_conflict=product_id',{token,method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},body:{product_id:item.id,object_path:path,filename:file.name,size_bytes:file.size}});if(eid===epoch){await loadFile(item.id,eid);msg('#message','Private file saved. Previous file versions remain private.')}}catch(err){if(eid===epoch)msg('#message',err.message)}finally{buttonBusy(b,false)}};
$('#filePreview').onclick=async()=>{if(!fileRow)return;try{let row=fileRow,resp=await WWS.request('/storage/v1/object/sign/wws-private/'+row.object_path,{token,method:'POST',body:{expiresIn:60}});let url=window.WWS_BACKEND.url.replace(/\/$/,'')+'/storage/v1'+resp.signedURL;let a=document.createElement('a');a.href=url;a.target='_blank';a.rel='noopener';a.click()}catch(e){msg('#message',e.message)}};
let recoveryToken='';
function returnToLogin(message=''){recoveryToken='';$('#recoverPasswordForm').reset();screen('login');msg('#loginMsg',message)}
$('#forgotPassword').onclick=()=>{const email=$('#loginForm').elements.email.value;$('#recoverRequestForm').elements.email.value=email;msg('#recoverMsg','');screen('recoverRequest')};
$('#backToLogin').onclick=()=>returnToLogin();
$('#cancelRecovery').onclick=()=>returnToLogin();
$('#recoverRequestForm').onsubmit=async e=>{e.preventDefault();const b=e.currentTarget.querySelector('button');buttonBusy(b,true);msg('#recoverMsg','');try{const email=e.currentTarget.elements.email.value.trim();const redirect=location.origin+'/admin';await WWS.request('/auth/v1/recover?redirect_to='+encodeURIComponent(redirect),{method:'POST',body:{email}});msg('#recoverMsg','If the account is eligible, a recovery link will be sent. Check your inbox and spam folder.') }catch(err){msg('#recoverMsg','Could not send a reset link. Please try again in a few minutes.')}finally{buttonBusy(b,false)}};
$('#recoverPasswordForm').onsubmit=async e=>{e.preventDefault();const b=e.currentTarget.querySelector('button'),fields=e.currentTarget.elements;msg('#passwordMsg','');if(fields.password.value!==fields.confirmation.value)return msg('#passwordMsg','The two passwords must match.');if(!recoveryToken)return msg('#passwordMsg','The recovery link is no longer valid. Request a new one.');buttonBusy(b,true);try{await WWS.request('/auth/v1/user',{token:recoveryToken,method:'PUT',body:{password:fields.password.value}});try{await WWS.request('/auth/v1/logout',{token:recoveryToken,method:'POST'})}catch{}sessionStorage.removeItem('wws_admin_session');returnToLogin('Password updated. Sign in using your new password.')}catch(err){msg('#passwordMsg',err.message||'Password reset failed.')}finally{buttonBusy(b,false)}};
async function startAdmin(){if(!WWS.configured){screen('setup');return}const params=new URLSearchParams(location.hash.slice(1));const type=params.get('type');const access=params.get('access_token');const error=params.get('error');if(location.hash&&(access||error||type==='recovery'))history.replaceState(null,'',location.pathname+location.search);if(type==='recovery'&&access){sessionStorage.removeItem('wws_admin_session');try{await WWS.request('/auth/v1/user',{token:access});const allowed=await WWS.request('/rest/v1/rpc/is_wws_admin',{token:access,method:'POST',body:{}});if(allowed!==true)throw new Error('This account is not an administrator.');recoveryToken=access;screen('recoverPassword');return}catch{screen('login');msg('#loginMsg','The recovery link is invalid or expired. Request a new link.');return}}screen('login');if(error){msg('#loginMsg','The recovery link is invalid or expired. Request a new link.');return}let prior=sessionStorage.getItem('wws_admin_session');if(prior)validateAndEnter(prior)}
const lessonForm = $('#lesson-form');
const lessonSelect = $('#edit-lesson');
let editLessons = [];

function fillLesson(index) {
  const lesson = editLessons[index];
  const fields = lessonForm.elements;
  fields.position.value = lesson?.position ?? (Math.max(0,...editLessons.map(item=>item.position))+1);
  fields.title.value = lesson?.title || '';
  fields.body.value = lesson?.body || '';
  fields.worksheet.value = lesson?.worksheet || '';
  fields.published.value = String(lesson?.published ?? false);
}

async function refreshLessonEditor(row, editingEpoch, keepId) {
  $('#lesson-editor').hidden = row?.kind !== 'course';
  if(row?.kind !== 'course') return;
  lessonForm.hidden = true;
  msg('#lesson-status','');
  try {
    const rows = await WWS.request('/rest/v1/wws_lessons?select=id,position,title,body,worksheet,published&order=position&course_id=eq.'+encodeURIComponent(row.id),{token});
    if(editingEpoch!==epoch)return;
    editLessons=rows;
    lessonSelect.replaceChildren(new Option('Add a new lesson',''), ...rows.map((item,index)=>new Option(item.position+'. '+item.title+(item.published?'':' (draft)'),index)));
    const keepIndex=keepId ? rows.findIndex(item=>item.id===keepId) : 0;
    lessonSelect.value=rows.length&&keepIndex>=0?String(keepIndex):'';
    fillLesson(lessonSelect.value);
    lessonForm.hidden=false;
  } catch(error) {
    if(editingEpoch!==epoch)return;
    lessonSelect.replaceChildren(new Option('Lesson editor unavailable',''));
    lessonForm.hidden=false;
    msg('#lesson-status','Lesson storage is unavailable. '+error.message);
  }
}

lessonSelect.onchange = () => { fillLesson(lessonSelect.value); msg('#lesson-status',''); };
lessonForm.onsubmit = async event => {
  event.preventDefault();
  if(selected?.kind!=='course')return;
  const editingEpoch=epoch, row=selected, fields=lessonForm.elements, old=editLessons[lessonSelect.value];
  const button=lessonForm.querySelector('button');
  button.disabled=true;
  try {
    const body={position:Number(fields.position.value),title:fields.title.value.trim(),body:fields.body.value.trim(),worksheet:fields.worksheet.value.trim(),published:fields.published.value==='true'};
    if(!body.title||!body.body)throw Error('Enter a title and lesson text.');
    const path='/rest/v1/wws_lessons'+(old?'?id=eq.'+old.id+'&course_id=eq.'+row.id:'');
    const saved=await WWS.request(path,{token,method:old?'PATCH':'POST',headers:{Prefer:'return=representation'},body:old?body:{...body,course_id:row.id}});
    if(editingEpoch===epoch){await refreshLessonEditor(row,editingEpoch,saved[0]?.id);if(editingEpoch===epoch)msg('#lesson-status','Lesson saved.');}
  } catch(error) { if(editingEpoch===epoch)msg('#lesson-status',error.message); }
  finally { button.disabled=false; }
};

startAdmin();

