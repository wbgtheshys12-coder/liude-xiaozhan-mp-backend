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
});
