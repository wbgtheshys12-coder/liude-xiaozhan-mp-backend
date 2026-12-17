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
function latestRecommendationForTeacher() {
  const local=wx.getStorageSync(env.scopedKey(env.STORAGE_KEYS.latestRecommendation));
  const recommendations=(Array.isArray(local?.recommendations)?local.recommendations:[])
    .filter(row=>typeof row?.university==='string' && typeof row?.program==='string').slice(0,10)
    .map(({university,program,degree,city,matchPercent,reason})=>({university,program,degree,city,matchPercent,reason}));
  return recommendations.length ? { recommendations, internalTest:local.internalTest===true } : null;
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
    serviceCatalog: null, serviceOrders: [], ordersLoading: true, ordersError: false, serviceNote: '', serviceBusy: false, contactReminderConsent: false
  },

  onLoad(options = {}){
    this.focusReviewOrder=/^svc_[0-9a-f-]{36}$/.test(options.order||"")?options.order:"";
    this.focusPlan=["recommendation_10","motivation_review","cv_review"].includes(options.plan)?options.plan:"";
    this.focusOrders=options.section==="orders";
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
    if(!this.pennyLock){
      this.setData({penny:null});
      if(roles.isOwner||roles.isPlatformAdmin)this.pennyAction();
    }
  },

  editRefund(event){
    if(this.data.serviceBusy)return;
    this.refundImage='';
    this.setData({refundId:event.currentTarget.dataset.id||'',refundReason:'',hasProof:false});
  },
  refundInput(event){this.setData({refundReason:event.detail.value});},
  pickProof(){
    if(this.data.hasProof){this.refundImage='';this.setData({hasProof:false});return;}
    const id=this.data.refundId;
    wx.chooseMedia({count:1,mediaType:['image'],sizeType:['compressed'],success:res=>{
      const file=res.tempFiles[0];
      if(!file||file.size>1048576)return wx.showToast({title:'请选择 1 MB 内的图片',icon:'none'});
      wx.getFileSystemManager().readFile({filePath:file.tempFilePath,encoding:'base64',success:r=>{
        if(this.data.refundId===id){this.refundImage=r.data;this.setData({hasProof:true});}
      },fail:()=>wx.showToast({title:'图片读取失败',icon:'none'})});
    }});
  },
  async submitRefund(){
    if(this.data.serviceBusy)return;
    const id=this.data.refundId,reason=this.data.refundReason.trim();
    const order=this.data.serviceOrders.find(o=>o.id===id);
    if(!order||!reason)return wx.showToast({title:'请填写退款理由',icon:'none'});
    this.setData({serviceBusy:true});
    try{
      const yes=await new Promise(resolve=>wx.showModal({title:order.testMode?'模拟申请 · 不退钱':'确认申请退款？',
        content:'申请后暂停本单服务和下载。理由摘要将发至内部售后群，凭证仅供后台核实。审核结果请在订单中查看。',confirmText:'确认提交',
        success:r=>resolve(r.confirm),fail:()=>resolve(false)}));
      if(!yes)return;
      await api.request({url:'/api/mp/service-orders/refund-request',method:'POST',data:{id,reason,revision:order.revision,confirmed:true,proof:this.refundImage||''}});
      this.refundImage='';
      this.setData({refundId:'',refundReason:'',hasProof:false});
      wx.showToast({title:'已提交，待人工审批',icon:'none'});
      await this.loadServices();
    }catch(e){wx.showModal({title:'请核对订单状态',content:e.message||'请刷新后确认是否已提交',showCancel:false});}
    finally{this.setData({serviceBusy:false});}
  },
  async pennyAction(event){
    if(this.pennyLock)return;
    const action=event?.currentTarget?.dataset?.action||'status';
    const token=getApp().globalData.token;
    const current=this.data.penny;
    const call=(op,id,confirmed=false)=>api.request({url:'/api/mp/payment/admin-penny',method:'POST',data:{action:op,id:id||'',confirmed}});
    this.pennyLock=true;
    this.setData({pennyBusy:true});
    try{
      const money=action==='pay'||action==='refund';
      if(money){
        const paying=action==='pay';
        const yes=await new Promise(resolve=>wx.showModal({
          title:paying?'确认真实支付 ¥0.01？':'确认原路退款 ¥0.01？',
          content:paying?'向杭州智航云创科技有限公司支付 1 分，仅用于验证收款，不开通服务。付款后请在此处申请原路退款。':'仅退回本人此次测试的 1 分至原支付渠道，实际到账以微信账单为准。',
          confirmText:paying?'确认支付':'确认退款',success:r=>resolve(r.confirm),fail:()=>{
            wx.showToast({title:'确认框打开失败，未提交',icon:'none'});
            resolve(false);
          }
        }));
        if(!yes||token!==getApp().globalData.token)return;
      }
      if(action!=='status')wx.showLoading({title:action==='pay'?'正在下单':action==='refund'?'正在申请退款':'正在查询',mask:true});
      let result;
      try{result=await call(action,current?.id,money);}
      finally{if(action!=='status')wx.hideLoading();}
      if(result.payment&&token===getApp().globalData.token){
        this.setData({penny:{id:result.id,label:'正在核对支付结果，请勿重复支付'}});
        let interruption='';
        try{await requestPayment(result.payment);}catch(err){
          interruption=/cancel/i.test(err?.errMsg||'')?'已取消支付':'收银台未完成支付，请核对微信账单';
        }
        if(token!==getApp().globalData.token)return;
        result=await call('refresh',result.id);
        if(interruption&&result.status==='AWAITING_PAYMENT')wx.showToast({title:interruption,icon:'none'});
      }
      if(token!==getApp().globalData.token)return;
      const labels={NEW:'尚未测试',AWAITING_PAYMENT:'待支付 · 已扣款请先刷新',PAID:'支付成功，请申请退款',REFUND_REQUESTED:'已申请，请核对后继续退款',REFUNDING:'退款处理中，请稍后刷新',REFUNDED:'微信已确认退款',REFUND_EXCEPTION:'退款异常，请核对商户平台',CLOSED:'订单已关闭'};
      this.setData({penny:{...result,label:labels[result.status]||'请核对微信账单'}});
    }catch{
      if(action!=='status')wx.showModal({title:'尚未确认结果',content:'请刷新状态并核对微信账单，勿重复支付。',showCancel:false});
    }finally{
      this.pennyLock=false;
      this.setData({pennyBusy:false});
    }
  },

  async loadServices(){
    const token = getApp().globalData.token;
    const refresh = (this.serviceRefresh || 0) + 1;
    this.serviceRefresh = refresh;
    this.setData({ ordersLoading: true, ordersError: false, ...(this.ordersToken !== token ? { serviceOrders: [], serviceCatalog: null, contactReminderConsent: false } : {}) });
    this.ordersToken = token;
    const [catalog, result] = await Promise.all([
      api.request({url:'/api/mp/services/catalog'}).catch(() => null),
      api.request({url:'/api/mp/service-orders'}).catch(() => null)
    ]);
    if(this.serviceRefresh !== refresh)return;
    const paymentProducts=new Set(catalog?.visible ? catalog.plans.filter(p=>p.checkoutEnabled).map(p=>p.id) : []);
    const serviceOrders=(result?.records||this.data.serviceOrders).map(order=>({
      ...order,
      refundLabel:({PENDING:'等待人工审批',REJECTED:'申请未通过，服务已恢复',SUBMITTING:'已批准，正在核实退款',PROCESSING:'微信退款处理中',SUCCESS:order.refundCase?.approvedFen===order.amountFen?'已全额退款':'已部分退款，保留原服务',EXCEPTION:'退款异常，请联系售后'})[order.refundCase?.state],
      refundMoney:order.refundCase?.approvedFen?(order.refundCase.approvedFen/100).toFixed(2):'',
      priceText:`¥${(order.amountFen/100).toFixed(2)}`,
      checkoutEnabled:Boolean(result)&&Boolean(order.testMode)===Boolean(catalog?.internalTestCheckout)&&paymentProducts.has(order.productId),
      cancelTestEnabled:result?.canCancelTestOrders===true&&order.testMode===true&&order.status!=='TEST_CANCELED'
    }));
    this.setData({serviceCatalog:catalog,serviceOrders,ordersLoading:false,ordersError:!result},()=>{
      const focus=this.focusReviewOrder;
      const plan=this.focusPlan;
      let selector="";
      if(focus && serviceOrders.some(order=>order.id===focus)) selector=`#service-${focus}`;
      else if(plan && paymentProducts.has(plan)) selector=`#offer-${plan}`;
      else if(this.focusOrders || (result && focus)) selector="#service-orders";
      if(selector)wx.pageScrollTo({selector,duration:250});
      if(result)this.focusReviewOrder="";
      this.focusPlan="";
      this.focusOrders=false;
    });
  },
  editServiceNote(event){this.setData({serviceNote:event.detail.value||''});},
  changeContactReminderConsent(event){this.setData({contactReminderConsent:event.detail.value.includes('share')});},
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
  async cancelTestOrder(event){
    if(this.data.serviceBusy)return;
    const order=this.data.serviceOrders.find(item=>item.id===event.currentTarget.dataset.id);
    if(!order?.cancelTestEnabled)return;
    this.setData({serviceBusy:true});
    try{
      const confirmed=await new Promise(resolve=>wx.showModal({
        title:'撤销测试订单',
        content:'撤销后可重新下单测试。测试记录保留；已发送或正在发送的通知不能撤回。不会扣款或退款。',
        confirmText:'确认撤销',cancelText:'保留订单',success:result=>resolve(result.confirm),fail:()=>resolve(false)
      }));
      if(!confirmed)return;
      await api.request({url:'/api/mp/service-orders/cancel-test',method:'POST',data:{id:order.id,revision:order.revision,confirmed:true}});
      this.focusReviewOrder=order.id;
      await this.loadServices();
      wx.showToast({title:'测试订单已撤销',icon:'success'});
    }catch(error){wx.showModal({title:'未能撤销测试订单',content:error.message||'请刷新后重试',showCancel:false});}
    finally{this.setData({serviceBusy:false});}
  },
  retryTestPlan(event){
    const order=this.data.serviceOrders.find(item=>item.id===event.currentTarget.dataset.id);
    if(order?.testMode!==true||order.status!=='TEST_CANCELED'||!this.data.serviceCatalog?.internalTestCheckout||
      !this.data.serviceCatalog.plans.some(plan=>plan.id===order.productId&&plan.checkoutEnabled))return;
    wx.pageScrollTo({selector:`#offer-${order.productId}`,duration:250});
  },
  async shareLatestRecommendation(event){
    if(this.data.serviceBusy)return;
    const order=this.data.serviceOrders.find(item=>item.id===event.currentTarget.dataset.id);
    if(!order)return;
    const recommendation=latestRecommendationForTeacher();
    if(!recommendation){
      wx.showToast({title:'请先生成院校推荐',icon:'none'});return;
    }
    if(recommendation.internalTest && !order.testMode){
      wx.showToast({title:'模拟推荐不能同步到正式订单',icon:'none'});return;
    }
    this.setData({serviceBusy:true});
    try{
      const confirmed=await new Promise(resolve=>wx.showModal({
        title:'同步最近院校推荐',
        content:'把本机当前微信账号最近的院校和专业推荐添加到已付款档案，供负责老师登录后台查看。不会发送成绩单，也不会扣款。',
        confirmText:'同意同步',cancelText:'暂不同步',success:result=>resolve(result.confirm),fail:()=>resolve(false)
      }));
      if(!confirmed)return;
      await api.request({url:'/api/mp/service-orders/recommendation',method:'POST',data:{id:order.id,recommendation,shareWithTeacher:true}});
      this.loadServices();
      wx.showToast({title:'已同步给文书老师',icon:'success'});
    }catch(error){wx.showModal({title:'未能同步推荐',content:error.message||'请稍后重试',showCancel:false});}
    finally{this.setData({serviceBusy:false});}
  },
  async reserveService(event){
    if(this.data.serviceBusy)return;
    const catalog=this.data.serviceCatalog;
    const id=event.currentTarget.dataset.id,plan=catalog?.plans.find(p=>p.id===id && p.checkoutEnabled);if(!plan)return;
    this.setData({serviceBusy:true});
    try{
      const shareSummary=plan.review===true && !catalog.internalTestCheckout && Boolean(catalog.contactReminderVersion) && this.data.contactReminderConsent;
      const latest=latestRecommendationForTeacher();
      const recommendation=latest && (!latest.internalTest || catalog.internalTestCheckout) ? latest : null;
      const recommendationNotice=recommendation?'本机最近的院校与专业推荐也会随订单提供给负责老师。':'';
      const reminderNotice=plan.review
        ? (catalog.internalTestCheckout ? '测试群只会收到虚构示例。' : shareSummary ? '付款成功后，内部文书工作群通知会展示本单姓名、电话、邮箱及申请概况。' : '未授权在群通知展示联系方式，老师可在后台查看。')
        : '';
      const agreed=await new Promise(resolve=>wx.showModal({
        title:'确认服务范围与资料授权',
        content:[plan.scope,`价格：${plan.priceText}。`,`免责声明：${catalog.disclaimer}`,'本单表单和初稿仅供负责老师登录后台查看。',recommendationNotice,reminderNotice,'此步骤只建单，不扣款。'].filter(Boolean).join('\n'),
        confirmText:'同意建单',success:r=>resolve(r.confirm),fail:()=>resolve(false)
      }));
      if(!agreed)return;
      await api.request({url:'/api/mp/service-orders',method:'POST',data:{
        productId:id,clientRequestId:`service-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        termsVersion:catalog.termsVersion,acceptedTerms:true,shareWithTeacher:true,
        ...(shareSummary ? { contactReminderConsent:true,contactReminderVersion:catalog.contactReminderVersion } : {}),
        ...(recommendation ? { recommendation,shareRecommendationWithTeacher:true } : {}),
        snapshot:reviewSnapshot(id,this.data.profile,this.data.serviceNote)
      }});
      this.setData({contactReminderConsent:false});
      this.focusOrders=true;
      this.loadServices();wx.showToast({title:this.data.serviceCatalog?.internalTestCheckout?'已创建测试订单':'已建单，尚未付款',icon:'none'});
    }catch(error){wx.showModal({title:'未能建单',content:error.message||'请稍后重试',showCancel:false});}finally{this.setData({serviceBusy:false});}
  },
  async checkWechatOrder(event){
    let status;
    try{({status}=await api.request({url:'/api/mp/service-orders/sync',method:'POST',data:{id:event.currentTarget.dataset.id}}));}
    catch(e){status=null;}
    await this.loadServices();
    wx.showModal({title:'订单状态',content:status==='PAID'?'已付款，请查看订单服务进度。':status==='CLOSED'?'交易已关闭。':'请核对订单列表。若已扣款但仍显示待付款，请稍后刷新，勿重复支付。',showCancel:false});
  },
  async openServiceDraft(event){
    try{
      const filePath=await api.downloadServiceDraft(event.currentTarget.dataset.id);
      wx.openDocument({filePath,fileType:'docx',showMenu:true,fail:()=>wx.showToast({title:'无法打开初稿',icon:'none'})});
    }catch(e){wx.showToast({title:'初稿暂不可用',icon:'none'});}
  },
  async checkoutService(event){
    if(this.data.serviceBusy)return;this.setData({serviceBusy:true});
    try{
      const id=event.currentTarget.dataset.id;
      const order=this.data.serviceOrders.find(item=>item.id===id);
      const catalog=this.data.serviceCatalog;
      if(!order?.checkoutEnabled || order.status!=='AWAITING_PAYMENT' || !catalog?.disclaimer)return;
      const test=order.testMode===true;
      const confirmed=await new Promise(resolve=>wx.showModal({
        title:test?'内部测试收银台':'付款前确认',
        content:[order.title,order.scope,`订单金额：${order.priceText}`,
          test?'实际扣款：¥0.00，不扣款。':catalog.paymentProvider==='wechat'?'将打开微信支付，核对金额后自行确认。':'继续只会获取付款链接，不会扣款。',
          `免责声明：${catalog.disclaimer}`,catalog.purchaseNotice].filter(Boolean).join('\n'),
        confirmText:test?'模拟付款':catalog.paymentProvider==='wechat'?'微信支付':'获取链接',cancelText:'暂不付款',success:r=>resolve(r.confirm),fail:()=>resolve(false)
      }));
      if(!confirmed)return;
      const result=await api.request({url:'/api/mp/service-orders/checkout',method:'POST',data:{id,provider:catalog.paymentProvider,acceptedPurchaseTerms:true,purchaseNoticeVersion:catalog.purchaseNoticeVersion}});
      if(result.provider==='internal-test'&&test&&catalog.internalTestCheckout){
        await api.request({url:'/api/mp/service-orders/simulate-payment',method:'POST',data:{id,confirmed:true}});
        this.loadServices();
        wx.showModal({title:'模拟付款成功',content:order.productId==='recommendation_10'?'回到「院校专业匹配」可使用一次最多 10 所的模拟推荐。未扣款。':'测试订单已进入文书老师工作台，可继续测试核对和交付。未扣款。',showCancel:false});
        return;
      }
      if(order?.testMode||this.data.serviceCatalog?.internalTestCheckout)throw new Error('测试模式不会发起真实付款，请刷新订单。');
      if(result.provider==='wechat'&&catalog.paymentProvider==='wechat'){
        if(result.payment){
          try{await requestPayment(result.payment);}
          catch(err){
            if(/cancel/i.test(err.errMsg||'')){await this.loadServices();wx.showToast({title:'已取消支付',icon:'none'});return;}
          }
        }
        await this.checkWechatOrder(event);
        return;
      }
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

  async startPayment(event) {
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
    const product=this.data.payment.products.find(item=>item.id===productId);
    const catalog=this.data.serviceCatalog;
    if(!product || !catalog?.disclaimer)return;
    this.setData({ payingProductId: productId, lastOrder: null });
    const confirmed=await new Promise(resolve=>wx.showModal({
      title:'付款前确认',
      content:[product.title,product.description,`订单金额：${product.priceText}`,`免责声明：${catalog.disclaimer}`,catalog.purchaseNotice].filter(Boolean).join('\n'),
      confirmText:'继续付款',cancelText:'暂不付款',success:r=>resolve(r.confirm),fail:()=>resolve(false)
    }));
    if(!confirmed){this.setData({payingProductId:''});return;}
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
