const test=require("node:test"), assert=require("node:assert/strict");
const {createFactualDraft}=require("../factual-drafts");
const {reviewSource}=require("../service-orders");
test("a target and preferred German instruction alone do not imply coursework or German proficiency",async()=>{
  const {createRecommendation}=require("../local-engine");
  const r=await createRecommendation({major:"工程管理",targetField:"工程管理",instructionLanguage:"德语",language:"英语 C1",targetDegree:"硕士",recommendationCount:10});
  assert.ok(r.inputQuality.warnings.some(x=>x.includes("课程依据较少")));
  assert.ok(r.recommendations.some(x=>x.detail.riskHighlights.some(y=>y.includes("德语证明"))));
  assert.ok(r.recommendations[0].matchPercent<76);
});
for(const [lang,courses,phrase] of [["en","Calculus, Robotics","My coursework covered Calculus and Robotics."],["de","Mathematik; Robotik","In meinem Studium beschäftigte ich mich mit Mathematik und Robotik."]]){
  test(lang+" letter converts a list to prose; CV preserves paired dates and details",()=>{
    const draft=(form,tool)=>createFactualDraft(form,lang,tool,"2026-12-17",{translated:true}).draft;
    assert.ok(draft({relevantCourses:courses},"motivation").includes(phrase));
    const cv=draft({education:"2018-09 Alpha\n2022-10 Beta",skills:"N/A",professionalExperience:"2020-03 Gamma\nDetails\n2024-06 Delta"},"cv");
    assert.ok(cv.includes("2022-10 Beta\n2018-09 Alpha"));
    assert.ok(cv.includes("Gamma\nDetails\n2024-06 Delta"));
    assert.ok(!cv.includes("N/A"));
    const source=unreviewedDraft=>reviewSource({productId:"cv_review",snapshot:{document:{type:"cv",language:lang,form:{},unreviewedDraft}}}).full;
    assert.equal(source(cv),cv);
    assert.equal(source(cv+"\nEs tut mir leid."),"");
    assert.equal(source(draft({relevantCourses:courses},"motivation")),"");
  });
}
