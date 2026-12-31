'use strict';
const crypto=require('node:crypto');
const digest=(...parts)=>crypto.createHash('sha1').update(parts.sort().join('')).digest('hex');
function push({env=process.env,appid,notify,now=Date.now}){
  const token=env.MP_XPAY_PUSH_TOKEN||'',secret=env.MP_XPAY_PUSH_AES_KEY||'';
  const key=Buffer.from(secret+'=','base64');
  const ready=()=>!!appid&&/^[A-Za-z0-9]{3,32}$/.test(token)&&/^[A-Za-z0-9+/]{43}$/.test(secret)&&key.length===32;
  function verify(signature,...parts){
    if(!/^[a-f0-9]{40}$/.test(signature)||!crypto.timingSafeEqual(Buffer.from(signature),Buffer.from(digest(token,...parts))))throw Error('signature');
  }
  function decode(ciphertext){
    const decipher=crypto.createDecipheriv('aes-256-cbc',key,key.subarray(0,16));
    decipher.setAutoPadding(false);
    const bytes=Buffer.concat([decipher.update(ciphertext,'base64'),decipher.final()]);
    const pad=bytes.at(-1);
    if(!pad||pad>32||bytes.length%32||bytes.length<20+pad||!bytes.subarray(-pad).equals(Buffer.alloc(pad,pad)))throw Error('padding');
    const end=20+bytes.readUInt32BE(16);
    if(end+Buffer.byteLength(appid)!==bytes.length-pad||bytes.toString('utf8',end,bytes.length-pad)!==appid)throw Error('appid');
    return JSON.parse(bytes.toString('utf8',20,end));
  }
  function encode(payload){
    const data=Buffer.from(JSON.stringify(payload)),len=Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const plain=Buffer.concat([crypto.randomBytes(16),len,data,Buffer.from(appid)]);
    const n=32-plain.length%32;
    const cipher=crypto.createCipheriv('aes-256-cbc',key,key.subarray(0,16));
    cipher.setAutoPadding(false);
    const Encrypt=Buffer.concat([cipher.update(Buffer.concat([plain,Buffer.alloc(n,n)])),cipher.final()]).toString('base64');
    const TimeStamp=String(Math.floor(now()/1000)),Nonce=crypto.randomBytes(12).toString('hex');
    return {Encrypt,TimeStamp,Nonce,MsgSignature:digest(token,TimeStamp,Nonce,Encrypt)};
  }
  async function handle(method,q,raw){
    if(!ready())throw Error('disabled');
    const ts=q.get('timestamp'),nonce=q.get('nonce');
    if(!nonce||nonce.length>128||!/^\d{10}$/.test(ts)||Math.abs(now()/1000-Number(ts))>300)throw Error('expired');
    if(method==='GET'){
      verify(q.get('signature'),ts,nonce);
      return q.get('echostr')||'';
    }
    if(method!=='POST'||q.get('encrypt_type')!=='aes')throw Error('unsafe');
    const {Encrypt}=JSON.parse(raw);
    if(typeof Encrypt!=='string'||!Encrypt)throw Error('cipher');
    verify(q.get('msg_signature'),ts,nonce,Encrypt);
    const event=decode(Encrypt);
    if(event.MsgType!=='event'||!['xpay_goods_deliver_notify','xpay_refund_notify'].includes(event.Event))throw Error('event');
    const ok=await notify(event);
    return encode({ErrCode:ok?0:1,ErrMsg:ok?'ok':'retry'});
  }
  return {handle,ready};
}
module.exports={push};
