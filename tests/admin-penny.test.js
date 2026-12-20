const test=require('node:test'),assert=require('node:assert/strict');
const {createPenny}=require('../admin-penny');
test('one isolated real cent per verified admin, refund owned trade only',async()=>{
  const m=new Map(),cos={active:true,assertUnversioned(){},putOnce(k,b){if(m.has(k))throw Object.assign(Error(),{statusCode:409});m.set(k,b)},getBuffer:k=>m.get(k),remove:k=>m.delete(k),journalKeys:p=>[...m.keys()].filter(k=>k.startsWith(p+'/')).map(k=>k.split('/').pop())};
  const {privateKey}=require('crypto').generateKeyPairSync('rsa',{modulusLength:2048});
  const env={MP_ORDER_ENCRYPTION_KEY:'a'.repeat(32),MP_PAYMENT_ENABLED:'false',MP_SERVICE_PAYMENT_PROVIDER:'wechat'};
  let tx,refund,calls=0;
  const payment={getConfiguration:()=>({configurationComplete:true,ready:false,secrets:{privateKey,mchid:'merchant'}}),
    signedRequest:async(path,method,p)=>{
      calls++;
      if(path.endsWith('/jsapi')){
        assert.equal(p.amount.total,p.attach==='admin_settlement'?100:1);
        assert.match(p.out_trade_no,/^LDWXZ/);
        tx={...p,trade_type:'JSAPI',trade_state:'SUCCESS',transaction_id:'wx1'};
        return {prepay_id:'fixture'};
      }
      if(path.includes('/refund/')){
        if(p){assert.equal(p.out_trade_no,tx.out_trade_no);assert.equal(p.amount.refund,1);refund=p;}
        return {...refund,refund_id:'rf1',status:p?'PROCESSING':'SUCCESS'};
      }
      return tx;
    }};
  const make=()=>createPenny({cos,payment,appid:'app',ownerOf:x=>x,env});
  let api=make();await api.init();
  const user={mode:'user',openid:'alice'},role={isPlatformAdmin:true},pay={action:'pay',confirmed:true};
  for(const r of [{},{isTeacher:true},{isAdminWeb:true,isOwner:true}])await assert.rejects(api.run(user,r,pay));
  await assert.rejects(api.run({...user,mode:'demo'},role,pay));
  await assert.rejects(api.run(user,role,{...pay,amountFen:10}));
  await assert.rejects(api.run(user,role,{action:'pay'}));
  assert.equal(calls,0);
  const {id,payment:params}=await api.run(user,role,pay);
  assert.equal(params.package,'prepay_id=fixture');
  await assert.rejects(api.settle({...tx,amount:{total:199,currency:'CNY'}}));
  await api.settle(tx);
  api=make();await api.init();
  const run=body=>api.run(user,role,{id,...body});
  assert.equal((await run({action:'status'})).status,'PAID');
  const back={action:'refund',confirmed:true,id};
  await assert.rejects(api.run({...user,openid:'bob'},role,back));
  await assert.rejects(run({...back,confirmed:false}));
  assert.equal((await run(back)).status,'REFUNDING');
  assert.equal((await run({action:'refresh'})).status,'REFUNDED');
  await api.settle(tx);
  await assert.rejects(run(back));await assert.rejects(run(pay));
  assert.equal(calls,3);
  const old=await run({action:'status'});
  const yuan=body=>api.run(user,role,body,true);
  await assert.rejects(api.run(user,{},pay,true));
  await assert.rejects(api.run(user,{isTeacher:true},pay,true));
  await assert.rejects(yuan({...pay,amountFen:1}));
  await assert.rejects(yuan({action:'pay'}));
  await assert.rejects(yuan({...pay,id}));
  assert.equal((await yuan({action:'status'})).status,'NEW');
  const next=await yuan(pay);
  assert.notEqual(next.id,id);
  assert.equal(tx.attach,'admin_settlement');
  assert.equal(tx.amount.total,100);
  assert.notEqual(tx.out_trade_no,old.trade);
  tx.transaction_id='wx2';
  await assert.rejects(api.settle({...tx,amount:{total:1,currency:'CNY'}}));
  await api.settle(tx);
  api=make();await api.init();
  assert.equal((await yuan({action:'refresh',id:next.id})).status,'PAID');
  await assert.rejects(yuan(pay));
  await assert.rejects(yuan({...back,id:next.id}));
  await assert.rejects(run({...back,id:next.id}));
  assert.deepEqual(await run({action:'status'}),old);
  assert.equal(calls,4);
});
