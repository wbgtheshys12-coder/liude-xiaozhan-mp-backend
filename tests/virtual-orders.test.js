const test=require('node:test');
const assert=require('node:assert/strict');
const {PLANS,TERMS_VERSION,createServiceOrders}=require('../service-orders');
const {virtualOrders}=require('../virtual-orders');
const {createRefunds}=require('../refunds');
const {sandbox}=require('../virtual-sandbox');
for(const channel of [0,7])for(const plan of PLANS)test('xpay service lifecycle '+channel+' '+plan.id,async()=>{
  let rows=[],grants=0,acks=0,returns=0,status=1,price=plan.amountFen;
  const orders=createServiceOrders({read:()=>structuredClone(rows),write:(_,v)=>{rows=structuredClone(v);return true;}});
  const api=sandbox({env:{MP_VIRTUAL_PAY_SANDBOX_KEY:'fixture'},exchange:async()=>({openid:'oid',session_key:'test'}),
    token:async()=>'token',post:async(url,{body})=>{
      const data=JSON.parse(body);
      assert.equal(data.env,1);
      const path=new URL(url).pathname;
      if(path==='/xpay/notify_provide_goods')acks++;
      if(path==='/xpay/refund_order'){
        assert.equal(data.refund_fee,plan.amountFen);
        assert.equal(data.left_fee,plan.amountFen);
        returns++;
      }
      return {ok:true,json:async()=>({errcode:0,order:{order_id:data.order_id,wx_order_id:'wx123',order_type:channel,status,
        paid_fee:price,left_fee:[5,8].includes(status)?0:price,product_id:plan.id}})};
    }});
  const flow=virtualOrders({orders,api,ownerOf:x=>'user-'+x,onPaid:async()=>{grants++}});
  const notify=require('./xpay-fixture').encryptedNotify(flow.notify);
  const refunds=createRefunds({orders,virtualRefund:flow.refund,env:{}});
  const owner='user-oid',session={openid:'oid',mode:'user'},role={isOwner:true};
  const {id}=orders.create(owner,{termsVersion:TERMS_VERSION,acceptedTerms:true,shareWithTeacher:true,
    productId:plan.id,clientRequestId:'fixture-123',snapshot:{document:{type:plan.id==='cv_review'?'cv':'motivation',
      language:'en',form:{latinName:'Test',education:'test',targetProgram:'test'}}}},{testMode:true});
  const input={productId:plan.id,code:'fake',action:'create',serviceId:id};
  await assert.rejects(flow.run(session,{},input));
  const {outTradeNo}=await flow.run(session,role,input);
  const query={action:'query',productId:plan.id,outTradeNo};
  function assertLocked(){
    assert.equal(orders.unusedTestRecommendation(owner),undefined);
    assert.throws(()=>orders.useTestRecommendation(owner,id,[]));
    assert.throws(()=>orders.draftOrder(id));
    assert.throws(()=>orders.startReviewDraft(id));
  }
  assertLocked();
  const goods={Event:'xpay_goods_deliver_notify',Env:1,OpenId:'oid',OutTradeNo:outTradeNo,
    GoodsInfo:{ProductId:plan.id,Quantity:1},WeChatPayInfo:{MchOrderNo:'wx123'}};
  assert.equal(await flow.notify({...goods,Env:0}),false);
  assert.equal(await flow.notify({...goods,OpenId:'other'}),false);
  assert.equal(await flow.notify(goods),false);
  await assert.rejects(flow.run(session,role,input));
  assert.throws(()=>orders.simulatePaid(owner,id));
  assert.equal(orders.publicOrder(orders.find(id)).xpay,undefined);
  await flow.run(session,role,query);
  status=2;price=1;
  await flow.run(session,role,query);
  assert.equal(orders.find(id).status,'AWAITING_PAYMENT');
  price=plan.amountFen;
  assert.deepEqual(await Promise.all([notify(goods),notify(goods)]),[true,true]);
  await flow.run(session,role,query);
  assert.equal(grants,1);assert.equal(acks,1);
  assert.equal(orders.find(id).status,'PAID');
  if(!plan.review)assert.equal(orders.unusedTestRecommendation(owner).id,id);
  else assert.equal(orders.draftOrder(id).id,id);
  if(channel===7){
    await assert.rejects(refunds.request(owner,{id,revision:orders.find(id).revision,reason:'test',confirmed:true}));
    status=8;await flow.run(session,role,query);
    assert.equal(orders.find(id).status,'REFUNDED');
    assertLocked();
    assert.equal(returns,0);
    return;
  }
  const r=await refunds.request(owner,{id,revision:orders.find(id).revision,reason:'test',confirmed:true});
  assert.equal(returns,0);
  const decision={id,revision:r.revision,action:'approve',amountFen:price,confirmed:true,reply:'test'};
  await assert.rejects(refunds.decide('staff',{...decision,amountFen:1}));
  await refunds.decide('staff',decision);
  assert.equal(returns,1);assert.equal(orders.find(id).status,'REFUNDING');
  await flow.run(session,role,query);
  assert.equal(returns,1);
  const refund={Event:'xpay_refund_notify',MchOrderId:outTradeNo,OpenId:'oid',WxOrderId:'wx123',RefundFee:price,RetCode:0};
  assert.equal(await notify(refund),false);
  status=5;assert.equal(await notify(refund),true);
  assert.equal(await notify(refund),true);
  status=2;await flow.run(session,role,query);
  assert.equal(orders.find(id).status,'REFUNDED');
  assertLocked();
});
