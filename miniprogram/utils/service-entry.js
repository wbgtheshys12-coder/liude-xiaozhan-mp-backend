const api = require("./api");

const CONTEXT = {
  recommendation_10: "当前免费推荐结果可继续使用。",
  motivation_review: "已生成的免费内容可继续查看和导出。",
  cv_review: "已生成的免费内容可继续查看和导出。"
};

function availableOffer(catalog, id) {
  if (!Object.prototype.hasOwnProperty.call(CONTEXT, id) || catalog?.visible !== true) return null;
  return (catalog.plans || []).find(plan => plan.id === id && plan.checkoutEnabled === true) || null;
}

async function loadOffers() {
  if (!getApp().globalData.token) return null;
  return api.request({ url: "/api/mp/services/catalog" }).catch(() => null);
}

function showOffer(catalog, id) {
  const plan = availableOffer(catalog, id);
  if (!plan) return;
  const price = catalog.internalTestCheckout ? `参考标价：${plan.priceText} · 内部测试不扣款` : `服务价格：${plan.priceText}`;
  wx.showModal({
    title: plan.title,
    content: [CONTEXT[id], plan.scope, price, "仅查看详情，不创建订单或付款。"].join("\n"),
    confirmText: "查看详情",
    cancelText: "继续浏览",
    success: result => { if (result.confirm) wx.navigateTo({ url: `/pages/account/account?plan=${encodeURIComponent(id)}` }); }
  });
}

module.exports = { availableOffer, loadOffers, showOffer };
