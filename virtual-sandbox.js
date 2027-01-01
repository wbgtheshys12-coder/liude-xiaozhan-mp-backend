'use strict';
const crypto=require('node:crypto');
const {PLANS}=require('./service-orders');
const mac=(key,msg)=>crypto.createHmac('sha256',key).update(msg).digest('hex');

function sandbox({env=process.env,exchange,token,post=fetch,adminLive=false}) {
  const key=adminLive?env.MP_VIRTUAL_PAY_APP_KEY:env.MP_VIRTUAL_PAY_SANDBOX_KEY;
  const environment=adminLive?0:1;
  const offerId='1450795002';
  const ready=()=>Boolean(key && key.trim()===key && (adminLive?key!==env.MP_VIRTUAL_PAY_SANDBOX_KEY:key!==env.MP_VIRTUAL_PAY_APP_KEY) &&
    (!env.MP_VIRTUAL_PAY_OFFER_ID || env.MP_VIRTUAL_PAY_OFFER_ID===offerId));
  function allowed(session,role){
    return ready() && session?.mode==='user' && !session.studentPreview &&
      !!session.openid && (adminLive?role?.isOwner===true:!!(role?.isOwner||role?.isPlatformAdmin));
  }
  async function run(session,role,input){
    if(!allowed(session,role))throw Error('disabled');
    const plan=PLANS.find(p=>p.id===input.productId);
    if(!plan)throw Error('product');
    const openid=session.openid, productId=adminLive?trialProducts[plan.id]:plan.id, goodsPrice=adminLive?100:plan.amountFen;
    if(adminLive&&(!productId||input.action!=='create'||input.confirmedFen!==100))throw Error('trial');
    const orderId=nonce=>(adminLive?'AT':'SB')+nonce+mac(key,JSON.stringify([openid,productId,goodsPrice,nonce])).slice(0,18);
    if(input.action==='create'){
      if(!input.code||typeof input.code!=='string')throw Error('code');
      const login=await exchange(input.code);
      if(login.openid!==openid||!login.session_key)throw Error('login');
      const outTradeNo=orderId(crypto.randomBytes(6).toString('hex'));
      const signData=JSON.stringify({offerId,buyQuantity:1,env:environment,currencyType:'CNY',
        productId,goodsPrice,outTradeNo,attach:productId});
      return {outTradeNo,payment:{mode:'short_series_goods',signData,
        paySig:mac(key,'requestVirtualPayment&'+signData),signature:mac(login.session_key,signData)}};
    }
    const id=input.outTradeNo;
    if(input.action!=='query'||!/^SB[a-f0-9]{30}$/.test(id)||orderId(id.slice(2,14))!==id)throw Error('order');
    const {errcode,order}=await request('query_order',{openid,order_id:id});
    if(errcode!==0||!order)return {verified:false,errcode:Number(errcode)||-1};
    if(order.order_id!==id || (order.openid && order.openid!==openid) ||
       (order.env!=null && order.env!==1) || (order.product_id && order.product_id!==productId))throw Error('mismatch');
    return {status:order.status,verified:[2,3,4].includes(order.status)&&Number(order.paid_fee)===goodsPrice};
  }
  async function request(method,data){
    if((adminLive&&method==='refund_order')||!ready()||!['query_order','refund_order','notify_provide_goods'].includes(method))throw Error('disabled');
    const path='/xpay/'+method;
    const body=JSON.stringify({...data,env:environment});
    const signal=AbortSignal.timeout(14000);
    const params=new URLSearchParams({access_token:await token(signal),pay_sig:mac(key,path+'&'+body)});
    const response=await post('https://api.weixin.qq.com'+path+'?'+params,{
      method:'POST',headers:{'Content-Type':'application/json'},body,signal});
    if(!response.ok)throw Error('network');
    return response.json();
  }
  return {ready,allowed,run,request};
}
const trialProducts=Object.freeze({recommendation_10:'qa_rec_1',motivation_review:'qa_letter_1',cv_review:'qa_cv_1'});
module.exports={sandbox,trialProducts};
