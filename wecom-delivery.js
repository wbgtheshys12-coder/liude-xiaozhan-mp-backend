"use strict";
function destination(raw) {
  let url; try { url=new URL(raw); } catch {}
  if(url?.origin!=="https://qyapi.weixin.qq.com" || url.pathname!=="/cgi-bin/webhook/send" || !url.searchParams.get("key") || url.username || url.password) throw Object.assign(new Error("企业微信群接收通道尚未配置，请联系老师。"),{statusCode:503});
  const send=new URL("https://qyapi.weixin.qq.com/cgi-bin/webhook/send");
  send.searchParams.set("key",url.searchParams.get("key")); return send;
}
async function deliver(raw,body,transport=fetch) {
  const send=destination(raw);
  try {
    const response=await transport(send,{method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const result=await response.json();
    if(!response.ok || result.errcode!==0) throw new Error();
  } catch {throw Object.assign(new Error("未能确认企业微信已收到，请先与老师核实再重试。"),{statusCode:502});}
}
module.exports={deliver,destination};
