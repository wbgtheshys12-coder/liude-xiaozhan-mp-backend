const api = require("../../utils/api");
const env = require("../../utils/env");

function requestPayment(options) {
  return new Promise((resolve, reject) => {
    wx.requestPayment({ ...options, success: resolve, fail: reject });
  });
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
function reviewSnapshot(productId,profile,note) {
  const tool=productId==="cv_review"?"cv":productId==="motivation_review"?"motivation":"";
  const saved=tool?wx.getStorageSync(env.scopedKey(`liude_user_tool_form_${tool}`)):null;
  return {profile,note,...(saved?.form?{document:{type:tool,language:saved.outputLanguage,form:saved.form,unreviewedDraft:saved.draft||""}}:{})};
}

Page({
  data: {
    loading: true,
    profile: {},
    payment: {
      title: "免费内测中",
      message: "当前已开放功能暂不收费。",
      paymentReady: false,
      documentDownloadFree: true,
      checklist: [],
      products: []
    },
    session: {},
    accountStorageKey: "已登录",
    canManagePayment: false,
    payingProductId: "",
    lastOrder: null,
    serviceCatalog: null, serviceOrders: [], serviceNote: '', serviceBusy: false
  },

  onLoad(options){
    this.focusReviewOrder=/^svc_[0-9a-f-]{36}$/.test(options.order||"")?options.order:"";
  },
  onShow() {
    const session = wx.getStorageSync(env.STORAGE_KEYS.session) || {};
    const roles = session.user || session;
    this.setData({
      session,
      accountStorageKey: session.user?.storageKey || "已登录",
      canManagePayment: Boolean(roles.isAdmin || roles.isOwner || roles.isTeacher || roles.canManageBookings)
    });
    this.loadProfile();
    this.loadServices();
  },

  loadServices(){
    Promise.all([api.request({url:'/api/mp/services/catalog'}),api.request({url:'/api/mp/service-orders'})]).then(([catalog,result])=>{
      const paymentProducts=new Set(catalog.plans.filter(p=>p.checkoutEnabled).map(p=>p.id));
      const serviceOrders=(result.records||[]).map(order=>({...order,checkoutEnabled:Boolean(order.testMode)===Boolean(catalog.internalTestCheckout)&&paymentProducts.has(order.productId)}));
      const focus=this.focusReviewOrder;
      this.setData({serviceCatalog:catalog,serviceOrders},()=>{
        if(focus&&serviceOrders.some(order=>order.id===focus))wx.pageScrollTo({selector:`#service-${focus}`,duration:250});
        this.focusReviewOrder="";
      });
    }).catch(()=>{if(this.data.serviceCatalog?.visible)wx.showToast({title:'服务订单暂未刷新',icon:'none'});});
  },
  editServiceNote(event){this.setData({serviceNote:event.detail.value||''});},
  openReviewMessages(){wx.navigateTo({url:"/pages/messages/messages"});},
  async openReviewedFile(event){
    if(this.data.serviceBusy || !api.ensureLogin())return;
    this.setData({serviceBusy:true});
    try{
      const filePath=await api.downloadReviewedFile(event.currentTarget.dataset.id);
      await new Promise((resolve,reject)=>wx.openDocument({filePath,fileType:"pdf",showMenu:true,success:resolve,fail:reject}));
    }catch(error){wx.showModal({title:"暂不能打开核对版",content:error.message||error.errMsg||"请联系文书老师",showCancel:false});}
    finally{this.setData({serviceBusy:false});}
  },
  async supplementService(event){
    if(this.data.serviceBusy)return;
    const order=this.data.serviceOrders.find(o=>o.id===event.currentTarget.dataset.id);if(!order)return;
    this.setData({serviceBusy:true});
    try{await api.request({url:'/api/mp/service-orders/update',method:'POST',data:{id:order.id,revision:order.revision,snapshot:reviewSnapshot(order.productId,this.data.profile,this.data.serviceNote)}});this.loadServices();wx.showToast({title:order.status==='AWAITING_PAYMENT'?'文书资料已同步':'已补充，待老师处理',icon:'none'});}
    catch(error){wx.showModal({title:'未能保存',content:error.message||'请刷新重试',showCancel:false});}finally{this.setData({serviceBusy:false});}
  },
  async reserveService(event){
    if(this.data.serviceBusy)return;
    const id=event.currentTarget.dataset.id,plan=this.data.serviceCatalog?.plans.find(p=>p.id===id);if(!plan)return;
    const agreed=await new Promise(resolve=>wx.showModal({title:'确认服务范围与资料授权',content:`${plan.scope}\n价格：${plan.priceText}。\n免责声明：${this.data.serviceCatalog.disclaimer}\n同意将本单填写资料、联系方式及已保存的对应初稿通过后台提供给负责老师吗？资料只在后台查看；如没有完整初稿，可由小程序后台的本地翻译程序生成。此步骤只建单，不扣款。`,confirmText:'同意建单',success:r=>resolve(r.confirm),fail:()=>resolve(false)}));
    if(!agreed)return;this.setData({serviceBusy:true});
    try{
      await api.request({url:'/api/mp/service-orders',method:'POST',data:{productId:id,clientRequestId:`service-${Date.now()}-${Math.random().toString(36).slice(2)}`,termsVersion:this.data.serviceCatalog.termsVersion,acceptedTerms:true,shareWithTeacher:true,snapshot:reviewSnapshot(id,this.data.profile,this.data.serviceNote)}});
      this.loadServices();wx.showToast({title:this.data.serviceCatalog?.internalTestCheckout?'已创建测试订单':'已建单，尚未付款',icon:'none'});
    }catch(error){wx.showModal({title:'未能建单',content:error.message||'请稍后重试',showCancel:false});}finally{this.setData({serviceBusy:false});}
  },
  async checkoutService(event){
    if(this.data.serviceBusy)return;this.setData({serviceBusy:true});
    try{
      const id=event.currentTarget.dataset.id;
      const order=this.data.serviceOrders.find(item=>item.id===id);
      const result=await api.request({url:'/api/mp/service-orders/checkout',method:'POST',data:{id}});
      if(result.provider==='internal-test'&&order?.testMode&&this.data.serviceCatalog?.internalTestCheckout){
        const confirmed=await new Promise(resolve=>wx.showModal({
          title:'内部测试收银台',
          content:`${result.title}\n订单金额：¥${(result.amountFen/100).toFixed(2)}\n实际扣款：¥0.00（不跳转支付宝）`,
          confirmText:'模拟付款',cancelText:'取消',success:r=>resolve(r.confirm),fail:()=>resolve(false)
        }));
        if(!confirmed)return;
        await api.request({url:'/api/mp/service-orders/simulate-payment',method:'POST',data:{id,confirmed:true}});
        this.loadServices();
        wx.showModal({title:'模拟付款成功',content:order.productId==='recommendation_10'?'回到「院校专业匹配」可使用一次最多 10 所的模拟推荐。未扣款。':'测试订单已进入文书老师工作台，可继续测试核对和交付。未扣款。',showCancel:false});
        return;
      }
      if(order?.testMode||this.data.serviceCatalog?.internalTestCheckout)throw new Error('测试模式不会发起真实付款，请刷新订单。');
      if(result.provider!=='alipay'||!/^https:\/\/[^/]+\/checkout\/alipay\?ticket=[\w.-]+$/.test(result.checkoutUrl||''))throw new Error('收银台链接无效，请返回订单重试。');
      wx.showModal({title:'企业支付宝网页收银台',content:'复制付款链接后在独立浏览器打开。链接10分钟内有效，请勿转发。付款后回本页刷新订单，切勿重复付款。',confirmText:'复制链接',success:r=>{
        if(r.confirm)wx.setClipboardData({data:result.checkoutUrl,fail:()=>wx.showToast({title:'复制失败，请重试',icon:'none'})});
      }});
    }
    catch(error){wx.showModal({title:'付款未完成',content:error.message||error.errMsg||'请稍后重试',showCancel:false});}
    finally{this.setData({serviceBusy:false});}
  },

  loadProfile() {
    this.setData({ loading: true });
    Promise.all([api.getProfile(), api.getPaymentStatus().catch(() => null)])
      .then(([result, payment]) => {
        const normalizedPayment = payment
          ? {
              ...this.data.payment,
              ...payment,
              checklist: Array.isArray(payment.checklist) ? payment.checklist : [],
              products: Array.isArray(payment.products) ? payment.products : []
            }
          : this.data.payment;
        this.setData({
          profile: result.profile || {},
          payment: normalizedPayment
        });
      })
      .catch((error) => wx.showToast({ title: error.message || "账号读取失败", icon: "none" }))
      .finally(() => this.setData({ loading: false }));
  },

  copyAccountStorageKey() {
    if (!this.data.accountStorageKey || this.data.accountStorageKey === "已登录") return;
    wx.setClipboardData({
      data: this.data.accountStorageKey,
      success: () => wx.showToast({ title: "账号标识已复制", icon: "success" })
    });
  },

  startPayment(event) {
    const productId = String(event.currentTarget.dataset.productId || "");
    if (!productId || this.data.payingProductId) return;
    if (!this.data.payment.paymentReady) {
      wx.showModal({
        title: this.data.payment.title || "收费尚未开放",
        content: this.data.payment.message || "当前暂不能发起付款。",
        showCancel: false
      });
      return;
    }
    this.setData({ payingProductId: productId, lastOrder: null });
    const clientRequestId = `mp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    api
      .createPayment(productId, clientRequestId)
      .then((result) =>
        requestPayment(result.payment).then(() => {
          this.setData({ lastOrder: result.order || null });
          return this.confirmOrder(result.order?.outTradeNo);
        })
      )
      .catch((error) => {
        const message = error?.errMsg || error?.message || "付款未完成";
        if (/cancel/i.test(message)) {
          wx.showToast({ title: "已取消付款", icon: "none" });
          return;
        }
        wx.showModal({ title: "付款未完成", content: message, showCancel: false });
      })
      .finally(() => this.setData({ payingProductId: "" }));
  },

  async confirmOrder(outTradeNo) {
    if (!outTradeNo) return;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      if (attempt > 0) await wait(1200);
      try {
        const result = await api.getPaymentOrder(outTradeNo);
        this.setData({ lastOrder: result.order || null });
        if (result.order?.status === "PAID") {
          wx.showModal({
            title: "支付成功",
            content: "服务权益已绑定到当前微信账号，可立即使用。",
            showCancel: false
          });
          this.loadProfile();
          return;
        }
      } catch (error) {
        if (attempt === 5) throw error;
      }
    }
    wx.showModal({
      title: "支付结果确认中",
      content: "微信支付结果可能稍有延迟，请稍后重新进入本页面查看权益状态。请勿重复付款。",
      showCancel: false
    });
  }
});
