(function(){
 const cfg=window.WWS_BACKEND||{};
 const base=String(cfg.url||'').replace(/\/$/,'');
 const key=String(cfg.publishableKey||'');
 const configured=/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base)&&!!key&&(key.startsWith('sb_publishable_')||key.split('.').length===3);
 async function request(path,{token,method='GET',body,headers={}}={}){
  if(!configured)throw new Error('Backend is not configured.');
  const h={apikey:key,...headers};if(token)h.Authorization='Bearer '+token;
  let payload=body;
  if(body!==undefined&&!(body instanceof Blob)){h['Content-Type']='application/json';payload=JSON.stringify(body)}
  const r=await fetch(base+path,{method,headers:h,body:payload,cache:'no-store'});
  const contentType=r.headers.get('content-type')||'';
  let data=null;if(r.status!==204){const t=await r.text();if(t){try{data=JSON.parse(t)}catch{data=t}}}
  if(!r.ok){const err=new Error(data?.message||data?.msg||data?.error_description||'Request failed ('+r.status+').');err.status=r.status;throw err}
  return data;
 }
 function records(token){return request('/rest/v1/wws_content?select=id,kind,title,description,category,price_cents,status,sort_order,payload&order=sort_order.asc,id.asc',{token})}
 function publicRecords(){return request('/rest/v1/wws_content?select=id,kind,title,description,category,price_cents,sort_order,payload&status=eq.published&order=sort_order.asc,id.asc')}
 window.WWS=Object.freeze({configured,request,records,publicRecords});
})();
