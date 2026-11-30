const api = require("../../utils/api");
const studentProfile = require("../../utils/profile");
const messageHistory = require("../../utils/message-history");

function formatTime(value) {
  if (!value) return "";
  const date = new Date(value);
  const pad = (number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatRefreshTime() {
  const date = new Date();
  const pad = (number) => String(number).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

Page({
  data: {
    contactCard:require("../../utils/env").API_BASE_URL+"/api/mp/public/after-sales-contact.jpg",
    loading: true,
    sending: false,
    records: [],
    historyCleared: false,
    content: "",
    count: 0,
    privacyNote: "",
    profile: studentProfile.normalize({}),
    profileComplete: false,
    scrollTarget: "",
    refreshedText: ""
  },

  onShow() {
    const token = getApp().globalData.token;
    const cutoff = messageHistory.clearedBefore();
    const resetDraft = (this.visibleToken !== undefined && this.visibleToken !== token) || (this.visibleCutoff !== undefined && this.visibleCutoff !== cutoff);
    this.visibleToken = token;
    this.visibleCutoff = cutoff;
    this.setData({records: [], count: 0, ...(resetDraft ? {content:''} : {}), historyCleared: Boolean(cutoff)});
    if (!getApp().globalData.token) { this.setData({ loading: false }); return; }
    this.loadMessages();
    this.stopPolling();
    this.messageTimer = setInterval(() => this.loadMessages(true), 15000);
  },

  onHide() {
    this.stopPolling();
  },

  onUnload() {
    this.stopPolling();
  },

  stopPolling() {
    if (this.messageTimer) {
      clearInterval(this.messageTimer);
      this.messageTimer = null;
    }
  },

  onPullDownRefresh() {
    this.loadMessages().finally(() => wx.stopPullDownRefresh());
  },

  loadMessages(silent = false) {
    const accountToken = getApp().globalData.token;
    if (!silent) this.setData({ loading: true });
    return api
      .getMessages()
      .then((result) => {
        if (accountToken !== getApp().globalData.token) return;
        const records = messageHistory.visible(result.records).map((record) => ({ ...record, timeText: formatTime(record.createdAt) }));
        const profile = studentProfile.store(result.profile || studentProfile.getStored());
        const profileComplete = Boolean(result.complete || studentProfile.isComplete(profile));
        this.setData({
          records,
          count: records.length,
          historyCleared: Boolean(messageHistory.clearedBefore()),
          privacyNote: result.privacyNote || "",
          profile,
          profileComplete,
          refreshedText: `最近更新 ${formatRefreshTime()}`,
          scrollTarget: ""
        });
        if (records.length) {
          wx.nextTick(() => this.setData({ scrollTarget: `msg-${records[records.length - 1].id}` }));
        }
      })
      .catch((error) => {
        if (!silent) wx.showToast({ title: error.message || "消息读取失败", icon: "none" });
      })
      .finally(() => {
        if (!silent) this.setData({ loading: false });
      });
  },

  inputContent(event) {
    this.setData({ content: String(event.detail.value || "").slice(0, 1000) });
  },

  onLoad(options) {
    if(options.channel==="after_sales"){this.setData({afterSales:true});wx.setNavigationBarTitle({title:"售后服务"});}
    if (options.course) this.setData({ content: `【课程反馈：${options.course}】\n` });
  },
  viewContact(){wx.previewImage({urls:[this.data.contactCard]});},
  openReviewedOrder(event){
    const id=event.currentTarget.dataset.order;
    if(/^svc_[0-9a-f-]{36}$/.test(id||""))wx.navigateTo({url:`/pages/account/account?order=${encodeURIComponent(id)}`});
  },

  sendMessage() {
    if (!api.ensureLogin()) return;
    const content = String(this.data.content || "").trim();
    if (!content) {
      wx.showToast({ title: "请填写咨询内容", icon: "none" });
      return;
    }
    if (this.data.sending) return;
    this.setData({ sending: true });
    api
      .sendMessage(content,this.data.afterSales?"after_sales":"consult")
      .then((result) => {
        this.setData({ content: "" });
        wx.showToast({ title: result.message || "发送成功", icon: "success" });
        return this.loadMessages();
      })
      .catch((error) => wx.showToast({ title: error.message || "发送失败", icon: "none" }))
      .finally(() => this.setData({ sending: false }));
  }
});
