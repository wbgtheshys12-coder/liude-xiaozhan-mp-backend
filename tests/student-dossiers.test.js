"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createServiceOrders,TERMS_VERSION,reviewSource}=require("../service-orders");
const {dossierIndex,studentDossier}=require("../student-dossiers");

test("dossiers group verified payments by account and keep unpaid, other owners and test mode separate",()=>{
  let rows=[];
  const orders=createServiceOrders({file:"f",read:()=>structuredClone(rows),write:(_,next)=>(rows=structuredClone(next),true)});
  const recommendation={recommendations:[{university:"示例理工大学",program:"Automation",matchPercent:87,reason:"相关课程符合方向",secret:"NEVER_INCLUDE"}]};
  const make=(key,owner,type,{paid=true,testMode=false,...extra}={})=>{
    const productId=type==="cv"?"cv_review":"motivation_review";
    const source=type==="cv"?"CURRICULUM VITAE":"MOTIVATION LETTER";
    const order=orders.create(owner,{productId,clientRequestId:key,termsVersion:TERMS_VERSION,acceptedTerms:true,shareWithTeacher:true,
      snapshot:{profile:{name:owner,email:owner+"@example.invalid"},document:{type,language:"en",form:{name:owner},unreviewedDraft:source+"\n\n"+key},note:"老师核对目标专业"},...extra
    },{testMode});
    if(!paid)return order;
    return testMode ? orders.simulatePaid(owner,order.id) : orders.paid({id:order.id,productId,amountFen:order.amountFen,paymentId:"fixture:"+key});
  };
  const letter=make("letter-paid","student-a","motivation",{recommendation,shareRecommendationWithTeacher:true});
  const cv=make("resume-paid","student-a","cv");
  const pending=make("unpaid-cv","student-a","cv",{paid:false});
  const simulated=make("test-letter","student-a","motivation",{testMode:true});
  const other=make("other-letter","student-b","motivation",{recommendation});
  const dossier=studentDossier(rows,letter.id,reviewSource);
  assert.deepEqual(new Set(dossier.orders.map(item=>item.id)),new Set([letter.id,cv.id]));
  assert.deepEqual(new Set(dossier.documents.map(doc=>doc.type)),new Set(["motivation","cv"]));
  assert.match(dossier.documents.find(doc=>doc.type==="cv").draft,/resume-paid/);
  assert.equal(dossier.profile.email,"student-a@example.invalid");
  assert.equal(dossier.recommendation.recommendations[0].university,"示例理工大学");
  assert.equal(dossier.recommendation.recommendations[0].secret,undefined);
  assert.equal(dossierIndex(rows).length,3);
  assert.equal(studentDossier(rows,pending.id,reviewSource),null);
  assert.equal(studentDossier(rows,other.id,reviewSource).recommendation,null);
  assert.equal(studentDossier(rows,simulated.id,reviewSource).orders.length,1);
  assert.throws(()=>orders.shareRecommendation("student-b",cv.id,{recommendation,shareWithTeacher:true}),/未找到/);
  assert.throws(()=>orders.shareRecommendation("student-a",cv.id,{recommendation}),/请确认/);
  assert.throws(()=>orders.shareRecommendation("student-a",cv.id,{recommendation:{...recommendation,internalTest:true},shareWithTeacher:true}),/正式订单/);
  const updated=orders.shareRecommendation("student-a",cv.id,{recommendation,shareWithTeacher:true});
  assert.equal(orders.publicOrder(updated).sharedRecommendation,undefined);
  assert.ok(orders.publicOrder(updated).recommendationSharedAt);
  assert.doesNotMatch(JSON.stringify(studentDossier(rows,cv.id,reviewSource)),/student-b|test-letter|unpaid-cv|NEVER_INCLUDE/);
});
