'use strict';
const crypto=require('node:crypto');
const wecom=require('./wecom-delivery');
const fail=(message,statusCode=409)=>{throw Object.assign(Error(message),{statusCode});};
const active=['PAID','REVIEWING','NEEDS_INFO','DELIVERED'];
function eligible(o){
  return !o.appleIap&&active.includes(o.status)&&!o.refundCase?.approvedFen&&
    (o.testMode?(o.xpay?o.paymentId?.startsWith('xpay-test:'):o.paymentId==='internal-test:'+o.id):o.checkoutProvider==='wechat'&&o.paymentId?.startsWith('wx:'));
}
function summary(o,staff){
  const r=o.refundCase;
  if(!r)return null;
  return {state:r.state,reason:r.reason,requestedAt:r.requestedAt,reply:r.reply,approvedFen:r.approvedFen,
    hasProof:!!r.proof,decidedAt:r.decidedAt,...(staff?{notice:r.notice,checkRequired:!!r.checkRequired}:{} )};
}
function createRefunds({orders,wx,virtualRefund,cos,env=process.env,send=wecom.deliver,now=Date.now}){
  const busy=new Set();
  const targets=test=>{
    const live=env.MP_REFUND_WEBHOOK_URL||env.MP_AFTER_SALES_WEBHOOK_URL||env.MP_CUSTOMER_MESSAGE_WEBHOOK_URL;
    const sandbox=env.MP_REFUND_TEST_WEBHOOK_URL||env.MP_DOCUMENT_TEST_GROUP_WEBHOOK_URL;
    try{
      const url=wecom.destination(test?sandbox:live).href;
      if([...(test?[live,env.MP_DOCUMENT_GROUP_WEBHOOK_URL]:[sandbox,env.MP_DOCUMENT_TEST_GROUP_WEBHOOK_URL])].filter(Boolean).some(x=>wecom.destination(x).href===url))return null;
      return url;
    }catch{return null;}
  };
  const enabled=()=>env.MP_WECHAT_REFUNDS_ENABLED==='true';
  const key=()=>crypto.createHash('sha256').update('refund-evidence:'+env.MP_ORDER_ENCRYPTION_KEY).digest();
  async function evidence(id,data){
    if(!data)return;
    if(typeof data!=='string'||data.length>1400000||!/^[a-zA-Z0-9+/]+=*$/.test(data))fail('请上传不超过 1 MB 的图片。',400);
    const bytes=Buffer.from(data,'base64');
    if(bytes.length>1048576||!(bytes.subarray(0,3).toString('hex')==='ffd8ff'||bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'))fail('仅支持 JPG 或 PNG 图片。',400);
    if(!cos?.active||!(env.MP_ORDER_ENCRYPTION_KEY?.length>=32))fail('凭证存储不可用，请稍后重试或移除图片。',503);
    const path='private-orders/refund-proof/'+crypto.randomUUID();
    const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key(),iv);
    cipher.setAAD(Buffer.from(id));
    await cos.putOnce(path,Buffer.concat([iv,cipher.update(bytes),cipher.final(),cipher.getAuthTag()]));
    return path;
  }
  async function proof(id){
    const path=orders.find(id)?.refundCase?.proof;
    if(!path)fail('没有凭证。',404);
    const data=await cos.getBuffer(path),c=crypto.createDecipheriv('aes-256-gcm',key(),data.subarray(0,12));
    c.setAAD(Buffer.from(id));c.setAuthTag(data.subarray(-16));
    const bytes=Buffer.concat([c.update(data.subarray(12,-16)),c.final()]);
    return {image:'data:image/'+(bytes[0]===255?'jpeg':'png')+';base64,'+bytes.toString('base64')};
  }
  async function request(owner,body){
    const {id,revision}=body,reason=typeof body.reason==='string'?body.reason.trim():'';
    if(!reason||reason.length>500||body.confirmed!==true)fail('请填写 1–500 字退款理由并确认提交。',400);
    const check=o=>{if(o.owner!==owner||!eligible(o)||o.revision!==revision)fail('订单已变化或已有退款，请刷新。');};
    check(orders.owned(owner,id));
    const path=await evidence(id,body.proof);
    return orders.change(id,o=>{
      check(o);
      if(o.refundCase)o.refundHistory=[...(o.refundHistory||[]),o.refundCase];
      o.refundCase={key:crypto.randomUUID(),previous:o.status,reason,proof:path,state:'PENDING',
        requestedAt:new Date(now()).toISOString(),notice:'PENDING',attempts:0};
      o.status='REFUND_REQUESTED';
    });
  }
  async function notify(o){
    if(o.status!=='REFUND_REQUESTED'||o.refundCase?.state!=='PENDING')fail('该申请已处理，无需重发提醒。',409);
    const r=o.refundCase,url=targets(o.testMode);
    const origin=env.MP_DOCUMENT_ADMIN_ORIGIN||'https://liude-xiaozhan-mp-backend.onrender.com';
    const reason=r.reason.normalize('NFKC').replace(/[\x00-\x1f<>]/g,' ').replace(/https?:\S+|\S+@\S+|\+?\d(?:[\s().-]*\d){6,}x?/gi,'[已隐藏]').replace(/@/g,'＠').slice(0,120);
    const content=[o.testMode?'【模拟退款 · 未扣款】':'【退款申请 · 待人工审核】',o.title+' · 订单金额 ¥'+(o.amountFen/100).toFixed(2),
      '订单：'+o.id,'理由摘要：'+reason,'请登录后台核对，勿在群内发送学生资料。',origin.replace(/\/$/,'')+'/admin#payments/'+encodeURIComponent(o.id)].join('\n');
    let ok=false;
    if(url)try{await send(url,{msgtype:'text',text:{content}});ok=true;}catch{}
    return orders.change(o.id,row=>{
      const cur=row.refundCase;
      if(cur?.key!==r.key)fail('申请已变化');
      cur.attempts++;
      cur.notice=ok?'SENT':cur.attempts>=5?'FAILED':'RETRYING';
      cur.nextNotice=now()+30000*2**cur.attempts;
    });
  }
  async function execute(o){
    if(o.xpay&&o.testMode&&o.status==='REFUNDING')return virtualRefund(o);
    if(o.testMode||!enabled()||!['SUBMITTING','PROCESSING'].includes(o.refundCase?.state))fail('正式退款尚未授权或已处理。',403);
    try{return await wx.refund(o.id,o.revision,true);}
    catch{
      return orders.change(o.id,row=>{
        if(row.revision!==o.revision)fail('状态已更新，请刷新。');
        const r=row.refundCase;
        r.failures=(r.failures||0)+1;
        r.nextQuery=now()+Math.min(1800000,60000*2**r.failures);
        r.checkRequired=true;
      });
    }
  }
  async function locked(id,task){
    if(busy.has(id))fail('正在处理，请稍后刷新。');
    busy.add(id);try{return await task();}finally{busy.delete(id);}
  }
  async function decide(actor,body){
    const {id,revision,action,amountFen,confirmed}=body;
    const reply=typeof body.reply==='string'?body.reply.trim():'';
    return locked(id,async()=>{
      const o=orders.find(id);
      if(!o?.refundCase||revision!==o.revision||confirmed!==true)fail('请刷新并确认该申请。');
      if(action==='retryNotice'&&o.refundCase.notice==='FAILED')return notify(o);
      if(action==='sync')return execute(o);
      if(!['approve','reject'].includes(action)||!reply||reply.length>500)fail('请填写处理说明（1–500 字）。',400);
      const approve=action==='approve';
      if(approve&&o.xpay&&amountFen!==o.amountFen)fail('微信沙箱仅支持整单退款。',400);
      if(approve&&!o.testMode&&!enabled())fail('正式退款尚未授权。',403);
      if(approve&&(!Number.isSafeInteger(amountFen)||amountFen<1||amountFen>o.amountFen))fail('退款金额不正确。',400);
      const saved=await orders.change(id,row=>{
        const r=row.refundCase;
        if(row.revision!==revision||row.status!=='REFUND_REQUESTED'||r.state!=='PENDING')fail('申请已处理。');
        Object.assign(r,{reply,actor,decidedAt:new Date(now()).toISOString()});
        if(!approve){r.state='REJECTED';row.status=r.previous;return;}
        r.approvedFen=amountFen;
        if(row.testMode&&!row.xpay){
          r.state='SUCCESS';
          row.status=amountFen===row.amountFen?'REFUNDED':r.previous;
        }else{
          r.state='SUBMITTING';
          r.nextQuery=now()+60000;
          row.status='REFUNDING';
        }
      });
      return approve&&(!saved.testMode||saved.xpay)?execute(saved):saved;
    });
  }
  async function tick(){
    const items=orders.list().filter(o=>o.refundCase&&!busy.has(o.id));
    const message=items.find(o=>o.status==='REFUND_REQUESTED'&&o.refundCase.state==='PENDING'&&['PENDING','RETRYING'].includes(o.refundCase.notice)&&!(o.refundCase.nextNotice>now()));
    if(message)await locked(message.id,()=>notify(message));
    const due=items.find(o=>!o.testMode&&o.status==='REFUNDING'&&['SUBMITTING','PROCESSING'].includes(o.refundCase.state)&&
      !(o.refundCase.nextQuery>now())&&!(o.refundCase.failures>=5));
    if(enabled()&&due)await locked(due.id,()=>execute(orders.find(due.id)));
  }
  return {request:(owner,body)=>locked(body.id,()=>request(owner,body)),decide,proof,tick,enabled,configured:test=>!!targets(test)};
}
module.exports={createRefunds,eligible,summary};
