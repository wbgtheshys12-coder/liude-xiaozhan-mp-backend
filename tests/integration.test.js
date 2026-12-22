const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "liude-mp-test-"));
process.env.PORT = "0";
process.env.MP_DATA_DIR = testDataDir;
process.env.MP_OPEN_LOGIN = "true";
process.env.MP_ALLOW_DEV_LOGIN = "true";
process.env.MP_DEV_OPENID = "test-student-openid";
process.env.MP_TEACHER_OPENIDS_JSON = JSON.stringify({ a1: ["demo-local"], a2: ["test-teacher-a2"] });
// Render users sometimes leave a single valid JSON string instead of a JSON array.
// The server must stay healthy while still treating that value as one owner openid.
process.env.MP_OWNER_OPENIDS_JSON = JSON.stringify("test-owner");
process.env.MP_ADMIN_OPENIDS_JSON = JSON.stringify(["test-student-openid"]);
process.env.MP_ADMIN_WEB_TOKEN = "test-admin-web-token-keep-secret";
process.env.MP_DOCUMENT_DOWNLOAD_FREE = "true";
process.env.MP_BOOKING_NOTIFY_ENABLED = "false";
process.env.MP_BOOKING_TEMPLATE_ID = "test-template-id";
process.env.MP_BOOKING_SUBSCRIPTION_MODE = "long-term";
process.env.MP_BOOKING_TEMPLATE_FIELDS_JSON = JSON.stringify({
  time1: "dateTime",
  thing2: "留学咨询预约",
  thing3: "studentName",
  thing4: "advisorName",
  thing5: "note",
});
process.env.MP_MEDIA_SIGNING_SECRET = "test-only-media-signing-secret-not-for-production";
process.env.MP_TRANSCRIPT_TEMPLATES_FILE = path.join(testDataDir, "transcript-templates.private.json");

process.env.OPENAI_API_KEY = "test-only-not-a-real-key";
const originalFetch = global.fetch;
global.fetch = async (url, options) => {
  if (url !== "https://api.openai.com/v1/responses") return originalFetch(url, options);
  const input = JSON.parse(JSON.parse(options.body).input);
  const translated = Object.fromEntries(Object.keys(input.fields).map(key => [key, key === "latinName" ? input.fields[key] : "Test fact 2020-2024"]));
  return { ok: true, json: async () => ({ status: "completed", output: [{ content: [{ type: "output_text", text: JSON.stringify(translated) }] }] }) };
};
const server = require("../server");
const localEngine = require("../local-engine");

test("long German and English CV headings remain separate document sections", () => {
  const content = [
    "EDUCATION",
    "2020-2024 Example University",
    "LANGUAGES AND STANDARDISED TESTS",
    "IELTS 7.0",
    "RESEARCH, PROJECTS AND THESIS",
    "Project evidence",
    "SPRACHKENNTNISSE UND STANDARDISIERTE TESTS",
    "Deutsch B2",
    "FORSCHUNG, PROJEKTE UND ABSCHLUSSARBEIT",
    "Projektbeleg",
  ].join("\n");
  const parsed = server.testHelpers.parseDocumentSections(content);
  assert.deepEqual(
    parsed.sections.map((section) => section.heading),
    [
      "EDUCATION",
      "LANGUAGES AND STANDARDISED TESTS",
      "RESEARCH, PROJECTS AND THESIS",
      "SPRACHKENNTNISSE UND STANDARDISIERTE TESTS",
      "FORSCHUNG, PROJEKTE UND ABSCHLUSSARBEIT",
    ]
  );
});

async function waitForServer() {
  if (server.listening) return;
  await new Promise((resolve) => server.once("listening", resolve));
}

test("PDF export embeds readable regular glyphs and keeps section headings with their first paragraph", async () => {
  const sections = Array.from({ length: 8 }, (_, index) =>
    `${index + 1}. Section ${index + 1}\nMarker${index + 1} ${"This is verified application evidence with clear dates and course details. ".repeat(7)}\n`
  );
  const buffer = await server.testHelpers.createWatermarkedPdf("Motivation letter", sections.join("\n"), "DRAFT", "30/08/2026", "en", "motivation");
  const raw = buffer.toString("latin1");
  assert.match(raw, /NotoSansSC-Regular/);
  assert.doesNotMatch(raw, /NotoSansSC-Thin/);
  assert.match(raw, /\/FontFile2\b/);
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const document = await getDocument({ data: new Uint8Array(buffer), useSystemFonts: false }).promise;
  try {
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber);
      const text = (await page.getTextContent()).items.map(item => item.str || "").join(" ");
      for (let section = 1; section <= sections.length; section++) {
        if (text.includes(`Section ${section}`)) assert.ok(text.includes(`Marker${section}`), `orphan section ${section} on page ${pageNumber}`);
      }
      assert.ok(!text.includes("\ufffd"));
    }
  } finally {
    await document.destroy();
  }
});

test("matching PDF preserves long school names and cell content across page breaks", async () => {
  const school = "Karlsruhe Institute of Technology";
  const sentinel = "FINAL_EVIDENCE_MARKER";
  const buffer = await server.testHelpers.createMatchingTablePdf("匹配测试", {
    profile: {},
    recommendations: [{
      university: school, schoolName: "卡尔斯鲁厄理工学院", city: "Karlsruhe 卡尔斯鲁厄",
      tags: ["TU9"], program: "Construction and Robotics", degree: "Master",
      courseEvaluation: `${"Course evidence: mathematics, statistics and engineering modules. ".repeat(180)} ${sentinel}`
    }]
  }, "DRAFT", "2026-08-30");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const document = await getDocument({ data: new Uint8Array(buffer), useSystemFonts: false }).promise;
  try {
    assert.ok(document.numPages > 1);
    let text = "";
    for (let index = 1; index <= document.numPages; index++) {
      const page = await document.getPage(index);
      text += (await page.getTextContent()).items.map(item => item.str || "").join(" ");
    }
    const compact = text.replace(/\s/g, "");
    assert.ok(compact.includes(school.replace(/\s/g, "")));
    assert.ok(compact.includes("ConstructionandRobotics"));
    assert.ok(compact.includes(sentinel));
    assert.equal((compact.match(/Courseevidence:/g) || []).length, 180);
  } finally {
    await document.destroy();
  }
});

function baseUrl() {
  const address = server.address();
  return `http://127.0.0.1:${address.port}`;
}

async function requestJson(urlPath, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${baseUrl()}${urlPath}`, {
    method: options.method || (options.body === undefined ? "GET" : "POST"),
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

async function requestBinary(urlPath, token, body) {
  const response = await fetch(`${baseUrl()}${urlPath}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/octet-stream",
    },
    body,
  });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

test("user, booking, transcript, recommendation, course, upload, Word and PDF flows", async () => {
  await waitForServer();

  const rateLimitError = new Error("429 Too Many Requests");
  rateLimitError.statusCode = 429;
  assert.equal(server.testHelpers.shouldUseRecommendationFallback(rateLimitError), true);
  const forcedFallback = server.testHelpers.buildFallbackRecommendation({ targetField: "机械工程" }, rateLimitError);
  assert.equal(forcedFallback.recommendations.length, 6);
  assert.equal(forcedFallback.source, "mini-program-local-fallback");
  assert.doesNotMatch(JSON.stringify(forcedFallback), /无法识别|识别失败|识别不了|不可读|上游服务提示/);
  const gradeFirstRows = localEngine.testHelpers.extractTranscriptRowsFromText("材料力学 88 4.0 必修 2025-01");
  assert.equal(gradeFirstRows[0].course, "材料力学");
  assert.equal(gradeFirstRows[0].grade, "88");
  assert.equal(gradeFirstRows[0].credits, "4.0");
  const englishHeaderRows = localEngine.testHelpers.extractTranscriptRowsFromText(
    "OFFICIAL TRANSCRIPT Major Mechanical Engineering Course Credits Grade Semester Engineering Mathematics 5.0 88 2024-09 Thermodynamics 4.0 91 2025-01"
  );
  assert.equal(englishHeaderRows[0].course, "Engineering Mathematics");
  assert.equal(englishHeaderRows[0].grade, "88");
  const squashedCreditRows = localEngine.testHelpers.extractTranscriptRowsFromText(
    "本科成绩单 专业 机械工程 课程名称 学分 成绩 学期 高等数学 50 88 2024-09 材料力学 40 91 2025-01"
  );
  assert.ok(squashedCreditRows.some((row) => row.course === "高等数学" && row.credits === "5.0" && row.grade === "88"));

  const health = await requestJson("/health");
  assert.equal(health.response.status, 200);
  assert.equal(health.payload.transcriptEngine, "pdf-ocr-embedded-fallback-20260730");
  assert.equal(health.payload.transcriptEmbeddedImageFallback, true);
  assert.equal(health.payload.recommendationEngineVersion, "cross-domain-evidence-20260826");
  assert.equal(health.payload.releaseVersion, "20260906-review-qa-final");
  const poster = await fetch(`${baseUrl()}/api/mp/public/about-poster.jpg`);
  assert.equal(poster.status, 200);
  assert.equal(poster.headers.get("Content-Type"), "image/jpeg");
  assert.deepEqual(Buffer.from(await poster.arrayBuffer()), fs.readFileSync(path.join(__dirname, "..", "assets", "about-us-20260830.jpg")));
  const posterHead = await fetch(`${baseUrl()}/api/mp/public/about-poster.jpg`, { method: "HEAD" });
  assert.equal(posterHead.status, 200);
  assert.equal((await posterHead.arrayBuffer()).byteLength, 0);
  assert.ok(Number(posterHead.headers.get("Content-Length")) > 0);
  assert.equal(health.payload.recommendationReviewedTranscriptReuseEnabled, true);
  assert.equal(health.payload.recommendationFileReplayDisabled, true);
  assert.equal(health.payload.bookingTeacherOpenidCount, 2);
  assert.equal(health.payload.demoLoginEnabled, true);
  assert.equal(health.payload.bookingWebhookCount, 0);
  assert.equal(health.payload.bookingCancellationNotificationConfigured, false);
  assert.deepEqual(health.payload.bookingTeacherRoleCounts, { a1: 1, a2: 1 });
  assert.equal(health.payload.bookingOwnerOpenidCount, 1);
  assert.equal(health.payload.bookingAdminOpenidCount, 1);
  assert.equal(health.payload.customerMessagingEnabled, true);
  assert.equal(health.payload.customerMessageWebhookConfigured, false);
  assert.equal(health.payload.customerMessageWebhookCount, 0);
  assert.equal(health.payload.customerMessageWebhookPrivacyProtected, true);
  assert.equal(health.payload.courseVideoChunkUploadEnabled, true);
  assert.equal(health.payload.courseVideoChunkBytes, 4 * 1024 * 1024);
  assert.equal(health.payload.courseVideoStoragePersistent, true);
  assert.equal(health.payload.openLogin, true);
  assert.equal(health.payload.bookingMiniprogramState, "formal");
  assert.equal(health.payload.profileStructuredContactEnabled, true);
  assert.equal(health.payload.paymentBankAccountExposedToClient, false);
  assert.deepEqual(health.payload.bookingTemplateFieldKeys, ["time1", "thing2", "thing3", "thing4", "thing5"]);
  assert.equal(health.payload.bookingTemplateFieldsValid, true);
  assert.equal(health.payload.courseMediaSigned, true);
  assert.equal(health.payload.sessionTokensStateless, true);
  assert.equal(health.payload.sessionTokenTtlSeconds, 30 * 24 * 60 * 60);
  assert.equal(health.payload.sessionSigningStable, true);
  assert.equal(health.payload.courseAdminSynchronized, true);
  assert.equal(health.payload.courseDeleteEnabled, true);
  assert.equal(health.payload.courseVideoDeleteEnabled, true);
  assert.equal(health.payload.courseBundledGermanVideoEnabled, true);
  assert.equal(health.payload.courseBundledGermanVideoBytes, 6833845);
  assert.equal(health.payload.companyDatabaseEnabled, false);
  assert.equal(health.payload.companyDatabaseIntegrationReserved, true);
  assert.equal(health.payload.studentUploadDatabaseEnabled, false);
  assert.equal(health.payload.studentUploadTeacherReviewEnabled, true);
  assert.equal(health.payload.studentUploadStorageMode, "persistent-filesystem");
  assert.equal(health.payload.studentUploadDownloadEnabled, true);
  assert.equal(health.payload.documentPdfExportEnabled, true);
  assert.equal(health.payload.documentWordExportEnabled, true);
  assert.equal(health.payload.documentDownloadFree, true);
  assert.equal(health.payload.documentTemplateVersion, "liude-doc-template-20260731-embedded-font-v2");
  assert.equal(health.payload.matchingPdfLayoutVersion, "landscape-table-embedded-font-v2");
  assert.equal(health.payload.documentLogoWatermarkEnabled, true);
  assert.equal(health.payload.documentPdfFontEmbedded, true);
  assert.equal(health.payload.documentForeignLanguageGuardEnabled, true);
  assert.equal(health.payload.documentDraftEngine, "factual-local-structured-draft-v2");
  assert.equal(health.payload.documentOutputTimezone, "Asia/Shanghai");
  assert.deepEqual(health.payload.documentLanguages, ["de", "en"]);
  assert.equal(health.payload.documentGermanFormatCvEnabled, true);
  assert.equal(health.payload.documentProfessionalReview, "人工咨询");
  assert.equal(health.payload.courseDescriptionPublicEnabled, false);
  const wrappedLatinText = server.testHelpers.wrapPdfText(
    "课程匹配包含 Mathematics, Informatik, Elektrotechnik und künstliche Intelligenz，用于检查中英文混排。",
    42
  );
  assert.ok(wrappedLatinText.some((line) => line.includes("Intelligenz")));
  assert.ok(!wrappedLatinText.some((line) => line.endsWith("Int") || line.startsWith("elligenz")));
  const paginatedText = server.testHelpers.paginatePdfText(
    Array.from(
      { length: 36 },
      (_, index) =>
        `第${index + 1}段：课程匹配包含 Mathematics, Informatik, Elektrotechnik und künstliche Intelligenz，用于检查中英文混排。`
    ).join("\n"),
    42,
    40
  );
  assert.ok(paginatedText.length >= 2);
  assert.ok(paginatedText.every((page) => page.length <= 40));
  assert.ok(paginatedText.every((page) => /^第\d+段/.test(page[0] || "")));
  assert.equal(health.payload.adminWebEnabled, true);
  assert.equal(health.payload.externalPersistentDataDirConfigured, true);

  const adminLogin = await requestJson("/api/mp/demo/login", { method: "POST", body: {} });
  assert.equal(adminLogin.response.status, 200);
  assert.equal(adminLogin.payload.isTeacher, true);
  assert.equal(adminLogin.payload.canSubscribeBookingNotice, true);
  const adminToken = adminLogin.payload.token;
  fs.appendFileSync(
    path.join(testDataDir, "profiles.jsonl"),
    `${JSON.stringify({
      storageKey: adminLogin.payload.user.storageKey,
      openid: "demo***ocal",
      name: "旧版锁定学生",
      lockedAt: "2026-01-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    })}\n`,
    "utf8"
  );
  const legacyProfile = await requestJson("/api/mp/profile", { token: adminToken });
  assert.equal(legacyProfile.payload.locked, true);
  assert.equal(legacyProfile.payload.complete, false);
  assert.ok(legacyProfile.payload.missingFields.includes("contact"));
  const supplementedLegacyProfile = await requestJson("/api/mp/profile", {
    token: adminToken,
    body: { name: "旧版锁定学生", contact: "legacy-contact", school: "旧版大学", major: "材料工程", applicationLevel: "硕士" },
  });
  assert.equal(supplementedLegacyProfile.response.status, 200);
  assert.equal(supplementedLegacyProfile.payload.complete, true);
  assert.equal(supplementedLegacyProfile.payload.profile.name, "旧版锁定学生");

  const userLogin = await requestJson("/api/mp/user/login", { method: "POST", body: { code: "test-code" } });
  assert.equal(userLogin.response.status, 200);
  assert.equal(userLogin.payload.isAdmin, true);
  assert.equal(userLogin.payload.isTeacher, false);
  assert.equal(userLogin.payload.isPlatformAdmin, true);
  assert.equal(userLogin.payload.canSubscribeBookingNotice, false);
  assert.equal(userLogin.payload.canManageCourses, true);
  assert.equal(userLogin.payload.profileComplete, false);
  const userToken = userLogin.payload.token;
  assert.match(userToken, /^mps1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  server.testHelpers.clearSessions();
  const restoredSession = await requestJson("/api/mp/session", { token: userToken });
  assert.equal(restoredSession.response.status, 200);
  assert.equal(restoredSession.payload.authenticated, true);
  const tamperedParts = userToken.split(".");
  tamperedParts[2] = `${tamperedParts[2][0] === "A" ? "B" : "A"}${tamperedParts[2].slice(1)}`;
  const rejectedSession = await requestJson("/api/mp/session", { token: tamperedParts.join(".") });
  assert.equal(rejectedSession.response.status, 200);
  assert.equal(rejectedSession.payload.authenticated, false);

  const adminWebSession = await requestJson("/api/mp/session", { token: process.env.MP_ADMIN_WEB_TOKEN });
  assert.equal(adminWebSession.response.status, 200);
  assert.equal(adminWebSession.payload.isAdminWeb, true);
  assert.equal(adminWebSession.payload.isAdmin, true);
  const adminWebPage = await fetch(`${baseUrl()}/admin`);
  assert.equal(adminWebPage.status, 200);
  assert.match(await adminWebPage.text(), /电脑后台管理/);

  const adminBookingConfig = await requestJson("/api/mp/booking/config", { token: adminToken });
  assert.equal(adminBookingConfig.payload.canSubscribe, true);
  assert.equal(adminBookingConfig.payload.oneTimeAuthorization, false);
  assert.equal(adminBookingConfig.payload.longTermAuthorization, true);
  assert.equal(adminBookingConfig.payload.subscriptionMode, "long-term");
  assert.equal(adminBookingConfig.payload.templateId, "test-template-id");

  const miniProgramTextPath = path.join(__dirname, "..", "..", "用户版小程序", "utils", "text");
  if (fs.existsSync(`${miniProgramTextPath}.js`)) {
    const miniProgramText = require(miniProgramTextPath);
    const garbledConfirmation = Buffer.from("预约已提交成功", "utf8").toString("latin1");
    assert.equal(miniProgramText.repairMojibake(garbledConfirmation), "预约已提交成功");
  }

  const userBookingConfig = await requestJson("/api/mp/booking/config", { token: userToken });
  assert.equal(userBookingConfig.payload.canSubscribe, false);
  assert.equal(userBookingConfig.payload.templateId, "");

  const messageBeforeProfile = await requestJson("/api/mp/messages", {
    token: userToken,
    body: { content: "未补齐资料也可发送课程反馈" },
  });
  assert.equal(messageBeforeProfile.response.status, 200);
  assert.notEqual(messageBeforeProfile.payload.requiresOnboarding, true);
  const bookingBeforeProfile = await requestJson("/api/mp/booking", {
    token: userToken,
    body: { advisorKey: "a1", advisorName: "张老师", date: "2099-12-28", dateDisplay: "2099年12月28日", time: "09:00" },
  });
  assert.equal(bookingBeforeProfile.response.status, 400);
  assert.equal(bookingBeforeProfile.payload.requiresOnboarding, true);

  const savedProfile = await requestJson("/api/mp/profile", {
    token: userToken,
    body: { name: "测试学生", school: "测试大学", major: "机械工程", contact: "13800000000", applicationLevel: "硕士" },
  });
  assert.equal(savedProfile.response.status, 200);
  assert.equal(savedProfile.payload.locked, true);
  assert.equal(savedProfile.payload.complete, true);
  const lockedProfile = await requestJson("/api/mp/profile", {
    token: userToken,
    body: { name: "修改姓名", school: "测试大学", major: "机械工程", contact: "13800000000", applicationLevel: "硕士" },
  });
  assert.equal(lockedProfile.response.status, 409);
  assert.equal(lockedProfile.payload.locked, true);

  const luClosedSlots = await requestJson("/api/mp/booking/slots?advisorKey=a2&date=2099-12-28", { token: userToken });
  assert.equal(luClosedSlots.response.status, 200);
  assert.equal(luClosedSlots.payload.advisorUnavailable, true);
  assert.deepEqual(luClosedSlots.payload.closedTimes, luClosedSlots.payload.times);
  assert.match(luClosedSlots.payload.availabilityMessage, /陆老师仅周日开放预约/);
  const luClosedBooking = await requestJson("/api/mp/booking", {
    token: userToken,
    body: { advisorKey: "a2", advisorName: "陆老师", date: "2099-12-28", dateDisplay: "2099年12月28日 周一", time: "10:00" },
  });
  assert.equal(luClosedBooking.response.status, 400);
  assert.equal(luClosedBooking.payload.advisorUnavailable, true);
  const luSundayBooking = await requestJson("/api/mp/booking", {
    token: userToken,
    body: { advisorKey: "a2", advisorName: "陆老师", date: "2099-12-27", dateDisplay: "2099年12月27日 周日", time: "10:00" },
  });
  assert.equal(luSundayBooking.response.status, 200);
  const cancelLuSundayBooking = await requestJson("/api/mp/booking/cancel", {
    token: userToken,
    body: { bookingId: luSundayBooking.payload.bookingId },
  });
  assert.equal(cancelLuSundayBooking.response.status, 200);

  const sentMessage = await requestJson("/api/mp/messages", {
    token: userToken,
    body: { content: "请问机械工程匹配结果如何理解？" },
  });
  assert.equal(sentMessage.response.status, 200);
  assert.equal(sentMessage.payload.record.direction, "user");
  assert.equal(sentMessage.payload.notification.configured, false);
  const customerWebhookText = server.testHelpers.buildCustomerMessageWebhookContent({
    studentName: "测试学生",
    contact: "13800000000",
    school: "测试大学",
    major: "机械工程",
    applicationLevel: "硕士",
    content: "此内容不应进入企业群通知",
  });
  assert.match(customerWebhookText, /测试学生/);
  assert.match(customerWebhookText, /13800000000/);
  assert.match(customerWebhookText, /测试大学/);
  assert.match(customerWebhookText, /机械工程/);
  assert.match(customerWebhookText, /硕士/);
  assert.doesNotMatch(customerWebhookText, /此内容不应进入企业群通知/);
  assert.doesNotMatch(customerWebhookText, /openid/i);
  const adminMessages = await requestJson("/api/mp/admin/messages", { token: adminToken });
  assert.equal(adminMessages.response.status, 200);
  assert.equal(adminMessages.payload.conversations.length, 1);
  assert.equal(adminMessages.payload.conversations[0].contact, "13800000000");
  assert.equal(adminMessages.payload.conversations[0].school, "测试大学");
  assert.equal(adminMessages.payload.conversations[0].major, "机械工程");
  assert.equal(adminMessages.payload.conversations[0].applicationLevel, "硕士");
  const messageStorageKey = adminMessages.payload.conversations[0].storageKey;
  const repliedMessage = await requestJson("/api/mp/admin/messages/reply", {
    token: adminToken,
    body: { storageKey: messageStorageKey, content: "老师已收到，会结合课程背景核验。" },
  });
  assert.equal(repliedMessage.response.status, 200);
  assert.equal(repliedMessage.payload.record.direction, "staff");
  const userMessages = await requestJson("/api/mp/messages", { token: userToken });
  assert.equal(userMessages.response.status, 200);
  assert.equal(userMessages.payload.records.length, 3);
  assert.equal(userMessages.payload.records[2].content, "老师已收到，会结合课程背景核验。");
  assert.equal(userMessages.payload.complete, true);
  assert.equal(userMessages.payload.profile.contact, "13800000000");

  const transcript = await requestJson("/api/mp/transcript-preview", {
    token: userToken,
    body: {
      profile: {
        transcriptRows: [
          { course: "高等数学", grade: "88", credits: "5", term: "2025-01" },
          { course: "习近平新时代中国特色社会主义思想概论", grade: "90", credits: "2", term: "2025-01" },
        ],
      },
    },
  });
  assert.equal(transcript.response.status, 200);
  assert.equal(JSON.stringify(transcript.payload).includes("习近平"), false);
  assert.doesNotMatch(JSON.stringify(transcript.payload), /无法识别|识别失败|识别不了|未识别|不可读/);
  assert.match(transcript.payload.transcriptSummary.privacyNote, /敏感|隐藏/);

  const manualTranscript = await requestJson("/api/mp/transcript-preview", {
    token: userToken,
    body: {
      profile: { major: "机械工程" },
      files: [{ name: "模糊测试.pdf", type: "application/pdf", content: `data:application/pdf;base64,${Buffer.from("%PDF-1.4\n% blank test\n").toString("base64")}` }],
    },
  });
  assert.equal(manualTranscript.response.status, 200);
  assert.doesNotMatch(JSON.stringify(manualTranscript.payload), /无法识别|识别失败|识别不了|未识别|不可读/);

  const recommendation = await requestJson("/api/mp/recommend", {
    token: userToken,
    body: { targetField: "机械工程" },
  });
  assert.equal(recommendation.response.status, 200);
  assert.equal(recommendation.payload.recommendations.length, 2);
  recommendation.payload.recommendations.forEach((item) => {
    assert.ok(item.university);
    assert.ok(item.program);
    assert.ok(item.reason);
    assert.ok(item.detail);
  });
  const majorOnlyRecommendation = await requestJson("/api/mp/recommend", {
    token: userToken,
    body: { major: "计算机科学", recommendationCount: 6 },
  });
  assert.equal(majorOnlyRecommendation.response.status, 200);
  assert.equal(majorOnlyRecommendation.payload.recommendations.length, 2);
  assert.match(
    majorOnlyRecommendation.payload.recommendations.slice(0, 3).map((item) => item.program).join(" "),
    /Computer|Informatik|Data|Software/i
  );
  const freeRecommendation = await requestJson("/api/mp/recommend", {
    token: userToken,
    body: { major: "机械工程", recommendationCount: "2" },
  });
  assert.equal(freeRecommendation.response.status, 200);
  assert.equal(freeRecommendation.payload.recommendations.length, 2);
  assert.equal(new Set(freeRecommendation.payload.recommendations.map(item => item.university)).size, 2);
  const invalidCount = await requestJson("/api/mp/recommend", {
    token: userToken,
    body: { major: "机械工程", recommendationCount: 11 },
  });
  assert.equal(invalidCount.response.status, 400);

  const upload = await requestJson("/api/mp/material/upload", {
    token: userToken,
    body: {
      category: "本科成绩单",
      usage: "ocr-training-consented",
      trainingConsent: true,
      studentName: "测试学生",
      file: {
        name: "test-transcript.pdf",
        content: `data:application/pdf;base64,${Buffer.from("%PDF-1.4\n% test\n").toString("base64")}`,
      },
    },
  });
  assert.equal(upload.response.status, 200);
  const uploadId = upload.payload.record.id;

  const ownUploads = await requestJson("/api/mp/materials", { token: userToken });
  assert.equal(ownUploads.payload.count, 1);
  assert.equal(ownUploads.payload.records[0].trainingConsent, true);
  const adminUploads = await requestJson("/api/mp/admin/uploads", { token: adminToken });
  assert.equal(adminUploads.payload.count, 1);
  assert.equal(adminUploads.payload.records[0].trainingConsent, true);

  const ownFile = await fetch(`${baseUrl()}/api/mp/material-file/${encodeURIComponent(uploadId)}`, {
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert.equal(ownFile.status, 200);
  assert.match(ownFile.headers.get("content-type"), /application\/pdf/);
  const platformAdminFile = await fetch(`${baseUrl()}/api/mp/admin/material-file/${encodeURIComponent(uploadId)}`, {
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert.equal(platformAdminFile.status, 200);

  const courseVideoBytes = Buffer.from("test-video-bytes");
  const courseVideoInit = await requestJson("/api/mp/admin/course-video/init", {
    token: adminToken,
    body: {
      name: "test.mp4",
      size: courseVideoBytes.length,
      mimeType: "video/mp4",
    },
  });
  assert.equal(courseVideoInit.response.status, 200);
  assert.equal(courseVideoInit.payload.storagePersistent, true);
  const splitAt = 5;
  const firstCourseVideoChunk = await requestBinary(
    `/api/mp/admin/course-video/chunk?uploadId=${encodeURIComponent(courseVideoInit.payload.uploadId)}&offset=0`,
    adminToken,
    courseVideoBytes.subarray(0, splitAt)
  );
  assert.equal(firstCourseVideoChunk.response.status, 200);
  assert.ok(firstCourseVideoChunk.payload.progress > 0 && firstCourseVideoChunk.payload.progress < 100);
  const secondCourseVideoChunk = await requestBinary(
    `/api/mp/admin/course-video/chunk?uploadId=${encodeURIComponent(courseVideoInit.payload.uploadId)}&offset=${splitAt}`,
    adminToken,
    courseVideoBytes.subarray(splitAt)
  );
  assert.equal(secondCourseVideoChunk.response.status, 200);
  assert.equal(secondCourseVideoChunk.payload.progress, 100);
  const courseVideoUpload = await requestJson("/api/mp/admin/course-video/complete", {
    token: adminToken,
    body: { uploadId: courseVideoInit.payload.uploadId },
  });
  assert.equal(courseVideoUpload.response.status, 200);
  assert.match(courseVideoUpload.payload.videoUrl, /^\/api\/mp\/course-video\//);
  assert.equal(courseVideoUpload.payload.videoExists, true);
  assert.equal(courseVideoUpload.payload.uploaded, true);

  const saveCourse = await requestJson("/api/mp/admin/courses", {
    token: adminToken,
    body: {
      type: "recorded",
      title: "账号绑定测试课",
      videoUrl: courseVideoUpload.payload.videoUrl,
      status: "published",
      allowedStorageKeys: [userLogin.payload.user.storageKey],
    },
  });
  assert.equal(saveCourse.response.status, 200);
  assert.match(saveCourse.payload.course.videoUrl, /^\/api\/mp\/course-video\//);
  assert.doesNotMatch(saveCourse.payload.course.videoUrl, /[?&][ues]=/);
  assert.equal(saveCourse.payload.course.videoExists, true);

  const adminCourses = await requestJson("/api/mp/admin/courses", { token: adminToken });
  assert.equal(adminCourses.payload.synchronized, true);
  const adminBoundCourse = adminCourses.payload.records.find((item) => item.title === "账号绑定测试课");
  assert.ok(adminBoundCourse);
  assert.match(adminBoundCourse.videoUrl, /^\/api\/mp\/course-video\//);
  assert.doesNotMatch(adminBoundCourse.videoUrl, /[?&][ues]=/);
  assert.match(adminBoundCourse.videoPreviewUrl, /[?&]s=/);
  assert.equal(adminBoundCourse.videoSize, Buffer.byteLength("test-video-bytes"));

  const courses = await requestJson("/api/mp/courses", { token: userToken });
  const bundledGermanCourse = courses.payload.records.find((item) => item.id === "course_recorded_german_sample");
  assert.ok(bundledGermanCourse);
  assert.equal(bundledGermanCourse.title, "德语网课：入门示范课");
  assert.equal(bundledGermanCourse.videoStorage, "bundled");
  assert.equal(bundledGermanCourse.hasVideo, true);
  assert.match(bundledGermanCourse.videoUrl, /[?&]s=/);
  const bundledVideoResponse = await fetch(bundledGermanCourse.videoUrl, { headers: { Range: "bytes=0-1023" } });
  assert.equal(bundledVideoResponse.status, 206);
  assert.equal((await bundledVideoResponse.arrayBuffer()).byteLength, 1024);
  const boundCourse = courses.payload.records.find((item) => item.title === "账号绑定测试课");
  assert.ok(boundCourse);
  assert.match(boundCourse.videoUrl, /[?&]u=/);
  assert.match(boundCourse.videoUrl, /[?&]e=/);
  assert.match(boundCourse.videoUrl, /[?&]s=/);
  const videoResponse = await fetch(boundCourse.videoUrl, { headers: { Range: "bytes=0-3" } });
  assert.equal(videoResponse.status, 206);
  assert.equal((await videoResponse.arrayBuffer()).byteLength, 4);
  const tamperedVideoUrl = new URL(boundCourse.videoUrl);
  tamperedVideoUrl.searchParams.set("s", "0".repeat(64));
  const tamperedVideo = await fetch(tamperedVideoUrl);
  assert.equal(tamperedVideo.status, 403);

  const removeCourseVideo = await requestJson("/api/mp/admin/course-video/delete", {
    token: adminToken,
    body: { courseId: saveCourse.payload.course.id, videoUrl: adminBoundCourse.videoUrl },
  });
  assert.equal(removeCourseVideo.response.status, 200);
  assert.equal(removeCourseVideo.payload.courseDetached, true);
  assert.equal(removeCourseVideo.payload.fileDeleted, true);
  const coursesWithoutVideo = await requestJson("/api/mp/courses", { token: userToken });
  const courseWithoutVideo = coursesWithoutVideo.payload.records.find((item) => item.id === saveCourse.payload.course.id);
  assert.ok(courseWithoutVideo);
  assert.equal(courseWithoutVideo.videoUrl, "");
  assert.equal(courseWithoutVideo.hasVideo, false);

  const secondCourseVideoUpload = await requestJson("/api/mp/admin/course-video", {
    token: adminToken,
    body: {
      name: "test-delete.mp4",
      content: `data:video/mp4;base64,${Buffer.from("delete-me").toString("base64")}`,
    },
  });
  const resaveCourse = await requestJson("/api/mp/admin/courses", {
    token: adminToken,
    body: {
      ...saveCourse.payload.course,
      videoUrl: secondCourseVideoUpload.payload.videoUrl,
      allowedStorageKeys: [userLogin.payload.user.storageKey],
    },
  });
  assert.equal(resaveCourse.response.status, 200);
  const deleteCourse = await requestJson("/api/mp/admin/course/delete", {
    token: adminToken,
    body: { id: saveCourse.payload.course.id, deleteVideo: true },
  });
  assert.equal(deleteCourse.response.status, 200);
  assert.equal(deleteCourse.payload.fileDeleted, true);
  const coursesAfterDelete = await requestJson("/api/mp/courses", { token: userToken });
  assert.equal(coursesAfterDelete.payload.records.some((item) => item.id === saveCourse.payload.course.id), false);

  const bookingBody = {
    advisorKey: "a1",
    advisorName: "张老师",
    studentName: Buffer.from("测试学生", "utf8").toString("latin1"),
    contact: "13800000000",
    major: "机械工程",
    applicationLevel: "硕士",
    date: "2099-12-30",
    dateDisplay: "2099年12月30日 周三",
    time: "09:00",
    note: "自动化测试",
  };
  const clientIdentityIgnored = await requestJson("/api/mp/booking", {
    token: userToken,
    body: { ...bookingBody, date: "2099-12-29", dateDisplay: "2099年12月29日 周二", studentName: "伪造姓名", contact: "", major: "", applicationLevel: "本科" },
  });
  assert.equal(clientIdentityIgnored.response.status, 200);
  const booking = await requestJson("/api/mp/booking", { token: userToken, body: bookingBody });
  assert.equal(booking.response.status, 200);
  assert.ok(booking.payload.bookingId);
  const bookingConflict = await requestJson("/api/mp/booking", { token: userToken, body: bookingBody });
  assert.equal(bookingConflict.response.status, 409);
  const adminBookings = await requestJson("/api/mp/admin/bookings?status=all", { token: adminToken });
  const storedBooking = adminBookings.payload.records.find((item) => item.id === booking.payload.bookingId);
  assert.equal(storedBooking.studentName, "测试学生");
  assert.equal(storedBooking.contact, "13800000000");
  assert.equal(storedBooking.school, "测试大学");
  assert.equal(storedBooking.major, "机械工程");
  assert.equal(storedBooking.applicationLevel, "硕士");
  assert.equal(storedBooking.dateTime, "2099年12月30日 09:00");
  const cancellationWebhookText = server.testHelpers.buildBookingWebhookContent(storedBooking, "cancelled");
  assert.match(cancellationWebhookText, /留德小栈预约已取消/);
  assert.match(cancellationWebhookText, /原预约时间：2099年12月30日 周三 09:00/);
  assert.match(cancellationWebhookText, new RegExp(`预约编号：${booking.payload.bookingId}`));
  const cancel = await requestJson("/api/mp/booking/cancel", {
    token: userToken,
    body: { bookingId: booking.payload.bookingId },
  });
  assert.equal(cancel.response.status, 200);
  assert.equal(cancel.payload.booking.status, "cancelled");
  assert.equal(cancel.payload.cancelNotificationConfigured, false);
  assert.equal(cancel.payload.cancelNotified, false);

  const pdfPreview = await requestJson("/api/mp/document/pdf", {
    token: userToken,
    body: {
      kind: "draft",
      toolKey: "motivation",
      language: "zh",
      title: "测试动机信",
      fileName: "test-motivation.pdf",
      content: "Motivation Letter für Universität\n这是一份用于自动化校验的文书内容。\n".repeat(3),
    },
  });
  assert.equal(pdfPreview.response.status, 200);
  assert.equal(pdfPreview.payload.preview, false);
  assert.equal(pdfPreview.payload.language, "zh");
  assert.equal(pdfPreview.payload.templateVersion, "liude-doc-template-20260731-embedded-font-v2");
  assert.equal(pdfPreview.payload.pdfFontEmbedded, true);
  assert.match(pdfPreview.payload.generatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(pdfPreview.payload.generatedAtText, /^\d{4}年\d{1,2}月\d{1,2}日 \d{2}:\d{2}:\d{2}（北京时间）$/);
  const pdfBuffer = Buffer.from(pdfPreview.payload.contentBase64, "base64");
  assert.equal(pdfBuffer.slice(0, 5).toString("ascii"), "%PDF-");
  const pdfJs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const parsedPdf = await pdfJs.getDocument({ data: new Uint8Array(pdfBuffer) }).promise;
  assert.ok(parsedPdf.numPages >= 1);
  const firstPageText = await (await parsedPdf.getPage(1)).getTextContent();
  const latinText = firstPageText.items.map((item) => item.str || "").join(" ").replace(/\s+/g, " ");
  assert.match(latinText, /Motivation Letter für Universität/);

  const matchingPdf = await requestJson("/api/mp/document/pdf", {
    token: userToken,
    body: {
      kind: "matching",
      language: "zh",
      title: "院校选校与匹配汇总报告",
      fileName: "matching-table.pdf",
      content: "院校匹配报告结构化导出",
      matchingData: {
        profile: {
          name: "测试学生",
          school: "测试大学",
          major: "机械工程",
          targetDegree: "硕士",
          targetField: "机械工程",
          gpa: "3.3/4.0",
          language: "IELTS 7.0",
        },
        summary: recommendation.payload.studentSummary,
        recommendations: recommendation.payload.recommendations.map((item) => ({
          rank: item.rank,
          university: item.university,
          schoolName: "",
          cityDisplay: item.city,
          tags: ["TU9", "工科"],
          program: item.program,
          degree: item.degree,
          projectOverview: ["项目方向与学生目标专业相关。", ...(item.detail?.fitHighlights || [])]
            .filter(Boolean)
            .map((value) => `- ${value}`)
            .join("\n"),
          programRequirements: [
            ...(item.detail?.requirementHighlights || []),
            "请核对授课语言、申请时间和课程模块要求。",
          ]
            .map((value) => `- ${value}`)
            .join("\n"),
          courseEvaluation: item.reason,
          matchPercent: item.matchPercent,
          matchLevel: item.matchLevel,
          evidenceScore: item.qualityAudit?.evidenceScore,
          improvementSuggestions: (item.detail?.riskHighlights || []).map((value) => `- ${value}`).join("\n"),
        })),
      },
    },
  });
  assert.equal(matchingPdf.response.status, 200);
  assert.equal(matchingPdf.payload.layout, "landscape-table-embedded-font-v2");
  const matchingPdfBuffer = Buffer.from(matchingPdf.payload.contentBase64, "base64");
  const parsedMatchingPdf = await pdfJs.getDocument({ data: new Uint8Array(matchingPdfBuffer) }).promise;
  assert.ok(parsedMatchingPdf.numPages >= 1);
  const matchingFirstPage = await parsedMatchingPdf.getPage(1);
  const matchingViewport = matchingFirstPage.getViewport({ scale: 1 });
  assert.ok(matchingViewport.width > matchingViewport.height);
  const matchingPageText = await matchingFirstPage.getTextContent();
  const matchingPageString = matchingPageText.items.map((item) => item.str || "").join(" ");
  for (const {university} of recommendation.payload.recommendations) {
    assert.ok(matchingPageString.replace(/\s/g,"").includes(university.replace(/\s/g,"")), university);
  }
  assert.match(matchingPageString, /规则匹配/);
  assert.doesNotMatch(matchingPageString, /https?:\/\//i);
  assert.doesNotMatch(matchingPageString, /#{2,}/);

  const wordDocument = await requestJson("/api/mp/document/word", {
    token: userToken,
    body: {
      kind: "draft",
      toolKey: "motivation",
      language: "zh",
      title: "留德小栈德国高校申请动机信",
      fileName: "test-motivation.docx",
      content: "动机信中文初稿\n生成时间：2026年7月27日 10:20:30\n说明：本内容由 AI 辅助整理。\n\n个人与学习背景\n申请人：测试学生\n".repeat(12),
    },
  });
  assert.equal(wordDocument.response.status, 200);
  assert.equal(wordDocument.payload.preview, false);
  assert.equal(wordDocument.payload.language, "zh");
  assert.equal(wordDocument.payload.templateVersion, "liude-doc-template-20260731-embedded-font-v2");
  assert.match(wordDocument.payload.fileName, /\.docx$/);
  const wordBuffer = Buffer.from(wordDocument.payload.contentBase64, "base64");
  assert.equal(wordBuffer.slice(0, 2).toString("ascii"), "PK");
  assert.ok(wordBuffer.length > 5000);

  const germanDraftForm = {
    name: "测试学生",
    latinName: "TEST Applicant",
    email: "test@example.com",
    phone: "+86 138 0000 0000",
    currentCity: "杭州",
    schoolMajor: "北京建筑大学，工程造价，2020-2024，均分 86",
    applicationLevel: "硕士",
    targetProgram: "达姆施塔特工业大学，建筑与房地产管理",
    schoolRequirements: "待核对官网要求",
    germanyOrigin: "希望学习德国工程管理和数字建造",
    germanyMajorUnderstanding: "德国重视工程实践、科研和产业合作",
    germanEducationUnderstanding: "课程结构清晰，强调实践",
    interestedDirections: "BIM、工程造价、韧性城市和数据分析",
    relevantCourses: "工程经济学、工程管理、统计学、BIM",
    projectsInternships: "海绵城市韧性研究，使用 ANP、熵权和云模型；BIM 工程量计算实习",
    careerPlan: "毕业后从事数字建造和项目成本管理",
  };
  const germanDraft = await requestJson("/api/mp/material-draft", {
    token: userToken,
    body: {
      toolKey: "motivation",
      language: "de",
      form: germanDraftForm,
      documentTranslationConsent: true,
    },
  });
  assert.equal(germanDraft.response.status, 200);
  assert.equal(germanDraft.payload.foreignLanguageReady, true);
  assert.equal(germanDraft.payload.source, "openai-factual-translation-v1");
  assert.doesNotMatch(germanDraft.payload.draft, /[\u3400-\u9fff]/u);
  assert.match(germanDraft.payload.draft, /MOTIVATIONSSCHREIBEN/);
  assert.equal(germanDraft.payload.translationComplete, true);
  assert.equal(germanDraft.payload.untranslatedFields.length, 0);
  assert.doesNotMatch(germanDraft.payload.draft, /Originalangaben/);

  const germanPdf = await requestJson("/api/mp/document/pdf", {
    token: userToken,
    body: {
      kind: "draft",
      toolKey: "motivation",
      language: "de",
      title: "Motivationsschreiben",
      fileName: "motivationsschreiben-de.pdf",
      content: "这是旧版混合语言内容，后端必须忽略并使用结构化表单重新生成。",
      form: germanDraftForm,
      documentTranslationConsent: true,
    },
  });
  assert.equal(germanPdf.response.status, 200);
  assert.equal(germanPdf.payload.language, "de");
  assert.equal(germanPdf.payload.templateVersion, "liude-doc-template-20260731-embedded-font-v2");
  assert.equal(germanPdf.payload.generationSource, "openai-factual-translation-v1");
  assert.equal(germanPdf.payload.pdfFontEmbedded, true);
  assert.match(germanPdf.payload.generatedAtText, /^\d{2}\.\d{2}\.\d{4}.*\d{2}:\d{2}:\d{2} \(China Standard Time\)$/);
  const germanPdfBuffer = Buffer.from(germanPdf.payload.contentBase64, "base64");
  assert.equal(germanPdfBuffer.slice(0, 5).toString("ascii"), "%PDF-");
  const parsedGermanPdf = await pdfJs.getDocument({ data: new Uint8Array(germanPdfBuffer) }).promise;
  const germanPageText = await (await parsedGermanPdf.getPage(1)).getTextContent();
  const germanPageString = germanPageText.items.map((item) => item.str || "").join(" ");
  assert.match(germanPageString, /Motivationsschreiben/);
  assert.equal((germanPageString.match(/Motivationsschreiben/gi) || []).length, 1);
  assert.doesNotMatch(germanPageString, /[\u3400-\u9fff]/u);
  assert.match(germanPageString, /Sehr geehrte Damen und Herren/);
  assert.match(germanPdfBuffer.toString("latin1"), /\/FontFile[23]\b/);

  const englishCvWord = await requestJson("/api/mp/document/word", {
    token: userToken,
    body: {
      kind: "draft",
      toolKey: "cv",
      language: "en",
      title: "Curriculum Vitae",
      fileName: "cv-en.docx",
      documentTranslationConsent: true,
      content: "Curriculum Vitae\n\nPERSONAL DETAILS\nTest Applicant\n\nEDUCATION\nBachelor of Engineering\n\nPRACTICAL EXPERIENCE\nEngineering internship\n\nLANGUAGE SKILLS\nEnglish C1\nGerman B2",
      form: {
        name: "测试学生",
        latinName: "TEST Applicant",
        email: "test@example.com",
        phone: "+86 138 0000 0000",
        currentCity: "杭州",
        citizenship: "中国",
        birthInfo: "2002-03-18，杭州",
        education: "北京建筑大学，工程造价，2020-2024，均分 86，工程经济学，BIM",
        tests: "IELTS 7.0，德语计划考试",
        professionalExperience: "工程造价实习，BIM 工程量计算",
        researchProjects: "海绵城市韧性项目，使用 ANP、熵权和云模型",
        skills: "Excel、AutoCAD、Revit、BIM",
      },
    },
  });
  assert.equal(englishCvWord.response.status, 200);
  assert.equal(englishCvWord.payload.language, "en");
  assert.equal(englishCvWord.payload.templateVersion, "liude-doc-template-20260731-embedded-font-v2");
  assert.equal(englishCvWord.payload.generationSource, "openai-factual-translation-v1");
  const englishCvBuffer = Buffer.from(englishCvWord.payload.contentBase64, "base64");
  assert.equal(englishCvBuffer.slice(0, 2).toString("ascii"), "PK");
  assert.ok(englishCvBuffer.length > 5000);

  const deleteUpload = await requestJson("/api/mp/material/delete", {
    token: userToken,
    body: { id: uploadId },
  });
  assert.equal(deleteUpload.response.status, 200);
  const uploadsAfterDelete = await requestJson("/api/mp/materials", { token: userToken });
  assert.equal(uploadsAfterDelete.payload.count, 0);
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(testDataDir, { recursive: true, force: true });
});
