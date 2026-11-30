"use strict";

const PROFILE_FIELDS = ["name","phone","email","contact","preferredContact","school","major","applicationLevel"];
const DOCUMENT_TYPES = { motivation_review: "motivation", cv_review: "cv" };
const PAID_STATES = new Set(["PAID","REVIEWING","NEEDS_INFO","DELIVERED","REFUND_REQUESTED"]);
const validPaidOrder = order => PAID_STATES.has(order?.status) && typeof order.paymentId === "string" && order.paymentId.trim().length > 0;
const sameAccount = (a,b) => a.owner === b.owner && Boolean(a.testMode) === Boolean(b.testMode);
const text = (value,limit=160) => typeof value === "string"
  ? value.trim().replace(/[\u0000-\u001f\u007f]+/g," ").slice(0,limit) : "";
const orderName = order => text(order.snapshot?.profile?.name || order.snapshot?.document?.form?.name || order.snapshot?.document?.form?.latinName || order.snapshot?.name);
const newest = (a,b) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || ""));

function normalizeSharedRecommendation(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.recommendations)) return null;
  const recommendations = raw.recommendations.slice(0,10).map(item => {
    const university = text(item?.university,180), program = text(item?.program,180);
    if (!university || !program) return null;
    return {
      university, program, degree:text(item.degree,45), city:text(item.city,80),
      matchPercent:typeof item.matchPercent === "number" && item.matchPercent >= 0 && item.matchPercent <= 100 ? item.matchPercent : null,
      reason:text(item.reason,420)
    };
  }).filter(Boolean);
  return recommendations.length ? { recommendations } : null;
}

function dossierIndex(orders) {
  const groups = new Map();
  for (const order of orders.filter(validPaidOrder).sort(newest)) {
    const testMode = Boolean(order.testMode), key = JSON.stringify([order.owner,testMode]);
    if (!groups.has(key)) groups.set(key,{ orderId:order.id, orderIds:[], testMode, count:0, name:"", phone:"", email:"", updatedAt:order.updatedAt || order.createdAt });
    const row=groups.get(key);
    row.count++;
    row.orderIds.push(order.id);
    row.name ||= orderName(order);
    row.phone ||= text(order.snapshot?.profile?.phone || order.snapshot?.document?.form?.phone,40);
    row.email ||= text(order.snapshot?.profile?.email || order.snapshot?.document?.form?.email,100);
  }
  return [...groups.values()];
}

function studentDossier(orders, orderId, reviewSource) {
  const anchor=orders.find(order=>order.id===orderId && validPaidOrder(order));
  if (!anchor) return null;
  const paid=orders.filter(order=>validPaidOrder(order) && sameAccount(order,anchor)).sort(newest);
  const profile={};
  for (const order of paid) {
    for (const key of PROFILE_FIELDS) {
      profile[key] ||= text(order.snapshot?.profile?.[key] || (["name","phone","email","applicationLevel"].includes(key) ? order.snapshot?.document?.form?.[key] : ""),160);
    }
    profile.name ||= orderName(order);
  }
  const documents=paid.filter(order=>Object.prototype.hasOwnProperty.call(DOCUMENT_TYPES,order.productId)).map(order=>{
    const source=reviewSource(order);
    const draft=order.status === "REFUND_REQUESTED" ? "" :
      order.reviewDraft?.state === "READY" && typeof order.reviewDraft.text === "string" ? order.reviewDraft.text : source?.full || "";
    const fields=Object.entries(source?.form || {}).filter(([,value])=>typeof value==="string" && value.trim()).slice(0,64)
      .map(([key,value])=>({key:text(key,80),value:value.trim().slice(0,5000)}));
    return { orderId:order.id, type:DOCUMENT_TYPES[order.productId], language:source?.language || "", status:order.status, draft:draft ? draft.slice(0,30000) : "", fields };
  });
  const result=paid.filter(order=>order.sharedRecommendation?.sharedAt).sort((a,b)=>String(b.sharedRecommendation.sharedAt).localeCompare(String(a.sharedRecommendation.sharedAt))).find(order=>normalizeSharedRecommendation(order.sharedRecommendation));
  return {
    orderId:anchor.id, testMode:Boolean(anchor.testMode), profile, documents,
    recommendation:result ? { ...normalizeSharedRecommendation(result.sharedRecommendation), sharedAt:result.sharedRecommendation.sharedAt } : null,
    orders:paid.map(order=>({ id:order.id, title:order.title, status:order.status, note:text(order.snapshot?.note,4000), updatedAt:order.updatedAt || order.createdAt }))
  };
}
module.exports={ validPaidOrder, normalizeSharedRecommendation, dossierIndex, studentDossier };
