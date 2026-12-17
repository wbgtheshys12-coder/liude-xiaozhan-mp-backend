"use strict";

// Keep the original facts. Never substitute domain-based achievements or intentions.
// This local renderer is not a general-purpose translation service.
const LABELS = {
  name: ["Name", "Name"], latinName: ["Name in lateinischer Schrift", "Name in Latin script"],
  currentCity: ["Wohnort", "Current city"], citizenship: ["Staatsangehörigkeit", "Citizenship"],
  birthInfo: ["Geburtsdatum und -ort", "Date and place of birth"],
  schoolMajor: ["Studium und akademischer Hintergrund", "Academic background"],
  targetProgram: ["Zielhochschule und Studiengang", "Target university and programme"],
  germanyOrigin: ["Motivation für ein Studium in Deutschland", "Motivation for studying in Germany"],
  germanyMajorUnderstanding: ["Fachliches Interesse", "Academic interests"],
  germanEducationUnderstanding: ["Interesse am deutschen Hochschulsystem", "Interest in German higher education"],
  interestedDirections: ["Studienziele", "Study objectives"],
  relevantCourses: ["Relevante Studienleistungen", "Relevant coursework"],
  projectsInternships: ["Projekte und praktische Erfahrungen", "Projects and practical experience"],
  furtherStudyPlan: ["Weitere akademische Ziele", "Further academic objectives"],
  careerPlan: ["Berufliche Ziele", "Career objectives"],
  education: ["AUSBILDUNG", "EDUCATION"], schooling: ["SCHULBILDUNG", "PRIMARY AND SECONDARY EDUCATION"],
  exchange: ["AUSLANDS- / SOMMERSCHULERFAHRUNG", "EXCHANGE / SUMMER SCHOOL"],
  tests: ["SPRACHKENNTNISSE UND STANDARDISIERTE TESTS", "LANGUAGES AND STANDARDISED TESTS"],
  professionalExperience: ["BERUFS- UND PRAKTIKUMSERFAHRUNG", "PROFESSIONAL EXPERIENCE"],
  researchProjects: ["FORSCHUNG, PROJEKTE UND ABSCHLUSSARBEIT", "RESEARCH, PROJECTS AND THESIS"],
  publications: ["PUBLIKATIONEN", "PUBLICATIONS"], honors: ["AUSZEICHNUNGEN", "HONOURS AND AWARDS"],
  activities: ["AUSSERUNIVERSITÄRES ENGAGEMENT", "EXTRACURRICULAR ACTIVITIES"],
  skills: ["KENNTNISSE, ZERTIFIKATE UND INTERESSEN", "SKILLS, CERTIFICATES AND INTERESTS"],
  gapExplanation: ["ERLÄUTERUNG DER ZEITRÄUME", "EXPLANATION OF TIMELINE GAPS"]
};
// Organise, don't invent: each paragraph groups related facts and introduces only its topic.
const LETTER_GROUPS = [
  { keys: ["schoolMajor","relevantCourses","projectsInternships"], anchor: [
    (course,practice)=>course&&practice?"Meine fachliche Vorbereitung umfasst sowohl Lehrveranstaltungen als auch praktische Erfahrungen.":course?"Die Grundlage für mein weiteres Studium bildet meine bisherige Ausbildung.":practice?"Auch praktische Erfahrungen gehören zu meiner Vorbereitung.":"" ,
    (course,practice)=>course&&practice?"My academic interests have developed both in and outside the classroom.":course?"My academic background is central to this application.":practice?"Practical experience is also part of my preparation.":""
  ]},
  { keys: ["germanyOrigin","germanEducationUnderstanding"], anchor: ["",""] },
  { keys: ["germanyMajorUnderstanding","interestedDirections","furtherStudyPlan"], anchor: ["Für das angestrebte Studium habe ich konkrete fachliche Schwerpunkte im Blick.","I have specific academic priorities for the next stage of my studies."] },
  { keys: ["careerPlan"], anchor: ["", ""] }
];
function formatLetterParagraphs(value, de) {
  const seen=new Set(), segmenter=typeof Intl.Segmenter==="function"?new Intl.Segmenter(de?"de":"en",{granularity:"sentence"}):null;
  const fingerprint=text=>text.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
  function sentences(text) {
    const rows=text.split(/\r?\n/).map(row=>row.replace(/^\s*[-•]\s+/,"").trim())
      .filter(row=>row && !/^(?:n\/?a|none|not applicable|keine?|nicht zutreffend)[.!。]?$/i.test(row));
    return rows.flatMap(row=>segmenter?[...segmenter.segment(row)].map(part=>part.segment.trim()):row.split(/(?<=[.!?])\s+/))
      .filter(sentence=>{const key=fingerprint(sentence);if(!key||seen.has(key))return false;seen.add(key);return true;})
      .map(sentence=>/[.!?…\]]$/.test(sentence)?sentence:sentence.replace(/[,:;]+$/,"")+".");
  }
  return LETTER_GROUPS.flatMap(group=>{
    const parts=group.keys.map(key=>{
      const raw=value(key);
      // Only turn short, list-shaped answers into prose. Leave full statements untouched.
      if(["relevantCourses","interestedDirections"].includes(key)&&!/[.!?[\]:]/.test(raw)){
        const items=raw.split(/[;,\n]+/).map(x=>x.replace(/^\s*[-•]\s+/,"").trim()).filter(Boolean);
        if(items.length>=2&&items.every(x=>x.length<=55&&!/\b(i|my|we|ich|wir|mein|meine|have|was|were|is|sind|war|habe)\b/i.test(x))){
          const list=new Intl.ListFormat(de?"de":"en").format([...new Set(items)]);
          const prefix=key==="relevantCourses"?(de?"In meinem Studium beschäftigte ich mich mit ":"My coursework covered "):(de?"Besonders interessieren mich ":"I am particularly interested in ");
          return sentences(prefix+list);
        }
      }
      return sentences(raw);
    });
    const content=parts.flat();
    if(!content.length)return [];
    // Keep single-topic answers in the student's voice; transitions introduce grouped evidence only.
    const anchor=group.anchor[de?0:1];
    const intro=parts.filter(part=>part.length).length>1 && !content.some(s=>s.startsWith("[")||/^(My coursework covered|In meinem Studium beschäftigte|Besonders interessieren|I am particularly interested)/.test(s)) ?
      typeof anchor==="function"?anchor(parts[1].length,parts[2].length):anchor : "";
    return [[intro,...content].filter(Boolean).join(" ")];
  });
}
function cvSection(text) {
  const rows=text.split(/\r?\n/).map(s=>s.trim()).filter(s=>s&&!/^(?:n\/?a|none|not applicable|keine?|nicht zutreffend|entfällt)[.!]?$/i.test(s));
  // Never separate continuation lines from their entry.
  const month=s=>s.match(/^((?:19|20)\d{2})[-./](0?[1-9]|1[0-2])\b/);
  if(rows.every(month)){
    const key=s=>Number(month(s)[1])*12+Number(month(s)[2]);
    rows.sort((a,b)=>key(b)-key(a));
  }
  return rows.join("\n");
}
function createFactualDraft(form, language, toolKey, generatedAt, options = {}) {
  const de = language === "de", warnings = [];
  const label = (key) => LABELS[key]?.[de ? 0 : 1] || key;
  function value(key, properName = false) {
    const source = String(form[key] || "").trim();
    if (!source) return "";
    if (source.length > 5000) throw Object.assign(new Error("单项文书内容过长，请精简后重试。"), { statusCode: 400 });
    const cjk = /[\u3400-\u9fff]/u.test(source);
    const english = !properName && /\b(the|my|and|with|have|research|experience|skills)\b.*\b(the|my|and|with|have|for|in|to)\b/is.test(source);
    const german = !properName && /\b(ich|mein|meine|und|mit|für|habe|Studium)\b.*\b(der|die|das|und|mit|in|zu)\b/is.test(source);
    if (cjk || !options.translated && (de && english && !german || !de && german && !english)) {
      warnings.push(key);
      // Source stays intact in the questionnaire; a visible placeholder prevents invented translations.
      return de ? `[${label(key)}: Originalangaben aus dem Fragebogen vollständig ins Deutsche übertragen und prüfen.]` : `[${label(key)}: translate the original questionnaire response into English and verify it.]`;
    }
    return source;
  }
  const name = value("latinName", true) || value("name", true) || (de ? "[Name ergänzen]" : "[Add name]");
  const notice = de ? "Entwurf zur Prüfung. Vor der Einreichung alle Fakten, Namen, Daten und die Sprache sorgfältig kontrollieren." : "Draft for review. Carefully verify all facts, names, dates and language before submission.";
  const personal = [name, value("currentCity", true), form.email ? `E-Mail: ${value("email", true)}` : "", form.phone ? `${de ? "Telefon" : "Phone"}: ${value("phone", true)}` : ""].filter(Boolean);
  let lines;
  if (toolKey === "cv") {
    const cvPersonal = [`Name: ${name}`, form.currentCity ? `${label("currentCity")}: ${value("currentCity", true)}` : "", form.email ? `E-Mail: ${value("email", true)}` : "", form.phone ? `${de ? "Telefon" : "Phone"}: ${value("phone", true)}` : ""].filter(Boolean);
    lines = [de ? "LEBENSLAUF" : "CURRICULUM VITAE", `${de ? "Erstellt am" : "Generated"}: ${generatedAt}`, notice, "", de ? "PERSÖNLICHE DATEN" : "PERSONAL DETAILS", ...cvPersonal];
    for (const [key, text] of [["citizenship", de ? "Staatsangehörigkeit" : "Citizenship"], ["birthInfo", de ? "Geburtsdatum und -ort" : "Date and place of birth"]]) { const fact = value(key, true); if (fact) lines.push(`${text}: ${fact}`); }
    for (const key of ["education", "schooling", "exchange", "tests", "professionalExperience", "researchProjects", "publications", "honors", "activities", "skills", "gapExplanation"]) { const fact = cvSection(value(key)); if (fact) lines.push("", label(key), fact); }
  } else {
    lines = [de ? "MOTIVATIONSSCHREIBEN" : "MOTIVATION LETTER", `${de ? "Erstellt am" : "Generated"}: ${generatedAt}`, notice, "", ...personal, "", `${de ? "Bewerbung" : "Application"}: ${value("targetProgram", true) || (de ? "[Ziel ergänzen]" : "[Add target]")}`, "", de ? "Sehr geehrte Damen und Herren," : "Dear Admissions Committee,", ""];
    for (const paragraph of formatLetterParagraphs(value,de)) lines.push(paragraph, "");
    lines.push(de ? "Mit freundlichen Grüßen" : "Yours faithfully,", name);
  }
  const sourceReview = [...new Set(warnings)].map(key => ({ key, label: label(key), original: String(form[key] || "").trim() }));
  return { draft: lines.join("\n"), warnings: [...new Set(warnings)], sourceReview, source: "factual-local-structured-draft-v2", translationComplete: warnings.length === 0 };
}
module.exports = { createFactualDraft };
