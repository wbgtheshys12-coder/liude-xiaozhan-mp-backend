"use strict";

function firstLetterParagraph(text) {
  const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
  const greeting = lines.findIndex(line => /^(?:sehr geehrte\b|dear\b)/i.test(line.trim()));
  if (greeting < 0) return ""; // Never substitute contact details for the letter body.
  const first = lines.slice(greeting + 1).join("\n").trim().split(/\n\s*\n/, 1)[0].trim();
  return /^(?:mit freundlichen grüßen|yours faithfully|sincerely)/i.test(first) ? "" : first;
}

function letterPreview(text, language) {
  if (!text) return "";
  const ending = language === "de" ? "— Ende der Vorschau: erster Absatz —" :
    language === "en" ? "— End of preview: first paragraph —" : "—— 付费前预览：正文首段 ——";
  const paragraph = firstLetterParagraph(text);
  if (!paragraph && String(text).trim().endsWith(ending)) {
    const previous = String(text).trim().slice(0,-ending.length).trim().split(/\n\s*\n/,1)[0];
    return previous ? previous + "\n\n" + ending : ending;
  }
  return paragraph ? paragraph + "\n\n" + ending : ending;
}

function cvPreview(text, language) {
  if (!text) return "";
  const heading = language === "en" ? "EDUCATION" : "AUSBILDUNG";
  const ending = language === "en" ? "— End of preview: one education entry —" : "— Ende der Vorschau: ein Ausbildungseintrag —";
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  const index = lines.findIndex(line => line.trim() === heading);
  const entry = index < 0 ? "" : (lines[index + 1] || "").trim();
  return entry && entry !== ending ? `${heading}\n${entry}\n\n${ending}` : ending;
}

function cvTimelineError(form = {}, now = new Date()) {
  const current = now.getFullYear() * 12 + now.getMonth(), spans = [];
  const number = (year, month) => Number(year) * 12 + Number(month) - 1;
  const format = month => `${Math.floor(month / 12)}-${String(month % 12 + 1).padStart(2, "0")}`;
  const range = /(\d{4})-(0[1-9]|1[0-2])\s*(?:至|到|bis\b|to\b|[-–—~～])\s*(?:(\d{4})-(0[1-9]|1[0-2])|(至今|现在|今|(?:bis\s+)?heute\b|present\b))/i;
  for (const [key, label] of [["education","大学及交换经历"],["schooling","中小学经历"],["professionalExperience","工作与实习经历"],["gapExplanation","时间空档说明"]]) {
    const rows = String(form[key] || "").split(/\r?\n/).map(row => row.trim()).filter(Boolean);
    for (const row of rows) {
      const m = row.match(range);
      if (!m || (key === "gapExplanation" && !/[\p{L}\p{N}]/u.test(row.replace(m[0], "")))) return `${label}请逐行填写起止年月和真实情况（例如：2025-07 至 2025-09，备考）。`;
      const start = number(m[1],m[2]), end = m[5] ? current : number(m[3],m[4]);
      if (start > end || end > current) return `${label}的起止年月不正确，请核对后再生成。`;
      spans.push({start,end,key});
    }
  }
  if (!spans.some(s => s.key === "education" || s.key === "schooling")) return "请先填写带起止年月的教育经历。";
  spans.sort((a,b)=>a.start-b.start);
  let end = spans[0].end;
  const gaps = [];
  for (const span of spans.slice(1)) {
    if (span.start > end + 1) gaps.push([end+1,span.start-1]);
    end = Math.max(end,span.end);
  }
  if (end < current-1) gaps.push([end+1,current-1]);
  const missing = gaps.map(([a,b]) => a===b ? format(a) : format(a)+" 至 "+format(b));
  return missing.length ? "时间线缺少 "+missing.join("、")+"。请在经历或时间空档说明中逐行补充真实情况；单月的起止年月填相同值。" : "";
}

module.exports = { firstLetterParagraph, letterPreview, cvPreview, cvTimelineError };
