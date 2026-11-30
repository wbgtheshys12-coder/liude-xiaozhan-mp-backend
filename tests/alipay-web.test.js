'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {createAlipayWeb}=require('../alipay-web');
const {createServiceOrders,TERMS_VERSION}=require('../service-orders');
const {createReviewReminders}=require('../review-reminders');

test('Alipay web checkout stays gated, signs the correct order and awaits a verified notification',async()=>{
  let data=[],time=Date.now(),saved=true,durable=true;
  const keys=()=>crypto.generateKeyPairSync('rsa',{modulusLength:2048});
  const app=keys(),provider=keys();
  const env={ALIPAY_APP_ID:'2026000000000001',ALIPAY_SELLER_ID:'2088000000000001',
    ALIPAY_APP_PRIVATE_KEY:app.privateKey.export({type:'pkcs8',format:'pem'}),
    ALIPAY_PUBLIC_KEY:provider.publicKey.export({type:'spki',format:'pem'}),
    ALIPAY_PUBLIC_ORIGIN:'https://checkout.example.test',ALIPAY_LINK_SECRET:crypto.randomBytes(32).toString('hex'),
    MP_ALIPAY_ENABLED:'true',MP_ALIPAY_PERSISTENCE_VERIFIED:'true',MP_ALIPAY_PRODUCT_IDS:'cv_review'};
  const orders=createServiceOrders({file:'mock',read:()=>structuredClone(data),write:(_,r)=>{if(saved)data=structuredClone(r);return saved;}});
  const adapter=createAlipayWeb({env,orders,readBuffer:async req=>Buffer.from(req.data||''),durable:()=>durable,now:()=>time});
  const createOrder=(productId,clientRequestId)=>orders.create('owner',{productId,clientRequestId,termsVersion:TERMS_VERSION,acceptedTerms:true,shareWithTeacher:true,snapshot:{name:'PRIVATE_STUDENT_NAME',note:'PRIVATE_STUDENT_NOTE'}});
  const order=createOrder('cv_review','cv-order-test-1');
  assert.equal(adapter.configuration().miniReady,false);
  assert.throws(()=>adapter.makeLink(order),/暂未开放/);
  env.MP_ALIPAY_MINIPROGRAM_HANDOFF_APPROVED='true';
  durable=false;assert.throws(()=>adapter.makeLink(order),/暂未开放/);durable=true;
  assert.throws(()=>adapter.makeLink(createOrder('motivation_review','letter-order-test')),/暂未开放/);
  const call=async (url,{method='GET',data,ua='',contentType='application/x-www-form-urlencoded'}={})=>{
    const response={writeHead(status,headers){this.status=status;this.headers=headers;},end(body){this.body=body;}};
    assert.equal(await adapter.route({method,headers:{'user-agent':ua,'content-type':contentType},data},response,new URL(url,env.ALIPAY_PUBLIC_ORIGIN)),true);
    return response;
  };
  const link=adapter.makeLink(order);
  assert.equal((await call(link,{ua:'MicroMessenger'})).status,403);
  const tampered=link.slice(0,-1)+(link.endsWith('A')?'B':'A');
  assert.equal((await call(tampered)).status,404);
  const page=await call(link);
  assert.equal(page.status,200);assert.equal(page.headers['Referrer-Policy'],'no-referrer');
  assert.match(page.body,/付款须知与免责声明[\s\S]*不承诺录取或签证结果[\s\S]*不影响依法享有的消费者权益[\s\S]*前往支付宝付款/);
  assert.ok(!page.body.includes('PRIVATE_STUDENT'));assert.equal(orders.find(order.id).checkoutProvider,'alipay');
  const unescape=value=>value.replace(/&quot;/g,'"').replace(/&amp;/g,'&');
  const gateway=new URL(unescape(page.body.match(/action="([^"]+)"/)[1]));
  const fields=Object.fromEntries(gateway.searchParams);
  fields.biz_content=unescape(page.body.match(/name="biz_content" value="([^"]+)"/)[1]);
  const signInput=(f,notify)=>Object.keys(f).filter(k=>k!=='sign'&&(!notify||k!=='sign_type')).sort().map(k=>k+'='+f[k]).join('&');
  assert.equal(gateway.origin,'https://openapi.alipay.com');
  assert.equal(fields.method,'alipay.trade.wap.pay');
  assert.ok(crypto.verify('RSA-SHA256',Buffer.from(signInput(fields,false)),app.publicKey,Buffer.from(fields.sign,'base64')));
  const biz=JSON.parse(fields.biz_content);assert.equal(biz.total_amount,'199.00');
  const callback=(partial={},key=provider.privateKey)=>{
    const fields={app_id:env.ALIPAY_APP_ID,seller_id:env.ALIPAY_SELLER_ID,out_trade_no:biz.out_trade_no,trade_no:'20261125220000000001',trade_status:'TRADE_SUCCESS',total_amount:'199.00',sign_type:'RSA2',...partial};
    fields.sign=crypto.sign('RSA-SHA256',Buffer.from(signInput(fields,true)),key).toString('base64');
    return new URLSearchParams(fields).toString();
  };
  const notify=(data,opts={})=>call('/api/payments/alipay/notify',{method:'POST',data,...opts});
  assert.equal((await call('/checkout/alipay/return?trade_status=TRADE_SUCCESS')).status,200);
  assert.equal(orders.find(order.id).status,'AWAITING_PAYMENT');
  assert.equal(orders.find(order.id).reviewReminder,undefined);
  assert.equal((await notify(callback({},app.privateKey))).status,401);
  assert.equal((await notify(callback({seller_id:'2088000000000002'}))).status,409);
  assert.equal((await notify(callback({total_amount:'1.99'}))).status,409);
  assert.equal((await notify(callback()+'&total_amount=199.00')).status,400);
  assert.equal((await notify(callback(),{contentType:'application/json'})).status,415);
  assert.equal((await notify(callback({trade_status:'WAIT_BUYER_PAY'}))).body,'success');
  assert.equal(orders.find(order.id).status,'AWAITING_PAYMENT');
  saved=false;assert.equal((await notify(callback())).body,'failure');saved=true;
  env.MP_ALIPAY_ENABLED='false'; // late genuine callback works after stopping new checkout
  assert.equal((await notify(callback())).body,'success');
  assert.equal((await notify(callback())).body,'success');
  assert.equal(orders.find(order.id).status,'PAID');
  assert.equal(orders.find(order.id).revision,2);
  const messages=[];
  const reminders=createReviewReminders({orders,env:{MP_DOCUMENT_GROUP_WEBHOOK_URL:'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fixture'},now:()=>time,send:async(_,body)=>messages.push(body.markdown.content)});
  assert.equal(await reminders.tick(),true);
  assert.equal((await notify(callback())).body,'success');
  assert.equal(await reminders.tick(),false);
  assert.equal(messages.length,1);
  assert.match(messages[0],/留德简历订单已付款/);
  assert.ok(messages[0].includes('/admin#payments/'+order.id));
  assert.doesNotMatch(messages[0],/PRIVATE_STUDENT|fixture/);
  env.MP_ALIPAY_ENABLED='true';
  assert.equal((await call(link)).status,409);
  time+=11*60*1000;assert.equal((await call(link)).status,410);
});
