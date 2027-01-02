'use strict';
const crypto = require('crypto');
const {normalizeSharedRecommendation,validPaidOrder} = require('./student-dossiers');
const TERMS_VERSION = '2026-11-29-v3';
const PURCHASE_NOTICE_VERSION = '2026-11-30-v1';
const CONTACT_REMINDER_VERSION = '文书群通知-v1';
const DISCLAIMER = '推荐和文书服务不代表德国高校官方意见，不承诺录取或签证结果。目标高校当期官网公布的申请条件、文书格式和截止时间优先。文书根据学生真实资料整理，须经核对后方可提交。';
const PLANS = [
  {id:'recommendation_10',title:'院校专业扩展推荐',amountFen:19900,scope:'单次最多10所；前2所免费，扩展推荐按单收费。',review:false},
  {id:'motivation_review',title:'动机信完整稿与老师核对',amountFen:58800,scope:'一篇动机信 ¥588 总价，包含人工核对及交付核对版，不按段收费。老师会主动联系；收费开放后仍可免费预览正文首段。',review:true},
  {id:'cv_review',title:'留德简历与老师核对',amountFen:19900,scope:'一份简历初稿及人工核对。老师会主动联系，核对教育、经历和时间线，并交付核对版。',review:true}
];
const PURCHASE_NOTICE = '购买仅包含订单列明的服务，不影响继续使用免费内容，也不影响依法享有的消费者权益。付款前请核对服务范围、金额和收款商家。';
const REVIEW_LABEL = '人工核对版 · 请申请人作最终确认';
function isReviewOrder(order) {return PLANS.some(plan=>plan.id===order?.productId && plan.review);}
const ACTIVE_REVIEW=['PAID','REVIEWING','NEEDS_INFO'];
function paidSelection(o){
  return o?.productId==='recommendation_10'&&!o.testMode&&o.checkoutProvider==='wechat'&&o.paymentId?.startsWith('wx:');
}
function canNotify(o){
  return (isReviewOrder(o)&&ACTIVE_REVIEW.includes(o.status))||(paidSelection(o)&&['PAID','DELIVERED'].includes(o.status));
}
const CANCELLABLE_TEST_STATES=new Set(['AWAITING_PAYMENT','PAID','REVIEWING','NEEDS_INFO','DELIVERED','REFUND_REQUESTED']);
function reviewSource(order) {
  const doc=order?.snapshot?.document, tool=order?.productId==='cv_review'?'cv':'motivation';
  if(!doc||doc.type!==tool||!['de','en'].includes(doc.language)||!doc.form||typeof doc.form!=='object'||Array.isArray(doc.form))return null;
  const clean=typeof doc.unreviewedDraft==='string'?doc.unreviewedDraft.trim():'';
  const expected=tool==='cv'?(doc.language==='de'?'LEBENSLAUF':'CURRICULUM VITAE'):(doc.language==='de'?'MOTIVATIONSSCHREIBEN':'MOTIVATION LETTER');
  const full=clean.split(/\r?\n/,1)[0].trim().toUpperCase()===expected && clean.length>expected.length && clean.length<=30000
    && !/\b(?:es tut mir leid|as an ai|als ki-modell|i am sorry)\b/i.test(clean)
    && !/end of preview|ende der vorschau|preview ends here|付费前预览|[\u3400-\u9fff]/i.test(clean) ? clean.slice(0,30000) : '';
  return {tool,language:doc.language,form:doc.form,full};
}
function createServiceOrders({read,write,file,enabled=()=>false}) {
  const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode});};
  const all=()=>read(file);
  const save=records=>{if(!write(file,records))fail('订单保存失败，请稍后重试。',503);};
  const find=id=>all().find(o=>o.id===id);
  function create(owner,body,{testMode=false,adminPenny=false,settlement=false}={}) {
    if(adminPenny){
      const productId=settlement?'admin_settlement':'admin_penny';
      const records=all(),existing=records.find(o=>o.owner===owner&&o.productId===productId);
      if(existing)return existing;
      const now=new Date().toISOString();
      const order={id:(settlement?'settlement_':'penny_')+crypto.createHash('sha256').update(owner).digest('hex'),owner,
        productId,amountFen:settlement?100:1,title:settlement?'留德小栈管理员结算验证':'留德小栈管理员支付验证',status:'AWAITING_PAYMENT',
        termsVersion:TERMS_VERSION,snapshot:{},createdAt:now,updatedAt:now,revision:1};
      save([...records,order]);return order;
    }
    const plan=PLANS.find(p=>p.id===body.productId);if(!plan)fail('服务项目不存在。');
    if(body.termsVersion!==TERMS_VERSION||body.acceptedTerms!==true||body.shareWithTeacher!==true)fail('请阅读服务范围、免责声明并同意向文书老师提供本单资料。');
    const key=String(body.clientRequestId||'');if(!/^[\w-]{8,80}$/.test(key))fail('请求标识无效。');
    const records=all(),existing=records.find(o=>o.owner===owner&&o.clientRequestId===key);
    if(existing){if(existing.productId!==plan.id||Boolean(existing.testMode)!==testMode)fail('请求标识已用于其他服务。',409);return existing;}
    const snapshot=body.snapshot;if(!snapshot||typeof snapshot!=='object'||Array.isArray(snapshot)||Buffer.byteLength(JSON.stringify(snapshot))>64000)fail('本单资料格式错误或超过64KB。');
    const order={id:'svc_'+crypto.randomUUID(),owner,clientRequestId:key,productId:plan.id,title:plan.title,amountFen:plan.amountFen,scope:plan.scope,termsVersion:TERMS_VERSION,status:'AWAITING_PAYMENT',snapshot,...(testMode?{testMode:true}:{}),createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),revision:1};
    if(plan.review && !testMode && body.contactReminderConsent===true && body.contactReminderVersion===CONTACT_REMINDER_VERSION){
      order.contactReminderConsent={version:CONTACT_REMINDER_VERSION,acceptedAt:order.createdAt};
    }
    if(body.shareRecommendationWithTeacher===true && (testMode || body.recommendation?.internalTest!==true)){
      const recommendation=normalizeSharedRecommendation(body.recommendation);
      if(recommendation)order.sharedRecommendation={...recommendation,sharedAt:order.createdAt};
    }
    save([...records,order]);return order;
  }
  function owned(owner,id){const order=find(id);if(!order||order.owner!==owner)fail('未找到当前账号的服务订单。',404);return order;}
  function shareRecommendation(owner,id,body){
    const records=all(),order=records.find(candidate=>candidate.id===id && candidate.owner===owner);
    if(!order)fail('未找到当前账号的服务订单。',404);
    if(!validPaidOrder(order) || order.status==='REFUND_REQUESTED')fail('该订单当前不能同步院校推荐。',409);
    if(body.shareWithTeacher!==true)fail('请确认将本次院校推荐分享给负责老师。');
    if(body.recommendation?.internalTest===true && !order.testMode)fail('模拟推荐不能同步到正式订单。',409);
    const recommendation=normalizeSharedRecommendation(body.recommendation);
    if(!recommendation)fail('没有可同步的推荐，请先生成院校推荐。');
    order.sharedRecommendation={...recommendation,sharedAt:new Date().toISOString()};
    order.updatedAt=order.sharedRecommendation.sharedAt;
    order.revision++;
    save(records);
    return order;
  }
  function cancelTestOrder(actor,id,{revision,confirmed,allTestOrders=false}={}){
    const records=all(),order=records.find(item=>item.id===id && (allTestOrders || item.owner===actor));
    if(!order)fail('未找到可撤销的测试订单。',404);
    if(order.testMode!==true)fail('只允许撤销内部测试订单。',403);
    if(order.xpay)fail('微信沙箱单请查单或走退款审批。',409);
    if(confirmed!==true)fail('请确认撤销这笔测试订单。');
    if(order.status==='TEST_CANCELED')return order;
    if(order.revision!==revision)fail('订单已更新，请刷新后重试。',409);
    if(!CANCELLABLE_TEST_STATES.has(order.status))fail('当前状态不能撤销。',409);
    const canceledAt=new Date().toISOString();
    order.testCancellation={by:actor,at:canceledAt,previousStatus:order.status};
    order.status='TEST_CANCELED';
    order.revision++;
    order.updatedAt=canceledAt;
    if(order.reviewReminder && !['SENT','SENDING'].includes(order.reviewReminder.state)){
      order.reviewReminder={state:'CANCELED',attempts:order.reviewReminder.attempts};
    }
    save(records);
    return order;
  }
  function pdfEvent(owner,id,ticket,stage){
    const rows=all(),order=rows.find(o=>o.id===id&&o.owner===owner);
    if(!order||!order.delivery||!ticket||typeof ticket!=='string')fail('交付文件不存在',404);
    const audit=order.pdfAudit ||= {recent:[]};
    const now=new Date().toISOString();
    if(stage==='issued'){
      if(order.status!=='DELIVERED')fail('文件当前不可下载',409);
      audit.recent.unshift({ticket,issued:now,version:order.delivery.checkedAt});
      audit.recent.length=Math.min(12,audit.recent.length);
    }else{
      const entry=audit.recent.find(e=>e.ticket===ticket);
      if(!entry||!['sent','received','opened'].includes(stage))fail('下载凭据无效',400);
      if(entry[stage])return;
      entry[stage]=now;
    }
    const stats=audit[stage] ||= {count:0,first:now};
    stats.count++;stats.last=now;save(rows);
  }
  function change(id,mutate){
    const rows=all(),o=rows.find(x=>x.id===id);
    if(!o)fail('订单不存在。',404);
    mutate(o);o.revision++;o.updatedAt=new Date().toISOString();save(rows);return o;
  }
  function bindCheckout(id,provider,appId,sellerId){
    const records=all(),order=records.find(o=>o.id===id);
    if(!order||order.testMode||order.status!=='AWAITING_PAYMENT')fail('订单当前不可付款。',409);
    if(order.checkoutProvider){
      if(order.checkoutProvider!==provider||order.checkoutAppId!==appId||order.checkoutSellerId!==sellerId)fail('收款配置已变更，请联系老师核查。',409);
      return order;
    }
    Object.assign(order,{checkoutProvider:provider,checkoutAppId:appId,checkoutSellerId:sellerId,updatedAt:new Date().toISOString()});
    save(records);return order;
  }
  function setPaid({id,productId,amountFen,paymentId},testMode=false) {
    const records=all(),order=records.find(o=>o.id===id);if(!order)fail('服务订单不存在。',404);
    if(Boolean(order.testMode)!==testMode)fail('付款环境与订单不一致。',409);
    if(order.status==='TEST_CANCELED')fail('该测试订单已撤销，请重新下单。',409);
    if(order.productId!==productId||order.amountFen!==amountFen||!paymentId||(order.checkoutProvider==='alipay'&&!paymentId.startsWith('alipay:')))fail('支付订单与服务订单不一致。',409);
    if(records.some(o=>o.id!==id&&o.paymentId===paymentId))fail('支付流水已用于另一订单。',409);
    if(order.paymentId){if(order.paymentId!==paymentId)fail('重复支付请人工核查退款。',409);return order;}
    order.paymentId=paymentId;order.status='PAID';order.revision++;order.updatedAt=new Date().toISOString();
    if(isReviewOrder(order)||paidSelection(order)){order.reviewReminder={state:'PENDING',attempts:0,nextAt:0};}
    save(records);return order;
  }
  function paid(args){return setPaid(args);}
  function simulatePaid(owner,id){
    const order=owned(owner,id);
    if(!order.testMode)fail('正式订单不允许模拟付款。',403);
    if(order.xpay)fail('微信沙箱单不可模拟付款。',409);
    return setPaid({id,productId:order.productId,amountFen:order.amountFen,paymentId:'internal-test:'+id},true);
  }
  function unusedTestRecommendation(owner){
    return all().find(order=>order.owner===owner&&order.testMode===true&&order.status==='PAID'&&order.productId==='recommendation_10'&&!order.testRecommendationUsed);
  }
  function useTestRecommendation(owner,id,results){
    const rows=all(),order=rows.find(item=>item.id===id);
    if(order?.owner!==owner||!order.testMode||order.productId!=='recommendation_10'||order.status!=='PAID'||order.testRecommendationUsed)fail('模拟推荐权益已用完。',409);
    order.recommendationResult=results;
    order.testRecommendationUsed=true;order.status='DELIVERED';order.updatedAt=new Date().toISOString();order.revision++;save(rows);
  }
  function update(owner,id,body,admin=false){
    const records=all(),order=records.find(o=>o.id===id);if(!order||(!admin&&order.owner!==owner))fail('订单不存在。',404);
    if(body.revision!==order.revision)fail('订单已被更新，请刷新后重试。',409);
    if(admin){
      if(order.checkoutProvider==='wechat'&&order.productId==='recommendation_10'&&body.status!=='REFUND_REQUESTED')fail('推荐订单由系统自动交付。',409);
      const allowed={PAID:['REVIEWING','REFUND_REQUESTED'],REVIEWING:['NEEDS_INFO','DELIVERED','REFUND_REQUESTED'],NEEDS_INFO:['REVIEWING','REFUND_REQUESTED'],DELIVERED:['REVIEWING','REFUND_REQUESTED']};
      if(!(allowed[order.status]||[]).includes(body.status))fail('不能执行该订单状态变更。',409);
      if(body.status==='DELIVERED'&&isReviewOrder(order))fail('文书订单必须上传带审核标注的 PDF 后交付。',409);
      const note=String(body.note||'').trim();if(!note||note.length>4000)fail('请填写4000字以内处理说明。');
      order.status=body.status;order.teacherNote=note;
    }else{
      if((order.wxTradeNo||order.xpay)&&order.status==='AWAITING_PAYMENT')fail('微信交易已发起，资料不可更改。',409);
      if(!['AWAITING_PAYMENT','NEEDS_INFO'].includes(order.status))fail('当前状态不可修改，联系老师退回补充资料。',409);
      if(!body.snapshot||typeof body.snapshot!=='object'||Array.isArray(body.snapshot)||Buffer.byteLength(JSON.stringify(body.snapshot))>64000)fail('资料格式错误。');
      if(JSON.stringify(order.snapshot?.document)!==JSON.stringify(body.snapshot.document))delete order.reviewDraft;
      order.snapshot=body.snapshot;if(order.status==='NEEDS_INFO')order.status='REVIEWING';
    }
    order.revision++;order.updatedAt=new Date().toISOString();save(records);return order;
  }
  function reviewable(id,revision,statuses){
    const order=find(id);
    if(!isReviewOrder(order))fail('未找到文书审核订单。',404);
    if(order.revision!==revision||!statuses.includes(order.status))fail('订单状态已变化，请刷新后操作。',409);
    return order;
  }
  function contact(id,revision,staff,message,send){
    const order=find(id);
    if(!paidSelection(order))reviewable(id,revision,['PAID','REVIEWING','NEEDS_INFO','DELIVERED']);
    else if(order.revision!==revision||!canNotify(order))fail('订单状态已变化，请刷新后操作。',409);
    const text=String(message||'').trim();
    if(!text||text.length>800)fail('请填写1–800字的联系内容。');
    if(order.reviewContact)fail('此订单已发起联系，请在客服消息中继续沟通。',409);
    if(!send(order,text))fail('消息发送未成功，请重试。',503);
    order.reviewContact={sentAt:new Date().toISOString(),staff};
    order.revision++;order.updatedAt=new Date().toISOString();
    save(all().map(item=>item.id===id?order:item));return order;
  }
  function readyToDeliver(id,revision){
    const order=reviewable(id,revision,['REVIEWING']);
    if(!order.reviewContact)fail('请先主动联系学生，再交付人工核对版。',409);
    return order;
  }
  function deliver(id,revision,staff,attachment,note,marked){
    const order=readyToDeliver(id,revision);
    const testFile=order.testMode===true&&marked==='test';
    if((!testFile&&marked!==true)||!String(note||'').trim()||String(note).trim().length>600)fail('请填写核对说明，并确认文件内已标注人工核对。');
    order.delivery={...attachment,label:testFile?'模拟交付 · 仅供测试，未人工核对':REVIEW_LABEL,checkedAt:new Date().toISOString(),staff,note:String(note).trim()};
    order.status='DELIVERED';order.revision++;order.updatedAt=order.delivery.checkedAt;
    save(all().map(item=>item.id===id?order:item));return order;
  }
  function claimReminder(now,{testMode=false}={}){
    const rows=all(),order=rows.find(row=>{
      const reminder=row.reviewReminder;
      return Boolean(row.testMode)===testMode&&row.paymentId&&canNotify(row)&&reminder&&
        ((['PENDING','RETRYING'].includes(reminder.state)&&reminder.nextAt<=now)||(reminder.state==='SENDING'&&reminder.nextAt<=now));
    });
    if(!order)return null;
    order.reviewReminder={state:'SENDING',attempts:order.reviewReminder.attempts+1,nextAt:now+300000};
    save(rows);return order;
  }
  function settleReminder(id,attempts,success,now){
    const rows=all(),order=rows.find(item=>item.id===id);
    if(order?.reviewReminder?.state!=='SENDING'||order.reviewReminder.attempts!==attempts)return;
    order.reviewReminder=success?{state:'SENT',attempts,sentAt:new Date(now).toISOString()}:
      order.status==='TEST_CANCELED'?{state:'CANCELED',attempts}:
      attempts>=4?{state:'FAILED',attempts}:{state:'RETRYING',attempts,nextAt:now+30000*2**(attempts-1)};
    save(rows);
  }
  function retryReminder(id){
    const rows=all(),order=rows.find(item=>item.id===id);
    if(!order?.paymentId||!canNotify(order)||order.reviewReminder?.state!=='FAILED') fail('当前订单无需重发群提醒。',409);
    order.reviewReminder={state:'PENDING',attempts:0,nextAt:0};save(rows);
  }
  function draftOrder(id){
    const order=find(id);
    if(!isReviewOrder(order)||!order.paymentId||![...ACTIVE_REVIEW,'DELIVERED'].includes(order.status))fail('未找到已付款的文书订单。',404);
    return order;
  }
  function startReviewDraft(id,now=Date.now()){
    const rows=all(),order=rows.find(item=>item.id===id);
    if(!order?.paymentId||!isReviewOrder(order)||!ACTIVE_REVIEW.includes(order.status))fail('当前订单不能生成初稿。',409);
    if(order.termsVersion!==TERMS_VERSION)fail('该订单使用旧版授权，请先联系学生补充已生成的初稿。',409);
    const source=reviewSource(order);
    if(!source)fail('订单没有保存生成所需的表单，请先联系学生补充。',409);
    if(source.full||order.reviewDraft?.state==='READY')fail('初稿已可下载。',409);
    if(order.reviewDraft?.state==='GENERATING'&&now-order.reviewDraft.startedAt<1800000)fail('初稿正在生成，请稍后刷新。',409);
    const jobId=crypto.randomUUID();
    order.reviewDraft={state:'GENERATING',startedAt:now,jobId};save(rows);
    return {source,jobId,owner:order.owner};
  }
  function finishReviewDraft(id,jobId,draft){
    const rows=all(),order=rows.find(item=>item.id===id);
    if(order?.status==='TEST_CANCELED'||order?.reviewDraft?.jobId!==jobId)return;
    order.reviewDraft=draft?{state:'READY',text:draft}:{state:'FAILED',finishedAt:Date.now()};
    save(rows);
  }
  function publicOrder(order,{staff=false}={}) {
    if(!order)return order;
    const {xpay,pdfAudit,delivery,reviewContact,reviewReminder,reviewDraft,sharedRecommendation,testCancellation,wxPrepay,refundHistory,refundCase,...rest}=order;
    if(xpay&&!order.adminLive)rest.sandboxTrade=xpay.trade;
    const refunds=require('./refunds');
    rest.refundCase=refunds.summary(order,staff);
    rest.canRequestRefund=!!refunds.eligible(order);
    if(staff||order.status!=='DELIVERED')delete rest.recommendationResult;
    const source=staff&&isReviewOrder(order)?reviewSource(order):null;
    return {...rest,...(staff&&pdfAudit?{pdfAudit:{sent:pdfAudit.sent,received:pdfAudit.received,opened:pdfAudit.opened}}:{}),testCanceledAt:testCancellation?.at||null,recommendationSharedAt:sharedRecommendation?.sharedAt || null,reviewContact:reviewContact?{sentAt:reviewContact.sentAt}:null,
      ...(staff?{reviewReminder:reviewReminder&&{state:reviewReminder.state,sentAt:reviewReminder.sentAt},
        draftState:source?.full||reviewDraft?.state==='READY'?'READY':reviewDraft?.state==='GENERATING'&&Date.now()-reviewDraft.startedAt>=1800000?'FAILED':reviewDraft?.state||(source?'NEEDS_GENERATION':'MISSING')}:{snapshot:undefined}),
      delivery:delivery?{label:delivery.label,checkedAt:delivery.checkedAt,note:delivery.note,filename:delivery.filename,size:delivery.size}:null};
  }
  function catalog(){return {ok:true,enabled:enabled(),termsVersion:TERMS_VERSION,purchaseNoticeVersion:PURCHASE_NOTICE_VERSION,contactReminderVersion:CONTACT_REMINDER_VERSION,disclaimer:DISCLAIMER,purchaseNotice:PURCHASE_NOTICE,plans:PLANS.map(p=>({...p,priceText:`¥${(p.amountFen/100).toFixed(2)}`})),notice:'收费方案准备中，不会自动扣款。企业支付宝账号不等于微信小程序支付能力；资料齐备及验收后才开放收款。'};}
  return {pdfEvent,change,create,owned,find,cancelTestOrder,bindCheckout,paid,simulatePaid,unusedTestRecommendation,useTestRecommendation,update,shareRecommendation,catalog,contact,deliver,readyToDeliver,publicOrder,claimReminder,settleReminder,retryReminder,draftOrder,startReviewDraft,finishReviewDraft,list:owner=>all().filter(o=>owner===undefined||o.owner===owner),file};
}
module.exports={createServiceOrders,PLANS,TERMS_VERSION,PURCHASE_NOTICE_VERSION,CONTACT_REMINDER_VERSION,PURCHASE_NOTICE,DISCLAIMER,REVIEW_LABEL,reviewSource};
