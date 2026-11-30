const test = require("node:test");
const assert = require("node:assert/strict");
const { cvPreview, letterPreview } = require("../miniprogram/utils/document-offer");
const { availableOffer, showOffer } = require("../miniprogram/utils/service-entry");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("free preview has only the first actual paragraph or education entry, in either language", () => {
  for (const [lang, heading, greeting, closing] of [["en","EDUCATION","Dear Admissions Committee,","Yours faithfully,"], ["de","AUSBILDUNG","Sehr geehrte Damen und Herren,","Mit freundlichen Grüßen"]]) {
    const cv = cvPreview(`Name: Do not include\n\n${heading}\nFirst school\nSecond school\n\nOther section\nPrivate detail`, lang);
    assert.match(cv, /First school/);
    assert.doesNotMatch(cv, /Name|Second school|Private detail/);
    assert.equal(cvPreview(cv, lang), cv);
    assert.doesNotMatch(cvPreview("PRIVATE\nDo not include", lang), /Do not include/);
    const letter = letterPreview(`Private email\n\n${greeting}\n\nFirst paragraph.\n\nSecond paragraph.\n\n${closing}`, lang);
    assert.match(letter, /First paragraph/);
    assert.doesNotMatch(letter, /Private email|Second paragraph/);
    assert.equal(letterPreview(letter, lang), letter);
  }
});

test("viewing optional pricing never navigates on dismissal or opens unavailable plans", () => {
  let dialog, destination;
  global.wx = { showModal: options => { dialog = options; }, navigateTo: options => { destination = options.url; } };
  try {
    const id = "recommendation_10";
    const plan = { id, checkoutEnabled: true, title: "Test", priceText: "¥199.00", scope: "前2所免费" };
    const catalog = { visible: true, internalTestCheckout: true, plans: [plan] };
    assert.equal(availableOffer({ ...catalog, visible: false }, id), null);
    showOffer({ ...catalog, plans: [{ ...plan, checkoutEnabled: false }] }, id);
    assert.equal(dialog, undefined);
    showOffer(catalog, id);
    assert.match(dialog.content, /免费推荐结果可继续使用[\s\S]*测试不扣款[\s\S]*不创建订单或付款/);
    dialog.success({ confirm: false });
    assert.equal(destination, undefined);
    dialog.success({ confirm: true });
    assert.equal(destination, "/pages/account/account?plan=recommendation_10");
  } finally { delete global.wx; }
});

test("orders stay visible if pricing is unavailable and checkout waits for explicit confirmation", async () => {
  const calls = [];
  let page, dialog, scrolledTo;
  const order = { id:"example-id", title:"留德简历", scope:"包含人工核对", status:"AWAITING_PAYMENT", amountFen:19900, productId:"cv_review", testMode:true };
  const catalog = { visible:true, internalTestCheckout:true, plans:[{ id:"cv_review", checkoutEnabled:true }], disclaimer:"不承诺录取或签证结果", purchaseNoticeVersion:"v1" };
  let failCatalog = true;
  const api = { request: async options => {
    calls.push(options);
    if (options.url.endsWith("/catalog")) {
      if (failCatalog) throw new Error("offline");
      return catalog;
    }
    if (options.url.endsWith("/checkout")) return { provider:"internal-test" };
    return { records:[order] };
  }};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../miniprogram/pages/account/account.js"), "utf8"), {
    require: name => name.endsWith("/api") ? api : {},
    Page: value => { page = value; },
    getApp: () => ({ globalData:{token:"fixture"} }),
    wx: { pageScrollTo: options => { scrolledTo=options.selector; }, showModal: options => { dialog=options; } }
  });
  page.setData = (values, then) => { Object.assign(page.data,values); if (then) then(); };
  page.onLoad({section:"orders"});
  await page.loadServices();
  assert.equal(page.data.serviceOrders.length, 1);
  assert.equal(scrolledTo, "#service-orders");
  assert.equal(page.data.serviceOrders[0].checkoutEnabled, false);
  failCatalog = false;
  await page.loadServices();
  const tap = { currentTarget:{dataset:{id:order.id}} };
  const cancelled = page.checkoutService(tap);
  assert.match(dialog.content, /实际扣款：¥0\.00[\s\S]*免责声明/);
  dialog.success({confirm:false});
  await cancelled;
  assert.equal(calls.some(call => call.method === "POST"), false);
  const completed = page.checkoutService(tap);
  dialog.success({confirm:true});
  await completed;
  const posts = calls.filter(call => call.method === "POST");
  assert.equal(posts.length, 2);
  assert.equal(posts[0].data.purchaseNoticeVersion, "v1");
  assert.match(posts[1].url, /simulate-payment$/);
});
