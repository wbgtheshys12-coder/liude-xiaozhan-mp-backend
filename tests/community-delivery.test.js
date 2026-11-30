const test=require("node:test"),assert=require("node:assert/strict");
const {createReleaseRoutes}=require("../release-routes");
const {deliver}=require("../wecom-delivery");
function fixture(){
 let rows=[];
const route=createReleaseRoutes({requireSession:(req,res)=>{if(!req.role){res.code=401;return null;}return {role:req.role};},isAdminSession:s=>s.role==="admin",getSessionStorageKey:s=>s.role,sendJson:(res,code,body)=>Object.assign(res,{code,body}),readBody:async r=>JSON.stringify(r.body),readJsonlFile:()=>rows,writeJsonlFile:(_,v)=>{rows=v;return true;},createRecordId:()=>"example",recordUsage:()=>{}});
 return {route,request:async(path,role,body)=>{const res={};await route({method:body?"POST":"GET",role,body},res,{pathname:"/api/mp/"+path});return res;}};
}
test("student submission is private until staff approves; public response omits identity",async()=>{
 const {request:r}=fixture(), input={title:"经验",content:"申请笔记",status:"published"};
 assert.equal((await r("posts/submit",null,input)).code,401);
 assert.equal((await r("posts/submit","student",{...input,content:"有偿 代考"})).code,400);
 assert.equal((await r("posts/submit","student",input)).body.status,"pending");
 assert.equal((await r("public/posts")).body.records.length,0);
 assert.equal((await r("admin/posts","student")).code,403);
 const [p]=(await r("admin/posts","admin")).body.records;
 await r("admin/posts","admin",{id:p.id,updatedAt:p.updatedAt,action:"approve"});
 const [publicPost]=(await r("public/posts")).body.records;
 assert.equal(publicPost.title,input.title); assert.equal(publicPost.author,undefined);
});
test("the previous document sharing endpoint is not registered",async()=>{
 const res={};
 assert.equal(await fixture().route({method:"POST",role:"student",body:{consent:true}},res,{pathname:"/api/mp/documents/share"}),false);
 assert.deepEqual(res,{});
});
test("after-sales robot sends only the supplied text notification and rejects robot failures",async()=>{
 const calls=[],url="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=synthetic";
 const body={msgtype:"text",text:{content:"有新的售后留言，请到后台查看。"}};
 await deliver(url,body,async(u,o)=>{calls.push([u.pathname,JSON.parse(o.body)]);return {ok:true,json:async()=>({errcode:0})};});
 assert.deepEqual(calls,[["/cgi-bin/webhook/send",body]]);
 await assert.rejects(deliver("https://example.com",body),{statusCode:503});
 await assert.rejects(deliver(url,body,async()=>({ok:true,json:async()=>({errcode:93000})})),{statusCode:502});
});
