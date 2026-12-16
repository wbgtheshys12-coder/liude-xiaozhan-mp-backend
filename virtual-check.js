'use strict';
const assert=require('node:assert/strict');
const {createJournal}=require('./cos-order-journal');
const {TERMS_VERSION}=require('./service-orders');
const {createReviewReminders}=require('./review-reminders');
module.exports=async function check(store,env,send,report){
  const root='private-orders/check/virtual-20261216-a/';
  const cos={active:true,assertUnversioned:()=>store.assertUnversioned(),
    putOnce:(k,b)=>store.putOnce(root+k,b),getBuffer:k=>store.getBuffer(root+k),
    remove:k=>store.remove(root+k),journalKeys:p=>store.journalKeys(root+p)};
  const secret=require('crypto').randomBytes(32).toString('hex');
  const open=async()=>{
    const journal=createJournal({cos,secret,options:{seed:async()=>[]}});
    await journal.init();
    return journal.orders;
  };
  await cos.assertUnversioned();
  await cos.putOnce('started',Buffer.from('1'));
  report('init');
  const orders=await open(),owner='virtual-staff';
  const worker=createReviewReminders({orders,testMode:true,env,send:async(url,msg)=>{
    assert.equal(url,env.MP_DOCUMENT_TEST_GROUP_WEBHOOK_URL);
    assert.match(msg.markdown.content,/内部测试.*未扣款/);
    msg.markdown.content=msg.markdown.content.split('[打开该订单]')[0]+'隔离测试，无需处理，不进入正式订单列表。';
    await send(url,msg);
  }});
  let count=0;
  for(const [productId,price] of [['recommendation_10',19900],['motivation_review',58800],['cv_review',19900]]){
    report(productId);
    const o=await orders.create(owner,{productId,termsVersion:TERMS_VERSION,acceptedTerms:true,shareWithTeacher:true,clientRequestId:'virtual-'+productId,snapshot:{}},{testMode:true});
    assert.equal(o.status,'AWAITING_PAYMENT');
    assert.equal(o.amountFen,price);
    const paid=await orders.simulatePaid(owner,o.id);
    assert.equal(paid.status,'PAID');
    assert.equal((await orders.simulatePaid(owner,o.id)).revision,paid.revision);
    if(productId==='recommendation_10')assert.equal(await worker.tick(),false);
    else {
      await orders.update(owner,o.id,{revision:paid.revision,status:'REVIEWING',note:'test'},true);
      if(await worker.tick()&&orders.find(o.id).reviewReminder.state==='SENT')count++;
    }
    const r=await orders.update(owner,o.id,{revision:orders.find(o.id).revision,status:'REFUND_REQUESTED',note:'test'},true);
    assert.equal(r.status,'REFUND_REQUESTED');
    assert.equal((await orders.cancelTestOrder(owner,o.id,{revision:r.revision,confirmed:true})).status,'TEST_CANCELED');
  }
  report('recovery');
  const restored=(await open()).list();
  assert.equal(restored.length,3);
  assert.ok(restored.every(o=>o.testMode&&o.status==='TEST_CANCELED'));
  report('passed-notices-'+count);
  for(const name of await cos.journalKeys('private-orders/v1')){
    if(/^\d{12}\.bin$/.test(name))await cos.remove('private-orders/v1/'+name);
  }
};
