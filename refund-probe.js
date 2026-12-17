'use strict';
module.exports=async function probe(env,cos,status){
  const wecom=require('./wecom-delivery');
  const {createRefunds}=require('./refunds');
  const {createServiceOrders}=require('./service-orders');
  let rows=[{owner:'fixture',id:'QA-1217',revision:1,productId:'cv_review',title:'简历服务通知验证',
    amountFen:19900,checkoutProvider:'wechat',paymentId:'wx:fixture',status:'PAID'}];
  const orders=createServiceOrders({read:()=>structuredClone(rows),write:(_,v)=>{rows=structuredClone(v);return true;}});
  const r=createRefunds({orders,env,send:async(url,msg)=>{
    if(url!==wecom.destination(env.MP_AFTER_SALES_WEBHOOK_URL).href)throw Error();
    const text=msg.text.content;
    if(!text.includes('QA-1217')||!text.includes('核验客服售后群退款提醒'))throw Error();
    await cos.putOnce('private-orders/check/refund-notice-1217-v1',Buffer.from('1'));
    status('sending');
    await wecom.deliver(url,{msgtype:'text',text:{content:['【退款申请通知测试 · 无需处理】',...text.split('\n').slice(1,4),'虚构订单，不涉及真实学生、扣款或退款。'].join('\n')}});
  }});
  if(!r.configured(false)){status('no-route');return;}
  await r.request('fixture',{id:'QA-1217',revision:1,confirmed:true,reason:'核验客服售后群退款提醒'});
  await r.tick();
  status(rows[0].refundCase.notice==='SENT'?'accepted':'unconfirmed');
};
