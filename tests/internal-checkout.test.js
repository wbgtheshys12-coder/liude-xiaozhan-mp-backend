const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'liude-checkout-test-'));
Object.assign(process.env,{PORT:'0',MP_DATA_DIR:dir,MP_COS_ENABLED:'false',WECHAT_APPID:'synthetic-app',WECHAT_SECRET:'synthetic-secret',MP_OPEN_LOGIN:'true',MP_ALLOW_DEV_LOGIN:'false',MP_OWNER_OPENIDS_JSON:'["owner-openid"]',MP_ADMIN_OPENIDS_JSON:'["admin-openid"]',MP_TEACHER_OPENIDS_JSON:'{"a1":["teacher-openid"]}',MP_ADMIN_WEB_TOKEN:'synthetic-web-admin',MP_SERVICE_FRAMEWORK_VISIBLE:'false',MP_INTERNAL_TEST_CHECKOUT:'true',MP_ALIPAY_ENABLED:'false',MP_PAYMENT_ENABLED:'false',MP_DOCUMENT_GROUP_WEBHOOK_URL:'',MP_DOCUMENT_TEST_GROUP_WEBHOOK_URL:''});
const originalFetch=global.fetch;
global.fetch=(input,options)=>{
  const target=new URL(input);
  if(target.hostname==='api.weixin.qq.com')return Promise.resolve(new Response(JSON.stringify({openid:target.searchParams.get('js_code')+'-openid'})));
  if(target.hostname==='127.0.0.1')return originalFetch(input,options);
  throw new Error('Unexpected external test request');
};
const server=require('../server');
let base;
test.before(async()=>{if(!server.listening)await new Promise(resolve=>server.once('listening',resolve));base='http://127.0.0.1:'+server.address().port;});
test.after(async()=>{await new Promise(resolve=>server.close(resolve));global.fetch=originalFetch;fs.rmSync(dir,{recursive:true,force:true});});
async function call(route,token,body){
  const response=await originalFetch(base+route,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});
  return {status:response.status,body:await response.json()};
}
const login=async code=>(await call('/api/mp/user/login',null,{code})).body.token;
test('student preview isolates each administrator and cannot transact',async()=>{
  const preview=code=>call('/api/mp/user/login',null,{code,studentPreview:true});
  for(const code of ['teacher','student'])assert.equal((await preview(code)).status,403);
  const a=(await preview('admin')).body;
  assert.equal(a.studentPreview,true);
  assert.ok(a.token && a.user.storageKey);
  assert.equal(a.isAdmin,false);
  assert.equal(a.user.storageKey,(await preview('admin')).body.user.storageKey);
  assert.notEqual(a.user.storageKey,(await preview('owner')).body.user.storageKey);
  const normal=(await call('/api/mp/user/login',null,{code:'admin'})).body;
  assert.notEqual(normal.user.storageKey,a.user.storageKey);
  assert.equal(normal.isPlatformAdmin,true);
  assert.equal((await call('/api/mp/services/catalog',a.token)).body.internalTestCheckout,false);
  assert.equal((await call('/api/mp/admin/service-orders',a.token)).status,403);
  for(const path of ['payment/admin-settlement','payment/admin-penny','service-orders','service-orders/simulate-payment','booking','booking-request','posts/submit','messages'])
    assert.equal((await call('/api/mp/'+path,a.token,{})).status,403);
});
const orderPath='/api/mp/service-orders',simulate=orderPath+'/simulate-payment',catalog='/api/mp/services/catalog';
test('only verified staff mini-program accounts can simulate their own order; no gateway link or trade is created',async()=>{
  const [owner,admin,teacher,student]=await Promise.all(['owner','admin','teacher','student'].map(login));
  assert.equal((await call(catalog)).body.visible,false);
  for(const staff of [owner,admin,teacher]){
    const offers=(await call(catalog,staff)).body;
    assert.equal(offers.internalTestCheckout,true);
    assert.ok(offers.plans.every(plan=>plan.checkoutEnabled));
    assert.equal(offers.enabled,false);
  }
  assert.equal((await call(catalog,student)).body.internalTestCheckout,false);
  assert.equal((await call(catalog,'synthetic-web-admin')).body.internalTestCheckout,false);
  assert.equal((await call('/api/mp/payment/create',owner,{productId:'document_full'})).status,400);
  const termsVersion=(await call(catalog,owner)).body.termsVersion;
  const body={productId:'motivation_review',clientRequestId:'simulation-letter-order',termsVersion,acceptedTerms:true,shareWithTeacher:true,snapshot:{document:{type:'motivation',language:'en',form:{latinName:'Fictional Tester',targetProgram:'Example Programme'}}}};
  assert.equal((await call(orderPath,student,{...body,testMode:true})).status,403);
  const real=(await call(orderPath,student,body)).body.order;
  assert.equal(real.testMode,undefined);
  const order=(await call(orderPath,owner,body)).body.order;
  assert.equal(order.testMode,true);
  assert.equal(order.status,'AWAITING_PAYMENT');
  assert.equal((await call(simulate,owner,{id:order.id})).status,400);
  assert.equal((await call(simulate,student,{id:real.id,confirmed:true})).status,403);
  assert.equal((await call(simulate,admin,{id:order.id,confirmed:true})).status,404);
  const checkout=(await call(orderPath+'/checkout',owner,{id:order.id})).body;
  assert.equal(checkout.provider,'internal-test');
  assert.equal(checkout.amountFen,58800);
  assert.equal(checkout.checkoutUrl,undefined);
  const paid=(await call(simulate,owner,{id:order.id,confirmed:true})).body.order;
  assert.equal(paid.status,'PAID');
  assert.equal(paid.paymentId,'internal-test:'+order.id);
  assert.equal((await call(simulate,owner,{id:order.id,confirmed:true})).body.order.revision,paid.revision);
  assert.equal((await call('/api/mp/admin/payment-orders','synthetic-web-admin')).body.records.length,0);
  const previous=process.env.MP_INTERNAL_TEST_CHECKOUT;
  try{
    process.env.MP_INTERNAL_TEST_CHECKOUT='false';
    assert.equal((await call(orderPath,owner)).body.records.some(o=>o.id===order.id),false);
    assert.equal((await call(orderPath+'/draft?id='+order.id,owner)).status,404);
    assert.equal((await call(orderPath+'/refund-request',owner,{id:order.id,confirmed:true,reason:'test',revision:paid.revision})).status,404);
  }finally{
    if(previous===undefined)delete process.env.MP_INTERNAL_TEST_CHECKOUT;
    else process.env.MP_INTERNAL_TEST_CHECKOUT=previous;
  }
});
test('simulated extended recommendation is scoped to owner and consumed only once',async()=>{
  const owner=await login('owner'),student=await login('student');
  const termsVersion=(await call(catalog,owner)).body.termsVersion;
  const body={recommendationCount:10,major:'Mechanical engineering',targetField:'Mechanical engineering'};
  assert.equal((await call('/api/mp/recommend',owner,body)).status,402);
  const order=(await call(orderPath,owner,{productId:'recommendation_10',clientRequestId:'simulation-recommendation-order',termsVersion,acceptedTerms:true,shareWithTeacher:true,snapshot:{}})).body.order;
  assert.equal((await call(simulate,owner,{id:order.id,confirmed:true})).status,200);
  assert.equal((await call('/api/mp/payment/status',owner)).body.testRecommendationReady,true);
  assert.equal((await call('/api/mp/recommend',student,body)).status,402);
  const result=await call('/api/mp/recommend',owner,body);
  assert.equal(result.status,200);
  assert.equal(result.body.internalTest,true);
  assert.equal(result.body.recommendations.length,10);
  assert.equal((await call('/api/mp/recommend',owner,body)).status,402);
  assert.equal((await call('/api/mp/payment/status',owner)).body.testRecommendationReady,false);
  const adminWeb='synthetic-web-admin',adminCancel='/api/mp/admin/service-orders/cancel-test';
  const selfCancel=orderPath+'/cancel-test';
  const latest=(await call(orderPath,owner)).body.records.find(item=>item.id===order.id);
  const cancellation={id:order.id,revision:latest.revision,confirmed:true};
  assert.equal((await call(selfCancel,owner,cancellation)).body.order.status,'TEST_CANCELED');
  assert.equal((await call('/api/mp/payment/status',owner)).body.testRecommendationReady,false);
  assert.equal((await call(simulate,owner,{id:order.id,confirmed:true})).status,409);
  const second=(await call(orderPath,owner,{productId:'recommendation_10',clientRequestId:'simulation-recommendation-next',termsVersion,acceptedTerms:true,shareWithTeacher:true,snapshot:{}})).body.order;
  assert.notEqual(second.id,order.id);
  assert.equal((await call(simulate,owner,{id:second.id,confirmed:true})).status,200);
  assert.equal((await call('/api/mp/recommend',owner,body)).body.recommendations.length,10);
  const firstInOrder=(await call('/api/mp/admin/student-dossiers',adminWeb)).body.records.find(item=>item.orderId===order.id);
  assert.equal(firstInOrder,undefined);
  assert.equal((await call('/api/mp/admin/student-dossiers?id='+order.id,adminWeb)).status,404);
  assert.equal((await call('/api/mp/admin/student-dossiers?id='+second.id,adminWeb)).status,200);
  // A privileged web operator cannot use the student's route.
  assert.equal((await call(selfCancel,adminWeb,cancellation)).status,403);
  assert.equal((await call(adminCancel,owner,cancellation)).status,403);
});

test('cancellation is limited to the appropriate admins and never touches formal orders',async()=>{
  const [owner,admin,teacher,student]=await Promise.all(['owner','admin','teacher','student'].map(login));
  const web='synthetic-web-admin',webPath='/api/mp/admin/service-orders/cancel-test',selfPath=orderPath+'/cancel-test';
  const termsVersion=(await call(catalog,owner)).body.termsVersion;
  const body={productId:'motivation_review',clientRequestId:'cancellation-fixture',termsVersion,acceptedTerms:true,shareWithTeacher:true,snapshot:{document:{type:'motivation',language:'en',form:{latinName:'Fictional Tester',targetProgram:'Example Programme'}}}};
  const live=(await call(orderPath,student,body)).body.order;
  const draft=(await call(orderPath,owner,body)).body.order;
  const paid=(await call(simulate,owner,{id:draft.id,confirmed:true})).body.order;
  const request={id:paid.id,revision:paid.revision,confirmed:true};
  assert.equal((await call(orderPath,owner)).body.canCancelTestOrders,true);
  assert.equal((await call(orderPath,teacher)).body.canCancelTestOrders,false);
  assert.equal((await call(selfPath,null,request)).status,401);
  assert.equal((await call(selfPath,student,request)).status,403);
  assert.equal((await call(selfPath,teacher,request)).status,403);
  assert.equal((await call(selfPath,admin,request)).status,404);
  assert.equal((await call(webPath,web,{id:live.id,revision:live.revision,confirmed:true})).status,403);
  assert.equal((await call(webPath,web,{...request,revision:0})).status,409);
  assert.equal((await call(webPath,web,{...request,confirmed:false})).status,400);
  const canceled=(await call(webPath,web,request)).body.order;
  assert.equal(canceled.status,'TEST_CANCELED');
  assert.ok(canceled.testCanceledAt);
  assert.equal(canceled.testCancellation,undefined);
  assert.equal((await call(webPath,web,request)).body.order.revision,canceled.revision);
  const after=(await call('/api/mp/admin/service-orders',web)).body.records;
  assert.equal(after.find(item=>item.id===paid.id).reviewReminder.state,'CANCELED');
  assert.equal(after.find(item=>item.id===live.id).status,live.status);
  assert.equal((await call(orderPath+'/checkout',owner,{id:paid.id})).status,409);
  assert.equal((await call('/api/mp/admin/service-orders/draft?id='+paid.id,web)).status,404);
  assert.equal((await call(orderPath+'/reviewed-file?id='+paid.id,owner)).status,404);
});
