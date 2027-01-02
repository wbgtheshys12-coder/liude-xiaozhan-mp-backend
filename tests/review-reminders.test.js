"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createServiceOrders,TERMS_VERSION,CONTACT_REMINDER_VERSION,reviewSource}=require("../service-orders");
const {createReviewReminders}=require("../review-reminders");
test("WeChat selection notifies once after delivery without disclosing profile",async()=>{
  const {orders,create}=fixture(),o=create("recommendation_10");
  orders.bindCheckout(o.id,"wechat","app","seller");
  orders.paid({id:o.id,amountFen:o.amountFen,productId:o.productId,paymentId:"wx:123"});
  orders.change(o.id,row=>{row.status="DELIVERED";});
  const sent=[];
  const worker=createReviewReminders({orders,env:{MP_DOCUMENT_GROUP_WEBHOOK_URL:"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fixture"},send:async(_,m)=>sent.push(m.markdown.content)});
  await worker.tick();await worker.tick();
  assert.equal(sent.length,1);
  assert.match(sent[0],/选校待联系/);
  assert.ok(sent[0].includes(o.id));
  assert.doesNotMatch(sent[0],/初稿|synthetic-owner/);
  const contact=()=>orders.contact(o.id,orders.find(o.id).revision,'staff','hello',row=>row.owner==='synthetic-owner');
  assert.ok(contact().reviewContact);
  assert.throws(contact,/已发起联系/);
  orders.change(o.id,row=>{row.status='REFUNDED';});
  assert.throws(contact,/状态已变化/);
});
test("shared support group excludes contact details and rejects test destination",async()=>{
  const {orders,create,pay}=fixture();
  const o=create("cv_review");
  pay(o);
  orders.change(o.id,row=>{
    row.contactReminderConsent={version:CONTACT_REMINDER_VERSION,acceptedAt:"yes"};
    row.snapshot={profile:{name:"PRIVATE",phone:"123456789"}};
  });
  const url="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fixture";
  const sent=[];
  const opts={orders,summaryOnly:true,env:{MP_DOCUMENT_GROUP_WEBHOOK_URL:url},send:async(_,m)=>sent.push(m.markdown.content)};
  assert.equal(await createReviewReminders(opts).tick(),true);
  assert.doesNotMatch(sent[0],/PRIVATE|123456789|姓名|电话/);
  opts.env.MP_DOCUMENT_TEST_GROUP_WEBHOOK_URL=url;
  assert.equal(createReviewReminders(opts).configured(),false);
  assert.equal(createReviewReminders({...opts,testMode:true}).configured(),false);
});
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
  const item=orders.create("staff",{productId:"cv_review",clientRequestId:"sandbox-review",termsVersion:TERMS_VERSION,acceptedTerms:true,shareWithTeacher:true,contactReminderConsent:true,contactReminderVersion:CONTACT_REMINDER_VERSION,snapshot:{profile:{name:"NEVER_SEND_REAL_TEST_CONTACT",email:"staff-test@example.invalid"}}},{testMode:true});
  assert.equal(item.contactReminderConsent,undefined);
  assert.throws(()=>orders.paid({id:item.id,productId:item.productId,amountFen:item.amountFen,paymentId:"real-payment"}),/环境/);
  assert.throws(()=>orders.bindCheckout(item.id,"alipay","test-app","test-seller"),/不可付款/);
  orders.simulatePaid("staff",item.id);
  const live="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=live";
  const sandbox="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=sandbox";
  const env={MP_DOCUMENT_GROUP_WEBHOOK_URL:live,MP_DOCUMENT_TEST_GROUP_WEBHOOK_URL:live};
  const send=async(url,message)=>{
    assert.equal(url,sandbox);
    assert.match(message.markdown.content,/内部测试.*未扣款/);
    assert.match(message.markdown.content,/姓名：样例学生（虚构）/);
    assert.match(message.markdown.content,/邮箱：student@example\.invalid/);
    assert.doesNotMatch(message.markdown.content,/NEVER_SEND_REAL_TEST_CONTACT/);
  };
  assert.equal(await createReviewReminders({orders,env,send}).tick(),false);
  assert.equal(await createReviewReminders({orders,env,send,testMode:true}).tick(),false);
  env.MP_DOCUMENT_TEST_GROUP_WEBHOOK_URL=sandbox;
  assert.equal(await createReviewReminders({orders,env,send,testMode:true}).tick(),true);
});

test("live reminders share only the contact summary with current, explicit order consent",async()=>{
  const {orders,pay}=fixture();
  const version=orders.catalog().contactReminderVersion;
  assert.equal(version,CONTACT_REMINDER_VERSION);
  const snapshot={
    profile:{name:"样例学生\n<@all>",school:"示例大学",major:"示例专业",phone:"+49 30 555 0100",preferredContact:"phone",applicationLevel:"硕士"},
    document:{form:{email:"demo+review@example.invalid",targetProgram:"示例项目 [text](https://example.invalid/file)",birthInfo:"DO_NOT_SHARE_BIRTHDATE"},unreviewedDraft:"DO_NOT_SHARE_DRAFT"},
    note:"DO_NOT_SHARE_ORDER_NOTE",
    transcript:"DO_NOT_SHARE_TRANSCRIPT"
  };
  const make=(key,extra={})=>orders.create("synthetic-student",{
    productId:"motivation_review",clientRequestId:key,termsVersion:TERMS_VERSION,acceptedTerms:true,
    shareWithTeacher:true,snapshot,...extra
  });
  const granted=make("live-granted",{contactReminderConsent:true,contactReminderVersion:version});
  const notGranted=make("live-declined");
  const stale=make("live-old-version",{contactReminderConsent:true,contactReminderVersion:"stale"});
  assert.ok(granted.contactReminderConsent.acceptedAt);
  assert.equal(notGranted.contactReminderConsent,undefined);
  assert.equal(stale.contactReminderConsent,undefined);
  for (const order of [granted,notGranted,stale]) pay(order);
  const messages=[];
  const worker=createReviewReminders({
    orders,env:{MP_DOCUMENT_GROUP_WEBHOOK_URL:"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=live-fixture"},
    send:async(_,message)=>messages.push(message.markdown.content)
  });
  for (let i=0;i<3;i++) assert.equal(await worker.tick(),true);
  assert.equal(await worker.tick(),false);
  assert.match(messages[0],/姓名：样例学生 ＜@all＞/);
  assert.match(messages[0],/电话：\+49 30 555 0100/);
  assert.match(messages[0],/邮箱：demo\+review@example\.invalid/);
  assert.match(messages[0],/首选联系：电话/);
  assert.match(messages[0],/示例大学[\s\S]*示例专业[\s\S]*硕士[\s\S]*示例项目/);
  assert.doesNotMatch(messages[0],/DO_NOT_SHARE|<@all>|example\.invalid\/file/);
  assert.ok(messages[0].includes("/admin#payments/"+granted.id));
  for (const message of messages.slice(1)) {
    assert.match(message,/联系资料请登录后台查看/);
    assert.doesNotMatch(message,/姓名|demo\+review|示例大学|DO_NOT_SHARE/);
  }
});
