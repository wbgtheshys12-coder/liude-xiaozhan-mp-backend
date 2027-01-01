const test=require('node:test');
const assert=require('node:assert/strict');
const {push,appid,env,timestamp,nonce,sign,fixture,decodeReply}=require('./xpay-fixture');
test('push verification, encrypted response, reject unsigned/expired/wrong app',async()=>{
  let count=0;
  const api=push({appid,env,notify:async()=>{count++;return true;},now:()=>Number(timestamp)*1000});
  assert.equal(push({env:{},appid}).ready(),false);
  assert.equal(await api.handle('GET',new URLSearchParams({timestamp,nonce,signature:sign(timestamp,nonce),echostr:'ok'})),'ok');
  for(const Event of ['xpay_goods_deliver_notify','xpay_refund_notify']){
    const event={Event,MsgType:'event'};
    const [q,body]=fixture(event);
    const r=await api.handle('POST',q,body);
    assert.equal(decodeReply(r),0);
    await assert.rejects(api.handle('POST',...fixture(event,'wrong')));
    q.set('msg_signature','0'.repeat(40));
    await assert.rejects(api.handle('POST',q,body));
    q.set('timestamp','1000000000');
    await assert.rejects(api.handle('POST',q,body));
    await assert.rejects(api.handle('POST',new URLSearchParams({timestamp,nonce}),JSON.stringify(event)));
  }
  assert.equal(count,2);
});
