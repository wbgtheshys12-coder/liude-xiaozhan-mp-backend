(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const state = { token: sessionStorage.getItem("liude_admin_token") || "", courses: [], posts: [], students: [] };
  const loginPanel = $("loginPanel");
  const appPanel = $("appPanel");
  const globalMessage = $("globalMessage");

  function setMessage(message, ok = false) {
    globalMessage.textContent = message || "";
    globalMessage.className = `message${ok ? " ok" : ""}`;
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${state.token}`, ...(options.headers || {}) },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `请求失败：${response.status}`);
    return payload;
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[char]);
  }

  function showApp(show) {
    loginPanel.classList.toggle("hidden", show);
    appPanel.classList.toggle("hidden", !show);
    $("logoutButton").classList.toggle("hidden", !show);
  }

  function formatBytes(size) {
    const bytes = Number(size || 0);
    if (!bytes) return "";
    return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
  }

  function setVideoStatus(meta = {}) {
    const url = String(meta.videoUrl ?? $("courseVideoUrl").value ?? "").trim();
    const status = $("courseVideoStatus");
    let stateName = "empty";
    let text = "尚未配置视频。";
    if (meta.uploading) {
      stateName = "uploading";
      text = "正在上传视频，请勿关闭页面…";
    } else if (url && meta.videoStorage === "local" && meta.videoExists === false) {
      stateName = "missing";
      text = "课程记录存在，但视频文件已失效，请重新上传。";
    } else if (url) {
      stateName = "ready";
      const kind = ({ "tencent-cos": "腾讯云 COS 视频", bundled: "随后端发布的视频（不在COS）", local: "当前服务器本地视频", external: "外部视频链接" })[meta.videoStorage] || "视频地址已配置";
      const detail = [meta.name || meta.videoFileName, formatBytes(meta.size || meta.videoSize)].filter(Boolean).join(" · ");
      text = `${kind}${detail ? `：${detail}` : ""}。${meta.justUploaded ? "请继续保存课程，保存后学生端才会显示。" : ""}`;
    }
    status.className = `media-status ${stateName}`;
    status.textContent = text;
    $("removeVideoButton").disabled = !url || Boolean(meta.uploading);
  }

  function courseHtml(course) {
    const mediaText = course.type === "live"
      ? course.liveUrl ? "直播入口已配置" : "直播入口待配置"
      : course.videoStorage === "local" && !course.videoExists
        ? "视频文件已失效，请重新上传"
        : course.videoUrl
          ? `视频已配置${course.videoSize ? ` · ${formatBytes(course.videoSize)}` : ""}`
          : "视频待配置";
    const preview = course.videoPreviewUrl ? `<button class="ghost preview-course" data-id="${escapeHtml(course.id)}" type="button">测试播放</button>` : "";
    return `<article class="card"><div class="card-head"><h3>${escapeHtml(course.title)}</h3><span class="badge">${course.type === "live" ? "直播" : "录播"} · ${escapeHtml(course.status)}</span></div><p class="meta">${escapeHtml(course.summary || "暂无简介")}</p><p class="meta">${escapeHtml(course.startAt || course.duration || "")}</p><p class="media-line ${course.videoStorage === "local" && !course.videoExists ? "missing" : ""}">${escapeHtml(mediaText)} · ${escapeHtml(({bundled:"后端内置（不在腾讯云）","tencent-cos":"腾讯云 COS",local:"服务器本地",external:"外部链接",none:"未上传"})[course.videoStorage] || "待核实")} · ${course.free ? "免费公开" : "登录 / 授权课程"}</p><div class="card-actions"><button class="ghost edit-course" data-id="${escapeHtml(course.id)}" type="button">编辑</button>${preview}${course.status === "published" ? `<button class="ghost hide-course" data-id="${escapeHtml(course.id)}" type="button">下架（保留视频）</button>` : `<span class="badge">仅后台可见</span>`}<button class="danger-button delete-course" data-id="${escapeHtml(course.id)}" type="button">删除课程</button></div></article>`;
  }

  async function loadCourses() {
    const [payload,students] = await Promise.all([api("/api/mp/admin/courses"),api("/api/mp/admin/course-students")]);
    state.courses = payload.records || [];
    state.students=students.records||[];
    $("courseStudentNotice").textContent=students.notice||"";
    renderCourseStudents();
    const selected=$("courseCategoryFilter").value;
    const categories=[...new Set(state.courses.map(c=>c.category||'未分类'))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
    $("courseCategoryOptions").replaceChildren(...categories.map(category=>{const option=document.createElement('option');option.value=category;return option;}));
    $("courseCategoryFilter").innerHTML='<option value="">全部分类</option>'+categories.map(category=>`<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join('');
    $("courseCategoryFilter").value=categories.includes(selected)?selected:'';
    $("courseStorageNote").textContent = `${payload.storageNote || "课程管理与小程序使用同一数据源。"} 上传时会显示真实进度；正式长课建议使用云点播。`;
    renderCourseList();
  }

  function renderCourseList(){
    const filter=$("courseCategoryFilter").value;
    const records=state.courses.filter(c=>!filter||(c.category||'未分类')===filter);
    $("coursesList").innerHTML=records.length?records.map(c=>`<p class="fine-print">分类：${escapeHtml(c.category||'未分类')} · ${{public:'免费公开',members:'全部登录学生',assigned:'仅指定学生'}[c.accessMode]||'原有授权范围'}${c.accessMode==='assigned'?`（${(c.allowedStorageKeys||[]).length}人）`:''}</p>`+courseHtml(c)).join(''):'<p class="meta">当前分类暂无课程。</p>';
  }
  function allowedKeys(){return [...new Set($("courseAllowedKeys").value.split(/[,，\s]+/).filter(Boolean))];}
  function renderCourseStudents(){
    const keys=allowedKeys(),q=$("courseStudentSearch").value.trim().toLowerCase();
    const students=[...state.students];
    for(const key of keys)if(!students.some(s=>s.storageKey===key))students.push({storageKey:key,name:'未登记姓名的已授权账号'});
    const filtered=students.filter(s=>[s.name,s.school,s.major,s.storageKey,s.contactHint].join(' ').toLowerCase().includes(q));
    $("courseStudents").replaceChildren(...filtered.map(s=>{
      const label=document.createElement('label'),box=document.createElement('input'),text=document.createElement('span');
      box.type='checkbox';box.value=s.storageKey;box.checked=keys.includes(s.storageKey);
      text.textContent=[s.name,s.school,s.major,s.contactHint,s.storageKey].filter(Boolean).join(' · ');
      label.append(box,text);return label;
    }));
    $("courseSelectedCount").textContent=`已选择 ${keys.length} 人 · 当前搜索 ${filtered.length} 人（保存课程后生效）`;
  }
  function changeCourseAccess(){
    const assigned=$("courseAccess").value==='assigned';
    $("courseAssignment").classList.toggle('hidden',!assigned);
    $("courseFree").checked=$("courseAccess").value==='public';
    // Preserve the list while editing; reject it on save unless the teacher explicitly clears it.
  }

  async function loadBookings() {
    const payload = await api("/api/mp/admin/bookings?status=all");
    $("bookingsList").innerHTML = (payload.records || []).map((item) => `<article class="card"><div class="card-head"><h3>${escapeHtml(item.studentName || "微信用户")}</h3><span class="badge">${escapeHtml(item.statusText || item.status || "confirmed")}</span></div><p class="meta">${escapeHtml(item.dateDisplay || item.date)} ${escapeHtml(item.time)} · ${escapeHtml(item.advisorName)}</p><p class="meta">联系方式：${escapeHtml(item.contact || "未填写")}</p><p class="meta">学校：${escapeHtml(item.school || "未填写")}</p><p class="meta">专业 / 层次：${escapeHtml(item.major || "未填写")} · ${escapeHtml(item.applicationLevel || "未填写")}</p><p class="meta">备注：${escapeHtml(item.note || "无")}</p>${item.requestOnly && item.status === "pending" ? `<button class="booking-contacted" data-id="${escapeHtml(item.id)}">标记已联系</button>` : ""}</article>`).join("") || '<p class="meta">暂无预约。</p>';
  }

  async function loadUploads() {
    const payload = await api("/api/mp/admin/uploads");
    $("uploadsList").innerHTML = (payload.records || []).map((item) => `<article class="card"><div class="card-head"><h3>${escapeHtml(item.name)}</h3><span class="badge">${escapeHtml(item.category)}</span></div><p class="meta">学生：${escapeHtml(item.studentName || item.user?.storageKey || "未填写")}</p><p class="meta">用途：${escapeHtml(item.usage || "未填写")} · ${Math.round(Number(item.size || 0) / 1024)} KB</p><div class="card-actions"><button class="ghost download-upload" data-id="${escapeHtml(item.id)}" data-name="${escapeHtml(item.name)}" type="button">保存资料</button><button class="ghost preview-upload" data-id="${escapeHtml(item.id)}" data-name="${escapeHtml(item.name)}" type="button">查看资料</button></div></article>`).join("") || '<p class="meta">暂无学生资料。</p>';
  }

  async function loadMessages() {
    const payload = await api("/api/mp/admin/messages");
    $("messagesList").innerHTML = (payload.conversations || []).map((conversation) => {
      const history = (conversation.messages || []).slice(-20).map((item) => `<div class="message-line ${item.direction === "staff" ? "staff" : "user"}"><strong>${escapeHtml(item.senderLabel)}</strong><span>${escapeHtml(item.content)}</span><small>${escapeHtml(item.createdAt)}</small></div>`).join("");
      return `<article class="card"><div class="card-head"><h3>${escapeHtml(conversation.studentName || "微信用户")}</h3><span class="badge">${escapeHtml(conversation.contact || "未填写联系方式")}</span></div><p class="meta">${escapeHtml(conversation.school || "未填写学校")} · ${escapeHtml(conversation.major || "未填写专业")} · ${escapeHtml(conversation.applicationLevel ? `申请${conversation.applicationLevel}` : "未填写申请层次")}</p><p class="meta">用户标识：${escapeHtml(conversation.storageKey)}</p><div class="message-history">${history}</div><textarea class="message-reply-input" data-storage-key="${escapeHtml(conversation.storageKey)}" maxlength="1000" placeholder="输入回复内容"></textarea><div class="card-actions"><button class="primary reply-message" data-storage-key="${escapeHtml(conversation.storageKey)}" type="button">发送回复</button></div></article>`;
    }).join("") || '<p class="meta">暂无客服消息。</p>';
  }

  async function replyMessage(storageKey) {
    const input = document.querySelector(`.message-reply-input[data-storage-key="${storageKey}"]`);
    const content = String(input?.value || "").trim();
    if (!content) throw new Error("请填写回复内容。" );
    await api("/api/mp/admin/messages/reply", { method: "POST", body: JSON.stringify({ storageKey, content }) });
    await loadMessages();
    setMessage("回复已发送。", true);
  }

  async function loadStats() {
    const payload = await api("/api/mp/admin/stats");
    const summary = payload.summary || {};
    const labels = { bookings: "预约", activeBookings: "有效预约", uploads: "资料", profiles: "学生档案", courses: "课程", publishedCourses: "已发布课程", messages: "客服消息", messageConversations: "客服会话", usage: "使用事件", activeUsers: "活跃用户" };
    $("statsList").innerHTML = `<p class="fine-print">${escapeHtml(payload.measurementNote || "")}</p><div class="stats-grid">${Object.entries(labels).map(([key, label]) => `<div class="stat"><strong>${escapeHtml(summary[key] || 0)}</strong><span>${label}</span></div>`).join("")}</div>`;
  }

  const dossierLabels={
    name:'姓名',phone:'电话',email:'邮箱',contact:'补充联系方式',preferredContact:'首选联系方式',
    school:'当前／毕业院校',major:'当前／原专业',applicationLevel:'申请层次',latinName:'拼音姓名',currentCity:'现居城市',
    targetProgram:'目标院校与专业',schoolMajor:'就读学校、专业、时间与均分',germanyOrigin:'德国留学动机',
    germanyMajorUnderstanding:'对德国相关专业的了解',germanEducationUnderstanding:'对德国教育的了解',
    interestedDirections:'感兴趣的方向',relevantCourses:'相关课程',projectsInternships:'项目与实习经历',
    furtherStudyPlan:'深造计划',careerPlan:'职业计划',citizenship:'国籍',birthDate:'出生日期',birthPlace:'出生地',
    birthInfo:'出生日期与出生地',education:'大学及交换经历',schooling:'中小学经历',gapExplanation:'时间空档说明',
    exchange:'交换或暑校',tests:'语言和标准考试',professionalExperience:'工作与实习经历',researchProjects:'科研与项目',
    publications:'论文',honors:'荣誉',activities:'活动',skills:'技能与证书'
  };
  const displayDate=value=>value&&!Number.isNaN(Date.parse(value))?new Date(value).toLocaleString('zh-CN'):'';
  const orderHash=id=>`#payments/${encodeURIComponent(id)}`;
  function dossierFields(fields){
    return `<dl class="dossier-fields">${fields.map(({key,value})=>`<div><dt>${escapeHtml(dossierLabels[key]||key)}</dt><dd>${escapeHtml(key==='preferredContact'?({phone:'电话',email:'邮箱',legacy:'补充联系方式'}[value]||value):value)}</dd></div>`).join('')}</dl>`;
  }
  function renderDossierDirectory(){
    const filter=$('dossierMode').value, term=$('dossierSearch').value.trim().toLowerCase();
    const matches=(state.dossiers||[]).filter(row=>(filter==='all'||row.testMode===(filter==='test'))&&
      (!term||[row.name,row.phone,row.email,row.orderId].some(value=>String(value||'').toLowerCase().includes(term))||row.orderIds?.some(id=>id.includes(term))));
    $('dossierList').innerHTML=matches.map(row=>{
      const selected=state.dossierSelected?.orders?.some(order=>order.id===row.orderId);
      return `<a class="card" href="${orderHash(row.orderId)}" ${selected?'aria-current="true"':''}><strong>${escapeHtml(row.name||'未填写姓名')}</strong><p class="meta">${row.testMode?'内部测试 · ':''}${row.count} 单 · ${escapeHtml(row.phone||row.email||'未留下联系方式')}</p></a>`;
    }).join('')||'<p class="fine-print">没有符合条件的档案。</p>';
  }
  function renderDossierDetail(dossier){
    if(!dossier){
      $('dossierDetail').innerHTML='<p class="fine-print">选择左侧档案，查看联系方式、文书初稿和院校推荐。</p>';
      return;
    }
    const contact=Object.entries(dossier.profile).filter(([key,value])=>value && !(key==='contact' && [dossier.profile.phone,dossier.profile.email].includes(value))).map(([key,value])=>({key,value}));
    const documents=[['motivation','动机信初稿'],['cv','留德简历初稿']].map(([type,title])=>{
      const records=dossier.documents.filter(doc=>doc.type===type);
      return `<section class="dossier-block"><h3>${title}</h3>${records.map(doc=>`<div class="dossier-document">
        <p class="meta">${doc.language==='de'?'德语':doc.language==='en'?'英语':'语言未登记'} · <button class="ghost focus-service-order" type="button" data-order="${escapeHtml(doc.orderId)}">定位订单</button></p>
        ${doc.draft?`<details><summary>查看初稿正文（待老师核对）</summary><pre class="dossier-draft">${escapeHtml(doc.draft)}</pre></details><div class="dossier-draft-actions"><button class="ghost review-draft-download" type="button" data-order="${escapeHtml(doc.orderId)}" data-document="${type}">下载 Word</button></div>`:'<p class="fine-print">暂无可查看的完整初稿，请在对应订单生成或联系学生补充。</p>'}
        ${doc.fields.length?`<details><summary>查看学生填表内容</summary>${dossierFields(doc.fields)}</details>`:''}</div>`).join('')||'<p class="fine-print">没有对应的已付款订单。</p>'}</section>`;
    }).join('');
    const recommendation=dossier.recommendation;
    const programs=recommendation
      ? `<p class="fine-print">由学生从小程序同步 · ${escapeHtml(displayDate(recommendation.sharedAt))} · 匹配度仅供参考</p><ol>${recommendation.recommendations.map(item=>`<li><strong>${escapeHtml(item.university)}</strong> · ${escapeHtml(item.program)}<p class="meta">${escapeHtml([item.degree,item.city,item.matchPercent===null?'':`匹配度 ${item.matchPercent}%`].filter(Boolean).join(' · '))}</p>${item.reason?`<p class="meta">${escapeHtml(item.reason)}</p>`:''}</li>`).join('')}</ol>`
      : '<p class="fine-print">还没有已同步的推荐。学生可在「我的服务订单」选择「同步最近院校推荐」。</p>';
    $('dossierDetail').innerHTML=`<div class="section-head"><h2>${escapeHtml(dossier.profile.name||'未填写姓名')}${dossier.testMode?' · 内部测试':''}</h2><a href="#payments">返回全部订单</a></div>
      <section class="dossier-block"><h3>学生信息</h3>${contact.length?dossierFields(contact):'<p class="fine-print">订单未保存联系方式，请通过站内联系。</p>'}</section>
      ${documents}<section class="dossier-block"><h3>院校与专业推荐</h3>${programs}</section>
      <section class="dossier-block"><h3>已付款订单</h3><div class="cards">${dossier.orders.map(order=>`<div><button class="ghost focus-service-order" type="button" data-order="${escapeHtml(order.id)}">${escapeHtml(order.title)}</button> · ${escapeHtml(displayDate(order.updatedAt))}${order.note?`<p class="meta">学生备注：${escapeHtml(order.note)}</p>`:''}</div>`).join('')}</div></section>`;
  }

  async function loadPayments() {
    const target=orderFromHash(), token=state.token;
    const requestId=(state.dossierLoadId||0)+1;
    state.dossierLoadId=requestId;
    if(target!==state.dossierShown)$('dossierDetail').innerHTML='<p class="fine-print">正在读取档案…</p>';
    const [services,directory,selected]=await Promise.all([
      api('/api/mp/admin/service-orders?compact=1'),
      api('/api/mp/admin/student-dossiers'),
      target?api('/api/mp/admin/student-dossiers?id='+encodeURIComponent(target)).catch(error=>({error})):null
    ]);
    if(token!==state.token||requestId!==state.dossierLoadId)return;
    const dossier=selected?.dossier||null;
    const changed=target!==state.dossierShown;
    state.dossiers=directory.records||[];
    state.dossierSelected=dossier;
    state.dossierShown=target;
    if(dossier?.testMode && changed)$('dossierMode').value='test';
    else if(dossier && changed)$('dossierMode').value='live';
    renderDossierDirectory();
    renderDossierDetail(dossier);
    if(selected?.error)$('dossierDetail').textContent=selected.error.message;
    const labels={CLOSED:'已关闭',REFUNDING:'退款中',REFUNDED:'已退款',REFUND_EXCEPTION:'退款异常',AWAITING_PAYMENT:'未付款',PAID:'已付款，待处理',REVIEWING:'老师核对中',NEEDS_INFO:'待学生补充',DELIVERED:'已交付',REFUND_REQUESTED:'退款申请待处理',TEST_CANCELED:'测试订单已撤销'};
    const priority={REFUND_REQUESTED:-3,REFUND_EXCEPTION:-2,REFUNDING:-1,PAID:0,REVIEWING:1,NEEDS_INFO:2,DELIVERED:3,AWAITING_PAYMENT:5,TEST_CANCELED:6};
    const selectedIds=new Set(dossier?.orders.map(order=>order.id)||[]);
    const records=(services.records||[]).filter(order=>!dossier||selectedIds.has(order.id)).sort((a,b)=>Number(b.id===target)-Number(a.id===target)||(priority[a.status]??9)-(priority[b.status]??9)||String(b.createdAt).localeCompare(String(a.createdAt)));
    $('serviceOrdersList').innerHTML=records.map(order=>{
      const review=['motivation_review','cv_review'].includes(order.productId);
      const draftState={READY:'可下载',NEEDS_GENERATION:'尚无完整稿',GENERATING:'正在生成，请稍后刷新',FAILED:'生成未完成，请重试',MISSING:'缺少表单，请联系学生补充'}[order.draftState];
      const workOrder=review&&['PAID','REVIEWING','NEEDS_INFO','DELIVERED'].includes(order.status);
      const canGenerate=['NEEDS_GENERATION','FAILED'].includes(order.draftState)&&order.status!=='DELIVERED';
      const draft=workOrder?`<p><strong>自动初稿：</strong>${draftState||'未准备'}</p>${order.draftState==='READY'?'<button class="review-draft-download">下载可编辑初稿 Word</button>':canGenerate?'<button class="review-draft-generate">生成完整初稿</button>':''}`:'';
      const reminder=order.reviewReminder;
      const reminderState={SENT:'已发送',PENDING:'等待发送',SENDING:order.status==='TEST_CANCELED'?'撤销前已发起，送达状态未确认':'发送中',RETRYING:'失败后等待重试',FAILED:'发送失败',CANCELED:'已停止'}[reminder?.state];
      const reminderConfigured=order.testMode?services.testReviewRemindersConfigured:services.reviewRemindersConfigured;
      const alert=reminder?`<p class="fine-print">${order.testMode?'测试群提醒':'客服售后群提醒'}：${order.status!=='TEST_CANCELED'&&reminder.state!=='SENT'&&!reminderConfigured?'机器人尚未配置':reminderState}${reminder.state==='FAILED'&&reminderConfigured?' <button class="review-reminder-retry">重新发送提醒</button>':''}</p>`:'';
      const cancel=services.canCancelTestOrders && order.testMode && order.status!=='TEST_CANCELED'
        ? '<p><button class="danger-button cancel-test-order" type="button">撤销测试订单</button></p>'
        : order.status==='TEST_CANCELED' ? `<p class="fine-print">已撤销 · ${escapeHtml(displayDate(order.testCanceledAt))} · 保留测试记录，不触发退款。</p>` : '';
      const transitions=review?({PAID:['REVIEWING'],REVIEWING:['NEEDS_INFO'],NEEDS_INFO:['REVIEWING'],DELIVERED:['REVIEWING']}[order.status]||[]):[];
      const selectionContact=!order.testMode&&order.productId==='recommendation_10'&&order.checkoutProvider==='wechat'&&order.paymentId?.startsWith('wx:')&&['PAID','DELIVERED'].includes(order.status);
      const contact=selectionContact ? (order.reviewContact ? '<p>已联系，请在客服消息中继续沟通。</p>' : '<label>选校站内留言<textarea class="review-message" maxlength="800">你好，我是留德小栈选校老师。已收到你的订单，请回复目标专业和申请时间，方便我们提供指导。</textarea></label><button class="review-contact">发送给本订单学生</button>') : review && ['PAID','REVIEWING','NEEDS_INFO'].includes(order.status) ? order.reviewContact ? '<p>已向学生发出站内联系，请在客服消息中继续沟通。</p>' : `<p><strong>待办：主动联系学生</strong></p><label>站内留言<textarea class="review-message" maxlength="800">你好，我是留德小栈文书老师。已收到你的订单，我会核对文书。请回复确认目标高校、专业及最晚提交日期；如有学校的最新文书要求，也请告诉我。</textarea></label><button class="review-contact">发送给本订单学生</button>` : '';
      const delivery=review && order.status==='REVIEWING' ? `<fieldset><legend>${order.testMode?'模拟交付 · 仅限测试件':'交付带标注的人工核对版'}</legend><label>PDF（最多 8 MB）<input type="file" class="review-file" accept=".pdf,application/pdf"></label><label>核对说明（学生可见）<textarea class="review-note" maxlength="600" placeholder="${order.testMode?'仅供测试，不可用于申请':'本次核对内容、仍需学生确认的事实和提交要求'}"></textarea></label><label><input type="checkbox" class="review-marked" data-mode="${order.testMode?'test':'yes'}">${order.testMode?'文件已标注仅供测试，不代表人工核对':'已完成人工核对，并在文件内标注核对状态'}</label><button class="review-deliver" ${order.reviewContact?'':'disabled'}>上传并交付</button></fieldset>` : '';
      return `<article class="card${order.id===target?' focused-order':''}" id="service-card-${escapeHtml(order.id)}" data-order="${escapeHtml(order.id)}" data-revision="${order.revision}"><h3>${order.testMode?'【内部模拟 · 未扣款】':''}${escapeHtml(order.title)} · ¥${(order.amountFen/100).toFixed(2)}</h3><p>${escapeHtml(labels[order.status]||order.status)}</p><p class="fine-print">订单 ${escapeHtml(order.id)} · 账号 ${escapeHtml(order.owner)}</p>${!dossier && order.paymentId && !["AWAITING_PAYMENT","TEST_CANCELED"].includes(order.status)?`<p><a href="${orderHash(order.id)}">查看学生档案</a></p>`:""}<p>${escapeHtml(order.teacherNote||'')}</p>${alert}${draft}${contact}${delivery}${cancel}${order.delivery&&order.status==='DELIVERED'?'<p>已交付：'+escapeHtml(order.delivery.label)+'</p>':''}${refundPanel(order,services.refundsEnabled)}${!order.refundCase&&order.checkoutProvider==='wechat'&&['REFUND_REQUESTED','REFUNDING'].includes(order.status)?'<button class="wx-refund">'+(order.status==='REFUNDING'?'查询退款进度':'原路全额退款')+'</button>':''}${transitions.length?`<label>处理状态<select class="service-status">${transitions.map(s=>`<option value="${s}">${labels[s]}</option>`).join('')}</select></label><label>处理说明 / 交付内容<textarea class="service-note" maxlength="4000"></textarea></label><button class="service-update" data-id="${escapeHtml(order.id)}" data-revision="${order.revision}">保存处理结果</button>`:''}</article>`;
    }).join('')||'<p>暂无服务订单。</p>';
    if(services.reviewRemindersConfigured){
      const probe=document.createElement('button');
      probe.textContent='测试客服售后群接单通知';
      probe.onclick=async()=>{
        if(!confirm('向正式客服售后群发送一条标明测试的通知？不创建订单，不扣款。'))return;
        probe.disabled=true;
        try{
          await api('/api/mp/admin/service-orders/reminder/probe',{method:'POST',body:JSON.stringify({confirm:true})});
          setMessage('企业微信接口已接受测试消息，请核对群内显示。',true);
        }catch(e){setMessage(e.message);}finally{probe.disabled=false;}
      };
      $('serviceOrdersList').prepend(probe);
    }
    if(target && changed)$('dossierDetail').scrollIntoView({block:'start'});
    const payload = await api("/api/mp/admin/payment-orders");
    if(token!==state.token||requestId!==state.dossierLoadId)return;
    const statusLabels = { PAID: "已支付", PENDING: "待确认", CREATED: "创建中", CREATE_FAILED: "创建失败" };
    $("paymentsList").innerHTML = (payload.records || []).map((item) => `<article class="card"><div class="card-head"><h3>${escapeHtml(item.productTitle || item.productId || "支付订单")}</h3><span class="badge">${escapeHtml(statusLabels[item.status] || item.status || "未知")}</span></div><p class="meta">金额：${escapeHtml(item.priceText || "-")} · 用户标识：${escapeHtml(item.storageKey || "-")}</p><p class="meta">商户订单号：${escapeHtml(item.outTradeNo || "-")}</p><p class="meta">创建：${escapeHtml(item.createdAt || "-")}${item.paidAt ? ` · 支付：${escapeHtml(item.paidAt)}` : ""}</p></article>`).join("") || '<p class="meta">暂无支付订单。</p>';
  }

  async function loadResource(resource) {
    setMessage("正在读取数据…", true);
    try {
      if (resource === "catalog") $("catalogFrame").src = "/admin/catalog";
      if (resource === "courses") await loadCourses();
      if (resource === "bookings") await loadBookings();
      if (resource === "uploads") await loadUploads();
      if (resource === "messages") await loadMessages();
      if (resource === "payments") await loadPayments();
      if (resource === "stats") await loadStats();
      if (resource === "posts") await loadPosts();
      setMessage("数据已更新。", true);
    } catch (error) {
      setMessage(error.message);
      if (/登录|401|令牌/.test(error.message)) logout();
    }
  }

  function resetCourseForm() {
    $("courseForm").reset();
    $("courseId").value = "";
    $("courseStatus").value = "draft";
    $("courseAccess").value = "assigned";
    changeCourseAccess();renderCourseStudents();
    setVideoStatus({ videoUrl: "" });
  }

  function editCourse(id) {
    const course = state.courses.find((item) => item.id === id);
    if (!course) return;
    $("courseId").value = course.id || "";
    $("courseType").value = course.type || "recorded";
    $("courseFree").checked = course.free === true;
    $("courseTitle").value = course.title || "";
    $("courseCategory").value=course.category||'未分类';
    $("courseAccess").value=course.accessMode||((course.allowedStorageKeys||[]).length?'assigned':course.free?'public':'members');
    $("courseSummary").value = course.summary || "";
    $("courseTags").value = (course.tags || []).join(", ");
    $("courseStatus").value = course.status || "draft";
    $("courseVideoUrl").value = course.videoUrl || "";
    $("courseLiveUrl").value = course.liveUrl || "";
    $("courseStartAt").value = course.startAt || "";
    $("courseDuration").value = course.duration || "";
    $("courseAllowedKeys").value = (course.allowedStorageKeys || []).join(", ");
    changeCourseAccess();renderCourseStudents();
    setVideoStatus(course);
    setMessage("已载入课程，可修改后保存。", true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function apiBinary(path, data) {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", Authorization: `Bearer ${state.token}` },
      body: data,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `上传失败：${response.status}`);
    return payload;
  }

  async function uploadVideo() {
    const file = $("courseVideoFile").files[0];
    if (!file) throw new Error("请先选择本地视频。" );
    if (file.size > 2 * 1024 * 1024 * 1024) throw new Error("单个视频不能超过 2GB；更大的视频请分节上传。" );
    if (!/\.(mp4|mov|m4v)$/i.test(file.name)) throw new Error("课程视频仅支持 MP4、MOV、M4V。" );
    setMessage("正在建立分片上传任务…", true);
    setVideoStatus({ uploading: true });
    let uploadId = "";
    try {
      const init = await api("/api/mp/admin/course-video/init", {
        method: "POST",
        body: JSON.stringify({ name: file.name, size: file.size, mimeType: file.type || "video/mp4" }),
      });
      uploadId = init.uploadId;
      const chunkSize = Number(init.chunkSize || 4 * 1024 * 1024);
      let offset = 0;
      while (offset < file.size) {
        const chunk = await file.slice(offset, Math.min(file.size, offset + chunkSize)).arrayBuffer();
        const chunkResult = await apiBinary(`/api/mp/admin/course-video/chunk?uploadId=${encodeURIComponent(uploadId)}&offset=${offset}`, chunk);
        offset = Number(chunkResult.received || offset + chunk.byteLength);
        const progress = Math.min(100, Math.round((offset / file.size) * 100));
        setMessage(`正在上传视频 ${progress}%（${formatBytes(offset)} / ${formatBytes(file.size)}）`, true);
        setVideoStatus({ uploading: true });
      }
      const payload = await api("/api/mp/admin/course-video/complete", {
        method: "POST",
        body: JSON.stringify({ uploadId }),
      });
      $("courseVideoUrl").value = payload.videoUrl || "";
      setVideoStatus({ ...payload, justUploaded: true });
      $("courseVideoFile").value = "";
      setMessage(payload.storagePersistent === false
        ? "视频已上传。请保存课程；当前未配置持久化存储，重新部署后文件可能丢失。"
        : "视频已上传并填入课程地址。请继续保存课程。", true);
    } catch (error) {
      if (uploadId) {
        api("/api/mp/admin/course-video/abort", { method: "POST", body: JSON.stringify({ uploadId }) }).catch(() => {});
      }
      setVideoStatus({ videoUrl: $("courseVideoUrl").value });
      throw error;
    }
  }

  async function removeVideo() {
    const videoUrl = $("courseVideoUrl").value.trim();
    if (!videoUrl) return;
    if (!window.confirm("移除视频？上传到本系统的视频文件会一并删除；外部链接只从课程中移除。")) return;
    await api("/api/mp/admin/course-video/delete", {
      method: "POST",
      body: JSON.stringify({ courseId: $("courseId").value, videoUrl }),
    });
    $("courseVideoUrl").value = "";
    setVideoStatus({ videoUrl: "" });
    await loadCourses();
    setMessage("视频已移除。", true);
  }

  async function deleteCourse(id) {
    const course = state.courses.find((item) => item.id === id);
    if (!course || !window.confirm(`确定删除“${course.title}”吗？本系统内上传的视频也会一并清理。`)) return;
    await api("/api/mp/admin/course/delete", { method: "POST", body: JSON.stringify({ id, deleteVideo: true }) });
    if ($("courseId").value === id) resetCourseForm();
    await loadCourses();
    setMessage("课程已删除。", true);
  }

  function previewCourse(id) {
    const course = state.courses.find((item) => item.id === id);
    if (!course?.videoPreviewUrl) throw new Error("当前课程没有可播放的视频。" );
    window.open(course.videoPreviewUrl, "_blank", "noopener,noreferrer");
  }

  async function saveCourse(event) {
    event.preventDefault();
    const payload = {
      id: $("courseId").value,
      type: $("courseType").value,
      title: $("courseTitle").value.trim(),
      category: $("courseCategory").value.trim(),
      accessMode: $("courseAccess").value,
      summary: $("courseSummary").value.trim(),
      tags: $("courseTags").value.split(/[,，]/).map((item) => item.trim()).filter(Boolean),
      status: $("courseStatus").value,
      free: $("courseFree").checked,
      videoUrl: $("courseVideoUrl").value.trim(),
      liveUrl: $("courseLiveUrl").value.trim(),
      startAt: $("courseStartAt").value.trim(),
      duration: $("courseDuration").value.trim(),
      allowedStorageKeys: $("courseAccess").value==='assigned'?allowedKeys():[],
    };
    if (!payload.title) throw new Error("请填写课程名称。" );
    if(payload.accessMode==='assigned'&&payload.status==='published'&&!payload.allowedStorageKeys.length)throw new Error('请先选择授权学生，或将课程保存为草稿。');
    if (payload.free && payload.allowedStorageKeys.length) throw new Error("免费公开课不能限定学生，请取消勾选免费或清空限定名单。");
    await api("/api/mp/admin/courses", { method: "POST", body: JSON.stringify(payload) });
    resetCourseForm();
    await loadCourses();
    setMessage("课程已保存。", true);
  }

  async function downloadUpload(id, name, preview = false) {
    const response = await fetch(`/api/mp/admin/material-file/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${state.token}` } });
    if (!response.ok) { const error = await response.json().catch(() => ({})); throw new Error(error.error || `资料读取失败：${response.status}`); }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name || "student-material";
    document.body.appendChild(link);
    if (preview && /^(application\/pdf|image\/)/i.test(blob.type)) {
      const dialog = document.createElement("dialog"); dialog.className = "material-preview";
      const toolbar = document.createElement("div"); toolbar.className = "preview-toolbar";
      const close = document.createElement("button"); close.className = "ghost"; close.textContent = "关闭预览"; close.onclick = () => dialog.close();
      link.textContent = "保存原文件"; link.className = "preview-save";
      const title = document.createElement("strong"); title.textContent = name || "学生资料预览";
      toolbar.append(title, link, close);
      const content = document.createElement("div"); content.className = "preview-content";
      let dispose;
      dialog.append(toolbar, content); document.body.appendChild(dialog);
      dialog.onclose = () => { dispose?.(); URL.revokeObjectURL(url); dialog.remove(); };
      dialog.showModal();
      if (/^application\/pdf/i.test(blob.type)) {
        content.textContent = "正在加载 PDF 页面……";
        try {
          const { renderPdfPreview } = await import("/admin/pdf-preview.js");
          if (dialog.open) dispose = await renderPdfPreview(content, blob, () => dialog.open);
        } catch (error) { if (dialog.open) content.textContent = "此文件暂时无法在线预览，请点击上方“保存原文件”后使用 PDF 阅读器打开。"; }
      } else {
        const img = document.createElement("img"); img.src = url; img.alt = name || "学生资料图片"; img.className = "material-image"; content.append(img);
      }
    } else { link.click(); setTimeout(() => URL.revokeObjectURL(url), 60000); }
    if (!preview || !/^(application\/pdf|image\/)/i.test(blob.type)) link.remove();
  }

  async function openSession() {
    const session = await api("/api/catalog/v1");
    if (session.role !== "admin") throw new Error("口令无效");
    state.role = session.role;
    sessionStorage.setItem("liude_admin_token", state.token);
    showApp(true);
    const resource = location.hash === "#catalog" ? "catalog" : location.hash === "#payments" || orderFromHash() ? "payments" : "courses";
    document.querySelectorAll(".view").forEach(item => item.classList.add("hidden"));
    document.querySelectorAll(".tab").forEach(item => item.classList.toggle("active", item.dataset.tab === resource));
    $(`${resource}View`).classList.remove("hidden");
    await loadResource(resource);
  }

  async function login() {
    state.token = $("tokenInput").value.trim();
    if (!state.token) { $("loginMessage").textContent = "请输入后台访问令牌。"; return; }
    try {
      await openSession();
      $("tokenInput").value = "";
      $("loginMessage").textContent = "";
    } catch (error) {
      state.token = "";
      sessionStorage.removeItem("liude_admin_token");
      $("loginMessage").textContent = "令牌无效或后台未启用。";
    }
  }
  function orderFromHash(){
    return location.hash.match(/^#payments\/(svc_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/)?.[1]||"";
  }
  window.addEventListener("hashchange",()=>{
    if(!state.role||!state.token||!(orderFromHash() || location.hash==="#payments"))return;
    document.querySelector('.tab[data-tab="payments"]').click();
  });

  function logout() {
    state.token = "";
    state.courses = [];
    state.dossiers=[];
    state.dossierSelected=null;
    state.dossierShown="";
    $('dossierSearch').value="";
    $('dossierList').textContent="";
    $('dossierDetail').textContent="";
    $('serviceOrdersList').textContent="";
    $('paymentsList').textContent="";
    sessionStorage.removeItem("liude_admin_token");
    $("catalogFrame").src = "about:blank";
    showApp(false);
  }

  async function loadPosts() {
    const payload = await api("/api/mp/admin/posts"); state.posts = payload.records || [];
    $("postsList").innerHTML = state.posts.map((post) => {
      const actions = post.status === "draft" ? [["submit","提交审核"]] : post.status === "pending" ? [["approve","审核发布"],["reject","退回草稿"]] : [["unpublish","下架"]];
      return `<article class="card"><h3>${post.origin==='student'?'学生投稿 · ':''}${escapeHtml(post.title)}</h3><p>${escapeHtml({draft:"草稿",pending:"待审核",published:"已发布"}[post.status])}</p><p class="meta post-content">${escapeHtml(post.content)}</p><p class="meta">${escapeHtml(post.sourceUrl)}</p><button data-id="${escapeHtml(post.id)}" data-post-action="edit">编辑</button>${actions.map(([action,label]) => `<button data-id="${escapeHtml(post.id)}" data-post-action="${action}">${label}</button>`).join("")}</article>`;
    }).join("") || "<p>暂无资讯。请先新建草稿。</p>";
  }
  async function actOnPost(id, action) {
    const post = state.posts.find((item) => item.id === id); if (!post) return;
    if (action === "edit") { $("postId").value = post.id; $("postUpdatedAt").value = post.updatedAt; $("postTitle").value = post.title; $("postContent").value = post.content; $("postSource").value = post.sourceUrl || ""; $("postForm").scrollIntoView({behavior:"smooth"}); return; }
    if (action === "approve" && !confirm("请确认事实、日期、来源及隐私内容已经人工核对。审核发布后所有用户可见，确定发布？")) return;
    await api("/api/mp/admin/posts", { method:"POST", body: JSON.stringify({ id, action, updatedAt:post.updatedAt }) });
    await loadPosts(); setMessage("资讯状态已更新。",true);
  }
  $("postForm").addEventListener("submit", (event) => {
    event.preventDefault();
    api("/api/mp/admin/posts", {method:"POST",body:JSON.stringify({id:$("postId").value,updatedAt:$("postUpdatedAt").value,action:"save",title:$("postTitle").value,content:$("postContent").value,sourceUrl:$("postSource").value})}).then(() => { $("postForm").reset(); return loadPosts(); }).then(() => setMessage("已保存草稿，尚未发布。",true)).catch((error) => setMessage(error.message));
  });
  $("resetPost").addEventListener("click", () => $("postForm").reset());
  $("loginButton").addEventListener("click", login);
  $("tokenInput").addEventListener("keydown", (event) => { if (event.key === "Enter") login(); });
  $("logoutButton").addEventListener("click", logout);
  $("dossierSearch").addEventListener("input", renderDossierDirectory);
  $("dossierMode").addEventListener("change", renderDossierDirectory);
  window.addEventListener("message", event => {
    if(event.origin===location.origin && event.source===$("catalogFrame").contentWindow && event.data?.type==="catalog-auth-required") {
      logout(); $("loginMessage").textContent="资料库登录已失效，请重新输入口令。";
    }
  });
  $("resetCourseButton").addEventListener("click", resetCourseForm);
  $("courseAccess").addEventListener('change',changeCourseAccess);
  $("courseCategoryFilter").addEventListener('change',renderCourseList);
  $("courseStudentSearch").addEventListener('input',renderCourseStudents);
  $("courseAllowedKeys").addEventListener('input',renderCourseStudents);
  $("courseStudents").addEventListener('change',()=>{
    const visible=[...$("courseStudents").querySelectorAll('input[type=checkbox]')].map(o=>o.value);
    const keep=allowedKeys().filter(key=>!visible.includes(key));
    const selected=[...$("courseStudents").querySelectorAll('input:checked')].map(o=>o.value);
    $("courseAllowedKeys").value=[...new Set([...keep,...selected])].join(', ');
    renderCourseStudents();
  });
  $("uploadVideoButton").addEventListener("click", () => uploadVideo().catch((error) => {
    setVideoStatus({});
    setMessage(error.message);
  }));
  $("removeVideoButton").addEventListener("click", () => removeVideo().catch((error) => setMessage(error.message)));
  $("courseVideoUrl").addEventListener("input", () => setVideoStatus({}));
  $("courseForm").addEventListener("submit", (event) => saveCourse(event).catch((error) => setMessage(error.message)));
  function pdfUsage(o){
    if(!o.delivery)return '';
    const a=o.pdfAudit||{};
    const rows=[['sent','服务器发出'],['received','手机确认收到'],['opened','微信确认打开']].map(([key,title])=>{
      const s=a[key];
      return title+'：'+(s?Number(s.count)+' 次 · 首次 '+escapeHtml(new Date(s.first).toLocaleString('zh-CN'))+' · 最近 '+escapeHtml(new Date(s.last).toLocaleString('zh-CN')):'暂无记录');
    });
    return '<fieldset><legend>交付 PDF 使用记录 · 退款审核参考</legend>'+rows.join('<br>')+'<p>未回传不代表未使用；打开不等于另存。请结合服务履行情况人工审核。</p></fieldset>';
  }
  function refundPanel(o,enabled){
    const r=o.refundCase;
    if(!r)return pdfUsage(o);
    const available=o.testMode||enabled;
    const money=(o.amountFen/100).toFixed(2);
    const title={PENDING:'等待人工审批',REJECTED:'申请已拒绝',SUBMITTING:'已批准，待核实提交结果',PROCESSING:'微信退款中',SUCCESS:r.approvedFen===o.amountFen?'已全额退款':'已部分退款 · 保留原服务',EXCEPTION:'退款异常，请核对商户平台'}[r.state];
    const notice={SENT:'已发送',PENDING:'待发送',RETRYING:'自动重试中',FAILED:'发送失败'}[r.notice];
    return pdfUsage(o)+`<fieldset><legend>退款 · ${title}</legend>
      <p>${escapeHtml(displayDate(r.requestedAt))} · ${escapeHtml(r.reason)}</p>
      <p class="fine-print">企业微信群：${r.state==='PENDING'?notice:'申请已处理'} ${r.state==='PENDING'&&r.notice==='FAILED'?'<button data-refund="retryNotice">重发提醒</button>':''}</p>
      ${r.hasProof?'<button data-refund="proof">查看凭证</button>':''}
      ${r.approvedFen?'<strong>批准 ¥'+(r.approvedFen/100).toFixed(2)+'</strong>':''}
      <p>${escapeHtml(r.reply||'')}</p>
      ${r.checkRequired?'<p>微信结果未确认，请核对原退款单。请勿另行转账。</p>':''}
      ${r.state==='PENDING'&&o.status==='REFUND_REQUESTED'?`
        <label>处理说明（学生可见）<textarea class="refund-reply" maxlength="500"></textarea></label>
        <label>退款金额（元，最多 ${money}）<input class="refund-amount" type="number" step="0.01" min="0.01" max="${money}" value="${money}"></label>
        <p>部分退款保留服务，每单只允许一次成功退款。全额退款终止服务。</p>
        ${available?'<button data-refund="approve">'+(o.testMode?'模拟批准':'批准并原路退款')+'</button>':'正式退款未授权'}
        <button data-refund="reject">拒绝并恢复服务</button>`:''}
      ${available&&['SUBMITTING','PROCESSING'].includes(r.state)?'<button data-refund="sync">核对并继续原退款</button>':''}</fieldset>`;
  }
  async function handleRefund(btn){
    const card=btn.closest('article'),action=btn.dataset.refund,id=card.dataset.order;
    const body={action,id,revision:Number(card.dataset.revision),confirmed:true};
    if(action==='proof'){
      const {image}=await api('/api/mp/admin/service-orders/refund-proof',{method:'POST',body:JSON.stringify({id})});
      const img=document.createElement('img');img.width=280;img.alt='退款凭证';img.src=image;
      btn.replaceWith(img);return;
    }
    if(['approve','reject'].includes(action)){
      body.reply=card.querySelector('.refund-reply').value.trim();
      if(!body.reply)throw Error('请填写处理说明');
      if(action==='approve'){
        const amount=card.querySelector('.refund-amount');
        if(!amount.checkValidity()||!/^\d+(?:\.\d{1,2})?$/.test(amount.value))throw Error('请核对退款金额');
        body.amountFen=Math.round(Number(amount.value)*100);
      }
    }
    if(!confirm([card.querySelector('h3').textContent,id,btn.textContent+(body.amountFen?' ¥'+(body.amountFen/100).toFixed(2):''),body.reply||''].join('\n')))return;
    await api('/api/mp/admin/service-orders/refund-decision',{method:'POST',body:JSON.stringify(body)});
    await loadPayments();
  }
  document.addEventListener("click", (event) => {
    const decision=event.target.closest('button[data-refund]');
    if(decision){
      decision.disabled=true;
      handleRefund(decision).catch(e=>setMessage(e.message)).finally(()=>decision.disabled=false);
      return;
    }
    const cancelOrder=event.target.closest('.cancel-test-order');
    if(cancelOrder){
      const card=cancelOrder.closest('article'), id=card.dataset.order, revision=Number(card.dataset.revision);
      if(!confirm('撤销这笔内部测试订单？已发送或正在发送的通知不能撤回，测试历史保留，不涉及真实扣款或退款。'))return;
      cancelOrder.disabled=true;
      (async()=>{
        await api('/api/mp/admin/service-orders/cancel-test',{method:'POST',body:JSON.stringify({id,revision,confirmed:true})});
        if(orderFromHash()===id) history.replaceState(null,'','#payments');
        await loadPayments();
        setMessage('测试订单已撤销，可重新下单测试。',true);
      })().catch(error=>setMessage(error.message)).finally(()=>{cancelOrder.disabled=false;});
      return;
    }
    const focusOrder=event.target.closest('.focus-service-order');
    if(focusOrder){
      const card=$('service-card-'+focusOrder.dataset.order);
      card?.scrollIntoView({block:'start'});
      return;
    }
    const draftButton=event.target.closest('.review-draft-download,.review-draft-generate,.review-reminder-retry');
    if(draftButton){
      const id=draftButton.dataset.order || draftButton.closest('article')?.dataset.order;
      if(!id)return;
      draftButton.disabled=true;
      (async()=>{
        if(draftButton.classList.contains('review-draft-download')){
          const res=await fetch('/api/mp/admin/service-orders/draft?id='+encodeURIComponent(id),{headers:{Authorization:`Bearer ${state.token}`}});
          if(!res.ok){const data=await res.json().catch(()=>({}));throw new Error(data.error||'暂无法下载初稿');}
          const url=URL.createObjectURL(await res.blob());
          const link=document.createElement('a');link.href=url;
          link.download=(draftButton.dataset.document==='cv'?'留德简历':draftButton.dataset.document==='motivation'?'动机信':'文书')+'初稿-待人工核对.docx';
          document.body.append(link);link.click();link.remove();
          setTimeout(()=>URL.revokeObjectURL(url),60000);
          setMessage('已下载初稿，请在 Word 中编辑。',true);
        }else{
          const path=draftButton.classList.contains('review-draft-generate')?'/draft':'/reminder/retry';
          await api('/api/mp/admin/service-orders'+path,{method:'POST',body:JSON.stringify({id})});
          await loadPayments();
          setMessage(path==='/draft'?'已排队生成，请稍后刷新。':'已加入提醒队列。',true);
        }
      })().catch(error=>setMessage(error.message)).finally(()=>{draftButton.disabled=false;});
      return;
    }
    const reviewButton=event.target.closest('.review-contact,.review-deliver');
    if(reviewButton){
      const card=reviewButton.closest('article'),id=card.dataset.order,revision=Number(card.dataset.revision);
      reviewButton.disabled=true;
      (async()=>{
        if(reviewButton.classList.contains('review-contact')){
          const message=card.querySelector('.review-message').value.trim();
          if(!message)throw new Error('请填写联系学生的留言。');
          await api('/api/mp/admin/service-orders/contact',{method:'POST',body:JSON.stringify({id,revision,message})});
        }else{
          const file=card.querySelector('.review-file').files[0],note=card.querySelector('.review-note').value.trim();
          if(!file || !note || !card.querySelector('.review-marked').checked)throw new Error('请选择 PDF、填写核对说明并确认文件已标注。');
          const result=await api('/api/mp/admin/service-orders/deliver?'+new URLSearchParams({id,revision}),{method:'POST',headers:{'Content-Type':'application/pdf','X-Review-Note':encodeURIComponent(note),'X-Review-Marked':card.querySelector('.review-marked').dataset.mode},body:file});
          if(!result.noticeSent){await loadPayments();setMessage('文件已交付，但站内提醒未保存。请主动提醒学生查看订单。');return;}
        }
        await loadPayments();setMessage('文书订单已更新。',true);
      })().catch(error=>setMessage(error.message)).finally(()=>{reviewButton.disabled=false;});
      return;
    }
    const refund=event.target.closest('.wx-refund');
    if(refund){
      const card=refund.closest('article');
      if(!confirm(refund.textContent+'：'+card.querySelector('h3').textContent+'，订单 '+card.dataset.order+'？'))return;
      refund.disabled=true;
      api('/api/mp/admin/service-orders/refund',{method:'POST',body:JSON.stringify({id:card.dataset.order,revision:Number(card.dataset.revision),confirmed:true})}).then(loadPayments).catch(e=>setMessage(e.message)).finally(()=>refund.disabled=false);
      return;
    }
    const serviceButton=event.target.closest('.service-update');
    if(serviceButton){const card=serviceButton.closest('article');serviceButton.disabled=true;api('/api/mp/admin/service-orders',{method:'POST',body:JSON.stringify({id:serviceButton.dataset.id,revision:Number(serviceButton.dataset.revision),status:card.querySelector('.service-status').value,note:card.querySelector('.service-note').value})}).then(loadPayments).catch(error=>setMessage(error.message)).finally(()=>{serviceButton.disabled=false;});return;}
    const tab = event.target.closest(".tab");
    if (tab) {
      document.querySelectorAll(".tab").forEach((item) => item.classList.toggle("active", item === tab));
      document.querySelectorAll(".view").forEach((item) => item.classList.add("hidden"));
      $(`${tab.dataset.tab}View`).classList.remove("hidden");
      loadResource(tab.dataset.tab);
    }
    const refresh = event.target.closest(".refresh");
    if (refresh) loadResource(refresh.dataset.resource);
    const edit = event.target.closest(".edit-course");
    const hide = event.target.closest(".hide-course");
    if (hide && confirm("下架后所有小程序用户均不可见，已上传视频保留，后台仍可预览。恢复公开前请确认已具备对应服务类目和资质。是否下架？")) {
      api("/api/mp/admin/course-hide", { method: "POST", body: JSON.stringify({ id: hide.dataset.id }) })
        .then(async () => { await loadCourses(); setMessage("已下架，视频保留且仅后台可见。", true); })
        .catch(error => setMessage(error.message));
    }
    if (edit) editCourse(edit.dataset.id);
    const preview = event.target.closest(".preview-course");
    if (preview) {
      try { previewCourse(preview.dataset.id); } catch (error) { setMessage(error.message); }
    }
    const removeCourse = event.target.closest(".delete-course");
    if (removeCourse) deleteCourse(removeCourse.dataset.id).catch((error) => setMessage(error.message));
    const download = event.target.closest(".download-upload");
    if (download) downloadUpload(download.dataset.id, download.dataset.name).catch((error) => setMessage(error.message));
    const viewUpload = event.target.closest(".preview-upload");
    if (viewUpload) downloadUpload(viewUpload.dataset.id, viewUpload.dataset.name, true).catch((error) => setMessage(error.message));
    const postAction = event.target.closest("[data-post-action]");
    if (postAction) actOnPost(postAction.dataset.id, postAction.dataset.postAction).catch((error) => setMessage(error.message));
    const contacted = event.target.closest(".booking-contacted");
    if (contacted && confirm("确认已经通过学生留下的联系方式联系过本人？")) api("/api/mp/admin/booking-request/status", { method:"POST", body:JSON.stringify({id:contacted.dataset.id,status:"contacted"}) }).then(loadBookings).catch((error) => setMessage(error.message));
    const reply = event.target.closest(".reply-message");
    if (reply) replyMessage(reply.dataset.storageKey).catch((error) => setMessage(error.message));
  });

  $("testTranslationButton").addEventListener("click", async () => {
    const button = $("testTranslationButton");
    button.disabled = true;
    $("translationTestResult").textContent = "正在测试，仅发送固定虚构资料，请稍候……";
    try {
      const result = await api("/api/mp/admin/document-translation-test", { method: "POST", body: "{}" });
      $("translationTestResult").textContent = `翻译测试通过（${result.source}）\n${result.draft}`;
    } catch (error) { $("translationTestResult").textContent = error.message; }
    finally { button.disabled = false; }
  });
  changeCourseAccess();
  if (state.token) {
    openSession().catch(logout);
  }
})();
