const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");
const docx = require("docx");
const PDFDocument = require("pdfkit");
const localEngine = require("./local-engine");
const coursePolicy = require("./course-policy");
const { createServiceOrders,reviewSource,PURCHASE_NOTICE_VERSION } = require('./service-orders');
const { dossierIndex,studentDossier } = require('./student-dossiers');
const { createReviewReminders } = require('./review-reminders');
const {createReviewedFiles,MAX_REVIEW_PDF_BYTES}=require('./reviewed-file');
const { createAlipayWeb } = require('./alipay-web');
const documentTranslator = require("./document-translation").createDocumentTranslator();
const offlineDocumentTranslator = require("./offline-document-translation").createOfflineTranslator();
const OFFLINE_MODEL_DIR = process.env.MP_OFFLINE_MODEL_DIR || path.join(__dirname, ".offline-models");
const OFFLINE_DOCUMENT_TRANSLATION = process.env.MP_DOCUMENT_TRANSLATION_MODE === "offline" || fs.existsSync(path.join(OFFLINE_MODEL_DIR, "zh-en"));
const offlineDraftJobs = new Map();
let offlineDraftQueue = Promise.resolve();
function generateDocumentDraft(body, owner) {
  return OFFLINE_DOCUMENT_TRANSLATION
    ? offlineDocumentTranslator.generate({ ...body, translationProvider: "offline" }, owner)
    : documentTranslator.generate(body, owner);
}
const { createPaymentService } = require("./payment");
const { createCosStorage } = require("./cos-storage");
const { createReleaseRoutes } = require("./release-routes");
const wecomDelivery = require("./wecom-delivery");
const { letterPreview, cvPreview, cvTimelineError } = require("./miniprogram/utils/document-offer");
function verifyCvTimeline(body) {
  if (body?.toolKey !== "cv" || (body.cvTimelinePolicy !== 1 && process.env.MP_CV_TIMELINE_REQUIRED !== "true")) return;
  const error = cvTimelineError(body.form || {});
  if (error) throw Object.assign(new Error(error), {statusCode:400});
}
const catalogRoutes = require("./catalog-api").createCatalogRoutes({
  getPrograms: () => localEngine.getPublicCatalog(),
  getSchools: () => require("./miniprogram/utils/schools").getSchools(),
  authorize: require("./catalog-api").createCatalogAuthorization({ isAdmin: req => Boolean(getSession(req) && isAdminSession(getSession(req))) }),
  sendJson
});

const PORT = Number(process.env.PORT || 3108);
const WECHAT_APPID = process.env.WECHAT_APPID || "";
const WECHAT_SECRET = process.env.WECHAT_SECRET || "";
const MP_ALLOWED_OPENIDS = splitCsv(process.env.MP_ALLOWED_OPENIDS || "");
const MP_DEV_OPENID = process.env.MP_DEV_OPENID || "dev-openid";
const MP_ALLOW_DEV_LOGIN = process.env.MP_ALLOW_DEV_LOGIN === "true";
const MP_OPEN_LOGIN = process.env.MP_OPEN_LOGIN === "true";
const MP_LOG_DENIED_OPENID = process.env.MP_LOG_DENIED_OPENID === "true";
const MP_LOG_LOGIN_OPENID = process.env.MP_LOG_LOGIN_OPENID === "true";
// Always support the new free tier, even when the host has a legacy allowlist.
const MP_FREE_RECOMMENDATION_COUNTS = [1, 2];
const MP_BOOKING_NOTIFY_ENABLED = process.env.MP_BOOKING_NOTIFY_ENABLED === "true";
const MP_BOOKING_TEMPLATE_ID = process.env.MP_BOOKING_TEMPLATE_ID || "";
const MP_BOOKING_TEMPLATE_FIELDS = parseJsonEnv("MP_BOOKING_TEMPLATE_FIELDS_JSON", {});
const MP_BOOKING_MINIPROGRAM_STATE = process.env.MP_BOOKING_MINIPROGRAM_STATE || "formal";
const MP_BOOKING_SUBSCRIPTION_MODE =
  String(process.env.MP_BOOKING_SUBSCRIPTION_MODE || "one-time").trim().toLowerCase() === "long-term"
    ? "long-term"
    : "one-time";
const MP_TEACHER_OPENIDS = parseJsonEnv("MP_TEACHER_OPENIDS_JSON", {});
const MP_OWNER_OPENIDS = parseJsonEnv("MP_OWNER_OPENIDS_JSON", []);
const MP_ADMIN_OPENIDS = parseJsonEnv("MP_ADMIN_OPENIDS_JSON", []);
const MP_ADMIN_WEB_TOKEN = String(process.env.MP_ADMIN_WEB_TOKEN || "").trim();
const MP_DOCUMENT_DOWNLOAD_FREE = process.env.MP_DOCUMENT_DOWNLOAD_FREE !== "false";
const MP_BOOKING_WEBHOOK_URL = process.env.MP_BOOKING_WEBHOOK_URL || "";
const MP_BOOKING_TEACHER_WEBHOOKS = parseJsonEnv("MP_BOOKING_TEACHER_WEBHOOKS_JSON", {});
const MP_CUSTOMER_MESSAGE_WEBHOOK_URL = process.env.MP_CUSTOMER_MESSAGE_WEBHOOK_URL || "";
const MP_DATA_DIR = process.env.MP_DATA_DIR || path.join(__dirname, "data");
const ENTITLEMENTS_FILE = process.env.MP_ENTITLEMENTS_FILE || path.join(MP_DATA_DIR, "entitlements.json");
const MP_BOOKINGS_FILE = process.env.MP_BOOKINGS_FILE || path.join(MP_DATA_DIR, "bookings.jsonl");
const MP_COURSES_FILE = process.env.MP_COURSES_FILE || path.join(MP_DATA_DIR, "courses.jsonl");
const MP_UPLOADS_FILE = process.env.MP_UPLOADS_FILE || path.join(MP_DATA_DIR, "uploads.jsonl");
const MP_PROFILES_FILE = process.env.MP_PROFILES_FILE || path.join(MP_DATA_DIR, "profiles.jsonl");
const MP_REGISTERED_USERS_FILE = path.join(MP_DATA_DIR, "registered-users.jsonl");
const MP_USAGE_FILE = process.env.MP_USAGE_FILE || path.join(MP_DATA_DIR, "usage.jsonl");
const MP_MESSAGES_FILE = process.env.MP_MESSAGES_FILE || path.join(MP_DATA_DIR, "messages.jsonl");
const MP_POSTS_FILE = path.join(MP_DATA_DIR, "posts.jsonl");
const MP_STUDENT_UPLOAD_DIR = process.env.MP_STUDENT_UPLOAD_DIR || path.join(MP_DATA_DIR, "student-uploads");
const MP_COURSE_VIDEO_DIR = process.env.MP_COURSE_VIDEO_DIR || path.join(MP_DATA_DIR, "course-videos");
const cosStorage = createCosStorage(process.env);
const MP_COS_METADATA_SYNC_INTERVAL_MS = Math.max(
  15 * 1000,
  Math.min(Number(process.env.MP_COS_METADATA_SYNC_INTERVAL_MS || 60 * 1000), 10 * 60 * 1000)
);
const BUNDLED_COURSE_VIDEO_DIR = path.join(__dirname, "assets", "course-videos");
const BUNDLED_GERMAN_COURSE_VIDEO_FILE = "german-course.mp4";
const MP_MAX_STORED_FILE_BYTES = Number(process.env.MP_MAX_STORED_FILE_BYTES || 12 * 1024 * 1024);
const MP_MAX_COURSE_VIDEO_BYTES = Number(process.env.MP_MAX_COURSE_VIDEO_BYTES || 2 * 1024 * 1024 * 1024);
const MP_COURSE_VIDEO_CHUNK_BYTES = Math.max(
  512 * 1024,
  Math.min(Number(process.env.MP_COURSE_VIDEO_CHUNK_BYTES || 4 * 1024 * 1024), 8 * 1024 * 1024)
);
const MP_COURSE_VIDEO_UPLOAD_TTL_MS = Math.max(
  10 * 60 * 1000,
  Math.min(Number(process.env.MP_COURSE_VIDEO_UPLOAD_TTL_MS || 6 * 60 * 60 * 1000), 24 * 60 * 60 * 1000)
);
const MP_MEDIA_URL_TTL_SECONDS = Math.max(300, Math.min(Number(process.env.MP_MEDIA_URL_TTL_SECONDS || 3600), 86400));
const MP_MEDIA_SIGNING_SECRET =
  process.env.MP_MEDIA_SIGNING_SECRET ||
  (WECHAT_SECRET
    ? crypto.createHash("sha256").update(`${WECHAT_APPID}:${WECHAT_SECRET}:liude-course-media`).digest("hex")
    : crypto.randomBytes(32).toString("hex"));
const MP_SESSION_TTL_SECONDS = (() => {
  const defaultTtl = 30 * 24 * 60 * 60;
  const configuredTtl = Number(process.env.MP_SESSION_TTL_SECONDS || defaultTtl);
  if (!Number.isFinite(configuredTtl)) return defaultTtl;
  return Math.max(3600, Math.min(Math.floor(configuredTtl), 180 * 24 * 60 * 60));
})();
const MP_SESSION_SECRET = process.env.MP_SESSION_SECRET || MP_MEDIA_SIGNING_SECRET;
const MP_SESSION_KEY = crypto
  .createHash("sha256")
  .update(`liude-miniprogram-session-v1:${MP_SESSION_SECRET}`)
  .digest();
const MP_SESSION_AAD = Buffer.from("liude-miniprogram-session-v1", "utf8");
const DEFAULT_BOOKING_TIMES = [
  "09:00",
  "10:00",
  "11:00",
  "12:00",
  "13:00",
  "14:00",
  "15:00",
  "16:00",
  "17:00",
  "18:00",
  "19:00",
  "20:00",
  "21:00",
];
const MP_BOOKING_TIMES = normalizeTimeList(
  splitCsv(process.env.MP_BOOKING_TIMES || DEFAULT_BOOKING_TIMES.join(","))
);
const LU_ADVISOR_KEY = "a2";
const MP_BOOKING_TIMEZONE_OFFSET_MINUTES = Number(process.env.MP_BOOKING_TIMEZONE_OFFSET_MINUTES || 8 * 60);
const MAX_REQUEST_BYTES = Number(process.env.MAX_REQUEST_BYTES || 40 * 1024 * 1024);
const ADMIN_WEB_DIR = path.join(__dirname, "admin-web");
const DOCUMENT_LOGO_PATH = path.join(__dirname, "assets", "document-logo.jpg");
// A static 400-weight instance avoids PDFKit embedding the variable font's Thin default.
const DOCUMENT_PDF_FONT_PATH = path.join(__dirname, "assets", "NotoSansSC-Regular.ttf");
const DOCUMENT_TIMEZONE = "Asia/Shanghai";
const DOCUMENT_TEMPLATE_VERSION = "liude-doc-template-20260731-embedded-font-v2";
const MATCHING_PDF_LAYOUT_VERSION = "landscape-table-embedded-font-v2";

const sessions = new Map();
const courseVideoUploads = new Map();
const cosMetadataBackupTimers = new Map();
let wechatAccessToken = { value: "", expiresAt: 0 };
const paymentService = createPaymentService({
  appid: WECHAT_APPID,
  dataDir: MP_DATA_DIR,
  env: process.env,
  persistentStorageConfigured:process.env.MP_SERVICE_PAYMENT_PROVIDER==='wechat'?paymentDiskReady:persistentStorageConfigured,
});
let orderMigration='inactive';
const freezeOrders=process.env.RENDER==='true'&&process.env.MP_ORDER_STORAGE!=='cos-v1';
const orderOptions = {
  file:path.join(MP_DATA_DIR,'service-orders.jsonl'),
  read:readServiceOrderRecords,
  write:writeServiceOrderRecords,
  enabled:()=>wxServices.selected()?wxServices.ready():alipayWeb.configuration().miniReady,
  async seed(){
    if(process.env.RENDER==='true')throw Error('Missing encrypted journal; restore required');
    const key=cosMetadataKey(orderOptions.file);
    if(!(await cosStorage.head(key)).exists){
      if(process.env.MP_ORDER_ALLOW_EMPTY_SEED!=='true')throw Error('Missing order backup');
      return [];
    }
    return (await cosStorage.getBuffer(key)).toString('utf8').split(/\r?\n/).filter(Boolean).map(s=>JSON.parse(s));
  },
  async verifySeed(rows){
    if(JSON.stringify(rows)!==JSON.stringify(await orderOptions.seed()))throw Error('Source changed');
    orderMigration='verified';
    console.log('COS order migration verified: '+rows.length+' records');
  },
};
const journal=process.env.MP_ORDER_STORAGE==='cos-v1'?require('./cos-order-journal').createJournal({
  cos:cosStorage,secret:process.env.MP_ORDER_ENCRYPTION_KEY,options:orderOptions
}):null;
const serviceOrders=journal?journal.orders:createServiceOrders(orderOptions);
const alipayWeb = createAlipayWeb({orders:serviceOrders,readBuffer,durable:externalPersistentDataDirConfigured});
const paymentGroupEnv={...process.env,MP_DOCUMENT_GROUP_WEBHOOK_URL:afterSalesTarget()};
const reviewReminders=createReviewReminders({orders:serviceOrders,env:paymentGroupEnv,summaryOnly:true});
let lastPaymentProbe=0;
const pennyApi=require('./admin-penny');
const penny=journal&&pennyApi.createPenny({cos:cosStorage,payment:paymentService,appid:WECHAT_APPID,ownerOf:createUserStorageKey});
async function queuePaidDraft(order){
  if(!OFFLINE_DOCUMENT_TRANSLATION||!reviewSource(order)||reviewSource(order).full)return;
  try{
    const {source,jobId,owner}=await serviceOrders.startReviewDraft(order.id);
    offlineDraftQueue=offlineDraftQueue.then(async()=>{
      const r=await offlineDocumentTranslator.generate({toolKey:source.tool,language:source.language,form:source.form,translationProvider:'offline',documentTranslationConsent:true},owner);
      await serviceOrders.finishReviewDraft(order.id,jobId,r.translationComplete&&r.foreignLanguageReady?r.draft:null);
    }).catch(async()=>{try{await serviceOrders.finishReviewDraft(order.id,jobId,null);}catch{}});
  }catch{console.warn('Paid draft requires staff review');}
}
const wxServices=require('./wechat-services').createWechatServices({orders:serviceOrders,payment:paymentService,appid:WECHAT_APPID,ownerOf:createUserStorageKey,durable:paymentDiskReady,onPaid:queuePaidDraft});
function paidRecommendation(session){
  if(session?.mode!=='user'||isStaffMiniSession(session))return null;
  return serviceOrders.list(getSessionStorageKey(session)).find(o=>!o.testMode&&o.status==='PAID'&&o.productId==='recommendation_10'&&o.paymentId?.startsWith('wx:'));
}
const testReviewReminders=createReviewReminders({orders:serviceOrders,testMode:true,env:paymentGroupEnv});
const refundEnv={...process.env,MP_AFTER_SALES_WEBHOOK_URL:afterSalesTarget()};
const refunds=require('./refunds').createRefunds({orders:serviceOrders,wx:wxServices,virtualRefund:o=>xpayOrders.refund(o),cos:cosStorage,env:refundEnv});
const testRecommendationInFlight=new Set();
const reviewedFiles=createReviewedFiles({directory:path.join(MP_DATA_DIR,'reviewed-files'),persistent:externalPersistentDataDirConfigured,cos:cosStorage});

function splitCsv(value) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseIntegerList(value) {
  return splitCsv(value)
    .map((item) => Number(item))
    .filter((item) => Number.isInteger(item) && item > 0);
}

function parseJsonEnv(name, fallback) {
  const raw = String(process.env[name] || "").trim().replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  if (!raw) return fallback;

  const tryParse = (value) => {
    try {
      return { value: trimJsonStrings(JSON.parse(value)) };
    } catch (error) {
      return { error };
    }
  };

  const rawCandidates = [raw];
  if (
    raw.length > 2 &&
    ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) &&
    raw.includes(":")
  ) {
    rawCandidates.push(raw.slice(1, -1).trim());
  }

  let parsed = { error: new Error("empty env JSON") };
  for (const candidate of rawCandidates) {
    parsed = tryParse(candidate);
    if (!parsed.error) return parsed.value;
  }

  if (!Array.isArray(fallback) && fallback && typeof fallback === "object") {
    for (const candidate of rawCandidates) {
      if (!candidate.startsWith("{") && candidate.includes(":")) {
        const wrapped = tryParse(`{${candidate}}`);
        if (!wrapped.error) {
          console.warn(`${name} 缺少外层大括号，已自动兼容解析。建议在 Render 中改成标准 JSON。`);
          return wrapped.value;
        }
      }
    }
  }

  if (Array.isArray(fallback) && !raw.startsWith("[") && !raw.startsWith("{")) {
    const csvValues = splitCsv(raw.replace(/^"|"$/g, ""));
    if (csvValues.length) {
      console.warn(`${name} 不是 JSON 数组，已按逗号分隔列表兼容解析。建议在 Render 中改成标准 JSON 数组。`);
      return csvValues;
    }
  }

  console.warn(`${name} 解析失败:`, parsed.error.message);
  return fallback;
}

function trimJsonStrings(value) {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.map(trimJsonStrings);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key.trim(), trimJsonStrings(item)]));
  }
  return value;
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function parseBookingTimeToMinutes(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || "").trim());
  if (!match) return -1;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return -1;
  }
  return hour * 60 + minute;
}

function normalizeTimeList(values) {
  const seen = new Set();
  return (values || [])
    .map((value) => {
      const minutes = parseBookingTimeToMinutes(value);
      if (minutes < 0) return "";
      return `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
    })
    .filter((value) => {
      if (!value || seen.has(value)) return false;
      seen.add(value);
      return true;
    })
    .sort((a, b) => parseBookingTimeToMinutes(a) - parseBookingTimeToMinutes(b));
}

function getBookingLocalNow(date = new Date()) {
  return new Date(date.getTime() + MP_BOOKING_TIMEZONE_OFFSET_MINUTES * 60 * 1000);
}

function getBookingDateKey(date = new Date()) {
  const local = getBookingLocalNow(date);
  return `${local.getUTCFullYear()}-${pad2(local.getUTCMonth() + 1)}-${pad2(local.getUTCDate())}`;
}

function getBookingCurrentMinutes(date = new Date()) {
  const local = getBookingLocalNow(date);
  return local.getUTCHours() * 60 + local.getUTCMinutes();
}

function isAdvisorBookingDateAllowed(advisorKey, date) {
  if (advisorKey !== LU_ADVISOR_KEY) return true;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ""));
  if (!match) return false;
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return !Number.isNaN(parsed.getTime()) && parsed.getUTCDay() === 0;
}

function getAdvisorAvailabilityMessage(advisorKey, date) {
  if (advisorKey === LU_ADVISOR_KEY && !isAdvisorBookingDateAllowed(advisorKey, date)) {
    return "陆老师仅周日开放预约，请选择周日；具体沟通安排以老师微信确认为准。";
  }
  if (advisorKey === LU_ADVISOR_KEY) {
    return "陆老师仅周日开放预约，具体沟通安排以老师微信确认为准。";
  }
  return "";
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (Buffer.byteLength(raw, "utf8") > MAX_REQUEST_BYTES) {
        reject(new Error("Payload too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(raw));
    req.on("error", reject);
  });
}

function readBuffer(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        settled = true;
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!settled) resolve(Buffer.concat(chunks, size));
    });
    req.on("error", (error) => {
      if (!settled) reject(error);
    });
  });
}

function paymentDiskReady(){
  if(journal)return journal.ready();
  if(!externalPersistentDataDirConfigured())return false;
  if(process.env.RENDER!=='true')return true;
  try{
    const dir=fs.realpathSync(MP_DATA_DIR);
    fs.accessSync(dir,fs.constants.W_OK);
    return fs.readFileSync('/proc/self/mountinfo','utf8').split('\n').some(line=>{
      const mount=line.split(' ')[4];
      return mount&&mount!=='/'&&(dir===mount||dir.startsWith(mount+'/'))&&!/ - (tmpfs|overlay|ramfs) /.test(line);
    });
  }catch{return false;}
}
function externalPersistentDataDirConfigured() {
  return path.resolve(MP_DATA_DIR) !== path.resolve(path.join(__dirname, "data"));
}

function persistentStorageConfigured() {
  return externalPersistentDataDirConfigured() || cosStorage.active;
}

function metadataFilePaths() {
  return Array.from(
    new Set([
      ENTITLEMENTS_FILE,
      MP_BOOKINGS_FILE,
      MP_COURSES_FILE,
      MP_UPLOADS_FILE,
      MP_PROFILES_FILE,
      MP_REGISTERED_USERS_FILE,
      journal||freezeOrders?null:serviceOrders.file,
      MP_USAGE_FILE,
      MP_MESSAGES_FILE,
      MP_POSTS_FILE,
      paymentService?.ordersFile,
    ].filter(Boolean))
  );
}

function cosMetadataKey(filePath) {
  const dataRoot = path.resolve(MP_DATA_DIR);
  const resolved = path.resolve(filePath);
  if (!(resolved === dataRoot || resolved.startsWith(`${dataRoot}${path.sep}`))) return "";
  const relative = path.relative(dataRoot, resolved).replace(/\\/g, "/");
  if (!relative || relative.split("/").includes("..") || !/\.(?:json|jsonl)$/i.test(relative)) return "";
  return `system-backups/current/${relative}`;
}

function scheduleCosMetadataBackup(filePath, delayMs = 350) {
  if (!cosStorage.active) return;
  const key = cosMetadataKey(filePath);
  if (!key) return;
  const previous = cosMetadataBackupTimers.get(filePath);
  if (previous) clearTimeout(previous);
  const timer = setTimeout(async () => {
    cosMetadataBackupTimers.delete(filePath);
    try {
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return;
      await cosStorage.putFile(key, filePath, /\.jsonl$/i.test(filePath) ? "application/x-ndjson" : "application/json");
    } catch (error) {
      console.warn(`COS 元数据备份失败 (${path.basename(filePath)}):`, error.message);
    }
  }, delayMs);
  if (typeof timer.unref === "function") timer.unref();
  cosMetadataBackupTimers.set(filePath, timer);
}

async function initializeCosPersistence() {
  if (!cosStorage.enabled) return;
  if (!cosStorage.configured) {
    console.warn("MP_COS_ENABLED=true，但腾讯云 COS 环境变量不完整；继续使用本地存储。");
    return;
  }
  for (const filePath of metadataFilePaths()) {
    const key = cosMetadataKey(filePath);
    if (!key) continue;
    try {
      const remote = await cosStorage.head(key);
      if (remote.exists) {
        await cosStorage.restoreFile(key, filePath);
      } else if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        await cosStorage.putFile(key, filePath, /\.jsonl$/i.test(filePath) ? "application/x-ndjson" : "application/json");
      }
    } catch (error) {
      console.warn(`COS 元数据初始化失败 (${path.basename(filePath)}):`, error.message);
    }
  }
  const interval = setInterval(() => {
    metadataFilePaths().forEach((filePath) => scheduleCosMetadataBackup(filePath, 0));
  }, MP_COS_METADATA_SYNC_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();
  console.log(`Tencent COS persistence enabled: ${cosStorage.bucket} (${cosStorage.region})`);
}

function getPaymentConfiguration() {
  return paymentService.getConfiguration();
}

function isJsonParseError(error) {
  return error instanceof SyntaxError && /JSON/i.test(error.message || "");
}

function sendBadJson(res) {
  sendJson(res, 400, { error: "请求格式不是合法 JSON，请重新提交。" });
}

function getBearerToken(req) {
  const header = req.headers.authorization || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1] : "";
}

function createSession(session) {
  if (!session.studentPreview) registerCourseStudent(session);
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    version: 1,
    mode: String(session.mode || "user"),
    openid: String(session.openid || ""),
    unionid: String(session.unionid || ""),
    studentPreview: session.studentPreview === true,
    issuedAt: now,
    expiresAt: now + MP_SESSION_TTL_SECONDS,
  };
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", MP_SESSION_KEY, iv);
  cipher.setAAD(MP_SESSION_AAD);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["mps1", iv.toString("base64url"), encrypted.toString("base64url"), tag.toString("base64url")].join(".");
}

function decodeSessionToken(token) {
  if (!token || token.length > 4096) return null;
  const parts = String(token).split(".");
  if (parts.length !== 4 || parts[0] !== "mps1") return null;
  try {
    const iv = Buffer.from(parts[1], "base64url");
    const encrypted = Buffer.from(parts[2], "base64url");
    const tag = Buffer.from(parts[3], "base64url");
    if (iv.length !== 12 || !encrypted.length || tag.length !== 16) return null;
    const decipher = crypto.createDecipheriv("aes-256-gcm", MP_SESSION_KEY, iv);
    decipher.setAAD(MP_SESSION_AAD);
    decipher.setAuthTag(tag);
    const payload = JSON.parse(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8"));
    const now = Math.floor(Date.now() / 1000);
    if (
      payload?.version !== 1 ||
      !["user", "demo"].includes(payload.mode) ||
      !payload.openid ||
      String(payload.openid).length > 256 ||
      !Number.isInteger(payload.issuedAt) ||
      !Number.isInteger(payload.expiresAt) ||
      payload.issuedAt > now + 300 ||
      payload.expiresAt <= now ||
      payload.expiresAt - payload.issuedAt > 180 * 24 * 60 * 60 ||
      (payload.mode === "demo" && !MP_ALLOW_DEV_LOGIN)
    ) {
      return null;
    }
    return {
      mode: payload.mode,
      studentPreview: payload.studentPreview === true,
      openid: String(payload.openid),
      unionid: String(payload.unionid || ""),
      entitlements:
        payload.mode === "demo"
          ? { recommendationCount: true, materialAssistant: true }
          : getUserEntitlements(String(payload.openid)),
      createdAt: payload.issuedAt * 1000,
      expiresAt: payload.expiresAt * 1000,
    };
  } catch (error) {
    return null;
  }
}

function getSession(req) {
  const token = getBearerToken(req);
  if (!token) return null;
  if (MP_ADMIN_WEB_TOKEN && token.length === MP_ADMIN_WEB_TOKEN.length) {
    const provided = Buffer.from(token, "utf8");
    const expected = Buffer.from(MP_ADMIN_WEB_TOKEN, "utf8");
    if (crypto.timingSafeEqual(provided, expected)) {
      return {
        mode: "admin-web",
        openid: `admin-web-${crypto.createHash("sha256").update(MP_ADMIN_WEB_TOKEN).digest("hex").slice(0, 12)}`,
        adminWeb: true,
        entitlements: { recommendationCount: true, materialAssistant: true },
      };
    }
  }
  return sessions.get(token) || decodeSessionToken(token);
}

function requireSession(req, res) {
  const session = getSession(req);
  if (!session) {
    sendJson(res, 401, { error: "请先登录小程序。" });
    return null;
  }
  registerCourseStudent(session);
  return session;
}

// Persist only the account identifier, not credentials or raw OpenID. Existing
// signed sessions are enrolled on their next authenticated request as well.
function registerCourseStudent(session) {
  if (session.mode !== "user" || !session.openid) return;
  const storageKey = getSessionStorageKey(session);
  if (readJsonlFile(MP_REGISTERED_USERS_FILE).some(row => row.storageKey === storageKey)) return;
  appendJsonlRecord(MP_REGISTERED_USERS_FILE, {storageKey, registeredAt:new Date().toISOString()});
}

function readEntitlements() {
  let fileTable = {};
  if (fs.existsSync(ENTITLEMENTS_FILE)) {
    try {
      fileTable = JSON.parse(fs.readFileSync(ENTITLEMENTS_FILE, "utf8"));
    } catch (error) {
      console.warn("entitlements.json 读取失败:", error.message);
    }
  }

  let envTable = {};
  const fromEnv = process.env.MP_USER_ENTITLEMENTS_JSON;
  if (fromEnv) {
    try {
      envTable = JSON.parse(fromEnv);
    } catch (error) {
      console.warn("MP_USER_ENTITLEMENTS_JSON 解析失败:", error.message);
    }
  }
  const keys = new Set([...Object.keys(fileTable || {}), ...Object.keys(envTable || {})]);
  return Object.fromEntries(
    Array.from(keys).map((openid) => [openid, { ...(fileTable?.[openid] || {}), ...(envTable?.[openid] || {}) }])
  );
}

function getUserEntitlements(openid) {
  const table = readEntitlements();
  const explicit = table[openid] || {};
  return {
    recommendationCount: Boolean(explicit.recommendationCount),
    materialAssistant: Boolean(explicit.materialAssistant),
  };
}

function writeEntitlementsFile(table) {
  fs.mkdirSync(path.dirname(ENTITLEMENTS_FILE), { recursive: true });
  const temporary = `${ENTITLEMENTS_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(table || {}, null, 2)}\n`, "utf8");
  fs.renameSync(temporary, ENTITLEMENTS_FILE);
  scheduleCosMetadataBackup(ENTITLEMENTS_FILE);
}

function grantUserEntitlement(openid, feature) {
  if (!openid || !["materialAssistant", "recommendationCount"].includes(feature)) {
    throw new Error("支付权益类型无效。");
  }
  let fileTable = {};
  if (fs.existsSync(ENTITLEMENTS_FILE)) {
    try {
      fileTable = JSON.parse(fs.readFileSync(ENTITLEMENTS_FILE, "utf8"));
    } catch (error) {
      console.warn("写入权益前读取失败，将创建新的权益文件:", error.message);
    }
  }
  fileTable[openid] = { ...(fileTable[openid] || {}), [feature]: true, updatedAt: new Date().toISOString() };
  writeEntitlementsFile(fileTable);
  sessions.forEach((session) => {
    if (session?.openid === openid) session.entitlements = getUserEntitlements(openid);
  });
  return getUserEntitlements(openid);
}

function getEffectiveEntitlements(session) {
  if (session?.mode === "demo") return { recommendationCount: true, materialAssistant: true };
  return getUserEntitlements(session?.openid || "");
}

function maskOpenid(openid) {
  if (!openid) return "";
  if (openid.length <= 8) return `${openid.slice(0, 2)}***`;
  return `${openid.slice(0, 4)}***${openid.slice(-4)}`;
}

function createUserStorageKey(openid) {
  return crypto.createHash("sha256").update(String(openid || "")).digest("hex").slice(0, 16);
}

const FALLBACK_PROGRAMS = [
  { domains: ["industrial", "business", "engineering", "civil"], university: "TU Berlin", program: "Industrial Engineering and Management (Wirtschaftsingenieurwesen), M.Sc.", city: "Berlin" },
  { domains: ["industrial", "business", "engineering"], university: "Karlsruhe Institute of Technology", program: "Industrial Engineering and Management Master of Science", city: "Karlsruhe" },
  { domains: ["industrial", "business", "engineering", "civil"], university: "RWTH Aachen University", program: "Wirtschaftsingenieurwesen – Fachrichtung Bauingenieurwesen, M.Sc.", city: "Aachen" },
  { domains: ["industrial", "business", "engineering", "civil"], university: "TU Darmstadt", program: "Wirtschaftsingenieurwesen – technische Fachrichtung Bauingenieurwesen, M.Sc.", city: "Darmstadt" },
  { domains: ["industrial", "business", "engineering"], university: "University of Stuttgart", program: "Technologiemanagement", city: "Stuttgart" },
  { domains: ["industrial", "business", "engineering", "mechanical"], university: "Technical University of Munich", program: "Development, Production and Management in Mechanical Engineering", city: "Munich" },
  { domains: ["data", "cs", "ai"], university: "University of Stuttgart", program: "Artificial Intelligence and Data Science", city: "Stuttgart" },
  { domains: ["data", "cs", "ai"], university: "Technical University of Munich", program: "Data Engineering and Analytics", city: "Munich" },
  { domains: ["cs", "software"], university: "TU Berlin", program: "Computer Science (Informatik), M.Sc", city: "Berlin" },
  { domains: ["energy", "mechanical", "engineering"], university: "Technical University of Munich", program: "Energy and Process Engineering", city: "Munich" },
  { domains: ["energy", "environment", "engineering"], university: "FAU Erlangen-Nurnberg", program: "Clean Energy Processes (M.Sc.)", city: "Erlangen" },
  { domains: ["mechanical", "engineering"], university: "Technical University of Munich", program: "Development, Production and Management in Mechanical Engineering", city: "Munich" },
  { domains: ["mechanical", "engineering"], university: "University of Stuttgart", program: "Mechanical Engineering", city: "Stuttgart" },
  { domains: ["materials", "engineering"], university: "University of Stuttgart", program: "Materials Science (Materialwissenschaft)", city: "Stuttgart" },
  { domains: ["robotics", "automation", "engineering"], university: "University of Stuttgart", program: "Engineering Cybernetics", city: "Stuttgart" },
  { domains: ["electrical", "engineering"], university: "Karlsruhe Institute of Technology", program: "Electrical Engineering and Information Technology Master of Science", city: "Karlsruhe" },
  { domains: ["business", "management"], university: "University of Cologne", program: "Business Analytics & Econometrics, Master of Science (M.Sc.)", city: "Cologne" },
  { domains: ["business", "management"], university: "University of Mannheim", program: "Mannheim Master in Management", city: "Mannheim" },
  { domains: ["finance", "business"], university: "University of Mannheim", program: "Mannheim Master in Finance, Accounting and Taxation", city: "Mannheim" },
  { domains: ["law", "data"], university: "TU Dresden", program: "International Studies in Intellectual Property Law and Data Law (Master)", city: "Dresden" },
  { domains: ["design", "textile", "engineering"], university: "TU Dresden", program: "Textile and Clothing Technology related Master options", city: "Dresden" },
  { domains: ["environment", "sustainability"], university: "TU Berlin", program: "Ecology and Environmental Planning, M.Sc", city: "Berlin" },
  { domains: ["civil", "engineering"], university: "Technical University of Munich", program: "Civil Engineering", city: "Munich" },
  { domains: ["general"], university: "FAU Erlangen-Nurnberg", program: "Interdisciplinary Master options matching the submitted profile", city: "Erlangen" },
];

function normalizeMiniText(value) {
  return String(value || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function normalizeRecommendationCount(value) {
  const count = Number(value || 6);
  return [1, 2, 3, 6, 10].includes(count) ? count : 6;
}

function detectFallbackDomains(profile) {
  const corpus = normalizeMiniText(
    [
      profile.major,
      profile.targetField,
      profile.courses,
      profile.thesisTopic,
      profile.projects,
      profile.internships,
      profile.experience,
      profile.notes,
    ].join(" ")
  );
  const domains = [];
  const add = (domain, pattern) => {
    if (pattern.test(corpus) && !domains.includes(domain)) domains.push(domain);
  };

  add("industrial", /wirtschaftsingenieur|industrial engineering|engineering management|technology management|technologiemanagement|business administration and engineering|construction management|project management|经济工程|工业工程|工程管理|工程造价/);
  add("ai", /人工智能|机器学习|深度学习|\bai\b|artificial intelligence|machine learning/);
  add("data", /数据|统计|analytics|data|database|econometrics/);
  add("cs", /计算机|软件|算法|computer|software|informatik|programming/);
  add("robotics", /机器人|自动化|控制|robot|automation|control/);
  add("energy", /能源|动力|热能|内燃机|传热|发动机|energy|power|thermal|combustion|clean energy|process engineering/);
  add("mechanical", /机械|车辆|汽车|制造|动力|内燃机|传热|mechatronics|mechanical|automotive/);
  add("electrical", /电气|电子|通信|electrical|electronics|communication/);
  add("materials", /材料|materials?|material science|werkstoff/);
  add("business", /管理|商科|市场|business|management|marketing|supply chain/);
  add("finance", /金融|会计|财务|finance|accounting|taxation/);
  add("law", /法律|法学|知识产权|law|legal|regulatory|intellectual property/);
  add("design", /设计|服装|纺织|fashion|textile|clothing|garment/);
  add("environment", /环境|可持续|sustainability|environment|ecology/);
  add("civil", /土木|结构|civil|structural/);
  add("engineering", /工程|engineering/);

  return domains.length ? domains : ["general"];
}

function buildFallbackRecommendation(body, error) {
  const domains = detectFallbackDomains(body || {});
  const count = normalizeRecommendationCount(body?.recommendationCount);
  const target = body?.targetField || body?.major || "当前申请方向";
  const selected = [];

  for (const program of FALLBACK_PROGRAMS) {
    if (program.domains.some((domain) => domains.includes(domain)) && !selected.some((item) => item.university === program.university && item.program === program.program)) {
      selected.push(program);
    }
    if (selected.length >= count) break;
  }
  for (const program of FALLBACK_PROGRAMS) {
    if (selected.length >= count) break;
    if (!selected.some((item) => item.university === program.university && item.program === program.program)) selected.push(program);
  }

  return {
    studentSummary: `已根据当前已填写的部分资料和本地院校专业数据库，为“${target}”生成初步推荐。`,
    positioning: "当前资料完整度有限，推荐结果按保守策略排序；后续补充成绩、语言、课程和项目经历后可再次精排。",
    transcriptSummary: {
      filesRead: Array.isArray(body?.files) ? body.files.length : 0,
      methods: [],
      confidence: "低",
      extractedScoreText: body?.gpa || "待补充",
      extractedMajor: body?.major || "待补充",
      keywords: domains,
      summary: "已根据当前上传文件和已填写信息整理课程依据；资料较少时仍会继续给出初步推荐。",
      preview: "当前已根据专业、目标方向和本地院校专业数据库完成初步推荐。",
    },
    inputQuality: {
      level: "低",
      score: 30,
      warnings: ["当前资料较少，建议后续补充完整成绩单课程、语言成绩和目标方向。"],
      strengths: domains.includes("general") ? [] : ["已根据已填写文本识别到初步申请方向。"],
    },
    accuracyNotes: [
      "已根据当前信息和本地院校专业数据库完成初步推荐。",
      "由于学生资料尚不完整，匹配度做了保守处理，结果适合作为初筛清单。",
    ].filter(Boolean),
    recommendationQuality: {
      level: "基础专业库",
      notes: ["结果来自本地规则和院校专业候选库，正式递交前仍需顾问核对官网要求。"],
    },
    recommendationCount: selected.length,
    recommendations: selected.map((program, index) => ({
      rank: index + 1,
      university: program.university,
      program: program.program,
      degree: body?.targetDegree || "硕士",
      city: program.city,
      matchPercent: Math.max(58, 72 - index * 3),
      matchLevel: "初步匹配",
      evaluation: "可作为初筛候选",
      reason: `根据已填写的${target}方向和本地数据库信号，暂列为初步候选；资料补全后建议重新生成精确排序。`,
      detail: {
        matchReasonDetails: ["本地院校专业数据库", "资料完整度较低，匹配度已保守处理"],
        fitHighlights: ["方向存在初步相关性，可进入顾问复核。"],
        riskHighlights: ["需要补充课程、成绩和语言信息后再判断申请把握。"],
        requirementHighlights: ["正式申请前请核对官网 Zulassungsvoraussetzungen、语言要求和截止日期。"],
        sourceEvidence: [],
        facts: {
          duration: "",
          ects: "",
          languages: [],
          applicationPeriod: "",
          catalogCoverage: "基础候选",
          catalogCoverageScore: 45,
        },
      },
      qualityAudit: {
        status: "初步推荐，需人工复核",
        evidenceScore: 45,
        level: "基础",
      },
    })),
    nextSteps: ["补充成绩单课程或匹配度调查表后再次生成。", "由顾问核对候选项目官网要求。"],
    source: "mini-program-local-fallback",
    aiReview: {
      enabled: false,
      status: "fallback",
      model: "",
      summary: "本次已使用小程序独立专业库完成初步推荐。",
      reliabilityNotes: [],
    },
  };
}

function shouldUseRecommendationFallback(error) {
  const status = Number(error?.statusCode || 0);
  if ([400, 401, 408, 429, 500, 502, 503, 504].includes(status)) return true;
  return /429|rate|too many|timeout|timed out|fetch failed|ECONNRESET|ENOTFOUND|ETIMEDOUT|繁忙|频繁|限流|请求失败/i.test(error?.message || "");
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || payload.errmsg || `请求失败：${response.status}`);
    error.statusCode = response.status;
    error.payload = payload;
    throw error;
  }
  return { response, payload };
}

const virtualSandbox=require('./virtual-sandbox').sandbox({
  exchange:code=>codeToOpenid(code,true),token:getWechatAccessToken
});
const xpayOrders=require('./virtual-orders').virtualOrders({orders:serviceOrders,api:virtualSandbox,ownerOf:createUserStorageKey,onPaid:queuePaidDraft});
const adminIap=require('./virtual-sandbox').sandbox({adminLive:true,exchange:code=>codeToOpenid(code,true),token:getWechatAccessToken});
const adminTrials=require('./virtual-orders').virtualOrders({orders:serviceOrders,api:adminIap,adminLive:true,ownerOf:createUserStorageKey,onPaid:queuePaidDraft});
const xpayPush=require('./xpay-push').push({appid:WECHAT_APPID,notify:event=>{
  const trade=event.Event==='xpay_goods_deliver_notify'?event.OutTradeNo:event.MchOrderId;
  return String(trade).startsWith('AT')?adminTrials.notify(event):xpayOrders.notify(event);
}});
function trialAllowed(session){
  return !!journal?.ready()&&process.env.MP_ADMIN_IAP_TRIAL==='enabled'&&xpayPush.ready()&&
    sandboxAllowed(session)&&adminIap.allowed(session,getSessionRoles(session));
}
function sandboxAllowed(session){
  return !MP_ALLOW_DEV_LOGIN && WECHAT_APPID==='wxd03d251346000689' &&
    canTestServiceCheckout(session) && virtualSandbox.allowed(session,getSessionRoles(session));
}
async function codeToOpenid(code,forSandbox=false) {
  if (MP_ALLOW_DEV_LOGIN && (!WECHAT_APPID || !WECHAT_SECRET)) {
    return {
      openid: MP_DEV_OPENID,
      unionid: "",
      source: "local-dev",
    };
  }

  if (!WECHAT_APPID || !WECHAT_SECRET) {
    throw new Error("后端未配置 WECHAT_APPID / WECHAT_SECRET，无法完成微信登录。");
  }

  const url = new URL("https://api.weixin.qq.com/sns/jscode2session");
  url.searchParams.set("appid", WECHAT_APPID);
  url.searchParams.set("secret", WECHAT_SECRET);
  url.searchParams.set("js_code", code);
  url.searchParams.set("grant_type", "authorization_code");

  const { payload } = await requestJson(url.toString(),forSandbox?{signal:AbortSignal.timeout(8000)}:{});
  if (!payload.openid) {
    throw new Error(payload.errmsg || "微信登录未返回 openid。");
  }
  return {
    openid: payload.openid,
    ...(forSandbox?{session_key:payload.session_key}:{}),
    unionid: payload.unionid || "",
    source: "wechat",
  };
}

function handleDemoLogin(res) {
  const session = {
    mode: "demo",
    openid: "demo-local",
    entitlements: {
      recommendationCount: true,
      materialAssistant: true,
    },
  };
  const token = createSession(session);
  const roles = getSessionRoles(session);
  sendJson(res, 200, {
    token,
    mode: "demo",
    user: {
      label: "演示用户",
      storageKey: createUserStorageKey(session.openid),
      ...roles,
    },
    entitlements: {
      recommendationCount: true,
      materialAssistant: true,
    },
    ...roles,
  });
}

async function handleUserLogin(req, res) {
  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    const code = String(body.code || "");
    if (!code) {
      sendJson(res, 400, { error: "缺少微信登录 code。" });
      return;
    }

    const login = await codeToOpenid(code);
    if (MP_LOG_LOGIN_OPENID) {
      console.warn(`Mini Program login openid: ${login.openid}`);
    }
    const allowed = MP_OPEN_LOGIN || MP_ALLOWED_OPENIDS.includes(login.openid);
    if (!allowed) {
      if (MP_LOG_DENIED_OPENID) {
        console.warn(`Denied Mini Program login openid: ${login.openid}`);
      }
      sendJson(res, 403, {
        error: "当前微信号未绑定，暂不能使用用户版。",
        openid: maskOpenid(login.openid),
      });
      return;
    }

    // Only the verified WeChat identity can opt into its own isolated student account.
    const studentPreview = body.studentPreview === true;
    if (studentPreview) {
      const actual = getSessionRoles({openid:login.openid});
      if (login.source !== 'wechat' || !(actual.isOwner || actual.isPlatformAdmin)) {
        return sendJson(res,403,{error:'仅平台管理员可切换学生视角。'});
      }
      login.openid = 'student-preview-' + crypto.createHash('sha256').update(login.openid).digest('hex');
      login.unionid = '';
    }
    const entitlements = getUserEntitlements(login.openid);
    const loginSession = {
      studentPreview,
      mode: "user",
      openid: login.openid,
      unionid: login.unionid,
      entitlements,
    };
    const token = createSession(loginSession);

    const roles = getSessionRoles({ openid: login.openid });
    const profile = sanitizeProfile(getUserProfile(loginSession) || {});
    sendJson(res, 200, {
      token,
      studentPreview,
      mode: "user",
      user: {
        openid: maskOpenid(login.openid),
        storageKey: createUserStorageKey(login.openid),
        source: login.source,
        ...roles,
      },
      entitlements,
      profile,
      profileComplete: isProfileComplete(profile),
      profileMissingFields: getProfileMissingFields(profile),
      ...roles,
    });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    sendJson(res, 500, { error: "微信登录暂时未完成，请稍后重试。" });
  }
}

function handleSession(req, res) {
  const session = getSession(req);
  if (!session) {
    sendJson(res, 200, { authenticated: false });
    return;
  }
  const roles = getSessionRoles(session);
  const profile = sanitizeProfile(getUserProfile(session) || {});
  sendJson(res, 200, {
    authenticated: true,
    mode: session.mode,
    user: {
      openid: maskOpenid(session.openid),
      storageKey: createUserStorageKey(session.openid),
      ...roles,
    },
    entitlements: getEffectiveEntitlements(session),
    profile,
    profileComplete: isProfileComplete(profile),
    profileMissingFields: getProfileMissingFields(profile),
    ...roles,
  });
}

async function handleDemoCases(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  sendJson(res, 200, { cases: [], mode: session.mode, source: "mini-program-standalone" });
}

async function handleDemoCase(req, res, caseId) {
  const session = requireSession(req, res);
  if (!session) return;
  sendJson(res, 404, { error: `独立小程序后端未内置演示案例 ${caseId}。` });
}

const WINDOWS_1252_BYTES = {
  "€": 0x80,
  "‚": 0x82,
  "ƒ": 0x83,
  "„": 0x84,
  "…": 0x85,
  "†": 0x86,
  "‡": 0x87,
  "ˆ": 0x88,
  "‰": 0x89,
  "Š": 0x8a,
  "‹": 0x8b,
  "Œ": 0x8c,
  "Ž": 0x8e,
  "‘": 0x91,
  "’": 0x92,
  "“": 0x93,
  "”": 0x94,
  "•": 0x95,
  "–": 0x96,
  "—": 0x97,
  "˜": 0x98,
  "™": 0x99,
  "š": 0x9a,
  "›": 0x9b,
  "œ": 0x9c,
  "ž": 0x9e,
  "Ÿ": 0x9f,
};
const MOJIBAKE_MARKERS = /[ÃÂâäåæçèéïð]/;

function toLegacyByte(character) {
  const code = character.charCodeAt(0);
  if (code <= 0xff) return code;
  return WINDOWS_1252_BYTES[character];
}

function decodeLegacyRun(run) {
  if (!MOJIBAKE_MARKERS.test(run)) return run;
  const bytes = [];
  for (const character of run) {
    const byte = toLegacyByte(character);
    if (byte === undefined) return run;
    bytes.push(byte);
  }
  const decoded = Buffer.from(bytes).toString("utf8");
  const originalCjk = (run.match(/[\u3400-\u9fff]/g) || []).length;
  const decodedCjk = (decoded.match(/[\u3400-\u9fff]/g) || []).length;
  return decodedCjk > originalCjk && !decoded.includes("\ufffd") ? decoded : run;
}

function repairMojibake(value) {
  const text = String(value || "");
  if (!MOJIBAKE_MARKERS.test(text)) return text;
  let output = "";
  let legacyRun = "";
  const flush = () => {
    output += decodeLegacyRun(legacyRun);
    legacyRun = "";
  };
  for (const character of text) {
    if (toLegacyByte(character) !== undefined) {
      legacyRun += character;
    } else {
      flush();
      output += character;
    }
  }
  flush();
  return output;
}

function repairBookingRecordText(booking) {
  if (!booking || typeof booking !== "object") return booking;
  const repaired = { ...booking };
  ["advisorName", "studentName", "contact", "school", "major", "applicationLevel", "dateDisplay", "dateTime", "note", "bookingText"].forEach((key) => {
    repaired[key] = repairMojibake(repaired[key]);
  });
  return repaired;
}

function normalizeBookingText(value, maxLength = 20) {
  return repairMojibake(value)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function normalizeBooking(body, session) {
  const date = normalizeBookingText(body.date, 20);
  const dateDisplay = normalizeBookingText(body.dateDisplay || body.date, 30);
  const time = normalizeBookingText(body.time, 12);
  const advisorKey = normalizeBookingText(body.advisorKey || "a1", 20);
  const advisorName = normalizeBookingText(body.advisorName || (advisorKey === "a2" ? "陆老师" : "张老师"), 20);
  const profile = sanitizeProfile(getUserProfile(session) || {});
  const missingFields = getProfileMissingFields(profile);
  const studentName = profile.name;
  const contact = profile.contact;
  const school = profile.school;
  const major = profile.major;
  const applicationLevel = profile.applicationLevel;
  const note = normalizeBookingText(body.note || "预约德国留学申请沟通", 50);
  if (missingFields.length) {
    const error = new Error("请先完成首次学生资料设置，再提交预约。");
    error.statusCode = 400;
    error.missingFields = missingFields;
    throw error;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const error = new Error("预约日期格式不正确，请重新选择日期。");
    error.statusCode = 400;
    throw error;
  }
  if (!MP_BOOKING_TIMES.includes(time)) {
    const error = new Error("预约时间不在可选时段内，请重新选择。");
    error.statusCode = 400;
    throw error;
  }
  if (!Object.prototype.hasOwnProperty.call(MP_TEACHER_OPENIDS, advisorKey) && !["a1", "a2"].includes(advisorKey)) {
    const error = new Error("预约老师不存在，请重新选择顾问。");
    error.statusCode = 400;
    throw error;
  }
  if (!isAdvisorBookingDateAllowed(advisorKey, date)) {
    const error = new Error(getAdvisorAvailabilityMessage(advisorKey, date));
    error.statusCode = 400;
    error.advisorUnavailable = true;
    throw error;
  }
  const dateTime = formatWechatBookingDateTime(date, time);
  const id = `bk_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const bookingText = [
      "留德小栈预约信息",
      `学生：${studentName}`,
      `联系方式：${contact}`,
      `当前学校：${school}`,
      `当前专业：${major}`,
      `申请层次：${applicationLevel}`,
      `日期：${dateDisplay}`,
      `时间：${time}`,
      `顾问：${advisorName}`,
      `备注：${note || "无"}`,
    ].join("\n");

  return {
    id,
    advisorKey,
    advisorName,
    studentName,
    contact,
    school,
    major,
    applicationLevel,
    date,
    dateDisplay,
    time,
    dateTime,
    note,
    bookingText: repairMojibake(bookingText).slice(0, 800),
    user: {
      openid: maskOpenid(session.openid),
      storageKey: createUserStorageKey(session.openid),
    },
    status: "confirmed",
    createdAt: new Date().toISOString(),
  };
}

function appendBookingRecord(booking) {
  try {
    fs.mkdirSync(path.dirname(MP_BOOKINGS_FILE), { recursive: true });
    fs.appendFileSync(MP_BOOKINGS_FILE, `${JSON.stringify(booking)}\n`, "utf8");
    scheduleCosMetadataBackup(MP_BOOKINGS_FILE);
    return true;
  } catch (error) {
    console.warn("预约记录写入失败:", error.message);
    return false;
  }
}

function readBookingRecords() {
  if (!fs.existsSync(MP_BOOKINGS_FILE)) return [];
  try {
    return fs
      .readFileSync(MP_BOOKINGS_FILE, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        try {
          return repairBookingRecordText(JSON.parse(line));
        } catch (error) {
          return null;
        }
      })
      .filter(Boolean);
  } catch (error) {
    console.warn("预约记录读取失败:", error.message);
    return [];
  }
}

function writeBookingRecords(records) {
  try {
    fs.mkdirSync(path.dirname(MP_BOOKINGS_FILE), { recursive: true });
    const content = (records || []).map((booking) => JSON.stringify(booking)).join("\n");
    fs.writeFileSync(MP_BOOKINGS_FILE, content ? `${content}\n` : "", "utf8");
    scheduleCosMetadataBackup(MP_BOOKINGS_FILE);
    return true;
  } catch (error) {
    console.warn("预约记录更新失败:", error.message);
    return false;
  }
}

function readJsonlFile(filePath) {
  if (!fs.existsSync(filePath)) return [];
  try {
    return fs
      .readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch (error) {
          return null;
        }
      })
      .filter(Boolean);
  } catch (error) {
    console.warn(`${path.basename(filePath)} 读取失败:`, error.message);
    return [];
  }
}

function writeJsonlFile(filePath, records) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const content = (records || []).map((record) => JSON.stringify(record)).join("\n");
    fs.writeFileSync(filePath, content ? `${content}\n` : "", "utf8");
    scheduleCosMetadataBackup(filePath);
    return true;
  } catch (error) {
    console.warn(`${path.basename(filePath)} 写入失败:`, error.message);
    return false;
  }
}

// Payment records must fail closed on read errors and never be overwritten in place.
function readServiceOrderRecords(filePath) {
  let raw;
  try {raw=fs.readFileSync(filePath,'utf8');}
  catch(error){if(error.code==='ENOENT')return [];throw error;}
  return raw.split(/\r?\n/).filter(line=>line.trim()).map(line=>JSON.parse(line));
}

function writeServiceOrderRecords(filePath, records) {
  if(freezeOrders||journal)return false;
  const temp=filePath+'.'+crypto.randomUUID()+'.tmp';
  try{
    fs.mkdirSync(path.dirname(filePath),{recursive:true});
    fs.writeFileSync(temp,records.map(record=>JSON.stringify(record)+'\n').join(''),{encoding:'utf8',flag:'wx',mode:0o600,flush:true});
    fs.renameSync(temp,filePath);
    scheduleCosMetadataBackup(filePath);
    return true;
  }catch(error){
    try{fs.unlinkSync(temp);}catch {}
    console.warn('Service order persistence failed:',error.code||'unknown');
    return false;
  }
}

function appendJsonlRecord(filePath, record) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, "utf8");
    scheduleCosMetadataBackup(filePath);
    return true;
  } catch (error) {
    console.warn(`${path.basename(filePath)} 追加失败:`, error.message);
    return false;
  }
}

function normalizeLongText(value, maxLength = 800) {
  return String(value || "")
    .replace(/\r\n/g, "\n")
    .replace(/\t/g, " ")
    .trim()
    .slice(0, maxLength);
}

function getSessionStorageKey(session) {
  return createUserStorageKey(session.openid);
}

function createRecordId(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
}

function parseDataUrl(content) {
  const raw = String(content || "");
  const match = raw.match(/^data:([^;,]+)?;base64,(.+)$/);
  if (!match) return null;
  const mimeType = match[1] || "application/octet-stream";
  const buffer = Buffer.from(match[2], "base64");
  return { mimeType, buffer };
}

function safeFileName(name, fallback = "file") {
  const cleaned = String(name || fallback)
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

function fileExtensionFromMime(mimeType, name = "") {
  const lower = String(name || "").toLowerCase();
  const extMatch = lower.match(/\.(pdf|png|jpg|jpeg|webp|doc|docx|xls|xlsx|txt|mp4|mov|m4v)$/);
  if (extMatch) return extMatch[0];
  if (/pdf/i.test(mimeType)) return ".pdf";
  if (/png/i.test(mimeType)) return ".png";
  if (/jpe?g/i.test(mimeType)) return ".jpg";
  if (/word|docx/i.test(mimeType)) return ".docx";
  if (/excel|sheet|xlsx/i.test(mimeType)) return ".xlsx";
  if (/mp4/i.test(mimeType)) return ".mp4";
  return ".bin";
}

function recordUsage(session, action, detail = {}) {
  if (!session?.openid) return;
  appendJsonlRecord(MP_USAGE_FILE, {
    id: createRecordId("use"),
    action: normalizeBookingText(action, 60),
    actorType: isAdminSession(session) ? "admin" : session.mode === "demo" || (MP_ALLOW_DEV_LOGIN && session.openid === MP_DEV_OPENID) ? "test" : "student",
    detail,
    user: {
      openid: maskOpenid(session.openid),
      storageKey: getSessionStorageKey(session),
    },
    createdAt: new Date().toISOString(),
  });
}

function contentTypeForExt(ext) {
  const cleanExt = String(ext || "").toLowerCase();
  if (cleanExt === ".mp4") return "video/mp4";
  if (cleanExt === ".mov") return "video/quicktime";
  if (cleanExt === ".m4v") return "video/x-m4v";
  return "application/octet-stream";
}

function getCourseVideoPath(fileName) {
  return `/api/mp/course-video/${encodeURIComponent(fileName)}`;
}

function getLocalCourseVideoFile(videoUrl) {
  const match = String(videoUrl || "").match(/\/api\/mp\/course-video\/([^?/#]+)/);
  if (!match) return "";
  try {
    return safeFileName(decodeURIComponent(match[1]), "");
  } catch (error) {
    return "";
  }
}

function resolveCourseVideoFile(fileName) {
  const safeName = safeFileName(fileName, "");
  if (!safeName) return { fileName: "", filePath: "", exists: false, size: 0, bundled: false };
  const roots = [
    { root: MP_COURSE_VIDEO_DIR, bundled: false },
    { root: BUNDLED_COURSE_VIDEO_DIR, bundled: true },
  ];
  for (const candidate of roots) {
    const root = path.resolve(candidate.root);
    const filePath = path.resolve(candidate.root, safeName);
    const insideRoot = filePath.startsWith(`${root}${path.sep}`);
    if (!insideRoot || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) continue;
    return {
      fileName: safeName,
      filePath,
      exists: true,
      size: fs.statSync(filePath).size,
      bundled: candidate.bundled,
    };
  }
  return { fileName: safeName, filePath: "", exists: false, size: 0, bundled: false };
}

function getCourseVideoFileInfo(videoUrl) {
  const fileName = getLocalCourseVideoFile(videoUrl);
  if (!fileName) return { fileName: "", filePath: "", exists: false, size: 0 };
  const local = resolveCourseVideoFile(fileName);
  if (local.exists || !cosStorage.active) return local;
  return { ...local, exists: true, cloud: true };
}

function courseVideoCosKey(fileName) {
  const safeName = safeFileName(fileName, "");
  return safeName ? `course-videos/${safeName}` : "";
}

function isAllowedCourseUrl(value, allowLocalVideo = false) {
  const clean = String(value || "").trim();
  if (!clean) return true;
  if (allowLocalVideo && getLocalCourseVideoFile(clean)) return true;
  try {
    return new URL(clean).protocol === "https:";
  } catch (error) {
    return false;
  }
}

function courseVideoSignature(fileName, storageKey, expires) {
  return crypto
    .createHmac("sha256", MP_MEDIA_SIGNING_SECRET)
    .update(`${fileName}|${storageKey}|${expires}`)
    .digest("hex");
}

function publicCourseVideoUrl(req, fileName, session) {
  const proto = (req.headers["x-forwarded-proto"] || (req.socket?.encrypted ? "https" : "http")).split(",")[0].trim() || "https";
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const storageKey = (isAdminSession(session) ? "admin-preview:" : "") + getSessionStorageKey(session);
  const expires = Math.floor(Date.now() / 1000) + MP_MEDIA_URL_TTL_SECONDS;
  const signature = courseVideoSignature(fileName, storageKey, expires);
  return `${proto}://${host}${getCourseVideoPath(fileName)}?u=${encodeURIComponent(storageKey)}&e=${expires}&s=${signature}`;
}

function validCourseVideoSignature(fileName, url) {
  const storageKey = String(url.searchParams.get("u") || "");
  const expires = Number(url.searchParams.get("e") || 0);
  const signature = String(url.searchParams.get("s") || "");
  if (!storageKey || !Number.isInteger(expires) || expires < Math.floor(Date.now() / 1000) || !/^[a-f0-9]{64}$/i.test(signature)) {
    return false;
  }
  const expected = courseVideoSignature(fileName, storageKey, expires);
  const receivedBuffer = Buffer.from(signature, "hex");
  const expectedBuffer = Buffer.from(expected, "hex");
  return receivedBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(receivedBuffer, expectedBuffer);
}

async function sendCourseVideo(req, res, fileName, url) {
  const safeName = safeFileName(fileName, "");
  if (!safeName) {
    sendJson(res, 404, { error: "视频不存在。" });
    return;
  }
  if (!validCourseVideoSignature(safeName, url)) {
    sendJson(res, 403, { error: "课程播放链接已过期或不属于当前微信账号，请返回课程页重新打开。" });
    return;
  }
  // Check current publication state on every request, including previously signed URLs.
  if (!String(url.searchParams.get("u") || "").startsWith("admin-preview:") &&
      !readCourseRecords().some(course => course.status === "published" && getLocalCourseVideoFile(course.videoUrl) === safeName)) {
    sendJson(res,404,{error:"课程已下架或尚未发布。"});return;
  }
  if (!String(url.searchParams.get("u") || "").startsWith("admin-preview:") &&
      !readCourseRecords().some(course => getLocalCourseVideoFile(course.videoUrl) === safeName && coursePolicy.canView(course, String(url.searchParams.get("u")||""), String(url.searchParams.get("u")||"")===createUserStorageKey("public-free-course-viewer")))) {
    sendJson(res, 403, { error: "课程已下架或当前账号的课程授权已失效，请返回课程页刷新。" });
    return;
  }
  const videoInfo = resolveCourseVideoFile(safeName);
  const ext = path.extname(safeName);
  if (!videoInfo.exists || !videoInfo.filePath) {
    const objectKey = courseVideoCosKey(safeName);
    if (cosStorage.active && objectKey) {
      try {
        const remote = await cosStorage.head(objectKey);
        if (!remote.exists || !remote.size) {
          sendJson(res, 404, { error: "视频不存在。" });
          return;
        }
        const range = String(req.headers.range || "");
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (match) {
          const start = match[1] ? Number(match[1]) : 0;
          const end = match[2] ? Math.min(Number(match[2]), remote.size - 1) : remote.size - 1;
          if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= remote.size) {
            res.writeHead(416, { "Content-Range": `bytes */${remote.size}` });
            res.end();
            return;
          }
          res.writeHead(206, {
            "Content-Type": contentTypeForExt(ext),
            "Content-Length": end - start + 1,
            "Content-Range": `bytes ${start}-${end}/${remote.size}`,
            "Accept-Ranges": "bytes",
            "Cache-Control": "private, no-store",
            "Access-Control-Allow-Origin": "*",
          });
          await cosStorage.streamTo(objectKey, res, `bytes=${start}-${end}`);
          return;
        }
        res.writeHead(200, {
          "Content-Type": contentTypeForExt(ext),
          "Content-Length": remote.size,
          "Accept-Ranges": "bytes",
          "Cache-Control": "private, no-store",
          "Access-Control-Allow-Origin": "*",
        });
        await cosStorage.streamTo(objectKey, res);
        return;
      } catch (error) {
        console.error("COS course video stream failed", error);
        if (!res.headersSent) sendJson(res, 503, { error: "课程视频云端读取暂时不可用，请稍后重试。" });
        else if (!res.writableEnded) res.destroy(error);
        return;
      }
    }
    sendJson(res, 404, { error: "视频不存在。" });
    return;
  }
  const filePath = videoInfo.filePath;
  const stat = fs.statSync(filePath);
  const range = String(req.headers.range || "");
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (match) {
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= stat.size) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      "Content-Type": contentTypeForExt(ext),
      "Content-Length": end - start + 1,
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      "Access-Control-Allow-Origin": "*",
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, {
    "Content-Type": contentTypeForExt(ext),
    "Content-Length": stat.size,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "Access-Control-Allow-Origin": "*",
  });
  fs.createReadStream(filePath).pipe(res);
}

const DEFAULT_COURSES = [
  {
    id: "course_recorded_application_basics",
    type: "recorded",
    title: "德国硕士申请基础课",
    summary: "用一节课讲清院校专业匹配、成绩单校对、材料清单和申请节奏。",
    tags: ["录播课", "申请入门"],
    status: "published",
    videoUrl: "",
    liveUrl: "",
    startAt: "",
    duration: "35分钟",
    noDownload: true,
    noRecord: true,
    createdAt: "2026-07-05T00:00:00.000Z",
  },
  {
    id: "course_live_weekly_qa",
    type: "live",
    title: "德国申请答疑直播",
    summary: "围绕选校、材料、APS、语言、时间规划进行集中答疑。",
    tags: ["直播课", "答疑"],
    status: "published",
    videoUrl: "",
    liveUrl: "",
    startAt: "每周更新",
    duration: "60分钟",
    noDownload: true,
    noRecord: true,
    createdAt: "2026-07-05T00:00:00.000Z",
  },
  {
    id: "course_recorded_german_sample",
    free: true,
    type: "recorded",
    title: "德语网课：入门示范课",
    summary: "德语入门示范视频，免费公开学习。课程问题可通过私信反馈给老师。",
    tags: ["录播课", "德语课程"],
    status: "published",
    videoUrl: getCourseVideoPath(BUNDLED_GERMAN_COURSE_VIDEO_FILE),
    liveUrl: "",
    startAt: "",
    duration: "视频课程",
    noDownload: true,
    noRecord: true,
    createdAt: "2026-08-15T00:00:00.000Z",
  },
];

function readCourseRecords() {
  const saved = readJsonlFile(MP_COURSES_FILE);
  const byId = new Map();
  [...DEFAULT_COURSES, ...saved].forEach((course) => {
    if (!course?.id) return;
    if (course.deleted) {
      byId.delete(course.id);
      return;
    }
    // Legacy copies of the bundled public demo predate the explicit free flag.
    // Never infer public access for other assets, private ACLs, or an explicit false.
    const legacyPublicDemo = course.id === "course_recorded_german_sample"
      && !Object.prototype.hasOwnProperty.call(course, "free")
      && getLocalCourseVideoFile(course.videoUrl) === BUNDLED_GERMAN_COURSE_VIDEO_FILE
      && !(course.allowedStorageKeys || []).length;
    byId.set(course.id, legacyPublicDemo ? { ...course, free: true } : course);
  });
  return Array.from(byId.values()).sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
}

function writeCourseRecord(course) {
  const records = readJsonlFile(MP_COURSES_FILE).filter((item) => item.id !== course.id);
  records.push(course);
  writeJsonlFile(MP_COURSES_FILE, records);
}

async function deleteCourseVideoFileIfUnused(fileName) {
  if (!fileName) return false;
  const stillUsed = readCourseRecords().some((course) => getLocalCourseVideoFile(course.videoUrl) === fileName);
  if (stillUsed) return false;
  const info = getCourseVideoFileInfo(getCourseVideoPath(fileName));
  if (info.bundled) return false;
  let removed = false;
  if (info.filePath && fs.existsSync(info.filePath)) {
    fs.unlinkSync(info.filePath);
    removed = true;
  }
  const objectKey = courseVideoCosKey(fileName);
  if (cosStorage.active && objectKey) {
    removed = (await cosStorage.remove(objectKey)) || removed;
  }
  return removed;
}

function sanitizeCourse(course, session, admin = false, req = null) {
  const rawVideoUrl = String(course.videoUrl || "").trim();
  const localVideo = getCourseVideoFileInfo(rawVideoUrl);
  const adminVideoUrl = localVideo.fileName ? getCourseVideoPath(localVideo.fileName) : rawVideoUrl;
  const videoUrl = admin
    ? adminVideoUrl
    : localVideo.fileName
      ? localVideo.exists && req
        ? publicCourseVideoUrl(req, localVideo.fileName, session)
        : ""
      : rawVideoUrl;
  const hasVideo = Boolean(videoUrl);
  const payload = {
    id: course.id,
    type: course.type === "live" ? "live" : "recorded",
    title: normalizeBookingText(course.title, 80),
    summary: normalizeLongText(course.summary, 280),
    tags: Array.isArray(course.tags) ? course.tags.slice(0, 6).map((tag) => normalizeBookingText(tag, 20)) : [],
    status: course.status || "draft",
    free: course.free === true,
    accessMode: coursePolicy.mode(course),
    category: normalizeBookingText(course.category || "未分类", 40),
    startAt: normalizeBookingText(course.startAt, 60),
    duration: normalizeBookingText(course.duration, 40),
    videoUrl: hasVideo ? videoUrl : "",
    hasVideo,
    videoConfigured: Boolean(rawVideoUrl),
    videoStorage: localVideo.fileName ? (localVideo.bundled ? "bundled" : cosStorage.active ? "tencent-cos" : "local") : rawVideoUrl ? "external" : "none",
    videoExists: localVideo.fileName ? localVideo.exists : Boolean(rawVideoUrl),
    liveUrl: course.liveUrl || "",
    noDownload: course.noDownload !== false,
    noRecord: course.noRecord !== false,
    boundToWechat: true,
    accessText: "课程权限绑定当前微信账号，不提供下载入口，不支持转借。",
    createdAt: course.createdAt || "",
  };
  if (admin) {
    payload.createdBy = course.createdBy || {};
    payload.allowedStorageKeys = Array.isArray(course.allowedStorageKeys) ? course.allowedStorageKeys : [];
    payload.videoFileName = localVideo.fileName;
    payload.videoSize = localVideo.size;
    payload.videoPreviewUrl = localVideo.fileName
      ? localVideo.exists && req
        ? publicCourseVideoUrl(req, localVideo.fileName, session)
        : ""
      : rawVideoUrl;
    payload.updatedAt = course.updatedAt || "";
  }
  return payload;
}

function getUserProfile(session) {
  const storageKey = getSessionStorageKey(session);
  const records = readJsonlFile(MP_PROFILES_FILE).filter((profile) => profile.storageKey === storageKey);
  return records.sort((a, b) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || "")))[0] || null;
}

function sanitizeProfile(profile = {}) {
  const rawLevel = normalizeBookingText(profile.applicationLevel || profile.targetDegree, 20);
  const phone = normalizeBookingText(profile.phone, 32);
  const email = normalizeBookingText(profile.email, 100).toLowerCase();
  const legacyContact = normalizeBookingText(profile.contact, 100);
  const preferredContact = ["phone", "email"].includes(String(profile.preferredContact || ""))
    ? String(profile.preferredContact)
    : phone
      ? "phone"
      : email
        ? "email"
        : "legacy";
  return {
    name: normalizeBookingText(profile.name, 40),
    school: normalizeBookingText(profile.school, 80),
    major: normalizeBookingText(profile.major, 80),
    phone,
    email,
    preferredContact,
    contact: phone || email || legacyContact,
    applicationLevel: ["本科", "硕士"].includes(rawLevel) ? rawLevel : "",
    companyAccount: normalizeBookingText(profile.companyAccount, 80),
    lockedAt: profile.lockedAt || "",
    companyBoundAt: profile.companyBoundAt || "",
    updatedAt: profile.updatedAt || "",
  };
}

const PROFILE_REQUIRED_FIELDS = ["name", "contact", "school", "major", "applicationLevel"];
const PROFILE_SAVE_FIELDS = ["name", "contact", "phone", "email", "preferredContact", "school", "major", "applicationLevel"];
const PROFILE_FIELD_LABELS = {
  name: "姓名",
  contact: "联系方式",
  school: "当前/毕业学校",
  major: "当前/本科专业",
  applicationLevel: "申请层次",
};

function isValidProfilePhone(value) {
  if (!value) return true;
  return /^\+?[0-9][0-9\s()-]{5,24}$/.test(String(value));
}

function isValidProfileEmail(value) {
  if (!value) return true;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value));
}

function getProfileMissingFields(profile = {}) {
  const current = sanitizeProfile(profile);
  return PROFILE_REQUIRED_FIELDS.filter((field) => !current[field]);
}

function isProfileComplete(profile = {}) {
  return getProfileMissingFields(profile).length === 0;
}

function upsertProfile(session, patch) {
  const storageKey = getSessionStorageKey(session);
  const existing = getUserProfile(session);
  const now = new Date().toISOString();
  const next = {
    ...(existing || {}),
    storageKey,
    openid: maskOpenid(session.openid),
    ...patch,
    updatedAt: now,
    createdAt: existing?.createdAt || now,
  };
  const records = readJsonlFile(MP_PROFILES_FILE).filter((profile) => profile.storageKey !== storageKey);
  records.push(next);
  writeJsonlFile(MP_PROFILES_FILE, records);
  return next;
}

function isActiveBooking(booking) {
  return !["cancelled", "rejected", "expired", "contacted", "completed"].includes(String(booking.status || "confirmed"));
}

function isBookingOwnedBySession(booking, session) {
  return Boolean(booking?.user?.storageKey && booking.user.storageKey === createUserStorageKey(session.openid));
}

function getBookedBookingTimes(advisorKey, date) {
  const times = readBookingRecords()
    .filter((booking) => isActiveBooking(booking) && booking.advisorKey === advisorKey && booking.date === date)
    .map((booking) => booking.time)
    .filter(Boolean);
  return normalizeTimeList(times);
}

function getPastBookingTimes(date) {
  const today = getBookingDateKey();
  if (date < today) return MP_BOOKING_TIMES.slice();
  if (date > today) return [];
  const nowMinutes = getBookingCurrentMinutes();
  return MP_BOOKING_TIMES.filter((time) => parseBookingTimeToMinutes(time) <= nowMinutes);
}

function getBookingSlotState(advisorKey, date) {
  const bookedTimes = getBookedBookingTimes(advisorKey, date);
  const pastTimes = getPastBookingTimes(date);
  const advisorUnavailable = !isAdvisorBookingDateAllowed(advisorKey, date);
  const closedTimes = advisorUnavailable ? MP_BOOKING_TIMES.slice() : [];
  return {
    bookedTimes,
    pastTimes,
    closedTimes,
    advisorUnavailable,
    availabilityMessage: getAdvisorAvailabilityMessage(advisorKey, date),
    unavailableTimes: normalizeTimeList([...bookedTimes, ...pastTimes, ...closedTimes]),
  };
}

function getUnavailableBookingTimes(advisorKey, date) {
  return getBookingSlotState(advisorKey, date).unavailableTimes;
}

function isPastBookingSlot(booking) {
  if (booking.requestOnly) return false;
  return getPastBookingTimes(booking.date).includes(booking.time);
}

function findBookingConflict(booking) {
  return readBookingRecords().find(
    (item) =>
      isActiveBooking(item) &&
      item.advisorKey === booking.advisorKey &&
      item.date === booking.date &&
      item.time === booking.time
  );
}

function getAdvisorOpenids(advisorKey) {
  const raw = MP_TEACHER_OPENIDS[advisorKey] || [];
  return compactStringArray(raw);
}

function compactStringArray(values) {
  const normalized = [];

  const append = (value) => {
    if (Array.isArray(value)) {
      value.forEach(append);
      return;
    }
    if (value && typeof value === "object") {
      Object.values(value).forEach(append);
      return;
    }
    const text = String(value || "").trim();
    if (text) normalized.push(text);
  };

  append(values);
  return Array.from(new Set(normalized));
}

function getAllTeacherOpenids() {
  return compactStringArray(Object.values(MP_TEACHER_OPENIDS));
}

function getAdminOpenids() {
  return compactStringArray([MP_OWNER_OPENIDS, MP_ADMIN_OPENIDS, getAllTeacherOpenids()]);
}

function getSessionRoles(session) {
  const openid = String(session?.openid || "").trim();
  const teacherAdvisorKeys = Object.entries(MP_TEACHER_OPENIDS)
    .filter(([, values]) => compactStringArray(values).includes(openid))
    .map(([key]) => key);
  const isTeacher = Boolean(openid && teacherAdvisorKeys.length);
  const isOwner = Boolean(openid && compactStringArray(MP_OWNER_OPENIDS).includes(openid));
  const isPlatformAdmin = Boolean(openid && compactStringArray(MP_ADMIN_OPENIDS).includes(openid));
  const isAdminWeb = Boolean(session?.adminWeb);
  const isAdmin = isTeacher || isOwner || isPlatformAdmin || isAdminWeb;
  return {
    isTeacher,
    isOwner,
    isPlatformAdmin,
    isAdminWeb,
    isAdmin,
    canManageCourses: isAdmin,
    canSubscribeBookingNotice: isTeacher,
    teacherAdvisorKeys,
  };
}

function isAdminSession(session) {
  return getSessionRoles(session).isAdmin;
}

function isStaffMiniSession(session) {
  if(session?.mode!=='user')return false;
  const role=getSessionRoles(session);
  return role.isOwner||role.isPlatformAdmin||role.isTeacher;
}

function canTestServiceCheckout(session) {
  return isStaffMiniSession(session)&&process.env.MP_INTERNAL_TEST_CHECKOUT!=='false';
}

function canCancelTestServiceOrder(session) {
  const role=getSessionRoles(session);
  return role.isAdminWeb || (session?.mode==='user' && (role.isOwner || role.isPlatformAdmin));
}

function testRecommendationOrder(session) {
  if(!canTestServiceCheckout(session))return null;
  try{return serviceOrders.unusedTestRecommendation(getSessionStorageKey(session));}
  catch{return null;} // Storage unavailable must never unlock recommendations.
}

function getBookingWebhookUrls() {
  return compactStringArray([MP_BOOKING_WEBHOOK_URL, ...Object.values(MP_BOOKING_TEACHER_WEBHOOKS)]);
}

function getCustomerMessageWebhookUrls() {
  return compactStringArray([MP_CUSTOMER_MESSAGE_WEBHOOK_URL, ...getBookingWebhookUrls()]);
}

function afterSalesTarget(){
  const support=getCustomerMessageWebhookUrls();
  return process.env.MP_AFTER_SALES_WEBHOOK_URL?.trim()||MP_CUSTOMER_MESSAGE_WEBHOOK_URL.trim()||
    (support.length===1?support[0]:'');
}

function buildBookingSubscribeData(booking) {
  const valueByName = {
    studentName: booking.studentName,
    contact: booking.contact,
    major: booking.major,
    applicationLevel: booking.applicationLevel,
    advisorName: booking.advisorName,
    dateTime: booking.dateTime,
    date: booking.dateDisplay || booking.date,
    time: booking.time,
    courseName: "留学咨询预约",
    note: booking.note || "预约沟通",
  };
  const fields =
    Object.keys(MP_BOOKING_TEMPLATE_FIELDS).length > 0
      ? MP_BOOKING_TEMPLATE_FIELDS
      : {
          thing1: "studentName",
          time2: "dateTime",
          thing3: "advisorName",
          thing4: "note",
        };

  return Object.entries(fields).reduce((data, [templateKey, sourceKey]) => {
    const rawValue = repairMojibake(valueByName[sourceKey] || sourceKey);
    const value = /^time\d+$/i.test(templateKey)
      ? formatWechatBookingDateTime(booking.date, booking.time)
      : normalizeBookingText(rawValue, 20);
    data[templateKey] = { value };
    return data;
  }, {});
}

function formatWechatBookingDateTime(date, time) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ""));
  const cleanTime = /^\d{2}:\d{2}$/.test(String(time || "")) ? String(time) : "";
  if (!match || !cleanTime) return normalizeBookingText(`${date || ""} ${cleanTime}`, 20);
  return `${match[1]}年${Number(match[2])}月${Number(match[3])}日 ${cleanTime}`;
}

function getBookingTemplateDiagnostics() {
  const entries = Object.entries(MP_BOOKING_TEMPLATE_FIELDS || {});
  const allowedSources = new Set(["studentName", "contact", "major", "applicationLevel", "advisorName", "dateTime", "date", "time", "courseName", "note"]);
  const invalidKeys = entries
    .map(([key]) => key)
    .filter((key) => !/^(thing|time|date|name|phrase|number|character_string)\d+$/i.test(key));
  const emptyValues = entries.filter(([, value]) => !String(value || "").trim()).map(([key]) => key);
  const literalValues = entries
    .filter(([, value]) => !allowedSources.has(String(value || "").trim()))
    .map(([key]) => key);
  return {
    configured: entries.length > 0,
    valid: entries.length > 0 && invalidKeys.length === 0 && emptyValues.length === 0,
    keys: entries.map(([key]) => key),
    invalidKeys,
    emptyValues,
    literalValueKeys: literalValues,
  };
}

async function getWechatAccessToken(signal) {
  if (wechatAccessToken.value && Date.now() < wechatAccessToken.expiresAt) {
    return wechatAccessToken.value;
  }

  const url = new URL("https://api.weixin.qq.com/cgi-bin/token");
  url.searchParams.set("grant_type", "client_credential");
  url.searchParams.set("appid", WECHAT_APPID);
  url.searchParams.set("secret", WECHAT_SECRET);

  const { payload } = await requestJson(url.toString(),signal instanceof AbortSignal?{signal}:{});
  if (!payload.access_token) {
    throw new Error(payload.errmsg || "微信 access_token 获取失败");
  }

  wechatAccessToken = {
    value: payload.access_token,
    expiresAt: Date.now() + Math.max(Number(payload.expires_in || 7200) - 300, 60) * 1000,
  };
  return wechatAccessToken.value;
}

async function sendWechatSubscribeMessage(openid, booking) {
  if (!MP_BOOKING_NOTIFY_ENABLED) {
    return { sent: false, channel: "wechat-subscribe", reason: "MP_BOOKING_NOTIFY_ENABLED 未开启" };
  }
  if (!WECHAT_APPID || !WECHAT_SECRET || !MP_BOOKING_TEMPLATE_ID) {
    return { sent: false, channel: "wechat-subscribe", reason: "微信订阅消息配置不完整" };
  }
  const templateDiagnostics = getBookingTemplateDiagnostics();
  if (!templateDiagnostics.valid) {
    return {
      sent: false,
      channel: "wechat-subscribe",
      reason: "MP_BOOKING_TEMPLATE_FIELDS_JSON 未配置或字段编号格式无效",
    };
  }

  const accessToken = await getWechatAccessToken();
  const { payload } = await requestJson(
    `https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=${encodeURIComponent(accessToken)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        touser: openid,
        template_id: MP_BOOKING_TEMPLATE_ID,
        page: "pages/booking/booking",
        miniprogram_state: MP_BOOKING_MINIPROGRAM_STATE,
        lang: "zh_CN",
        data: buildBookingSubscribeData(booking),
      }),
    }
  );

  if (payload.errcode && payload.errcode !== 0) {
    throw new Error(payload.errmsg || `微信订阅消息发送失败：${payload.errcode}`);
  }
  return { sent: true, channel: "wechat-subscribe", openid: maskOpenid(openid) };
}

function buildBookingWebhookContent(booking, eventType = "created") {
  const cancelled = eventType === "cancelled";
  if (booking.requestOnly) return [
    cancelled ? "留德小栈咨询申请已取消" : "留德小栈收到新的待联系咨询申请",
    "此申请未指定日期和时段，请进入后台预约管理查看联系方式并联系学生。",
    `申请编号：${booking.id}`,
    "群提醒不展示学生联系方式、咨询原文或文件内容。"
  ].join("\n");
  return [
    cancelled ? "留德小栈预约已取消" : "留德小栈新预约",
    `学生：${booking.studentName}`,
    `联系方式：${booking.contact || "未填写"}`,
    `当前学校：${booking.school || "未填写"}`,
    `当前专业：${booking.major || "未填写"}`,
    `申请层次：${booking.applicationLevel || "未填写"}`,
    `顾问：${booking.advisorName}`,
    `${cancelled ? "原预约时间" : "时间"}：${booking.dateDisplay || booking.date} ${booking.time}`,
    `备注：${booking.note || "无"}`,
    booking.id ? `预约编号：${booking.id}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function sendBookingWebhook(url, booking, eventType = "created") {
  if (!url) return { sent: false, channel: "webhook", reason: "未配置预约 Webhook" };
  const content = buildBookingWebhookContent(booking, eventType);

  const { payload } = await requestJson(url, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      msgtype: "text",
      text: { content },
    }),
  });

  if (payload.errcode && payload.errcode !== 0) {
    throw new Error(payload.errmsg || `预约 Webhook 发送失败：${payload.errcode}`);
  }
  return { sent: true, channel: "webhook", eventType };
}

async function sendBookingWebhookNotifications(booking, eventType) {
  const webhookUrls = getBookingWebhookUrls();
  if (!webhookUrls.length) {
    return { configured: false, notified: false, message: "未配置预约 Webhook", channels: [] };
  }

  const settled = await Promise.allSettled(
    webhookUrls.map((webhookUrl) => sendBookingWebhook(webhookUrl, booking, eventType))
  );
  const channels = settled
    .filter((item) => item.status === "fulfilled" && item.value?.sent)
    .map((item) => item.value);
  if (channels.length) {
    return {
      configured: true,
      notified: true,
      message: eventType === "cancelled" ? "取消提醒已发送到企业群。" : "预约提醒已发送到企业群。",
      channels,
    };
  }

  const reason = settled
    .map((item) => (item.status === "rejected" ? item.reason?.message : item.value?.reason))
    .filter(Boolean)
    .join("；");
  return { configured: true, notified: false, message: reason || "企业群提醒发送失败。", channels: [] };
}

function buildCustomerMessageWebhookContent(record) {
  return [
    "留德小栈收到新的客服咨询",
    `学生：${record.studentName || "微信用户"}`,
    `联系方式：${record.contact || "未填写"}`,
    `当前学校：${record.school || "未填写"}`,
    `当前专业：${record.major || "未填写"}`,
    `申请层次：${record.applicationLevel || "未填写"}`,
    "请进入后台管理网站或小程序“客服消息”查看并回复。",
    "为保护隐私，企业群提醒不展示咨询原文、微信原始身份标识或文件内容。",
  ].join("\n");
}

async function sendCustomerMessageWebhook(url, record) {
  const { payload } = await requestJson(url, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      msgtype: "text",
      text: { content: buildCustomerMessageWebhookContent(record) },
    }),
  });
  if (payload.errcode && payload.errcode !== 0) {
    throw new Error(payload.errmsg || `客服消息 Webhook 发送失败：${payload.errcode}`);
  }
  return { sent: true, channel: "webhook" };
}

async function sendCustomerMessageWebhookNotifications(record) {
  if(record.channel==="after_sales") {
    const url=afterSalesTarget();
    if(!url) return {configured:false,notified:false};
    try {
      await wecomDelivery.deliver(url,{msgtype:"text",text:{content:"留德小栈收到新的售后留言。请登录管理后台，在「客服消息」中查看并回复。"}});
      return {configured:true,notified:true};
    } catch {return {configured:true,notified:false};}
  }
  const webhookUrls = getCustomerMessageWebhookUrls();
  if (!webhookUrls.length) {
    return { configured: false, notified: false, message: "未配置企业微信机器人 Webhook" };
  }
  const settled = await Promise.allSettled(webhookUrls.map((url) => sendCustomerMessageWebhook(url, record)));
  const notified = settled.some((item) => item.status === "fulfilled" && item.value?.sent);
  return {
    configured: true,
    notified,
    message: notified ? "老师已收到企业微信客服提醒。" : "消息已保存，但企业微信提醒发送失败，老师仍可在后台查看。",
  };
}

async function sendBookingNotifications(booking) {
  const tasks = [];
  for (const webhookUrl of getBookingWebhookUrls()) {
    tasks.push(sendBookingWebhook(webhookUrl, booking));
  }
  for (const openid of getAllTeacherOpenids()) {
    tasks.push(sendWechatSubscribeMessage(openid, booking));
  }

  if (!tasks.length) {
    return {
      notified: false,
      message: "预约已提交成功，老师可在小程序预约管理中查看。若临近沟通时间仍未收到回复，可联系客服确认。",
      channels: [],
    };
  }

  const settled = await Promise.allSettled(tasks);
  const channels = settled
    .filter((item) => item.status === "fulfilled" && item.value?.sent)
    .map((item) => item.value);
  if (channels.length) {
    return { notified: true, message: "预约已提交成功，并已同步提醒老师。", channels };
  }

  const reason = settled
    .map((item) => (item.status === "rejected" ? item.reason?.message : item.value?.reason))
    .filter(Boolean)
    .join("；");
  return {
    notified: false,
    message:
      reason ||
      "预约已提交成功，并已保存到老师预约管理。通知暂时未送达时，老师仍可在小程序后台查看。",
    channels: [],
  };
}

async function handleBooking(req, res) {
  const session = requireSession(req, res);
  if (!session) return;

  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    const booking = normalizeBooking(body, session);
    const slotState = getBookingSlotState(booking.advisorKey, booking.date);
    if (isPastBookingSlot(booking)) {
      sendJson(res, 409, {
        ok: false,
        slotExpired: true,
        error: "该时间段已经过了，请重新选择今天稍后的时间，或改约之后的日期。",
        ...slotState,
      });
      return;
    }
    if (findBookingConflict(booking)) {
      sendJson(res, 409, {
        ok: false,
        slotTaken: true,
        error: "该时间段已被预约，请重新选择其他时间。",
        ...getBookingSlotState(booking.advisorKey, booking.date),
      });
      return;
    }
    if (!appendBookingRecord(booking)) {
      sendJson(res, 500, {
        ok: false,
        error: "预约记录保存失败，请稍后重试。当前时间段尚未被占用。",
      });
      return;
    }
    const notifyResult = await sendBookingNotifications(booking);
    sendJson(res, 200, {
      ok: true,
      bookingId: booking.id,
      ...notifyResult,
    });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    sendJson(res, error.statusCode || 500, {
      ok: false,
      notified: false,
      error: error.statusCode === 400 ? error.message : "预约提交暂时未完成，请稍后重试。",
      requiresOnboarding: Boolean(error.missingFields?.length),
      missingFields: error.missingFields || [],
      advisorUnavailable: Boolean(error.advisorUnavailable),
      channels: [],
    });
  }
}

function handleBookingSlots(req, res, url) {
  const session = requireSession(req, res);
  if (!session) return;

  const advisorKey = normalizeBookingText(url.searchParams.get("advisorKey") || "a1", 20);
  const date = normalizeBookingText(url.searchParams.get("date") || "", 20);
  if (!date) {
    sendJson(res, 400, { error: "缺少预约日期。" });
    return;
  }

  const slotState = getBookingSlotState(advisorKey, date);
  sendJson(res, 200, {
    ok: true,
    advisorKey,
    date,
    times: MP_BOOKING_TIMES,
    serverDate: getBookingDateKey(),
    serverMinutes: getBookingCurrentMinutes(),
    timezoneOffsetMinutes: MP_BOOKING_TIMEZONE_OFFSET_MINUTES,
    ...slotState,
  });
}

function handleBookingConfig(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  const roles = getSessionRoles(session);
  const diagnostics = getBookingTemplateDiagnostics();
  const longTermAuthorization = MP_BOOKING_SUBSCRIPTION_MODE === "long-term";

  sendJson(res, 200, {
    ok: true,
    subscribeEnabled: Boolean(roles.canSubscribeBookingNotice && MP_BOOKING_NOTIFY_ENABLED && MP_BOOKING_TEMPLATE_ID && diagnostics.valid),
    canSubscribe: roles.canSubscribeBookingNotice,
    templateId: roles.canSubscribeBookingNotice ? MP_BOOKING_TEMPLATE_ID : "",
    teacherNotificationConfigured: Boolean(
      MP_BOOKING_NOTIFY_ENABLED && MP_BOOKING_TEMPLATE_ID && diagnostics.valid && getAllTeacherOpenids().length
    ),
    notifyAllConfiguredTeachers: true,
    teacherOpenidCount: getAllTeacherOpenids().length,
    webhookCount: getBookingWebhookUrls().length,
    templateFieldKeys: diagnostics.keys,
    templateFieldsValid: diagnostics.valid,
    subscriptionMode: MP_BOOKING_SUBSCRIPTION_MODE,
    oneTimeAuthorization: !longTermAuthorization,
    longTermAuthorization,
    persistentDeliveryConfigured: Boolean(longTermAuthorization || getBookingWebhookUrls().length),
    authorizationHint: longTermAuthorization
      ? "当前按长期订阅模板配置；老师允许一次后可持续接收预约通知。"
      : "当前是微信一次性订阅模板，一次授权只能发送一条通知；如需永久提醒，请改用长期订阅模板或企业群 Webhook。",
  });
}

function sanitizeBookingForAdmin(booking) {
  return {
    requestOnly: Boolean(booking.requestOnly),
    statusText: statusTextForBooking(booking.status),
    id: booking.id,
    advisorKey: booking.advisorKey,
    advisorName: booking.advisorName,
    studentName: booking.studentName,
    contact: booking.contact || "",
    school: booking.school || "",
    major: booking.major || "",
    applicationLevel: booking.applicationLevel || "",
    date: booking.date,
    dateDisplay: booking.dateDisplay,
    time: booking.time,
    dateTime: booking.dateTime,
    note: booking.note,
    bookingText: booking.bookingText,
    status: booking.status || "confirmed",
    createdAt: booking.createdAt,
    user: booking.user || {},
  };
}

function statusTextForBooking(status) {
  const value = String(status || "confirmed");
  if (value === "confirmed") return "已确认";
  if (value === "pending") return "待老师联系";
  if (value === "contacted") return "老师已联系";
  if (value === "completed") return "已处理";
  if (value === "cancelled") return "已取消";
  if (value === "expired") return "已过期";
  if (value === "rejected") return "已拒绝";
  return value || "已记录";
}

function sanitizeBookingForUser(booking) {
  return {
    requestOnly: Boolean(booking.requestOnly),
    id: booking.id,
    advisorKey: booking.advisorKey,
    advisorName: booking.advisorName,
    studentName: booking.studentName,
    contact: booking.contact || "",
    school: booking.school || "",
    major: booking.major || "",
    applicationLevel: booking.applicationLevel || "",
    date: booking.date,
    dateDisplay: booking.dateDisplay,
    time: booking.time,
    dateTime: booking.dateTime,
    note: booking.note,
    status: booking.status || "confirmed",
    statusText: statusTextForBooking(booking.status),
    createdAt: booking.createdAt,
    cancelledAt: booking.cancelledAt || "",
    canCancel: isActiveBooking(booking) && !isPastBookingSlot(booking),
  };
}

function handleUserBookings(req, res, url) {
  const session = requireSession(req, res);
  if (!session) return;

  const status = normalizeBookingText(url.searchParams.get("status") || "all", 20);
  const records = readBookingRecords()
    .filter((booking) => isBookingOwnedBySession(booking, session))
    .filter((booking) => (status === "active" ? isActiveBooking(booking) : true))
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .slice(0, 100);

  sendJson(res, 200, {
    ok: true,
    count: records.length,
    records: records.map(sanitizeBookingForUser),
  });
}

async function handleCancelBooking(req, res) {
  const session = requireSession(req, res);
  if (!session) return;

  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    const bookingId = normalizeBookingText(body.bookingId || body.id, 80);
    if (!bookingId) {
      sendJson(res, 400, { ok: false, error: "缺少预约记录 ID。" });
      return;
    }

    const records = readBookingRecords();
    const index = records.findIndex((booking) => booking.id === bookingId);
    const booking = records[index];
    if (!booking || !isBookingOwnedBySession(booking, session)) {
      sendJson(res, 404, { ok: false, error: "未找到当前账号的预约记录。" });
      return;
    }
    if (!isActiveBooking(booking)) {
      sendJson(res, 409, {
        ok: false,
        alreadyCancelled: true,
        error: "该预约已取消或已关闭。",
        booking: sanitizeBookingForUser(booking),
      });
      return;
    }
    if (isPastBookingSlot(booking)) {
      sendJson(res, 409, {
        ok: false,
        expired: true,
        error: "该预约时间已经过去，无法取消。",
        booking: sanitizeBookingForUser(booking),
      });
      return;
    }

    records[index] = {
      ...booking,
      status: "cancelled",
      cancelledAt: new Date().toISOString(),
      cancelledBy: {
        openid: maskOpenid(session.openid),
        storageKey: createUserStorageKey(session.openid),
      },
    };
    if (!writeBookingRecords(records)) {
      sendJson(res, 500, { ok: false, error: "预约取消失败，请稍后再试或联系老师处理。" });
      return;
    }

    const cancelNotifyResult = await sendBookingWebhookNotifications(records[index], "cancelled");
    sendJson(res, 200, {
      ok: true,
      message: "预约已取消，该时间段已释放。",
      booking: sanitizeBookingForUser(records[index]),
      cancelNotificationConfigured: cancelNotifyResult.configured,
      cancelNotified: cancelNotifyResult.notified,
      cancelNotificationMessage: cancelNotifyResult.message,
    });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    sendJson(res, 500, { ok: false, error: "预约取消暂时未完成，请稍后再试。" });
  }
}

function handleAdminBookings(req, res, url) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有预约管理权限。" });
    return;
  }

  const advisorKey = normalizeBookingText(url.searchParams.get("advisorKey") || "all", 20);
  const status = normalizeBookingText(url.searchParams.get("status") || "active", 20);
  const records = readBookingRecords()
    .filter((booking) => (advisorKey === "all" ? true : booking.advisorKey === advisorKey))
    .filter((booking) => (status === "all" ? true : isActiveBooking(booking)))
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .slice(0, 120);
  const today = getBookingDateKey();
  const activeRecords = records.filter(isActiveBooking);
  const occupiedSlots = activeRecords
    .map((booking) => `${booking.advisorName || booking.advisorKey} ${booking.dateDisplay || booking.date} ${booking.time}`)
    .filter(Boolean);

  sendJson(res, 200, {
    ok: true,
    isAdmin: true,
    count: records.length,
    todayCount: activeRecords.filter((booking) => booking.date === today).length,
    occupiedSlots,
    records: records.map(sanitizeBookingForAdmin),
  });
}

function handleCourses(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  recordUsage(session, "courses.view");

  const storageKey = getSessionStorageKey(session);
  const courses = readCourseRecords()
    .filter((course) => coursePolicy.canView(course, storageKey))
    .map((course) => sanitizeCourse(course, session, false, req));

  sendJson(res, 200, {
    ok: true,
    accountBound: true,
    bindingNote: "当前微信号即课程登录账号，一个微信只对应一个学习权限。",
    protectNote: "课程页不提供下载入口；微信小程序无法绝对阻止屏幕录制，录屏和外传均视为违规使用。",
    records: courses,
  });
}

async function handleAdminCourseSave(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有课程管理权限。" });
    return;
  }

  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    const now = new Date().toISOString();
    const id = normalizeBookingText(body.id || createRecordId("course"), 80);
    const existingCourse = readCourseRecords().find((item) => item.id === id);
    const access = coursePolicy.normalize(body, existingCourse);
    const submittedVideoUrl = normalizeLongText(body.videoUrl || "", 300);
    const localVideoFile = getLocalCourseVideoFile(submittedVideoUrl);
    const videoUrl = localVideoFile ? getCourseVideoPath(localVideoFile) : submittedVideoUrl;
    const liveUrl = normalizeLongText(body.liveUrl || "", 300);
    if(access.accessMode==='assigned' && (body.status||existingCourse?.status)==='published' && body.type!=='live' && videoUrl && !localVideoFile) {
      sendJson(res,400,{error:"指定学生的录播课请使用后台上传的视频，外部直链无法由本系统控制观看权限。"}); return;
    }
    if (!isAllowedCourseUrl(videoUrl, true)) {
      sendJson(res, 400, { error: "录播地址必须是 HTTPS 链接，或由本小程序后端上传生成。" });
      return;
    }
    if (!isAllowedCourseUrl(liveUrl, false)) {
      sendJson(res, 400, { error: "直播入口必须使用 HTTPS 链接。" });
      return;
    }
    const course = {
      id,
      type: body.type === "live" ? "live" : "recorded",
      title: normalizeBookingText(body.title || "未命名课程", 80),
      summary: normalizeLongText(body.summary || "", 500),
      tags: compactStringArray(body.tags || []).slice(0, 8),
      status: ["draft", "published"].includes(body.status) ? body.status : (existingCourse?.status || "draft"),
      ...access,
      videoUrl,
      liveUrl,
      startAt: normalizeBookingText(body.startAt || "", 80),
      duration: normalizeBookingText(body.duration || "", 40),
      noDownload: true,
      noRecord: true,
      createdBy: {
        openid: maskOpenid(session.openid),
        storageKey: getSessionStorageKey(session),
      },
      createdAt: existingCourse?.createdAt || now,
      updatedAt: now,
    };

    writeCourseRecord(course);
    recordUsage(session, "admin.course.save", { id: course.id, type: course.type });
    sendJson(res, 200, { ok: true, course: sanitizeCourse(course, session, true, req) });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    sendJson(res, error.statusCode || 500, { error: error.statusCode ? error.message : "课程保存暂时未完成，请稍后重试。" });
  }
}

async function handleAdminCourseVideoUpload(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有课程视频上传权限。" });
    return;
  }

  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    const parsed = parseDataUrl(body.content || body.fileContent || "");
    if (!parsed) {
      sendJson(res, 400, { error: "请上传有效的视频文件。" });
      return;
    }
    if (!/^video\//i.test(parsed.mimeType)) {
      sendJson(res, 400, { error: "当前只支持上传视频文件。" });
      return;
    }
    if (parsed.buffer.length > MP_MAX_COURSE_VIDEO_BYTES) {
      sendJson(res, 413, { error: `视频文件过大，请压缩到 ${Math.round(MP_MAX_COURSE_VIDEO_BYTES / 1024 / 1024)}MB 以内，或改用腾讯云点播/对象存储链接。` });
      return;
    }
    const ext = fileExtensionFromMime(parsed.mimeType, body.name || "course-video.mp4");
    if (![".mp4", ".mov", ".m4v"].includes(ext.toLowerCase())) {
      sendJson(res, 400, { error: "课程视频仅支持 mp4、mov、m4v。" });
      return;
    }
    fs.mkdirSync(MP_COURSE_VIDEO_DIR, { recursive: true });
    const fileName = `${createRecordId("course_video")}${ext.toLowerCase()}`;
    const filePath = path.join(MP_COURSE_VIDEO_DIR, fileName);
    fs.writeFileSync(filePath, parsed.buffer);
    if (cosStorage.active) {
      try {
        await cosStorage.putBuffer(courseVideoCosKey(fileName), parsed.buffer, parsed.mimeType);
      } catch (error) {
        try {
          fs.unlinkSync(filePath);
        } catch (cleanupError) {
          // The failed upload is not exposed through a course record.
        }
        console.error("COS course video upload failed", error);
        sendJson(res, 503, { error: "视频云端保存暂时未完成，请稍后重试。" });
        return;
      }
    }
    recordUsage(session, "admin.course.video.upload", {
      name: safeFileName(body.name || fileName),
      size: parsed.buffer.length,
      mimeType: parsed.mimeType,
    });
    sendJson(res, 200, {
      ok: true,
      uploaded: true,
      name: safeFileName(body.name || fileName),
      size: parsed.buffer.length,
      videoUrl: getCourseVideoPath(fileName),
      videoStorage: cosStorage.active ? "tencent-cos" : "local",
      videoExists: true,
      uploadedAt: new Date().toISOString(),
      storagePersistent: persistentStorageConfigured(),
      storageNote: cosStorage.active
        ? "视频已保存到公司腾讯云私有 COS，并通过后端鉴权播放。"
        : "视频已保存到当前后端实例；重新部署可能清空文件，请配置腾讯云 COS。",
    });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    sendJson(res, 500, { error: "课程视频上传暂时未完成，请稍后重试。" });
  }
}

function cleanupExpiredCourseVideoUploads() {
  const cutoff = Date.now() - MP_COURSE_VIDEO_UPLOAD_TTL_MS;
  courseVideoUploads.forEach((upload, uploadId) => {
    if (Number(upload.updatedAt || upload.createdAt || 0) >= cutoff) return;
    try {
      if (upload.tempPath && fs.existsSync(upload.tempPath)) fs.unlinkSync(upload.tempPath);
    } catch (error) {
      console.warn("Unable to clean expired course upload", uploadId, error.message);
    }
    courseVideoUploads.delete(uploadId);
  });
}

function getCourseVideoUpload(uploadId) {
  const safeId = String(uploadId || "").trim();
  if (!/^[a-zA-Z0-9_-]{12,120}$/.test(safeId)) return null;
  return courseVideoUploads.get(safeId) || null;
}

function removeCourseVideoUpload(uploadId, removeFile = true) {
  const upload = getCourseVideoUpload(uploadId);
  if (!upload) return false;
  if (removeFile) {
    try {
      if (fs.existsSync(upload.tempPath)) fs.unlinkSync(upload.tempPath);
    } catch (error) {
      console.warn("Unable to remove incomplete course upload", uploadId, error.message);
    }
  }
  courseVideoUploads.delete(uploadId);
  return true;
}

async function handleAdminCourseVideoInit(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有课程视频上传权限。" });
    return;
  }
  try {
    cleanupExpiredCourseVideoUploads();
    const body = JSON.parse((await readBody(req)) || "{}");
    const name = safeFileName(body.name || "course-video.mp4", "course-video.mp4");
    const nameExt = path.extname(name).toLowerCase();
    const mimeType = normalizeBookingText(body.mimeType || body.type || contentTypeForExt(nameExt), 80);
    const size = Number(body.size || 0);
    const ext = fileExtensionFromMime(mimeType, name).toLowerCase();
    if (!Number.isSafeInteger(size) || size <= 0) {
      sendJson(res, 400, { error: "无法读取视频大小，请重新选择文件。" });
      return;
    }
    if (!/^video\//i.test(mimeType) || ![".mp4", ".mov", ".m4v"].includes(ext)) {
      sendJson(res, 400, { error: "课程视频仅支持 mp4、mov、m4v。" });
      return;
    }
    if (size > MP_MAX_COURSE_VIDEO_BYTES) {
      sendJson(res, 413, {
        error: `单个视频不能超过 ${Math.round(MP_MAX_COURSE_VIDEO_BYTES / 1024 / 1024)}MB；更长的正式课程请使用云点播链接。`,
      });
      return;
    }
    fs.mkdirSync(MP_COURSE_VIDEO_DIR, { recursive: true });
    const uploadId = createRecordId("course_upload");
    const tempPath = path.join(MP_COURSE_VIDEO_DIR, `${uploadId}.part`);
    fs.writeFileSync(tempPath, Buffer.alloc(0), { flag: "wx" });
    const now = Date.now();
    courseVideoUploads.set(uploadId, {
      uploadId,
      name,
      mimeType,
      ext,
      size,
      received: 0,
      tempPath,
      storageKey: getSessionStorageKey(session),
      createdAt: now,
      updatedAt: now,
    });
    sendJson(res, 200, {
      ok: true,
      uploadId,
      size,
      chunkSize: MP_COURSE_VIDEO_CHUNK_BYTES,
      maxBytes: MP_MAX_COURSE_VIDEO_BYTES,
      storagePersistent: persistentStorageConfigured(),
    });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    console.error("Course video upload init failed", error);
    sendJson(res, 500, { error: "视频上传任务暂时未建立，请稍后重试。" });
  }
}

async function handleAdminCourseVideoChunk(req, res, url) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有课程视频上传权限。" });
    return;
  }
  const uploadId = url.searchParams.get("uploadId") || "";
  const upload = getCourseVideoUpload(uploadId);
  if (!upload || upload.storageKey !== getSessionStorageKey(session)) {
    sendJson(res, 404, { error: "上传任务已失效，请重新选择视频。" });
    return;
  }
  try {
    const offset = Number(url.searchParams.get("offset") || 0);
    if (!Number.isSafeInteger(offset) || offset !== upload.received) {
      sendJson(res, 409, { error: "上传分片顺序不一致，请重新上传。", expectedOffset: upload.received });
      return;
    }
    const chunk = await readBuffer(req, MP_COURSE_VIDEO_CHUNK_BYTES);
    if (!chunk.length) {
      sendJson(res, 400, { error: "视频分片为空，请重试。" });
      return;
    }
    if (upload.received + chunk.length > upload.size || upload.received + chunk.length > MP_MAX_COURSE_VIDEO_BYTES) {
      removeCourseVideoUpload(uploadId);
      sendJson(res, 413, { error: "上传内容超过声明的视频大小，请重新选择文件。" });
      return;
    }
    fs.appendFileSync(upload.tempPath, chunk);
    upload.received += chunk.length;
    upload.updatedAt = Date.now();
    sendJson(res, 200, {
      ok: true,
      uploadId,
      received: upload.received,
      size: upload.size,
      progress: Math.min(100, Math.round((upload.received / upload.size) * 100)),
    });
  } catch (error) {
    console.error("Course video chunk failed", error);
    sendJson(res, error.message === "Payload too large" ? 413 : 500, {
      error: error.message === "Payload too large" ? "单个上传分片过大，请重新上传。" : "视频分片上传中断，可重新尝试。",
    });
  }
}

async function handleAdminCourseVideoComplete(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有课程视频上传权限。" });
    return;
  }
  try {
    const body = JSON.parse((await readBody(req)) || "{}");
    const upload = getCourseVideoUpload(body.uploadId);
    if (!upload || upload.storageKey !== getSessionStorageKey(session)) {
      sendJson(res, 404, { error: "上传任务已失效，请重新选择视频。" });
      return;
    }
    const stat = fs.statSync(upload.tempPath);
    if (upload.received !== upload.size || stat.size !== upload.size) {
      sendJson(res, 409, {
        error: "视频尚未完整上传，请等待进度达到 100%。",
        received: upload.received,
        size: upload.size,
      });
      return;
    }
    const fileName = `${createRecordId("course_video")}${upload.ext}`;
    const filePath = path.join(MP_COURSE_VIDEO_DIR, fileName);
    if (cosStorage.active) {
      try {
        await cosStorage.putFile(courseVideoCosKey(fileName), upload.tempPath, upload.mimeType);
      } catch (error) {
        console.error("COS chunked course video upload failed", error);
        sendJson(res, 503, { error: "视频已接收，但云端保存暂时未完成，请点击重试。" });
        return;
      }
    }
    fs.renameSync(upload.tempPath, filePath);
    courseVideoUploads.delete(upload.uploadId);
    recordUsage(session, "admin.course.video.upload", {
      name: upload.name,
      size: upload.size,
      mimeType: upload.mimeType,
      chunked: true,
    });
    const storagePersistent = persistentStorageConfigured();
    sendJson(res, 200, {
      ok: true,
      uploaded: true,
      name: upload.name,
      size: upload.size,
      videoUrl: getCourseVideoPath(fileName),
      videoStorage: cosStorage.active ? "tencent-cos" : "local",
      videoExists: true,
      uploadedAt: new Date().toISOString(),
      storagePersistent,
      storageNote: cosStorage.active
        ? "视频已保存到公司腾讯云私有 COS，并通过后端鉴权播放。"
        : storagePersistent
          ? "视频已保存到外部持久化目录。"
          : "视频已保存到当前实例；重新部署可能清空文件，请配置腾讯云 COS。",
    });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    console.error("Course video completion failed", error);
    sendJson(res, 500, { error: "视频已上传但暂时未完成保存，请稍后重试。" });
  }
}

async function handleAdminCourseVideoAbort(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有课程视频上传权限。" });
    return;
  }
  try {
    const body = JSON.parse((await readBody(req)) || "{}");
    const upload = getCourseVideoUpload(body.uploadId);
    if (upload && upload.storageKey !== getSessionStorageKey(session)) {
      sendJson(res, 403, { error: "不能取消其他账号的上传任务。" });
      return;
    }
    removeCourseVideoUpload(body.uploadId);
    sendJson(res, 200, { ok: true, aborted: true });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    sendJson(res, 500, { error: "上传任务暂时未取消，请稍后重试。" });
  }
}

async function handleAdminCourseVideoDelete(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有课程视频删除权限。" });
    return;
  }

  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    const courseId = normalizeBookingText(body.courseId || "", 80);
    const submittedVideoUrl = normalizeLongText(body.videoUrl || "", 300);
    const fileName = getLocalCourseVideoFile(submittedVideoUrl);
    let courseDetached = false;

    if (courseId) {
      const course = readCourseRecords().find((item) => item.id === courseId);
      if (!course) {
        sendJson(res, 404, { error: "课程不存在或已删除。" });
        return;
      }
      const savedVideoUrl = String(course.videoUrl || "");
      const sameLocalFile = fileName && getLocalCourseVideoFile(savedVideoUrl) === fileName;
      const sameExternalUrl = !fileName && submittedVideoUrl && savedVideoUrl === submittedVideoUrl;
      if (sameLocalFile || sameExternalUrl) {
        writeCourseRecord({ ...course, videoUrl: "", updatedAt: new Date().toISOString() });
        courseDetached = true;
      }
    }

    const fileDeleted = fileName ? await deleteCourseVideoFileIfUnused(fileName) : false;
    recordUsage(session, "admin.course.video.delete", { courseId, courseDetached, fileDeleted });
    sendJson(res, 200, {
      ok: true,
      courseDetached,
      fileDeleted,
      externalLinkDetached: Boolean(courseDetached && !fileName),
    });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    sendJson(res, 500, { error: "课程视频删除暂时未完成，请稍后重试。" });
  }
}

async function handleAdminCourseDelete(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有课程删除权限。" });
    return;
  }

  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    const id = normalizeBookingText(body.id || "", 80);
    if (!id) {
      sendJson(res, 400, { error: "缺少课程标识。" });
      return;
    }
    const course = readCourseRecords().find((item) => item.id === id);
    if (!course) {
      sendJson(res, 404, { error: "课程不存在或已删除。" });
      return;
    }
    const fileName = getLocalCourseVideoFile(course.videoUrl);
    writeCourseRecord({ id, deleted: true, deletedAt: new Date().toISOString() });
    const fileDeleted = body.deleteVideo !== false && fileName ? await deleteCourseVideoFileIfUnused(fileName) : false;
    recordUsage(session, "admin.course.delete", { id, fileDeleted });
    sendJson(res, 200, { ok: true, deletedId: id, fileDeleted });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    sendJson(res, 500, { error: "课程删除暂时未完成，请稍后重试。" });
  }
}

function handleCourseStudents(req,res) {
  const session=requireSession(req,res);if(!session)return;
  if(!isAdminSession(session)){sendJson(res,403,{error:"需要课程管理权限。"});return;}
  const users=new Map();
  for(const row of [...readJsonlFile(MP_REGISTERED_USERS_FILE),...buildAdminMessageConversations(),...readJsonlFile(MP_PROFILES_FILE)]) {
    if(!row.storageKey)continue;
    const key=String(row.storageKey),previous=users.get(key)||{};
    const phone=String(row.phone||row.contact||'').replace(/\D/g,'');
    users.set(key,{storageKey:key,name:normalizeBookingText(row.name||row.studentName||previous.name||'微信用户',40),school:normalizeBookingText(row.school||previous.school||'',80),major:normalizeBookingText(row.major||previous.major||'',80),contactHint:phone.length>=7?`尾号${phone.slice(-4)}`:previous.contactHint||''});
  }
  sendJson(res,200,{ok:true,records:[...users.values()].sort((a,b)=>a.name.localeCompare(b.name,'zh-CN')),notice:'从已登录登记、提交资料或联系过客服的账号中选择。历史未登记用户重新登录或使用一次功能后会出现；未填姓名的账号请核对账号标识。勾选后需保存课程才生效。'});
}

async function handleAdminCourses(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有课程管理权限。" });
    return;
  }
  const records = await Promise.all(readCourseRecords().map(async (course) => {
    const item = sanitizeCourse(course, session, true, req);
    if (item.videoFileName && item.videoStorage !== "bundled" && cosStorage.active) {
      try {
        const remote = await cosStorage.head(courseVideoCosKey(item.videoFileName));
        item.videoStorage = remote.exists ? "tencent-cos" : "local";
        item.videoExists = remote.exists || fs.existsSync(path.join(MP_COURSE_VIDEO_DIR, item.videoFileName));
        item.videoSize = remote.size || item.videoSize;
        item.storageVerified = true;
        if (!item.videoExists) {
          item.hasVideo = false;
          item.videoUrl = "";
          item.videoPreviewUrl = "";
        }
      } catch (_) {
        item.videoStorage = "unverified";
        item.storageVerified = false;
      }
    }
    return item;
  }));
  sendJson(res, 200, {
    ok: true,
    synchronized: true,
    synchronizationNote: "电脑后台与小程序课程管理使用同一后端和同一课程数据源。刷新后可看到另一端的最新修改。",
    storagePersistent: persistentStorageConfigured(),
    storageNote: cosStorage.active
      ? "新上传视频写入公司私有 COS；内置示范视频仍在后端。每门课标注实际来源，COS 状态经读取核验。"
      : externalPersistentDataDirConfigured()
        ? "课程数据与本地视频已使用外部持久化目录。"
        : "当前未配置持久化存储：重新部署可能清空本地上传的视频与业务数据。",
    records,
  });
}

async function handleMaterialUpload(req, res) {
  const session = requireSession(req, res);
  if (!session) return;

  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    const file = body.file || {};
    const parsed = parseDataUrl(file.content);
    if (!parsed) {
      sendJson(res, 400, { error: "上传文件内容格式不正确，请重新选择文件。" });
      return;
    }
    if (parsed.buffer.length > MP_MAX_STORED_FILE_BYTES) {
      sendJson(res, 413, { error: "文件过大，请压缩到 12MB 内后再上传。" });
      return;
    }

    const id = createRecordId("up");
    const storageKey = getSessionStorageKey(session);
    const originalName = safeFileName(file.name || "申请材料");
    const ext = fileExtensionFromMime(parsed.mimeType, originalName);
    const storedName = `${id}${ext}`;
    const userDir = path.join(MP_STUDENT_UPLOAD_DIR, storageKey);
    fs.mkdirSync(userDir, { recursive: true });
    const localFilePath = path.join(userDir, storedName);
    fs.writeFileSync(localFilePath, parsed.buffer);
    const objectKey = `student-materials/${storageKey}/${storedName}`;
    if (cosStorage.active) {
      try {
        await cosStorage.putBuffer(objectKey, parsed.buffer, parsed.mimeType);
      } catch (error) {
        try {
          fs.unlinkSync(localFilePath);
        } catch (cleanupError) {
          // The failed upload is not added to metadata, so the temporary local copy remains unreachable.
        }
        console.error("COS material upload failed", error);
        sendJson(res, 503, { error: "资料云端保存暂时未完成，请稍后重试。" });
        return;
      }
    }

    const record = {
      id,
      category: normalizeBookingText(body.category || "申请材料", 40),
      usage: normalizeBookingText(body.usage || "", 80),
      trainingConsent: body.trainingConsent === true,
      name: originalName,
      mimeType: parsed.mimeType,
      size: parsed.buffer.length,
      storedName,
      relativePath: path.join(storageKey, storedName).replace(/\\/g, "/"),
      objectKey: cosStorage.active ? objectKey : "",
      storageProvider: cosStorage.active ? "tencent-cos" : "local",
      studentName: normalizeBookingText(body.studentName || "", 40),
      user: {
        openid: maskOpenid(session.openid),
        storageKey,
      },
      createdAt: new Date().toISOString(),
    };
    appendJsonlRecord(MP_UPLOADS_FILE, record);
    recordUsage(session, "material.upload", { category: record.category, size: record.size });
    sendJson(res, 200, {
      ok: true,
      record: {
        id: record.id,
        category: record.category,
        name: record.name,
        size: record.size,
        createdAt: record.createdAt,
      },
    });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    if (/Payload too large/i.test(error.message || "")) {
      sendJson(res, 413, { error: "上传文件过大，请减少文件数量或压缩后再试。" });
      return;
    }
    sendJson(res, 500, { error: "材料上传暂时未完成，请稍后重试。" });
  }
}

function sanitizeUploadForAdmin(record) {
  return {
    id: record.id,
    category: record.category,
    usage: record.usage || "",
    trainingConsent: record.trainingConsent === true,
    name: record.name,
    mimeType: record.mimeType,
    size: record.size,
    studentName: record.studentName || "",
    createdAt: record.createdAt,
    user: record.user || {},
    contentStored: Boolean(record.objectKey || record.relativePath),
    storageProvider: record.storageProvider || (record.objectKey ? "tencent-cos" : "local"),
  };
}

function sanitizeUploadForUser(record) {
  return {
    id: record.id,
    category: record.category,
    usage: record.usage || "",
    trainingConsent: record.trainingConsent === true,
    name: record.name,
    mimeType: record.mimeType,
    size: record.size,
    createdAt: record.createdAt,
    contentStored: Boolean(record.objectKey || record.relativePath),
  };
}

function getUploadRecord(id) {
  return readJsonlFile(MP_UPLOADS_FILE).find((record) => record.id === id) || null;
}

function resolveStoredUploadPath(record) {
  const uploadRoot = path.resolve(MP_STUDENT_UPLOAD_DIR);
  const relativePath = String(record?.relativePath || "").replace(/\\/g, "/");
  if (!relativePath || relativePath.split("/").includes("..")) return "";
  const filePath = path.resolve(uploadRoot, ...relativePath.split("/").filter(Boolean));
  if (!(filePath === uploadRoot || filePath.startsWith(`${uploadRoot}${path.sep}`))) return "";
  return filePath;
}

function storedUploadObjectKey(record) {
  const explicit = String(record?.objectKey || "").replace(/\\/g, "/");
  if (explicit && !explicit.split("/").includes("..")) return explicit;
  const relativePath = String(record?.relativePath || "").replace(/\\/g, "/");
  if (!relativePath || relativePath.split("/").includes("..")) return "";
  return `student-materials/${relativePath}`;
}

async function sendStoredUpload(req, res, id, adminRequired = false) {
  const session = requireSession(req, res);
  if (!session) return;
  const record = getUploadRecord(id);
  const ownsRecord = Boolean(record?.user?.storageKey && record.user.storageKey === getSessionStorageKey(session));
  if (!record || (adminRequired ? !isAdminSession(session) : !ownsRecord && !isAdminSession(session))) {
    sendJson(res, 404, { error: "未找到可访问的资料文件。" });
    return;
  }
  const safeName = safeFileName(record.name || "申请材料");
  const objectKey = storedUploadObjectKey(record);
  if (cosStorage.active && objectKey) {
    try {
      const body = await cosStorage.getBuffer(objectKey);
      res.writeHead(200, {
        "Content-Type": record.mimeType || "application/octet-stream",
        "Content-Length": body.length,
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}`,
        "Cache-Control": "private, no-store",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Authorization",
      });
      res.end(body);
      return;
    } catch (error) {
      if (!cosStorage.isMissingObject(error)) {
        console.error("COS material download failed", error);
        sendJson(res, 503, { error: "资料云端读取暂时不可用，请稍后重试。" });
        return;
      }
    }
  }
  const filePath = resolveStoredUploadPath(record);
  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    sendJson(res, 404, { error: "资料文件不存在或已迁移，请联系管理员。" });
    return;
  }
  const stat = fs.statSync(filePath);
  res.writeHead(200, {
    "Content-Type": record.mimeType || "application/octet-stream",
    "Content-Length": stat.size,
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    "Cache-Control": "private, no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization",
  });
  fs.createReadStream(filePath).pipe(res);
}

function handleUserUploads(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  const storageKey = getSessionStorageKey(session);
  const records = readJsonlFile(MP_UPLOADS_FILE)
    .filter((record) => record?.user?.storageKey === storageKey)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .slice(0, 100);
  sendJson(res, 200, {
    ok: true,
    count: records.length,
    records: records.map(sanitizeUploadForUser),
  });
}

async function handleDeleteMaterial(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    const id = normalizeBookingText(body.id || body.uploadId, 100);
    const records = readJsonlFile(MP_UPLOADS_FILE);
    const record = records.find((item) => item.id === id);
    if (!record || record?.user?.storageKey !== getSessionStorageKey(session)) {
      sendJson(res, 404, { error: "未找到当前账号的资料记录。" });
      return;
    }
    const objectKey = storedUploadObjectKey(record);
    if (cosStorage.active && objectKey) {
      try {
        await cosStorage.remove(objectKey);
      } catch (error) {
        console.error("COS material delete failed", error);
        sendJson(res, 503, { error: "资料云端删除暂时未完成，请稍后重试。" });
        return;
      }
    }
    const nextRecords = records.filter((item) => item.id !== id);
    if (!writeJsonlFile(MP_UPLOADS_FILE, nextRecords)) {
      sendJson(res, 500, { error: "资料记录删除失败，请稍后重试。" });
      return;
    }
    const filePath = resolveStoredUploadPath(record);
    if (filePath && fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch (error) {
        console.warn("资料文件删除失败:", error.message);
      }
    }
    recordUsage(session, "material.delete", { category: record.category || "" });
    sendJson(res, 200, { ok: true, message: "资料已删除。" });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    sendJson(res, 500, { error: "资料删除暂时未完成，请稍后重试。" });
  }
}

function handleAdminUploads(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有资料库查看权限。" });
    return;
  }
  const records = readJsonlFile(MP_UPLOADS_FILE)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .slice(0, 200);
  sendJson(res, 200, {
    ok: true,
    count: records.length,
    records: records.map(sanitizeUploadForAdmin),
    privacyNote: "仅管理员可见学生资料记录；前端不展示 openid 原文，避免信息泄露。",
  });
}

function sanitizeCustomerMessage(record = {}) {
  return {
    id: normalizeBookingText(record.id, 100),
    direction: record.direction === "staff" ? "staff" : "user",
    content: normalizeLongText(repairMojibake(record.content), 1000),
    senderLabel: normalizeBookingText(record.senderLabel || (record.direction === "staff" ? "留德小栈客服" : "我"), 40),
    createdAt: record.createdAt || "",
    reviewOrderId: record.direction==="staff"&&/^svc_[0-9a-f-]{36}$/.test(record.reviewOrderId||"")?record.reviewOrderId:"",
  };
}

function getMessageSenderLabel(session) {
  const roles = getSessionRoles(session);
  if (roles.isTeacher) return "留德小栈老师";
  if (roles.isOwner) return "留德小栈负责人";
  if (roles.isPlatformAdmin) return "留德小栈客服";
  if (roles.isAdminWeb) return "留德小栈后台";
  return "留德小栈客服";
}

function buildAdminMessageConversations() {
  const records = readJsonlFile(MP_MESSAGES_FILE)
    .filter((record) => record?.user?.storageKey)
    .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")))
    .slice(-2000);
  const profileMap = new Map(
    readJsonlFile(MP_PROFILES_FILE)
      .filter((profile) => profile?.storageKey)
      .map((profile) => [profile.storageKey, sanitizeProfile(profile)])
  );
  const groups = new Map();
  records.forEach((record) => {
    const storageKey = String(record.user.storageKey || "");
    if (!groups.has(storageKey)) {
      const profile = profileMap.get(storageKey) || {};
      groups.set(storageKey, {
        storageKey,
        studentName: normalizeBookingText(record.studentName || profile.name || "微信用户", 40),
        contact: normalizeBookingText(record.contact || profile.contact, 80),
        school: normalizeBookingText(record.school || profile.school, 80),
        major: normalizeBookingText(record.major || profile.major, 80),
        applicationLevel: normalizeBookingText(record.applicationLevel || profile.applicationLevel, 20),
        messages: [],
        lastMessageAt: "",
      });
    }
    const conversation = groups.get(storageKey);
    const message=sanitizeCustomerMessage(record);
    if(message.direction==='user')message.senderLabel=conversation.studentName||'学生';
    conversation.messages.push(message);
    conversation.lastMessageAt = record.createdAt || conversation.lastMessageAt;
  });
  return Array.from(groups.values())
    .map((conversation) => ({ ...conversation, messages: conversation.messages.slice(-100) }))
    .sort((a, b) => String(b.lastMessageAt || "").localeCompare(String(a.lastMessageAt || "")))
    .slice(0, 200);
}

function handleUserMessages(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  const storageKey = getSessionStorageKey(session);
  const profile = sanitizeProfile(getUserProfile(session) || {});
  const records = readJsonlFile(MP_MESSAGES_FILE)
    .filter((record) => record?.user?.storageKey === storageKey)
    .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")))
    .slice(-200)
    .map(sanitizeCustomerMessage);
  sendJson(res, 200, {
    ok: true,
    records,
    count: records.length,
    profile,
    complete: isProfileComplete(profile),
    missingFields: getProfileMissingFields(profile),
    identityBindingNote: "客服会话已绑定当前微信账号的学生资料，无需重复填写。",
    privacyNote: "消息仅当前微信账号和具有内部管理权限的人员可见。请勿发送银行卡密码、验证码等敏感信息。",
  });
}

async function handleUserMessageSend(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    const content = normalizeLongText(repairMojibake(body.content), 1000);
    if (!content) {
      sendJson(res, 400, { error: "请填写需要咨询的内容。" });
      return;
    }
    const profile = sanitizeProfile(getUserProfile(session) || {});
    const record = {
      id: createRecordId("msg"),
      direction: "user",
      content: body.channel==="after_sales" ? "【售后】"+content : content,
      channel: body.channel==="after_sales" ? "after_sales" : "consult",
      senderLabel: "我",
      studentName: profile.name,
      contact: profile.contact,
      school: profile.school,
      major: profile.major,
      applicationLevel: profile.applicationLevel,
      user: {
        storageKey: getSessionStorageKey(session),
        openid: maskOpenid(session.openid),
      },
      createdAt: new Date().toISOString(),
    };
    if (!appendJsonlRecord(MP_MESSAGES_FILE, record)) {
      sendJson(res, 500, { error: "消息暂时未能保存，请稍后重试。" });
      return;
    }
    recordUsage(session, "message.user.send", { length: content.length });
    const notification = await sendCustomerMessageWebhookNotifications(record);
    sendJson(res, 200, {
      ok: true,
      record: sanitizeCustomerMessage(record),
      notification,
      message: notification.notified ? "消息已发送，老师已收到企业微信提醒。" : "消息已发送，老师会在后台查看并回复。",
    });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    sendJson(res, 500, { error: "消息发送暂时未完成，请稍后重试。" });
  }
}

function handleAdminMessages(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有客服消息查看权限。" });
    return;
  }
  const conversations = buildAdminMessageConversations();
  recordUsage(session, "admin.messages.view", { count: conversations.length });
  sendJson(res, 200, {
    ok: true,
    count: conversations.length,
    conversations,
    privacyNote: "客服消息仅用于留学咨询服务，不展示微信 openid 原文，请勿向无关人员转发。",
  });
}

async function handleAdminMessageReply(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有客服消息回复权限。" });
    return;
  }
  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    const storageKey = normalizeBookingText(body.storageKey, 32);
    const content = normalizeLongText(repairMojibake(body.content), 1000);
    const previousRecords = readJsonlFile(MP_MESSAGES_FILE);
    const previous = previousRecords.find((record) => record?.user?.storageKey === storageKey);
    if (!/^[a-f0-9]{16}$/i.test(storageKey) || !previous) {
      sendJson(res, 404, { error: "未找到该用户的客服会话。" });
      return;
    }
    if (!content) {
      sendJson(res, 400, { error: "请填写回复内容。" });
      return;
    }
    const record = {
      id: createRecordId("msg"),
      direction: "staff",
      content,
      senderLabel: getMessageSenderLabel(session),
      studentName: normalizeBookingText(previous.studentName || "微信用户", 40),
      contact: normalizeBookingText(previous.contact, 80),
      school: normalizeBookingText(previous.school, 80),
      major: normalizeBookingText(previous.major, 80),
      applicationLevel: normalizeBookingText(previous.applicationLevel, 20),
      user: { storageKey },
      createdAt: new Date().toISOString(),
    };
    if (!appendJsonlRecord(MP_MESSAGES_FILE, record)) {
      sendJson(res, 500, { error: "回复暂时未能保存，请稍后重试。" });
      return;
    }
    recordUsage(session, "admin.message.reply", { storageKey, length: content.length });
    sendJson(res, 200, { ok: true, record: sanitizeCustomerMessage(record), message: "回复已发送。" });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    sendJson(res, 500, { error: "回复发送暂时未完成，请稍后重试。" });
  }
}

function summarizeUsageRecords(records) {
  const actionMap = new Map();
  const userMap = new Set();
  const today = getBookingDateKey();
  let todayCount = 0;
  records.forEach((record) => {
    const action = record.action || "unknown";
    actionMap.set(action, (actionMap.get(action) || 0) + 1);
    if (record.user?.storageKey) userMap.add(record.user.storageKey);
    if (String(record.createdAt || "").slice(0, 10) === today) todayCount += 1;
  });
  const actions = Array.from(actionMap.entries())
    .map(([action, count]) => ({ action, count }))
    .sort((a, b) => b.count - a.count || a.action.localeCompare(b.action));
  return {
    total: records.length,
    todayCount,
    activeUsers: userMap.size,
    actions,
  };
}

function buildAdminStats() {
  const bookings = readBookingRecords();
  const uploads = readJsonlFile(MP_UPLOADS_FILE);
  const profiles = readJsonlFile(MP_PROFILES_FILE);
  const courses = readCourseRecords();
  const messages = readJsonlFile(MP_MESSAGES_FILE);
  const usage = readJsonlFile(MP_USAGE_FILE).filter((record) => !["admin", "test"].includes(record.actorType) && !String(record.action || "").startsWith("admin.")).sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  const activeBookings = bookings.filter(isActiveBooking);
  const today = getBookingDateKey();
  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    measurementNote: "统计来自实际保存的记录；使用次数为登录用户事件数，不是人数。活跃用户按账号去重，排除标记为管理/测试的事件；未登录浏览不计入，历史未标记身份的事件可能含内部测试。课程总数含已建档未上传课程。",
    summary: {
      bookings: bookings.length,
      activeBookings: activeBookings.length,
      todayBookings: activeBookings.filter((booking) => booking.date === today).length,
      uploads: uploads.length,
      profiles: profiles.length,
      courses: courses.length,
      publishedCourses: courses.filter((course) => course.status === "published").length,
      messages: messages.length,
      messageConversations: new Set(messages.map((message) => message?.user?.storageKey).filter(Boolean)).size,
      usage: usage.length,
      activeUsers: summarizeUsageRecords(usage).activeUsers,
    },
    usage: summarizeUsageRecords(usage),
    recentUsage: usage.slice(0, 60).map((record) => ({
      id: record.id,
      action: record.action,
      detail: record.detail || {},
      user: record.user || {},
      createdAt: record.createdAt,
    })),
    recentBookings: bookings
      .slice()
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
      .slice(0, 10)
      .map(sanitizeBookingForAdmin),
    privacyNote: "统计页面仅展示脱敏 openid 与 storageKey，用于运营分析，不展示微信 openid 原文。",
  };
}

function handleAdminStats(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有使用统计查看权限。" });
    return;
  }
  recordUsage(session, "admin.stats.view");
  sendJson(res, 200, buildAdminStats());
}

async function handleUsageEvent(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    recordUsage(session, body.action || "client.event", body.detail || {});
    sendJson(res, 200, { ok: true });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    sendJson(res, 500, { error: "使用记录暂时未保存，请稍后重试。" });
  }
}

function handleGetProfile(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  const profile = getUserProfile(session);
  const roles = getSessionRoles(session);
  const sanitized = sanitizeProfile(profile || {});
  const missingFields = getProfileMissingFields(sanitized);
  sendJson(res, 200, {
    ok: true,
    profile: sanitized,
    locked: Boolean(profile?.lockedAt),
    complete: missingFields.length === 0,
    requiresOnboarding: !roles.isAdmin && missingFields.length > 0,
    missingFields,
    ...roles,
    user: {
      openid: maskOpenid(session.openid),
      storageKey: createUserStorageKey(session.openid),
      ...roles,
    },
    bindingNote: "学生资料只需填写一次，预约和客服会自动使用；提交后如需修改，请联系顾问处理。",
  });
}

async function handleSaveProfile(req, res) {
  const session = requireSession(req, res);
  if (!session) return;

  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    const existing = getUserProfile(session);
    const existingProfile = sanitizeProfile(existing || {});
    const submittedProfile = sanitizeProfile(body);
    if (!isValidProfilePhone(submittedProfile.phone)) {
      sendJson(res, 400, { error: "手机号格式不正确，请填写可联系的手机号（可含国际区号）。" });
      return;
    }
    if (!isValidProfileEmail(submittedProfile.email)) {
      sendJson(res, 400, { error: "邮箱格式不正确，请检查后重新填写。" });
      return;
    }
    if (existing?.lockedAt && isProfileComplete(existingProfile)) {
      sendJson(res, 409, {
        ok: false,
        locked: true,
        complete: true,
        error: "个人信息已提交并锁定，如需修改请联系顾问。",
        profile: existingProfile,
      });
      return;
    }
    if (existing?.lockedAt) {
      const changedLockedField = PROFILE_REQUIRED_FIELDS.find(
        (field) => existingProfile[field] && submittedProfile[field] && submittedProfile[field] !== existingProfile[field]
      );
      if (changedLockedField) {
        sendJson(res, 409, {
          ok: false,
          locked: true,
          complete: false,
          error: `${PROFILE_FIELD_LABELS[changedLockedField]}已锁定，本次只能补充缺失资料。`,
          profile: existingProfile,
          missingFields: getProfileMissingFields(existingProfile),
        });
        return;
      }
    }
    const mergedProfile = {};
    PROFILE_SAVE_FIELDS.forEach((field) => {
      mergedProfile[field] = existing?.lockedAt ? existingProfile[field] || submittedProfile[field] : submittedProfile[field];
    });
    const missingFields = getProfileMissingFields(mergedProfile);
    if (missingFields.length) {
      sendJson(res, 400, {
        error: `请补充${missingFields.map((field) => PROFILE_FIELD_LABELS[field]).join("、")}后再提交。`,
        missingFields,
        profile: sanitizeProfile({ ...existingProfile, ...mergedProfile }),
      });
      return;
    }
    const profile = upsertProfile(session, {
      ...mergedProfile,
      lockedAt: existing?.lockedAt || new Date().toISOString(),
      completedAt: new Date().toISOString(),
    });
    recordUsage(session, "profile.lock", { complete: true, legacySupplement: Boolean(existing?.lockedAt) });
    sendJson(res, 200, {
      ok: true,
      locked: true,
      complete: true,
      profile: sanitizeProfile(profile),
      message: "学生资料已绑定当前微信账号，预约和客服将自动使用。",
    });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    sendJson(res, 500, { error: "个人信息暂时未保存，请稍后重试。" });
  }
}

async function handleBindCompanyAccount(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  sendJson(res, 410, {
    error: "该入口已下线。公司收款账户不会由学生填写，也不会展示在小程序中；收费上线后统一使用微信支付。",
  });
}

function handleAdminExport(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有数据导出权限。" });
    return;
  }
  const bookings = readBookingRecords().map(sanitizeBookingForAdmin);
  const uploads = readJsonlFile(MP_UPLOADS_FILE).map(sanitizeUploadForAdmin);
  const profiles = readJsonlFile(MP_PROFILES_FILE).map((profile) => ({
    storageKey: profile.storageKey,
    openid: maskOpenid(profile.openid),
    ...sanitizeProfile(profile),
  }));
  const courses = readCourseRecords().map((course) => sanitizeCourse(course, session, true, req));
  const usage = readJsonlFile(MP_USAGE_FILE).slice(-1000);
  const messages = readJsonlFile(MP_MESSAGES_FILE).slice(-2000).map((record) => ({
    storageKey: record?.user?.storageKey || "",
    ...sanitizeCustomerMessage(record),
  }));
  const paymentOrders = paymentService.listOrders();
  sendJson(res, 200, {
    ok: true,
    exportedAt: new Date().toISOString(),
    summary: {
      bookings: bookings.length,
      uploads: uploads.length,
      profiles: profiles.length,
      courses: courses.length,
      usage: usage.length,
      messages: messages.length,
      paymentOrders: paymentOrders.length,
    },
    bookings,
    uploads,
    profiles,
    courses,
    usage,
    messages,
    paymentOrders,
    privacyNote: "导出数据只保留脱敏 openid 和 storageKey，不包含微信 openid 原文。",
  });
}

function requiresPaidRecommendationCount(session, body) {
  const requested = Number(body.recommendationCount || 6);
  return (
    session.mode === "user" &&
    !MP_FREE_RECOMMENDATION_COUNTS.includes(requested) &&
    !getEffectiveEntitlements(session).recommendationCount
  );
}

async function handleRecommend(req, res) {
  const session = requireSession(req, res);
  if (!session) return;

  let body = {},testOrder=null;
  try {
    const rawBody = await readBody(req);
    body = JSON.parse(rawBody || "{}");

    if (!['number','string','undefined'].includes(typeof body?.recommendationCount) ||
        (body?.recommendationCount !== undefined && ![1,2,3,6,10].includes(Number(body.recommendationCount)))) {
      sendJson(res, 400, {error:"推荐数量无效，请重新选择。"}); return;
    }
    // Older clients request three or six results, or omit the count entirely.
    // Keep them usable without granting extra results while checkout is disabled.
    if (session.mode === "user" && !getEffectiveEntitlements(session).recommendationCount &&
        (body.recommendationCount === undefined || [3,6].includes(Number(body.recommendationCount)))) {
      body.recommendationCount = 2;
    }
    const candidate=Number(body.recommendationCount)===10?(testRecommendationOrder(session)||paidRecommendation(session)):null;
    if(wxServices.ready()&&!candidate&&Number(body.recommendationCount||6)>2&&!getEffectiveEntitlements(session).recommendationCount){sendJson(res,402,{error:'免费推荐为 2 所，请选择 2 所或查看已有订单。'});return;}
    if(candidate&&testRecommendationInFlight.has(candidate.id)){sendJson(res,409,{error:'推荐正在生成，请稍后查看。'});return;}
    if(candidate){testOrder=candidate;testRecommendationInFlight.add(candidate.id);}
    if (!testOrder && requiresPaidRecommendationCount(session, body)) {
      sendJson(res, 402, {
        error: "更多推荐数量暂未对当前微信号开放。",
        paymentRequired: true,
        feature: "recommendationCount",
      });
      return;
    }

    const payload = await localEngine.createRecommendation(body);
    if(Array.isArray(payload.recommendations))payload.recommendations=payload.recommendations.slice(0,Number(body.recommendationCount||6));
    if(testOrder){
      if(!(payload.recommendations?.length>2&&payload.recommendations.length<=10)){sendJson(res,200,{...payload,notice:'未获得更多匹配项，本次权益已保留。'});return;}
      if(testOrder.testMode)await serviceOrders.useTestRecommendation(getSessionStorageKey(session),testOrder.id,payload.recommendations);
      else await serviceOrders.change(testOrder.id,o=>{
        if(o.status!=='PAID'||o.owner!==getSessionStorageKey(session))throw new Error('Order changed');
        o.status='DELIVERED';o.recommendationResult=payload.recommendations;
      });
    }
    recordUsage(session, "recommendation.generate", {
      count: Array.isArray(payload.recommendations) ? payload.recommendations.length : 0,
      hasTranscript: Boolean(body.transcriptFile || body.transcriptRows?.length || body.transcriptText),
    });
    sendJson(res, 200, testOrder?.testMode?{...payload,internalTest:true}:payload);
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    if (/Payload too large/i.test(error.message || "")) {
      sendJson(res, 413, { error: "上传文件过大，请减少文件数量、压缩照片，或改传清晰 PDF 后再试。" });
      return;
    }
    if(testOrder){sendJson(res,error.statusCode||503,{error:error.statusCode?error.message:'模拟推荐暂未完成，本次次数未使用。'});return;}
    const fallback = buildFallbackRecommendation(body, error);
    recordUsage(session, "recommendation.fallback", {
      count: Array.isArray(fallback.recommendations) ? fallback.recommendations.length : 0,
      reason: Number(error.statusCode || 0) ? `status-${Number(error.statusCode)}` : "engine-fallback",
    });
    sendJson(res, 200, fallback);
  } finally {if(testOrder)testRecommendationInFlight.delete(testOrder.id);}
}

async function handleTranscriptPreview(req, res) {
  const session = requireSession(req, res);
  if (!session) return;

  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    const payload = await localEngine.createTranscriptPreview(body);
    recordUsage(session, "transcript.preview", {
      rows: payload.recognizedCourseCount || 0,
      ok: payload.recognitionStatus === "needs_review",
    });
    sendJson(res, 200, payload);
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    if (/Payload too large/i.test(error.message || "")) {
      sendJson(res, 413, { error: "上传文件过大，请减少文件数量、压缩照片，或改传清晰 PDF 后再试。" });
      return;
    }
    sendJson(res, 200, {
      ok: false,
      rows: [
        {
          course: "待校对课程",
          grade: "",
          credits: "",
          term: "",
          note: "请通过手动课程表补充关键课程后继续推荐",
        },
      ],
      transcriptSummary: {
        confidence: "低",
        summary: "请通过手动课程表或匹配度调查表补充关键学习信息。",
        sensitiveHidden: false,
        privacyNote: "政治敏感课程/人物信息会自动隐藏，不进入对外展示和推荐报告；院校匹配仍可继续进行。",
        preview: "",
        methods: [],
        keywords: [],
      },
      files: [],
    });
  }
}

function handleMaterialAccess(req, res) {
  const session = requireSession(req, res);
  if (!session) return;

  if (MP_DOCUMENT_DOWNLOAD_FREE || getEffectiveEntitlements(session).materialAssistant) {
    sendJson(res, 200, {
      allowed: true,
      freeDuringLaunch: MP_DOCUMENT_DOWNLOAD_FREE,
      paymentStatus: MP_DOCUMENT_DOWNLOAD_FREE ? "free-launch" : "entitled",
      message: MP_DOCUMENT_DOWNLOAD_FREE
        ? "当前上线初期，德语/英语结构初稿、Word 和水印 PDF 下载免费；人工翻译、逐校改写和专业审校可联系文书老师。"
        : "当前账号已开通文书工具。",
    });
    return;
  }

  sendJson(res, 402, {
    allowed: false,
    paymentRequired: true,
    feature: "materialAssistant",
    error: "当前账号可使用文书免费预览。",
  });
}

async function handleMaterialDraft(req, res) {
  const session = requireSession(req, res);
  if (!session) return;

  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    verifyCvTimeline(body);
    const fullAccess = MP_DOCUMENT_DOWNLOAD_FREE || getEffectiveEntitlements(session).materialAssistant;
    const previewDraft = body.toolKey === "cv" ? cvPreview : letterPreview;
    const visibleDraft = result => fullAccess ? result : ({
      ok:true, draft:previewDraft(result.draft,body.language), preview:true,
      translationComplete:result.translationComplete, foreignLanguageReady:result.foreignLanguageReady
    });
    if (OFFLINE_DOCUMENT_TRANSLATION) {
      if (body.translationProvider !== "offline") {
        sendJson(res, 409, { error: "当前小程序版本尚不支持新版文书翻译，请在微信中更新小程序后重试；已填写内容仍保留。" });
        return;
      }
      const now = Date.now();
      for (const [id, job] of offlineDraftJobs) if (now - job.createdAt > 15 * 60 * 1000) offlineDraftJobs.delete(id);
      if ([...offlineDraftJobs.values()].filter((job) => job.status === "pending").length >= 5) {
        sendJson(res, 429, { error: "免费翻译队列已满，请稍后再试；当前填写内容不会丢失。" });
        return;
      }
      const jobId = crypto.randomBytes(18).toString("hex");
      const job = { id: jobId, owner: session.openid, status: "pending", createdAt: now, result: null, error: null };
      offlineDraftJobs.set(jobId, job);
      offlineDraftQueue = offlineDraftQueue.then(async () => {
        try {
          job.result = visibleDraft(await offlineDocumentTranslator.generate({ ...body, translationProvider: "offline" }, session.openid));
          job.status = "complete";
          recordUsage(session, "document.generate", { toolKey: body.toolKey, language: body.language, translationComplete: job.result.translationComplete });
        } catch (error) {
          job.error = error.statusCode ? error.message : "免费翻译暂未完成，请稍后重试；已填写内容仍保留。";
          job.status = "failed";
        }
      });
      sendJson(res, 202, { ok: true, jobId, status: "pending", pollAfterMs: 2500 });
      return;
    }
    const payload = await generateDocumentDraft(body, session.openid);
    recordUsage(session, "document.generate", { toolKey: body.toolKey, language: body.language, translationComplete: payload.translationComplete });
    sendJson(res, 200, visibleDraft(payload));
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    sendJson(res, error.statusCode || 502, { error: error.statusCode ? error.message : "材料初稿暂未生成，请检查必填内容后重试。" });
  }
}

function handleOfflineDraftJob(req, res, url) {
  const session = requireSession(req, res);
  if (!session) return;
  const jobId = decodeURIComponent(url.pathname.slice("/api/mp/document-draft-jobs/".length));
  const job = offlineDraftJobs.get(jobId);
  if (!job || job.owner !== session.openid) {
    sendJson(res, 404, { error: "生成任务不存在或已过期。" });
    return;
  }
  sendJson(res, 200, { status: job.status, ...(job.status === "complete" ? { result: job.result } : {}), ...(job.status === "failed" ? { error: job.error } : {}) });
}

function pdfTextHex(value) {
  return Array.from(String(value || ""))
    .map((char) => {
      const code = char.codePointAt(0);
      if (code <= 0xffff) return code.toString(16).padStart(4, "0");
      const adjusted = code - 0x10000;
      const high = 0xd800 + (adjusted >> 10);
      const low = 0xdc00 + (adjusted & 0x3ff);
      return `${high.toString(16).padStart(4, "0")}${low.toString(16).padStart(4, "0")}`;
    })
    .join("");
}

function pdfLatinHex(value) {
  return Buffer.from(String(value || ""), "latin1").toString("hex");
}

function splitPdfFontRuns(value) {
  const runs = [];
  for (const char of String(value || "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ")) {
    const font = char.codePointAt(0) <= 0xff ? "F2" : "F1";
    const current = runs[runs.length - 1];
    if (current && current.font === font) {
      current.text += char;
    } else {
      runs.push({ font, text: char });
    }
  }
  return runs;
}

function pdfMixedTextOperators(value, fontSize) {
  return splitPdfFontRuns(value).map((run) => {
    const hex = run.font === "F2" ? pdfLatinHex(run.text) : pdfTextHex(run.text);
    return `/${run.font} ${fontSize} Tf <${hex}> Tj`;
  });
}

function pdfCharacterUnits(char) {
  return /[\u0000-\u00ff]/.test(char) ? 0.55 : 1;
}

function pdfLineUnits(value) {
  return Array.from(String(value || "")).reduce((sum, char) => sum + pdfCharacterUnits(char), 0);
}

function wrapPdfText(value, maxUnits = 40) {
  const result = [];
  String(value || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .forEach((paragraph) => {
      if (!paragraph) {
        result.push("");
        return;
      }
      let line = "";
      let units = 0;
      let pendingSpace = "";
      const tokens = paragraph.match(/\s+|[\u0000-\u00ff]+|[^\u0000-\u00ff]/gu) || [];
      for (const token of tokens) {
        if (/^\s+$/u.test(token)) {
          pendingSpace = line ? " " : "";
          continue;
        }
        let segment = `${pendingSpace}${token}`;
        let segmentUnits = pdfLineUnits(segment);
        if (line && units + segmentUnits > maxUnits) {
          result.push(line.trimEnd());
          line = "";
          units = 0;
          segment = token;
          segmentUnits = pdfLineUnits(segment);
        }
        if (segmentUnits <= maxUnits) {
          line += segment;
          units += segmentUnits;
          pendingSpace = "";
          continue;
        }
        for (const char of segment) {
          const charUnits = pdfCharacterUnits(char);
          if (line && units + charUnits > maxUnits) {
            result.push(line.trimEnd());
            line = "";
            units = 0;
          }
          line += char;
          units += charUnits;
        }
        pendingSpace = "";
      }
      result.push(line.trimEnd());
    });
  return result;
}

function paginatePdfText(value, maxUnits = 40, linesPerPage = 40) {
  const pages = [];
  let page = [];
  const paragraphs = String(value || "").replace(/\r\n/g, "\n").split("\n");
  for (const paragraph of paragraphs) {
    let lines = wrapPdfText(paragraph, maxUnits);
    if (lines.length > linesPerPage) {
      if (page.length) {
        pages.push(page);
        page = [];
      }
      while (lines.length > linesPerPage) {
        pages.push(lines.slice(0, linesPerPage));
        lines = lines.slice(linesPerPage);
      }
    } else if (page.length && page.length + lines.length > linesPerPage) {
      pages.push(page);
      page = [];
    }
    page.push(...lines);
  }
  if (page.length || !pages.length) pages.push(page);
  return pages;
}

function formatDocumentDateTime(date = new Date()) {
  const options = {
    timeZone: DOCUMENT_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  };
  let parts;
  try {
    parts = new Intl.DateTimeFormat("zh-CN", options).formatToParts(date);
  } catch (error) {
    parts = new Intl.DateTimeFormat("zh-CN", { ...options, timeZone: "Asia/Shanghai" }).formatToParts(date);
  }
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}年${Number(values.month)}月${Number(values.day)}日 ${values.hour}:${values.minute}:${values.second}（北京时间）`;
}

function formatDocumentDateTimeForLanguage(date = new Date(), language = "zh") {
  if (language === "zh") return formatDocumentDateTime(date);
  const locale = language === "de" ? "de-DE" : "en-GB";
  const formatted = new Intl.DateTimeFormat(locale, {
    timeZone: DOCUMENT_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return language === "de" ? `${formatted} (China Standard Time)` : `${formatted} (China Standard Time)`;
}

function documentFooterText(language, generatedAtText) {
  if (language === "de") {
    return `Vorlagenbasierter Entwurf vom ${generatedAtText}; nicht ungeprüft einreichen. Fakten, Eigennamen, Studiengang, Vorgaben, Wortgrenze und Sprache vor der Bewerbung selbst oder fachlich prüfen.`;
  }
  if (language === "en") {
    return `Template-organized draft generated on ${generatedAtText}; do not submit unchecked. Verify facts, proper names, programme details, prompts, word limits and language before applying.`;
  }
  return `本文件生成于 ${generatedAtText}，仅为模板整理的申请初稿，不能未经检查直接提交。申请前请核对事实、专有名词、目标项目、官网题目、字数和语言，建议由文书老师审核。`;
}

function readJpegDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    offset += 2;
    if (marker === 0xd8 || marker === 0xd9) continue;
    if (offset + 2 > buffer.length) break;
    const length = buffer.readUInt16BE(offset);
    if (length < 2 || offset + length > buffer.length) break;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return {
        height: buffer.readUInt16BE(offset + 3),
        width: buffer.readUInt16BE(offset + 5),
      };
    }
    offset += length;
  }
  return null;
}

function createLegacyWatermarkedPdf(title, content, watermark, generatedAtText = formatDocumentDateTime(), language = "zh") {
  const objects = [null];
  const addObject = (value) => {
    objects.push(value);
    return objects.length - 1;
  };
  const catalogId = addObject("");
  const pagesId = addObject("");
  const cidFontId = addObject(
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>"
  );
  const fontId = addObject(
    `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [${cidFontId} 0 R] >>`
  );
  const latinFontId = addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const opacityId = addObject("<< /Type /ExtGState /ca 0.08 /CA 0.08 >>");
  let logoId = 0;
  let logoDimensions = null;
  try {
    if (fs.existsSync(DOCUMENT_LOGO_PATH)) {
      const logo = fs.readFileSync(DOCUMENT_LOGO_PATH);
      logoDimensions = readJpegDimensions(logo);
      if (logoDimensions?.width && logoDimensions?.height) {
        logoId = addObject(
          Buffer.concat([
            Buffer.from(
              `<< /Type /XObject /Subtype /Image /Width ${logoDimensions.width} /Height ${logoDimensions.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${logo.length} >>\nstream\n`,
              "ascii"
            ),
            logo,
            Buffer.from("\nendstream", "ascii"),
          ])
        );
      }
    }
  } catch (error) {
    logoId = 0;
    logoDimensions = null;
  }
  const titleLines = wrapPdfText(title, 28);
  const linesPerPage = 40;
  const pages = [];
  const chunks = paginatePdfText(content, 42, linesPerPage);
  chunks.forEach((chunk, pageIndex) => {
    const commands = ["q", "/GS1 gs"];
    if (logoId && logoDimensions) {
      const logoWidth = 248;
      const logoHeight = Math.round((logoWidth * logoDimensions.height) / logoDimensions.width);
      const logoX = Math.round((595 - logoWidth) / 2);
      const logoY = Math.round((842 - logoHeight) / 2) - 24;
      commands.push(`${logoWidth} 0 0 ${logoHeight} ${logoX} ${logoY} cm`, "/Im1 Do");
    } else {
      commands.push("0.82 0.57 -0.57 0.82 115 420 cm", "BT", ...pdfMixedTextOperators(watermark, 48), "ET");
    }
    commands.push("Q", "0.122 0.345 0.655 rg");
    let y = 802;
    titleLines.slice(0, 2).forEach((line) => {
      const titleSize = 17;
      const titleX = Math.max(48, Math.round((595 - pdfLineUnits(line) * titleSize) / 2));
      commands.push("BT", `1 0 0 1 ${titleX} ${y} Tm`, ...pdfMixedTextOperators(line, titleSize), "ET");
      y -= 22;
    });
    commands.push("0.122 0.345 0.655 RG", "1.4 w", `48 ${y + 6} m 547 ${y + 6} l S`, "0.6 w", `48 ${y + 2} m 547 ${y + 2} l S`);
    y -= 22;
    commands.push("0.09 0.14 0.23 rg");
    chunk.forEach((line) => {
      commands.push("BT", `1 0 0 1 48 ${y} Tm`, ...pdfMixedTextOperators(line || " ", 11), "ET");
      y -= 15;
    });
    const footerText = documentFooterText(language, generatedAtText);
    const footerLines = wrapPdfText(footerText, 72).slice(0, 2);
    commands.push("0.36 0.42 0.51 rg", "0.5 w", "48 55 m 547 55 l S");
    footerLines.forEach((line, index) => {
      commands.push("BT", `1 0 0 1 48 ${43 - index * 9} Tm`, ...pdfMixedTextOperators(line, 6.5), "ET");
    });
    const pageLabel = `${pageIndex + 1} / ${chunks.length}`;
    const pageX = Math.round((595 - pdfLineUnits(pageLabel) * 8) / 2);
    commands.push("BT", `1 0 0 1 ${pageX} 18 Tm`, ...pdfMixedTextOperators(pageLabel, 8), "ET");
    const contentBuffer = Buffer.from(commands.join("\n"), "ascii");
    const streamId = addObject(Buffer.concat([
      Buffer.from(`<< /Length ${contentBuffer.length} >>\nstream\n`, "ascii"),
      contentBuffer,
      Buffer.from("\nendstream", "ascii"),
    ]));
    const xObjectResources = logoId ? ` /XObject << /Im1 ${logoId} 0 R >>` : "";
    const pageId = addObject(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R /F2 ${latinFontId} 0 R >> /ExtGState << /GS1 ${opacityId} 0 R >>${xObjectResources} >> /Contents ${streamId} 0 R >>`
    );
    pages.push(pageId);
  });
  objects[catalogId] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId] = `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((id) => `${id} 0 R`).join(" ")}] >>`;

  const output = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "binary")];
  const offsets = [0];
  let length = output[0].length;
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = length;
    const prefix = Buffer.from(`${id} 0 obj\n`, "ascii");
    const body = Buffer.isBuffer(objects[id]) ? objects[id] : Buffer.from(String(objects[id]), "ascii");
    const suffix = Buffer.from("\nendobj\n", "ascii");
    output.push(prefix, body, suffix);
    length += prefix.length + body.length + suffix.length;
  }
  const xrefOffset = length;
  const xref = ["xref", `0 ${objects.length}`, "0000000000 65535 f "];
  for (let id = 1; id < objects.length; id += 1) {
    xref.push(`${String(offsets[id]).padStart(10, "0")} 00000 n `);
  }
  xref.push("trailer", `<< /Size ${objects.length} /Root ${catalogId} 0 R >>`, "startxref", String(xrefOffset), "%%EOF");
  output.push(Buffer.from(`${xref.join("\n")}\n`, "ascii"));
  return Buffer.concat(output);
}

function normalizeMatchingPdfText(value, maxLength = 1800) {
  const original = String(value || "")
    .replace(/\r\n?/g, "\n")
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)\s]+\)/gi, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\*{1,3}/g, "")
    .replace(/(^|\n)(\s*-\s*)#{1,6}\s*/g, "$1$2")
    .replace(/(^|\n)\s*#{1,6}\s*/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (original.length <= maxLength) return normalizeLongText(original, maxLength);
  const candidate = original.slice(0, Math.max(1, maxLength - 1));
  const lastBoundary = Math.max(
    candidate.lastIndexOf("。"),
    candidate.lastIndexOf("；"),
    candidate.lastIndexOf(". "),
    candidate.lastIndexOf("; "),
    candidate.lastIndexOf("\n")
  );
  const cutAt = lastBoundary >= Math.floor(maxLength * 0.58) ? lastBoundary + 1 : candidate.length;
  return `${normalizeLongText(candidate.slice(0, cutAt).trimEnd(), maxLength - 1)}…`;
}

function normalizeMatchingPdfList(value, maxItems = 8, maxLength = 320) {
  const source = Array.isArray(value) ? value : value ? [value] : [];
  return source
    .map((item) => normalizeMatchingPdfText(item, maxLength))
    .filter(Boolean)
    .slice(0, maxItems);
}

function normalizeMatchingPdfData(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rawProfile = value.profile && typeof value.profile === "object" ? value.profile : {};
  const recommendations = (Array.isArray(value.recommendations) ? value.recommendations : [])
    .slice(0, 10)
    .map((item, index) => {
      const source = item && typeof item === "object" ? item : {};
      const matchPercent = Number(source.matchPercent);
      return {
        rank: Number.isFinite(Number(source.rank)) ? Math.max(1, Math.round(Number(source.rank))) : index + 1,
        university: normalizeMatchingPdfText(source.university, 180),
        schoolName: normalizeMatchingPdfText(source.schoolName, 120),
        city: normalizeMatchingPdfText(source.cityDisplay || source.city, 120),
        tags: normalizeMatchingPdfList(source.tags, 6, 80),
        program: normalizeMatchingPdfText(source.program, 260),
        degree: normalizeMatchingPdfText(source.degree, 60),
        projectOverview: normalizeMatchingPdfText(source.projectOverview, 1600),
        programRequirements: normalizeMatchingPdfText(source.programRequirements, 1600),
        courseEvaluation: normalizeMatchingPdfText(source.courseEvaluation || source.reason, 2200),
        matchPercent: Number.isFinite(matchPercent) ? Math.max(0, Math.min(100, Math.round(matchPercent))) : null,
        matchLevel: normalizeMatchingPdfText(source.matchLevel || source.evaluation, 80),
        evidenceScore: Number.isFinite(Number(source.evidenceScore))
          ? Math.max(0, Math.min(100, Math.round(Number(source.evidenceScore))))
          : null,
        improvementSuggestions: normalizeMatchingPdfText(source.improvementSuggestions, 1800),
      };
    })
    .filter((item) => item.university || item.program);
  if (!recommendations.length) return null;
  return {
    profile: {
      name: normalizeMatchingPdfText(rawProfile.name, 80),
      school: normalizeMatchingPdfText(rawProfile.school, 120),
      major: normalizeMatchingPdfText(rawProfile.major, 120),
      targetDegree: normalizeMatchingPdfText(rawProfile.targetDegree, 60),
      targetField: normalizeMatchingPdfText(rawProfile.targetField, 120),
      gpa: normalizeMatchingPdfText(rawProfile.gpa, 60),
      language: normalizeMatchingPdfText(rawProfile.language, 100),
    },
    summary: normalizeMatchingPdfText(value.summary, 500),
    recommendations,
  };
}

function matchingPdfCellLines(value, width, fontSize) {
  const maxUnits = Math.max(4, (width - 8) / fontSize);
  return wrapPdfText(normalizeMatchingPdfText(value, 2600) || "-", maxUnits);
}

function matchingPdfCells(item) {
  const school = [
    item.schoolName && item.schoolName !== item.university ? item.schoolName : "",
    item.university,
    item.city ? `城市：${item.city}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const tags = item.tags.length ? item.tags.join("\n") : "普通大学";
  const program = [item.program, item.degree].filter(Boolean).join("\n");
  const rating = [
    item.matchLevel || "初步候选",
    item.matchPercent === null ? "" : `${item.matchPercent}%`,
    item.evidenceScore === null ? "" : `证据 ${item.evidenceScore}/100`,
  ]
    .filter(Boolean)
    .join("\n");
  return [
    school,
    tags,
    program,
    item.projectOverview || "根据已提交的专业、课程与目标方向整理，具体项目介绍请以院校官网为准。",
    item.programRequirements || "请逐项核对学历背景、先修课程、语言、申请时间和材料要求。",
    item.courseEvaluation || "课程信息已纳入初步匹配，正式申请前仍需人工复核。",
    rating,
    item.improvementSuggestions || "建议补充课程描述，并由顾问核对项目官网要求。",
  ];
}

function createLegacyMatchingTablePdf(title, matchingData, watermark, generatedAtText = formatDocumentDateTime()) {
  const pageWidth = 842;
  const pageHeight = 595;
  const marginX = 40;
  const footerBottom = 34;
  const headerHeight = 26;
  const bodyFontSize = 6.8;
  const bodyLineHeight = 8.6;
  const cellPadding = 4;
  const columns = [
    { title: "学校", width: 66 },
    { title: "学校标签", width: 58 },
    { title: "专业名称", width: 86 },
    { title: "项目介绍", width: 128 },
    { title: "项目要求", width: 102 },
    { title: "课程评估", width: 130 },
    { title: "推荐评级", width: 60 },
    { title: "补充信息 / 提升建议", width: 132 },
  ];
  const fixedColumns = new Set([0, 1, 2, 6]);
  const objects = [null];
  const addObject = (value) => {
    objects.push(value);
    return objects.length - 1;
  };
  const catalogId = addObject("");
  const pagesId = addObject("");
  const cidFontId = addObject(
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>"
  );
  const fontId = addObject(
    `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [${cidFontId} 0 R] >>`
  );
  const latinFontId = addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const opacityId = addObject("<< /Type /ExtGState /ca 0.055 /CA 0.055 >>");
  let logoId = 0;
  let logoDimensions = null;
  try {
    if (fs.existsSync(DOCUMENT_LOGO_PATH)) {
      const logo = fs.readFileSync(DOCUMENT_LOGO_PATH);
      logoDimensions = readJpegDimensions(logo);
      if (logoDimensions?.width && logoDimensions?.height) {
        logoId = addObject(
          Buffer.concat([
            Buffer.from(
              `<< /Type /XObject /Subtype /Image /Width ${logoDimensions.width} /Height ${logoDimensions.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${logo.length} >>\nstream\n`,
              "ascii"
            ),
            logo,
            Buffer.from("\nendstream", "ascii"),
          ])
        );
      }
    }
  } catch (error) {
    logoId = 0;
    logoDimensions = null;
  }

  const pages = [];
  let state = null;
  const beginPage = (firstPage) => {
    const commands = ["q", "/GS1 gs"];
    if (logoId && logoDimensions) {
      const logoWidth = 260;
      const logoHeight = Math.round((logoWidth * logoDimensions.height) / logoDimensions.width);
      const logoX = Math.round((pageWidth - logoWidth) / 2);
      const logoY = Math.round((pageHeight - logoHeight) / 2) - 10;
      commands.push(`${logoWidth} 0 0 ${logoHeight} ${logoX} ${logoY} cm`, "/Im1 Do");
    } else {
      commands.push("0.88 0.48 -0.48 0.88 268 235 cm", "BT", ...pdfMixedTextOperators(watermark, 42), "ET");
    }
    commands.push("Q");
    let tableTop;
    if (firstPage) {
      commands.push("0.07 0.30 0.56 rg", "BT", "1 0 0 1 40 555 Tm", ...pdfMixedTextOperators(title, 16), "ET");
      commands.push(
        "0.33 0.39 0.47 rg",
        "BT",
        "1 0 0 1 40 537 Tm",
        ...pdfMixedTextOperators("基于您提交的信息、成绩与课程资料生成的院校专业候选表（规则匹配）", 8),
        "ET"
      );
      const profile = matchingData.profile || {};
      const profileLine = [profile.name, profile.school, profile.major].filter(Boolean).join(" / ") || "申请人资料待补充";
      const targetLine = [
        profile.gpa ? `GPA: ${profile.gpa}` : "",
        profile.language ? `语言: ${profile.language}` : "",
        [profile.targetDegree, profile.targetField].filter(Boolean).join(" "),
      ]
        .filter(Boolean)
        .join(" · ");
      const profileX = Math.max(520, Math.round(pageWidth - 40 - pdfLineUnits(profileLine) * 7));
      const targetX = Math.max(520, Math.round(pageWidth - 40 - pdfLineUnits(targetLine) * 7));
      commands.push("0.30 0.35 0.42 rg", "BT", `1 0 0 1 ${profileX} 555 Tm`, ...pdfMixedTextOperators(profileLine, 7), "ET");
      commands.push("BT", `1 0 0 1 ${targetX} 544 Tm`, ...pdfMixedTextOperators(targetLine, 7), "ET");
      commands.push("0.08 0.39 0.78 RG", "1.2 w", "40 528 m 802 528 l S");
      tableTop = 516;
    } else {
      tableTop = 557;
    }
    commands.push("0.94 0.96 0.98 rg", `${marginX} ${tableTop - headerHeight} 762 ${headerHeight} re f`);
    commands.push("0.67 0.75 0.84 RG", "0.45 w");
    let x = marginX;
    columns.forEach((column) => {
      commands.push(`${x} ${tableTop} m ${x} ${tableTop - headerHeight} l S`);
      commands.push(
        "0.07 0.30 0.56 rg",
        "BT",
        `1 0 0 1 ${x + cellPadding} ${tableTop - 17} Tm`,
        ...pdfMixedTextOperators(column.title, 7.4),
        "ET"
      );
      x += column.width;
    });
    commands.push(`${x} ${tableTop} m ${x} ${tableTop - headerHeight} l S`);
    commands.push(`${marginX} ${tableTop} m ${pageWidth - marginX} ${tableTop} l S`);
    commands.push(`${marginX} ${tableTop - headerHeight} m ${pageWidth - marginX} ${tableTop - headerHeight} l S`);
    return {
      commands,
      currentY: tableTop - headerHeight,
      rowCount: 0,
    };
  };
  const finishPage = () => {
    if (!state) return;
    pages.push(state.commands);
    state = null;
  };
  const startContinuationPage = () => {
    finishPage();
    state = beginPage(false);
  };
  const drawRow = (lineGroups, rowHeight, alternate) => {
    const top = state.currentY;
    const bottom = top - rowHeight;
    if (alternate) state.commands.push("0.985 0.991 0.997 rg", `${marginX} ${bottom} 762 ${rowHeight} re f`);
    state.commands.push("0.78 0.83 0.89 RG", "0.35 w");
    let x = marginX;
    lineGroups.forEach((lines, columnIndex) => {
      state.commands.push(`${x} ${top} m ${x} ${bottom} l S`);
      const color =
        columnIndex === 6
          ? "0.02 0.45 0.43 rg"
          : columnIndex === 1
            ? "0.66 0.39 0.02 rg"
            : "0.12 0.17 0.24 rg";
      lines.forEach((line, lineIndex) => {
        const y = top - cellPadding - bodyFontSize - lineIndex * bodyLineHeight;
        if (y <= bottom + 2) return;
        state.commands.push(
          color,
          "BT",
          `1 0 0 1 ${x + cellPadding} ${y} Tm`,
          ...pdfMixedTextOperators(line || " ", bodyFontSize),
          "ET"
        );
      });
      x += columns[columnIndex].width;
    });
    state.commands.push(`${x} ${top} m ${x} ${bottom} l S`);
    state.commands.push(`${marginX} ${bottom} m ${pageWidth - marginX} ${bottom} l S`);
    state.currentY = bottom;
    state.rowCount += 1;
  };

  state = beginPage(true);
  matchingData.recommendations.forEach((item, itemIndex) => {
    const cellValues = matchingPdfCells(item);
    const allLines = cellValues.map((value, index) => matchingPdfCellLines(value, columns[index].width, bodyFontSize));
    const maxLines = Math.max(...allLines.map((lines) => lines.length), 1);
    let offset = 0;
    while (offset < maxLines) {
      let availableLines = Math.floor((state.currentY - footerBottom - cellPadding * 2) / bodyLineHeight);
      if (availableLines < 5) {
        startContinuationPage();
        availableLines = Math.floor((state.currentY - footerBottom - cellPadding * 2) / bodyLineHeight);
      }
      const remaining = maxLines - offset;
      const take = Math.max(1, Math.min(remaining, availableLines));
      let groups = allLines.map((lines, index) => {
        if (offset > 0 && fixedColumns.has(index)) {
          if (index === 0) {
            return matchingPdfCellLines(`${cellValues[index]}\n（续）`, columns[index].width, bodyFontSize);
          }
          return lines;
        }
        return lines.slice(offset, offset + take);
      });
      let segmentLines = Math.max(...groups.map((lines) => lines.length), 1);
      let rowHeight = Math.max(24, segmentLines * bodyLineHeight + cellPadding * 2);
      if (rowHeight > state.currentY - footerBottom && state.rowCount > 0) {
        startContinuationPage();
        availableLines = Math.floor((state.currentY - footerBottom - cellPadding * 2) / bodyLineHeight);
        const adjustedTake = Math.max(1, Math.min(remaining, availableLines));
        groups = allLines.map((lines, index) => {
          if (offset > 0 && fixedColumns.has(index)) {
            if (index === 0) {
              return matchingPdfCellLines(`${cellValues[index]}\n（续）`, columns[index].width, bodyFontSize);
            }
            return lines;
          }
          return lines.slice(offset, offset + adjustedTake);
        });
        segmentLines = Math.max(...groups.map((lines) => lines.length), 1);
        rowHeight = Math.max(24, segmentLines * bodyLineHeight + cellPadding * 2);
      }
      drawRow(groups, Math.min(rowHeight, state.currentY - footerBottom), itemIndex % 2 === 1);
      offset += take;
      if (offset < maxLines) startContinuationPage();
    }
  });
  finishPage();

  const pageIds = [];
  pages.forEach((commands, pageIndex) => {
    const footerNotice =
      "规则匹配 · 分数由背景、课程与项目条件规则比对得出，并非录取概率，不保证申请成功；具体条件与日期以官网核验为准。";
    commands.push("0.37 0.43 0.51 rg");
    commands.push("BT", "1 0 0 1 40 17 Tm", ...pdfMixedTextOperators(footerNotice, 6.2), "ET");
    const pageLabel = `Page ${pageIndex + 1} of ${pages.length}`;
    const pageX = Math.round(pageWidth - 40 - pdfLineUnits(pageLabel) * 6.4);
    commands.push("BT", `1 0 0 1 ${pageX} 17 Tm`, ...pdfMixedTextOperators(pageLabel, 6.4), "ET");
    if (pageIndex === pages.length - 1) {
      const generated = `生成时间：${generatedAtText} · 表格版式：${MATCHING_PDF_LAYOUT_VERSION}`;
      commands.push("BT", "1 0 0 1 40 7 Tm", ...pdfMixedTextOperators(generated, 5.4), "ET");
    }
    const contentBuffer = Buffer.from(commands.join("\n"), "ascii");
    const streamId = addObject(
      Buffer.concat([
        Buffer.from(`<< /Length ${contentBuffer.length} >>\nstream\n`, "ascii"),
        contentBuffer,
        Buffer.from("\nendstream", "ascii"),
      ])
    );
    const xObjectResources = logoId ? ` /XObject << /Im1 ${logoId} 0 R >>` : "";
    const pageId = addObject(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 ${fontId} 0 R /F2 ${latinFontId} 0 R >> /ExtGState << /GS1 ${opacityId} 0 R >>${xObjectResources} >> /Contents ${streamId} 0 R >>`
    );
    pageIds.push(pageId);
  });
  objects[catalogId] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId] = `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] >>`;

  const output = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "binary")];
  const offsets = [0];
  let length = output[0].length;
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = length;
    const prefix = Buffer.from(`${id} 0 obj\n`, "ascii");
    const body = Buffer.isBuffer(objects[id]) ? objects[id] : Buffer.from(String(objects[id]), "ascii");
    const suffix = Buffer.from("\nendobj\n", "ascii");
    output.push(prefix, body, suffix);
    length += prefix.length + body.length + suffix.length;
  }
  const xrefOffset = length;
  const xref = ["xref", `0 ${objects.length}`, "0000000000 65535 f "];
  for (let id = 1; id < objects.length; id += 1) {
    xref.push(`${String(offsets[id]).padStart(10, "0")} 00000 n `);
  }
  xref.push("trailer", `<< /Size ${objects.length} /Root ${catalogId} 0 R >>`, "startxref", String(xrefOffset), "%%EOF");
  output.push(Buffer.from(`${xref.join("\n")}\n`, "ascii"));
  return Buffer.concat(output);
}

function createPdfKitDocument(options = {}) {
  if (!fs.existsSync(DOCUMENT_PDF_FONT_PATH)) {
    const error = new Error("PDF 字体资源缺失，暂时无法安全导出。");
    error.statusCode = 500;
    throw error;
  }
  const document = new PDFDocument({
    autoFirstPage: true,
    bufferPages: true,
    compress: true,
    info: {
      Title: options.title || "LIUDE XIAOZHAN",
      Author: "LIUDE XIAOZHAN",
      Subject: options.subject || "Template-organized application preparation draft",
      Creator: `LIUDE XIAOZHAN ${DOCUMENT_TEMPLATE_VERSION}`,
    },
    ...options,
  });
  document.registerFont("LiudeNoto", DOCUMENT_PDF_FONT_PATH);
  document.font("LiudeNoto");
  return document;
}

function collectPdfKitBuffer(document, render) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    document.on("data", (chunk) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);
    try {
      render(document);
      document.end();
    } catch (error) {
      reject(error);
    }
  });
}

function drawPdfKitWatermark(document, watermark) {
  const page = document.page;
  const savedX = document.x;
  const savedY = document.y;
  document.save();
  try {
    if (fs.existsSync(DOCUMENT_LOGO_PATH)) {
      const width = page.layout === "landscape" ? 250 : 220;
      document.opacity(0.05).image(DOCUMENT_LOGO_PATH, (page.width - width) / 2, (page.height - width) / 2 - 22, {
        width,
      });
    } else {
      document
        .opacity(0.055)
        .fillColor("#1f5da8")
        .font("LiudeNoto")
        .fontSize(page.layout === "landscape" ? 38 : 34)
        .rotate(-34, { origin: [page.width / 2, page.height / 2] })
        .text(watermark, 90, page.height / 2 - 20, { width: page.width - 180, align: "center" });
    }
  } finally {
    document.restore();
    document.opacity(1);
    document.x = savedX;
    document.y = savedY;
  }
}

function bindPdfKitWatermark(document, watermark) {
  drawPdfKitWatermark(document, watermark);
  document.on("pageAdded", () => drawPdfKitWatermark(document, watermark));
}

function addPdfKitFooters(document, footerText, generatedAtText, layoutVersion = "portrait-document-embedded-font-v2") {
  const range = document.bufferedPageRange();
  for (let index = 0; index < range.count; index += 1) {
    document.switchToPage(range.start + index);
    const page = document.page;
    const left = page.margins.left;
    const right = page.width - page.margins.right;
    // Keep the two-line disclaimer inside the area reserved by ensurePdfKitSpace.
    // PDFKit otherwise treats it as flowing content and silently adds a page.
    const footerY = page.height - page.margins.bottom - 25;
    document.save();
    document
      .opacity(1)
      .strokeColor("#c7d6e7")
      .lineWidth(0.6)
      .moveTo(left, footerY - 10)
      .lineTo(right, footerY - 10)
      .stroke();
    document
      .font("LiudeNoto")
      .fontSize(6.2)
      .fillColor("#64748b")
      .text(footerText, left, footerY, {
        width: right - left - 86,
        height: 22,
        lineGap: 1,
        ellipsis: true,
      });
    document.text(`${index + 1} / ${range.count}`, right - 70, footerY + 4, {
      width: 70,
      align: "right",
      lineBreak: false,
    });
    document.restore();
  }
  // Retained in the signature for stable export call sites and PDF metadata.
  void generatedAtText;
  void layoutVersion;
}

function parseDocumentSections(content) {
  const result = { preamble: [], sections: [] };
  let current = null;
  String(content || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .forEach((rawLine) => {
      const line = rawLine.trim();
      if (line && isDocumentSectionHeading(line)) {
        current = { heading: line.replace(/[：:]$/, ""), lines: [] };
        result.sections.push(current);
        return;
      }
      if (current) {
        current.lines.push(line);
      } else {
        result.preamble.push(line);
      }
    });
  return result;
}

function ensurePdfKitSpace(document, neededHeight, repeatHeading) {
  const bottom = document.page.height - document.page.margins.bottom - 34;
  if (document.y + neededHeight <= bottom) return false;
  document.addPage();
  document.font("LiudeNoto");
  document.x = document.page.margins.left;
  document.y = document.page.margins.top;
  if (repeatHeading) repeatHeading();
  return true;
}

function drawPdfKitSectionHeading(document, heading, width) {
  ensurePdfKitSpace(document, 30);
  const x = document.page.margins.left;
  const y = document.y;
  document.save();
  document.roundedRect(x, y, width, 23, 2).fill("#dbe6f2");
  document.font("LiudeNoto").fontSize(10.5).fillColor("#173e6b").text(heading, x + 8, y + 6, {
    width: width - 16,
    lineBreak: false,
  });
  document.restore();
  document.y = y + 23;
}

function drawPdfKitTableRow(document, cells, widths, options = {}) {
  const x = options.x ?? document.page.margins.left;
  const startY = document.y;
  const padding = options.padding ?? 6;
  const fontSize = options.fontSize ?? 9;
  const heights = cells.map((cell, index) =>
    document.font("LiudeNoto").fontSize(fontSize).heightOfString(String(cell || "-"), {
      width: widths[index] - padding * 2,
      lineGap: options.lineGap ?? 1.5,
    })
  );
  const rowHeight = Math.max(options.minHeight ?? 24, Math.max(...heights, 0) + padding * 2);
  const totalWidth = widths.reduce((sum, width) => sum + width, 0);
  document.save();
  if (options.fill) document.rect(x, startY, totalWidth, rowHeight).fill(options.fill);
  let currentX = x;
  cells.forEach((cell, index) => {
    document
      .strokeColor(options.borderColor || "#9aa8b8")
      .lineWidth(options.borderWidth || 0.55)
      .rect(currentX, startY, widths[index], rowHeight)
      .stroke();
    document
      .font("LiudeNoto")
      .fontSize(fontSize)
      .fillColor(options.textColor || "#26384d")
      .text(String(cell || "-"), currentX + padding, startY + padding, {
        width: widths[index] - padding * 2,
        height: rowHeight - padding * 2,
        lineGap: options.lineGap ?? 1.5,
        ellipsis: true,
      });
    currentX += widths[index];
  });
  document.restore();
  document.x = x;
  document.y = startY + rowHeight;
  return rowHeight;
}

function createCvTablePdf(title, content, watermark, generatedAtText, language) {
  content = String(content || "").replace(/^\s*(?:CURRICULUM VITAE|LEBENSLAUF)\s*\n/i, "");
  const footer = documentFooterText(language, generatedAtText);
  const document = createPdfKitDocument({
    size: "A4",
    margins: { top: 44, right: 46, bottom: 58, left: 46 },
    title,
    subject: language === "de" ? "Strukturierter Lebenslauf" : "Structured curriculum vitae",
  });
  return collectPdfKitBuffer(document, (pdf) => {
    bindPdfKitWatermark(pdf, watermark);
    const usableWidth = pdf.page.width - pdf.page.margins.left - pdf.page.margins.right;
    pdf
      .font("LiudeNoto")
      .fontSize(21)
      .fillColor("#173e6b")
      .text(title, pdf.page.margins.left, 48, { width: usableWidth, align: "center" });
    pdf.moveDown(0.55);
    const parsed = parseDocumentSections(content);
    const preamble = parsed.preamble.filter(Boolean).filter((line) => !/^Erstellt am:|^Generated:/i.test(line));
    if (preamble.length) {
      pdf
        .fontSize(7.4)
        .fillColor("#5f6f82")
        .text(preamble.join(" "), pdf.page.margins.left, pdf.y, {
          width: usableWidth,
          align: "left",
          lineGap: 1,
        });
      pdf.moveDown(0.65);
    }
    parsed.sections.forEach((section) => {
      const repeatHeading = () => drawPdfKitSectionHeading(pdf, `${section.heading} · ${language === "de" ? "Fortsetzung" : "continued"}`, usableWidth);
      ensurePdfKitSpace(pdf, 52);
      drawPdfKitSectionHeading(pdf, section.heading, usableWidth);
      const lines = section.lines.filter(Boolean);
      if (/PERSÖNLICHE DATEN|PERSONAL DETAILS/i.test(section.heading)) {
        const entries = lines.map((line) => {
          const separator = line.indexOf(":");
          return separator > 0 ? [line.slice(0, separator), line.slice(separator + 1).trim()] : ["", line];
        });
        for (let index = 0; index < entries.length; index += 2) {
          const pair = entries.slice(index, index + 2);
          while (pair.length < 2) pair.push(["", ""]);
          const cells = [pair[0][0], pair[0][1], pair[1][0], pair[1][1]];
          const widths = [82, usableWidth / 2 - 82, 92, usableWidth / 2 - 92];
          pdf.fontSize(8.4);
          const estimated = Math.max(
            ...cells.map((cell, cellIndex) => pdf.heightOfString(cell || "-", { width: widths[cellIndex] - 10, lineGap: 1 }))
          ) + 10;
          ensurePdfKitSpace(pdf, estimated, repeatHeading);
          drawPdfKitTableRow(pdf, cells, widths, {
            fontSize: 8.4,
            padding: 5,
            minHeight: 25,
            fill: index % 4 === 0 ? "#f8fafc" : "",
          });
        }
        return;
      }
      const rows = require("./cv-layout").groupRows(lines);
      rows.forEach((row, index) => {
        const parsedRow = require("./cv-layout").splitPeriod(row);
        const left = parsedRow.period || (index === 0 ? (language === "de" ? "Angaben" : "Details") : "");
        const right = parsedRow.content;
        const widths = [105, usableWidth - 105];
        pdf.fontSize(8.4);
        const estimated =
          Math.max(
            pdf.heightOfString(left || "-", { width: widths[0] - 12, lineGap: 1.3 }),
            pdf.heightOfString(right || "-", { width: widths[1] - 12, lineGap: 1.3 })
          ) + 12;
        let remaining = right;
        while (remaining) {
          ensurePdfKitSpace(pdf, Math.min(estimated, 80), repeatHeading);
          pdf.fontSize(8.4);
          const available = pdf.page.height - pdf.page.margins.bottom - 34 - pdf.y - 14;
          let take = remaining.length;
          if (pdf.heightOfString(remaining, {width:widths[1]-12,lineGap:1.3}) > available) {
            let low=1, high=take;
            while(low<high) {const mid=Math.ceil((low+high)/2);if(pdf.heightOfString(remaining.slice(0,mid),{width:widths[1]-12,lineGap:1.3})<=available)low=mid;else high=mid-1;}
            take=low;
            const boundary=remaining.slice(0,take).search(/\s+\S*$/);
            if(boundary>take/2)take=boundary;
          }
          drawPdfKitTableRow(pdf, [left, remaining.slice(0,take)], widths, {fontSize:8.4,padding:6,minHeight:28,fill:index%2===1?"#fbfdff":"",lineGap:1.3});
          remaining=remaining.slice(take).trimStart();
          if(remaining) ensurePdfKitSpace(pdf, pdf.page.height, repeatHeading);
        }
      });
    });
    addPdfKitFooters(pdf, footer, generatedAtText, "cv-table-embedded-font-v2");
  });
}

function createWatermarkedPdf(title, content, watermark, generatedAtText = formatDocumentDateTime(), language = "zh", toolKey = "", pageLimit = 0) {
  if (toolKey === "cv" && ["de", "en"].includes(language)) {
    return createCvTablePdf(title, content, watermark, generatedAtText, language);
  }
  const footer = documentFooterText(language, generatedAtText);
  const document = createPdfKitDocument({
    size: "A4",
    margins: { top: 48, right: 52, bottom: 60, left: 52 },
    title,
    subject: language === "de" ? "Motivationsschreiben" : language === "en" ? "Motivation letter" : "申请材料",
  });
  return collectPdfKitBuffer(document, (pdf) => {
    bindPdfKitWatermark(pdf, watermark);
    const width = pdf.page.width - pdf.page.margins.left - pdf.page.margins.right;
    pdf
      .font("LiudeNoto")
      .fontSize(19)
      .fillColor("#173e6b")
      .text(title, pdf.page.margins.left, 48, { width, align: "center" });
    pdf
      .strokeColor("#2b6cb0")
      .lineWidth(1.25)
      .moveTo(pdf.page.margins.left, pdf.y + 7)
      .lineTo(pdf.page.width - pdf.page.margins.right, pdf.y + 7)
      .stroke();
    pdf.moveDown(1);
    const contentLines = String(content || "")
      .replace(/\r\n?/g, "\n")
      .split("\n");
    contentLines.forEach((rawLine, index) => {
        const line = rawLine.trim();
        if (!line) {
          pdf.moveDown(0.35);
          return;
        }
        if (isDocumentSectionHeading(line) || /^\d+\.\s+\S/u.test(line)) {
          // Keep a section heading with its first paragraph, not alone at the page foot.
          const nextLine = contentLines.slice(index + 1).find(value => value.trim()) || "";
          const nextHeight = pdf.font("LiudeNoto").fontSize(10.2).heightOfString(nextLine.trim(), { width, lineGap: 2.6 });
          const headingHeight = pdf.fontSize(11.2).heightOfString(line, { width, lineGap: 1 }) + 8;
          ensurePdfKitSpace(pdf, Math.min(headingHeight + nextHeight + 16,
            pdf.page.height - pdf.page.margins.top - pdf.page.margins.bottom - 34));
          pdf
            .font("LiudeNoto")
            .fontSize(11.2)
            .fillColor("#1f5da8")
            .text(line.replace(/[：:]$/, ""), { width, lineGap: 1 });
          pdf.moveDown(0.22);
          return;
        }
        const isNotice = /^(Hinweis:|Note:|说明：)/u.test(line);
        const isMeta =
          /^(Erstellt am:|Generated:|Bewerber\/in:|Applicant:|Bewerbungsniveau:|Application level:|Zielstudiengang:|Target programme:|Studiengangsspezifische Prüfung:|Programme-specific review:)/i.test(
            line
          );
        const isClosing = /^(Mit freundlichen Grüßen|Yours faithfully|Sincerely,?)$/i.test(line);
        const fontSize = isNotice ? 7.6 : isMeta ? 8.4 : 10.2;
        const color = isNotice ? "#5c6f82" : isMeta ? "#40566f" : "#223247";
        pdf.font("LiudeNoto").fontSize(fontSize);
        ensurePdfKitSpace(pdf, pdf.heightOfString(line, { width, lineGap: isNotice ? 1.5 : 2.6 }) + 16);
        pdf
          .font("LiudeNoto")
          .fontSize(fontSize)
          .fillColor(color)
          .text(line, {
            width,
            align: isClosing ? "left" : isNotice || isMeta ? "left" : "justify",
            lineGap: isNotice ? 1.5 : 2.6,
          });
        pdf.moveDown(isNotice ? 0.55 : isMeta ? 0.16 : 0.42);
      });
    if (toolKey === "motivation" && pageLimit && pdf.bufferedPageRange().count > pageLimit) {
      throw Object.assign(new Error(`内容超过所选 ${pageLimit} 页，请精简填写内容或选择两页；系统不会截断你的经历。`), { statusCode: 400 });
    }
    addPdfKitFooters(pdf, footer, generatedAtText);
  });
}

function wrapPdfKitCellText(document, value, width) {
  const lines = [];
  String(value || "-").split(/\r?\n/u).forEach(paragraph => {
    let line = "";
    const tokens = paragraph.match(/[A-Za-z\u00c0-\u024f0-9]+(?:['’-][A-Za-z\u00c0-\u024f0-9]+)*|[ \t]+|./gu) || [""];
    tokens.forEach(token => {
      if (line && document.widthOfString(line + token) > width) {
        lines.push(line.trimEnd());
        line = "";
      }
      if (!line) token = token.trimStart();
      // Only split a single word when it cannot fit in the column by itself.
      for (const character of token) {
        if (line && document.widthOfString(line + character) > width) {
          lines.push(line.trimEnd());
          line = "";
        }
        line += character;
      }
    });
    lines.push(line.trimEnd());
  });
  return lines;
}

function createMatchingTablePdf(title, matchingData, watermark, generatedAtText = formatDocumentDateTime()) {
  const columns = [
    { title: "学校", width: 66 },
    { title: "标签", width: 56 },
    { title: "专业名称", width: 84 },
    { title: "项目介绍", width: 126 },
    { title: "项目要求", width: 104 },
    { title: "课程评估", width: 130 },
    { title: "推荐评级", width: 60 },
    { title: "补充信息 / 提升建议", width: 136 },
  ];
  const document = createPdfKitDocument({
    size: "A4",
    layout: "landscape",
    margins: { top: 38, right: 40, bottom: 46, left: 40 },
    title,
    subject: "院校专业匹配报告（规则匹配）",
  });
  return collectPdfKitBuffer(document, (pdf) => {
    bindPdfKitWatermark(pdf, watermark);
    const tableWidth = columns.reduce((sum, column) => sum + column.width, 0);
    const left = pdf.page.margins.left;
    let currentY = pdf.page.margins.top;
    const drawHeader = (firstPage) => {
      pdf.font("LiudeNoto");
      if (firstPage) {
        pdf.fontSize(15).fillColor("#123f70").text(title, left, currentY, { width: 480, lineBreak: false });
        const profile = matchingData.profile || {};
        const profileLine = [profile.name, profile.school, profile.major].filter(Boolean).join(" / ") || "申请人资料待补充";
        const targetLine = [
          profile.gpa ? `GPA ${profile.gpa}` : "",
          profile.language ? `语言 ${profile.language}` : "",
          [profile.targetDegree, profile.targetField].filter(Boolean).join(" "),
        ]
          .filter(Boolean)
          .join(" · ");
        pdf.fontSize(6.8).fillColor("#4d5c6d").text(profileLine, 520, currentY, { width: 280, align: "right" });
        pdf.text(targetLine, 520, currentY + 11, { width: 280, align: "right" });
        currentY += 37;
        pdf
          .fontSize(7.4)
          .fillColor("#536579")
          .text("基于已提交的专业、课程、成绩和目标方向生成；正式申请前须核对院校官网。", left, currentY, {
            width: tableWidth,
          });
        currentY += 19;
      }
      const height = 25;
      let x = left;
      columns.forEach((column) => {
        pdf.rect(x, currentY, column.width, height).fillAndStroke("#dbe6f2", "#9badc1");
        pdf.font("LiudeNoto").fontSize(7.2).fillColor("#153e6b").text(column.title, x + 4, currentY + 7, {
          width: column.width - 8,
          height: height - 8,
          align: "center",
        });
        x += column.width;
      });
      currentY += height;
    };
    const addTablePage = () => {
      pdf.addPage();
      pdf.font("LiudeNoto");
      currentY = pdf.page.margins.top;
      drawHeader(false);
    };
    const fontSize = 6.6;
    const padding = 4;
    pdf.font("LiudeNoto").fontSize(fontSize);
    const lineHeight = pdf.currentLineHeight(true) + 1.6;
    const drawRow = (groups, alternate) => {
      const rowLines = Math.max(...groups.map((lines) => lines.length), 1);
      const rowHeight = Math.max(24, rowLines * lineHeight + padding * 2);
      let x = left;
      groups.forEach((lines, index) => {
        const fill = alternate ? "#f8fbfe" : "#ffffff";
        pdf.rect(x, currentY, columns[index].width, rowHeight).fillAndStroke(fill, "#becad7");
        const color = index === 6 ? "#087a70" : index === 1 ? "#9a5b08" : "#26384d";
        // Lines are measured with the same embedded font, so do not wrap them again.
        lines.forEach((line, lineIndex) => {
          pdf.font("LiudeNoto").fontSize(fontSize).fillColor(color).text(line || " ", x + padding, currentY + padding + lineIndex * lineHeight, {
            lineBreak: false,
          });
        });
        x += columns[index].width;
      });
      currentY += rowHeight;
    };
    drawHeader(true);
    matchingData.recommendations.forEach((item, itemIndex) => {
      const cellValues = matchingPdfCells(item);
      pdf.font("LiudeNoto").fontSize(fontSize);
      const allLines = cellValues.map((value, index) => wrapPdfKitCellText(pdf, value, columns[index].width - padding * 2));
      const maxLines = Math.max(...allLines.map((lines) => lines.length), 1);
      let offset = 0;
      while (offset < maxLines) {
        const bottom = pdf.page.height - pdf.page.margins.bottom - 24;
        let availableLines = Math.floor((bottom - currentY - padding * 2) / lineHeight);
        if (availableLines < 4) {
          addTablePage();
          availableLines = Math.floor((pdf.page.height - pdf.page.margins.bottom - 24 - currentY - padding * 2) / lineHeight);
        }
        const take = Math.max(1, Math.min(maxLines - offset, availableLines));
        const groups = allLines.map((lines, index) => {
          if (offset > 0 && index === 0 && offset >= lines.length) {
            return ["（上页学校续表）"];
          }
          return lines.slice(offset, offset + take);
        });
        drawRow(groups, itemIndex % 2 === 1);
        offset += take;
        if (offset < maxLines) addTablePage();
      }
    });
    addPdfKitFooters(
      pdf,
      "规则匹配 · 分数由背景、课程与项目条件规则比对得出，并非录取概率，不保证申请成功；具体条件与日期以官网核验为准。",
      generatedAtText,
      MATCHING_PDF_LAYOUT_VERSION
    );
  });
}

async function prepareDocumentExport(session, body) {
  const kind = ["questionnaire", "matching"].includes(body.kind) ? body.kind : "draft";
  const toolKey = body.toolKey === "cv" ? "cv" : body.toolKey === "motivation" ? "motivation" : "";
  if (kind === "draft") verifyCvTimeline(body);
  const requestedLanguage = String(body.language || "zh").trim().toLowerCase();
  const language = ["de", "en"].includes(requestedLanguage) ? requestedLanguage : "zh";
  const defaultTitle = kind === "questionnaire" ? "申请材料调查表" : kind === "matching" ? "院校专业匹配报告" : "申请文书";
  const title = normalizeBookingText(body.title || defaultTitle, 80);
  const canonicalDraft =
    kind === "draft" && toolKey && ["de", "en"].includes(language) && body.form && typeof body.form === "object"
      ? await generateDocumentDraft({ toolKey, language, form: body.form, documentTranslationConsent: body.documentTranslationConsent, translationProvider: body.translationProvider }, session.openid)
      : null;
  const rawContent = normalizeLongText(canonicalDraft?.draft || body.content || "", 30000);
  if (kind === "draft" && ["de", "en"].includes(language) && /[\u3400-\u9fff]/u.test(rawContent)) {
    const error = new Error(
      language === "de"
        ? "德语文书中仍含中文内容，系统已停止导出以避免生成乱码。请返回文书工具重新生成。"
        : "英语文书中仍含中文内容，系统已停止导出以避免生成乱码。请返回文书工具重新生成。"
    );
    error.statusCode = 400;
    throw error;
  }
  const contentLines = rawContent.replace(/\r\n?/g, "\n").split("\n");
  const titleKey = title.toLocaleLowerCase().replace(/[\s\-–—_:：]+/g, "");
  const firstLineKey = String(contentLines[0] || "").trim().toLocaleLowerCase().replace(/[\s\-–—_:：]+/g, "");
  const content =
    titleKey && firstLineKey === titleKey
      ? contentLines.slice(1).join("\n").replace(/^\n+/, "")
      : rawContent;
  const fullAccess = MP_DOCUMENT_DOWNLOAD_FREE || Boolean(getEffectiveEntitlements(session).materialAssistant);
  const preview = kind === "draft" && !fullAccess;
  const previewLength = Math.max(Math.ceil(content.length / 5), Math.min(content.length, 180));
  const previewEnding =
    language === "de"
      ? "— Ende der Vorschau: 20 % des vollständigen Dokuments —"
      : language === "en"
        ? "— End of preview: 20% of the complete document —"
        : "—— 付费前预览到此结束，仅展示完整内容前 20% ——";
  const visibleContent = !preview ? content :
    toolKey === "motivation" ? letterPreview(content, language) :
    toolKey === "cv" ? cvPreview(content, language) : `${content.slice(0, previewLength)}\n\n${previewEnding}`;
  return {
    kind,
    toolKey,
    language,
    title,
    content,
    pageLimit: toolKey === "motivation" ? Number(body.form?.pageLimit || body.pageLimit) === 1 ? 1 : 2 : 0,
    matchingData: kind === "matching" ? normalizeMatchingPdfData(body.matchingData) : null,
    preview,
    visibleContent,
    generationSource: canonicalDraft?.source || "submitted-content",
    generatedAt: new Date(),
  };
}

function isDocumentSectionHeading(line) {
  const value = String(line || "").trim();
  if (!value) return false;
  if (["SCHULBILDUNG", "PRIMARY AND SECONDARY EDUCATION", "ERLÄUTERUNG DER ZEITRÄUME", "EXPLANATION OF TIMELINE GAPS"].includes(value)) return true;
  if (/^\d+\.\s+\S/u.test(value) && value.length <= 72) return true;
  if (
    /^(动机申请信中文初稿|留德申请个人简历中文信息稿|课程描述初稿|个人与学习背景|为什么选择德国|为什么选择该专业|毕业后的计划|个人信息|教育背景|语言与标准考试|工作\/实习经历|研究\/项目\/毕业论文|发表论文|奖励与荣誉|课外活动\/社会实践|技能、证书与兴趣|MOTIVATION LETTER|MOTIVATIONSSCHREIBEN|CURRICULUM VITAE|LEBENSLAUF|PERSONAL DETAILS|PERSÖNLICHE DATEN|EDUCATION|AUSBILDUNG|EXCHANGE \/ SUMMER SCHOOL|AUSLANDS- \/ SOMMERSCHULERFAHRUNG|LANGUAGES AND STANDARDISED TESTS|SPRACHKENNTNISSE UND STANDARDISIERTE TESTS|PROFESSIONAL EXPERIENCE|BERUFS- UND PRAKTIKUMSERFAHRUNG|RESEARCH, PROJECTS AND THESIS|FORSCHUNG, PROJEKTE UND ABSCHLUSSARBEIT|PUBLICATIONS|PUBLIKATIONEN|HONOURS AND AWARDS|AUSZEICHNUNGEN|EXTRACURRICULAR ACTIVITIES|AUSSERUNIVERSITÄRES ENGAGEMENT|SKILLS, CERTIFICATES AND INTERESTS|KENNTNISSE, ZERTIFIKATE UND INTERESSEN)$/.test(
      value
    )
  ) {
    return true;
  }
  // Several established German/English CV headings are longer than 26
  // characters. Keep the conservative length guard only for the generic
  // fallback below, after checking the explicit heading allow-list above.
  if (value.length > 26) return false;
  return /^(课程主要内容|学习成果|考核方式|与目标方向的关系|相关课程补充)[：:]?$/.test(value);
}

function createDocxBodyParagraph(line) {
  const value = String(line || "").trim();
  if (!value) {
    return new docx.Paragraph({ spacing: { after: 40 } });
  }
  if (isDocumentSectionHeading(value)) {
    return new docx.Paragraph({
      children: [
        new docx.TextRun({
          text: value.replace(/[：:]$/, ""),
          bold: true,
          color: "1F5DA8",
          size: 22,
          font: { ascii: "Arial", hAnsi: "Arial", eastAsia: "Microsoft YaHei" },
        }),
      ],
      keepNext: true,
      spacing: { before: 100, after: 40, line: 280 },
      border: {
        bottom: { style: docx.BorderStyle.SINGLE, color: "C9DDF5", size: 6, space: 4 },
      },
    });
  }
  const isNotice =
    value.startsWith("说明：") ||
    value.startsWith("待补充字段：") ||
    value.startsWith("Hinweis:") ||
    value.startsWith("Note:") ||
    value.includes("付费前预览到此结束") ||
    value.includes("Ende der Vorschau") ||
    value.includes("End of preview");
  const isGeneratedAt = value.startsWith("生成时间：") || value.startsWith("Erstellt am:") || value.startsWith("Generated:");
  return new docx.Paragraph({
    children: [
      new docx.TextRun({
        text: value,
        bold: value.includes("付费前预览到此结束"),
        color: isNotice ? "52667F" : isGeneratedAt ? "65758A" : "25364A",
        size: isNotice || isGeneratedAt ? 18 : 20,
        font: { ascii: "Arial", hAnsi: "Arial", eastAsia: "Microsoft YaHei" },
      }),
    ],
    alignment: docx.AlignmentType.JUSTIFIED,
    spacing: { after: isNotice ? 80 : 50, line: 300 },
    shading: isNotice ? { fill: "F2F7FD", color: "auto" } : undefined,
    border: isNotice
      ? { left: { style: docx.BorderStyle.SINGLE, color: "2C6CB4", size: 14, space: 8 } }
      : undefined,
  });
}

async function createBrandedDocx(title, content, generatedAtText = formatDocumentDateTime(), language = "zh") {
  const brandBlue = "1F5DA8";
  const logoRun = fs.existsSync(DOCUMENT_LOGO_PATH)
    ? new docx.ImageRun({
        type: "jpg",
        data: fs.readFileSync(DOCUMENT_LOGO_PATH),
        transformation: { width: 52, height: 54 },
        altText: { title: "留德小栈", description: "留德小栈品牌标识", name: "Liude Xiaozhan" },
      })
    : null;
  const headerChildren = [];
  if (logoRun) headerChildren.push(logoRun);
  headerChildren.push(
    new docx.TextRun({
      text:
        language === "zh"
          ? logoRun
            ? "  留德小栈 · LIUDE XIAOZHAN"
            : "留德小栈 · LIUDE XIAOZHAN"
          : logoRun
            ? "  LIUDE XIAOZHAN"
            : "LIUDE XIAOZHAN",
      bold: true,
      color: brandBlue,
      size: 18,
      font: { ascii: "Arial", hAnsi: "Arial", eastAsia: "Microsoft YaHei" },
    })
  );
  const document = new docx.Document({
    creator: "留德小栈",
    lastModifiedBy: "留德小栈",
    title,
    subject:
      language === "de"
        ? "Entwurf für eine Studienbewerbung in Deutschland"
        : language === "en"
          ? "Draft for a German university application"
          : "德国留学申请材料初稿",
    description:
      language === "de"
        ? "Vorlagenbasierter Bewerbungsentwurf von LIUDE XIAOZHAN"
        : language === "en"
          ? "Template-organized application draft by LIUDE XIAOZHAN"
          : "由留德小栈小程序生成的申请材料中文初稿",
    features: { updateFields: true },
    styles: {
      default: {
        document: {
          run: {
            font: { ascii: "Arial", hAnsi: "Arial", eastAsia: "Microsoft YaHei" },
            size: 20,
            color: "25364A",
          },
          paragraph: {
            spacing: { line: 300, after: 50 },
            widowControl: true,
          },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            size: {
              width: docx.convertMillimetersToTwip(210),
              height: docx.convertMillimetersToTwip(297),
              orientation: docx.PageOrientation.PORTRAIT,
            },
            margin: {
              top: docx.convertMillimetersToTwip(18),
              right: docx.convertMillimetersToTwip(18),
              bottom: docx.convertMillimetersToTwip(22),
              left: docx.convertMillimetersToTwip(18),
              header: docx.convertMillimetersToTwip(7),
              footer: docx.convertMillimetersToTwip(8),
            },
          },
        },
        headers: {
          default: new docx.Header({
            children: [
              new docx.Paragraph({
                alignment: docx.AlignmentType.RIGHT,
                children: headerChildren,
                spacing: { after: 60 },
              }),
            ],
          }),
        },
        footers: {
          default: new docx.Footer({
            children: [
              new docx.Paragraph({
                border: {
                  top: { style: docx.BorderStyle.SINGLE, color: "9CBCE0", size: 6, space: 5 },
                },
                spacing: { before: 40, after: 35, line: 240 },
                children: [
                  new docx.TextRun({
                    text: documentFooterText(language, generatedAtText),
                    color: "65758A",
                    size: 15,
                    font: { ascii: "Arial", hAnsi: "Arial", eastAsia: "Microsoft YaHei" },
                  }),
                ],
              }),
              new docx.Paragraph({
                alignment: docx.AlignmentType.CENTER,
                spacing: { after: 0 },
                children: [
                  new docx.TextRun({
                    children:
                      language === "de"
                        ? ["LIUDE XIAOZHAN · Seite ", docx.PageNumber.CURRENT, " / ", docx.PageNumber.TOTAL_PAGES]
                        : language === "en"
                          ? ["LIUDE XIAOZHAN · Page ", docx.PageNumber.CURRENT, " / ", docx.PageNumber.TOTAL_PAGES]
                          : ["留德小栈 · 第 ", docx.PageNumber.CURRENT, " / ", docx.PageNumber.TOTAL_PAGES, " 页"],
                    color: brandBlue,
                    size: 15,
                    font: { ascii: "Arial", hAnsi: "Arial", eastAsia: "Microsoft YaHei" },
                  }),
                ],
              }),
            ],
          }),
        },
        children: [
          new docx.Paragraph({
            alignment: docx.AlignmentType.CENTER,
            spacing: { before: 80, after: 160, line: 360 },
            border: {
              top: { style: docx.BorderStyle.DOUBLE, color: brandBlue, size: 12, space: 8 },
              bottom: { style: docx.BorderStyle.DOUBLE, color: brandBlue, size: 12, space: 8 },
            },
            children: [
              new docx.TextRun({
                text: title,
                bold: true,
                color: brandBlue,
                size: 30,
                font: { ascii: "Arial", hAnsi: "Arial", eastAsia: "Microsoft YaHei" },
              }),
            ],
          }),
          ...String(content || "")
            .replace(/\r\n?/g, "\n")
            .split("\n")
            .map(createDocxBodyParagraph),
        ],
      },
    ],
  });
  return docx.Packer.toBuffer(document);
}

function createCvDocxParagraph(value, options = {}) {
  const rawValue = String(value || "-");
  const isBullet = /^[•\-]\s*/u.test(rawValue);
  return new docx.Paragraph({
    spacing: { before: 20, after: 30, line: 260 },
    alignment: options.align || docx.AlignmentType.LEFT,
    bullet: isBullet ? { level: 0 } : undefined,
    children: [
      new docx.TextRun({
        text: isBullet ? rawValue.replace(/^[•\-]\s*/u, "") : rawValue,
        bold: Boolean(options.bold),
        color: options.color || "25364A",
        size: options.size || 18,
        font: { ascii: "Arial", hAnsi: "Arial", eastAsia: "Microsoft YaHei" },
      }),
    ],
  });
}

function createCvDocxCell(children, options = {}) {
  return new docx.TableCell({
    columnSpan: options.columnSpan,
    width: options.width ? { size: options.width, type: docx.WidthType.DXA } : undefined,
    verticalAlign: docx.VerticalAlign.CENTER,
    shading: options.fill ? { fill: options.fill, type: docx.ShadingType.CLEAR, color: "auto" } : undefined,
    margins: { top: 70, bottom: 70, left: 90, right: 90 },
    borders: {
      top: { style: docx.BorderStyle.SINGLE, color: "8394A8", size: 5 },
      bottom: { style: docx.BorderStyle.SINGLE, color: "8394A8", size: 5 },
      left: { style: docx.BorderStyle.SINGLE, color: "8394A8", size: 5 },
      right: { style: docx.BorderStyle.SINGLE, color: "8394A8", size: 5 },
    },
    children: Array.isArray(children) ? children : [children],
  });
}

async function createCvTableDocx(title, content, generatedAtText, language) {
  content = String(content || "").replace(/^\s*(?:CURRICULUM VITAE|LEBENSLAUF)\s*\n/i, "");
  const brandBlue = "1F5DA8";
  const parsed = parseDocumentSections(content);
  const rows = [];
  parsed.sections.forEach((section) => {
    rows.push(
      new docx.TableRow({
        children: [
          createCvDocxCell(createCvDocxParagraph(section.heading, { bold: true, color: "173E6B", size: 20 }), {
            columnSpan: 4,
            fill: "DCE6F1",
            width: 9960,
          }),
        ],
      })
    );
    const lines = section.lines.filter(Boolean);
    if (/PERSÖNLICHE DATEN|PERSONAL DETAILS/i.test(section.heading)) {
      const entries = lines.map((line) => {
        const separator = line.indexOf(":");
        return separator > 0 ? [line.slice(0, separator), line.slice(separator + 1).trim()] : ["", line];
      });
      for (let index = 0; index < entries.length; index += 2) {
        const pair = entries.slice(index, index + 2);
        while (pair.length < 2) pair.push(["", ""]);
        rows.push(
          new docx.TableRow({
            children: [
              createCvDocxCell(createCvDocxParagraph(pair[0][0], { bold: true, size: 17 }), {
                fill: "F4F7FA",
                width: 1800,
              }),
              createCvDocxCell(createCvDocxParagraph(pair[0][1], { size: 17 }), { width: 3180 }),
              createCvDocxCell(createCvDocxParagraph(pair[1][0], { bold: true, size: 17 }), {
                fill: "F4F7FA",
                width: 1800,
              }),
              createCvDocxCell(createCvDocxParagraph(pair[1][1], { size: 17 }), { width: 3180 }),
            ],
          })
        );
      }
      return;
    }
    const sectionParagraphs = lines.map((line) =>
      createCvDocxParagraph(line, {
        bold: !/^[•\-]/u.test(line) && lines.length > 1 && line.length < 90,
        size: 17,
      })
    );
    rows.push(
      new docx.TableRow({
        children: [
          createCvDocxCell(createCvDocxParagraph(language === "de" ? "Angaben" : "Details", { bold: true, size: 17 }), {
            fill: "F4F7FA",
            width: 1800,
          }),
          createCvDocxCell(sectionParagraphs.length ? sectionParagraphs : [createCvDocxParagraph("-")], {
            columnSpan: 3,
            width: 8160,
          }),
        ],
      })
    );
  });
  const preamble = parsed.preamble.filter(Boolean).filter((line) => !/^Erstellt am:|^Generated:/i.test(line));
  const document = new docx.Document({
    creator: "LIUDE XIAOZHAN",
    lastModifiedBy: "LIUDE XIAOZHAN",
    title,
    subject: language === "de" ? "Strukturierter Lebenslauf" : "Structured curriculum vitae",
    description: language === "de" ? "Vorlagenbasierter, prüfbarer Lebenslaufentwurf" : "Template-organized, reviewable CV draft",
    features: { updateFields: true },
    styles: {
      default: {
        document: {
          run: { font: { ascii: "Arial", hAnsi: "Arial", eastAsia: "Microsoft YaHei" }, size: 18, color: "25364A" },
          paragraph: { spacing: { line: 260, after: 30 }, widowControl: true },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            size: {
              width: docx.convertMillimetersToTwip(210),
              height: docx.convertMillimetersToTwip(297),
              orientation: docx.PageOrientation.PORTRAIT,
            },
            margin: {
              top: docx.convertMillimetersToTwip(16),
              right: docx.convertMillimetersToTwip(16),
              bottom: docx.convertMillimetersToTwip(24),
              left: docx.convertMillimetersToTwip(16),
              header: docx.convertMillimetersToTwip(7),
              footer: docx.convertMillimetersToTwip(8),
            },
          },
        },
        headers: {
          default: new docx.Header({
            children: [
              new docx.Paragraph({
                alignment: docx.AlignmentType.RIGHT,
                children: [new docx.TextRun({ text: "LIUDE XIAOZHAN", bold: true, color: brandBlue, size: 16, font: "Arial" })],
              }),
            ],
          }),
        },
        footers: {
          default: new docx.Footer({
            children: [
              new docx.Paragraph({
                border: { top: { style: docx.BorderStyle.SINGLE, color: "9CBCE0", size: 6, space: 5 } },
                children: [
                  new docx.TextRun({
                    text: documentFooterText(language, generatedAtText),
                    color: "65758A",
                    size: 14,
                    font: "Arial",
                  }),
                ],
              }),
              new docx.Paragraph({
                alignment: docx.AlignmentType.CENTER,
                children: [
                  new docx.TextRun({
                    children:
                      language === "de"
                        ? ["LIUDE XIAOZHAN · Seite ", docx.PageNumber.CURRENT, " / ", docx.PageNumber.TOTAL_PAGES]
                        : ["LIUDE XIAOZHAN · Page ", docx.PageNumber.CURRENT, " / ", docx.PageNumber.TOTAL_PAGES],
                    color: brandBlue,
                    size: 14,
                    font: "Arial",
                  }),
                ],
              }),
            ],
          }),
        },
        children: [
          new docx.Paragraph({
            alignment: docx.AlignmentType.CENTER,
            spacing: { before: 80, after: 120 },
            children: [new docx.TextRun({ text: title, bold: true, color: brandBlue, size: 34, font: "Arial" })],
          }),
          ...preamble.map((line) => createCvDocxParagraph(line, { color: "5F6F82", size: 15 })),
          new docx.Table({
            width: { size: 9960, type: docx.WidthType.DXA },
            indent: { size: 120, type: docx.WidthType.DXA },
            layout: docx.TableLayoutType.FIXED,
            columnWidths: [1800, 3180, 1800, 3180],
            rows,
          }),
        ],
      },
    ],
  });
  return docx.Packer.toBuffer(document);
}

async function archiveGeneratedDocument(session, buffer, extension, mimeType, toolKey = "document") {
  if (!cosStorage.active || !session?.openid) return { archived: false, provider: "local-response" };
  const storageKey = getSessionStorageKey(session);
  const safeTool = String(toolKey || "document").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 40) || "document";
  const objectKey = `generated-documents/${storageKey}/${createRecordId(safeTool)}.${extension}`;
  try {
    await cosStorage.putBuffer(objectKey, buffer, mimeType);
    return { archived: true, provider: "tencent-cos" };
  } catch (error) {
    console.warn("COS generated document archive failed:", error.message);
    return { archived: false, provider: "local-response" };
  }
}

async function handleDocumentPdf(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    const documentData = await prepareDocumentExport(session, body);
    if (!documentData.content && !documentData.matchingData) {
      sendJson(res, 400, { error: "没有可导出的文书内容。" });
      return;
    }
    const watermark =
      documentData.language === "de"
        ? documentData.preview
          ? "LIUDE XIAOZHAN VORSCHAU"
          : "LIUDE XIAOZHAN ENTWURF"
        : documentData.language === "en"
          ? documentData.preview
            ? "LIUDE XIAOZHAN PREVIEW"
            : "LIUDE XIAOZHAN DRAFT"
          : documentData.preview
            ? "留德小栈 付费前预览"
            : "留德小栈 水印版";
    const generatedAtText = formatDocumentDateTimeForLanguage(documentData.generatedAt, documentData.language);
    const pdf =
      documentData.kind === "matching" && documentData.matchingData
        ? await createMatchingTablePdf(
            documentData.title || "院校选校与匹配汇总报告",
            documentData.matchingData,
            watermark,
            generatedAtText
          )
        : await createWatermarkedPdf(
            documentData.title,
            documentData.visibleContent,
            watermark,
            generatedAtText,
            documentData.language,
            documentData.toolKey,
            documentData.pageLimit
          );
    const usageAction =
      documentData.kind === "questionnaire"
        ? "document.export.questionnaire.pdf"
        : documentData.kind === "matching"
          ? "document.export.matching.pdf"
          : "document.export.draft.pdf";
    recordUsage(session, usageAction, {
      preview: documentData.preview,
    });
    const archive = await archiveGeneratedDocument(
      session,
      pdf,
      "pdf",
      "application/pdf",
      documentData.toolKey || documentData.kind
    );
    sendJson(res, 200, {
      ok: true,
      fileName: `${safeFileName(body.fileName || documentData.title, "liude-document").replace(/\.pdf$/i, "")}.pdf`,
      contentBase64: pdf.toString("base64"),
      preview: documentData.preview,
      previewRatio: documentData.preview ? (["motivation", "cv"].includes(documentData.toolKey) ? null : 0.2) : 1,
      watermarked: true,
      language: documentData.language,
      layout:
        documentData.kind === "matching" && documentData.matchingData
          ? MATCHING_PDF_LAYOUT_VERSION
          : "portrait-document-v1",
      generatedAt: documentData.generatedAt.toISOString(),
      generatedAtText,
      templateVersion: DOCUMENT_TEMPLATE_VERSION,
      generationSource: documentData.generationSource,
      pdfFontEmbedded: true,
      storageArchived: archive.archived,
      storageProvider: archive.provider,
    });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    console.error("PDF export failed", error);
    sendJson(res, error.statusCode || 500, { error: error.statusCode ? error.message : "PDF 暂时未生成，请稍后重试。" });
  }
}

async function handleDocumentWord(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    const documentData = await prepareDocumentExport(session, body);
    if (!documentData.content) {
      sendJson(res, 400, { error: "没有可导出的文书内容。" });
      return;
    }
    const generatedAtText = formatDocumentDateTimeForLanguage(documentData.generatedAt, documentData.language);
    const word =
      documentData.toolKey === "cv" && ["de", "en"].includes(documentData.language)
        ? await createCvTableDocx(documentData.title, documentData.visibleContent, generatedAtText, documentData.language)
        : await createBrandedDocx(documentData.title, documentData.visibleContent, generatedAtText, documentData.language);
    const usageAction =
      documentData.kind === "questionnaire"
        ? "document.export.questionnaire.word"
        : documentData.kind === "matching"
          ? "document.export.matching.word"
          : "document.export.draft.word";
    recordUsage(session, usageAction, { preview: documentData.preview });
    const archive = await archiveGeneratedDocument(
      session,
      word,
      "docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      documentData.toolKey || documentData.kind
    );
    sendJson(res, 200, {
      ok: true,
      fileName: `${safeFileName(body.fileName || documentData.title, "liude-document").replace(/\.(?:docx?|word)$/i, "")}.docx`,
      contentBase64: word.toString("base64"),
      preview: documentData.preview,
      previewRatio: documentData.preview ? (["motivation", "cv"].includes(documentData.toolKey) ? null : 0.2) : 1,
      watermarked: false,
      language: documentData.language,
      generatedAt: documentData.generatedAt.toISOString(),
      generatedAtText,
      templateVersion: DOCUMENT_TEMPLATE_VERSION,
      generationSource: documentData.generationSource,
      storageArchived: archive.archived,
      storageProvider: archive.provider,
    });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    console.error("DOCX export failed", error);
    sendJson(res, error.statusCode || 500, { error: error.statusCode ? error.message : "Word 暂时未生成，请稍后重试。" });
  }
}

function handlePaymentStatus(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  const payment = getPaymentConfiguration();
  const copy = payment.freeTrial
    ? {
        title: "免费内测中",
        message: "当前文书与匹配报告下载暂时免费；正式收费前会明确展示价格并由微信支付确认。",
      }
    : payment.ready
      ? {
          title: "微信支付已开放",
          message: "请选择服务后通过微信支付完成付款；支付成功后权益会自动绑定到当前微信账号。",
        }
      : payment.configurationComplete
        ? {
            title: "支付资料已齐，待正式开启",
            message: "支付接入资料和技术检查已通过；管理员开启前不会向用户发起付款。",
          }
        : {
            title: "微信支付接入准备中",
            message: "收费资料尚未全部完成。正式开放前不会要求用户直接向公司银行账户转账。",
          };
  sendJson(res, 200, {
    ok: true,
    paymentReady: payment.ready,
    merchantConfigured: payment.merchantConfigured,
    configurationComplete: payment.configurationComplete,
    integrationPrepared: payment.integrationPrepared,
    status: payment.status,
    documentDownloadFree: MP_DOCUMENT_DOWNLOAD_FREE,
    title: copy.title,
    message: copy.message,
    checklist: payment.checks.map(({ key, label, complete, sensitive }) => ({ key, label, complete, sensitive })),
    missingKeys: payment.missingKeys,
    products: payment.products.filter(p=>p.feature!=='serviceOrder'),
    entitlements: {...getEffectiveEntitlements(session),...(paidRecommendation(session)?{recommendationCount:true}:{})},
    internalTestCheckout:canTestServiceCheckout(session),
    testRecommendationReady:Boolean(testRecommendationOrder(session)),
  });
}

async function handlePaymentCreate(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  if (session.mode !== "user" || isStaffMiniSession(session)) {
    sendJson(res, 400, { error: "当前账号不会发起真实付款。管理人员请从服务订单进入模拟收银台。" });
    return;
  }
  try {
    const rawBody = await readBody(req);
    const body = JSON.parse(rawBody || "{}");
    if(paymentService.getProducts().some(p=>p.id===String(body.productId||body.feature||'').trim().toLowerCase()&&p.feature==='serviceOrder')){sendJson(res,400,{error:'请从服务订单页确认资料及服务条款后付款。'});return;}
    const result = await paymentService.createOrder({
      openid: session.openid,
      productId: body.productId || body.feature,
      clientRequestId: body.clientRequestId,
    });
    recordUsage(session, "payment.create", { productId: result.order.productId, amountFen: result.order.amountFen });
    sendJson(res, 200, { ok: true, ...result });
  } catch (error) {
    if (isJsonParseError(error)) {
      sendBadJson(res);
      return;
    }
    const payment = getPaymentConfiguration();
    console.warn("payment create failed:", error.wechatRequestId || "", error.message);
    sendJson(res, error.statusCode || 500, {
      error: error.statusCode ? error.message : "微信支付订单暂时未创建，请稍后重试。",
      paymentReady: payment.ready,
      configurationComplete: payment.configurationComplete,
      status: payment.status,
    });
  }
}

function handlePaymentOrder(req, res, url) {
  const session = requireSession(req, res);
  if (!session) return;
  const outTradeNo = normalizeBookingText(url.searchParams.get("outTradeNo") || "", 40);
  if (!outTradeNo) {
    sendJson(res, 400, { error: "缺少商户订单号。" });
    return;
  }
  const order = paymentService.getOrder(session.openid, outTradeNo);
  if (!order) {
    sendJson(res, 404, { error: "未找到当前账号的支付订单。" });
    return;
  }
  sendJson(res, 200, { ok: true, order, entitlements: getEffectiveEntitlements(session) });
}

async function handlePaymentNotification(req, res) {
  try {
    const rawBody = await readBody(req);
    const result = await paymentService.handleNotification(req.headers, rawBody, async ({ openid, feature, order }) => {
      if(feature==='serviceOrder')await serviceOrders.paid({id:order.clientRequestId,productId:order.productId,amountFen:order.amountFen,paymentId:order.outTradeNo});
      else grantUserEntitlement(openid, feature);
    },tx=>tx.out_trade_no.startsWith('LDWXZ')?penny.settle(tx):wxServices.settle(tx));
    sendJson(res, 200, { code: "SUCCESS", message: "成功", processed: result.processed });
  } catch (error) {
    console.error("payment notification failed:", error.message);
    sendJson(res, error.statusCode || 500, { code: "FAIL", message: error.statusCode === 401 ? "签名验证失败" : "处理失败，请重试" });
  }
}

function handleAdminPaymentOrders(req, res) {
  const session = requireSession(req, res);
  if (!session) return;
  if (!isAdminSession(session)) {
    sendJson(res, 403, { error: "当前微信号没有支付订单查看权限。" });
    return;
  }
  sendJson(res, 200, { ok: true, records: paymentService.listOrders() });
}

function sendAdminWebAsset(res, pathname) {
  const requested = pathname === "/admin" || pathname === "/admin/" ? "index.html" : pathname.slice("/admin/".length);
  const cleanName = String(requested || "index.html").replace(/\\/g, "/");
  if (!cleanName || cleanName.split("/").includes("..")) {
    sendJson(res, 404, { error: "Not found" });
    return;
  }
  const pdfVendor = {
    "pdf-vendor/pdf.mjs": require.resolve("pdfjs-dist/build/pdf.mjs"),
    "pdf-vendor/pdf.worker.mjs": require.resolve("pdfjs-dist/build/pdf.worker.mjs"),
  };
  const vendorFile = Object.prototype.hasOwnProperty.call(pdfVendor, cleanName) ? pdfVendor[cleanName] : "";
  const filePath = vendorFile || path.resolve(ADMIN_WEB_DIR, ...cleanName.split("/").filter(Boolean));
  const adminRoot = path.resolve(ADMIN_WEB_DIR);
  if ((!vendorFile && !(filePath === adminRoot || filePath.startsWith(`${adminRoot}${path.sep}`))) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    sendJson(res, 404, { error: "Not found" });
    return;
  }
  const extension = path.extname(filePath).toLowerCase();
  const contentTypes = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
  };
  const stat = fs.statSync(filePath);
  res.writeHead(200, {
    "Content-Type": contentTypes[extension] || "application/octet-stream",
    "Content-Length": stat.size,
    "Cache-Control": extension === ".html" ? "no-store" : "public, max-age=300",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self'; font-src 'self' blob: data:; img-src 'self' data: blob:; frame-src 'self' blob:; media-src 'self' https:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  });
  fs.createReadStream(filePath).pipe(res);
}

async function sendAboutPoster(req, res, asset="about-us-20260830.jpg") {
  // Exact public marketing asset only: never expose uploads or arbitrary paths.
  try {
    const bytes = await fs.promises.readFile(path.join(__dirname, "assets", asset));
    res.writeHead(200, {
      "Content-Type": "image/jpeg",
      "Content-Length": bytes.length,
      "Cache-Control": "public, max-age=3600",
      "X-Content-Type-Options": "nosniff"
    });
    res.end(req.method === "HEAD" ? undefined : bytes);
  } catch (error) {
    sendJson(res, 404, { error: "品牌介绍图片暂未提供。" });
  }
}

const releaseRoutes = createReleaseRoutes({ sendJson, readBody, requireSession, isAdminSession, getSessionStorageKey, createRecordId, readJsonlFile, writeJsonlFile, appendBookingRecord, readBookingRecords, writeBookingRecords, recordUsage, readCourseRecords, sanitizeCourse, notifyContactRequest: booking => MP_BOOKING_NOTIFY_ENABLED ? sendBookingWebhookNotifications(booking, "created") : Promise.resolve({ configured: false, notified: false }), postsFile: MP_POSTS_FILE, catalog: () => localEngine.getPublicCatalog() });

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (req.method !== 'GET' && url.pathname.startsWith('/api/mp/') &&
      !/^\/api\/mp\/(?:user\/login|profile|usage|recommend|transcript-preview|material-draft|material\/(?:upload|delete)|document\/(?:pdf|word))$/.test(url.pathname)
      && getSession(req)?.studentPreview) {
    return sendJson(res,403,{error:'学生视角不提交真实订单、预约或消息，请返回管理员视角。'});
  }
  if(journal&&!journal.ready()&&/service-orders|student-dossier|payment|recommend|services\/catalog/.test(url.pathname)){
    sendJson(res,503,{error:'订单存储未就绪，请稍后刷新，勿重复支付。'});return;
  }
  if(freezeOrders&&/service-orders|student-dossier|payment\/notify|checkout\/alipay/.test(url.pathname)){
    sendJson(res,503,{error:'订单数据迁移中，请稍后刷新。'});return;
  }
  if(url.pathname==='/api/mp/payment/notify/xpay'){
    const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
    if(!xpayPush.ready()||MP_ALLOW_DEV_LOGIN||!virtualSandbox.ready()||
       WECHAT_APPID!=='wxd03d251346000689'||process.env.MP_INTERNAL_TEST_CHECKOUT==='false'){
      return sendJson(res,503,{error:'disabled'},headers);
    }
    try{
      const raw=req.method==='POST'?(await readBuffer(req,65536)).toString('utf8'):'';
      const reply=await xpayPush.handle(req.method,url.searchParams,raw);
      if(typeof reply==='string'){
        res.writeHead(200,{...headers,'Content-Type':'text/plain; charset=utf-8'});
        res.end(reply);return;
      }
      return sendJson(res,200,reply,headers);
    }catch{return sendJson(res,403,{error:'unconfirmed'},headers);}
  }
  if(!journal&&!freezeOrders&&await alipayWeb.route(req,res,url))return;
  if(url.pathname==='/api/mp/payment/admin-penny'||url.pathname==='/api/mp/payment/admin-settlement'){
    const session=requireSession(req,res);if(!session)return;
    const role=getSessionRoles(session),headers={'Cache-Control':'private, no-store'};
    if(req.method!=='POST'||!pennyApi.allowed(session,role)||MP_ALLOW_DEV_LOGIN||!penny?.ready()){
      sendJson(res,403,{error:'未开放此操作。'},headers);return;
    }
    try{
      const result=await penny.run(session,role,JSON.parse(await readBody(req)),url.pathname==='/api/mp/payment/admin-settlement');
      sendJson(res,200,{ok:true,...result},headers);
    }catch{sendJson(res,409,{error:'操作未确认，请刷新核对微信账单，不要重复支付。'},headers);}
    return;
  }
  if(url.pathname==='/api/mp/payment/admin-iap'){
    const session=requireSession(req,res);if(!session)return;
    const headers={'Cache-Control':'private, no-store'};
    if(req.method!=='POST'||!trialAllowed(session))return sendJson(res,403,{error:'未开放'},headers);
    try{
      const body=JSON.parse(await readBody(req));
      const {serviceId,productId,code,confirmedFen}=body;
      if(body.action==='query'){
        const row=serviceOrders.owned(createUserStorageKey(session.openid),serviceId);
        if(!row.adminLive)throw Error('trial');
        const result=await adminTrials.run(session,getSessionRoles(session),{action:'query',productId,outTradeNo:row.xpay.trade});
        return sendJson(res,200,result,headers);
      }
      if(body.action!=='create'||body.platform!=='ios')throw Error('trial');
      const result=await adminTrials.run(session,getSessionRoles(session),{action:'create',serviceId,productId,code,confirmedFen});
      return sendJson(res,200,result,headers);
    }catch{return sendJson(res,409,{error:'未确认，请刷新原单；每项仅限一笔，切勿重复付款。'},headers);}
  }
  if(url.pathname==='/api/mp/payment/virtual-sandbox'){
    const session=requireSession(req,res);if(!session)return;
    const headers={'Cache-Control':'private, no-store'};
    if(req.method!=='POST'||!sandboxAllowed(session)){
      sendJson(res,403,{error:'沙箱未开放'},headers);return;
    }
    try{
      const input=JSON.parse(await readBody(req));
      const started=Date.now();
      const result=await xpayOrders.run(session,getSessionRoles(session),input);
      sendJson(res,200,{ok:true,...result,processingMs:Date.now()-started},headers);
    }catch{sendJson(res,409,{error:'沙箱请求未确认，请核对配置或重新查单'},headers);}
    return;
  }
  if(url.pathname==='/api/mp/services/catalog'&&req.method==='GET'){
    const config=alipayWeb.configuration(),catalog=serviceOrders.catalog();
    catalog.virtualSandbox=sandboxAllowed(getSession(req));
    if(trialAllowed(getSession(req)))catalog.adminIap=true;
    const internalTestCheckout=canTestServiceCheckout(getSession(req));
    const wechat=wxServices.selected(),live=wxServices.ready();
    sendJson(res,200,{...catalog,internalTestCheckout,paymentProvider:internalTestCheckout?'internal-test':wechat?'wechat':'alipay',notice:wechat?(live?'微信支付，按单购买，不自动续费。':'正式收款尚未开放。'):catalog.notice,visible:internalTestCheckout||process.env.MP_SERVICE_FRAMEWORK_VISIBLE==='true',plans:catalog.plans.map(p=>({...p,checkoutEnabled:internalTestCheckout||(wechat?wxServices.ready(p.id):config.miniReady&&config.products.has(p.id))}))},{'Cache-Control':'private, no-store'});
    return;
  }
  const staffCancelPath='/api/mp/admin/service-orders/cancel-test';
  const selfCancelPath='/api/mp/service-orders/cancel-test';
  if(url.pathname===staffCancelPath||url.pathname===selfCancelPath){
    const session=requireSession(req,res);if(!session)return;
    const allTestOrders=getSessionRoles(session).isAdminWeb;
    const headers={'Cache-Control':'private, no-store'};
    if(!canCancelTestServiceOrder(session)||(url.pathname===staffCancelPath)!==allTestOrders){sendJson(res,403,{error:'需要相应的管理员权限。'},headers);return;}
    if(req.method!=='POST'){sendJson(res,405,{error:'不支持的操作。'},headers);return;}
    try{
      const body=JSON.parse(await readBody(req)||'{}');
      if(!body||typeof body.id!=='string'){sendJson(res,400,{error:'订单号无效。'},headers);return;}
      if(testRecommendationInFlight.has(body.id)){sendJson(res,409,{error:'本次模拟推荐正在生成，请稍后再撤销。'},headers);return;}
      const order=await serviceOrders.cancelTestOrder(getSessionStorageKey(session),body.id,{revision:body.revision,confirmed:body.confirmed,allTestOrders});
      sendJson(res,200,{ok:true,order:serviceOrders.publicOrder(order) },headers);
    }catch(error){sendJson(res,error.statusCode||400,{error:error.statusCode?error.message:'撤销失败，请检查订单或稍后重试。'},headers);}
    return;
  }
  if(url.pathname==='/api/mp/admin/student-dossiers'){
    const session=requireSession(req,res);if(!session)return;
    const headers={'Cache-Control':'private, no-store'};
    if(!isAdminSession(session)){sendJson(res,403,{error:'需要后台管理权限。'},headers);return;}
    if(req.method!=='GET'){sendJson(res,405,{error:'不支持的操作。'},headers);return;}
    const orders=serviceOrders.list();
    const id=url.searchParams.get('id');
    if(!id){sendJson(res,200,{ok:true,records:dossierIndex(orders)},headers);return;}
    const dossier=studentDossier(orders,id,reviewSource);
    if(!dossier){sendJson(res,404,{error:'该订单尚未建立学生档案。'},headers);return;}
    sendJson(res,200,{ok:true,dossier},headers);return;
  }
  const reviewPaths=['/api/mp/admin/service-orders/reminder/probe','/api/mp/admin/service-orders/contact','/api/mp/admin/service-orders/deliver','/api/mp/admin/service-orders/draft','/api/mp/admin/service-orders/reminder/retry','/api/mp/service-orders/reviewed-file','/api/mp/service-orders/recommendation'];
  reviewPaths.push('/api/mp/service-orders/refund-request','/api/mp/admin/service-orders/refund-decision','/api/mp/admin/service-orders/refund-proof');
  if([...reviewPaths,'/api/mp/service-orders/draft','/api/mp/service-orders/sync','/api/mp/admin/service-orders/refund','/api/mp/service-orders','/api/mp/service-orders/checkout','/api/mp/service-orders/simulate-payment','/api/mp/service-orders/update','/api/mp/admin/service-orders'].includes(url.pathname)){
    const session=requireSession(req,res);if(!session)return;
    const admin=url.pathname.startsWith('/api/mp/admin/service-orders');
    if(admin&&!isAdminSession(session)){sendJson(res,403,{error:'需要后台管理权限。'});return;}
    try{
      const owner=getSessionStorageKey(session);
      const visibleOrder=o=>admin||!o.testMode||canTestServiceCheckout(session);
      if(!admin&&req.method==='GET'&&/\/(draft|reviewed-file)$/.test(url.pathname)){
        const row=serviceOrders.owned(owner,url.searchParams.get('id'));
        if(!visibleOrder(row))return sendJson(res,404,{error:'订单不可用。'});
      }
      if(url.pathname.endsWith('/refund-proof')||url.pathname.endsWith('/refund-decision')||url.pathname.endsWith('/refund-request')){
        const headers={'Cache-Control':'private, no-store'};
        if(req.method!=='POST'||(admin?!getSessionRoles(session).isAdminWeb:session.mode!=='user')){
          sendJson(res,403,{error:'无权操作。'},headers);return;
        }
        const body=JSON.parse((await readBuffer(req,1450000)).toString('utf8'));
        if(!admin&&!visibleOrder(serviceOrders.owned(owner,body.id)))return sendJson(res,404,{error:'订单不可用。'});
        if(url.pathname.endsWith('/refund-proof')){
          sendJson(res,200,await refunds.proof(body.id),headers);return;
        }
        const order=admin?await refunds.decide(owner,body):await refunds.request(owner,body);
        sendJson(res,200,{ok:true,order:serviceOrders.publicOrder(order) },headers);return;
      }
      if(req.method==='GET'&&url.pathname.endsWith('/draft')){
        if(!admin)serviceOrders.owned(owner,url.searchParams.get('id'));
        const order=serviceOrders.draftOrder(url.searchParams.get('id'));
        const source=reviewSource(order);
        const text=order.reviewDraft?.state==='READY'?order.reviewDraft.text:source?.full;
        if(!text||!source){sendJson(res,409,{error:'该订单暂没有完整初稿。请先生成或联系学生补充资料。'});return;}
        const title=source.language==='de'?(source.tool==='cv'?'Lebenslauf':'Motivationsschreiben'):(source.tool==='cv'?'Curriculum Vitae':'Motivation Letter');
        const dateText=formatDocumentDateTimeForLanguage(new Date(),source.language);
        const bytes=await (source.tool==='cv'?createCvTableDocx(title,text,dateText,source.language):createBrandedDocx(title,text,dateText,source.language));
        const filename=(source.tool==='cv'?'留德简历':'动机信')+'-待人工核对.docx';
        serviceOrders.draftOrder(order.id);
        res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','Content-Length':bytes.length,'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
        res.end(bytes);return;
      }
      if(req.method==='POST'&&!admin&&url.pathname.endsWith('/reviewed-file')){
        const {id,ticket,stage}=JSON.parse(await readBody(req)||'{}');
        if(!['received','opened'].includes(stage)){sendJson(res,400,{error:'无效的下载状态'});return;}
        await serviceOrders.pdfEvent(owner,id,ticket,stage);
        sendJson(res,200,{ok:true});return;
      }
      if(req.method==='GET'&&url.pathname.endsWith('/reviewed-file')){
        const order=serviceOrders.owned(owner,url.searchParams.get('id'));
        if(order.status!=='DELIVERED'||!order.delivery){sendJson(res,404,{error:'人工核对版尚未交付。'});return;}
        let bytes;
        try {bytes=await reviewedFiles.read(order.delivery);}
        catch {sendJson(res,503,{error:'暂时无法读取核对文件，请联系文书老师。'});return;}
        const ticket=crypto.randomUUID();
        await serviceOrders.pdfEvent(owner,order.id,ticket,'issued');
        res.once('finish',()=>Promise.resolve().then(()=>serviceOrders.pdfEvent(owner,order.id,ticket,'sent')).catch(()=>console.warn('PDF transfer audit incomplete')));
        res.writeHead(200,{'X-Delivery-Ticket':ticket,'Content-Type':'application/pdf','Content-Length':bytes.length,'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(order.delivery.filename)}`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
        res.end(bytes);return;
      }
      if(req.method==='GET'&&url.pathname.endsWith('/service-orders')){
        const compact=admin&&url.searchParams.get('compact')==='1';
        const records=serviceOrders.list(admin?undefined:owner).filter(visibleOrder).map(order=>{
          const visible=serviceOrders.publicOrder(order,{staff:admin});
          if(!admin&&order.paymentId&&['PAID','REVIEWING','NEEDS_INFO','DELIVERED'].includes(order.status)){
            const source=reviewSource(order);
            visible.canDownloadDraft=Boolean(source&&(source.full||order.reviewDraft?.state==='READY'&&order.reviewDraft.text));
            if(source){
              const running=order.reviewDraft?.state==='GENERATING'&&Date.now()-order.reviewDraft.startedAt<1800000;
              visible.draftStatus=visible.canDownloadDraft?'READY':running?'GENERATING':order.reviewDraft?.state==='FAILED'?'FAILED':'MISSING';
              visible.canRetryDraft=Boolean(!visible.canDownloadDraft&&!running&&OFFLINE_DOCUMENT_TRANSLATION&&order.status!=='DELIVERED'&&order.termsVersion===serviceOrders.catalog().termsVersion);
            }
          }
          if(admin||order.status!=='DELIVERED')delete visible.recommendationResult;
          return compact ? {...visible,snapshot:undefined} : visible;
        });
        sendJson(res,200,{ok:true,canCancelTestOrders:canCancelTestServiceOrder(session),...(admin?{refundsEnabled:refunds.enabled(),reviewRemindersConfigured:reviewReminders.configured(),testReviewRemindersConfigured:testReviewReminders.configured()}:{}),records},{'Cache-Control':'private, no-store'});return;
      }
      if(req.method!=='POST'){sendJson(res,405,{error:'不支持的操作。'});return;}
      if(url.pathname.endsWith('/deliver')){
        const id=url.searchParams.get('id'),rev=Number(url.searchParams.get('revision'));
        const note=decodeURIComponent(String(req.headers['x-review-note']||''));
        const testFile=req.headers['x-review-marked']==='test';
        if(!note.trim()||note.trim().length>600||!testFile&&req.headers['x-review-marked']!=='yes'){sendJson(res,400,{error:'请填写审核说明并确认 PDF 内已标注人工核对。'});return;}
        if(Number(req.headers['content-length'])>MAX_REVIEW_PDF_BYTES){sendJson(res,413,{error:'PDF 不能超过 8 MB。'});return;}
        const order=serviceOrders.readyToDeliver(id,rev);
        if(testFile&&!order.testMode){sendJson(res,403,{error:'正式订单禁止使用测试件。'});return;}
        const file=await reviewedFiles.store(await readBuffer(req,MAX_REVIEW_PDF_BYTES));
        let result;
        try{
          const filename=(order.productId==='cv_review'?'留德简历':'动机信')+(testFile?'-仅供测试.pdf':'-人工核对版.pdf');
          result=await serviceOrders.deliver(id,rev,owner,{...file,filename},note,testFile?'test':true);
        }catch(error){if(!journal||journal.ready())await reviewedFiles.discard(file).catch(()=>{});throw error;}
        if(order.delivery)void reviewedFiles.discard(order.delivery).catch(()=>{});
        const noticeSent=appendJsonlRecord(MP_MESSAGES_FILE,{id:createRecordId('msg'),direction:'staff',content:testFile?'【内部测试】'+(order.productId==='cv_review'?'简历':'动机信')+'模拟核对流程已完成，测试文件已交付，点击查看。未经过人工核对，不可用于申请。':(order.testMode?'【内部测试】':'')+'【文书已交付】'+(order.productId==='cv_review'?'简历':'动机信')+'已完成人工核对，核对版 PDF 已上传。点击下方订单即可下载文件和查看核对说明。正式递交前请确认事实和学校当期要求。',reviewOrderId:order.id,senderLabel:getMessageSenderLabel(session),user:{storageKey:order.owner},createdAt:new Date().toISOString()});
        sendJson(res,200,{ok:true,noticeSent,order:serviceOrders.publicOrder(result)},{'Cache-Control':'no-store'});
        return;
      }
      const body=JSON.parse(await readBody(req)||'{}');let result;
      if(!admin&&body.id&&!visibleOrder(serviceOrders.owned(owner,body.id)))return sendJson(res,404,{error:'订单不可用。'});
      if(url.pathname.endsWith('/sync')){
        const order=await wxServices.sync(serviceOrders.owned(owner,body.id));
        sendJson(res,200,{ok:true,status:order.status});return;
      }
      if(url.pathname.endsWith('/refund')){
        if(serviceOrders.find(body.id)?.refundCase){sendJson(res,409,{error:'请使用退款审批流程。'});return;}
        if(!getSessionRoles(session).isAdminWeb||process.env.MP_WECHAT_REFUNDS_ENABLED!=='true'){sendJson(res,403,{error:'暂未授权后台退款，请由财务核对。'});return;}
        const order=await wxServices.refund(body.id,body.revision,body.confirmed);
        sendJson(res,200,{ok:true,status:order.status});return;
      }
      if(url.pathname.endsWith('/reminder/probe')){
        if(!admin||!getSessionRoles(session).isAdminWeb||body.confirm!==true)return sendJson(res,403,{error:'需要后台管理员确认。'});
        if(!reviewReminders.configured())return sendJson(res,503,{error:'接单群配置无效或与测试群重复。'});
        if(Date.now()-lastPaymentProbe<60000)return sendJson(res,429,{error:'请一分钟后再试。'});
        lastPaymentProbe=Date.now();
        await require('./wecom-delivery').deliver(paymentGroupEnv.MP_DOCUMENT_GROUP_WEBHOOK_URL,{msgtype:'text',text:{content:'【留德小栈 · 接单通道测试】院校推荐、动机信、简历共用此群。无真实订单、未扣款，无需联系学生。'}});
        return sendJson(res,200,{ok:true});
      }
      if(url.pathname.endsWith('/reminder/retry')){
        const worker=serviceOrders.find(body.id)?.testMode?testReviewReminders:reviewReminders;
        if(!worker.configured()){sendJson(res,503,{error:'对应文书群机器人尚未配置。'});return;}
        await serviceOrders.retryReminder(body.id);
        sendJson(res,200,{ok:true});return;
      }
      if(url.pathname.endsWith('/draft')){
        if(!admin){
          const own=serviceOrders.owned(owner,body.id);
          if(session.mode!=='user'||(own.testMode&&!canTestServiceCheckout(session))){
            sendJson(res,403,{error:'当前账号不能重试该订单。'});return;
          }
          if(own.reviewDraft?.state==='FAILED'&&Date.now()-own.reviewDraft.finishedAt<60000){
            sendJson(res,429,{error:'请等待一分钟后再试，无需重新付款。'});return;
          }
        }
        if(!OFFLINE_DOCUMENT_TRANSLATION){sendJson(res,503,{error:'后台未启用本地翻译。请先请学生补充已生成的初稿，或联系管理员。'});return;}
        const {source,jobId,owner:student}=await serviceOrders.startReviewDraft(body.id);
        offlineDraftQueue=offlineDraftQueue.then(async()=>{
          try{
            const draft=await offlineDocumentTranslator.generate({toolKey:source.tool,language:source.language,form:source.form,translationProvider:'offline',documentTranslationConsent:true},student);
            if(!draft.translationComplete||!draft.foreignLanguageReady||typeof draft.draft!=='string'||!draft.draft.trim())throw new Error('Incomplete draft');
            await serviceOrders.finishReviewDraft(body.id,jobId,draft.draft);
          }catch{
            try{await serviceOrders.finishReviewDraft(body.id,jobId,null);}catch{}
          }
        });
        sendJson(res,202,{ok:true,message:'已排队生成，请稍后刷新订单。'});return;
      }
      if(url.pathname.endsWith('/contact')){
        result=await serviceOrders.contact(body.id,body.revision,owner,body.message,(order,message)=>{
          const id='review-contact-'+order.id;
          if(readJsonlFile(MP_MESSAGES_FILE).some(item=>item.id===id))return true;
          return appendJsonlRecord(MP_MESSAGES_FILE,{id,direction:'staff',content:(order.testMode?'【内部测试】':'')+(order.productId==='recommendation_10'?'【选校老师主动联系】':'【文书老师主动联系】')+message,senderLabel:getMessageSenderLabel(session),user:{storageKey:order.owner},createdAt:new Date().toISOString()});
        });
      }
      else if(admin){
        if(body.status==='REFUND_REQUESTED'){
          sendJson(res,409,{error:'请由学生在本人订单中填写理由并发起退款。'});return;
        }
        result=await serviceOrders.update(owner,body.id,body,true);
      }
      else if(url.pathname==='/api/mp/service-orders'){
        if((body.testMode===true||isStaffMiniSession(session))&&!canTestServiceCheckout(session)){sendJson(res,403,{error:'当前账号没有模拟付款权限。'});return;}
        result=await serviceOrders.create(owner,body,{testMode:canTestServiceCheckout(session)});
      }
      else if(url.pathname.endsWith('/update')){
        result=await serviceOrders.update(owner,body.id,body);
        if(result.status==='REVIEWING'&&!result.reviewDraft){
          await queuePaidDraft(result);
          result=serviceOrders.owned(owner,body.id);
        }
      }
      else if(url.pathname.endsWith('/recommendation'))result=await serviceOrders.shareRecommendation(owner,body.id,body);
      else {
        const order=serviceOrders.owned(owner,body.id);
        if(session.mode!=='user'){sendJson(res,403,{error:'演示账号不能发起真实支付。'});return;}
        const simulate=url.pathname.endsWith('/simulate-payment');
        if(order.xpay)return sendJson(res,409,{error:'已绑定微信沙箱交易，请查原单，勿重复支付。'});
        if(order.status==='TEST_CANCELED'){sendJson(res,409,{error:'该测试订单已撤销，请重新下单。'});return;}
        if((order.testMode||simulate)&&(!canTestServiceCheckout(session)||!order.testMode)){sendJson(res,403,{error:'只有已授权的管理员可以模拟自己的测试订单。'});return;}
        if(!order.testMode&&isStaffMiniSession(session)){sendJson(res,403,{error:'管理人员不会发起真实付款。请新建测试订单。'});return;}
        if(!order.testMode&&process.env.MP_SERVICE_FRAMEWORK_VISIBLE!=='true'){sendJson(res,503,{error:'正式收费尚未开放，请勿转账。'});return;}
        if(!order.testMode&&(body.acceptedPurchaseTerms!==true||body.purchaseNoticeVersion!==PURCHASE_NOTICE_VERSION)){sendJson(res,409,{error:'请更新小程序，并在付款前阅读和确认服务范围、金额及免责声明。'});return;}
        if(['cv_review','motivation_review'].includes(order.productId)){
          const source=reviewSource(order),named=String(source?.form?.latinName||source?.form?.name||'').trim();
          if(!source||!named||!String((source.tool==='cv'?source.form.education:source.form.targetProgram)||'').trim()){
            sendJson(res,409,{error:'请先填写并保存对应文书的资料，再在订单中补充保存后付款。'});return;
          }
        }
        if(order.testMode){
          if(simulate){
            if(body.confirmed!==true){sendJson(res,400,{error:'请先确认模拟付款。'});return;}
            const updated=await serviceOrders.simulatePaid(owner,order.id);
            if(!order.paymentId)await queuePaidDraft(updated);
            sendJson(res,200,{ok:true,order:serviceOrders.publicOrder(updated)},{'Cache-Control':'no-store'});return;
          }
          if(order.status!=='AWAITING_PAYMENT'){sendJson(res,409,{error:'当前测试订单无需重复付款。'});return;}
          sendJson(res,200,{ok:true,provider:'internal-test',amountFen:order.amountFen,title:order.title},{'Cache-Control':'no-store'});return;
        }
        if(wxServices.selected()){
          if(body.provider!=='wechat'){sendJson(res,409,{error:'请更新微信小程序后付款。'});return;}
          if(order.productId==='cv_review')verifyCvTimeline({toolKey:'cv',cvTimelinePolicy:1,form:reviewSource(order).form});
          if(!reviewReminders.configured()||(order.productId!=='recommendation_10'&&!OFFLINE_DOCUMENT_TRANSLATION)){sendJson(res,503,{error:'服务尚未就绪，请稍后再试。'});return;}
          sendJson(res,200,{ok:true,...await wxServices.checkout(order,session.openid)},{'Cache-Control':'no-store'});return;
        }
        sendJson(res,200,{ok:true,provider:'alipay',checkoutUrl:alipayWeb.makeLink(order)},{'Cache-Control':'no-store'});return;
      }
      sendJson(res,200,{ok:true,...(result.payment?result:{order:serviceOrders.publicOrder(result)})},{'Cache-Control':'no-store'});
    }catch(error){sendJson(res,error.statusCode||(/Payload too large/i.test(error.message||'')?413:400),{error:error.statusCode?error.message:'请求处理失败，请检查资料或稍后重试。'});}
    return;
  }

  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return;
  }

  if (await releaseRoutes(req, res, url)) return;
  if (await catalogRoutes(req, res, url)) return;
  const cardFiles={"/api/mp/public/after-sales-contact.jpg":"after-sales-contact.jpg","/api/mp/public/cctalk-card.jpg":"cctalk-card.jpg"};
  if(["GET","HEAD"].includes(req.method) && Object.hasOwn(cardFiles,url.pathname)) {
    await sendAboutPoster(req,res,cardFiles[url.pathname]); return;
  }

  if (["GET", "HEAD"].includes(req.method) && url.pathname === "/api/mp/public/about-poster.jpg") {
    await sendAboutPoster(req, res);
    return;
  }

  if (req.method === "GET" && (url.pathname === "/admin" || url.pathname.startsWith("/admin/"))) {
    sendAdminWebAsset(res, url.pathname);
    return;
  }

  if (req.method === "GET" && url.pathname === "/health") {
    const templateDiagnostics = getBookingTemplateDiagnostics();
    const paymentConfiguration = getPaymentConfiguration();
    sendJson(res, 200, {
      ok: true,
      service: "liude-xiaozhan-miniprogram-backend",
      releaseVersion: "20260906-review-qa-final",
      wechatServiceOrdersV1:true,
      cosOrderJournal:journal?(journal.ready()?'ready':'unavailable'):'disabled',
      orderMigration,
      adminPennyStorage:Boolean(penny?.ready()&&!MP_ALLOW_DEV_LOGIN),
      adminSettlementReady:Boolean(penny?.canPay()&&!MP_ALLOW_DEV_LOGIN),
      studentPreviewSupported:true,
      virtualSandboxConfigured:virtualSandbox.ready(),
      virtualPushConfigured:xpayPush.ready(),
      adminIapConfigured:adminIap.ready(),adminIapTrial:process.env.MP_ADMIN_IAP_TRIAL==='enabled',
      wechatServiceCheckoutReady:wxServices.ready(),
      deployCommit: String(process.env.RENDER_GIT_COMMIT || "").slice(0, 40),
      aboutPosterAvailable: fs.existsSync(path.join(__dirname, "assets", "about-us-20260830.jpg")),
      engine: "mini-program-standalone",
      transcriptEngine: "pdf-ocr-embedded-fallback-20260730",
      transcriptEmbeddedImageFallback: true,
      recommendationEngineVersion: "cross-domain-evidence-20260826",
      recommendationReviewedTranscriptReuseEnabled: true,
      recommendationFileReplayDisabled: true,
      adminStudentDossiersEnabled: true,
      paymentReminderConfigured:reviewReminders.configured(),refundNoticeConfigured:refunds.configured(false),refundTestNoticeConfigured:refunds.configured(true),refundExecutionEnabled:refunds.enabled(),
      adminTestOrderCancellationEnabled: true,
      webSeparated: true,
      wechatConfigured: Boolean(WECHAT_APPID && WECHAT_SECRET),
      openLogin: MP_OPEN_LOGIN,
      demoLoginEnabled: MP_ALLOW_DEV_LOGIN,
      whitelistSize: MP_ALLOWED_OPENIDS.length,
      deniedOpenidLogging: MP_LOG_DENIED_OPENID,
      loginOpenidLogging: MP_LOG_LOGIN_OPENID,
      freeRecommendationCounts: MP_FREE_RECOMMENDATION_COUNTS,
      bookingNotificationConfigured: Boolean(
        MP_BOOKING_WEBHOOK_URL ||
          Object.keys(MP_BOOKING_TEACHER_WEBHOOKS).length ||
          (MP_BOOKING_NOTIFY_ENABLED && MP_BOOKING_TEMPLATE_ID && templateDiagnostics.valid && getAllTeacherOpenids().length)
      ),
      bookingNotifyAllTeachers: true,
      bookingSubscriptionMode: MP_BOOKING_SUBSCRIPTION_MODE,
      bookingMiniprogramState: MP_BOOKING_MINIPROGRAM_STATE,
      bookingWebhookCount: getBookingWebhookUrls().length,
      bookingCancellationNotificationConfigured: getBookingWebhookUrls().length > 0,
      bookingTeacherOpenidCount: getAllTeacherOpenids().length,
      bookingTeacherRoleCounts: Object.fromEntries(
        Object.entries(MP_TEACHER_OPENIDS).map(([key, values]) => [key, compactStringArray(values).length])
      ),
      bookingOwnerOpenidCount: compactStringArray(MP_OWNER_OPENIDS).length,
      bookingAdminOpenidCount: compactStringArray(MP_ADMIN_OPENIDS).length,
      bookingTemplateFieldsConfigured: templateDiagnostics.configured,
      bookingTemplateFieldsValid: templateDiagnostics.valid,
      bookingTemplateFieldKeys: templateDiagnostics.keys,
      courseModuleEnabled: true,
      courseAdminSynchronized: true,
      courseDeleteEnabled: true,
      courseVideoDeleteEnabled: true,
      courseVideoChunkUploadEnabled: true,
      courseVideoMaxBytes: MP_MAX_COURSE_VIDEO_BYTES,
      courseVideoChunkBytes: MP_COURSE_VIDEO_CHUNK_BYTES,
      courseVideoStoragePersistent: persistentStorageConfigured(),
      cosStorageEnabled: cosStorage.enabled,
      cosStorageConfigured: cosStorage.configured,
      cosStorageActive: cosStorage.active,
      cosStorageRegion: cosStorage.active ? cosStorage.region : "",
      cosPrivateBucketExpected: true,
      courseBundledGermanVideoEnabled: getCourseVideoFileInfo(
        getCourseVideoPath(BUNDLED_GERMAN_COURSE_VIDEO_FILE)
      ).exists,
      courseBundledGermanVideoBytes: getCourseVideoFileInfo(
        getCourseVideoPath(BUNDLED_GERMAN_COURSE_VIDEO_FILE)
      ).size,
      adminWebEnabled: Boolean(MP_ADMIN_WEB_TOKEN && fs.existsSync(path.join(ADMIN_WEB_DIR, "index.html"))),
      courseMediaSigned: true,
      courseMediaSigningStable: Boolean(process.env.MP_MEDIA_SIGNING_SECRET || WECHAT_SECRET),
      sessionTokensStateless: true,
      sessionTokenTtlSeconds: MP_SESSION_TTL_SECONDS,
      sessionSigningStable: Boolean(process.env.MP_SESSION_SECRET || process.env.MP_MEDIA_SIGNING_SECRET || WECHAT_SECRET),
      companyDatabaseEnabled: false,
      companyDatabaseIntegrationReserved: true,
      studentUploadDatabaseEnabled: false,
      studentUploadTeacherReviewEnabled: true,
      studentUploadStorageMode: cosStorage.active
        ? "private-tencent-cos"
        : externalPersistentDataDirConfigured()
          ? "persistent-filesystem"
          : "ephemeral-filesystem",
      studentUploadDownloadEnabled: true,
      customerMessagingEnabled: true,
      customerMessageWebhookConfigured: getCustomerMessageWebhookUrls().length > 0,
      customerMessageWebhookCount: getCustomerMessageWebhookUrls().length,
      customerMessageWebhookPrivacyProtected: true,
      customerMessageCount: readJsonlFile(MP_MESSAGES_FILE).length,
      documentPdfExportEnabled: true,
      documentWordExportEnabled: true,
      documentDownloadFree: MP_DOCUMENT_DOWNLOAD_FREE,
      documentTemplateVersion: DOCUMENT_TEMPLATE_VERSION,
      matchingPdfLayoutVersion: MATCHING_PDF_LAYOUT_VERSION,
      documentLogoWatermarkEnabled: fs.existsSync(DOCUMENT_LOGO_PATH),
      documentPdfFontEmbedded: fs.existsSync(DOCUMENT_PDF_FONT_PATH),
      documentForeignLanguageGuardEnabled: true,
      documentDraftEngine: "factual-local-structured-draft-v2",
      documentOutputTimezone: DOCUMENT_TIMEZONE,
      documentLanguages: ["de", "en"],
      documentGermanFormatCvEnabled: true,
      documentProfessionalReview: "人工咨询",
      courseDescriptionPublicEnabled: false,
      paymentStatus: paymentConfiguration.status,
      paymentReady: paymentConfiguration.ready,
      paymentMerchantConfigured: paymentConfiguration.merchantConfigured,
      paymentConfigurationComplete: paymentConfiguration.configurationComplete,
      paymentIntegrationPrepared: paymentConfiguration.integrationPrepared,
      paymentMissingKeys: paymentConfiguration.missingKeys,
      paymentProductCount: paymentConfiguration.products.length,
      paymentOrderPersistenceConfigured: persistentStorageConfigured(),
      paymentBankAccountExposedToClient: false,
      profileLockEnabled: true,
      profileStructuredContactEnabled: true,
      contactVerificationConfigured: false,
      externalPersistentDataDirConfigured: externalPersistentDataDirConfigured(),
      persistentStorageConfigured: persistentStorageConfigured(),
      studentDataPersistenceRisk: !persistentStorageConfigured(),
    });
    return;
  }

  const courseVideoMatch = url.pathname.match(/^\/api\/mp\/course-video\/([^/]+)$/);
  if (req.method === "GET" && courseVideoMatch) {
    await sendCourseVideo(req, res, decodeURIComponent(courseVideoMatch[1]), url);
    return;
  }

  const adminMaterialFileMatch = url.pathname.match(/^\/api\/mp\/admin\/material-file\/([^/]+)$/);
  if (req.method === "GET" && adminMaterialFileMatch) {
    await sendStoredUpload(req, res, decodeURIComponent(adminMaterialFileMatch[1]), true);
    return;
  }

  const materialFileMatch = url.pathname.match(/^\/api\/mp\/material-file\/([^/]+)$/);
  if (req.method === "GET" && materialFileMatch) {
    await sendStoredUpload(req, res, decodeURIComponent(materialFileMatch[1]), false);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/demo/login") {
    if (!MP_ALLOW_DEV_LOGIN) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }
    handleDemoLogin(res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/user/login") {
    handleUserLogin(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/session") {
    handleSession(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/profile") {
    handleGetProfile(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/profile") {
    handleSaveProfile(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/company-account") {
    handleBindCompanyAccount(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/usage") {
    handleUsageEvent(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/demo-cases") {
    handleDemoCases(req, res);
    return;
  }

  const demoCaseMatch = url.pathname.match(/^\/api\/mp\/demo-cases\/(\d+)$/);
  if (req.method === "GET" && demoCaseMatch) {
    handleDemoCase(req, res, demoCaseMatch[1]);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/recommend") {
    handleRecommend(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/transcript-preview") {
    handleTranscriptPreview(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/material-access") {
    handleMaterialAccess(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/material-draft") {
    handleMaterialDraft(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith("/api/mp/document-draft-jobs/")) {
    handleOfflineDraftJob(req, res, url);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/material/upload") {
    handleMaterialUpload(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/materials") {
    handleUserUploads(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/material/delete") {
    handleDeleteMaterial(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/document/pdf") {
    handleDocumentPdf(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/document/word") {
    handleDocumentWord(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/courses") {
    handleCourses(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/admin/courses") {
    handleAdminCourses(req, res);
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/mp/admin/course-students") { handleCourseStudents(req,res);return; }

  if (req.method === "POST" && url.pathname === "/api/mp/admin/courses") {
    handleAdminCourseSave(req, res);
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/mp/admin/document-translation-test") {
    const session = requireSession(req, res);
    if (!session) return;
    if (!isAdminSession(session)) { sendJson(res, 403, { error: "需要管理员权限。" }); return; }
    try {
      const result = await generateDocumentDraft({ toolKey: "motivation", language: "de", documentTranslationConsent: true, translationProvider: OFFLINE_DOCUMENT_TRANSLATION ? "offline" : "openai", form: { latinName: "TEST Applicant", schoolMajor: "我于2024年完成机械工程本科学习。", targetProgram: "机械工程硕士", germanyOrigin: "我希望学习机械设计。" } }, session.openid);
      sendJson(res, 200, { ok: true, draft: result.draft, source: result.source });
    } catch (error) { sendJson(res, error.statusCode || 503, { error: error.statusCode ? error.message : "测试失败，请稍后重试。" }); }
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/mp/admin/course-hide") {
    const session = requireSession(req, res);
    if (!session) return;
    if (!isAdminSession(session)) { sendJson(res, 403, { error: "需要管理员权限。" }); return; }
    try {
      const body = JSON.parse(await readBody(req) || "{}");
      const course = readCourseRecords().find(item => item.id === body.id);
      if (!course) { sendJson(res, 404, { error: "课程不存在。" }); return; }
      writeCourseRecord({ ...course, status: "draft", updatedAt: new Date().toISOString() });
      recordUsage(session, "admin.course.hide", { id: course.id });
      sendJson(res, 200, { ok: true });
    } catch (error) { sendJson(res, 400, { error: "下架失败，请刷新后重试。" }); }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/admin/course-video") {
    handleAdminCourseVideoUpload(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/admin/course-video/init") {
    handleAdminCourseVideoInit(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/admin/course-video/chunk") {
    handleAdminCourseVideoChunk(req, res, url);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/admin/course-video/complete") {
    handleAdminCourseVideoComplete(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/admin/course-video/abort") {
    handleAdminCourseVideoAbort(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/admin/course-video/delete") {
    handleAdminCourseVideoDelete(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/admin/course/delete") {
    handleAdminCourseDelete(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/booking/slots") {
    handleBookingSlots(req, res, url);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/booking/config") {
    handleBookingConfig(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/bookings") {
    handleUserBookings(req, res, url);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/booking/cancel") {
    handleCancelBooking(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/admin/bookings") {
    handleAdminBookings(req, res, url);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/admin/uploads") {
    handleAdminUploads(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/messages") {
    handleUserMessages(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/messages") {
    handleUserMessageSend(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/admin/messages") {
    handleAdminMessages(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/admin/messages/reply") {
    handleAdminMessageReply(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/admin/export") {
    handleAdminExport(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/admin/stats") {
    handleAdminStats(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/booking") {
    handleBooking(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/payment/create") {
    await handlePaymentCreate(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/payment/status") {
    handlePaymentStatus(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/payment/order") {
    handlePaymentOrder(req, res, url);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/mp/payment/notify") {
    await handlePaymentNotification(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/mp/admin/payment-orders") {
    handleAdminPaymentOrders(req, res);
    return;
  }

  sendJson(res, 404, { error: "Not found" });
});

initializeCosPersistence()
  .then(async()=>{
    if(freezeOrders)orderMigration='blocked';
    if(journal){
    if(!wxServices.selected())throw Error('WeChat provider required');
    try{
      await journal.init();
      try{await penny.init();}catch{console.error('Admin test ledger unavailable');}
      if(orderMigration==='inactive')orderMigration='replayed';
    }catch{console.error('Order journal unavailable; checkout blocked');}
  }})
  .catch((error) => {
    console.error("COS persistence initialization failed; local fallback remains available:", error.message);
  })
  .finally(() => {
    server.listen(PORT, () => {
      const reminderTimer=setInterval(()=>{
        if(freezeOrders||journal&&!journal.ready())return;
        if(!MP_ALLOW_DEV_LOGIN&&process.env.MP_INTERNAL_TEST_CHECKOUT!=='false')void xpayOrders.tick().catch(()=>console.warn('Sandbox reconciliation deferred'));
        if(!MP_ALLOW_DEV_LOGIN&&journal?.ready()&&adminIap.ready())void adminTrials.tick().catch(()=>console.warn('IAP reconciliation deferred'));
        for(const worker of [reviewReminders,testReviewReminders])void worker.tick().catch(()=>console.warn("Review reminder state could not be updated"));
        void refunds.tick().catch(()=>console.warn('Refund processing deferred'));
      },5000);
      reminderTimer.unref();
      server.once('close',()=>clearInterval(reminderTimer));
      console.log(`Liude Xiaozhan Mini Program adapter running at http://127.0.0.1:${PORT}`);
      console.log("Recommendation engine: mini-program standalone");
      console.log(`User whitelist: ${MP_ALLOWED_OPENIDS.length ? `${MP_ALLOWED_OPENIDS.length} openid(s)` : "empty"}`);
    });
  });

module.exports = server;
module.exports.testHelpers = {
  buildBookingWebhookContent,
  buildCustomerMessageWebhookContent,
  buildFallbackRecommendation,
  createBrandedDocx,
  createCvTableDocx,
  createMatchingTablePdf,
  createWatermarkedPdf,
  clearSessions() {
    sessions.clear();
  },
  formatDocumentDateTime,
  parseDocumentSections,
  paginatePdfText,
  shouldUseRecommendationFallback,
  wrapPdfText,
};
