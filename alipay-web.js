'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const { DISCLAIMER, PURCHASE_NOTICE } = require('./service-orders');

const GATEWAY = 'https://openapi.alipay.com/gateway.do';
const CHECKOUT = '/checkout/alipay';
const NOTIFY = '/api/payments/alipay/notify';
const RETURN = '/checkout/alipay/return';
const ID = /^svc_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fail = (message, statusCode = 400) => Object.assign(new Error(message), {statusCode});

function pem(env, key, kind) {
  try {
    const raw = (env[key+'_PATH'] ? fs.readFileSync(env[key+'_PATH'],'utf8') : env[key] || '').replace(/\\n/g,'\n').trim();
    if (!raw) return null;
    const material = raw.startsWith('-----BEGIN') ? raw : '-----BEGIN '+kind+' KEY-----\n'+raw+'\n-----END '+kind+' KEY-----';
    const parsed = kind === 'PRIVATE' ? crypto.createPrivateKey(material) : crypto.createPublicKey(material);
    return parsed.asymmetricKeyType === 'rsa' && parsed.asymmetricKeyDetails.modulusLength >= 2048 ? parsed : null;
  } catch { return null; }
}
function unsigned(fields, notify = false) {
  return Object.keys(fields).filter(k=>k!=='sign'&&(!notify||k!=='sign_type')&&fields[k]!=='').sort().map(k=>k+'='+fields[k]).join('&');
}
function toFen(value) {
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(value||'')) return null;
  const [whole,decimal='']=value.split('.');
  return Number(whole)*100+Number(decimal.padEnd(2,'0'));
}
function merchantOrderNo(id) { return 'LD'+id.slice(4).replace(/-/g,''); }
function html(title, content) {
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escape(title)+'</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1.3rem;color:#18324f}button{font:inherit;background:#1458ca;color:white;padding:.7rem 1.2rem;border:0;border-radius:.5rem}small{overflow-wrap:anywhere}</style><main><h1>'+escape(title)+'</h1>'+content+'</main></html>';
}
function page(res, status, title, content) {
  res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action https://openapi.alipay.com; base-uri 'none'; frame-ancestors 'none'"});
  res.end(html(title,content));
}

function createAlipayWeb({env=process.env, orders, readBuffer, durable=()=>false, now=Date.now}) {
  function configuration() {
    const appId=String(env.ALIPAY_APP_ID||''),sellerId=String(env.ALIPAY_SELLER_ID||'');
    const privateKey=pem(env,'ALIPAY_APP_PRIVATE_KEY','PRIVATE'),publicKey=pem(env,'ALIPAY_PUBLIC_KEY','PUBLIC');
    const ticketKey=String(env.ALIPAY_LINK_SECRET||'');
    let base='';
    try { const url=new URL(env.ALIPAY_PUBLIC_ORIGIN);if(url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&url.pathname==='/'&&!url.search&&!url.hash)base=url.origin; }catch {}
    // Expanded recommendations have only an internal-test entitlement; do not collect real money for them.
    const products=new Set(String(env.MP_ALIPAY_PRODUCT_IDS||'').split(',').map(s=>s.trim()).filter(id=>['motivation_review','cv_review'].includes(id)));
    const identityReady=/^\d{16}$/.test(appId)&&/^\d{16}$/.test(sellerId)&&Boolean(publicKey);
    const configured=identityReady&&Boolean(privateKey&&base)&&ticketKey.length>=32;
    const enabled=configured&&durable()&&products.size>0&&env.MP_ALIPAY_ENABLED==='true'&&env.MP_ALIPAY_PERSISTENCE_VERIFIED==='true';
    return {appId,sellerId,privateKey,publicKey,base,ticketKey,enabled,configured,identityReady,products,
      miniReady:enabled&&env.MP_ALIPAY_MINIPROGRAM_HANDOFF_APPROVED==='true'};
  }
  const signTicket=(payload,c)=>crypto.createHmac('sha256',c.ticketKey).update('alipay-checkout:'+payload).digest('base64url');
  function makeLink(order) {
    const c=configuration();
    if(!c.miniReady||!c.products.has(order.productId))throw fail('企业支付宝收款暂未开放。',503);
    if(order.testMode||order.status!=='AWAITING_PAYMENT'||!ID.test(order.id))throw fail('当前订单不可发起真实付款。',409);
    orders.bindCheckout(order.id,'alipay',c.appId,c.sellerId);
    const payload=Buffer.from(order.id+':'+(now()+10*60*1000)).toString('base64url');
    return c.base+CHECKOUT+'?ticket='+payload+'.'+signTicket(payload,c);
  }
  function openTicket(ticket,c) {
    if(!/^[\w-]{10,130}\.[\w-]{43}$/.test(ticket||''))throw fail('付款链接无效，请返回订单重新获取。',404);
    const [payload,signature]=ticket.split('.');
    if(!crypto.timingSafeEqual(Buffer.from(signature),Buffer.from(signTicket(payload,c))))throw fail('付款链接无效，请返回订单重新获取。',404);
    const [id,expiry]=Buffer.from(payload,'base64url').toString().split(':');
    if(!ID.test(id)||!(Number(expiry)>now()))throw fail('付款链接已过期，请返回订单重新获取。',410);
    return id;
  }
  function payFields(order,c) {
    const timestamp=new Date(now()+8*3600*1000).toISOString().slice(0,19).replace('T',' ');
    const fields={app_id:c.appId,method:'alipay.trade.wap.pay',format:'JSON',charset:'utf-8',sign_type:'RSA2',timestamp,version:'1.0',
      notify_url:c.base+NOTIFY,return_url:c.base+RETURN,biz_content:JSON.stringify({out_trade_no:merchantOrderNo(order.id),total_amount:(order.amountFen/100).toFixed(2),subject:order.title,product_code:'QUICK_WAP_WAY',timeout_express:'30m'})};
    fields.sign=crypto.sign('RSA-SHA256',Buffer.from(unsigned(fields)),c.privateKey).toString('base64');
    return fields;
  }
  function verifyNotification(raw,c) {
    if(!c.identityReady)throw fail('支付宝验签未配置。',503);
    const fields=Object.create(null);
    for(const [key,value] of new URLSearchParams(raw)){if(!/^[a-z][a-z0-9_]{0,63}$/.test(key)||Object.hasOwn(fields,key))throw fail('无效通知字段。');fields[key]=value;}
    if(fields.sign_type!=='RSA2'||!fields.sign||!crypto.verify('RSA-SHA256',Buffer.from(unsigned(fields,true)),c.publicKey,Buffer.from(fields.sign,'base64')))throw fail('支付宝通知签名无效。',401);
    if(fields.app_id!==c.appId||fields.seller_id!==c.sellerId)throw fail('支付宝通知收款人不匹配。',409);
    if(!/^LD[0-9a-f]{32}$/.test(fields.out_trade_no||'')||!/^\d{16,64}$/.test(fields.trade_no||''))throw fail('支付宝通知缺少有效交易号。');
    const hex=fields.out_trade_no.slice(2);
    const id='svc_'+[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
    const order=orders.find(id);
    if(!order||order.testMode||order.checkoutProvider!=='alipay'||order.checkoutAppId!==c.appId||order.checkoutSellerId!==c.sellerId||toFen(fields.total_amount)!==order.amountFen)throw fail('支付宝通知和业务订单不一致。',409);
    if(fields.trade_status==='TRADE_SUCCESS'||fields.trade_status==='TRADE_FINISHED'){
      orders.paid({id,productId:order.productId,amountFen:order.amountFen,paymentId:'alipay:'+fields.trade_no});
    }else if(!['WAIT_BUYER_PAY','TRADE_CLOSED'].includes(fields.trade_status))throw fail('未知支付宝交易状态。');
  }
  async function route(req,res,url) {
    if(url.pathname===RETURN&&req.method==='GET'){page(res,200,'请回小程序查看订单','<p>返回此页不代表已付款。请回到原微信账号的「账号与权益」刷新订单，以后台确认结果为准。</p>');return true;}
    if(url.pathname===NOTIFY&&req.method==='POST'){
      let status=200,body='success';
      try{if(!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type']||''))throw fail('不支持的通知格式。',415);verifyNotification((await readBuffer(req,32768)).toString('utf8'),configuration());}
      catch(error){status=error.statusCode||500;body='failure';}
      res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});res.end(body);return true;
    }
    if(url.pathname!==CHECKOUT||req.method!=='GET')return false;
    try{
      const c=configuration();if(!c.enabled)throw fail('企业支付宝收款暂未开放。',503);
      if(/MicroMessenger/i.test(req.headers['user-agent']||''))throw fail('此收银台只用于独立浏览器，请在小程序查看订单状态。',403);
      const id=openTicket(url.searchParams.get('ticket'),c),order=orders.find(id);
      if(!order||order.testMode||order.status!=='AWAITING_PAYMENT'||order.checkoutProvider!=='alipay'||order.checkoutAppId!==c.appId||order.checkoutSellerId!==c.sellerId||!c.products.has(order.productId))throw fail('此订单不可付款，请返回查看当前状态。',409);
      const fields=payFields(order,c);
      const {biz_content,...gatewayParams}=fields;
      const action=GATEWAY+'?'+new URLSearchParams(gatewayParams);
      page(res,200,'企业支付宝收银台','<p>'+escape(order.title)+' · <strong>¥'+(order.amountFen/100).toFixed(2)+'</strong></p><p>'+escape(order.scope)+'</p><p><small>商户订单号：'+merchantOrderNo(order.id)+'</small></p><section aria-label="付款须知"><h2>付款须知与免责声明</h2><p>'+escape(DISCLAIMER)+'</p><p>'+escape(PURCHASE_NOTICE)+'</p></section><p>如暂不付款，可以关闭本页。付款后回小程序查看订单，请勿重复付款。</p><form method="post" accept-charset="UTF-8" action="'+escape(action)+'"><input type="hidden" name="biz_content" value="'+escape(biz_content)+'"><button type="submit">前往支付宝付款</button></form>');
    }catch(error){page(res,error.statusCode||500,'暂无法付款','<p>'+escape(error.statusCode?error.message:'请返回小程序稍后重试。')+'</p>');}
    return true;
  }
  return {configuration,makeLink,route};
}
module.exports={createAlipayWeb};
