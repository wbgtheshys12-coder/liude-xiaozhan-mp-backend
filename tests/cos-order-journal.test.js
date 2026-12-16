const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createJournal}=require('../cos-order-journal');
const {TERMS_VERSION}=require('../service-orders');
const body=i=>({productId:'recommendation_10',termsVersion:TERMS_VERSION,acceptedTerms:true,shareWithTeacher:true,clientRequestId:'abcdefgh'+i,snapshot:{name:'PRIVATE_STUDENT'}});
function fixture(){
  const files=new Map();
  const cos={active:true,async assertUnversioned(){},async remove(k){files.delete(k);},
    async putOnce(k,b){
      if(files.has(k))throw Object.assign(Error('conflict'),{statusCode:409});
      files.set(k,b);
    },
    async getBuffer(k){return files.get(k);},
    async journalKeys(p){return [...files.keys()].filter(k=>k.startsWith(p+'/')).map(k=>k.split('/').pop());}
  };
  const make=(secret='x'.repeat(32))=>createJournal({cos,secret,options:{seed:async()=>[]}});
  return {make,files,cos};
}
test('concurrent orders, restart, encryption and stale writers',async()=>{
  const {make,files}=fixture(),a=make(),b=make();
  await a.init();await b.init();
  const [o]=await Promise.all([1,2,3].map(i=>a.orders.create('u',body(i))));
  await a.orders.paid({id:o.id,amountFen:o.amountFen,productId:o.productId,paymentId:'wx:123'});
  await assert.rejects(b.orders.create('u',body(4)));
  assert.equal(b.ready(),false);
  const c=make();await c.init();
  assert.equal(c.orders.list().length,3);
  assert.equal(c.orders.find(o.id).status,'PAID');
  assert.ok([...files.values()].every(b=>!b.includes('PRIVATE_STUDENT')));
  await assert.rejects(make('y'.repeat(32)).init());
  files.delete([...files.keys()][1]);
  await assert.rejects(make().init());
});
test('timeout after remote commit requires recovery, retry creates no duplicate',async()=>{
  const {make,cos}=fixture(),a=make();await a.init();
  const put=cos.putOnce;
  cos.putOnce=async(k,b)=>{await put(k,b);throw Error('timeout');};
  await assert.rejects(a.orders.create('u',body(1)));
  assert.equal(a.ready(),false);
  cos.putOnce=put;
  const b=make();await b.init();await b.orders.create('u',body(1));
  assert.equal(b.orders.list().length,1);
});
test('migration validates original records, rejects duplicates and replays encrypted data',async()=>{
  const {cos,files,make}=fixture();
  const row={id:'a',owner:'u',status:'PAID',snapshot:{name:'PRIVATE_STUDENT'}};
  let seed=[row,row],verified=false;
  const start=()=>createJournal({cos,secret:'x'.repeat(32),options:{seed:async()=>seed,verifySeed:async rows=>{assert.deepEqual(rows,seed);verified=true;}}});
  await assert.rejects(start().init());
  seed=[row];
  await start().init();
  assert.ok(verified);
  assert.ok([...files.values()].every(b=>!b.includes('PRIVATE_STUDENT')));
  const next=make();await next.init();assert.deepEqual(next.orders.list(),seed);
});
test('refuse bucket that ignores no-overwrite',async()=>{
  const {make,files,cos}=fixture();
  cos.putOnce=async(k,b)=>files.set(k,b);
  await assert.rejects(make().init());
});
