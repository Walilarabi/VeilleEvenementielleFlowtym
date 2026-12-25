import { createHmac, timingSafeEqual } from 'node:crypto';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROTOCOL='flowtym-rms-central-v1';
const MAX_BYTES=1024;
const MAX_SKEW=120;
const REAL_PROJECT='aliploqizujgovnlgjvg';
function send(status,value,extra={}){return Response.json(value,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff',...extra}});}
function header(req,name){return req.headers.get(name);}
function config(env){
 if(env.VERCEL_ENV!=='preview'||env.RMS_CENTRAL_STATUS_ENABLED!=='true')return null;
 const secret=env.RMS_CENTRAL_STATUS_SECRET, key=env.RMS_CENTRAL_SUPABASE_SERVICE_ROLE_KEY;
 if(typeof secret!=='string'||secret.length<32||typeof key!=='string'||key.length<20||secret===key)return null;
 try{
  const url=new URL(env.RMS_CENTRAL_SUPABASE_URL);
  const ref=env.RMS_CENTRAL_QA_PROJECT_REF;
  if(!ref||ref===REAL_PROJECT||!/^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(url.href)||url.hostname!==ref+'.supabase.co')return null;
  const raw=JSON.parse(env.RMS_CENTRAL_HOTEL_ORG_MAP??'null');
  if(!raw||Array.isArray(raw)||typeof raw!=='object')return null;
  const pairs=new Map();
  for(const [h,o] of Object.entries(raw)){if(!UUID.test(h)||typeof o!=='string'||!UUID.test(o)||pairs.has(h.toLowerCase()))return null;pairs.set(h.toLowerCase(),o.toLowerCase());}
  return {secret,key,url:url.origin,pairs};
 }catch{return null;}
}
async function rawBytes(req){
 const chunks=[];let n=0;
 if(req.body){const reader=req.body.getReader();try{while(true){const {done,value}=await reader.read();if(done)break;const b=Buffer.from(value);n+=b.length;if(n>MAX_BYTES){await reader.cancel();throw new Error('size');}chunks.push(b);}}finally{reader.releaseLock();}}
 return Buffer.concat(chunks,n);
}
export function createHandler({env=process.env,fetchImpl=globalThis.fetch,now=()=>Date.now()}={}){
 return async function handler(req){
  if(req.method!=='POST')return send(405,{error:'method'},{allow:'POST'});
  const c=config(env);if(!c)return send(503,{status:'not_configured'});
  const timestamp=header(req,'x-flowtym-timestamp'),signature=header(req,'x-flowtym-signature');
  if(!timestamp||!/^\d{10}$/.test(timestamp)||Math.abs(Math.floor(now()/1000)-Number(timestamp))>MAX_SKEW||!signature||!/^[a-f0-9]{64}$/.test(signature))
    return send(401,{error:'unauthorized'});
  let raw;try{raw=await rawBytes(req);}catch{return send(400,{error:'invalid_request'});}
  const expected=createHmac('sha256',c.secret).update(PROTOCOL+'\n'+timestamp+'\n').update(raw).digest();
  if(!timingSafeEqual(expected,Buffer.from(signature,'hex')))return send(401,{error:'unauthorized'});
  let body;try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{return send(400,{error:'invalid_request'});}
  if(!body||Array.isArray(body)||typeof body!=='object'||Object.keys(body).length!==2||body.op!=='status'||typeof body.hotel_id!=='string'||!UUID.test(body.hotel_id))
    return send(400,{error:'invalid_request'});
  const hotelId=body.hotel_id.toLowerCase(),orgId=c.pairs.get(hotelId);
  if(!orgId)return send(200,{status:'pending'});
  try{
   const result=await fetchImpl(c.url+'/rest/v1/rpc/flowtym_rms_hotel_link_status',{method:'POST',
    headers:{apikey:c.key,authorization:'Bearer '+c.key,'content-type':'application/json'},
    body:JSON.stringify({p_central_organization_id:orgId,p_central_hotel_id:hotelId}),signal:AbortSignal.timeout(5000),redirect:'error'});
   if(!result.ok)return send(503,{status:'not_configured'});
   const b=await result.json();
   if(!b||b.central_hotel_id!==hotelId)return send(503,{status:'not_configured'});
   if(['unmapped','mapped_unverified','mapping_invalid'].includes(b.state)&&b.enabled===false)return send(200,{status:'pending'});
   if(!['verified_enabled','verified_disabled'].includes(b.state)||typeof b.enabled!=='boolean'||b.enabled!==(b.state==='verified_enabled')||!Number.isSafeInteger(b.revision)||b.revision<1)return send(503,{status:'not_configured'});
   return send(200,{status:'configured',hotel_id:hotelId,enabled:b.enabled,revision:b.revision,state:b.state});
  }catch{return send(503,{status:'not_configured'});}
 };
}
export default { fetch: createHandler() };
