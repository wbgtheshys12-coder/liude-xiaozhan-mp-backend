const test=require("node:test"),assert=require("node:assert/strict");
const {createFactualDraft}=require("../factual-drafts");

test("English draft combines related evidence and removes duplicate sentences without inventing facts",()=>{
  const form={latinName:"Demo Student",targetProgram:"M.Sc. Electrical Engineering",
    schoolMajor:"I studied electrical engineering at Example University.",
    relevantCourses:"I took a course in automatic control without joining a lab.",
    projectsInternships:"I took a course in automatic control without joining a lab. My thesis compared two sensor designs.",
    germanyOrigin:"I first heard about German universities through a teaching assistant.",
    germanEducationUnderstanding:"I am interested in the way the programme combines lectures and laboratory work.",
    interestedDirections:"I want to study control systems.",
    furtherStudyPlan:"I plan to take the signal processing module.",
    careerPlan:"After graduation, I hope to work in product testing."};
  const {draft}=createFactualDraft(form,"en","motivation","2026-11-29",{translated:true});
  assert.match(draft,/academic|preparation/i);
  assert.match(draft,/Example University\. I took a course.*My thesis/);
  assert.equal(draft.match(/I took a course/g).length,1);
  assert.match(draft,/After graduation, I hope to work in product testing\./);
  assert.doesNotMatch(draft,/interned|published|award|was admitted/i);
});

test("German draft keeps research and future plans distinct and leaves optional groups out",()=>{
  const form={latinName:"Beispiel",targetProgram:"Elektrotechnik",
    schoolMajor:"Ich habe Elektrotechnik studiert.", relevantCourses:"Ich habe einen Kurs zur Regelungstechnik besucht.",
    interestedDirections:"Ich möchte Regelungstechnik vertiefen.", furtherStudyPlan:"Dazu möchte ich ein Modul zur Signalverarbeitung belegen."};
  const {draft}=createFactualDraft(form,"de","motivation","2026-11-29",{translated:true});
  assert.match(draft,/studiert\. Ich habe einen Kurs.*besucht\.\n\nFür das angestrebte Studium/);
  assert.match(draft,/vertiefen\. Dazu möchte ich/);
  assert.doesNotMatch(draft,/ein Praktikum|berufliche Ziele|Wahl des Studienorts/);
});
