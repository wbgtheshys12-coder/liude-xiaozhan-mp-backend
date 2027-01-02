'use strict';
const {PLANS,reviewSource}=require('./service-orders');
function virtualOrders({orders,api,ownerOf,onPaid,now=Date.now,adminLive=false}){
  const {trialProducts}=require('./virtual-sandbox');
  const matches=trade=>(adminLive?/^AT[a-f0-9]{30}$/:/^SB[a-f0-9]{30}$/).test(trade);
  const sku=o=>adminLive?trialProducts[o.productId]:o.productId;
  const prefix=adminLive?'xpay-admin:':'xpay-test:';
  const busy=new Map(),next=new Map();
  function check(o,openid){
    if(!o?.testMode||o.owner!==ownerOf(openid)||o.xpay?.openid!==openid||
       !matches(o.xpay.trade)||!!o.adminLive!==adminLive||
       !PLANS.some(p=>p.id===o.productId&&(adminLive?100:p.amountFen)===o.amountFen))throw Error('binding');
  }
  async function run(session,role,input){
    if(!api.allowed(session,role))throw Error('disabled');
    if(input.action==='create'){
      const owner=ownerOf(session.openid);
      const o=orders.owned(owner,input.serviceId);
      if(!o.testMode||o.xpay||o.productId!==input.productId||o.status!=='AWAITING_PAYMENT')throw Error('order');
      const source=reviewSource(o);
      if(o.productId!=='recommendation_10'&&(!source||!String(source.form.latinName||source.form.name||'').trim()||
        !String(source.tool==='cv'?source.form.education||'':source.form.targetProgram||'').trim()))throw Error('profile');
      const result=await api.run(session,role,input);
      await orders.change(o.id,row=>{
        if(row.revision!==o.revision||row.xpay||row.status!=='AWAITING_PAYMENT'||row.paymentId)throw Error('changed');
        row.xpay={trade:result.outTradeNo,openid:session.openid,started:now()};
        if(adminLive){
          if(!matches(result.outTradeNo)||orders.list().some(r=>r.adminLive&&r.productId===row.productId))throw Error('limit');
          row.adminLive=true;
          row.appleIap=true;
          row.amountFen=100;
          row.scope='管理员真实内购测试，仅限一次';
        }
        row.checkoutProvider=adminLive?'xpay-admin':'xpay-sandbox';
      });
      return result;
    }
    const o=orders.list(ownerOf(session.openid)).find(r=>r.xpay&&r.xpay.trade===input.outTradeNo);
    if(!o)return api.run(session,role,input);
    if(input.action!=='query'||input.productId!==o.productId)throw Error('order');
    check(o,session.openid);
    return {...await sync(o.id),linked:true};
  }
  async function reconcile(id){
    let o=orders.find(id);
    check(o,o.xpay.openid);
    const {openid,trade}=o.xpay;
    const result=await api.request('query_order',{openid,order_id:trade});
    const tx=result.order;
    if(result.errcode!==0||!tx){
      const failure={verified:false,errcode:result.errcode||-1};
      if(adminLive&&result.errcode===268490002){
        failure.detail=String(result.errmsg||'').split(/rid[:：]|https?:/i)[0]
          .replace(/[a-z0-9_=-]{18,}/gi,'[redacted]').slice(0,120);
      }
      return failure;
    }
    if(tx.order_id!==trade||(tx.openid!=null&&tx.openid!==openid)||
      (tx.env!=null&&tx.env!==(adminLive?0:1))||(tx.product_id!=null&&tx.product_id!==sku(o)))throw Error('mismatch');
    const status=tx.status;
    if(adminLive&&tx.order_type!==7)throw Error('not Apple');
    if(![0,7].includes(tx.order_type))throw Error('unknown payment channel');
    o=orders.find(id);
    if(status===6&&o.status==='AWAITING_PAYMENT'){
      await orders.change(id,row=>{if(row.status!=='AWAITING_PAYMENT')throw Error('changed');row.status='CLOSED';});
    }
    if([5,8].includes(status)&&tx.left_fee===0&&o.status!=='REFUNDED'&&
       tx.wx_order_id&&o.paymentId===prefix+tx.wx_order_id){
      await orders.change(id,row=>{
        row.status='REFUNDED';
        if(row.refundCase)row.refundCase.state='SUCCESS';
        row.xpay.refundedAt=now();
      });
    }
    if(![2,3,4].includes(status)||Number(tx.paid_fee)!==o.amountFen||
       (tx.left_fee!=null&&tx.left_fee!==o.amountFen)||!tx.wx_order_id)return {status,verified:false};
    const paymentId=prefix+tx.wx_order_id;
    if(o.status==='AWAITING_PAYMENT'&&status!==2)return {status,verified:false};
    if(o.status==='AWAITING_PAYMENT'){
      if(orders.list().some(r=>r.paymentId===paymentId))throw Error('duplicate');
      o=await orders.change(id,row=>{
        if(row.status!=='AWAITING_PAYMENT'||row.paymentId||row.xpay.trade!==trade)throw Error('changed');
        row.paymentId=paymentId;
        row.appleIap=tx.order_type===7;
        row.status='PAID';
        if(row.productId!=='recommendation_10')row.reviewReminder={state:'PENDING',attempts:0,nextAt:0};
      });
      await onPaid(o);
    }
    if(o.paymentId!==paymentId||o.status==='REFUNDED')return {status,verified:false};
    if(o.status==='REFUNDING'&&!o.appleIap&&tx.order_type===0&&o.refundCase?.state==='SUBMITTING'&&tx.left_fee===o.amountFen){
      const refundId='RF'+trade.slice(2);
      const reply=await api.request('refund_order',{openid,order_id:trade,refund_order_id:refundId,
        left_fee:tx.left_fee,refund_fee:o.amountFen,refund_reason:'3',req_from:'2'});
      if(reply.errcode!==0)throw Error('refund unconfirmed');
      await orders.change(id,row=>{
        if(row.status!=='REFUNDING')throw Error('changed');
        row.refundCase.state='PROCESSING';
        row.xpay.refundId=refundId;
      });
    }else if(!o.xpay.delivered&&['PAID','REVIEWING','NEEDS_INFO','DELIVERED'].includes(o.status)){
      if(status===2){
        const ack=await api.request('notify_provide_goods',{order_id:trade});
        if(ack.errcode!==0)return {status,verified:true,deliveryPending:true};
      }
      if(status!==3)await orders.change(id,row=>{row.xpay.delivered=true;});
    }
    return {status,verified:true};
  }
  function sync(id){
    if(!busy.has(id))busy.set(id,reconcile(id).finally(()=>{busy.delete(id);next.set(id,now()+60000);}));
    return busy.get(id);
  }
  async function refund(o){
    if(o.status!=='REFUNDING'||o.refundCase?.approvedFen!==o.amountFen)throw Error('approval');
    await sync(o.id);
    return orders.find(o.id);
  }
  async function tick(){
    if(!api.ready()||busy.size)return;
    const due=orders.list().find(o=>o.xpay&&!!o.adminLive===adminLive&&o.testMode&&(next.get(o.id)||0)<=now()&&
      (o.status==='REFUNDING'||
       (o.status==='AWAITING_PAYMENT'&&now()-o.xpay.started<86400000)||
       ((!o.xpay.delivered||o.appleIap&&now()-o.xpay.started<86400000)&&['PAID','REVIEWING','NEEDS_INFO','DELIVERED'].includes(o.status))));
    for(const [id,at] of next)if(at<=now())next.delete(id);
    if(due)await sync(due.id);
  }
  async function notify(event){
    const goods=event.Event==='xpay_goods_deliver_notify';
    const trade=goods?event.OutTradeNo:event.MchOrderId;
    if(!matches(trade)||!event.OpenId||
        (event.Env!=null&&event.Env!==(adminLive?0:1)))return false;
    const o=orders.list(ownerOf(event.OpenId)).find(r=>r.xpay?.trade===trade);
    if(!o||o.xpay.openid!==event.OpenId||!o.testMode)return false;
    if(goods){
      if(event.Env!==(adminLive?0:1)||event.GoodsInfo?.ProductId!==sku(o)||
        event.GoodsInfo?.Quantity!==1||!event.WeChatPayInfo?.MchOrderNo)return false;
    }else{
      if(event.Event!=='xpay_refund_notify'||!event.WxOrderId||
        o.paymentId!==prefix+event.WxOrderId||event.RefundFee!==o.amountFen)return false;
      if(event.RetCode!==0)return false;
      if(o.status==='REFUNDED')return true;
    }
    const result=await sync(o.id);
    const current=orders.find(o.id);
    if(!goods)return current.status==='REFUNDED';
    return result.verified&&current.paymentId===prefix+event.WeChatPayInfo.MchOrderNo;
  }
  return {run,tick,refund,notify};
}
module.exports={virtualOrders};
