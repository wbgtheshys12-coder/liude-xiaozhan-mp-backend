const test=require('node:test'),assert=require('node:assert/strict');
const {createServiceOrders,TERMS_VERSION}=require('../service-orders');
const {createWechatServices}=require('../wechat-services');
const {privateKey}=require('node:crypto').generateKeyPairSync('rsa',{modulusLength:2048});
function setup(){
  let records=[];
  const orders=createServiceOrders({read:()=>structuredClone(records),write:(_,r)=>{records=structuredClone(r);return true;}});
  const o=orders.create('u',{productId:'recommendation_10',termsVersion:TERMS_VERSION,acceptedTerms:true,shareWithTeacher:true,clientRequestId:'abcdefgh123',snapshot:{}});
  const tx={appid:'app',mchid:'merchant',amount:{total:19900,currency:'CNY'},trade_type:'JSAPI',trade_state:'SUCCESS',payer:{openid:'u'},attach:o.productId,transaction_id:'123'};
  const state={count:0,durable:true};
  const payment={getConfiguration:()=>({ready:true,secrets:{privateKey,mchid:'merchant'}}),signedRequest:async(path,method,p)=>{
    if(path.endsWith('/jsapi')){tx.out_trade_no=p.out_trade_no;assert.equal(p.amount.total,19900);return {prepay_id:'a'};}
    if(path.includes('/refund/'))return {...p,status:'SUCCESS',refund_id:'rf'};
    return tx;
  }};
  const wx=createWechatServices({orders,payment,appid:'app',ownerOf:x=>x,onPaid:()=>state.count++,durable:()=>state.durable,env:{MP_SERVICE_PAYMENT_PROVIDER:'wechat',MP_SERVICE_FRAMEWORK_VISIBLE:'true'}});
  return {wx,o,orders,tx,state};
}
test('rejects ephemeral ledger, wrong owner, duplicate clicks and tampering',async()=>{
  const {wx,o,orders,tx,state}=setup();
  state.durable=false;await assert.rejects(wx.checkout(o,'u'));state.durable=true;
  await assert.rejects(wx.checkout(o,'other'));
  const pending=wx.checkout(o,'u');
  await assert.rejects(wx.checkout(o,'u'));
  assert.equal((await pending).payment.package,'prepay_id=a');
  for(const field of [{payer:{openid:'other'}},{amount:{total:1,currency:'CNY'}},{amount:{total:19900,currency:'USD'}},{attach:'cv_review'},{mchid:'x'}])await assert.rejects(()=>wx.settle({...tx,...field}));
  assert.equal(orders.find(o.id).status,'AWAITING_PAYMENT');
  assert.equal((await wx.sync(orders.find(o.id))).status,'PAID');
  await wx.settle(tx);assert.equal(state.count,1);
  await assert.rejects(()=>wx.settle({...tx,transaction_id:'x'}));
});
test('refunded order cannot be reopened by a delayed payment',async()=>{
  const {wx,o,orders,tx}=setup();
  await wx.checkout(o,'u');
  const paid=await wx.settle(tx);
  const r=orders.update('u',o.id,{revision:paid.revision,status:'REFUND_REQUESTED',note:'requested'},true);
  await assert.rejects(wx.refund(o.id,r.revision,false));
  assert.equal((await wx.refund(o.id,r.revision,true)).status,'REFUNDED');
  assert.equal((await wx.settle(tx)).status,'REFUNDED');
  await assert.rejects(wx.refund(o.id,r.revision,true));
});
