const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'service-acceptance-'));
fs.mkdirSync(path.join(dir,'zh-en'));
Object.assign(process.env,{PORT:'0',MP_DATA_DIR:dir,MP_COS_ENABLED:'false',WECHAT_APPID:'fixture',WECHAT_SECRET:'fixture',
  MP_OPEN_LOGIN:'true',MP_ALLOW_DEV_LOGIN:'false',MP_OWNER_OPENIDS_JSON:'["staff"]',MP_ADMIN_WEB_TOKEN:'fixture-web-admin',
  MP_PAYMENT_ENABLED:'false',MP_SERVICE_PAYMENT_PROVIDER:'wechat',MP_INTERNAL_TEST_CHECKOUT:'true',MP_ALIPAY_ENABLED:'false',
  MP_DOCUMENT_TEST_GROUP_WEBHOOK_URL:'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fixture',
  MP_DOCUMENT_GROUP_WEBHOOK_URL:'',MP_DOCUMENT_TRANSLATION_MODE:'offline',MP_OFFLINE_MODEL_DIR:dir});
process.env.MP_DOCUMENT_DOWNLOAD_FREE='false';
function wordXml(bytes){
  const start=bytes.readUInt32LE(bytes.lastIndexOf(Buffer.from('504b0506','hex'))+16);
  for(let i=start;bytes.readUInt32LE(i)===0x02014b50;){
    const n=bytes.readUInt16LE(i+28);
    if(bytes.toString('utf8',i+46,i+46+n)==='word/document.xml'){
      const local=bytes.readUInt32LE(i+42);
      const offset=local+30+bytes.readUInt16LE(local+26)+bytes.readUInt16LE(local+28);
      const data=bytes.subarray(offset,offset+bytes.readUInt32LE(i+20));
      return (bytes.readUInt16LE(i+10)===8?require('node:zlib').inflateRawSync(data):data).toString();
    }
    i+=46+n+bytes.readUInt16LE(i+30)+bytes.readUInt16LE(i+32);
  }
  assert.fail('Missing document.xml');
}
async function pdfText(bytes){
  const pdf=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task=pdf.getDocument({data:new Uint8Array(bytes),verbosity:0});
  try{
    const doc=await task.promise;let out='';
    for(let i=1;i<=doc.numPages;i++)out+=(await (await doc.getPage(i)).getTextContent()).items.map(v=>v.str).join(' ');
    return out;
  }finally{await task.destroy();}
}
const notices=[],http=global.fetch;
global.fetch=async(url,opt)=>{
  const u=new URL(url);
  if(u.hostname==='api.weixin.qq.com')return Response.json({openid:u.searchParams.get('js_code')});
  if(u.href===process.env.MP_DOCUMENT_TEST_GROUP_WEBHOOK_URL){
    const message=JSON.parse(opt.body);
    notices.push((message.markdown||message.text).content);
    return Response.json({errcode:0});
  }
  throw Error('No external network allowed');
};
// Already translated fixtures: stub only the Python subprocess, not document composition.
const offline=require('../offline-document-translation'),factory=offline.createOfflineTranslator;
offline.createOfflineTranslator=()=>factory({spawnImpl(){
  const {EventEmitter}=require('node:events'),child=new EventEmitter();
  child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.stdin=new EventEmitter();
  child.stdin.end=input=>{child.stdout.emit('data',JSON.stringify(JSON.parse(input).fields));child.emit('close',0);};
  return child;
}});
const server=require('../server');
test.after(async()=>{await new Promise(r=>server.close(r));global.fetch=http;fs.rmSync(dir,{recursive:true,force:true});});
test('student preview and ordinary student: free recommendations and limited bilingual exports',async()=>{
  if(!server.listening)await new Promise(r=>server.once('listening',r));
  const root='http://127.0.0.1:'+server.address().port+'/api/mp/';
  for(const studentPreview of [true,false]){
    let token='';
    async function call(route,body,status=200){
      const response=await http(root+route,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
      assert.equal(response.status,status,route+' returned '+response.status);
      return response.json();
    }
    const session=await call('user/login',{code:studentPreview?'staff':'ordinary-fixture',studentPreview});
    token=session.token;
    assert.equal(Boolean(session.studentPreview),studentPreview);
    const catalog=await call('services/catalog');
    assert.equal(catalog.internalTestCheckout,false);
    assert.equal(catalog.enabled,false);
    const fields={major:'Mechanical engineering',targetField:'Mechanical engineering'};
    const free=await call('recommend',{...fields,recommendationCount:2});
    assert.equal(free.recommendations.length,2);
    for (const recommendationCount of [undefined,3,6]) {
      const legacy=await call('recommend',{...fields,recommendationCount});
      assert.equal(legacy.recommendations.length,2);
    }
    await call('recommend',{...fields,recommendationCount:10},402);
    for(const toolKey of ['motivation','cv'])for(const language of ['en','de']){
      const form={latinName:'Private Tester',email:'privatefixture@example.invalid',schoolMajor:'Example University',targetProgram:'Mechanical Engineering',careerPlan:'I plan to design motors.',education:'2021-09 – present | Beispiel Hochschule',skills:'ConfidentialCAD'};
      const body={toolKey,language,form,translationProvider:'offline',documentTranslationConsent:true};
      const {jobId}=await call('material-draft',body,202);
      const {result}=await call('document-draft-jobs/'+jobId);
      assert.equal(result.preview,true);
      const visible=[result.draft];
      for(const format of ['word','pdf']){
        const file=await call('document/'+format,{...body,preview:false,fullAccess:true});
        assert.equal(file.preview,true);
        const bytes=Buffer.from(file.contentBase64,'base64');
        visible.push(format==='word'?wordXml(bytes):await pdfText(bytes));
      }
      for(const content of visible){
        assert.match(content,toolKey==='cv'?/Beispiel/:/Example/);
        assert.doesNotMatch(content,/Private Tester|privatefixture|ConfidentialCAD/);
      }
    }
    assert.deepEqual((await call('service-orders')).records,[]);
  }
});
test('simulated buyer: recommendations, both Word drafts, dossier, contact, marked delivery and private downloads',async()=>{
  if(!server.listening)await new Promise(r=>server.once('listening',r));
  const root='http://127.0.0.1:'+server.address().port+'/api/mp/';
  const admin='fixture-web-admin',orders='service-orders',manage='admin/'+orders;
  async function req(route,key,body,expected=200,binary=false){
    const res=await http(root+route,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
    if(res.status!==expected)assert.fail(route+' '+res.status+' '+(await res.text()).slice(0,200));
    return binary?Buffer.from(await res.arrayBuffer()):res.json();
  }
  const login=async code=>(await req('user/login','',{code})).token;
  const buyer=await login('staff'),other=await login('stranger');
  const {termsVersion}=await req('services/catalog',buyer);
  const records=async key=>(await req(key===admin?manage:orders,key)).records;
  const profile={name:'Fixture Student',email:'demo@example.invalid'};
  async function buy(productId,document){
    const {order}=await req(orders,buyer,{productId,termsVersion,acceptedTerms:true,shareWithTeacher:true,clientRequestId:'accept-'+productId,snapshot:{profile,document}});
    const id=order.id;
    if(document)await req(orders+'/draft?id='+id,buyer,null,404);
    assert.equal((await req(orders+'/checkout',buyer,{id})).provider,'internal-test');
    const paid=await req(orders+'/simulate-payment',buyer,{id,confirmed:true});
    assert.equal(paid.order.status,'PAID');
    return id;
  }
  const input={major:'Mechanical engineering',targetField:'Mechanical engineering',recommendationCount:10};
  assert.equal((await req('recommend',buyer,{...input,recommendationCount:2})).recommendations.length,2);
  const rid=await buy('recommendation_10');
  const result=await req('recommend',buyer,input);
  assert.equal(result.recommendations.length,10);
  assert.deepEqual((await records(buyer))[0].recommendationResult,result.recommendations);
  await req('recommend',buyer,input,402);
  const dossier=async()=>(await req('admin/student-dossiers?id='+rid,admin)).dossier;
  assert.equal((await dossier()).recommendation,null);
  await req(orders+'/recommendation',buyer,{id:rid,recommendation:result,shareWithTeacher:true});
  const form={latinName:'Fixture Student',targetProgram:'Mechanical Engineering',schoolMajor:'Example University',careerPlan:'I plan to design motors.',education:'2021-09 – 2025-07 | Beispiel Hochschule',skills:'CAD'};
  for(const type of ['motivation','cv']){
    const language=type==='cv'?'de':'en';
    const details={...form,education:'2021-09 – present | Beispiel Hochschule',email:'privatefixture@example.invalid'};
    const body={toolKey:type,language,form:details,translationProvider:'offline',documentTranslationConsent:true};
    assert.equal((await req('material-access',other,null,402)).allowed,false);
    const {jobId}=await req('material-draft',other,body,202);
    await req('document-draft-jobs/'+jobId,buyer,null,404);
    const {result:preview}=await req('document-draft-jobs/'+jobId,other);
    assert.equal(preview.preview,true);
    assert.doesNotMatch(JSON.stringify(preview),/privatefixture|Fixture Student|sourceReview/);
    assert.match(preview.draft,type==='cv'?/Beispiel/:/Example/);
    for(const format of ['word','pdf']){
      const file=await req('document/'+format,other,{...body,preview:false,fullAccess:true});
      assert.equal(file.preview,true);
      const bytes=Buffer.from(file.contentBase64,'base64');
      const text=format==='word'?wordXml(bytes):await pdfText(bytes);
      assert.doesNotMatch(text,/privatefixture|Fixture Student/);
      assert.match(text,type==='cv'?/Beispiel/:/Example/);
    }
    const id=await buy(type+'_review',{type,language,form:details,unreviewedDraft:preview.draft});
    assert.match(wordXml(await req(orders+'/draft?id='+id,buyer,null,200,true)),/privatefixture/);
    assert.equal((await req('material-access',buyer,null,402)).allowed,false);
    const draft='/draft?id='+id;
    const item=async()=>(await records(admin)).find(o=>o.id===id);
    assert.equal((await item()).draftState,'READY');
    const deadline=Date.now()+12000;
    while(!notices.some(msg=>msg.includes(id))&&Date.now()<deadline)await new Promise(r=>setTimeout(r,100));
    assert.ok(notices.some(msg=>msg.includes(id)&&msg.includes('内部测试')));
    assert.equal((await item()).reviewReminder.state,'SENT');
    for(const [route,key] of [[manage,admin],[orders,buyer]])assert.equal((await req(route+draft,key,null,200,true)).subarray(0,2).toString(),'PK');
    await req(orders+draft,other,null,404);
    await req(manage,admin,{id,revision:(await item()).revision,status:'REVIEWING',note:'Review'});
    await req(manage+'/contact',admin,{id,revision:(await item()).revision,message:'Please confirm dates'});
    const pdf=new (require('pdfkit'))(),chunks=[];
    const done=new Promise(resolve=>pdf.on('end',resolve));
    pdf.on('data',b=>chunks.push(b));pdf.text('Reviewed fixture: '+type);pdf.end();await done;
    const bytes=Buffer.concat(chunks);
    const delivery=await http(root+manage+'/deliver?id='+id+'&revision='+(await item()).revision,{method:'POST',headers:{Authorization:'Bearer '+admin,'Content-Type':'application/pdf','X-Review-Marked':'yes','X-Review-Note':'Reviewed'},body:bytes});
    const receipt=await delivery.json();
    assert.equal(receipt.order?.status,'DELIVERED',JSON.stringify(receipt.error));
    assert.equal(receipt.noticeSent,true);
    const url=orders+'/reviewed-file?id='+id;
    assert.deepEqual(await req(url,buyer,null,200,true),bytes);
    await req(url,other,null,404);
  }
  const d=await dossier();
  assert.equal(d.orders.length,3);assert.equal(d.documents.length,2);
  assert.ok(d.documents.every(doc=>doc.draft.includes('Fixture Student')&&!doc.draft.includes('End of preview')));
  assert.equal(d.recommendation.recommendations.length,10);
  assert.equal(notices.length,2);
  const messages=(await req('messages',buyer)).records;
  assert.equal(messages.filter(m=>m.content.includes('主动联系')).length,2);
  for(const doc of d.documents)assert.ok(messages.some(m=>m.reviewOrderId===doc.orderId&&m.content.includes('已交付')));
  assert.ok(!(await req('messages',other)).records.some(m=>m.reviewOrderId));
  for(const doc of d.documents){
    const id=doc.orderId,order=(await records(buyer)).find(o=>o.id===id);
    const apply=orders+'/refund-request',decision=manage+'/refund-decision';
    const data={id,revision:order.revision,confirmed:true,reason:'Wrong course'};
    await req(apply,other,data,404);
    await req(apply,buyer,{...data,reason:'   '},400);
    const pending=await req(apply,buyer,data);
    await req(apply,buyer,data,409);
    assert.equal(pending.order.status,'REFUND_REQUESTED');
    for(const name of ['draft','reviewed-file'])await req(orders+'/'+name+'?id='+id,buyer,null,404);
    const deadline=Date.now()+10000;
    while(!notices.some(msg=>msg.includes(id)&&msg.includes('Wrong course'))&&Date.now()<deadline)await new Promise(r=>setTimeout(r,100));
    assert.ok(notices.some(msg=>msg.includes(id)&&msg.includes('Wrong course')&&msg.includes('模拟退款')));
    const current=(await records(admin)).find(o=>o.id===id);
    const approve={id,revision:current.revision,confirmed:true,action:'approve',amountFen:order.amountFen,reply:'Reviewed'};
    await req(decision,buyer,approve,403);
    await req(decision,admin,{...approve,amountFen:0},400);
    const approved=await req(decision,admin,approve);
    assert.equal(approved.order.status,'REFUNDED');
    await req(decision,admin,approve,409);
    for(const name of ['draft','reviewed-file'])await req(orders+'/'+name+'?id='+id,buyer,null,404);
  }
});
