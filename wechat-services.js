'use strict';
const crypto=require('node:crypto');
const {PLANS,TERMS_VERSION}=require('./service-orders');
const {createMiniProgramPayParams}=require('./payment');
const fail=(message,statusCode=409)=>{throw Object.assign(new Error(message),{statusCode});};
const number=id=>'LDWX'+crypto.createHash('sha256').update(id).digest('hex').slice(0,28);
function createWechatServices({orders,payment,appid,ownerOf,onPaid,durable,env=process.env,penny=false}){
  const trade=id=>penny?'LDWXZ'+number(id).slice(5):number(id);
  const validPenny=o=>o.productId==='admin_penny'&&o.amountFen===1&&o.id.startsWith('penny_') ||
    o.productId==='admin_settlement'&&o.amountFen===100&&o.id.startsWith('settlement_');
  const busy=new Set();
  const config=()=>payment.getConfiguration();
  const selected=()=>env.MP_SERVICE_PAYMENT_PROVIDER==='wechat';
  // Only for products cleared for ordinary JSAPI on all supported clients.
  const allowed=id=>PLANS.some(p=>p.id===id)&&
    (env.MP_JSAPI_APPROVED_PRODUCTS||'').split(',').some(value=>value.trim()===id);
  const ready=(id)=>selected()&&durable()&&(penny?
    env.MP_PAYMENT_ENABLED==='false'&&config().configurationComplete&&!config().ready:
    config().ready&&env.MP_SERVICE_FRAMEWORK_VISIBLE==='true'&&
      (id===undefined?PLANS.some(p=>allowed(p.id)):allowed(id)));
  function validate(o){
    const c=config();
    if(!o||o.testMode||o.checkoutProvider!=='wechat'||o.checkoutAppId!==appid||
      o.checkoutSellerId!==c.secrets.mchid||o.wxTradeNo!==trade(o.id)||(penny&&!validPenny(o)))fail('微信支付订单不匹配。');
    return o;
  }
  async function settle(tx){
    const o=validate(orders.list().find(x=>x.wxTradeNo===tx.out_trade_no));
    if(tx.appid!==appid||tx.mchid!==o.checkoutSellerId||!tx.payer?.openid||ownerOf(tx.payer.openid)!==o.owner||
      tx.amount?.total!==o.amountFen||tx.amount.currency!=='CNY'||tx.trade_state!=='SUCCESS'||
      tx.trade_type!=='JSAPI'||!tx.transaction_id||tx.attach!==o.productId)fail('微信支付交易核验失败。');
    const paymentId='wx:'+tx.transaction_id;
    if(o.paymentId){if(o.paymentId!==paymentId)fail('交易号冲突。');return o;}
    if(o.status!=='AWAITING_PAYMENT')fail('订单状态异常。');
    const paid=await orders.paid({id:o.id,amountFen:o.amountFen,productId:o.productId,paymentId});
    await onPaid(paid);
    return paid;
  }
  async function sync(o){
    validate(o);
    if(o.status!=='AWAITING_PAYMENT')return o;
    const tx=await payment.signedRequest('/v3/pay/transactions/out-trade-no/'+o.wxTradeNo+'?mchid='+encodeURIComponent(o.checkoutSellerId),'GET');
    if(tx.out_trade_no!==o.wxTradeNo)fail('查询订单不匹配。');
    if(tx.trade_state==='SUCCESS')return settle(tx);
    if(tx.trade_state==='CLOSED')return orders.change(o.id,row=>{if(row.status!=='AWAITING_PAYMENT')fail('请刷新订单');row.status='CLOSED';});
    return orders.find(o.id);
  }
  async function checkout(o,openid){
    if(!ready(o?.productId))fail('微信收款尚未开放。',503);
    if(!openid||ownerOf(openid)!==o.owner||o.testMode||o.status!=='AWAITING_PAYMENT'||o.termsVersion!==TERMS_VERSION||
      !(penny?validPenny(o):PLANS.some(p=>p.id===o.productId&&p.amountFen===o.amountFen)))fail('请刷新并核对订单。');
    if(busy.has(o.id))fail('订单正在处理中，请勿重复提交。');
    busy.add(o.id);
    try{
      const {secrets:s}=config();
      if(o.productId==='recommendation_10'&&orders.list(o.owner).some(x=>x.id!==o.id&&x.productId===o.productId&&x.checkoutProvider==='wechat'&&x.status==='PAID'))fail('请先使用已付款的推荐订单。');
      o=await orders.bindCheckout(o.id,'wechat',appid,s.mchid);
      if(!o.wxTradeNo&&o.snapshot?.document?.unreviewedDraft)o=await orders.change(o.id,row=>{delete row.snapshot.document.unreviewedDraft;});
      if(!o.wxTradeNo)o=await orders.change(o.id,row=>{row.wxTradeNo=trade(row.id);});
      validate(o);
      if(o.wxPrepay){
        o=await sync(o);
        if(o.status!=='AWAITING_PAYMENT')return {provider:'wechat',status:o.status};
      }
      if(!o.wxPrepay||Date.now()-o.wxPrepay.time>105*60000){
        const result=await payment.signedRequest('/v3/pay/transactions/jsapi','POST',{
          appid,mchid:s.mchid,description:o.title,out_trade_no:o.wxTradeNo,notify_url:s.notifyUrl,
          amount:{total:o.amountFen,currency:'CNY'},payer:{openid},attach:o.productId
        });
        if(!result.prepay_id)fail('微信预下单失败。',502);
        o=await orders.change(o.id,row=>{
          if(row.status!=='AWAITING_PAYMENT')fail('订单已更新，请刷新。');
          row.wxPrepay={id:result.prepay_id,time:Date.now()};
        });
      }
      return {provider:'wechat',payment:createMiniProgramPayParams(appid,o.wxPrepay.id,s.privateKey)};
    }finally{busy.delete(o.id);}
  }
  async function refund(id,revision,confirm){
    const o=validate(orders.find(id));
    if(!o.paymentId?.startsWith('wx:')||o.revision!==revision||!['REFUND_REQUESTED','REFUNDING'].includes(o.status)||confirm!==true)fail('请核对退款订单状态。');
    const no='RF'+o.wxTradeNo;
    const r=o.refundCase;
    const amount=r?r.approvedFen:o.amountFen;
    if(r&&(!['SUBMITTING','PROCESSING'].includes(r.state)||o.status!=='REFUNDING'||!Number.isSafeInteger(amount)||amount<1||amount>o.amountFen))fail('退款尚未批准。');
    const base='/v3/refund/domestic/refunds';
    const query=r?r.state==='PROCESSING':o.status==='REFUNDING';
    const result=query?await payment.signedRequest(base+'/'+no,'GET'):
      await payment.signedRequest(base,'POST',{out_trade_no:o.wxTradeNo,out_refund_no:no,amount:{refund:amount,total:o.amountFen,currency:'CNY'}});
    if(result.out_trade_no!==o.wxTradeNo||result.out_refund_no!==no||result.amount?.refund!==amount||
      (o.refundId&&o.refundId!==result.refund_id)||
      result.amount.total!==o.amountFen||result.amount.currency!=='CNY'||!result.refund_id)fail('退款信息不一致，请核对商户平台。');
    return orders.change(id,row=>{
      if(row.revision!==revision)fail('请刷新订单。');
      row.refundId=result.refund_id;
      row.status=result.status==='SUCCESS'?'REFUNDED':result.status==='PROCESSING'?'REFUNDING':'REFUND_EXCEPTION';
      if(r){
        const current=row.refundCase;
        current.state=row.status==='REFUND_EXCEPTION'?'EXCEPTION':result.status;
        current.checkRequired=false;current.failures=0;
        current.queries=(current.queries||0)+1;
        current.nextQuery=Date.now()+(current.queries<=5?60000:Math.min(1800000,300000*(current.queries-5)));
        if(result.status==='SUCCESS'&&amount<row.amountFen)row.status=current.previous;
      }
    });
  }
  return {selected,ready,settle,sync,checkout,refund};
}
module.exports={createWechatServices};
