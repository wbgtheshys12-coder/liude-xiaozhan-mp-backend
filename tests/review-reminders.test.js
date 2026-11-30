"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createServiceOrders,TERMS_VERSION,reviewSource}=require("../service-orders");
const {createReviewReminders}=require("../review-reminders");
function fixture(){
  let records=[];
  const orders=createServiceOrders({file:"fake",read:()=>structuredClone(records),write:(_,value)=>{records=structuredClone(value);return true;}});
  const create=(productId,document)=>orders.create("synthetic-owner",{productId,document,clientRequestId:"fake-"+productId,termsVersion:TERMS_VERSION,acceptedTerms:true,shareWithTeacher:true,snapshot:{document}});
  const pay=(order)=>orders.paid({id:order.id,productId:order.productId,amountFen:order.amountFen,paymentId:"signed-"+order.id});
  return {orders,create,pay};
}
test("failed group reminder is queued again without changing payment or sending recommendations",async()=>{
  const {orders,create,pay}=fixture(),letter=create("motivation_review"),recommendation=create("recommendation_10");
  pay(recommendation);pay(letter);
  assert.equal(orders.find(recommendation.id).reviewReminder,undefined);
  let time=120000,calls=0;
  const worker=createReviewReminders({orders,now:()=>time,env:{MP_DOCUMENT_GROUP_WEBHOOK_URL:"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fixture"},send:async()=>{if(++calls===1)throw new Error("test failure");}});
  assert.equal(await worker.tick(),false);
  assert.equal(orders.find(letter.id).status,"PAID");
  assert.equal(orders.find(letter.id).reviewReminder.state,"RETRYING");
  assert.equal(await worker.tick(),false);
  time+=30001;
  assert.equal(await worker.tick(),true);
  assert.equal(await worker.tick(),false);
  assert.equal(calls,2);
  assert.equal(orders.find(letter.id).reviewReminder.state,"SENT");
});
test("paid-order draft fallback never exports the public preview or expose a draft job to students",()=>{
  const {orders,create,pay}=fixture();
  const doc={type:"motivation",language:"en",form:{latinName:"Test User"},unreviewedDraft:"MOTIVATION LETTER\nSample\n\n— End of preview: first paragraph —"};
  const order=create("motivation_review",doc);
  assert.equal(reviewSource(order).full,"");
  assert.throws(()=>orders.startReviewDraft(order.id),/不能生成/);
  pay(order);
  const job=orders.startReviewDraft(order.id);
  assert.throws(()=>orders.startReviewDraft(order.id),/正在生成/);
  orders.finishReviewDraft(order.id,"obsolete-job","BAD");
  assert.equal(orders.find(order.id).reviewDraft.state,"GENERATING");
  orders.finishReviewDraft(order.id,job.jobId,"Private draft content");
  assert.equal(orders.publicOrder(orders.find(order.id),{staff:true}).draftState,"READY");
  const student=orders.publicOrder(orders.find(order.id));
  assert.equal(student.reviewDraft,undefined);
  assert.equal(student.snapshot,undefined);
});
test("simulation cannot use real payment or the real WeCom destination",async()=>{
  const {orders}=fixture();
  const item=orders.create("staff",{productId:"cv_review",clientRequestId:"sandbox-review",termsVersion:TERMS_VERSION,acceptedTerms:true,shareWithTeacher:true,snapshot:{}},{testMode:true});
  assert.throws(()=>orders.paid({id:item.id,productId:item.productId,amountFen:item.amountFen,paymentId:"real-payment"}),/环境/);
  assert.throws(()=>orders.bindCheckout(item.id,"alipay","test-app","test-seller"),/不可付款/);
  orders.simulatePaid("staff",item.id);
  const live="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=live";
  const sandbox="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=sandbox";
  const env={MP_DOCUMENT_GROUP_WEBHOOK_URL:live,MP_DOCUMENT_TEST_GROUP_WEBHOOK_URL:live};
  const send=async(url,message)=>{assert.equal(url,sandbox);assert.match(message.markdown.content,/内部测试.*未扣款/);};
  assert.equal(await createReviewReminders({orders,env,send}).tick(),false);
  assert.equal(await createReviewReminders({orders,env,send,testMode:true}).tick(),false);
  env.MP_DOCUMENT_TEST_GROUP_WEBHOOK_URL=sandbox;
  assert.equal(await createReviewReminders({orders,env,send,testMode:true}).tick(),true);
});
