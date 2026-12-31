const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {push}=require('../xpay-push');
const key=crypto.randomBytes(32);
const env={MP_XPAY_PUSH_TOKEN:'test123',MP_XPAY_PUSH_AES_KEY:key.toString('base64').slice(0,-1)};
const appid='wxfixture',timestamp='1780000000',nonce='123';
const sign=(...p)=>crypto.createHash('sha1').update(['test123',...p].sort().join('')).digest('hex');
function fixture(event,id=appid){
  const body=Buffer.from(JSON.stringify(event));
  const len=Buffer.alloc(4);len.writeUInt32BE(body.length);
  const bytes=Buffer.concat([crypto.randomBytes(16),len,body,Buffer.from(id)]);
  const pad=32-bytes.length%32;
  const c=crypto.createCipheriv('aes-256-cbc',key,key.subarray(0,16)).setAutoPadding(false);
  const Encrypt=Buffer.concat([c.update(Buffer.concat([bytes,Buffer.alloc(pad,pad)])),c.final()]).toString('base64');
  return [new URLSearchParams({timestamp,nonce,encrypt_type:'aes',msg_signature:sign(timestamp,nonce,Encrypt)}),JSON.stringify({Encrypt})];
}
test('push verification, encrypted response, reject unsigned/expired/wrong app',async()=>{
  let count=0;
  const api=push({appid,env,notify:async()=>{count++;return true;},now:()=>Number(timestamp)*1000});
  assert.equal(push({env:{},appid}).ready(),false);
  assert.equal(await api.handle('GET',new URLSearchParams({timestamp,nonce,signature:sign(timestamp,nonce),echostr:'ok'})),'ok');
  for(const Event of ['xpay_goods_deliver_notify','xpay_refund_notify']){
    const event={Event,MsgType:'event'};
    const [q,body]=fixture(event);
    const r=await api.handle('POST',q,body);
    assert.equal(r.MsgSignature,sign(r.TimeStamp,r.Nonce,r.Encrypt));
    const d=crypto.createDecipheriv('aes-256-cbc',key,key.subarray(0,16)).setAutoPadding(false);
    const plain=Buffer.concat([d.update(r.Encrypt,'base64'),d.final()]);
    assert.equal(JSON.parse(plain.toString('utf8',20,20+plain.readUInt32BE(16))).ErrCode,0);
    await assert.rejects(api.handle('POST',...fixture(event,'wrong')));
    q.set('msg_signature','0'.repeat(40));
    await assert.rejects(api.handle('POST',q,body));
    q.set('timestamp','1000000000');
    await assert.rejects(api.handle('POST',q,body));
    await assert.rejects(api.handle('POST',new URLSearchParams({timestamp,nonce}),JSON.stringify(event)));
  }
  assert.equal(count,2);
});
