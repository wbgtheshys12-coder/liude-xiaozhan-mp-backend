const test=require('node:test'),assert=require('node:assert/strict');
const {createServiceOrders,TERMS_VERSION}=require('../service-orders');
const {createWechatServices}=require('../wechat-services');
const {privateKey}=require('node:crypto').generateKeyPairSync('rsa',{modulusLength:2048});
function setup(productId='recommendation_10',total=19900){
  let records=[];
  const orders=createServiceOrders({read:()=>structuredClone(records),write:(_,r)=>{records=structuredClone(r);return true;}});
  const o=orders.create('u',{productId,termsVersion:TERMS_VERSION,acceptedTerms:true,shareWithTeacher:true,clientRequestId:'abcdefgh123',snapshot:{}});
  const tx={appid:'app',mchid:'merchant',amount:{total,currency:'CNY'},trade_type:'JSAPI',trade_state:'SUCCESS',payer:{openid:'u'},attach:o.productId,transaction_id:'123'};
  const state={count:0,durable:true};
  const payment={getConfiguration:()=>({ready:true,secrets:{privateKey,mchid:'merchant'}}),signedRequest:async(path,method,p)=>{
    if(path.endsWith('/jsapi')){tx.out_trade_no=p.out_trade_no;assert.equal(p.amount.total,total);return {prepay_id:'a'};}
    if(path.includes('/refund/')&&state.refund)return state.refund(method,p);
    if(path.includes('/refund/'))return {...p,status:'SUCCESS',refund_id:'rf'};
    return tx;
  }};
  state.env={MP_SERVICE_PAYMENT_PROVIDER:'wechat',MP_SERVICE_FRAMEWORK_VISIBLE:'true',MP_JSAPI_APPROVED_PRODUCTS:productId};
  const wx=createWechatServices({orders,payment,appid:'app',ownerOf:x=>x,onPaid:()=>state.count++,durable:()=>state.durable,env:state.env});
  return {wx,o,orders,tx,state};
}
test('ordinary JSAPI defaults off and rejects orders outside the approved products',async()=>{
  const {wx,o,state,tx}=setup();
  for(const value of [undefined,'','*','unknown','cv_review']){
    state.env.MP_JSAPI_APPROVED_PRODUCTS=value;
    assert.equal(wx.ready(),value==='cv_review');
    assert.equal(wx.ready(o.productId),false);
    await assert.rejects(wx.checkout(o,'u'),/尚未开放/);
    assert.equal(tx.out_trade_no,undefined);
  }
});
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
for(const [product,total] of [['motivation_review',58800],['cv_review',19900],['recommendation_10',19900]]){
  test(product+' mock refund processing, query and duplicate callback',async()=>{
    const {wx,o,orders,tx,state}=setup(product,total);
    await wx.checkout(o,'u');
    const paid=await wx.settle(tx);
    const r=orders.update('u',o.id,{revision:paid.revision,status:'REFUND_REQUESTED',note:'test'},true);
    const methods=[];
    let request;
    state.refund=(method,p)=>{
      methods.push(method);
      if(p)request=p;
      assert.deepEqual(request.amount,{refund:total,total,currency:'CNY'});
      return {...request,refund_id:'fixture',status:p?'PROCESSING':'SUCCESS'};
    };
    const pending=await wx.refund(o.id,r.revision,true);
    assert.equal(pending.status,'REFUNDING');
    const done=await wx.refund(o.id,pending.revision,true);
    assert.equal(done.status,'REFUNDED');
    await assert.rejects(wx.refund(o.id,done.revision,true));
    assert.equal((await wx.settle(tx)).status,'REFUNDED');
    assert.deepEqual(methods,['POST','GET']);
  });
}
test('human decision, private evidence, notice retries, partial refund and idempotent recovery',async()=>{
  const {wx,o,orders,tx,state}=setup();
  await wx.checkout(o,'u');const paid=await wx.settle(tx);
  let time=0,count=0,files=new Map(),posts=[];
  const env={MP_ORDER_ENCRYPTION_KEY:'a'.repeat(32),MP_AFTER_SALES_WEBHOOK_URL:'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fixture'};
  const service=require('../refunds').createRefunds({orders,wx,env,now:()=>time,
    cos:{active:true,putOnce:(k,b)=>files.set(k,b),getBuffer:k=>files.get(k)},
    send:async(url,msg)=>{count++;if(count===1)throw Error();assert.match(msg.text.content,/example reason/);assert.doesNotMatch(msg.text.content,/138-1234/);}});
  const id=o.id,proof=Buffer.from('89504e470d0a1a0a0001020304','hex').toString('base64');
  const request={id,revision:paid.revision,reason:'example reason +86 138-1234-5678',confirmed:true,proof};
  const pending=await service.request('u',request);
  assert.ok(!(JSON.stringify(orders.publicOrder(pending)).includes('private-orders')));
  assert.notEqual([...files.values()][0].toString('base64'),proof);
  assert.ok((await service.proof(id)).image.endsWith(proof));
  await service.tick();time+=61000;await service.tick();
  assert.equal(orders.find(id).refundCase.notice,'SENT');
  const decision={id,confirmed:true,reply:'example response',action:'reject',revision:orders.find(id).revision};
  const rejected=await service.decide('staff',decision);assert.equal(rejected.status,'PAID');
  const second=await service.request('u',{...request,revision:rejected.revision});
  const approve={...decision,action:'approve',amountFen:5000,revision:second.revision};
  await assert.rejects(service.decide('staff',approve));
  env.MP_WECHAT_REFUNDS_ENABLED='true';
  state.refund=(method,p)=>{
    if(method==='POST'){
      posts.push(p);if(posts.length===1)throw Error('timeout');
      return {...p,status:'PROCESSING',refund_id:'rf'};
    }
    return {...posts[0],status:'SUCCESS',refund_id:'rf'};
  };
  const first=await service.decide('staff',approve);
  assert.equal(first.status,'REFUNDING');
  await assert.rejects(service.decide('staff',approve));
  const sync=()=>service.decide('staff',{...decision,revision:orders.find(id).revision,action:'sync'});
  await sync();assert.deepEqual(posts[0],posts[1]);assert.equal(posts[1].amount.refund,5000);
  const done=await sync();assert.equal(done.status,'PAID');assert.equal(done.refundCase.state,'SUCCESS');
  await service.tick();assert.equal(count,2);
  assert.equal(orders.publicOrder(done).canRequestRefund,false);
  await assert.rejects(sync());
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
