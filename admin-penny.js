'use strict';
const {createWechatServices}=require('./wechat-services');
const {createJournal}=require('./cos-order-journal');
function allowed(session,role){
  return session?.mode==='user'&&!!session.openid&&!session.adminWeb&&!role.isAdminWeb&&
    (role.isOwner===true||role.isPlatformAdmin===true);
}
function createPenny({cos,payment,appid,ownerOf,env=process.env}){
  const ledger=createJournal({cos,secret:env.MP_ORDER_ENCRYPTION_KEY,prefix:'private-orders/admin-penny-v1',options:{seed:async()=>[]}});
  const {orders}=ledger;
  const wx=createWechatServices({orders,payment,appid,ownerOf,env,penny:true,durable:ledger.ready,onPaid:async()=>{}});
  const busy=new Set();
  const fail=()=>{throw Error('Invalid penny operation');};
  async function run(session,role,body,settlement=false){
    if(!allowed(session,role)||!ledger.ready())fail();
    const owner=ownerOf(session.openid);
    if(!owner||busy.has(owner))fail();
    busy.add(owner);
    try{
      const {action,id,confirmed}=body;
      if(Object.keys(body).some(k=>!['action','id','confirmed'].includes(k)))fail();
      const find=()=>orders.list(owner).find(row=>row.productId===(settlement?'admin_settlement':'admin_penny'));
      if(settlement&&!['pay','refresh','status'].includes(action))fail();
      let o=find();
      if(id&&id!==o?.id)fail();
      if(action==='pay'){
        if(!wx.ready()||confirmed!==true)fail();
        o=await orders.create(owner,{}, {adminPenny:true,settlement});
        const result=await wx.checkout(o,session.openid);
        if(result.payment)return {payment:result.payment,id:o.id,status:o.status};
      }else if(action==='refund'||action==='refresh'){
        if(!o||id!==o.id)fail();
        if(action==='refund'){
          if(confirmed!==true||!['PAID','REFUND_REQUESTED'].includes(o.status))fail();
          if(o.status==='PAID')o=await orders.update(owner,id,{revision:o.revision,status:'REFUND_REQUESTED',note:'管理员确认原路退回一分'},true);
          await wx.refund(id,o.revision,true);
        }else if(!settlement&&o.status==='REFUNDING')await wx.refund(id,o.revision,true);
        else if(o.status==='AWAITING_PAYMENT'&&o.wxTradeNo)await wx.sync(o);
      }else if(action!=='status')fail();
      o=find();
      return {id:o?.id,status:o?.status||'NEW',canPay:wx.ready(),trade:o?.wxTradeNo};
    }finally{busy.delete(owner);}
  }
  return {run,canPay:wx.ready,init:ledger.init,ready:ledger.ready,settle:wx.settle};
}
module.exports={allowed,createPenny};
