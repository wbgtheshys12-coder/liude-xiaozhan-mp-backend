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
function decodeReply(r){
    assert.equal(r.MsgSignature,sign(r.TimeStamp,r.Nonce,r.Encrypt));
    const d=crypto.createDecipheriv('aes-256-cbc',key,key.subarray(0,16)).setAutoPadding(false);
    const plain=Buffer.concat([d.update(r.Encrypt,'base64'),d.final()]);
    return JSON.parse(plain.toString('utf8',20,20+plain.readUInt32BE(16))).ErrCode;
}
function encryptedNotify(notify){
  const api=push({appid,env,notify,now:()=>Number(timestamp)*1000});
  return async event=>decodeReply(await api.handle('POST',...fixture({...event,MsgType:'event'})))===0;
}
module.exports={push,appid,env,timestamp,nonce,sign,fixture,decodeReply,encryptedNotify};
