const test=require("node:test");
const assert=require("node:assert/strict");
const {letterPreview,cvTimelineError}=require("../miniprogram/utils/document-offer");

test("motivation preview keeps one body paragraph in English and German without exposing header or later text",()=>{
  for(const [language,greeting] of [["en","Dear Admissions Committee,"],["de","Sehr geehrte Damen und Herren,"]]){
    const draft=`Draft\nemail@example.test\n\n${greeting}\n\nFirst paragraph.\nContinues here.\n\nSecond paragraph.\n\nFooter.`;
    const preview=letterPreview(draft,language);
    assert.match(preview,/^First paragraph\.\nContinues here\./);
    assert.doesNotMatch(preview,/Second paragraph|email@example|Footer/);
    assert.equal(letterPreview(preview,language),preview);
  }
  assert.doesNotMatch(letterPreview("Unknown layout\nemail@example.test","en"),/email@example/);
});

test("CV timeline flags exact missing months, accepts a dated factual explanation and overlapping periods",()=>{
  const now=new Date(2026,10,29);
  assert.match(cvTimelineError({education:"2021-09 – 2022-07 | School\n2022-09 – 2026-07 | University"},now),/2022-08、2026-08 至 2026-10/);
  const valid={education:"2021-09 – 2025-06 | Demo University",professionalExperience:"2025-10 – bis heute | Demo team\n2025-11 – present | Concurrent internship"};
  assert.match(cvTimelineError(valid,now),/^时间线缺少 2025-07 至 2025-09/);
  assert.notEqual(cvTimelineError({...valid,gapExplanation:"2025-07 至 2025-09"},now),"");
  assert.equal(cvTimelineError({...valid,gapExplanation:"2025-07 至 2025-09，准备语言考试"},now),"");
  assert.match(cvTimelineError({education:valid.education},now),/2025-07 至 2026-10/);
  assert.match(cvTimelineError({education:"2026-01 – 2027-01 | Demo"},now),/不正确/);
});
