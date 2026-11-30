"use strict";
const path=require("node:path"),fs=require("node:fs/promises");
const {randomUUID}=require("node:crypto");
const MAX_REVIEW_PDF_BYTES=8*1024*1024;
const fail=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
function createReviewedFiles({directory,persistent,cos}) {
  const localPath=key=>path.join(directory,key+".pdf");
  const cosKey=key=>"private-reviewed-documents/"+key+".pdf";
  const valid=key=>typeof key==="string" && /^[0-9a-f-]{36}$/.test(key);
  return {
    async store(bytes){
      if(!Buffer.isBuffer(bytes)||bytes.length>MAX_REVIEW_PDF_BYTES ||
         !/^%PDF-\d\.\d/.test(bytes.subarray(0,8).toString("ascii")) ||
         !/%%EOF\s*$/.test(bytes.subarray(-1024).toString("latin1"))) throw fail("请选择有效的 PDF（最大 8 MB）。");
      const key=randomUUID(),provider=persistent()?"local":cos.active?"cos":"";
      if(!provider) throw fail("人工核对文件的持久存储尚未配置，请先联系管理员。",503);
      if(provider==="cos") await cos.putBuffer(cosKey(key),bytes,"application/pdf");
      else {await fs.mkdir(directory,{recursive:true,mode:0o700});await fs.writeFile(localPath(key),bytes,{flag:"wx",mode:0o600,flush:true});}
      return {key,provider,size:bytes.length};
    },
    async read({key,provider}){
      if(!valid(key)) throw fail("未找到核对文件。",404);
      return provider==="cos"?cos.getBuffer(cosKey(key)):fs.readFile(localPath(key));
    },
    async discard({key,provider}){
      if(!valid(key)) return;
      if(provider==="cos") await cos.remove(cosKey(key)); else await fs.unlink(localPath(key));
    }
  };
}
module.exports={createReviewedFiles,MAX_REVIEW_PDF_BYTES};
