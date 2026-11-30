"use strict";
const wecom=require("./wecom-delivery");
const DEFAULT_ORIGIN="https://liude-xiaozhan-mp-backend.onrender.com";
function createReviewReminders({orders,env=process.env,send=wecom.deliver,now=Date.now,testMode=false}){
  let running=false;
  function target(){
    try {
      const url=testMode?env.MP_DOCUMENT_TEST_GROUP_WEBHOOK_URL:env.MP_DOCUMENT_GROUP_WEBHOOK_URL;
      const destination=wecom.destination(url);
      if(testMode&&env.MP_DOCUMENT_GROUP_WEBHOOK_URL){
        let live;
        try{live=wecom.destination(env.MP_DOCUMENT_GROUP_WEBHOOK_URL);}catch{}
        if(live?.href===destination.href)return null;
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
      const order=orders.claimReminder(now(),{testMode});
      if(!order)return false;
      const label=order.productId==="cv_review"?"留德简历":"动机信";
      const link=config.origin+"/admin#payments/"+encodeURIComponent(order.id);
      let sent=false;
      try{
        await send(config.url,{msgtype:"markdown",markdown:{content:`**${testMode?'【内部测试 · 未扣款】':'【文书待核对】'}${label}订单${testMode?'模拟付款成功':'已付款'}**\n> 订单号：${order.id}\n[打开该订单](${link})，登录后下载初稿并主动联系学生。`}});
        sent=true;
      }catch{}
      orders.settleReminder(order.id,order.reviewReminder.attempts,sent,now());
      return sent;
    }finally{running=false;}
  }
  return {tick,configured:()=>Boolean(target())};
}
module.exports={createReviewReminders};
