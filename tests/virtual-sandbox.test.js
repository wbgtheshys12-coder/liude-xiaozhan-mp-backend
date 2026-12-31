const test=require('node:test');
const assert=require('node:assert/strict');
const {sandbox}=require('../virtual-sandbox');
const env={MP_VIRTUAL_PAY_SANDBOX_KEY:'test-only'};
const owner={mode:'user',openid:'owner'},role={isOwner:true};
const exchange=async()=>({openid:'owner',session_key:'secret'});
const input={action:'create',productId:'cv_review',code:'test',env:0};
test('fail closed',async()=>{
  const api=sandbox({env,exchange});
  assert.equal(sandbox({env:{}}).ready(),false);
  for(const r of [{},{isTeacher:true}])await assert.rejects(api.run(owner,r,input));
  await assert.rejects(api.run({...owner,studentPreview:true},role,input));
  await assert.rejects(api.run({...owner,openid:'other'},role,input));
  await assert.rejects(api.run(owner,role,{...input,productId:'invalid'}));
});
for(const [productId,price] of Object.entries({cv_review:19900,motivation_review:58800,recommendation_10:19900})){
  test(productId,async()=>{
    let paid_fee=price,status=2;
    const api=sandbox({env,exchange,token:async()=>'token',post:async(url,{body})=>{
      const {env,order_id}=JSON.parse(body);
      assert.equal(env,1);
      assert.equal(new URL(url).pathname,'/xpay/query_order');
      return {ok:true,json:async()=>({errcode:0,order:{order_id,paid_fee,status}})};
    }});
    const {outTradeNo,payment}=await api.run(owner,role,{...input,productId,goodsPrice:1});
    const data=JSON.parse(payment.signData);
    assert.equal(data.env,1);
    assert.equal(data.goodsPrice,price);
    assert.equal(data.productId,productId);
    assert.equal(payment.paySig,require('crypto').createHmac('sha256','test-only').update('requestVirtualPayment&'+payment.signData).digest('hex'));
    const query={action:'query',productId,outTradeNo};
    await assert.rejects(api.run({...owner,openid:'other'},role,query));
    for(let i=0;i<2;i++)assert.equal((await api.run(owner,role,query)).verified,true);
    status=5;
    assert.equal((await api.run(owner,role,query)).verified,false);
    status=2;paid_fee=1;
    assert.equal((await api.run(owner,role,query)).verified,false);
  });
}
