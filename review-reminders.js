"use strict";
const wecom=require("./wecom-delivery");
const {CONTACT_REMINDER_VERSION}=require("./service-orders");
const DEFAULT_ORIGIN="https://liude-xiaozhan-mp-backend.onrender.com";
const SAFE_PUNCTUATION={"<":"＜",">":"＞","[":"［","]":"］","(":"（",")":"）","*":"＊","`":"｀","\\":"＼"};
const oneLine=(value,limit=90)=>typeof value==="string"
  ? value.replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]+/gu," ").trim().slice(0,limit)
  : "";
const safeText=(value,limit)=>oneLine(value,limit)
  .replace(/\b(?:https?|ftp):\/\/[^\s]+/gi,"［链接已省略］")
  .replace(/[<>\[\]()*`\\]/g,char=>SAFE_PUNCTUATION[char]);
function contactLines(snapshot, testMode) {
  const profile=testMode?{
    name:"样例学生（虚构）",phone:"+1 202 555 0142",email:"student@example.invalid",
    preferredContact:"email",school:"示例大学",major:"示例专业",applicationLevel:"硕士"
  }:snapshot?.profile||{};
  const form=testMode?{targetProgram:"示例高校 · 示例硕士项目"}:snapshot?.document?.form||{};
  const phone=[profile.phone,form.phone,profile.contact].map(value=>oneLine(value,32))
    .find(value=>/^\+?[0-9][0-9 ()-]{5,24}$/.test(value));
  const email=[profile.email,form.email,profile.contact].map(value=>oneLine(value,101))
    .find(value=>value.length<=100 && /^[a-z0-9._+%-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value));
  const name=[profile.name,form.name,form.latinName,snapshot?.name].map(value=>safeText(value,60)).find(Boolean);
  return [
    `> 姓名：${name||"未填写"}`,
    `> 电话：${phone||"未填写"}`,
    `> 邮箱：${email||"未填写"}`,
    profile.preferredContact==="phone" && phone ? "> 首选联系：电话" : profile.preferredContact==="email" && email ? "> 首选联系：邮箱" : "",
    safeText(profile.school) && `> 当前／毕业院校：${safeText(profile.school)}`,
    safeText(profile.major) && `> 当前／原专业：${safeText(profile.major)}`,
    ["本科","硕士","博士"].includes(form.applicationLevel || profile.applicationLevel) && `> 申请层次：${form.applicationLevel || profile.applicationLevel}`,
    safeText(form.targetProgram,120) && `> 目标院校／专业：${safeText(form.targetProgram,120)}`
  ].filter(Boolean);
}
function createReviewReminders({orders,env=process.env,send=wecom.deliver,now=Date.now,testMode=false,summaryOnly=false}){
  let running=false;
  function target(){
    try {
      const url=testMode?env.MP_DOCUMENT_TEST_GROUP_WEBHOOK_URL:env.MP_DOCUMENT_GROUP_WEBHOOK_URL;
      const destination=wecom.destination(url);
      const otherUrl=testMode?env.MP_DOCUMENT_GROUP_WEBHOOK_URL:env.MP_DOCUMENT_TEST_GROUP_WEBHOOK_URL;
      if(otherUrl){
        let other;
        try{other=wecom.destination(otherUrl);}catch{}
        if(other?.href===destination.href)return null;
      }
      const origin=new URL(env.MP_DOCUMENT_ADMIN_ORIGIN||DEFAULT_ORIGIN);
      if(origin.protocol!=="https:"||origin.href!==origin.origin+"/")return null;
      return {url,origin:origin.origin};
    }catch{return null;}
  }
  async function tick(){
    const config=target();
    if(!config||running)return false;
    running=true;
    try {
      const order=await orders.claimReminder(now(),{testMode});
      if(!order)return false;
      const selection=order.productId==="recommendation_10";
      const label=selection?"院校专业推荐":order.productId==="cv_review"?"留德简历":"动机信";
      const link=config.origin+"/admin#payments/"+encodeURIComponent(order.id);
      let sent=false;
      try{
        const authorized=order.contactReminderConsent?.version===CONTACT_REMINDER_VERSION && Boolean(order.contactReminderConsent.acceptedAt);
        const summary=testMode ? contactLines(null,true) : !summaryOnly && !selection && authorized ? contactLines(order.snapshot,false) : ["> 联系资料请登录后台查看。"];
        const content=[
          `**${testMode?'【内部测试 · 未扣款】':selection?'【选校待联系】':'【文书待核对】'}${label}订单${testMode?'模拟付款成功':'已付款'}**`,
          `> 订单号：${order.id}`,
          ...summary,
          selection ? `[打开该订单](${link})，登录后台联系学生。` : `[打开该订单](${link})，登录后查看完整资料、下载初稿并主动联系学生。`
        ].join("\n");
        await send(config.url,{msgtype:"markdown",markdown:{content}});
        sent=true;
      }catch{}
      await orders.settleReminder(order.id,order.reviewReminder.attempts,sent,now());
      return sent;
    }finally{running=false;}
  }
  return {tick,configured:()=>Boolean(target())};
}
module.exports={createReviewReminders};
