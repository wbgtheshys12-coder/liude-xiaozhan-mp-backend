'use strict';
const crypto=require('node:crypto');
const {createServiceOrders}=require('./service-orders');
const name=n=>String(n).padStart(12,'0')+'.bin';
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const unavailable=()=>Object.assign(Error('订单存储未就绪，请稍后刷新，勿重复支付。'),{statusCode:503});
const writes=new Set('pdfEvent create cancelTestOrder bindCheckout paid simulatePaid useTestRecommendation update shareRecommendation contact deliver claimReminder settleReminder retryReminder startReviewDraft finishReviewDraft change'.split(' '));
function createJournal({cos,secret,options,prefix='private-orders/v1'}){
  let ready=false,rows=[],seq=0,previous='',tail=Promise.resolve();
  const key=crypto.createHash('sha256').update(secret||'').digest();
  const path=n=>prefix+'/'+name(n);
  function seal(data,n){
    const iv=crypto.randomBytes(12);
    const c=crypto.createCipheriv('aes-256-gcm',key,iv);
    c.setAAD(Buffer.from(path(n)));
    return Buffer.concat([iv,c.update(JSON.stringify(data)),c.final(),c.getAuthTag()]);
  }
  function open(b,n){
    const c=crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
    c.setAAD(Buffer.from(path(n)));c.setAuthTag(b.subarray(-16));
    return JSON.parse(Buffer.concat([c.update(b.subarray(12,-16)),c.final()]).toString());
  }
  async function commit(changes){
    const n=seq+1,b=seal({previous,changes},n);
    try{
      await cos.assertUnversioned();
      await cos.putOnce(path(n),b);
      if(!(await cos.getBuffer(path(n))).equals(b))throw unavailable();
    }catch{
      ready=false;
      throw unavailable();
    }
    seq=n;previous=hash(b);
  }
  async function init(){
    if(!cos.active||!secret||secret.length<32||seq)throw unavailable();
    await cos.assertUnversioned();
    const probe='private-orders/check/'+crypto.randomUUID();
    await cos.putOnce(probe,Buffer.from('1'));
    let blocked=false;
    try{await cos.putOnce(probe,Buffer.from('2'));}
    catch(e){blocked=Number(e.statusCode)===409||Number(e.statusCode)===412;}
    if(!blocked||(await cos.getBuffer(probe)).toString()!=='1')throw unavailable();
    await cos.remove(probe);
    const keys=(await cos.journalKeys(prefix)).sort();
    const map=new Map();
    for(let i=0;i<keys.length;i+=8){
      const batch=await Promise.all(keys.slice(i,i+8).map((_,j)=>cos.getBuffer(path(i+j+1))));
      for(const b of batch){
        if(keys[seq]!==name(seq+1))throw unavailable();
        const entry=open(b,seq+1);
        if(entry.previous!==previous||!Array.isArray(entry.changes))throw unavailable();
        for(const row of entry.changes){
          if(!row.id||!row.owner)throw unavailable();
          map.set(row.id,row);
        }
        seq++;previous=hash(b);
      }
    }
    if(!seq){
      const old=await options.seed();
      if(!Array.isArray(old)||old.some(r=>!r?.id||!r.owner)||new Set(old.map(r=>r.id)).size!==old.length)throw unavailable();
      await commit(old);
      const restored=open(await cos.getBuffer(path(1)),1);
      if(restored.previous!==''||JSON.stringify(restored.changes)!==JSON.stringify(old))throw unavailable();
      if(options.verifySeed)await options.verifySeed(restored.changes);
      rows=restored.changes;
    }else rows=[...map.values()];
    ready=true;
  }
  function run(method,args){
    if(!ready)throw unavailable();
    let next;
    const store=createServiceOrders({...options,read:()=>structuredClone(rows),write:(_,records)=>{next=records;return true;}});
    const result=store[method](...args);
    if(!next)return result;
    const changes=next.filter((r,i)=>JSON.stringify(r)!==JSON.stringify(rows[i]));
    return commit(changes).then(()=>{rows=structuredClone(next);return result;});
  }
  const orders=createServiceOrders({...options,read:()=>{if(!ready)throw unavailable();return structuredClone(rows);},write:()=>{throw unavailable();}});
  for(const method of writes)orders[method]=(...args)=>{
    const task=tail.then(()=>run(method,args));
    tail=task.catch(()=>{});
    return task;
  };
  return {orders,init,ready:()=>ready};
}
module.exports={createJournal};
