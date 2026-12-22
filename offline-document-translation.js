"use strict";
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { createFactualDraft } = require('./factual-drafts');
const PERSONAL_FIELDS = 'name latinName currentCity citizenship birthInfo'.split(' ');
const birthTools = require('./miniprogram/utils/birth');
const MOTIVATION_FIELDS = 'schoolMajor targetProgram germanyOrigin germanyMajorUnderstanding germanEducationUnderstanding interestedDirections relevantCourses projectsInternships furtherStudyPlan careerPlan'.split(' ');
const CV_FIELDS = 'education schooling exchange tests professionalExperience researchProjects publications honors activities skills gapExplanation'.split(' ');
function sourceSentences(value) {
  return String(value || '').split(/(?<=[。！？])\s*|(?<=[.!?])\s+(?=[A-Z])/u).map(part => part.trim()).filter(Boolean);
}
function selectMotivationSource(key, value, pageLimit) {
  const sentences = sourceSentences(value);
  if (sentences.length < 2) return value;
  if (pageLimit === 1 && ['germanyMajorUnderstanding', 'germanEducationUnderstanding'].includes(key)) return '';
  if (key === 'interestedDirections' && pageLimit !== 1) {
    const detail = sentences.find((sentence, index) => index > 0 && /^(?:我希望|I (?:want|hope|plan)|Ich möchte).*(?:课程|学习|实验|实践|course|study|research)/i.test(sentence))
      || sentences.find((sentence, index) => index > 0 && /课程|实验|实践|course|research/i.test(sentence));
    return [sentences[0], detail].filter(Boolean).join(' ');
  }
  if (key === 'projectsInternships' && pageLimit !== 1) {
    const work = sentences.find((sentence, index) => index > 0 && /工作|实习|供应商|work|intern/i.test(sentence));
    return [sentences[0], work].filter(Boolean).join(' ');
  }
  if (key === 'relevantCourses' && /包括/.test(sentences[0])) {
    const match=sentences[0].match(/^(.*?包括)([^。；]+)/);
    if(match) {
      const courses=match[2].split('、').map(part=>part.trim()).filter(Boolean);
      if(courses.length>3) return `${match[1]}${courses.slice(0,3).join('、')}等课程。`;
    }
  }
  if (pageLimit !== 1 && ['germanyOrigin','furtherStudyPlan','careerPlan'].includes(key)) return sentences.slice(0,2).join(' ');
  return sentences[0];
}
const fail = (message, statusCode=503) => Object.assign(new Error(message),{statusCode});
function createOfflineTranslator({env=process.env, spawnImpl=spawn}={}) {
  let busy=false; const cache=new Map();
  async function generate(body,owner) {
    if (!owner) throw fail('请先登录。',401);
    if (body.documentTranslationConsent!==true || body.translationProvider!=='offline') throw fail('请更新小程序并确认本地模型翻译授权。',400);
    if (!['motivation','cv'].includes(body.toolKey)||!['de','en'].includes(body.language)) throw fail('请选择文书类型和目标语言。',400);
    const modelDir=env.MP_OFFLINE_MODEL_DIR||path.join(__dirname,'.offline-models');
    if (!fs.existsSync(path.join(modelDir,'zh-en'))) throw fail('免费翻译模型尚未部署，请联系管理员。');
    const source={}, original={};
    const birth = birthTools.details(body.form);
    if (body.toolKey === 'cv' && birth.error) throw fail(birth.error, 400);
    if (body.toolKey === 'cv' && /[\u3400-\u9fff]/.test(birthTools.knownPlace(birth.place))) throw fail('请将出生地填写为城市英文或拼音，例如 Hangzhou, Zhejiang, China，避免地名被误译。', 400);
    const inputForm = body.toolKey === 'cv' ? { ...body.form, birthInfo: birthTools.knownPlace(birth.place) } : body.form;
    const fields=[...PERSONAL_FIELDS,...(body.toolKey==='motivation'?MOTIVATION_FIELDS:CV_FIELDS)];
    for(const key of fields){
      const value=String(inputForm?.[key]||'').trim();
      if(value.length>5000) throw fail('单项内容超过5000字。',400);
      if(value) original[key]=value;
      if(body.toolKey==='motivation' && key==='projectsInternships' && /^(?:无|没有|暂无|无相关经历|none|n\/?a|keine)[。.!]?$/i.test(value)) continue;
      const selected=body.toolKey==='motivation' && !['schoolMajor','targetProgram'].includes(key)
        ? selectMotivationSource(key,value,Number(body.form?.pageLimit)===1?1:2) : value;
      if(selected) source[key]=selected;
    }
    if(body.toolKey==='motivation') {
      const budget=Number(body.form?.pageLimit)===1?380:560;
      const selectedLength=()=>Object.values(source).reduce((sum,value)=>sum+value.length,0);
      for(const key of ['germanEducationUnderstanding','germanyMajorUnderstanding']) {
        if(selectedLength()<=budget) break;
        delete source[key];
      }
    }
    if(!Object.keys(source).length||JSON.stringify(source).length>20000) throw fail('请检查文书内容长度。',400);
    const cacheKey=require('crypto').createHash('sha256').update(JSON.stringify([owner,body.toolKey,body.language,body.form])).digest('hex');
    for(const [k,v] of cache) if(v.expires<Date.now()) cache.delete(k);
    if(cache.has(cacheKey)) return cache.get(cacheKey).result;
    if(busy) throw fail('免费翻译正在处理另一份文书，请稍后重试；填写内容已保留。',429);
    busy=true;
    try {
      const translated=await new Promise((resolve,reject)=>{
        const child=spawnImpl(env.MP_OFFLINE_PYTHON||'python3',[path.join(__dirname,'scripts/offline_translate.py')],{env:{...env,MP_OFFLINE_MODEL_DIR:modelDir,PYTHONPATH:env.MP_OFFLINE_PYTHONPATH||path.join(__dirname,'.offline-deps'),OMP_NUM_THREADS:'1',CT2_PACKED_GEMM:'0',PYTHONIOENCODING:'utf-8'},windowsHide:true,stdio:['pipe','pipe','pipe']});
        let output='', tooLarge=false;
        const timer=setTimeout(()=>{child.kill();reject(fail('免费翻译超时，请缩短较长段落后重试。'));},110000);
        child.stdout.on('data',chunk=>{output+=chunk; if(output.length>200000){tooLarge=true;child.kill();}});
        child.stderr.on('data',()=>{});
        child.on('error',()=>{clearTimeout(timer);reject(fail('免费翻译运行环境不可用。'));});
        child.on('close',code=>{clearTimeout(timer); if(code!==0||tooLarge) return reject(fail('翻译暂未完成，请稍后重试或联系老师；填写内容已保留。'));try{resolve(JSON.parse(output));}catch{reject(fail('翻译输出格式异常。'));}});
        child.stdin.on('error',()=>{});
        child.stdin.end(JSON.stringify({language:body.language,fields:source}));
      });
      if (body.toolKey === 'cv' && source.birthInfo) translated.birthInfo = source.birthInfo;
      for (const key of Object.keys(source)) {
        if (typeof translated[key]==='string' && translated[key].trim())
          translated[key]=refineTranslation(key,source[key],translated[key],body.language);
      }
      for(const key of Object.keys(source)) if(typeof translated[key]!=='string'||!translated[key].trim()||/[\u3400-\u9fff]/.test(translated[key])) throw fail('译文不完整，请老师核对。');
      if (body.toolKey === 'cv') {
        const place = source.birthInfo && !/[\u3400-\u9fff]/.test(source.birthInfo) ? source.birthInfo : translated.birthInfo;
        translated.birthInfo = birthTools.formatInfo(birth, body.language, place);
        original.birthInfo = String(body.form.birthInfo || [birth.date, birth.place].filter(Boolean).join('，'));
      }
      const factual=createFactualDraft({...translated,email:body.form.email,phone:body.form.phone},body.language,body.toolKey,new Date().toISOString().slice(0,10),{translated:true});
      const condensed=body.toolKey==='motivation' && Object.keys(original).some(key=>original[key]!==source[key]);
      const result={ok:true,draft:factual.draft,source:'offline-mt-template-v1',language:body.language,toolKey:body.toolKey,foreignLanguageReady:true,translationComplete:true,teacherReviewRequired:true,sourceReview:Object.keys(source).map(key=>({key,original:original[key],selected:source[key],translation:translated[key]})),reviewMessage:condensed?'为符合所选页数，初稿选用了部分原文句子；完整填写内容仍保留。老师须核对事实、术语、日期与取舍。':'根据填写内容翻译并按主题组织，尚未经人工核对。不要直接递交。'};
      if(cache.size>=20) cache.delete(cache.keys().next().value);
      cache.set(cacheKey,{expires:Date.now()+1800000,result}); return result;
    } finally {busy=false;}
  }
  return {generate};
}
// Limit terminology corrections to fields whose source supports the change.
function refineTranslation(field, source, text, language) {
  const de = language === 'de';
  if (field==='citizenship' && /^(中国|中国籍|Chinese|China)$/i.test(source)) return de?'chinesisch':'Chinese';
  if (field==='schoolMajor') {
    const row=source.match(/^([^,\n]+),\s*Mechanical Engineering,\s*(\d{4})-(0[1-9]|1[0-2])\s*[–-]\s*present,\s*(\d+(?:\.\d+)?)\/100$/i);
    if(row && !/[\u3400-\u9fff]/.test(row[1])) {
      const [,school,year,month,grade]=row;
      return de ? `Seit ${month}/${year} studiere ich Maschinenbau an der ${school}. Mein bisheriger Notendurchschnitt beträgt ${grade.replace('.',',')} von 100 Punkten.`
        : `I have been studying mechanical engineering at ${school} since ${month}/${year}, with an average grade of ${grade}/100.`;
    }
  }
  if (/机械臂|机器人手臂/.test(source) && !/我的手臂|我的胳膊/.test(source)) {
    text=text.replace(/\bmy arm\b/gi,'a robotic arm').replace(/\bmechanical arm\b/gi,'robotic arm')
      .replace(/\b(?:meinen Arm|einen mechanischen Arm)\b/g,'einen Roboterarm');
  }
  if (/控制理论/.test(source)) text=text.replace(/\b(?:the control|autocontrol) theory\b/gi,'control theory').replace(/(?:Autokontroll|Steuerungs)theorie/g,'Regelungstechnik');
  if (/课堂/.test(source)) text=text.replace('the theory of the classroom','what I learned in class').replace('die Theorie des Klassenzimmers','das im Unterricht Gelernte');
  if (/研发/.test(source)) text=text.replace('do the research and development of','work on research and development for')
    .replace(/die Forschung und Entwicklung von ([^.!?]+) machen/g,'an der Erforschung und Entwicklung von $1 mitarbeiten');
  return text;
}

module.exports={createOfflineTranslator,selectMotivationSource};
