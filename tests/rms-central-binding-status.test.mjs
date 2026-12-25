import assert from 'node:assert/strict';import {createHmac} from 'node:crypto';import {createHandler} from '../api/central-binding-status.js';
const hotel='00000000-0000-0000-0000-000000000001',org='00000000-0000-0000-0000-000000000002',other='00000000-0000-0000-0000-000000000003',local='00000000-0000-0000-0000-000000000004';
const secret='test-secret-'.repeat(4),key='test-service-key-'.repeat(4),now=1700000000000;
const env={VERCEL_ENV:'preview',RMS_CENTRAL_STATUS_ENABLED:'true',RMS_CENTRAL_STATUS_SECRET:secret,RMS_CENTRAL_SUPABASE_SERVICE_ROLE_KEY:key,RMS_CENTRAL_SUPABASE_URL:'https://syntheticqa.supabase.co',RMS_CENTRAL_QA_PROJECT_REF:'syntheticqa',RMS_CENTRAL_HOTEL_ORG_MAP:JSON.stringify({[hotel]:org})};
let calls=0,b={central_hotel_id:hotel,rms_hotel_id:local,state:'verified_enabled',enabled:true,revision:1},rpcCode=200;
const fetchImpl=async(url,opt)=>{calls++;assert.equal(url,'https://syntheticqa.supabase.co/rest/v1/rpc/flowtym_rms_hotel_link_status');assert.equal(opt.headers.apikey,key);assert.deepEqual(JSON.parse(opt.body),{p_central_organization_id:org,p_central_hotel_id:hotel});return Response.json(b,{status:rpcCode})};
const handler=createHandler({env,fetchImpl,now:()=>now});const raw=JSON.stringify({op:'status',hotel_id:hotel});
function request(body=raw,{timestamp=String(now/1000),signature,method='POST',unsigned=false}={}){const sign=signature??createHmac('sha256',secret).update('flowtym-rms-central-v1\n'+timestamp+'\n'+body).digest('hex');return new Request('https://qa.example/api/central-binding-status',{method,headers:unsigned?{}:{'content-type':'application/json','x-flowtym-timestamp':timestamp,'x-flowtym-signature':sign},...(method==='GET'?{}:{body})});}
let r=await handler(request());assert.equal(r.status,200);assert.deepEqual(await r.json(),{status:'configured',hotel_id:hotel,enabled:true,revision:1,state:'verified_enabled'});assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(calls,1);
r=await handler(request(JSON.stringify({op:'status',hotel_id:other})));assert.deepEqual(await r.json(),{status:'pending'});assert.equal(calls,1);
r=await handler(request(raw,{unsigned:true}));assert.equal(r.status,401);
r=await handler(request(raw,{timestamp:String(now/1000-121)}));assert.equal(r.status,401);
r=await handler(request(raw,{signature:'0'.repeat(64)}));assert.equal(r.status,401);
r=await handler(request(raw+' ' ,{signature:createHmac('sha256',secret).update('flowtym-rms-central-v1\n'+now/1000+'\n'+raw).digest('hex')}));assert.equal(r.status,401);
r=await handler(request('bad'));assert.equal(r.status,400);
r=await handler(request(JSON.stringify({op:'status',hotel_id:hotel,organization_id:org})));assert.equal(r.status,400);
r=await handler(request('x'.repeat(1025)));assert.equal(r.status,400);
r=await handler(request(raw,{method:'GET'}));assert.equal(r.status,405);
assert.equal(calls,1);
b={central_hotel_id:hotel,rms_hotel_id:local,state:'mapped_unverified',enabled:false,revision:null};r=await handler(request());assert.deepEqual(await r.json(),{status:'pending'});
b={central_hotel_id:hotel,rms_hotel_id:local,state:'verified_disabled',enabled:false,revision:2};r=await handler(request());assert.deepEqual(await r.json(),{status:'configured',hotel_id:hotel,enabled:false,revision:2,state:'verified_disabled'});
b={...b,central_hotel_id:other};r=await handler(request());assert.equal(r.status,503);
b={...b,central_hotel_id:hotel,enabled:true};r=await handler(request());assert.equal(r.status,503);
rpcCode=500;r=await handler(request());assert.equal(r.status,503);
for(const changes of [{VERCEL_ENV:'production'},{RMS_CENTRAL_STATUS_ENABLED:'false'},{RMS_CENTRAL_STATUS_SECRET:'short'},{RMS_CENTRAL_HOTEL_ORG_MAP:'null'},{RMS_CENTRAL_QA_PROJECT_REF:'wrong'},{RMS_CENTRAL_SUPABASE_URL:'https://aliploqizujgovnlgjvg.supabase.co',RMS_CENTRAL_QA_PROJECT_REF:'aliploqizujgovnlgjvg'}]){
 const h=createHandler({env:{...env,...changes},fetchImpl:()=>{throw new Error('must not fetch')},now:()=>now});r=await h(request());assert.equal(r.status,503);
}
console.log('24 assertions + upstream request checks passed');