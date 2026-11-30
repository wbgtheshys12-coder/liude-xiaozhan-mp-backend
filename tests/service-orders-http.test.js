const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'liude-services-'));
Object.assign(process.env,{PORT:'0',MP_DATA_DIR:dir,MP_COS_ENABLED:'false',MP_ALLOW_DEV_LOGIN:'true',MP_OPEN_LOGIN:'true',MP_DEV_OPENID:'service-test-a',MP_ADMIN_WEB_TOKEN:'fictional-service-admin',MP_PAYMENT_ENABLED:'false',MP_SERVICE_CHECKOUT_ENABLED:'false',MP_BOOKING_NOTIFY_ENABLED:'false'});
const server=require('../server');let base,token;
async function call(route,key,body){const res=await fetch(base+route,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(key?{Authorization:`Bearer ${key}`}:{})},body:body?JSON.stringify(body):undefined});return {status:res.status,data:await res.json()};}
test.before(async()=>{if(!server.listening)await new Promise(r=>server.once('listening',r));base='http://127.0.0.1:'+server.address().port;token=(await call('/api/mp/user/login','',{code:'fake'})).data.token;});
test('service endpoints keep payment closed, enforce roles, ignore client amount and cannot fake payment',async()=>{
  assert.equal((await call('/api/mp/service-orders')).status,401);
  assert.equal((await call('/api/mp/admin/service-orders',token)).status,403);
  const dossierUrl='/api/mp/admin/student-dossiers';
  assert.equal((await call(dossierUrl)).status,401);
  assert.equal((await call(dossierUrl,token)).status,403);
  assert.deepEqual((await call(dossierUrl,'fictional-service-admin')).data.records,[]);
  const catalog=(await call('/api/mp/services/catalog')).data;assert.equal(catalog.enabled,false);
  const result=await call('/api/mp/service-orders',token,{productId:'cv_review',clientRequestId:'service-http-001',termsVersion:catalog.termsVersion,acceptedTerms:true,shareWithTeacher:true,amountFen:1,snapshot:{name:'测试同学',document:{type:'cv',language:'en',form:{latinName:'Synthetic Student',education:'2021-09 – present | Example University'},unreviewedDraft:'CURRICULUM VITAE\n\nPERSONAL DETAILS\nName: Synthetic Student\n\nEDUCATION\n2021-09 – present | Example University'}}});
  assert.equal(result.status,200);assert.equal(result.data.order.amountFen,19900);
  const order=result.data.order;
  assert.equal((await call('/api/mp/admin/service-orders/draft?id='+order.id,'fictional-service-admin')).status,404);
  assert.equal((await call('/api/mp/service-orders/checkout',token,{id:order.id})).status,503);
  assert.ok(catalog.purchaseNoticeVersion);
  process.env.MP_SERVICE_FRAMEWORK_VISIBLE='true';
  try {
    assert.equal((await call('/api/mp/service-orders/checkout',token,{id:order.id})).status,409);
    assert.equal((await call('/api/mp/service-orders/checkout',token,{id:order.id,acceptedPurchaseTerms:true,purchaseNoticeVersion:'stale'})).status,409);
    assert.equal((await call('/api/mp/service-orders/checkout',token,{id:order.id,acceptedPurchaseTerms:true,purchaseNoticeVersion:catalog.purchaseNoticeVersion})).status,503);
  } finally { delete process.env.MP_SERVICE_FRAMEWORK_VISIBLE; }
  assert.equal((await call('/api/mp/admin/service-orders','fictional-service-admin',{id:order.id,revision:1,status:'PAID',note:'假付款'})).status,409);
  assert.equal((await call('/api/mp/admin/service-orders','fictional-service-admin')).data.records.length,1);
});
test('paid review order: teacher initiates contact, uploads labelled PDF, only student can fetch it',async()=>{
  const admin='fictional-service-admin',url='/api/mp/admin/service-orders';
  const file=path.join(dir,'service-orders.jsonl');
  // Seed a synthetic verified order locally; the HTTP routes still cannot mark a payment as paid.
  const seed=JSON.parse(fs.readFileSync(file,'utf8').trim());
  seed.status='PAID';seed.paymentId='fixture:synthetic';
  fs.writeFileSync(file,JSON.stringify(seed)+'\n');
  const id=seed.id, ownerFile='/api/mp/service-orders/reviewed-file?id='+encodeURIComponent(id);
  const draftUrl=url+'/draft?id='+encodeURIComponent(id);
  assert.equal((await call(draftUrl)).status,401);
  assert.equal((await call(draftUrl,token)).status,403);
  const word=await fetch(base+draftUrl,{headers:{Authorization:'Bearer '+admin}});
  assert.equal(word.status,200);
  assert.match(word.headers.get('content-type'),/wordprocessingml/);
  assert.equal(Buffer.from(await word.arrayBuffer()).subarray(0,2).toString(),'PK');
  assert.equal((await call(ownerFile,token)).status,404);
  assert.equal((await call(url,admin,{id,revision:1,status:'REVIEWING',note:'开始审核'})).status,200);
  assert.equal((await call(url+'/contact',token,{id,revision:2,message:'请确认学校'})).status,403);
  const pdf=Buffer.from('%PDF-1.4\nSynthetic marked test fixture\n%%EOF\n');
  async function upload(revision,body=pdf,marked='yes'){
    return fetch(base+url+'/deliver?'+new URLSearchParams({id,revision}),{method:'POST',headers:{Authorization:'Bearer '+admin,'Content-Type':'application/pdf','X-Review-Note':encodeURIComponent('核对了学位和时间线'),'X-Review-Marked':marked},body});
  }
  assert.equal((await upload(2)).status,409);
  assert.equal((await call(url+'/contact',admin,{id,revision:2,message:'请确认学校'})).status,200);
  assert.match((await call('/api/mp/messages',token)).data.records[0].content,/主动联系.*请确认学校/);
  assert.equal((await upload(3,pdf,'no')).status,400);
  assert.equal((await upload(3,Buffer.from('not a PDF'))).status,400);
  const delivered=await upload(3);
  assert.equal(delivered.status,200);
  const {order}=await delivered.json();
  assert.equal(order.status,'DELIVERED');
  assert.match(order.delivery.label,/人工核对/);
  assert.equal(order.delivery.key,undefined);
  assert.ok((await call('/api/mp/messages',token)).data.records.some(message=>message.content.includes('文书已交付')&&message.reviewOrderId===id));
  assert.equal((await call(ownerFile)).status,401);
  assert.equal((await call(ownerFile,admin)).status,404);
  const downloaded=await fetch(base+ownerFile,{headers:{Authorization:'Bearer '+token}});
  assert.equal(downloaded.status,200);
  assert.match(downloaded.headers.get('cache-control'),/no-store/);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),pdf);
  const recommendation={recommendations:[{university:'Example University',program:'Mechatronics',matchPercent:84}]};
  const sharePath='/api/mp/service-orders/recommendation';
  assert.equal((await call(sharePath,admin,{id,recommendation,shareWithTeacher:true})).status,404);
  assert.equal((await call(sharePath,token,{id,recommendation})).status,400);
  assert.equal((await call(sharePath,token,{id,recommendation,shareWithTeacher:true})).status,200);
  const dossiers='/api/mp/admin/student-dossiers';
  const compact=(await call(url+'?compact=1',admin)).data;
  assert.equal(compact.records[0].snapshot,undefined);
  assert.equal((await call(dossiers,admin)).data.records[0].count,1);
  const res=await fetch(base+dossiers+'?id='+id,{headers:{Authorization:'Bearer '+admin}});
  assert.equal(res.status,200);
  assert.match(res.headers.get('cache-control'),/no-store/);
  const {dossier}=await res.json();
  assert.equal(dossier.profile.name,'Synthetic Student');
  assert.match(dossier.documents[0].draft,/CURRICULUM VITAE/);
  assert.equal(dossier.recommendation.recommendations[0].program,'Mechatronics');
  assert.equal((await call(dossiers+'?id='+id,token)).status,403);
});
test.after(async()=>{await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
