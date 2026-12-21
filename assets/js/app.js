/* =========================================================
 * 错题本工作台 · 错题收集与复习
 * 移动端优先 / 清新淡雅 / 纯前端（localStorage + GitHub Gist 同步）
 * 模块：首页 / 错题本（筛选·勾选·导出·删除）/ 复习（间隔推送·批改）/ 我的（统计·关键词·来源）
 * ========================================================= */
(function () {
  'use strict';
  const DB = window.DB;
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  // 兼容旧数据：优先用 images 数组，回退到单个 image
  function imgList(e) {
    if (Array.isArray(e.images) && e.images.length) return e.images;
    if (e.image) return [e.image];
    return [];
  }

  // 全屏看图：点击任意 .zoomable 图片时调用
  function openLightbox(src) {
    const ctx = $('#sheet').hidden ? document : $('#sheetBody');
    const imgs = $$('.zoomable', ctx).filter(img => img.offsetParent !== null);
    if (!imgs.length) return;
    let idx = imgs.findIndex(img => img.src === src);
    if (idx < 0) idx = 0;
    const lb = $('#lightbox'), lbi = $('#lbImg'), prev = $('#lbPrev'), next = $('#lbNext');
    function show(i) {
      idx = (i + imgs.length) % imgs.length;
      lbi.src = imgs[idx].src;
      const multi = imgs.length > 1;
      prev.hidden = !multi; next.hidden = !multi;
    }
    show(idx);
    lb.hidden = false;
    prev.onclick = ev => { ev.stopPropagation(); show(idx - 1); };
    next.onclick = ev => { ev.stopPropagation(); show(idx + 1); };
  }

  const state = { view: 'home', filter: emptyBookFilter(), expanded: {}, mastExpanded: {}, selectMode: false, selected: new Set(), mineFilter: { subject: '全部', kpId: null, srcId: null, added: null }, mineStatOpen: true, search: '', sort: 'created', selfTest: false, revTab: 'due', revFilter: { subjects: [], kpIds: [], mastery: [], wrong: [], created: [], due: [] } };
  // 练习队列（选题重练）已持久化到账户存储并随云端同步，统一经 DB 读写（不再仅存内存）
  const getPractice = () => DB.getPracticeSession() || [];
  const setPractice = arr => DB.setPracticeSession(arr);
  // 错题重练清单（redo）：首页「错题重练」板块数据，常驻、批改后不清空（仅「移出」时移除）
  const getRedo = () => DB.getRedoList() || [];
  const addRedo = ids => DB.addToRedo(ids);
  const delRedo = id => DB.removeFromRedo(id);

  /* ---------------- 今日概览 / 统一练习队列 ---------------- */
  // 今天零点（用于判断「逾期」与「今日已批」）
  function startOfToday() { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
  // 仍在攻克中的重练题（已掌握的不再出现在重练队列里）
  // 重练清单（未掌握、且**尚未进入待复习**）：一旦到期进入「待复习」，就自动从「重练」栏移出，避免同一道题两栏重复
  function redoDueList() {
    const dueIds = new Set(DB.dueReviews().map(e => e.id));
    return getRedo().map(id => DB.getError(id))
      .filter(e => e && !DB.isMastered(e) && !dueIds.has(e.id));
  }
  // ★ 重点：未掌握的星标题（含尚未到期的，可提前练）
  function starredList() {
    return DB.getErrors().filter(e => e.starred && !DB.isMastered(e));
  }
  // 每道题的来源标记：{ due: 到期, redo: 重练, practice: 加练 }
  // 同一道题既到期又在重练清单里时只显示一次，但两个标记都保留
  function sourceMap() {
    const nowT = Date.now(), m = new Map();
    const put = (id, k) => { const o = m.get(id) || {}; o[k] = true; m.set(id, o); };
    DB.dueReviews().forEach(e => {
      put(e.id, 'due');
      if (e.practiceOnce && e.practiceOnce.due && e.practiceOnce.due <= nowT) put(e.id, 'practice');
    });
    redoDueList().forEach(e => put(e.id, 'redo'));
    return m;
  }
  // 来源小标签（到期 / 加练 / 重练）；lean=true 时只显示「加练」
  // 单一来源的列表里「到期/重练」与上方标题重复，只在混合列表（全部）里显示
  function srcTagsHTML(e, sm, lean) {
    const o = (sm || sourceMap()).get(e.id) || {};
    let h = '';
    if (!lean && o.due) h += '<span class="tag src-due">到期</span>';
    if (o.practice) h += '<span class="tag src-practice">加练</span>';
    if (!lean && o.redo) h += '<span class="tag src-redo">重练</span>';
    return h;
  }
  // 复习页某个切换标签下的题目：due=待复习 / redo=重练清单 / all=两者合并去重
  function revListFor(tab) {
    const due = DB.dueReviews();
    if (tab === 'redo') return redoDueList();
    if (tab === 'all') {
      const ids = new Set(due.map(e => e.id));
      return due.concat(redoDueList().filter(e => !ids.has(e.id)));
    }
    return due;
  }
  /* ---------- 复习页筛选：科目 / 知识点 / 添加日期 / 到期日期 ---------- */
  const REV_CREATED = [['today', '今天'], ['7', '近 7 天'], ['30', '近 30 天'], ['older', '更早']];
  const REV_MASTERY = [['unknown', '未掌握'], ['known', '已掌握']];
  // 到期筛选：选项顺序 —— 已逾期 / 今日到期 / 几日内到期（不含今日，N 可自填）/ 几天后（N 可自填），可同时选
  const DUE_WITHIN_DEFAULT = 7;
  const DUE_AFTER_DEFAULT = 15;
  const DUE_CHIPS = [['overdue', '已逾期'], ['today', '今日到期'], ['within', '几日内到期'], ['after', '几天后']];
  // 取某类（within/after）当前填写的天数：优先取已选 key 里的值，否则用默认值
  function dueCustomN(keys, kind, def) {
    const pre = kind + ':';
    const hit = (keys || []).find(k => String(k).indexOf(pre) === 0);
    if (!hit) return def;
    const n = parseInt(String(hit).slice(pre.length), 10);
    return (isNaN(n) || n < 1) ? def : n;
  }
  // 某类选项是否处于选中态
  function dueChipOn(keys, kind) {
    return (keys || []).some(k => k === kind || String(k).indexOf(kind + ':') === 0);
  }
  // 到期命中：today=今天；within:N=明天~第 N 天（不含今日）；after:N=第 N 天之后；overdue=早于今日（已逾期）
  function dueInRanges(t, t0, DAY, keys) {
    return (keys || []).some(k => {
      const s = String(k);
      if (s === 'today') return t >= t0 && t < t0 + DAY;
      if (s === 'overdue') return t < t0;   // 已掌握题 nextDueDate=Infinity，自然排除
      if (s.indexOf('within:') === 0) {
        const n = parseInt(s.slice(7), 10) || DUE_WITHIN_DEFAULT;
        return t >= t0 + DAY && t < t0 + (n + 1) * DAY;
      }
      if (s.indexOf('after:') === 0) {
        const n = parseInt(s.slice(6), 10) || DUE_AFTER_DEFAULT;
        return t >= t0 + (n + 1) * DAY;
      }
      return false;
    });
  }
  // 到期筛选的说明文案（带具体日期，方便确认范围）
  function dueRangeLabel(k) {
    const s = String(k);
    if (s === 'today') return '今日到期';
    if (s === 'overdue') return '已逾期（早于今日）';
    if (s.indexOf('within:') === 0) {
      const n = parseInt(s.slice(7), 10) || DUE_WITHIN_DEFAULT;
      const end = new Date(startOfToday() + n * 86400000);
      return `${n}日内到期（不含今日，至 ${end.getMonth() + 1}月${end.getDate()}日）`;
    }
    if (s.indexOf('after:') === 0) {
      const n = parseInt(s.slice(6), 10) || DUE_AFTER_DEFAULT;
      const d = new Date(startOfToday() + (n + 1) * 86400000);
      return `${n}天后（${d.getMonth() + 1}月${d.getDate()}日起）`;
    }
    return '';
  }
  // 到期筛选面板：三个 chip + 两个可自填数字（笔记本筛选 / 复习页筛选共用）
  function dueChipsHTML(boxId, keys) {
    const w = dueCustomN(keys, 'within', DUE_WITHIN_DEFAULT);
    const a = dueCustomN(keys, 'after', DUE_AFTER_DEFAULT);
    const on = kind => dueChipOn(keys, kind) ? 'active' : '';
    return `
      <span class="kw ${keys.length ? '' : 'active'}" data-v="">不限</span>
      ${DUE_CHIPS.map(o => `<span class="kw ${on(o[0])}" data-v="${o[0]}">${o[1]}</span>`).join('')}
      <span class="due-nums">
        <label class="due-num">几日内 <input type="number" class="due-in" id="${boxId}Within" min="1" max="999" value="${w}"> 天（不含今日）</label>
        <label class="due-num">几天后 <input type="number" class="due-in" id="${boxId}After" min="1" max="999" value="${a}"> 天</label>
      </span>`;
  }
  // 到期筛选交互：chip 切换 + 数字自填（三项可同时选）
  function bindDueFilter(body, boxId, arr, after) {
    const box = body.querySelector('#' + boxId);
    if (!box) return;
    const withinIn = body.querySelector('#' + boxId + 'Within');
    const afterIn = body.querySelector('#' + boxId + 'After');
    const numOf = (inp, def) => {
      const n = parseInt(inp && inp.value, 10);
      return (isNaN(n) || n < 1) ? def : n;
    };
    const syncActive = () => {
      box.querySelectorAll('.kw').forEach(w => {
        const v = w.dataset.v;
        let on = false;
        if (v === '') on = arr.length === 0;
        else if (v === 'today') on = arr.indexOf('today') >= 0;
        else on = dueChipOn(arr, v);
        w.classList.toggle('active', on);
      });
    };
    const dropKind = kind => {
      const pre = kind + ':';
      for (let i = arr.length - 1; i >= 0; i--) if (String(arr[i]).indexOf(pre) === 0) arr.splice(i, 1);
    };
    const retagKind = (kind, n) => {
      const pre = kind + ':';
      let first = -1;
      for (let i = arr.length - 1; i >= 0; i--) {
        if (String(arr[i]).indexOf(pre) === 0) { if (first < 0) first = i; else arr.splice(i, 1); }
      }
      if (first >= 0) arr[first] = pre + n;
    };
    box.querySelectorAll('.kw').forEach(w => w.addEventListener('click', () => {
      const v = w.dataset.v;
      if (v === '') {
        arr.length = 0;
      } else if (v === 'today' || v === 'overdue') {
        const i = arr.indexOf(v);
        if (i >= 0) arr.splice(i, 1); else arr.push(v);
      } else {
        if (dueChipOn(arr, v)) dropKind(v);
        else {
          const n = v === 'within' ? numOf(withinIn, DUE_WITHIN_DEFAULT) : numOf(afterIn, DUE_AFTER_DEFAULT);
          arr.push(v + ':' + n);
        }
      }
      syncActive();
      if (after) after();
    }));
    const onNum = (kind, inp, def) => {
      if (!inp) return;
      inp.addEventListener('change', () => {
        const n = numOf(inp, def);
        inp.value = n;
        retagKind(kind, n);
        if (after) after();
      });
    };
    onNum('within', withinIn, DUE_WITHIN_DEFAULT);
    onNum('after', afterIn, DUE_AFTER_DEFAULT);
    syncActive();
  }
  const REV_WRONG = [['0', '0 次'], ['1', '1 次'], ['2', '2 次'], ['3p', '≥3 次']];
  // 「我的」页筛选：按添加时间（录入到现在）分桶，单选
  const MINE_ADDED = [['m1', '一个月内'], ['m3', '三个月内'], ['m6', '半年内'], ['m12', '一年内'], ['y1', '一年以上']];
  // 空筛选（全部不限）
  function emptyRevFilter() { return { subjects: [], kpIds: [], mastery: [], wrong: [], created: [], due: [] }; }
  // 是否有筛选条件生效（按「组」计数，每组最多算 1）
  function revFilterActive(f) {
    f = f || state.revFilter || {};
    return ['subjects', 'kpIds', 'mastery', 'wrong', 'created', 'due'].filter(k => (f[k] || []).length).length;
  }
  // 同一组内多选是「或」的关系，不同组之间是「且」的关系
  function matchRevFilter(e) {
    const f = state.revFilter || {};
    const DAY = 86400000, t0 = startOfToday();
    const subs = f.subjects || [];
    if (subs.length && !subs.includes(e.subject)) return false;
    const kps = f.kpIds || [];
    if (kps.length && !kps.includes(e.kpId)) return false;
    // 掌握程度：按数据里的 mastery 判定（未掌握 / 已掌握）
    const ma = f.mastery || [];
    if (ma.length) {
      const k = DB.isMastered(e) ? 'known' : 'unknown';
      if (!ma.includes(k)) return false;
    }
    // 错误次数：复习记录里判错的条数
    const wr = f.wrong || [];
    if (wr.length) {
      const bad = (e.reviews || []).filter(r => !r.correct).length;
      const hit = wr.some(k => k === '0' ? bad === 0
        : k === '1' ? bad === 1
          : k === '2' ? bad === 2 : bad >= 3);
      if (!hit) return false;
    }
    // 添加日期：命中任一选中区间即可
    const cr = f.created || [];
    if (cr.length) {
      const c = new Date(e.createdAt).getTime();
      if (isNaN(c)) return false;
      const hit = cr.some(k => k === 'today' ? c >= t0
        : k === '7' ? c >= t0 - 6 * DAY
          : k === '30' ? c >= t0 - 29 * DAY
            : k === 'older' ? c < t0 - 29 * DAY : true);
      if (!hit) return false;
    }
    // 到期日期：命中任一选中区间即可（今日到期 / N 日内含今日 / 15 天后 / 已逾期）
    const du = f.due || [];
    if (du.length) {
      const t = DB.nextDueDate(e);
      if (!dueInRanges(t, t0, DAY, du)) return false;
    }
    return true;
  }
  // 当前筛选的简短描述（显示在列表上方，方便随时知道为什么题目变少）
  function revFilterChips(f) {
    f = f || state.revFilter || {};
    const out = [];
    (f.subjects || []).forEach(s => out.push(s));
    (f.kpIds || []).forEach(id => {
      const k = DB.getKeywords('kp').find(x => x.id === id);
      if (k) out.push(k.name);
    });
    const cLab = (f.created || []).map(k => (REV_CREATED.find(x => x[0] === k) || [])[1]).filter(Boolean);
    if (cLab.length) out.push('添加：' + cLab.join(' / '));
    const dLab = (f.due || []).map(k => dueRangeLabel(k)).filter(Boolean);
    if (dLab.length) out.push('到期：' + dLab.join(' / '));
    const mLab = (f.mastery || []).map(k => (REV_MASTERY.find(x => x[0] === k) || [])[1]).filter(Boolean);
    if (mLab.length) out.push(mLab.join(' / '));
    const wLab = (f.wrong || []).map(k => (REV_WRONG.find(x => x[0] === k) || [])[1]).filter(Boolean);
    if (wLab.length) out.push('错误次数：' + wLab.join(' / '));
    return out;
  }
  // 今日已批题数（按错题去重：同一道题今天批了两次只算一道）
  function doneTodayCount(errs) {
    const t0 = startOfToday(), ids = new Set();
    errs.forEach(e => (e.reviews || []).forEach(r => {
      const t = new Date(r.date).getTime();
      if (!isNaN(t) && t >= t0) ids.add(e.id);
    }));
    return ids.size;
  }

  /* ---------------- 通用 UI ---------------- */
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 1600);
  }
  function openSheet(html) {
    const mask = $('#sheet'), body = $('#sheetBody');
    body.innerHTML = html;
    mask.hidden = false;
    body.querySelector('.close-x')?.addEventListener('click', closeSheet);
    return body;
  }
  function closeSheet() { $('#sheet').hidden = true; $('#sheetBody').innerHTML = ''; $('#lightbox').hidden = true; }
  $('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
  // 全屏看图：捕获阶段处理，避免触发卡片折叠等冒泡行为
  document.addEventListener('click', e => {
    const z = e.target.closest && e.target.closest('.zoomable');
    if (!z) return;
    e.preventDefault(); e.stopPropagation();
    openLightbox(z.src);
  }, true);
  $('#lightbox').addEventListener('click', e => {
    if (e.target.id === 'lightbox' || e.target.id === 'lbClose') $('#lightbox').hidden = true;
  });

  // 每个科目分配一个稳定的颜色，用于全站区分不同科目。
  // 按「科目列表中的序号」取色，保证现有科目两两不同；未知科目（历史/导入数据）按名称哈希兜底。
  const SUBJECT_PALETTE = ['#b072a3', '#5d8db9', '#6f9e78', '#c08f2e', '#d17878', '#5aa0a0', '#8a7cc0', '#b5701b', '#9c6b4f', '#3f8f8f'];
  function getSubjectColor(s) {
    if (!s || s === '全部') return '#9aa0a6';
    const subs = DB.getSubjects();
    let idx = subs.indexOf(s);
    if (idx < 0) {
      let h = 0; const str = String(s);
      for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
      idx = h % SUBJECT_PALETTE.length;
    }
    return SUBJECT_PALETTE[idx % SUBJECT_PALETTE.length];
  }
  function subjTag(s) {
    const c = getSubjectColor(s);
    return `<span class="subj-tag" style="color:${c};background:${c}1a;border:1px solid ${c}40"><i class="subj-dot" style="background:${c}"></i>${s}</span>`;
  }
  function kwOf(id) { return DB.getKeywords().find(x => x.id === id) || null; }
  // 把科目色写成 CSS 变量，供 .kw-sc / .kw-tag 复用（文字色、浅底、描边三档）
  function scStyle(c) { return `--sc:${c};--sc-bg:${c}1a;--sc-bd:${c}40`; }
  // 关键词小标签（知识点 / 来源）：按「所属科目」着色 + 圆点，跨科目一眼区分
  function kwTagHtml(k, prefix, fallbackSubj) {
    if (!k) return '';
    const c = getSubjectColor(k.subject || fallbackSubj);
    return `<span class="tag kw-tag" style="${scStyle(c)}"><i class="subj-dot" style="background:${c}"></i>${prefix ? esc(prefix) + ' · ' : ''}${esc(k.name)}</span>`;
  }
  // 掌握状态展示（二态）：已掌握（停止推送或手动标记）/ 未掌握（仍在推送）
  function masteryDisplay(e) {
    return DB.isMastered(e)
      ? '<span class="mastery m-known">已掌握</span>'
      : '<span class="mastery m-unknown">未掌握</span>';
  }
  function kwName(id) { const k = DB.getKeywords().find(x => x.id === id); return k ? k.name : ''; }
  // 卡片顶部统一标签：科目 → 知识点 → 来源 → 错因 → 题型 → 掌握情况
  // opts.subject / opts.mastery 可关闭：笔记本卡片已按科目分组、已掌握题单独折叠，无需重复展示
  function metaTagsHTML(e, opts) {
    const o = Object.assign({ subject: true, mastery: true }, opts || {});
    const kp = e.kpId ? kwOf(e.kpId) : null;
    const src = e.srcId ? kwOf(e.srcId) : null;
    const cause = e.causeId ? kwOf(e.causeId) : null;
    return (o.subject ? subjTag(e.subject) : '')
      + (kp ? kwTagHtml(kp, '', e.subject) : '')
      + (src ? kwTagHtml(src, '', e.subject) : '')
      + (cause ? `<span class="tag cause-tag" style="border-color:#d9a06a;color:#a8662f">错因·${esc(cause.name)}</span>` : '')
      + (e.kpId ? (DB.getRType(e) === 'drill' ? '<span class="tag drill">记忆型</span>' : '<span class="tag stable">稳定型</span>') : '')
      + (e.starred ? '<span class="tag star">★ 重点</span>' : '')
      + (o.mastery ? masteryDisplay(e) : '');
  }
  function fmtDate(iso) {
    const d = new Date(iso); const p = n => (n < 10 ? '0' : '') + n;
    return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function fmtDue(ts) {
    const d = new Date(ts); const p = n => (n < 10 ? '0' : '') + n;
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  }

  /* ---------------- 路由 ---------------- */
  const views = { home: renderHome, list: renderList, review: renderReview, mine: renderMine };
  function setView(name) {
    state.view = name;
    $('#topbarTitle').textContent = $('.tab[data-view="' + name + '"]')?.dataset.label || '错题本';
    $$('.tab[data-view]').forEach(t => t.classList.toggle('active', t.dataset.view === name));
    (views[name] || renderHome)();
    updateRevBadge();
  }

  // 底部「复习」角标：显示待复习数量
  function updateRevBadge() {
    const badge = document.getElementById('reviewBadge');
    if (!badge) return;
    const n = reviewList().length;
    badge.textContent = n > 99 ? '99+' : n;
    badge.hidden = n === 0;
  }

  // 打开页面时，若有到期复习则发浏览器通知（推送，需用户授权）
  function notifyDueReviews() {
    try {
      if (!('Notification' in window)) return;
      const n = DB.dueReviews().length;
      if (!n) return;
      const fire = () => new Notification('错题本提醒', { body: `你有 ${n} 道错题到时间复习啦 🌿` });
      if (Notification.permission === 'granted') fire();
      else if (Notification.permission !== 'denied') {
        Notification.requestPermission().then(p => { if (p === 'granted') fire(); });
      }
    } catch (e) { /* 通知不可用则忽略 */ }
  }
  $('#fabAdd').addEventListener('click', () => openEntry());
  $('#topbarSettings').addEventListener('click', openSettings);
  $$('.tab[data-view]').forEach(t => t.addEventListener('click', () => setView(t.dataset.view)));

  /* ---------------- 首页（今日概览：只报数量和入口，题目统一去复习页练） ---------------- */
  function renderHome() {
    const errs = DB.getErrors();
    const due = DB.dueReviews();
    const redoDue = redoDueList();
    const revCount = due.length;
    const known = errs.filter(e => DB.isMastered(e)).length;
    const starN = starredList().length;
    // 今日进度：今天已批过的题（按错题去重）+ 仍待批的到期题
    const doneN = doneTodayCount(errs);
    const totalToday = doneN + revCount;
    const pct = totalToday ? Math.min(100, Math.round(doneN / totalToday * 100)) : 0;
    // 首页提示用「严格逾期」（早于今天）计数，恒 ≤ 今日待复习数，避免「其中已逾期 X 道」出现 X>总数 的矛盾
    const overduePastN = DB.dueReviews().filter(e => DB.nextDueDate(e) < startOfToday()).length;
    // 学科构成：一眼看出今天哪科最多
    const bySubj = {};
    due.forEach(e => { bySubj[e.subject] = (bySubj[e.subject] || 0) + 1; });
    const allDone = !revCount && !redoDue.length;
    // —— 待复习题目的基础数据：科目 / 知识点 / 练习与答错次数 / 题型 ——
    const subjChips = Object.keys(bySubj)
      .sort((a, b) => bySubj[b] - bySubj[a])
      .map(s => {
        const c = getSubjectColor(s);
        return `<span class="tag kw-tag" style="${scStyle(c)}"><i class="subj-dot" style="background:${c}"></i>${esc(s)}<b class="kw-cnt">${bySubj[s]}</b></span>`;
      }).join('');
    const kpMap = new Map();
    due.forEach(e => { const k = e.kpId || ''; kpMap.set(k, (kpMap.get(k) || 0) + 1); });
    const kpArr = [...kpMap.entries()].sort((a, b) => b[1] - a[1]);
    const kpChips = kpArr.slice(0, 6)
      .map(([id, n]) => {
        const k = id ? kwOf(id) : null;
        const c = getSubjectColor(k ? k.subject : '');
        return `<span class="tag kw-tag" style="${scStyle(c)}"><i class="subj-dot" style="background:${c}"></i>${esc(k ? k.name : '未归知识点')}<b class="kw-cnt">${n}</b></span>`;
      }).join('')
      + (kpArr.length > 6 ? `<span class="td-chip td-more">等 ${kpArr.length} 个</span>` : '');
    const practiced = due.reduce((s, e) => s + (e.reviews || []).length, 0);
    const wronged = due.reduce((s, e) => s + wrongCount(e), 0);
    const avgWrong = due.length ? (wronged / due.length).toFixed(1) : '0.0';
    const drillN = due.filter(e => DB.getRType(e) === 'drill').length;

    // —— 最近一次批改回顾：按「最后一条复习记录的日期」取最近一批（同一天视为一批）——
    const reviewed = errs.filter(e => (e.reviews || []).length);
    const lastStamp = reviewed.reduce((mx, e) => {
      const t = new Date(e.reviews[e.reviews.length - 1].date).getTime();
      return t > mx ? t : mx;
    }, 0);
    const lastDay = lastStamp ? new Date(lastStamp).toDateString() : '';
    const lastBatch = lastDay ? reviewed.filter(e =>
      new Date(e.reviews[e.reviews.length - 1].date).toDateString() === lastDay
    ) : [];
    const badOnes = lastBatch.filter(e => lastReviewResult(e) === 'bad');
    const goodOnes = lastBatch.filter(e => lastReviewResult(e) === 'ok');

    $('#view').innerHTML = `
      <div class="hero compact">
        <div class="hero-title">
          <span class="ht-main">错题本</span><span class="ht-sub">（今天也要好好加油哦！）</span>
        </div>
        <div class="stat-row">
          <div class="stat"><div class="num">${errs.length}</div><div class="lab">错题总数</div></div>
          <div class="stat"><div class="num">${revCount}</div><div class="lab">待复习</div></div>
          <div class="stat"><div class="num">${known}</div><div class="lab">已掌握</div></div>
        </div>
      </div>

      <div class="card today-card">
        <div class="today-head">
          <div class="today-ring" style="--p:${pct}%">
            <div class="today-ring-in">${totalToday ? `<b>${doneN}</b><i>/${totalToday}</i>` : '<b>✓</b>'}</div>
          </div>
          <div class="today-info">
            <p class="today-h">今日待复习 <b>${revCount}</b> 道</p>
            <p class="today-sub">${revCount
              ? (overduePastN ? `其中已逾期 <b>${overduePastN}</b> 道，建议先练` : '都在今天到期，按顺序练即可')
              : (doneN ? '今天的都练完了，明天见 🌿' : '今天没有到期要复习的错题 🎉')}</p>
          </div>
        </div>
        <div class="today-mini">
          <span>错题重练 <b>${redoDue.length}</b> 道</span>
          <span class="dot">·</span>
          <span>★ 重点 <b>${starN}</b> 道</span>
        </div>
        <div class="today-actions">
          <button class="btn" id="startToday">开始今日复习</button>
          <button class="btn ghost" id="startRedo">错题重练</button>
        </div>
        ${errs.length === 0
          ? '<p class="today-done" style="color:var(--ink-3)">还没有错题，点底部「＋」录第一道吧</p>'
          : (allDone ? '<p class="today-done">今日已全部完成 ✓ 明天继续保持</p>' : '')}
      </div>

      ${lastBatch.length ? `
      <div class="card review-recap">
        <p class="rr-h">最近一次批改 <span>${new Date(lastStamp).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })} · 对 ${goodOnes.length} / 错 ${badOnes.length}</span></p>
        ${badOnes.length ? `
        <div class="rr-bad">
          ${badOnes.map(e => {
            const q = (isDictError(e) ? (e.pinyin || e.text || '') : (e.text || '')).slice(0, 200);
            return `<div class="rr-item bad">
              <div class="rr-top">${subjTag(e.subject)}${kwTagHtml(e.kpId ? kwOf(e.kpId) : null, '', e.subject)}${e.causeId && kwOf(e.causeId) ? `<span class="tag cause-tag">错因·${esc(kwOf(e.causeId).name)}</span>` : ''}${lastResultBtnsHTML(e, false)}</div>
              ${q ? `<div class="rr-q">${fmtQuestion(e, q)}</div>` : ''}
              ${imgList(e).length ? `<div class="rr-imgs">${imgList(e).map(s => `<img class="zoomable" src="${s}" alt=""/>`).join('')}</div>` : ''}
              <div class="rr-a"><span>正确答案：</span>${e.answer ? fmtQuestion(e, e.answer) : '（未填写）'}</div>
            </div>`;
          }).join('')}
        </div>` : '<p class="rr-none">这次全对，没有做错的题 🎉</p>'}
        ${goodOnes.length ? `
        <details class="rr-fold">
          <summary>做对 ${goodOnes.length} 道 · 点开查看</summary>
          <div class="rr-good">
            ${goodOnes.map(e => {
              const q = (isDictError(e) ? (e.pinyin || e.text || '') : (e.text || '')).slice(0, 200);
              return `<div class="rr-item good">
                <div class="rr-top">${subjTag(e.subject)}${lastResultBtnsHTML(e, true)}</div>
                ${q ? `<div class="rr-q">${fmtQuestion(e, q)}</div>` : ''}
                <div class="rr-a"><span>答案：</span>${e.answer ? fmtQuestion(e, e.answer) : '—'}</div>
              </div>`;
            }).join('')}
          </div>
        </details>` : ''}
      </div>` : ''}

      ${revCount ? `
      <div class="card today-detail">
        <p class="td-h">今日复习概览 <span>以下只统计到期要复习的 ${revCount} 道</span></p>
        <div class="td-row">
          <span class="td-k">科目</span>
          <div class="td-v">${subjChips}</div>
        </div>
        <div class="td-row">
          <span class="td-k">知识点</span>
          <div class="td-v">${kpChips || '<span class="td-none">未归知识点</span>'}</div>
        </div>
        <div class="td-row">
          <span class="td-k">练习</span>
          <div class="td-v td-nums">
            <span>累计练习 <b>${practiced}</b> 次</span>
            <span>累计答错 <b>${wronged}</b> 次</span>
            <span>平均 <b>${avgWrong}</b> 次/题</span>
          </div>
        </div>
        <div class="td-row">
          <span class="td-k">题型</span>
          <div class="td-v td-nums">
            <span>记忆型 <b>${drillN}</b> 道</span>
            <span>稳定型 <b>${revCount - drillN}</b> 道</span>
          </div>
        </div>
      </div>` : ''}`;

    // 两个入口都进复习页，只是默认落在不同的切换标签上
    $('#startToday').addEventListener('click', () => { state.revTab = revCount ? 'due' : (redoDue.length ? 'redo' : 'due'); setView('review'); });
    $('#startRedo').addEventListener('click', () => { state.revTab = redoDue.length ? 'redo' : 'due'; setView('review'); });
    bindLastResultOnce();
  }
  // 距离下次推送的相对天数（今天/明天/N 天后/已逾期 N 天）
  function dueRel(ts) {
    if (!ts) return '';
    const DAY = 86400000;
    const d = Math.round((ts - startOfToday()) / DAY);
    if (d < 0) return `（已逾期 ${Math.abs(d)} 天）`;
    if (d === 0) return '（今天）';
    if (d === 1) return '（明天）';
    return `（${d} 天后）`;
  }
  // 统一的「下次推送」文案：加练中 / 已掌握停止推送 / 正常排期
  function nextPushText(e) {
    const po = e.practiceOnce;
    if (po && po.due) return '🔁 加练中 · 下次推送：' + fmtDue(po.due) + dueRel(po.due);
    if (DB.isMastered(e)) return '🟢 已掌握 · 已停止推送';
    const t = DB.nextDueDate(e);
    return '🔔 下次推送：' + fmtDue(t) + dueRel(t);
  }
  // 统一展开详情块：题目全文 + 图片 + 收录时间 + 做题记录（答案不在卡片展示，仅批改页可见）
  function errorExpandHTML(e, showImg = true) {
    const isP = isDictError(e);
    const qFull = isP ? (e.pinyin || e.text || '') : (e.text || '');
    const ok = e.reviews.filter(r => r.correct).length;
    const bad = e.reviews.length - ok;
    return `
      ${qFull ? `<div class="q-line"><div class="exp-q">${fmtQuestion(e, qFull)}</div>${speakBtnHTML(e)}</div>` : ''}
      ${showImg ? imgList(e).map(s => `<img class="exp-img zoomable" src="${s}" alt=""/>`).join('') : ''}
      <div class="exp-meta-row"><span>收录于 ${fmtDate(e.createdAt)}</span><span>复习 ${e.reviews.length} 次 · 正确 ${ok} 次 · 错误 ${bad} 次</span></div>
      <div class="exp-when">${nextPushText(e)}</div>
      ${reviewDetailHTML(e)}`;
  }

  // 复习详情块（笔记本/复习页展开通用）：何时录入 + 复习/正确/错误次数 + 逐次记录（含时间，未练习显示空态）
  function reviewDetailHTML(e) {
    const ok = e.reviews.filter(r => r.correct).length;
    const bad = e.reviews.length - ok;
    if (!e.reviews.length) return '<div class="rev-detail-empty">尚未练习，暂无复习记录</div>';
    const lastIdx = e.reviews.length - 1;
    return `<div class="records rev-detail">
      <p class="card-h">复习详情：复习 ${e.reviews.length} 次 · 正确 ${ok} 次 · 错误 ${bad} 次</p>
      ${e.reviews.map((r, i) => `<div class="rec"><span class="rd-idx">${i + 1}.</span>
        <span class="${r.correct ? 'r-ok' : 'r-bad'}">${r.correct ? '✓ 答对' : '✗ 答错'}</span>
        <span class="rd-time">${fmtDate(r.date)}</span>${i === lastIdx ? `<span class="rd-edit-lab">最近一次 · 改为</span>${lastResultBtnsHTML(e, r.correct === true)}` : ''}</div>`).join('')}
    </div>`;
  }
  // 复习卡片展开块：在 errorExpandHTML 基础上增加「答案」区（自测模式默认遮住）
  function reviewExpandHTML(e) {
    const isP = isDictError(e);
    const qFull = isP ? (e.pinyin || e.text || '') : (e.text || '');
    const ok = e.reviews.filter(r => r.correct).length;
    const bad = e.reviews.length - ok;
    const ans = (e.answer && String(e.answer).trim()) ? String(e.answer) : '';
    // 自测模式开：答案遮住，点本题「显示答案」才展开；自测模式关：完全不显示答案
    const showAns = !!(state.selfTest && ans);
    return `
      ${qFull ? `<div class="q-line"><div class="exp-q">${fmtQuestion(e, qFull)}</div>${speakBtnHTML(e)}</div>` : ''}
      ${imgList(e).map(s => `<img class="exp-img zoomable" src="${s}" alt=""/>`).join('')}
      ${showAns ? `<div class="exp-ans" data-ans-body="${e.id}" hidden><span class="ga-k">答案：</span>${esc(ans)}</div>
      <button class="btn-show-ans" type="button" data-ans-btn="${e.id}">显示答案</button>` : ''}
      <div class="exp-meta-row"><span>收录于 ${fmtDate(e.createdAt)}</span><span>复习 ${e.reviews.length} 次 · 正确 ${ok} 次 · 错误 ${bad} 次</span></div>
      <div class="exp-when">${nextPushText(e)}</div>
      ${reviewDetailHTML(e)}`;
  }

  function isDictError(e) {
    const kp = DB.getKeywords('kp').find(k => k.id === e.kpId);
    return e.subject === '语文' && kp && DB.isChineseDictKp(kp.name);
  }
  // 英语单词默写：题目显示中文意思，需写出英文单词
  function isEnDictError(e) {
    const kp = DB.getKeywords('kp').find(k => k.id === e.kpId);
    return e.subject === '英语' && kp && DB.isEnglishDictKp(kp.name);
  }
  // 英语单词朗读：用浏览器自带语音合成（离线可用，无需联网/账号）
  function speakWord(text) {
    const w = String(text || '').trim();
    if (!w) return;
    try {
      const synth = window.speechSynthesis;
      const Utter = window.SpeechSynthesisUtterance;
      if (!synth || !Utter) { toast('当前浏览器不支持语音朗读'); return; }
      synth.cancel();                       // 连点时不叠音，只读最后一次
      const u = new Utter(w);
      u.lang = 'en-US';
      u.rate = 0.82;                        // 稍慢，便于辨音核对拼写
      u.pitch = 1;
      const vs = (synth.getVoices && synth.getVoices()) || [];
      const en = vs.find(v => /^en[-_]US/i.test(v.lang)) || vs.find(v => /^en/i.test(v.lang));
      if (en) u.voice = en;                 // 没有英文语音时退回系统默认
      synth.speak(u);
    } catch (err) { toast('朗读失败：' + (err && err.message ? err.message : err)); }
  }
  // 英语默写题的题目文本：有音标时**只显示音标**（看音标写单词）；无音标的词才回退到中文意思。
  // 传入 fallback 为原本的题目文本（中文意思），非英语默写题原样返回。
  function enQuestionText(e, fallback) {
    if (!isEnDictError(e)) return fallback;
    const w = String(e.answer || '').trim();
    const p = w ? DB.lookupEnPhon(w) : '';
    return p ? `<span class="en-phon">${esc(p)}</span>` : fallback;
  }
  // 符号快捷栏定义：通用（各科都有）+ 学科专属。
  // 每项为字符串（直接插入的符号）或 { sym } 或 { key, label, title }（特殊标记）
  const SYM_COMMON = [
    { key: 'blank', label: '＿', title: '插入填空横线（需填入的空格）' },
    { key: 'bold', label: 'B', title: '加粗选中文字' },
    { key: 'underline', label: 'U', title: '给选中文字加下划线' }
  ];
  const SYM_BY_SUBJECT = {
    '数学': [
      { sym: '+' }, { sym: '-' }, { sym: '×' }, { sym: '÷' },
      { key: 'frac', label: '分数' }, { key: 'sqrt', label: '根号' }, { key: 'pow', label: '次方' }, { key: 'sub', label: '下标' },
      '△', '∠', '≌', '∽', '＞', '＜', '≥', '≤', 'π', '°', '≠', '≈', '±', '⊥', '∥', '∞', '∴', '∵'
    ],
    '物理': [
      { key: 'sub', label: '下标' },
      '＞', '＜', 'Ω', 'μ', 'ρ', 'λ', '℃', '⊗', '⊙', '→', '≥', '≤', '±'
    ],
    '化学': [
      { key: 'sub', label: '下标' },
      '＞', '＜', '↑', '↓', 'Δ', '⇌', '→', '≥', '≤'
    ],
    '语文': [
      '——', '……',
      { key: 'tone1', label: 'ˉ 一声', title: '一声：插入声调占位，括号内字母可换' },
      { key: 'tone2', label: 'ˊ 二声', title: '二声：插入声调占位，括号内字母可换' },
      { key: 'tone3', label: 'ˇ 三声', title: '三声：插入声调占位，括号内字母可换' },
      { key: 'tone4', label: 'ˋ 四声', title: '四声：插入声调占位，括号内字母可换' }
    ],
    '英语': ['·', 'ˈ', 'ˌ', 'ː', 'æ', 'ə', 'ɪ', 'ɒ', 'ʌ', 'θ', 'ð', 'ʃ', 'ʒ', 'ŋ', 'ɑ', 'ɔ', 'ʊ', 'ɜ']
  };
  // 拼音声调映射：ˉ(a)→ā，ˊ(e)→é …… 括号里的字母可换成任意韵母
  const PY_TONE = {
    'ˉ': { a: 'ā', o: 'ō', e: 'ē', i: 'ī', u: 'ū', 'ü': 'ǖ', v: 'ǖ' },
    'ˊ': { a: 'á', o: 'ó', e: 'é', i: 'í', u: 'ú', 'ü': 'ǘ', v: 'ǘ' },
    'ˇ': { a: 'ǎ', o: 'ǒ', e: 'ě', i: 'ǐ', u: 'ǔ', 'ü': 'ǚ', v: 'ǚ' },
    'ˋ': { a: 'à', o: 'ò', e: 'è', i: 'ì', u: 'ù', 'ü': 'ǜ', v: 'ǜ' }
  };
  // 符号栏点击（模块级单例，只绑定一次；通过 DOM 读写 textarea，不依赖录入表单局部状态）
  let _symClickBound = false;
  function handleSymClick(ev) {
    const btn = ev.target.closest('#entrySymCommon .sym-btn, #entrySymBar .sym-btn');
    if (!btn) return;
    const ta = document.querySelector('#entryText'); if (!ta) return;
    const key = btn.dataset.sym;
    const start = ta.selectionStart, end = ta.selectionEnd;
    const txt = ta.value;
    const sel = txt.slice(start, end);
    let before = '', after = '', cursor, selectLen = 0;
    if (key === 'frac') { before = '('; after = '/)'; cursor = start + 1; }
    else if (key === 'sqrt') { before = '√('; after = ')'; cursor = start + 2; }
    else if (key === 'pow') { before = '^('; after = ')'; cursor = start + 2; }
    else if (key === 'sub') { before = '_('; after = ')'; cursor = start + 2; }
    else if (key === 'blank') { before = '＿＿＿＿'; after = ''; cursor = start + before.length; }
    else if (key === 'bold') { before = '**'; after = '**'; cursor = start + 2; }
    else if (key === 'underline') { before = '__'; after = '__'; cursor = start + 2; }
    else if (/^tone[1-4]$/.test(key)) {
      const marks = { tone1: 'ˉ', tone2: 'ˊ', tone3: 'ˇ', tone4: 'ˋ' };
      before = marks[key] + '(a)'; after = ''; cursor = start + 2; selectLen = 1;  // 选中 a，可直接输入替换
    }
    else { before = key; after = ''; cursor = start + key.length; }
    const mid = sel || '';
    const insert = before + mid + after;
    ta.value = txt.slice(0, start) + insert + txt.slice(end);
    const pos = sel ? start + before.length + sel.length : cursor;
    ta.focus();
    if (!sel && selectLen) ta.setSelectionRange(pos, pos + selectLen);  // 选中占位字母
    else ta.setSelectionRange(pos, pos);
    ta.dispatchEvent(new Event('input', { bubbles: true }));  // 触发 openEntry 的 input 监听，同步 form.text 与预览
  }
  function bindSymClickOnce() {
    if (_symClickBound) return;
    document.addEventListener('click', handleSymClick);
    _symClickBound = true;
  }
  // 最近一次批改对错：默认只读展示，点「✎ 修改」进入编辑态后才可切换（避免误触）
  // 首页批改回顾 / 笔记本展开区通用。编辑态存 state.lastEditing（同时只允许一道题在编辑）。
  // lastOk: true=对 / false=错 / null=无记录
  function lastResultBtnsHTML(e, lastOk) {
    const id = e.id;
    const ok = lastOk === true;
    if (!(state.lastEditing && state.lastEditing.has(id))) {
      return `<span class="lrs-ro ${ok ? 'ok' : 'bad'}">${ok ? '✓ 做对' : '✗ 做错'}</span>`
        + `<button type="button" class="lrs-enter" data-last-enter="${id}" title="修改最近一次批改的对错">✎ 修改</button>`;
    }
    return `<span class="last-res-switch" data-last-id="${id}">
      <button type="button" class="lrs-btn ok${ok ? ' on' : ''}" data-last-v="1" title="把最近一次改为答对">✓ 对</button>
      <button type="button" class="lrs-btn bad${lastOk === false ? ' on' : ''}" data-last-v="0" title="把最近一次改为答错">✗ 错</button>
      <button type="button" class="lrs-cancel" data-last-cancel="${id}" title="取消修改">取消</button>
    </span>`;
  }
  // 若当前开着「错题详情」弹窗，就地刷新其复习详情块（弹窗是一次性 DOM，不会随底层视图重渲染）
  function refreshDetailReview(id) {
    const box = $('#detailReview');
    const e = id && DB.getError(id);
    if (box && e) box.innerHTML = reviewDetailHTML(e);
  }
  // 重渲染当前视图，并恢复原先展开的卡片 / 折叠块
  function rerenderKeepOpen() {
    const openIds = new Set($$('.item.open').map(x => x.dataset.id));
    const openDetails = new Set($$('details[open]').map((d, i) => d.dataset.k || i));
    (views[state.view] || renderHome)();
    $$('.item').forEach(x => {
      if (openIds.has(x.dataset.id) && !x.classList.contains('open')) {
        x.classList.add('open'); const ex = x.querySelector('.item-exp'); if (ex) ex.hidden = false;
      }
    });
    $$('details').forEach((d, i) => { if (openDetails.has(d.dataset.k || i)) d.open = true; });
  }
  let _lastResBound = false;
  function handleLastResultClick(ev) {
    // 进入编辑态：只显示一个题的切换按钮
    const enter = ev.target.closest('.lrs-enter[data-last-enter]');
    if (enter) {
      ev.stopPropagation();
      const id = enter.dataset.lastEnter;
      const e = DB.getError(id);
      if (!e || !e.reviews || !e.reviews.length) { toast('这道题还没有批改记录'); return; }
      state.lastEditing = new Set([id]);
      rerenderKeepOpen();
      refreshDetailReview(id);
      return;
    }
    // 取消编辑
    const cancel = ev.target.closest('.lrs-cancel[data-last-cancel]');
    if (cancel) {
      ev.stopPropagation();
      const id = cancel.dataset.lastCancel;
      state.lastEditing = new Set();
      rerenderKeepOpen();
      refreshDetailReview(id);
      return;
    }
    const btn = ev.target.closest('.lrs-btn[data-last-v]');
    if (!btn) return;
    ev.stopPropagation();
    const wrap = btn.closest('.last-res-switch');
    const id = wrap && wrap.dataset.lastId;
    if (!id || !(state.lastEditing && state.lastEditing.has(id))) return;  // 未进入编辑态不改
    const e = DB.getError(id);
    if (!e || !e.reviews || !e.reviews.length) { toast('这道题还没有批改记录'); return; }
    const lastOk = e.reviews[e.reviews.length - 1].correct === true;
    const want = btn.dataset.lastV === '1';
    if (want === lastOk) { state.lastEditing = new Set(); rerenderKeepOpen(); refreshDetailReview(id); return; }
    DB.setLastReviewResult(id, want);
    toast(want ? '已改为本次答对 ✓' : '已改为本次答错 ✗');
    state.lastEditing = new Set();   // 改完退回只读
    rerenderKeepOpen();
    refreshDetailReview(id);
  }
  function bindLastResultOnce() {
    if (_lastResBound) return;
    document.addEventListener('click', handleLastResultClick);
    _lastResBound = true;
  }
  function kwTypeLabel(type) { return type === 'kp' ? '知识点' : type === 'cause' ? '错因' : '来源'; }
  function symBtnHTML(item) {
    const o = (typeof item === 'string') ? { sym: item } : item;
    if (o.key) {
      const title = o.title || (o.key === 'frac' ? '插入分数 (分子/分母)' : o.key === 'sqrt' ? '插入根号 √(… )'
        : o.key === 'pow' ? '插入次方 ^(… )' : o.key === 'sub' ? '插入下标 _(… )'
        : o.key === 'blank' ? '插入填空横线' : o.key === 'bold' ? '加粗选中文字' : '给选中文字加下划线');
      return `<button type="button" class="sym-btn sym-fn" data-sym="${o.key}" title="${esc(title)}">${esc(o.label)}</button>`;
    }
    return `<button type="button" class="sym-btn" data-sym="${esc(o.sym)}" title="插入 ${esc(o.sym)}">${esc(o.sym)}</button>`;
  }
  // 富文本标记（先转义再解析，防止注入）：
  //   **文字** 加粗 · __文字__ 下划线 · x^3 / x^(n+1) 次方 · √(x+1) / ³√x 根式 · (a/b) 分数
  // 占位符 + 递归，支持嵌套（如 √(x^2)、x^(1/2)、**重点**）。
  function richTextHTML(text) {
    function parse(str) {
      const tokens = [];
      const push = html => { const id = tokens.length; tokens.push(html); return '\u0001' + id + '\u0003'; };
      let s = str;
      // 0) 拼音声调 ˉ(a)→ā / ˊ(e)→é ……（括号内字母可换；大写字母保留大写）
      s = s.replace(/([ˉˊˇˋ])\(([a-zA-ZüÜvV])\)/g, (m, mark, letter) => {
        const tbl = PY_TONE[mark] || {};
        const lower = String(letter).toLowerCase();
        const ch = tbl[lower];
        if (!ch) return m;
        return push('<span class="py-tone">' + (letter === letter.toUpperCase() ? ch.toUpperCase() : ch) + '</span>');
      });
      // 1) 分数 (a/b)：内容限字母数字与正负号，避免误伤普通括号
      s = s.replace(/\(([0-9a-zA-Z+\-]+)\/([0-9a-zA-Z+\-]+)\)/g,
        (m, a, b) => push('<span class="math-frac"><span class="mf-n">' + a + '</span><span class="mf-d">' + b + '</span></span>'));
      // 2) 根式：³√(x+1) / √(x+1) / √x；被开方数递归解析
      s = s.replace(/([0-9³⁴⁵⁶⁷⁸⁹])?√\(([^()]+)\)|([0-9³⁴⁵⁶⁷⁸⁹])?√([a-zA-Z0-9])/g,
        (m, d1, inner, d2, single) => {
          const supMap = { '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };
          const rawDeg = d1 || d2 || '';
          const deg = supMap[rawDeg] || rawDeg;
          const rad = inner || single || '';
          return push('<span class="math-rad">'
            + (deg ? '<sup class="rad-deg">' + deg + '</sup>' : '')
            + '<span class="rad-sign">√</span><span class="rad-radicand">' + parse(rad) + '</span></span>');
        });
      // 3) 次方：x^(n+1) / x^{n+1} / x^3 / x^<占位符>（占位符用于分数指数等嵌套）
      s = s.replace(/\^\(([^()]+)\)|\^\{([^{}]+)\}|\^(\u0001\d+\u0003|[a-zA-Z0-9])/g,
        (m, p1, p2, p3) => push('<sup class="math-sup">' + (p1 || p2 || p3) + '</sup>'));
      // 4) 加粗、下划线
      s = s.replace(/\*\*([^*\n]+)\*\*/g, (m, t) => push('<b>' + t + '</b>'));
      s = s.replace(/__([^_\n]+)__/g, (m, t) => push('<u>' + t + '</u>'));
      // 5) 下标：x_1 / x_(n+1)（化学式 H_2O、数列 a_1 等）；单下划线，与双下划线标记区分
      s = s.replace(/_\(([^()]+)\)|_([0-9a-zA-Z])/g, (m, p1, p2) => push('<sub class="math-sub">' + (p1 || p2) + '</sub>'));
      // 还原占位符：多轮，处理嵌套
      let prev;
      do { prev = s; s = s.replace(/\u0001(\d+)\u0003/g, (m, i) => tokens[+i]); } while (s !== prev);
      return s;
    }
    return parse(esc(String(text == null ? '' : text)));
  }
  // 题干统一格式化入口：英语默写题走音标逻辑，其余题解析富文本标记
  function fmtQuestion(e, text) {
    return isEnDictError(e) ? enQuestionText(e, richTextHTML(text)) : richTextHTML(text);
  }
  // 朗读按钮：仅「英语单词默写」题、且有英文答案时出现（答案即要朗读的单词）
  function speakBtnHTML(e, cls) {
    if (!isEnDictError(e)) return '';
    const w = String(e.answer || '').trim();
    if (!w) return '';
    return `<button type="button" class="speak-btn${cls ? ' ' + cls : ''}" data-speak="${esc(w)}" title="朗读单词（听音核对拼写）" aria-label="朗读单词">
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>
    </button>`;
  }
  // 题目展示块：文字（字词默写为拼音）在上，图片在下
  function questionBlockHTML(e, isPinyin) {
    const qText = isPinyin ? (e.pinyin || e.text || '') : (e.text || '');
    const imgs = imgList(e);
    let h = '';
    if (qText) {
      const hint = isEnDictError(e) ? '<span class="en-ask">（写出英文单词）</span>' : '';
      h += `<div class="q-line"><div class="detail-q">${fmtQuestion(e, qText)}${hint}</div>${speakBtnHTML(e)}</div>`;
    }
    h += imgs.map(s => `<img class="detail-img zoomable" src="${s}" alt=""/>`).join('');
    return h || '<div class="detail-q">（无内容）</div>';
  }
  function itemHTML(e, withDel, expandable, selectable, selected) {
    const imgs = imgList(e);
    const hasImg = imgs.length > 0;
    const isP = isDictError(e);
    const q = (isP ? (e.pinyin || e.text || '') : (e.text || '')).slice(0, 60);
    return `
      <div class="item${selectable && selected ? ' sel' : ''}" data-id="${e.id}">
        ${withDel ? `<button class="item-star${e.starred ? ' on' : ''}" data-star="${e.id}" title="${e.starred ? '取消重点' : '标为重点'}" aria-label="重点标星">${e.starred ? '★' : '☆'}</button>` : ''}
        ${withDel ? `<button class="item-edit" data-edit="${e.id}" title="编辑 / 删除" aria-label="编辑"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></button>` : ''}
        <div class="item-top">
          ${selectable ? `<input type="checkbox" class="item-check" data-id="${e.id}" ${selected ? 'checked' : ''} aria-label="选择"/>` : ''}
          ${metaTagsHTML(e, { subject: false, mastery: false })}
        </div>
        ${q ? `<div class="q-line"><div class="item-q">${fmtQuestion(e, q)}</div>${speakBtnHTML(e)}</div>` : ''}
        ${hasImg ? imgs.map(s => `<img class="item-img zoomable" src="${s}" alt=""/>`).join('') : ''}
        ${expandable ? `<div class="item-exp" hidden>${errorExpandHTML(e, false)}</div>` : `
        <div class="item-when">录入于 ${fmtDate(e.createdAt)}</div>`}
      </div>`;
  }
  function bindItems() {
    $$('.item').forEach(it => {
      const exp = it.querySelector('.item-exp');
      if (exp) it.addEventListener('click', ev => {
        if (ev.target.closest('.item-edit') || ev.target.closest('.item-star') || ev.target.closest('.speak-btn') || ev.target.closest('.lrs-btn') || ev.target.closest('.lrs-enter') || ev.target.closest('.lrs-cancel')) return;
        exp.hidden = !exp.hidden;
        it.classList.toggle('open', !exp.hidden);
      });
      const edit = it.querySelector('.item-edit');
      if (edit) edit.addEventListener('click', ev => {
        ev.stopPropagation();
        openDetail(edit.dataset.edit);
      });
      // 重点标星：就地切换，不触发卡片展开
      const star = it.querySelector('.item-star');
      if (star) star.addEventListener('click', ev => {
        ev.stopPropagation();
        const id = star.dataset.star;
        const cur = DB.getError(id);
        const on = !(cur && cur.starred);
        DB.setStar(id, on);
        star.textContent = on ? '★' : '☆';
        star.classList.toggle('on', on);
        star.title = on ? '取消重点' : '标为重点';
        toast(on ? '已标为重点 ★' : '已取消重点');
      });
    });
  }

  /* ---------------- 账户登录 ---------------- */
  function injectLoginModal() {
    if (document.getElementById('loginMask')) return;
    const m = document.createElement('div');
    m.id = 'loginMask'; m.className = 'sheet-mask'; m.hidden = true;
    m.innerHTML = '<div class="sheet" id="loginBody"></div>';
    document.body.appendChild(m);
    m.addEventListener('click', e => { if (e.target === m) closeLoginModal(); });
  }
  function loginFormHTML() {
    return `
      <button class="close-x" id="loginClose">✕</button>
      <h3>账户登录</h3>
      <p class="set-tip2">登录后错题按账户隔离保存；开启自动同步的账户会实时备份到云端 Gist。已内置账户 lvcheng / 000000。</p>
      <div class="set-form">
        <label class="set-lbl">账户名</label>
        <input class="set-input" id="loginName" type="text" placeholder="如 lvcheng" autocomplete="username" />
        <label class="set-lbl">密码</label>
        <input class="set-input" id="loginPass" type="password" placeholder="请输入密码" autocomplete="current-password" />
        <div class="set-form-btns">
          <button class="btn small" id="loginBtn">登录</button>
          <button class="btn small ghost" id="regBtn">注册新账户</button>
        </div>
        <p class="cloud-status" id="loginMsg"></p>
        <button class="btn small ghost" id="localBtn" style="width:100%;margin-top:6px">以「本地游客」进入（不同步）</button>
      </div>`;
  }
  function bindLoginForm() {
    const b = document.getElementById('loginBody'); if (!b) return;
    $('#loginClose').addEventListener('click', () => closeLoginModal());
    $('#loginBtn').addEventListener('click', () => {
      const name = $('#loginName').value.trim(), pass = $('#loginPass').value;
      if (!DB.verifyAccount(name, pass)) { $('#loginMsg').textContent = '账户名或密码错误'; return; }
      DB.setCurrentName(name); closeLoginModal(); afterLogin();
    });
    $('#regBtn').addEventListener('click', () => {
      const name = ($('#loginName').value || '').trim();
      const pass = $('#loginPass').value;
      if (!name || !pass) { $('#loginMsg').textContent = '账户名与密码都不能为空'; return; }
      try { DB.registerAccount(name, pass); }
      catch (e) { $('#loginMsg').textContent = e.message; return; }
      DB.setCurrentName(name); closeLoginModal(); toast('账户已创建并登录 ✓'); afterLogin();
    });
    $('#localBtn').addEventListener('click', () => { DB.setCurrentName(null); closeLoginModal(); afterLogin(); });
    $('#loginPass').addEventListener('keydown', e => { if (e.key === 'Enter') $('#loginBtn').click(); });
  }
  function openLoginModal() {
    injectLoginModal();
    document.getElementById('loginBody').innerHTML = loginFormHTML();
    bindLoginForm();
    document.getElementById('loginMask').hidden = false;
  }
  function closeLoginModal() { const m = document.getElementById('loginMask'); if (m) m.hidden = true; }
  // 历史复习记录清洗：同一天多条压成「每日最后一次」。清洗后若开启云同步则上传覆盖云端。
  function runReviewDedupeMigrate(thenUpload) {
    const removed = DB.migrateDedupeReviews();
    if (!removed) return Promise.resolve(false);
    const c = DB.getCloud();
    if (thenUpload && c.autoSync && c.token && c.gistId) {
      return DB.gistUpload().then(() => true).catch(() => false);
    }
    return Promise.resolve(true);
  }
  function afterLogin() {
    DB.seedIfEmpty();
    const a = DB.getCurrentAccount();
    if (a && !DB.getCloud().token) {
      // 首次登录且本机尚无 Token：弹一次性引导（不在设置里，防止误改）
      openCloudGuide();
    } else {
      const c = DB.getCloud();
      if (c.autoSync && c.token && c.gistId) {
        DB.gistDownload()
          .then(() => runReviewDedupeMigrate(true))   // 云端数据落地后清洗，并把结果上传覆盖云端
          .then(removed => { toast(removed ? '已整理历史复习记录（每天仅保留最后一次）并同步 ✓' : '已从云端同步 ✓'); setView(state.view); })
          .catch(e => { toast('云端同步失败：' + e.message); });
      } else {
        runReviewDedupeMigrate(false);               // 未开云同步：仅清洗本地
      }
    }
    setView(state.view); updateRevBadge(); notifyDueReviews();
    // 注意：不再自动清理「无引用」的知识点 —— 新建但尚未挂错题的知识点会被误删。
  }

  // 登录后一次性云端配置引导（lvcheng 仅填 Token；其余账号填 Token + Gist ID）。不在设置内，杜绝误改。
  function openCloudGuide() {
    const a = DB.getCurrentAccount(); if (!a) return;
    const isLv = a.name === 'lvcheng';
    const c = DB.getCloud();
    openSheet(`
      <button class="close-x">✕</button>
      <h3>配置云端同步</h3>
      <p class="set-tip2">${isLv ? 'lvcheng 账户将自动同步到专属云端数据库。只需粘贴一次 Token，之后每次修改自动备份（Token 仅存本机，不公开）。' : '为该账户配置 GitHub Gist 云端同步，Token 仅存本机。'}<br/>同步内容为<b>本账户全部数据</b>：错题记录、复习 / 做题历史、掌握状态、科目与关键词等，换设备登录即自动拉回。</p>
      <div class="set-form">
        <label class="set-lbl">GitHub Token${isLv ? '（lvcheng 专用）' : ''}</label>
        <input class="set-input" id="guideToken" type="password" placeholder="ghp_ 开头" autocomplete="off" />
        <label class="set-lbl">Gist ID${isLv ? '（lvcheng 专用）' : ''}</label>
        <input class="set-input" id="guideGist" type="text" placeholder="gist 地址里的那串 ID" value="${esc(c.gistId || '')}" />
        <label class="set-chk"><input type="checkbox" id="guideAuto" ${c.autoSync ? 'checked' : ''}/> 自动同步（任何修改实时上传）</label>
        <div class="set-form-btns">
          <button class="btn small" id="guideSave">保存并同步</button>
          ${isLv ? '<button class="btn small ghost" id="guideSkip">稍后（暂不备份）</button>' : ''}
        </div>
        <p class="cloud-status" id="guideStatus"></p>
      </div>`);
    const save = async () => {
      const token = $('#guideToken').value.trim();
      if (!token) { $('#guideStatus').textContent = '请输入 Token'; return; }
      const patch = { token };
      patch.gistId = $('#guideGist').value.trim();
      patch.autoSync = $('#guideAuto').checked;
      DB.setCloud(patch);
      const btn = $('#guideSave'); btn.disabled = true;
      try {
        await DB.gistUpload().catch(() => {}); // 合并云端 + 本地后上传（本地优先，避免多设备后写覆盖丢数据）
        closeSheet(); toast('云端已配置并同步 ✓'); setView(state.view);
      } catch (e) { $('#guideStatus').textContent = '同步失败：' + e.message; btn.disabled = false; }
    };
    $('#guideSave').addEventListener('click', save);
    if (isLv) $('#guideSkip').addEventListener('click', () => closeSheet());
  }

  function openSettings() {
    const body = openSheet(`
      <button class="close-x">✕</button>
      <h3>设置</h3>
      <div class="set-group">
        <p class="set-title">账户</p>
        <div id="accountBox"></div>
      </div>
      <div class="set-group">
        <p class="set-title">数据迁移</p>
        <button class="set-row" id="setExport">
          <span class="set-ico">⬇</span><span class="set-label">导出数据</span>
          <span class="set-val">存为 JSON 文件</span>
        </button>
        <button class="set-row" id="setImport">
          <span class="set-ico">⬆</span><span class="set-label">导入数据</span>
          <span class="set-val">从 JSON 恢复</span>
        </button>
        <input type="file" id="importFile" accept="application/json,.json" hidden />
      </div>
      <div class="set-group">
        <p class="set-title">学科管理</p>
        <div id="setSubjList"></div>
        <button class="set-row" id="setSubjAdd">
          <span class="set-ico">＋</span><span class="set-label">新增学科</span>
          <span class="set-val">新建一个错题本</span>
        </button>
      </div>
      <div class="set-group">
        <p class="set-title">基础</p>
        <button class="set-row" id="setDemo">
          <span class="set-ico">🧪</span><span class="set-label">载入演示复习数据</span>
          <span class="set-val">插入若干待复习示例（不影响现有数据）</span>
        </button>
        <button class="set-row danger" id="setClear">
          <span class="set-ico">🗑</span><span class="set-label">一键清空数据</span>
          <span class="set-val">清空全部错题与关键词</span>
        </button>
      </div>
      <div class="set-group">
        <p class="set-title">云端同步说明</p>
        <p class="set-tip">已登录并开启自动同步的账户，所有修改会实时备份到你自己的 GitHub Gist（私密云端）。<b>同步覆盖本账户的全部数据</b>：</p>
        <ul style="margin:6px 0 2px 18px;color:var(--ink-2);font-size:13px;line-height:1.8">
          <li><b>错题记录</b>：题目、正确答案、图片、拼音、所属科目 / 知识点 / 来源</li>
          <li><b>复习情况</b>：每道题的做题对错历史、掌握状态（未掌握 / 已掌握）、下次复习时间</li>
          <li><b>科目、关键词、来源</b>等全部设置项</li>
        </ul>
        <p class="set-tip" style="margin-top:6px">换手机 / 清缓存后，用同一账户登录即可自动拉回全部数据，不会丢失。账户密码与 Token 只存本机，<b>不会</b>上传云端。</p>
      </div>`);

    $('#setExport').addEventListener('click', () => {
      try {
        const data = DB.exportData();
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = '错题本数据_' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast('已导出数据文件 ✓');
      } catch (err) { toast('导出失败'); }
    });
    $('#setImport').addEventListener('click', () => $('#importFile').click());
    $('#importFile').addEventListener('change', e => {
      const file = e.target.files[0]; if (!file) return;
      const r = new FileReader();
      r.onload = ev => {
        try {
          const data = JSON.parse(ev.target.result);
          DB.importData(data);
          closeSheet(); toast('数据已导入 ✓');
          setView(state.view);
        } catch (err) { toast('导入失败：' + (err.message || '文件格式错误')); }
      };
      r.readAsText(file);
      e.target.value = '';
    });
    $('#setClear').addEventListener('click', () => {
      if (confirm('确定清空全部错题、关键词与科目？此操作不可恢复。')) {
        DB.clearAll(); closeSheet(); toast('已清空全部数据'); setView('home');
      }
    });
    $('#setDemo').addEventListener('click', () => {
      const n = DB.seedReviewDemo(true);
      closeSheet();
      toast('已载入 ' + n + ' 道演示错题（含几日前数据），去「复习」看看 ✓');
      setView('review');
    });

    // 云端同步已移至「登录后一次性引导」，设置内不再暴露可改的配置（防止误改）

    function renderAccountBox() {
      const box = document.getElementById('accountBox'); if (!box) return;
      const cur = DB.getCurrentAccount();
      if (cur) {
        const cl = DB.getCloud() || {};
        let syncTxt = '未配置（下次登录会再提示）';
        if (cl.token) {
          syncTxt = cl.autoSync
            ? ('已开启 · 自动备份' + (cl.lastSync ? '（上次 ' + fmtDate(cl.lastSync) + '）' : ''))
            : '已配置 · 未开启自动备份';
        }
        box.innerHTML = `
          <div class="set-row" style="cursor:default">
            <span class="set-ico">👤</span><span class="set-label">当前账户</span><span class="set-val">${esc(cur.name)}</span>
          </div>
          <div class="set-row" id="accSyncRow" style="cursor:pointer" title="点击立即同步一次（配置不可修改）">
            <span class="set-ico">☁</span><span class="set-label">云端同步</span><span class="set-val">${esc(syncTxt)}</span>
          </div>
          <button class="set-row" id="accLogout"><span class="set-ico">⏏</span><span class="set-label">退出登录</span><span class="set-val">切到本地 / 其他账户</span></button>
          <button class="set-row" id="accSwitch"><span class="set-ico">🔁</span><span class="set-label">切换 / 登录其他账户</span><span class="set-val">打开登录窗口</span></button>`;
        $('#accLogout').addEventListener('click', () => { DB.logout(); closeSheet(); openLoginModal(); });
        $('#accSwitch').addEventListener('click', () => { closeSheet(); openLoginModal(); });
        // 点击状态行 = 立即同步一次（只读展示之外不暴露任何可改配置）
        const sr = document.getElementById('accSyncRow');
        if (sr) sr.addEventListener('click', async () => {
          if (await cloudSyncNow()) { toast('已同步 ✓'); renderAccountBox(); }
        });
      } else {
        box.innerHTML = `
          <div class="set-row" style="cursor:default">
            <span class="set-ico">🧭</span><span class="set-label">当前模式</span><span class="set-val">本地游客（不同步）</span>
          </div>
          <button class="set-row" id="accLogin"><span class="set-ico">🔐</span><span class="set-label">登录 / 注册账户</span><span class="set-val">开启按账户隔离与云端同步</span></button>`;
        $('#accLogin').addEventListener('click', () => { closeSheet(); openLoginModal(); });
      }
    }

    // 学科管理：在设置内增 / 删 / 改，笔记本页实时同步
    function renderSetSubjList() {
      const el = document.getElementById('setSubjList'); if (!el) return;
      const subs = DB.getSubjects();
      el.innerHTML = subs.map(s => `
        <div class="set-subj">
          <span class="set-label" style="flex:1">${esc(s)}</span>
          <span class="tag">${DB.getErrors({ subject: s }).length} 道</span>
          <button class="opt" data-edit="${esc(s)}">改</button>
          <button class="opt" data-del="${esc(s)}" style="color:var(--bad)">删</button>
        </div>`).join('');
      el.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => {
        const old = b.dataset.edit, n = prompt('修改为：', old);
        if (n && n.trim()) {
          if (DB.renameSubject(old, n)) { toast('已改名 ✓'); renderSetSubjList(); if (state.view === 'list') renderList(); }
          else toast('改名失败：名称已存在或无效');
        }
      }));
      el.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => {
        const s = b.dataset.del;
        if (DB.getSubjects().length <= 1) { toast('至少保留一个学科'); return; }
        if (confirm(`删除「${s}」？该科错题与关键词会一并清除。`)) {
          DB.deleteSubject(s); renderSetSubjList(); if (state.view === 'list') renderList();
        }
      }));
    }
    $('#setSubjAdd').addEventListener('click', () => {
      const n = prompt('输入新学科名称（如：物理）：'); if (n && n.trim()) {
        if (DB.addSubject(n)) { renderSetSubjList(); if (state.view === 'list') renderList(); }
        else toast('该学科已存在');
      }
    });
    renderSetSubjList();
    renderAccountBox();
  }

  /* ---------------- 错题本（折叠错题本 + 预览/筛选） ---------------- */
  // 全库搜索：匹配 题目 / 答案 / 拼音 / 知识点 / 来源
  function searchMatch(e) {
    const q = (state.search || '').trim().toLowerCase();
    if (!q) return true;
    const hay = [e.text, e.answer, e.pinyin, kwName(e.kpId), kwName(e.srcId), kwName(e.causeId)]
      .filter(Boolean).join(' ').toLowerCase();
    return hay.indexOf(q) !== -1;
  }
  // 列表排序：录入时间（默认，新→旧）/ 错题次数（多→少）/ 下次推送（近→远）/ 重点优先
  function sortErrs(list) {
    const arr = list.slice();
    const t = x => new Date(x.createdAt || 0).getTime() || 0;
    const k = state.sort || 'created';
    if (k === 'wrong') arr.sort((a, b) => wrongCount(b) - wrongCount(a) || t(b) - t(a));
    else if (k === 'due') arr.sort((a, b) => {
      const da = DB.nextDueDate(a), db2 = DB.nextDueDate(b);
      const va = da === Infinity ? Number.MAX_SAFE_INTEGER : da;
      const vb = db2 === Infinity ? Number.MAX_SAFE_INTEGER : db2;
      return va - vb || t(b) - t(a);
    });
    else if (k === 'star') arr.sort((a, b) => (b.starred ? 1 : 0) - (a.starred ? 1 : 0) || t(b) - t(a));
    else arr.sort((a, b) => t(b) - t(a));
    return arr;
  }
  // 按学科排序（学科顺序取设置里的科目顺序；同科内保持原顺序或用 tie 指定）
  function sortBySubject(list, tie) {
    const order = DB.getSubjects();
    const idx = s => { const i = order.indexOf(s); return i < 0 ? 999 : i; };
    return list.slice().sort((a, b) => (idx(a.subject) - idx(b.subject)) || (tie ? tie(a, b) : 0));
  }
  // 知识点 / 来源：按「学科分类顺序」（语文→英语→数学→其他）排序，同科按名称稳定排序
  // 替代原先的「加入时间/插入顺序」，使管理页、筛选、录入等各处展示一致。
  function sortKwBySubject(list) {
    const order = DB.getSubjects();
    const idx = s => { const i = order.indexOf(s); return i < 0 ? 900 : i; };
    return list.slice().sort((a, b) => {
      const d = idx(a.subject) - idx(b.subject);
      if (d) return d;
      return (a.name || '').localeCompare(b.name || '', 'zh-Hans-CN');
    });
  }
  // 某学科在当前「筛选 + 搜索」下的可见错题
  function visibleSubjectErrs(s) {
    return sortErrs(listSubjectErrs(s).filter(searchMatch));
  }
  // 笔记本列表主体（题本卡片）：单独渲染，供搜索时局部刷新，避免重建搜索框打断输入法
  function renderListBooksHTML() {
    const subjects = DB.getSubjects();
    const expanded = state.expanded || {};
    const f = state.filter;
    const mSel = f.mastery || [];
    const hasFilter = !!((f.kpIds || []).length || (f.srcIds || []).length || (f.causeIds || []).length || mSel.length || (f.wrong || []).length
      || (f.due || []).length || f.from || f.to
      || (f.subjects || []).length || (state.search && state.search.trim()));
    const total = (f.subjects && f.subjects.length)
      ? f.subjects.reduce((s, sub) => s + DB.getErrors({ subject: sub }).length, 0)
      : DB.getErrors().length;
    const showSubjects = hasFilter ? subjects.filter(s => visibleSubjectErrs(s).length > 0) : subjects;
    return `
      <p class="list-hint">点开任一错题本可预览内容 · 共 ${total} 道 · 点 ✕ 可删减${hasFilter ? '（已按筛选隐藏无匹配学科）' : ''}</p>
      ${showSubjects.length ? showSubjects.map(s => {
        const errs = visibleSubjectErrs(s);
        const isOpen = !!expanded[s];
        const allSel = errs.length > 0 && errs.every(e => state.selected.has(e.id));
        const showAllErrs = mSel.length === 1 && mSel[0] === 'known';
        const unmastered = showAllErrs ? [] : errs.filter(e => !DB.isMastered(e));
        const mastered = errs.filter(e => DB.isMastered(e));
        const mainErrs = showAllErrs ? errs : unmastered;
        const showMastCard = !showAllErrs && mastered.length > 0;
        let mainInner;
        if (mainErrs.length) mainInner = mainErrs.map(e => itemHTML(e, true, true, state.selectMode, state.selected.has(e.id))).join('');
        else if (mastered.length && !showAllErrs) mainInner = `<div class="book-empty">本本暂无未掌握错题，已掌握题已折叠在下方 ✓</div>`;
        else mainInner = `<div class="book-empty">${hasFilter ? '该本无符合筛选的错题' : '本错题本还是空的，点 ＋ 录入吧'}</div>`;
        return `
        <div class="book">
          <div class="book-head" data-s="${s}">
            ${state.selectMode ? `<input type="checkbox" class="book-check" data-s="${s}" ${allSel ? 'checked' : ''} aria-label="全选本本"/>` : ''}
            ${subjTag(s)}
            <span class="book-cnt">${errs.length} 道</span>
            <span class="book-chev">${isOpen ? '▾' : '▸'}</span>
          </div>
          <div class="book-body" id="book-${s}" ${isOpen ? '' : 'hidden'}>
            ${mainInner}
          </div>
          ${showMastCard ? `
          <div class="mast-card">
            <div class="mast-head" data-ms="${s}">
              <span class="mast-label">已掌握 ${mastered.length} 题</span>
              <span class="mast-chev">${state.mastExpanded[s] ? '▾' : '▸'}</span>
            </div>
            <div class="mast-body" id="mast-${s}" ${state.mastExpanded[s] ? '' : 'hidden'}>
              ${mastered.map(e => itemHTML(e, true, true, state.selectMode, state.selected.has(e.id))).join('')}
            </div>
          </div>` : ''}
        </div>`;
      }).join('') : `<div class="empty">没有符合当前筛选的错题</div>`}`;
  }
  function renderList() {
    const subjects = DB.getSubjects();
    const expanded = state.expanded || {};
    const f = state.filter;
    const mSel = f.mastery || [];
    const hasFilter = !!((f.kpIds || []).length || (f.srcIds || []).length || (f.causeIds || []).length || mSel.length || (f.wrong || []).length
      || (f.due || []).length || f.from || f.to
      || (f.subjects || []).length || (state.search && state.search.trim()));
    const total = (f.subjects && f.subjects.length)
      ? f.subjects.reduce((s, sub) => s + DB.getErrors({ subject: sub }).length, 0)
      : DB.getErrors().length;
    const allOpen = subjects.length > 0 && subjects.every(s => expanded[s]);

    // 筛选 / 搜索模式下，只展示「有符合筛选错题」的学科笔记本，保持界面紧凑
    const showSubjects = hasFilter ? subjects.filter(s => visibleSubjectErrs(s).length > 0) : subjects;

    $('#view').innerHTML = `
      <div class="nb-search">
        <input id="nbSearch" type="search" placeholder="搜索题目 / 答案 / 拼音 / 知识点…" value="${esc(state.search || '')}" />
      </div>
      <div class="nb-tools nb-row1">
        <button class="btn ghost xs" id="openFilter">筛选${filterLabel()}</button>
        <button class="btn ghost xs" id="toggleSelect">${state.selectMode ? '完成' : '勾选'}</button>
        <button class="btn ghost xs" id="selectAll">全选</button>
        <button class="btn ghost xs" id="toggleAll">${allOpen ? '收起' : '展开'}</button>
      </div>
      <div class="nb-sort">
        <span class="sort-lab">排序</span>
        <select id="nbSort" class="sort-select" aria-label="错题排序">
          <option value="created" ${state.sort === 'created' ? 'selected' : ''}>录入时间（新→旧）</option>
          <option value="wrong" ${state.sort === 'wrong' ? 'selected' : ''}>错题次数（多→少）</option>
          <option value="due" ${state.sort === 'due' ? 'selected' : ''}>下次推送（近→远）</option>
          <option value="star" ${state.sort === 'star' ? 'selected' : ''}>重点优先</option>
        </select>
      </div>
      ${state.selectMode ? `
      <p class="nb-selcnt">已选 ${state.selected.size} 道</p>
      <div class="nb-tools nb-act">
        <button class="btn xs" id="repSel">加入重练</button>
        <button class="btn xs" id="expSel">导出PDF</button>
        <button class="btn ghost nb-danger xs" id="delSel">删除选中</button>
      </div>
      <div class="nb-tools nb-act" style="margin-top:8px">
        <button class="btn ghost xs" id="batchEdit">批量改属性</button>
        <button class="btn ghost xs" id="selNone">清空选择</button>
      </div>` : ''}
      <div id="nbBooks">${renderListBooksHTML()}</div>`;

    $('#openFilter').addEventListener('click', () => openFilter());
    // 排序切换：只改展示顺序，不动数据
    $('#nbSort')?.addEventListener('change', e => { state.sort = e.target.value; renderList(); });
    $('#toggleSelect').addEventListener('click', () => {
      state.selectMode = !state.selectMode;
      if (!state.selectMode) state.selected.clear();
      renderList();
    });
    $('#selectAll').addEventListener('click', () => {
      state.selectMode = true;
      const ids = [];
      showSubjects.forEach(s => visibleSubjectErrs(s).forEach(e => ids.push(e.id)));
      state.selected = new Set(ids);
      renderList();
    });
    $('#toggleAll').addEventListener('click', () => {
      const all = subjects.every(s => state.expanded[s]);
      subjects.forEach(s => (state.expanded[s] = !all));
      renderList();
    });
    // 全库搜索：只刷新列表主体，不重建搜索框本身（重建会打断输入法组合，导致输入一个字母出现两个）
    const sb = $('#nbSearch');
    if (sb) sb.addEventListener('input', () => {
      state.search = sb.value;
      const books = $('#nbBooks');
      if (books) { books.innerHTML = renderListBooksHTML(); bindListBooks(); }
    });
    if (state.selectMode) {
      $('#repSel').addEventListener('click', () => {
        const ids = Array.from(state.selected);
        if (!ids.length) { toast('请先勾选要重练的错题'); return; }
        const errs = ids.map(id => DB.getError(id)).filter(Boolean);
        if (!errs.length) { toast('没有可重练的错题'); return; }
        // 选中题加入首页「错题重练」板块（常驻重练清单；不动题库，仅加入重练池）
        // 已到复习日（待复习）的题不重复占用重练栏，直接跳过并提示
        const dueIds = new Set(DB.dueReviews().map(e => e.id));
        const addIds = ids.filter(id => !dueIds.has(id));
        const skipped = ids.length - addIds.length;
        if (addIds.length) addRedo(addIds);
        setView('home');
        if (!addIds.length) toast(`选中的 ${ids.length} 道已在「待复习」里，无需加入重练`);
        else toast(`已加入错题重练 ${addIds.length} 道` + (skipped ? `（另有 ${skipped} 道已在待复习，已跳过）` : '') + ' · 在首页「错题重练」板块集中练习');
      });
      $('#delSel').addEventListener('click', () => {
        const ids = Array.from(state.selected);
        if (!ids.length) { toast('请先勾选要删除的错题'); return; }
        if (!confirm(`确定删除选中的 ${ids.length} 道错题？此操作不可恢复`)) return;
        ids.forEach(id => DB.deleteError(id));
        state.selected.clear();
        renderList();
        toast('已删除 ' + ids.length + ' 道错题');
      });
      $('#expSel').addEventListener('click', () => openExportSelect(Array.from(state.selected)));
      $('#batchEdit')?.addEventListener('click', () => openBatchEdit(Array.from(state.selected)));
      $('#selNone').addEventListener('click', () => { state.selected.clear(); renderList(); });
    }
    bindListBooks();
  }
  // 绑定笔记本列表主体内的交互（整页渲染与搜索局部刷新后都要调用）
  function bindListBooks() {
    $$('.book-head').forEach(h => h.addEventListener('click', () => {
      const s = h.dataset.s; state.expanded[s] = !state.expanded[s];
      const body = document.getElementById('book-' + s);
      if (body) body.hidden = !state.expanded[s];
      const chev = h.querySelector('.book-chev'); if (chev) chev.textContent = state.expanded[s] ? '▾' : '▸';
    }));
    // 「已掌握」折叠卡片：默认收起，点击标题展开/收起
    $$('.mast-head').forEach(h => h.addEventListener('click', () => {
      const s = h.dataset.ms; state.mastExpanded[s] = !state.mastExpanded[s];
      const body = document.getElementById('mast-' + s);
      if (body) body.hidden = !state.mastExpanded[s];
      const chev = h.querySelector('.mast-chev'); if (chev) chev.textContent = state.mastExpanded[s] ? '▾' : '▸';
    }));
    bindItems();
    bindItemChecks();
    bindBookChecks();
    bindLastResultOnce();
  }
  // 勾选模式：卡片复选框切换选中状态
  function bindItemChecks() {
    $$('.item-check').forEach(c => c.addEventListener('click', e => {
      e.stopPropagation();
      const id = c.dataset.id;
      if (c.checked) state.selected.add(id); else state.selected.delete(id);
      c.closest('.item')?.classList.toggle('sel', c.checked);
      const cnt = document.querySelector('.nb-selcnt'); if (cnt) cnt.textContent = '已选 ' + state.selected.size + ' 道';
    }));
  }
  // 勾选模式：每个笔记本前的复选框，一键全选/取消本本错题
  function bindBookChecks() {
    $$('.book-check').forEach(c => {
      const s = c.dataset.s;
      const errs = visibleSubjectErrs(s);
      const sel = errs.filter(e => state.selected.has(e.id)).length;
      c.indeterminate = sel > 0 && sel < errs.length;
      c.addEventListener('click', e => {
        e.stopPropagation();
        if (c.checked) errs.forEach(e => state.selected.add(e.id));
        else errs.forEach(e => state.selected.delete(e.id));
        renderList();
      });
    });
  }
  /* ---------------- 批量改属性 ---------------- */
  // 对勾选的多道错题统一修改：掌握状态 / 学科 / 知识点 / 来源 / 重点标星
  function openBatchEdit(ids) {
    ids = (ids || []).filter(Boolean);
    if (!ids.length) { toast('请先勾选要修改的错题'); return; }
    const subs = DB.getSubjects();
    let masterySel = '', subjSel = '', kpSel = '', srcSel = '', starSel = '';
    const body = openSheet(`
      <button class="close-x">✕</button>
      <h3>批量改属性（${ids.length} 道）</h3>
      <p class="set-tip2">只应用你选中的项；「不改」表示保持原样。改学科会清空原知识点 / 来源（可在下方一并重选）。</p>
      <div class="field"><label>掌握状态</label><div class="kw-box" id="bM">
        <span class="kw active" data-v="">不改</span>
        <span class="kw" data-v="unknown">未掌握</span>
        <span class="kw" data-v="known">已掌握</span>
      </div></div>
      <div class="field"><label>学科</label><div class="kw-box" id="bS">
        <span class="kw active" data-v="">不改</span>
        ${subs.map(s => `<span class="kw" data-v="${esc(s)}">${esc(s)}</span>`).join('')}
      </div></div>
      <div class="field"><label>知识点</label><div class="kw-box" id="bK"></div></div>
      <div class="field"><label>来源</label><div class="kw-box" id="bR"></div></div>
      <div class="field"><label>重点标星</label><div class="kw-box" id="bT">
        <span class="kw active" data-v="">不改</span>
        <span class="kw" data-v="1">标为重点 ★</span>
        <span class="kw" data-v="0">取消重点</span>
      </div></div>
      <button class="btn" id="bApply">应用到 ${ids.length} 道</button>`);

    function bindSingle(boxId, onPick) {
      const box = document.getElementById(boxId);
      box.querySelectorAll('.kw').forEach(w => w.addEventListener('click', () => {
        box.querySelectorAll('.kw').forEach(x => x.classList.remove('active'));
        w.classList.add('active');
        onPick(w.dataset.v || '');
      }));
    }
    function kwListHTML(type, subject) {
      const list = sortKwBySubject(DB.getKeywords(type).filter(k => !subject || k.subject === subject));
      return `<span class="kw active" data-v="">不改</span><span class="kw" data-v="__none">清空</span>`
        + list.map(k => `<span class="kw" data-v="${k.id}">${esc(k.name)}</span>`).join('');
    }
    function renderLists() {
      const bk = document.getElementById('bK'), br = document.getElementById('bR');
      bk.innerHTML = kwListHTML('kp', subjSel);
      br.innerHTML = kwListHTML('src', subjSel);
      bindSingle('bK', v => { kpSel = v; });
      bindSingle('bR', v => { srcSel = v; });
    }
    bindSingle('bM', v => { masterySel = v; });
    bindSingle('bS', v => { subjSel = v; kpSel = ''; srcSel = ''; renderLists(); });
    bindSingle('bT', v => { starSel = v; });
    renderLists();

    $('#bApply').addEventListener('click', () => {
      if (!masterySel && !subjSel && kpSel === '' && srcSel === '' && starSel === '') {
        toast('请至少选择一项要修改的属性'); return;
      }
      const kpObj = (kpSel && kpSel !== '__none') ? DB.getKeywords('kp').find(k => k.id === kpSel) : null;
      const srcObj = (srcSel && srcSel !== '__none') ? DB.getKeywords('src').find(k => k.id === srcSel) : null;
      const stamp = new Date().toISOString();
      let n = 0;
      ids.forEach(id => {
        const e = DB.getError(id); if (!e) return;
        const patch = {};
        const targetSubj = (kpObj && kpObj.subject) || (srcObj && srcObj.subject) || subjSel || '';
        if (masterySel) patch.mastery = masterySel;
        if (targetSubj) patch.subject = targetSubj;
        // 学科变化且未显式重选知识点/来源 → 清空，避免跨科错挂
        if (targetSubj && targetSubj !== e.subject) {
          if (kpSel === '' && !kpObj) patch.kpId = null;
          if (srcSel === '' && !srcObj) patch.srcId = null;
          if (e.causeId) {
            const ck = DB.getKeywords('cause').find(k => k.id === e.causeId);
            if (!ck || ck.subject !== targetSubj) patch.causeId = null;
          }
        }
        if (kpSel === '__none') patch.kpId = null;
        else if (kpObj) patch.kpId = kpSel;
        if (srcSel === '__none') patch.srcId = null;
        else if (srcObj) patch.srcId = srcSel;
        if (starSel === '1') { patch.starred = true; patch.starAt = stamp; }
        else if (starSel === '0') { patch.starred = false; patch.starAt = stamp; }
        if (Object.keys(patch).length) { DB.updateError(id, patch); n++; }
      });
      state.selected.clear();
      closeSheet();
      renderList();
      toast(`已批量修改 ${n} 道 ✓`);
    });
  }
  // 错题次数 = 该错题在复习中被判错的次数（reviews 中 correct 为 false 的条数）
  function wrongCount(e) { return (e.reviews || []).filter(r => !r.correct).length; }
  // 笔记本「已练习次数」筛选分桶（总练习次数 = (e.reviews||[]).length，含答对与答错）
  const BOOK_PRACTICED = [['0', '0 次'], ['1_2', '1–2 次'], ['3_5', '3–5 次'], ['6p', '≥6 次']];
  // 笔记本「最后一次情况」：取最后一次批改结果（按日期最新一条）；无记录=未练习
  const LAST_RESULT = [['bad', '错误'], ['ok', '正确'], ['none', '未练习']];
  function lastReviewResult(e) {
    const rs = e.reviews || [];
    if (!rs.length) return 'none';
    let last = rs[0];
    for (let i = 1; i < rs.length; i++) if (new Date(rs[i].date).getTime() >= new Date(last.date).getTime()) last = rs[i];
    return last.correct === false || last.result === 'bad' ? 'bad' : 'ok';
  }
  // 笔记本筛选默认值（全部不限）
  function emptyBookFilter() { return { subjects: [], kpIds: [], srcIds: [], causeIds: [], mastery: [], wrong: [], practiced: [], lastResult: [], due: [], from: null, to: null }; }
  // 笔记本筛选：同组多选取「或」，组间取「且」
  function matchBookFilter(e) {
    const f = state.filter || {};
    const subs = f.subjects || [], kp = f.kpIds || [], src = f.srcIds || [], cause = f.causeIds || [], ma = f.mastery || [], wr = f.wrong || [], du = f.due || [], lr = f.lastResult || [];
    // 学科：可多选，命中任一即可
    if (subs.length && !subs.includes(e.subject)) return false;
    if (kp.length && !kp.includes(e.kpId)) return false;
    if (src.length && !src.includes(e.srcId)) return false;
    if (cause.length && !cause.includes(e.causeId)) return false;
    if (ma.length && !ma.includes(DB.isMastered(e) ? 'known' : 'unknown')) return false;
    if (wr.length) {
      const w = wrongCount(e);
      const hit = wr.some(k => k === '0' ? w === 0 : k === '1' ? w === 1 : k === '2' ? w === 2 : w >= 3);
      if (!hit) return false;
    }
    // 已练习次数：总复习次数（含答对与答错）
    const pr = f.practiced || [];
    if (pr.length) {
      const n = (e.reviews || []).length;
      const hit = pr.some(k => k === '0' ? n === 0 : k === '1_2' ? (n >= 1 && n <= 2) : k === '3_5' ? (n >= 3 && n <= 5) : n >= 6);
      if (!hit) return false;
    }
    // 最后一次情况：错误 / 正确 / 未练习（命中任一即可）
    if (lr.length && !lr.includes(lastReviewResult(e))) return false;
    // 添加日期：按录入日期（YYYY-MM-DD，含边界）
    if (f.from || f.to) {
      const day = (e.createdAt || '').slice(0, 10);
      if (f.from && day < f.from) return false;
      if (f.to && day > f.to) return false;
    }
    // 到期日期：按下次推送时间划段（今日到期 / N 日内到期（不含今日）/ N 天后 / 已逾期）
    if (du.length) {
      const t = DB.nextDueDate(e), t0 = startOfToday(), DAY = 86400000;
      if (!dueInRanges(t, t0, DAY, du)) return false;
    }
    return true;
  }
  // 多选 chip 交互：点选切换，「不限」清空该组
  function bindChipMulti(box, arr, after) {
    if (!box) return;
    const anyChip = box.querySelector('.kw[data-v=""]');
    box.querySelectorAll('.kw').forEach(w => w.addEventListener('click', () => {
      const v = w.dataset.v;
      if (v === '') {
        arr.length = 0;
        box.querySelectorAll('.kw').forEach(y => y.classList.remove('active'));
        w.classList.add('active');
      } else {
        const i = arr.indexOf(v);
        if (i >= 0) { arr.splice(i, 1); w.classList.remove('active'); }
        else { arr.push(v); w.classList.add('active'); }
        if (anyChip) anyChip.classList.toggle('active', arr.length === 0);
      }
      if (after) after();
    }));
  }
  function filterLabel() {
    const f = state.filter || {};
    let n = 0;
    if ((f.subjects || []).length) n++;
    ['kpIds', 'srcIds', 'causeIds', 'mastery', 'wrong', 'practiced', 'lastResult', 'due'].forEach(k => { if ((f[k] || []).length) n++; });
    if (f.from || f.to) n++;
    return n ? `（${n}）` : '';
  }
  // 取某学科在当前筛选下匹配的错题（笔记本渲染与勾选共用）
  function listSubjectErrs(s) {
    // 学科多选已在 matchBookFilter 内处理（f.subjects）；此处按单科取数即可
    return DB.getErrors({ subject: s }).filter(matchBookFilter);
  }

  /* ---------------- 高频词：按错题中的使用次数排序，取前 N 个 ---------------- */
  // lockSubject 可为单科字符串，或数组（多科取并集）；null/空=不锁定
  function topKeywords(type, lockSubject, currentId, limit) {
    const subs = lockSubject ? (Array.isArray(lockSubject) ? lockSubject : [lockSubject]) : null;
    const cnt = new Map();
    DB.getErrors().forEach(e => {
      const id = type === 'kp' ? e.kpId : e.srcId;
      if (!id) return;
      if (subs && !subs.includes(e.subject)) return;
      cnt.set(id, (cnt.get(id) || 0) + 1);
    });
    const list = DB.getKeywords(type)
      .filter(k => (!subs || subs.includes(k.subject)) && (cnt.get(k.id) || 0) > 0)
      .sort((a, b) => (cnt.get(b.id) || 0) - (cnt.get(a.id) || 0));
    const top = list.slice(0, limit || 6).map(k => ({ id: k.id, name: k.name, subject: k.subject, count: cnt.get(k.id) || 0 }));
    // 当前已选中的词若不在高频内也要保留，避免选中项“消失”
    if (currentId && !top.some(k => k.id === currentId)) {
      const cur = DB.getKeywords(type).find(k => k.id === currentId);
      if (cur) top.push({ id: cur.id, name: cur.name, subject: cur.subject, count: cnt.get(cur.id) || 0 });
    }
    return top;
  }

  /* ---------------- 筛选（可锁定某一错题本） ---------------- */
  function openFilter(lockSubject) {
    const src = state.filter || {};
    const tmp = emptyBookFilter();
    ['subjects', 'kpIds', 'srcIds', 'causeIds', 'mastery', 'wrong', 'practiced', 'lastResult', 'due'].forEach(k => { tmp[k] = [...(src[k] || [])]; });
    tmp.from = src.from || ''; tmp.to = src.to || '';
    let selSubs = lockSubject ? [lockSubject] : (tmp.subjects || []).slice();
    const allErrs = DB.getErrors();
    const cntBySubj = {};
    allErrs.forEach(e => { const s = e.subject || ''; if (s) cntBySubj[s] = (cntBySubj[s] || 0) + 1; });
    const subs = ['全部', ...new Set([...DB.getSubjects(), ...allErrs.map(e => e.subject).filter(Boolean)])];
    const body = openSheet(`
      <button class="close-x">✕</button>
      <h3>${lockSubject ? '筛选「' + lockSubject + '」本内容' : '筛选错题'}</h3>
      <p class="f-hint" style="margin:0 2px 10px">同一组内可多选（满足任一即可），不同组之间同时生效。</p>
      <div class="f-row f-col">
        ${lockSubject ? '' : `<div class="f-group"><label>学科（可多选）</label><div class="kw-box" id="fSubj">
          <span class="kw ${tmp.subjects.length ? '' : 'active'}" data-v="">不限</span>
          ${subs.slice(1).map(s => { const c = getSubjectColor(s); return `<span class="kw kw-sc ${tmp.subjects.includes(s) ? 'active' : ''}" style="${scStyle(c)}" data-v="${esc(s)}"><i class="subj-dot" style="background:${c}"></i>${esc(s)}<span class="cnt">${cntBySubj[s] || 0}</span></span>`; }).join('')}
        </div></div>`}
        <div class="f-group"><label>知识点（可多选）</label><div class="kw-box" id="fKp"></div></div>
        <div class="f-group"><label>来源（可多选）</label><div class="kw-box" id="fSrc"></div></div>
        <div class="f-group"><label>错因（可多选）</label><div class="kw-box" id="fCause"></div></div>
        <div class="f-group"><label>掌握程度（可多选）</label><div class="kw-box" id="fM">
          <span class="kw ${tmp.mastery.length ? '' : 'active'}" data-v="">不限</span>
          ${Object.values(DB.MASTERY).map(m => `<span class="kw ${tmp.mastery.includes(m.key) ? 'active' : ''}" data-v="${m.key}">${m.label}</span>`).join('')}
        </div></div>
        <div class="f-group"><label>错误次数（可多选）</label><div class="kw-box" id="fW">
          <span class="kw ${tmp.wrong.length ? '' : 'active'}" data-v="">不限</span>
          ${[['0', '0 次'], ['1', '1 次'], ['2', '2 次'], ['3p', '≥3 次']].map(o => `<span class="kw ${tmp.wrong.includes(o[0]) ? 'active' : ''}" data-v="${o[0]}">${o[1]}</span>`).join('')}
        </div></div>
        <div class="f-group"><label>已练习次数（可多选）</label><div class="kw-box" id="fP">
          <span class="kw ${tmp.practiced.length ? '' : 'active'}" data-v="">不限</span>
          ${BOOK_PRACTICED.map(o => `<span class="kw ${tmp.practiced.includes(o[0]) ? 'active' : ''}" data-v="${o[0]}">${o[1]}</span>`).join('')}
        </div></div>
        <div class="f-group"><label>最后一次情况（可多选）</label><div class="kw-box" id="fLast">
          <span class="kw ${tmp.lastResult.length ? '' : 'active'}" data-v="">不限</span>
          ${LAST_RESULT.map(o => `<span class="kw ${tmp.lastResult.includes(o[0]) ? 'active' : ''}" data-v="${o[0]}">${o[1]}</span>`).join('')}
        </div></div>
        <div class="f-group"><label>到期日期（可多选，数字可自填）</label><div class="kw-box" id="fD">
          ${dueChipsHTML('fD', tmp.due)}
        </div></div>
        <div class="f-group"><label>添加日期（按录入日期）</label>
          <div class="date-row">
            <input type="date" id="fFrom" class="date-input" value="${esc(tmp.from || '')}" />
            <span class="date-sep">至</span>
            <input type="date" id="fTo" class="date-input" value="${esc(tmp.to || '')}" />
          </div>
        </div>
      </div>
      <div class="btn-row f-actions">
        <button class="btn ghost" id="fReset">重置</button>
        <button class="btn" id="fApply">应用</button>
      </div>`);
    // 知识点 / 来源：跟随所选学科（多科取并集），多选；按学科分组（语文→英语→数学→其他→未分类），组内按频次降序
    const fillKw = (boxId, type, key) => {
      const scope = selSubs.length ? selSubs : null;
      const top = topKeywords(type, scope, null, 9999); // [{id,name,subject,count}] 已按 count 降序
      const box = body.querySelector('#' + boxId);
      const groups = {};
      top.forEach(k => { const g = k.subject || '未分类'; (groups[g] = groups[g] || []).push(k); });
      const order = [...DB.getSubjects(), '未分类'];
      const keys = order.filter(s => groups[s] && groups[s].length)
        .concat(Object.keys(groups).filter(s => order.indexOf(s) < 0));
      let html = `<span class="kw ${tmp[key].length ? '' : 'active'}" data-v="">不限</span>`;
      if (keys.length) {
        html += keys.map(s => `<span class="kw-sep">${esc(s)}</span>` + groups[s].map(k => {
          const c = getSubjectColor(k.subject || (selSubs[0]) || '全部');
          return `<span class="kw kw-sc ${tmp[key].includes(k.id) ? 'active' : ''}" style="${scStyle(c)}" data-v="${k.id}"><i class="subj-dot" style="background:${c}"></i>${esc(k.name)}<span class="cnt">${k.count}</span></span>`;
        }).join('')).join('');
      }
      box.innerHTML = html;
      bindChipMulti(box, tmp[key]);
    };
    fillKw('fKp', 'kp', 'kpIds');
    fillKw('fSrc', 'src', 'srcIds');
    fillKw('fCause', 'cause', 'causeIds');
    bindChipMulti(body.querySelector('#fM'), tmp.mastery);
    bindChipMulti(body.querySelector('#fW'), tmp.wrong);
    bindChipMulti(body.querySelector('#fP'), tmp.practiced);
    bindChipMulti(body.querySelector('#fLast'), tmp.lastResult);
    bindDueFilter(body, 'fD', tmp.due);
    if (!lockSubject) {
      // 学科多选：点选切换，选中后知识点/来源按所选学科取并集
      bindChipMulti(body.querySelector('#fSubj'), tmp.subjects, () => {
        selSubs = tmp.subjects.slice();
        tmp.kpIds = []; tmp.srcIds = []; tmp.causeIds = [];
        fillKw('fKp', 'kp', 'kpIds');
        fillKw('fSrc', 'src', 'srcIds');
        fillKw('fCause', 'cause', 'causeIds');
      });
    }
    $('#fReset').addEventListener('click', () => {
      state.filter = emptyBookFilter();
      if (lockSubject) state.expanded[lockSubject] = true;
      closeSheet(); renderList();
    });
    $('#fApply').addEventListener('click', () => {
      tmp.from = body.querySelector('#fFrom')?.value || null;
      tmp.to = body.querySelector('#fTo')?.value || null;
      state.filter = tmp;
      if (lockSubject) state.expanded[lockSubject] = true;
      closeSheet(); renderList();
    });
  }

  /* ---------------- 相似题查重（保存前提示，避免重复录入） ---------------- */
  function normText(s) {
    return String(s || '').toLowerCase()
      .replace(/[\s\u3000]/g, '')
      .replace(/[，。！？；：、“”‘’（）《》【】「」,.!?;:"'()\[\]<>·…—\-_=+*/\\|~`@#$%^&]/g, '');
  }
  function bigramsOf(s) {
    const set = new Set();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  }
  // 相似度：字符二元组 Dice 系数 + 「一方完整包含另一方」加成
  function similarity(a, b) {
    const A = normText(a), B = normText(b);
    if (!A || !B) return 0;
    if (A === B) return 1;
    let score = 0;
    const ga = bigramsOf(A), gb = bigramsOf(B);
    if (ga.size && gb.size) {
      let inter = 0;
      ga.forEach(g => { if (gb.has(g)) inter++; });
      score = 2 * inter / (ga.size + gb.size);
    }
    const short = A.length <= B.length ? A : B;
    const long = A.length <= B.length ? B : A;
    if (short.length >= 6 && long.indexOf(short) !== -1) score = Math.max(score, 0.88);
    return score;
  }
  // 在同科错题里找相似题（阈値 0.62，最多 3 道）
  function findSimilar(subject, text, excludeId) {
    const nt = normText(text);
    if (!nt || nt.length < 6) return [];
    return DB.getErrors({ subject })
      .filter(e => e.id !== excludeId)
      .map(e => ({ e, score: similarity(text, e.text || e.pinyin || '') }))
      .filter(x => x.score >= 0.62)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
  }

  /* ---------------- 录入错题 ---------------- */
  function openEntry(err) {
    const subjects = DB.getSubjects();
    const isEdit = !!err;
    const editId = err ? err.id : null;
    const dictOf = e => e && e.subject === '语文'
      && DB.isChineseDictKp(DB.getKeywords('kp').find(k => k.id === e.kpId)?.name);
    // 录入 / 编辑两用：文字 + 图片 并存（每道题可填文字、并可从相册添加图片，图片可裁剪）
    const form = {
      subject: err ? err.subject : (subjects.includes('数学') ? '数学' : subjects[0]),
      text: err ? (dictOf(err) ? (err.answer || err.text || '') : (err.text || '')) : '',
      images: err ? imgList(err) : [],
      kpId: err ? (err.kpId || null) : null,
      srcId: err ? (err.srcId || null) : null,
      causeId: err ? (err.causeId || null) : null,
      mastery: err ? (err.mastery || 'unknown') : 'unknown',
      answer: err ? (err.answer || '') : '',
      pinyin: err ? (err.pinyin || '') : '',
    };
    // 录入方式：单题 / 批量（批量仅在新建时出现，编辑始终单题）
    let entryMode = 'single', batchType = 'text';
    const modeSection = isEdit ? '' : `
      <div class="field"><label>录入方式</label>
        <div class="seg" id="entryMode">
          <button class="chip active" data-m="single">单题输入</button>
          <button class="chip" data-m="batch">批量输入</button>
        </div>
      </div>
      <div class="field" id="batchTypeField" style="display:none"><label>批量类型</label>
        <div class="seg" id="entryBatchType">
          <button class="chip active" data-bt="text">文字（分号分隔）</button>
          <button class="chip" data-bt="image">图片（一题一图）</button>
        </div>
      </div>`;

    function kpOptions() {
      const list = sortKwBySubject(DB.getKeywords('kp').filter(k => k.subject === form.subject));
      // 英语科目：若还没有「单词默写」类知识点，给一个一键创建的快捷入口，省得手输名称
      const hasEnDict = form.subject === '英语'
        && DB.getKeywords('kp').some(k => k.subject === '英语' && DB.isEnglishDictKp(k.name));
      const enQuick = (form.subject === '英语' && !hasEnDict)
        ? `<span class="kw kw-add" id="addEnDictKp">＋ 单词默写模式</span>` : '';
      return `<span class="kw ${!form.kpId ? 'active' : ''}" data-kp="">不选</span>
        ${list.map(k => `<span class="kw ${form.kpId === k.id ? 'active' : ''}" data-kp="${k.id}">${k.name}</span>`).join('')}
        ${enQuick}
        <span class="kw kw-add" id="addKp">＋ 新增知识点</span>`;
    }
    function srcOptions() {
      const list = sortKwBySubject(DB.getKeywords('src').filter(k => k.subject === form.subject));
      return `<span class="kw ${!form.srcId ? 'active' : ''}" data-src="">不选</span>
        ${list.map(k => `<span class="kw ${form.srcId === k.id ? 'active' : ''}" data-src="${k.id}">${k.name}</span>`).join('')}
        <span class="kw kw-add" id="addSrc">＋ 新增来源</span>`;
    }
    function causeOptions() {
      const list = sortKwBySubject(DB.getKeywords('cause').filter(k => k.subject === form.subject));
      return `<span class="kw ${!form.causeId ? 'active' : ''}" data-cause="">不选</span>
        ${list.map(k => `<span class="kw ${form.causeId === k.id ? 'active' : ''}" data-cause="${k.id}">${k.name}</span>`).join('')}
        <span class="kw kw-add" id="addCause">＋ 新增错因</span>`;
    }
    function refresh() {
      $('#entryKp').innerHTML = kpOptions();
      $('#entrySrc').innerHTML = srcOptions();
      $('#entryCause').innerHTML = causeOptions();
      bindKw();
      // 语文字词默写 -> 中文转拼音题目，中文作为正确答案，隐藏"正确答案"输入框
      const kp = DB.getKeywords('kp').find(k => k.id === form.kpId);
      const isDict = form.subject === '语文' && kp && DB.isChineseDictKp(kp.name);
      // 英语单词默写 -> 英文单词查中文意思，中文作题目、英文作答案（「看中文写英文」）
      const isEnDict = form.subject === '英语' && kp && DB.isEnglishDictKp(kp.name);
      const inBatch = entryMode === 'batch';
      // 字词标签：单题与批量均展示拼音预览；批量文字下不展示"正确答案"输入框（交批改判）
      $('#pinyinWrap').style.display = (isDict || isEnDict) ? 'block' : 'none';
      $('#entryAnsField').style.display = (inBatch || isEnDict) ? 'none' : 'block';
      if (inBatch && batchType === 'text') {
        $('#entryQLabel').textContent = isEnDict
          ? '批量英文单词（用 ; 或 ；分隔，每个单词自动匹配中文意思）'
          : isDict
            ? '批量字词（用 ; 或 ；分隔，每道自动转拼音题）'
            : '批量文字题目（用英文 ; 或中文 ；分隔不同题目，每道自动成为一道错题）';
      } else {
        $('#entryQLabel').textContent = isEnDict
          ? '英文单词（输入后自动匹配中文意思，生成「看中文写英文」的默写题）'
          : isDict ? '字词内容（输入中文，将自动转为拼音题目）' : '题干 / 错题内容';
      }
      if (isEnDict) {
        $('#pinyinLabel').textContent = '自动匹配的中文意思（作为题目显示，答案为你输入的英文单词）';
        const words = inBatch && batchType === 'text'
          ? (form.text || '').split(/[;；]/).map(s => s.trim()).filter(Boolean)
          : (form.text || '').trim() ? [form.text.trim()] : [];
        if (!words.length) {
          $('#pinyinVal').textContent = '（输入英文单词后，这里会显示自动匹配的中文意思）';
        } else {
          const miss = [];
          const shown = words.map(w => {
            const m = DB.lookupEn(w);
            if (!m) { miss.push(w); return `<span class="en-miss">${esc(w)} → 未收录</span>`; }
            return `<span class="en-hit">${esc(w)} → ${esc(m)}</span>`;
          });
          $('#pinyinVal').innerHTML = shown.join(' ｜ ')
            + (miss.length ? `<div class="en-miss-tip">有 ${miss.length} 个单词词库未收录，保存时会作为普通题（题目为英文单词），可在保存后手动补充中文意思。</div>` : '');
        }
      } else if (isDict) {
        $('#pinyinLabel').textContent = '题目将自动转为拼音（复习时显示拼音，中文作正确答案不展示）';
        if (inBatch && batchType === 'text') {
          // 批量文字：逐段预览拼音
          const segs = (form.text || '').split(/[;；]/).map(s => s.trim()).filter(Boolean);
          $('#pinyinVal').textContent = segs.length
            ? segs.map(s => DB.toPinyin(s) || s).join(' ｜ ') : '（输入后将自动显示拼音）';
        } else {
          const py = DB.toPinyin(form.text);
          if (py) { form.pinyin = py; $('#pinyinVal').textContent = py; }
        }
      } else {
        form.pinyin = '';
      }
      // 富文本标记说明与预览：仅普通题显示（默写题已有拼音/音标预览，避免重复）
      const showFmt = !(isDict || isEnDict);
      const tipEl = $('#entryFmtTip'), prevEl = $('#entryFmtPreview');
      const commonEl = $('#entrySymCommon'), subjEl = $('#entrySymBar');
      if (tipEl) tipEl.style.display = showFmt ? '' : 'none';
      if (commonEl) commonEl.style.display = showFmt ? '' : 'none';
      // 学科专属符号栏：按当前科目渲染
      if (subjEl) {
        const list = SYM_BY_SUBJECT[form.subject] || [];
        subjEl.innerHTML = list.length
          ? `<span class="sym-label">${esc(form.subject)}符号</span>` + list.map(symBtnHTML).join('')
          : '';
        subjEl.style.display = (showFmt && list.length) ? '' : 'none';
      }
      if (prevEl) {
        prevEl.style.display = showFmt ? '' : 'none';
        if (showFmt) prevEl.innerHTML = form.text
          ? richTextHTML(form.text) : '<span class="fmt-empty">预览（输入题干后显示）</span>';
      }
    }
    function bindKw() {
      $$('#entryKp .kw[data-kp]').forEach(x => x.addEventListener('click', () => { form.kpId = x.dataset.kp || null; refresh(); }));
      $$('#entrySrc .kw[data-src]').forEach(x => x.addEventListener('click', () => { form.srcId = x.dataset.src || null; refresh(); }));
      $$('#entryCause .kw[data-cause]').forEach(x => x.addEventListener('click', () => { form.causeId = x.dataset.cause || null; refresh(); }));
      $('#addKp')?.addEventListener('click', () => {
        const n = prompt('输入新知识点名称：'); if (n && n.trim()) { const k = DB.addKeyword('kp', n, form.subject); form.kpId = k.id; refresh(); }
      });
      // 一键创建「单词默写」知识点并选中，随即进入英语单词默写模式
      $('#addEnDictKp')?.addEventListener('click', () => {
        const k = DB.addKeyword('kp', '单词默写', form.subject);
        form.kpId = k.id; refresh();
        toast('已启用「单词默写」：输入英文单词会自动匹配中文意思 ✓');
      });
      $('#addSrc')?.addEventListener('click', () => {
        const n = prompt('输入新来源名称（如：单元测试/作业）：'); if (n && n.trim()) { const k = DB.addKeyword('src', n, form.subject); form.srcId = k.id; refresh(); }
      });
      $('#addCause')?.addEventListener('click', () => {
        const n = prompt('输入新错因名称（如：概念不清/计算失误/审题错误）：'); if (n && n.trim()) { const k = DB.addKeyword('cause', n, form.subject); form.causeId = k.id; refresh(); }
      });
    }
    // 根据录入方式 / 批量类型显隐字段并设置提示
    function applyMode() {
      if (!document.getElementById('entryMode')) return; // 编辑模式无切换
      const isBatch = entryMode === 'batch';
      $('#batchTypeField').style.display = isBatch ? 'block' : 'none';
      $('#imgField').style.display = (!isBatch || batchType === 'image') ? 'block' : 'none';
      $('#entryQField').style.display = (!isBatch || batchType === 'text') ? 'block' : 'none';
      $('#entryText').placeholder = (isBatch && batchType === 'text')
        ? '例如：3+5=?; 小明有2个苹果又买3个共几个？; 求x的值' : '输入或粘贴题目内容…';
      refresh();
    }

    const body = openSheet(`
      <button class="close-x">✕</button>
      <h3>${isEdit ? '编辑错题' : '录入错题'}</h3>
      <div class="field"><label>科目（自动归入该科错题本）</label>
        <div class="seg" id="entrySubj">
          ${subjects.map(s => `<button class="chip ${s === form.subject ? 'active' : ''}" data-s="${s}">${s}</button>`).join('')}
        </div>
      </div>
      ${modeSection}
      <div class="field" id="entryQField">
        <label id="entryQLabel">题干 / 错题内容</label>
        <div class="fmt-tip" id="entryFmtTip">写法：<b>**文字**</b> 加粗，<u>__文字__</u> 下划线；<b>x^3</b> 次方、<b>x_1</b> 下标；<b>√(x+1)</b> 根式、<b>(1/2)</b> 分数。例：**求** x^2 + √(a+1) 的值</div>
        <div class="sym-bar sym-common" id="entrySymCommon">
          ${SYM_COMMON.map(symBtnHTML).join('')}
        </div>
        <textarea class="textarea" id="entryText" placeholder="输入或粘贴题目内容…">${form.text}</textarea>
        <div class="sym-bar sym-subject" id="entrySymBar"></div>
        <div class="fmt-preview" id="entryFmtPreview"></div>
      </div>
      <div class="field" id="imgField"><label>图片（可一次添加多张，从相册选择，可裁剪 / 删除）</label>
        <button class="btn ghost" id="imgDrop" style="width:100%">🖼 从相册添加图片（可多选）</button>
        <input type="file" id="imgInput" accept="image/*" multiple hidden />
        <div id="imgPreview"></div>
      </div>
      <div class="field" id="pinyinWrap" style="display:none">
        <label id="pinyinLabel">题目将自动转为拼音（复习时显示拼音，中文作正确答案不展示）</label>
        <div class="pinyin-line" id="pinyinVal">${form.pinyin}</div>
      </div>
      <div class="field"><label>知识点</label><div class="kw-box" id="entryKp">${kpOptions()}</div>
        <button class="btn ghost sm" id="renameKp" style="margin-top:8px">✎ 重命名所选知识点</button></div>
      <div class="field"><label>来源</label><div class="kw-box" id="entrySrc">${srcOptions()}</div>
        <button class="btn ghost sm" id="renameSrc" style="margin-top:8px">✎ 重命名所选来源</button></div>
      <div class="field"><label>错因分类</label><div class="kw-box" id="entryCause">${causeOptions()}</div>
        <button class="btn ghost sm" id="renameCause" style="margin-top:8px">✎ 重命名所选错因</button></div>
      <div class="field" id="entryAnsField">
        <label>正确答案</label>
        <textarea class="textarea" id="entryAnswer" placeholder="填写正确答案与解析…">${form.answer}</textarea>
      </div>
      <button class="btn" id="saveErr">${isEdit ? '保存修改' : '保存错题'}</button>`);

    bindKw();

    // 科目切换：重置该科专属的知识点/来源
    $$('#entrySubj .chip').forEach(c => c.addEventListener('click', () => {
      form.subject = c.dataset.s;
      $$('#entrySubj .chip').forEach(x => x.classList.toggle('active', x === c));
      form.kpId = null; form.srcId = null; form.causeId = null;
      refresh();
    }));
    // 录入方式 / 批量类型切换
    $$('#entryMode .chip').forEach(c => c.addEventListener('click', () => {
      entryMode = c.dataset.m;
      $$('#entryMode .chip').forEach(x => x.classList.toggle('active', x === c));
      applyMode();
    }));
    $$('#entryBatchType .chip').forEach(c => c.addEventListener('click', () => {
      batchType = c.dataset.bt;
      $$('#entryBatchType .chip').forEach(x => x.classList.toggle('active', x === c));
      applyMode();
    }));
    $('#entryText').addEventListener('input', e => { form.text = e.target.value; refresh(); });
    // 符号快捷栏：全局单例监听，只绑定一次
    bindSymClickOnce();
    $('#entryAnswer').addEventListener('input', e => (form.answer = e.target.value));
    // 重命名知识点/来源：按 id 关联，所有使用它的错题会同步更新
    $('#renameKp').addEventListener('click', () => {
      if (!form.kpId) { toast('请先选择一个知识点再重命名'); return; }
      const cur = DB.getKeywords('kp').find(k => k.id === form.kpId);
      const n = prompt('重命名知识点（将同步更新所有使用它的错题）：', cur ? cur.name : '');
      if (n && n.trim() && n.trim() !== (cur && cur.name)) {
        DB.updateKeyword(form.kpId, n.trim()); refresh(); toast('已重命名，相关错题同步更新 ✓');
      }
    });
    $('#renameSrc').addEventListener('click', () => {
      if (!form.srcId) { toast('请先选择一个来源再重命名'); return; }
      const cur = DB.getKeywords('src').find(k => k.id === form.srcId);
      const n = prompt('重命名来源（将同步更新所有使用它的错题）：', cur ? cur.name : '');
      if (n && n.trim() && n.trim() !== (cur && cur.name)) {
        DB.updateKeyword(form.srcId, n.trim()); refresh(); toast('已重命名，相关错题同步更新 ✓');
      }
    });
    $('#renameCause')?.addEventListener('click', () => {
      if (!form.causeId) { toast('请先选择一个错因再重命名'); return; }
      const cur = DB.getKeywords('cause').find(k => k.id === form.causeId);
      const n = prompt('重命名错因（将同步更新所有使用它的错题）：', cur ? cur.name : '');
      if (n && n.trim() && n.trim() !== (cur && cur.name)) {
        DB.updateKeyword(form.causeId, n.trim()); refresh(); toast('已重命名，相关错题同步更新 ✓');
      }
    });
    // 渲染图片预览 + 裁剪按钮（图片可矩形裁剪，不做识别）
    function renderImgPreview() {
      const wrap = $('#imgPreview');
      if (!form.images.length) { wrap.innerHTML = ''; return; }
      wrap.innerHTML = form.images.map((src, i) => `
        <div class="img-prev"><img src="${src}" />
          <div class="img-tools">
            <button class="crop-btn" data-i="${i}">✂ 裁剪</button>
            <button class="crop-btn del" data-del="${i}">🗑 删除</button>
          </div>
        </div>`).join('');
      wrap.querySelectorAll('.crop-btn[data-i]').forEach(b => b.addEventListener('click', () => {
        const i = +b.dataset.i;
        openCropper(form.images[i], cropped => {
          form.images[i] = cropped; renderImgPreview(); refresh(); toast('已裁剪 ✓');
        });
      }));
      wrap.querySelectorAll('.crop-btn.del').forEach(b => b.addEventListener('click', () => {
        const i = +b.dataset.del; form.images.splice(i, 1); renderImgPreview(); refresh();
      }));
    }
    // 从相册添加图片
    $('#imgDrop').addEventListener('click', () => $('#imgInput').click());
    $('#imgInput').addEventListener('change', e => {
      const files = Array.from(e.target.files || []); if (!files.length) return;
      let done = 0;
      const finish = src => {
        form.images.push(src);
        if (++done === files.length) { renderImgPreview(); refresh(); }
      };
      files.forEach(file => {
        compressImage(file)
          .then(finish)
          .catch(() => {
            // 压缩失败兜底：原样读取，避免无法添加图片
            const r = new FileReader();
            r.onload = ev => finish(ev.target.result);
            r.onerror = () => finish('');   // 极端失败也不阻塞计数
            r.readAsDataURL(file);
          });
      });
      e.target.value = '';
    });
    // 保存：文字 + 图片 并存；字词默写则将中文转为拼音题目、中文存为正确答案
    $('#saveErr').addEventListener('click', () => {
      // 批量输入：文字按分号拆分 / 图片一题一图，各成独立错题
      if (entryMode === 'batch') {
        if (batchType === 'text') {
          const segs = (form.text || '').split(/[;；]/).map(s => s.trim()).filter(Boolean);
          if (!segs.length) { toast('请用 ; 或 ； 分隔，至少输入一道题目'); return; }
          const isDict = form.subject === '语文'
            && DB.isChineseDictKp(DB.getKeywords('kp').find(k => k.id === form.kpId)?.name);
          const isEnDict = form.subject === '英语'
            && DB.isEnglishDictKp(DB.getKeywords('kp').find(k => k.id === form.kpId)?.name);
          let enMissed = 0;
          segs.forEach(seg => {
            if (isEnDict) {
              // 英语单词：中文意思作题目、英文单词作答案；未收录则原文作题目（普通题）
              const mean = DB.lookupEn(seg);
              if (!mean) enMissed++;
              DB.addError({
                subject: form.subject, mode: 'text', text: mean || seg, image: null, images: [],
                kpId: form.kpId, srcId: form.srcId, causeId: form.causeId, mastery: form.mastery,
                answer: mean ? seg : '', pinyin: ''
              });
            } else if (isDict) {
              const py = DB.toPinyin(seg);
              DB.addError({
                subject: form.subject, mode: 'text', text: py || seg, image: null, images: [],
                kpId: form.kpId, srcId: form.srcId, causeId: form.causeId, mastery: form.mastery, answer: seg, pinyin: py
              });
            } else {
              DB.addError({
                subject: form.subject, mode: 'text', text: seg, image: null, images: [],
                kpId: form.kpId, srcId: form.srcId, causeId: form.causeId, mastery: form.mastery, answer: '', pinyin: ''
              });
            }
          });
          toast('已批量保存 ' + segs.length + ' 道文字题 ✓' + (enMissed ? `（其中 ${enMissed} 个单词未收录中文意思，已按普通题保存）` : ''));
        } else {
          if (!form.images.length) { toast('请至少添加一张图片'); return; }
          form.images.forEach(img => DB.addError({
            subject: form.subject, mode: 'image', text: '', image: img, images: [img],
            kpId: form.kpId, srcId: form.srcId, causeId: form.causeId, mastery: form.mastery, answer: '', pinyin: ''
          }));
          toast('已批量保存 ' + form.images.length + ' 道图片题 ✓');
        }
        closeSheet(); state.expanded[form.subject] = true; setView('list');
        return;
      }
      const hasText = !!form.text.trim();
      const hasImg = form.images.length > 0;
      if (!hasText && !hasImg) { toast('请填写文字或从相册添加图片'); return; }
      const isDict = form.subject === '语文'
        && DB.isChineseDictKp(DB.getKeywords('kp').find(k => k.id === form.kpId)?.name);
      const isEnDict = form.subject === '英语'
        && DB.isEnglishDictKp(DB.getKeywords('kp').find(k => k.id === form.kpId)?.name);
      const mode = (hasText && hasImg) ? 'mixed' : hasImg ? 'image' : 'text';
      let payload = {
        subject: form.subject, mode,
        text: form.text, image: form.images[0] || null, images: form.images,
        kpId: form.kpId, srcId: form.srcId, causeId: form.causeId, mastery: form.mastery, answer: form.answer,
        pinyin: '',
      };
      if (isEnDict && hasText) {
        const word = form.text.trim();
        const mean = DB.lookupEn(word);
        // 中文意思作题目、英文单词作答案；未收录则原文作题目、答案留空（保存后可手动补）
        payload.text = mean || word;
        payload.answer = mean ? word : (form.answer || '');
        payload.pinyin = '';
      } else if (isDict) {
        const py = DB.toPinyin(form.text);
        payload.text = py || form.text;     // 题目显示为拼音
        payload.answer = form.text;        // 中文作为正确答案（不展示）
        payload.pinyin = py;
      }
      // 新建时先查重：同科已有高度相似的题，弹提示让用户决定是否仍要添加
      if (!isEdit) {
        const cmp = payload.text || payload.pinyin || '';
        const sims = findSimilar(form.subject, cmp, null);
        if (sims.length) {
          const top = sims[0];
          const q = (top.e.text || top.e.pinyin || '').replace(/\s+/g, ' ').slice(0, 50);
          const pct = Math.round(top.score * 100);
          const more = sims.length > 1 ? `\n（另有 ${sims.length - 1} 道相似题）` : '';
          const go = confirm(`发现相似题（相似度约 ${pct}%）：\n「${q}」${more}\n\n仍要继续添加吗？\n点「取消」可返回检查，避免重复录入。`);
          if (!go) { toast('已暂停保存，请先核对是否重复'); return; }
        }
      }
      if (isEdit) {
        DB.updateError(editId, payload);
        toast('已保存修改 ✓'); closeSheet();
        if (state.view === 'list') renderList();
        else if (state.view === 'review') renderReview();
        else renderHome();
      } else {
        DB.addError(payload);
        toast('已保存到「' + form.subject + '」错题本 ✓'); closeSheet();
        state.expanded[form.subject] = true;    // 自动展开该错题本
        setView('list');
      }
    });
    refresh();
    applyMode();
    renderImgPreview();
  }

  /* ---------------- 错题详情 ---------------- */
  function openDetail(id) {
    const e = DB.getError(id); if (!e) return;
    const isPinyin = isDictError(e);
    const body = openSheet(`
      <div class="detail-head">
        <h3>错题详情</h3>
        <div class="detail-head-actions">
          <button class="icon-btn-sm star${e.starred ? ' on' : ''}" id="starErr" title="${e.starred ? '取消重点' : '标为重点'}" aria-label="重点标星">${e.starred ? '★' : '☆'}</button>
          <button class="icon-btn-sm" id="editErr" title="编辑" aria-label="编辑">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
          </button>
          <button class="icon-btn-sm danger" id="delErr" title="删除" aria-label="删除">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>
          </button>
          <button class="close-x" title="关闭" aria-label="关闭">✕</button>
        </div>
      </div>
      <div class="item-meta">${metaTagsHTML(e)}</div>
      ${questionBlockHTML(e, isPinyin)}
      <div class="item-when" style="margin-top:8px">收录于 ${fmtDate(e.createdAt)}</div>
      ${(e.answer && String(e.answer).trim()) ? `<div class="detail-ans">
        <button class="btn-show-ans" id="showAnsBtn" type="button">先自测 · 显示答案</button>
        <div class="detail-ans-body" id="ansBody" hidden><span class="ga-k">答案：</span>${esc(e.answer)}</div>
      </div>` : ''}
      <div class="detail-when">${nextPushText(e)}</div>
      <div id="detailReview">${reviewDetailHTML(e)}</div>
      <div class="detail-actions">
        <button class="act" id="redoEarly">提前重练</button>
        <button class="act" id="practiceOnce">加练一次</button>
        <button class="act ${DB.isMastered(e) ? 'act-on' : ''}" id="markMastered">${DB.isMastered(e) ? '取消已掌握' : '标记已掌握'}</button>
      </div>`);
    $('#delErr').addEventListener('click', () => {
      if (confirm('确定删除这道错题？')) { DB.deleteError(id); closeSheet(); toast('已删除'); setView(state.view); }
    });
    $('#editErr').addEventListener('click', () => { closeSheet(); openEntry(e); });
    // 重点标星：就地切换
    $('#starErr')?.addEventListener('click', () => {
      const on = !DB.getError(id).starred;
      DB.setStar(id, on);
      const btn = $('#starErr');
      btn.textContent = on ? '★' : '☆';
      btn.classList.toggle('on', on);
      btn.title = on ? '取消重点' : '标为重点';
      toast(on ? '已标为重点 ★' : '已取消重点');
    });
    // 详情页答案默认遮住，先自测再显示
    $('#showAnsBtn')?.addEventListener('click', () => {
      const b = $('#ansBody'); if (b) b.hidden = false;
      $('#showAnsBtn').style.display = 'none';
    });
    // 提前重练：在更早的日期做一次练习，仅把这次推送提前，其余节点推送日期不变（排期锚点不变）
    $('#redoEarly')?.addEventListener('click', () => {
      closeSheet();
      renderGrade([e], () => openDetail(id), {});
    });
    // 加练一次：按题型在 +30(记忆型)/+60(稳定型) 天后额外推送一次，独立于正常周期
    $('#practiceOnce')?.addEventListener('click', () => {
      const days = DB.practiceOnceDays(e);
      DB.addPracticeOnce(e.id, days);
      closeSheet();
      toast(`已安排加练：${DB.getRType(e) === 'drill' ? '记忆型 +30 天' : '稳定型 +60 天'}后推送一次`);
      setView(state.view);
    });
    // 提前标识已掌握（停止推送）/ 取消已掌握（恢复未掌握）
    $('#markMastered')?.addEventListener('click', () => {
      const on = !DB.isMastered(DB.getError(e.id));
      DB.setMasteredFlag(e.id, on);
      closeSheet();
      toast(on ? '已标记「已掌握」，不再推送' : '已恢复为「未掌握」，将按周期继续推送');
      setView(state.view);
    });
  }
  // 待复习推送标签：应复习日期 / 逾期天数
  function dueLabel(e) {
    const due = DB.nextDueDate(e);
    const diff = Date.now() - due;
    if (diff <= 0) return '应于 ' + fmtDue(due) + ' 复习';
    const days = Math.floor(diff / 86400000);
    return '已逾期 ' + (days < 1 ? '今天' : days + ' 天') + ' · 建议尽快复习';
  }

  /* ---------------- 复习（间隔推送） ---------------- */
  // 复习页的完整题集 = 到期应复习 + 本次「练习选中」被推送到复习页的题（去重）
  function reviewList() {
    const due = DB.dueReviews();
    const ids = new Set(due.map(e => e.id));
    const extra = getPractice()
      .map(id => DB.getError(id))
      .filter(e => e && !ids.has(e.id));
    return due.concat(extra);
  }

  // 复习页 = 唯一练习中心：待复习（自然到期 + 加练）与错题重练合并成一套队列
  function renderReview() {
    // 复习栏固定三个板块：全部（待复习+重练）/ 待复习 / 重练
    const TABS = ['all', 'due', 'redo'];
    let tab = state.revTab || 'due';
    if (!TABS.includes(tab)) { tab = 'due'; state.revTab = tab; }
    const sm = sourceMap();
    const fOn = revFilterActive() > 0;
    // 复习默认按学科排序（同科内按下次推送时间近→远）
    const list = sortBySubject(revListFor(tab).filter(matchRevFilter),
      (a, b) => DB.nextDueDate(a) - DB.nextDueDate(b));
    // 计数跟随筛选：避免「只显示 2 道，标签却写 5」
    const dueN = DB.dueReviews().filter(matchRevFilter).length;
    const redoN = redoDueList().filter(matchRevFilter).length;
    const allN = new Set(DB.dueReviews().filter(matchRevFilter).map(e => e.id)
      .concat(redoDueList().filter(matchRevFilter).map(e => e.id))).size;
    const mastered = DB.getErrors().filter(e => DB.isMastered(e));
    const emptyText = fOn
      ? '当前筛选下没有题，试试放宽条件或点「清除」。'
      : (tab === 'redo'
        ? '还没有重练题。去「笔记本」勾选错题点「加入重练」，就会出现在这里。已到复习日的题会自动转到「待复习」。'
        : (tab === 'all' ? '暂时没有需要练习的题，继续保持！' : '今天没有到期要复习的错题，继续保持！'));
    const fChips = revFilterChips();
    const cards = list.map(e => {
      const o = sm.get(e.id) || {};
      const when = o.due ? dueLabel(e) : (o.redo ? '手动加入重练 · 集中练习' : '★ 重点 · 未到期，可提前练');
      return `
        <div class="rev-item">
          <div class="rev-due${o.due ? '' : ' is-redo'}">${when}</div>
          <div class="rev-card">
            <div class="item-top">
              ${srcTagsHTML(e, sm, tab !== 'all')}${metaTagsHTML(e, { mastery: false })}
              <div class="item-acts">
                ${o.redo ? `<button class="redo-out" data-del-redo="${e.id}" title="移出重练（不删题库）" aria-label="移出重练">移出</button>` : ''}
                <button class="item-edit" data-edit="${e.id}" title="编辑 / 删除" aria-label="编辑">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
                </button>
              </div>
            </div>
            ${reviewExpandHTML(e)}
          </div>
        </div>`;
    }).join('');

    $('#view').innerHTML = `
      <div class="rev-toolbar">
        <div class="rev-count">待复习 <b>${dueN}</b> · 重练 <b>${redoN}</b></div>
        <div class="rev-actions">
          <button class="btn small ghost" id="revFilterBtn">筛选${fOn ? '·' + revFilterActive() : ''}</button>
          <button class="btn small ghost" id="selfTestBtn">${state.selfTest ? '自测：开' : '自测：关'}</button>
          <button class="btn small ghost" id="revExportBtn"${list.length ? '' : ' disabled'}>导出PDF</button>
          <button class="btn small" id="toGrade"${list.length ? '' : ' disabled'}>批改</button>
        </div>
      </div>
      ${fOn ? `<div class="rev-fchips">
        ${fChips.map(c => `<span class="tag">${esc(c)}</span>`).join('')}
        <button class="f-clear" id="revFClear">清除筛选 ✕</button>
      </div>` : ''}
      <div class="seg-tabs" id="revTabs">
        <button data-tab="all" class="${tab === 'all' ? 'on' : ''}">全部<i>${allN}</i></button>
        <button data-tab="due" class="${tab === 'due' ? 'on' : ''}">待复习<i>${dueN}</i></button>
        <button data-tab="redo" class="${tab === 'redo' ? 'on' : ''}">重练<i>${redoN}</i></button>
      </div>
      <p class="rev-tip">${tab === 'redo'
        ? '重练题来自你手动勾选：批改后无论对错都会进入下一轮推送，并自动移出重练清单。'
        : (state.selfTest
          ? '自测模式已开启：答案默认遮住，先自己回想，点每题的「显示答案」逐个核对，再进批改记录对错。'
          : '自测模式已关闭：不显示答案，先独立完成；需要核对时点「自测」开启，再逐题展开答案。')}</p>
      ${list.length
        ? `<div id="revList">${cards}</div>`
        : `<div class="empty"><span class="em-ico">🌱</span>${emptyText}</div>`}
      <details class="plan-details">
        <summary>复习推送计划 · 点开看规则</summary>
        <p><b>记忆型</b>（如字词、单词）：按 +3 / +20 / +40 / +80 / +160 天推送，共 5 次全对即掌握；<b>稳定型</b>（如概念、公式）：按 +3 / +60 / +150 天推送，共 3 次全对即掌握。<b>来源为「校内错题」的错题</b>：按 +60 / +120 天推送（共 2 次全对即掌握），覆盖上述题型设定。中途答错则周期从头开始（+3 天重试），直到走完一个完整周期且全对。已掌握不再自动推送；在详情页可对单题「加练一次」（记忆型 +30 天 / 稳定型 +60 天额外推一次）或「标记已掌握」提前停推，也可「提前重练」提前练习。</p>
      </details>
      ${mastered.length ? `<details class="plan-details">
        <summary>已掌握 ${mastered.length} 道（已停止推送）</summary>
        <div class="mastered-list">
          ${mastered.slice(0, 8).map(e => { const c = getSubjectColor(e.subject); return `<span class="tag kw-tag" style="${scStyle(c)}"><i class="subj-dot" style="background:${c}"></i>${esc(e.subject)} · ${esc(kwName(e.kpId)) || '错题'}</span>`; }).join('')}
          ${mastered.length > 8 ? `<span class="tag">等 ${mastered.length} 道</span>` : ''}
        </div>
      </details>` : ''}
    `;
    $$('#revList .item-edit').forEach(b => b.addEventListener('click', ev => {
      ev.stopPropagation(); openDetail(b.dataset.edit);
    }));
    // 移出重练（只动重练清单，不动题库与学习记录）
    $$('#revList .redo-out').forEach(b => b.addEventListener('click', ev => {
      ev.stopPropagation();
      delRedo(b.dataset.delRedo);
      toast('已移出重练清单（题库与学习记录不变）');
      renderReview();
    }));
    // 切换 待复习 / 重练 / 逾期 / 重点 / 全部
    $$('#revTabs button').forEach(b => b.addEventListener('click', () => {
      state.revTab = b.dataset.tab;
      renderReview();
    }));
    // 移动端：选中页签自动横向居中，避免被挤出屏外
    const onTab = $('#revTabs button.on');
    if (onTab && onTab.scrollIntoView) {
      onTab.scrollIntoView({ inline: 'center', block: 'nearest' });
    }
    // 筛选：科目 / 知识点 / 添加日期 / 到期日期
    $('#revFilterBtn')?.addEventListener('click', openRevFilter);
    $('#revFClear')?.addEventListener('click', () => {
      state.revFilter = emptyRevFilter();
      renderReview();
      toast('已清除复习筛选');
    });
    // 自测模式开关：控制答案是否默认遮住
    $('#selfTestBtn')?.addEventListener('click', () => { state.selfTest = !state.selfTest; renderReview(); });
    // 单题「显示答案」：只展开当前题
    $$('#revList [data-ans-btn]').forEach(b => b.addEventListener('click', ev => {
      ev.stopPropagation();
      const body = document.querySelector('[data-ans-body="' + b.dataset.ansBtn + '"]');
      if (body) body.hidden = false;
      b.style.display = 'none';
    }));
    $('#toGrade')?.addEventListener('click', () => renderGrade(list, renderReview));
    // 导出 PDF：按当前页签 + 当前筛选导出（看到什么就导出什么）
    $('#revExportBtn')?.addEventListener('click', () => {
      if (!list.length) { toast('当前没有可导出的题'); return; }
      const tabName = { due: '待复习', redo: '重练', all: '全部' }[tab] || '待复习';
      const fch = revFilterChips();
      const tip = `已按「${esc(tabName)}」页签${fch.length ? ' + 筛选（' + esc(fch.join(' · ')) + '）' : '（未加筛选）'}列出共 ${list.length} 道，勾选后导出为 A4 PDF。单份超过 5 页会自动拆分。`;
      openExportSelect(null, list, tip);
    });
    bindLastResultOnce();
    updateRevBadge();
  }

  /* ---------------- 复习页筛选弹层（科目 / 知识点 / 添加日期 / 到期日期） ---------------- */
  // 知识点选项：只列所选科目下真正有错题的知识点，并带上数量（科目多选时取并集）
  function revKpChipsHTML(subjects, kpIds) {
    const subs = subjects || [], picked = kpIds || [];
    const errs = DB.getErrors();
    const items = sortKwBySubject(DB.getKeywords('kp')
      .filter(k => !subs.length || subs.includes(k.subject))
      .map(k => ({ id: k.id, name: k.name, subject: k.subject, n: errs.filter(e => e.kpId === k.id && (!subs.length || subs.includes(e.subject))).length })))
      .filter(x => x.n > 0);
    return `<span class="kw ${picked.length ? '' : 'active'}" data-v="">不限</span>`
      + items.map(x => { const c = getSubjectColor(x.subject); return `<span class="kw kw-sc ${picked.includes(x.id) ? 'active' : ''}" style="${scStyle(c)}" data-v="${x.id}"><i class="subj-dot" style="background:${c}"></i>${esc(x.name)}<span class="cnt">${x.n}</span></span>`; }).join('');
  }
  function openRevFilter() {
    const src = state.revFilter || {};
    const tmp = emptyRevFilter();
    ['subjects', 'kpIds', 'mastery', 'wrong', 'created', 'due'].forEach(k => { tmp[k] = [...(src[k] || [])]; });
    const errs = DB.getErrors();
    // 科目列表 = 已定义科目 ∪ 错题里实际出现的科目（避免历史/导入数据选不到）
    const subs = [...new Set([...DB.getSubjects(), ...errs.map(e => e.subject).filter(Boolean)])];
    const body = openSheet(`
      <button class="close-x">✕</button>
      <h3>筛选复习题</h3>
      <p class="f-hint" style="margin:0 2px 10px">同一组内可多选（满足任一即可），不同组之间同时生效。</p>
      <div class="f-row f-col">
        <div class="f-group"><label>科目（可多选）</label><div class="kw-box" id="rfSubj">
          <span class="kw ${tmp.subjects.length ? '' : 'active'}" data-v="">不限</span>
          ${subs.map(s => { const c = getSubjectColor(s); return `<span class="kw kw-sc ${tmp.subjects.includes(s) ? 'active' : ''}" style="${scStyle(c)}" data-v="${esc(s)}"><i class="subj-dot" style="background:${c}"></i>${esc(s)}<span class="cnt">${errs.filter(e => e.subject === s).length}</span></span>`; }).join('')}
        </div></div>
        <div class="f-group"><label>知识点（可多选）</label><div class="kw-box" id="rfKp">${revKpChipsHTML(tmp.subjects, tmp.kpIds)}</div></div>
        <div class="f-group"><label>掌握程度（可多选）</label><div class="kw-box" id="rfMastery">
          <span class="kw ${tmp.mastery.length ? '' : 'active'}" data-v="">不限</span>
          ${REV_MASTERY.map(o => `<span class="kw ${tmp.mastery.includes(o[0]) ? 'active' : ''}" data-v="${o[0]}">${o[1]}</span>`).join('')}
        </div></div>
        <div class="f-group"><label>错误次数（可多选）</label><div class="kw-box" id="rfWrong">
          <span class="kw ${tmp.wrong.length ? '' : 'active'}" data-v="">不限</span>
          ${REV_WRONG.map(o => `<span class="kw ${tmp.wrong.includes(o[0]) ? 'active' : ''}" data-v="${o[0]}">${o[1]}</span>`).join('')}
        </div></div>
        <div class="f-group"><label>添加日期（可多选）</label><div class="kw-box" id="rfCreated">
          <span class="kw ${tmp.created.length ? '' : 'active'}" data-v="">不限</span>
          ${REV_CREATED.map(o => `<span class="kw ${tmp.created.includes(o[0]) ? 'active' : ''}" data-v="${o[0]}">${o[1]}</span>`).join('')}
        </div></div>
        <div class="f-group"><label>到期日期（可多选，数字可自填）</label><div class="kw-box" id="rfDue">
          ${dueChipsHTML('rfDue', tmp.due)}
        </div></div>
      </div>
      <p class="f-hint">只影响复习页显示哪些题，不改动任何做题记录；筛完可直接点「批改」整组练习。</p>
      <div class="btn-row f-actions">
        <button class="btn ghost" id="rfReset">重置</button>
        <button class="btn" id="rfApply">应用</button>
      </div>`);
    // 多选绑定：点选切换，「不限」清空本组
    const bindMulti = (id, key, after) => {
      const box = body.querySelector('#' + id);
      if (!box) return;
      const anyChip = box.querySelector('.kw[data-v=""]');
      box.querySelectorAll('.kw').forEach(w => w.addEventListener('click', () => {
        const v = w.dataset.v;
        if (v === '') {
          tmp[key] = [];
          box.querySelectorAll('.kw').forEach(y => y.classList.remove('active'));
          w.classList.add('active');
        } else {
          const i = tmp[key].indexOf(v);
          if (i >= 0) { tmp[key].splice(i, 1); w.classList.remove('active'); }
          else { tmp[key].push(v); w.classList.add('active'); }
          if (anyChip) anyChip.classList.toggle('active', tmp[key].length === 0);
        }
        if (after) after();
      }));
    };
    bindMulti('rfSubj', 'subjects', () => {
      // 科目变了：知识点候选跟着变，并把已失效的已选知识点剔除
      const valid = new Set(DB.getKeywords('kp')
        .filter(k => !tmp.subjects.length || tmp.subjects.includes(k.subject)).map(k => k.id));
      tmp.kpIds = tmp.kpIds.filter(id => valid.has(id));
      const kpBox = body.querySelector('#rfKp');
      kpBox.innerHTML = revKpChipsHTML(tmp.subjects, tmp.kpIds);
      bindMulti('rfKp', 'kpIds');
    });
    bindMulti('rfKp', 'kpIds');
    bindMulti('rfMastery', 'mastery');
    bindMulti('rfWrong', 'wrong');
    bindMulti('rfCreated', 'created');
    bindDueFilter(body, 'rfDue', tmp.due);
    body.querySelector('#rfReset').addEventListener('click', () => {
      state.revFilter = emptyRevFilter();
      closeSheet(); renderReview(); toast('已重置筛选');
    });
    body.querySelector('#rfApply').addEventListener('click', () => {
      state.revFilter = tmp;
      closeSheet(); renderReview();
      const n = revFilterActive();
      toast(n ? `已按 ${n} 组条件筛选` : '已显示全部题目');
    });
  }

  // 批改 / 重练模式：题目折叠展示、答案全部显示，逐题勾选「对 / 错」后统一记录。
  // list 可传入任意错题集合（如笔记本勾选的题目）；不传则默认使用「待复习」集合。
  // back 为保存后回退函数（默认返回复习页）。
  // 图片压缩：上传前把原图压到最大边 1200px、JPEG 0.7，体积可降 10–20 倍，避免 base64 原图撑爆 localStorage 配额
  function compressImage(file, maxDim, quality) {
    maxDim = maxDim || 1200; quality = (quality == null ? 0.7 : quality);
    return new Promise((resolve, reject) => {
      if (!file || !file.type || !file.type.startsWith('image/')) {
        const r = new FileReader();
        r.onload = ev => resolve(ev.target.result);
        r.onerror = () => reject(new Error('读取失败'));
        r.readAsDataURL(file); return;
      }
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        let w = img.width, h = img.height;
        if (w > maxDim || h > maxDim) {
          const scale = Math.min(maxDim / w, maxDim / h);
          w = Math.max(1, Math.round(w * scale)); h = Math.max(1, Math.round(h * scale));
        }
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        cv.getContext('2d').drawImage(img, 0, 0, w, h);
        try { resolve(cv.toDataURL('image/jpeg', quality)); }
        catch (e) { reject(e); }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片解码失败')); };
      img.src = url;
    });
  }
  function renderGrade(list, back, opts) {
    const due = (list && list.length) ? list : DB.dueReviews();
    const backFn = back || (() => renderReview());
    if (!due.length) { backFn(); toast('没有可重练的错题'); return; }
    const gTitle = (opts && opts.redo) ? '重练批改' : (back === renderList ? '重练模式' : '批改模式');
    const sm = sourceMap();
    // 混合队列（既有到期又有重练）才需要在题卡上标来源，单一来源时与标题重复
    const gradeMixed = due.some(e => (sm.get(e.id) || {}).due) && due.some(e => (sm.get(e.id) || {}).redo);
    $('#view').innerHTML = `
      <div class="grade-bar">
        <button class="btn ghost small" id="gradeBack">‹ 返回</button>
        <span class="grade-title">${gTitle} · 共 ${due.length} 道</span>
        <button class="btn small" id="gradeSave">保存批改</button>
      </div>
      <p class="grade-tip">先凭记忆自测，需要核对时点「显示答案」，再勾选「对 / 错」；点「未练习」表示本次不练习，该错题仍保留在复习栏（不记录、不推送）。重练题批改后无论对错，都会进入下一轮推送并自动移出重练清单。</p>
      <div id="gradeList">
        ${due.map(e => gradeItemHTML(e, sm, !gradeMixed)).join('')}
      </div>`;
    const sel = {};
    $$('#gradeList .grade-item').forEach(card => {
      const id = card.dataset.id;
      card.querySelectorAll('.pick').forEach(b => b.addEventListener('click', () => {
        const v = b.dataset.v;
        if (sel[id] === v) { delete sel[id]; b.classList.remove('on'); return; }
        sel[id] = v;
        card.querySelectorAll('.pick').forEach(x => x.classList.remove('on'));
        b.classList.add('on');
      }));
    });
    $('#gradeBack').addEventListener('click', backFn);
    $('#gradeSave').addEventListener('click', () => {
      let ok = 0, bad = 0, skip = 0, none = 0, masteredNow = 0, redoOut = 0;
      // 用「原始重练清单」判断（redoDueList 会过滤已掌握题，若用它会漏移出已掌握的残留）
      const redoSet = new Set(getRedo());   // 批改前的重练清单（含已掌握残留，一并清理）
      const wasMastered = new Set(due.filter(e => DB.isMastered(e)).map(e => e.id));
      due.forEach(e => {
        if (!(e.id in sel)) { none++; return; }
        const v = sel[e.id];
        if (v === 'skip') { skip++; return; }   // 未练习：视为未做，保留在复习栏，不记录不推送（与「未选择」一致）
        DB.recordReview(e.id, v === 'ok');
        // 重练批改后无论对错都移出重练清单，回归正常推送周期（排期已由 recordReview 按对错算好下一次推送）
        if (redoSet.has(e.id)) { delRedo(e.id); redoOut++; }
        if (v === 'ok' && !wasMastered.has(e.id) && DB.isMastered(DB.getError(e.id))) masteredNow++;
        if (v === 'ok') ok++; else bad++;
      });
      setPractice([]);   // 练习队列随批改清空；重练清单只按「答对」或手动「移出」变化
      backFn();
      const streak = computeStreak(DB.getErrors());
      const extra = [
        redoOut ? `已移出重练 ${redoOut} 道` : '',
        masteredNow ? `新掌握 ${masteredNow} 道` : '',
        streak ? `连续打卡 ${streak} 天` : '',
        (skip || none) ? `未练 ${skip} 道、未选 ${none} 道 保留` : ''
      ].filter(Boolean).join(' · ');
      toast(`今日小结：对 ${ok} / 错 ${bad}${extra ? ' · ' + extra : ''} · 推送周期已更新`);
    });
  }
  // 单题批改卡片：题面 + 直接显示答案 + 对/错选择
  function gradeItemHTML(e, sm, lean) {
    const isP = isDictError(e);
    const imgs = imgList(e);
    const q = (isP ? (e.pinyin || e.text || '') : (e.text || '')).slice(0, 120);
    return `
      <div class="grade-item" data-id="${e.id}">
        <div class="grade-top">${srcTagsHTML(e, sm, lean)}${metaTagsHTML(e, { mastery: false })}</div>
        ${q ? `<div class="grade-q">${fmtQuestion(e, q)}</div>` : ''}
        ${imgs.map(s => `<img class="grade-img zoomable" src="${s}" alt=""/>`).join('')}
        <div class="grade-ans"><span class="ga-k">答案：</span>${e.answer || '（未填写答案）'}</div>
        <div class="grade-pick">
          <button class="pick ok" type="button" data-v="ok">✓ 对</button>
          <button class="pick bad" type="button" data-v="bad">✗ 错</button>
          <button class="pick skip" type="button" data-v="skip">– 未练习</button>
        </div>
      </div>`;
  }
  function esc(s) { return (s || '').replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c])); }

  /* ---------------- 我的 ---------------- */
  function renderMine() {
    const kps = DB.getKeywords('kp').length, srcs = DB.getKeywords('src').length, causes = DB.getKeywords('cause').length;
    $('#view').innerHTML = `
      <div class="ms-panel" id="msPanel">
        <div class="ms-head" id="msToggle">
          <span>掌握情况统计</span>
          <span class="ms-chev">${state.mineStatOpen ? '▾' : '▸'}</span>
        </div>
        <div class="ms-body" id="msBody" ${state.mineStatOpen ? '' : 'hidden'}>${mineStatHTML()}</div>
      </div>
      <div class="menu">
        <div class="row" id="mKp"><span class="mi">🏷</span><span class="mt">知识点管理</span><span class="mr">${kps} 个 ›</span></div>
        <div class="row" id="mSrc"><span class="mi">📌</span><span class="mt">来源管理</span><span class="mr">${srcs} 个 ›</span></div>
        <div class="row" id="mCause"><span class="mi">🔍</span><span class="mt">错因管理</span><span class="mr">${causes} 个 ›</span></div>
      </div>`;
    $('#mKp').addEventListener('click', () => openKwManage('kp'));
    $('#mSrc').addEventListener('click', () => openKwManage('src'));
    $('#mCause').addEventListener('click', () => openKwManage('cause'));
    $('#msToggle').addEventListener('click', () => { state.mineStatOpen = !state.mineStatOpen; renderMine(); });
    bindMineStat();
  }
  // 连续打卡天数：从今天/昨天起，逐日回溯有复习记录的最长连续天数
  function computeStreak(allErrs) {
    const days = new Set();
    allErrs.forEach(e => (e.reviews || []).forEach(r => {
      const dt = new Date(r.date); if (!isNaN(dt)) days.add(dt.toDateString());
    }));
    if (!days.size) return 0;
    const d = new Date(); d.setHours(0, 0, 0, 0);
    if (!days.has(d.toDateString())) d.setDate(d.getDate() - 1); // 今天还没练也允许从昨天起算
    let streak = 0;
    while (days.has(d.toDateString())) { streak++; d.setDate(d.getDate() - 1); }
    return streak;
  }
  // 「我的」页内联掌握统计：仪表盘 + 筛选（学科/知识点/来源）+ 对错情况 + 掌握情况
  function mineStatHTML() {
    const f = state.mineFilter;
    const subs = DB.getSubjects();
    const kps = sortKwBySubject(DB.getKeywords('kp').filter(k => f.subject === '全部' || k.subject === f.subject));
    const srcs = sortKwBySubject(DB.getKeywords('src').filter(k => f.subject === '全部' || k.subject === f.subject));
    const filt = {};
    if (f.subject !== '全部') filt.subject = f.subject;
    if (f.kpId) filt.kpId = f.kpId;
    if (f.srcId) filt.srcId = f.srcId;
    let errs = DB.getErrors(filt);
    // 添加时间筛选：按「录入到现在」的天数分桶（单选）
    const DAY = 86400000;
    if (f.added) {
      const ref = Date.now();
      const cut = { m1: 30, m3: 90, m6: 180, m12: 365 }[f.added];
      errs = errs.filter(e => {
        const days = (ref - new Date(e.createdAt).getTime()) / DAY;
        return f.added === 'y1' ? days > 365 : days <= cut;
      });
    }
    let revTotal = 0, revOk = 0, revBad = 0;
    errs.forEach(e => (e.reviews || []).forEach(r => { revTotal++; if (r.correct) revOk++; else revBad++; }));
    const known = errs.filter(e => DB.isMastered(e)).length;
    const unknown = errs.length - known;
    const pct = n => errs.length ? Math.round(n / errs.length * 100) : 0;
    const wrongBuckets = [0, 0, 0, 0, 0, 0];
    errs.forEach(e => { const w = (e.reviews || []).filter(r => !r.correct).length; wrongBuckets[w >= 5 ? 5 : w]++; });
    const maxW = Math.max(1, ...wrongBuckets);
    const wrongLabels = ['0次', '1次', '2次', '3次', '4次', '5次以上'];
    const wrongHTML = wrongLabels.map((lb, i) => `<div class="ms-mrow"><span>${lb}</span><div class="bar"><i style="width:${Math.round(wrongBuckets[i] / maxW * 100)}%;background:var(--bad)"></i></div><b>${wrongBuckets[i]}</b></div>`).join('');
    const addedChips = `<button class="chip ${f.added ? '' : 'active'}" data-added="">不限</button>`
      + MINE_ADDED.map(o => `<button class="chip ${f.added === o[0] ? 'active' : ''}" data-added="${o[0]}">${o[1]}</button>`).join('');
    const subChips = ['全部', ...subs].map(s => { const c = getSubjectColor(s === '全部' ? '' : s); return `<button class="chip kw-sc ${s === f.subject ? 'active' : ''}" style="${scStyle(c)}" data-sub="${esc(s)}"><i class="subj-dot" style="background:${c}"></i>${esc(s)}</button>`; }).join('');
    const kpChips = kps.length ? kps.map(k => { const c = getSubjectColor(k.subject); return `<button class="chip kw-sc ${k.id === f.kpId ? 'active' : ''}" style="${scStyle(c)}" data-kp="${k.id}"><i class="subj-dot" style="background:${c}"></i>${esc(k.name)}</button>`; }).join('') : '<span class="ms-empty">暂无知识点</span>';
    const srcChips = srcs.length ? srcs.map(k => { const c = getSubjectColor(k.subject); return `<button class="chip kw-sc ${k.id === f.srcId ? 'active' : ''}" style="${scStyle(c)}" data-src="${k.id}"><i class="subj-dot" style="background:${c}"></i>${esc(k.name)}</button>`; }).join('') : '<span class="ms-empty">暂无来源</span>';
    // 仪表盘：已掌握率环形 + 连续打卡 + 学科分布（基于全量数据）
    const knownPct = errs.length ? Math.round(known / errs.length * 100) : 0;
    const drillCount = errs.filter(e => DB.getRType(e) === 'drill').length;
    const streak = computeStreak(DB.getErrors());
    const subjDist = DB.getSubjects().map(s => {
      const es = errs.filter(e => e.subject === s);
      return { s, total: es.length, known: es.filter(e => DB.isMastered(e)).length, drill: es.filter(e => DB.getRType(e) === 'drill').length };
    });
    const maxSubj = Math.max(1, ...subjDist.map(x => x.total));
    const subjDistHTML = subjDist.map(x => `
      <div class="ms-mrow"><span>${esc(x.s)}</span><div class="bar"><i style="width:${Math.round(x.total / maxSubj * 100)}%;background:${getSubjectColor(x.s)}"></i></div><b>${x.total}${x.drill ? ` <span class="drill-n">记${x.drill}</span>` : ''}</b></div>`).join('');
    // 各知识点掌握率：按知识点聚合（仅统计挂了该知识点的错题），按掌握率高→低排序
    const kpStats = DB.getKeywords('kp').map(k => {
      const es = errs.filter(e => e.kpId === k.id);
      const total = es.length;
      const knownN = es.filter(e => DB.isMastered(e)).length;
      return { id: k.id, name: k.name, total, known: knownN, pct: total ? Math.round(knownN / total * 100) : 0 };
    }).filter(x => x.total > 0).sort((a, b) => (b.pct - a.pct) || (b.total - a.total));
    const kpMasteryHTML = kpStats.length
      ? kpStats.map(x => `<div class="ms-mrow ms-kprow"><span title="${esc(x.name)}">${esc(x.name)}</span><div class="bar"><i style="width:${x.pct}%;background:${x.pct >= 60 ? '#5f9c78' : '#d9a441'}"></i></div><b>${x.known}/${x.total}</b></div>`).join('')
      : '<p class="ms-empty">暂无挂知识点的错题</p>';
    return `
      <div class="ms-stat">
        <div class="ms-block dash">
          <div class="donut" style="background:conic-gradient(#5f9c78 ${knownPct}%, #e3ece6 ${knownPct}% 100%)">
            <div class="donut-hole"><b>${knownPct}%</b><span>已掌握率</span></div>
          </div>
          <div class="dash-stats">
            <div class="ds"><div class="num">${streak}</div><div class="lab">连续打卡(天)</div></div>
            <div class="ds"><div class="num">${errs.length}</div><div class="lab">错题总数</div></div>
            <div class="ds"><div class="num">${drillCount}</div><div class="lab">记忆型</div></div>
          </div>
        </div>
        <div class="ms-block" style="margin-top:14px">
          <p class="card-h">学科分布</p>
          <div class="ms-mast">${subjDistHTML}</div>
        </div>
        <div class="ms-block" style="margin-top:14px">
          <p class="card-h">筛选</p>
          <div class="ms-filters">
            <div class="ms-frow"><span class="ms-fl">学科</span><div class="kw-box">${subChips}</div></div>
            <div class="ms-frow"><span class="ms-fl">知识点</span><div class="kw-box">${kpChips}</div></div>
            <div class="ms-frow"><span class="ms-fl">来源</span><div class="kw-box">${srcChips}</div></div>
            <div class="ms-frow"><span class="ms-fl">添加时间</span><div class="kw-box">${addedChips}</div></div>
          </div>
        </div>
        <div class="ms-block" style="margin-top:14px">
          <p class="card-h">对错情况</p>
          <div class="stat-row">
            <div class="stat"><div class="num">${revTotal}</div><div class="lab">总复习</div></div>
            <div class="stat"><div class="num" style="color:var(--ok)">${revOk}</div><div class="lab">答对</div></div>
            <div class="stat"><div class="num" style="color:var(--bad)">${revBad}</div><div class="lab">答错</div></div>
          </div>
        </div>
        <div class="ms-block" style="margin-top:14px">
          <p class="card-h">掌握情况（${errs.length} 道）</p>
          <div class="ms-mast">
            <div class="ms-mrow"><span>未掌握</span><div class="bar"><i style="width:${pct(unknown)}%;background:#d17878"></i></div><b>${unknown}</b></div>
            <div class="ms-mrow"><span>已掌握</span><div class="bar"><i style="width:${pct(known)}%;background:#5f9c78"></i></div><b>${known}</b></div>
          </div>
        </div>
        <div class="ms-block" style="margin-top:14px">
          <p class="card-h">各知识点掌握率</p>
          <div class="ms-mast">${kpMasteryHTML}</div>
        </div>
        <div class="ms-block" style="margin-top:14px">
          <p class="card-h">错误次数分布</p>
          <div class="ms-mast ms-wrong">${wrongHTML}</div>
        </div>
      </div>`;
  }
  function paintMineStat() {
    const body = document.getElementById('msBody');
    if (!body) return;
    body.innerHTML = mineStatHTML();
    bindMineStat();
  }
  function bindMineStat() {
    $$('#msBody [data-sub]').forEach(c => c.addEventListener('click', () => {
      state.mineFilter.subject = c.dataset.sub; state.mineFilter.kpId = null; state.mineFilter.srcId = null; paintMineStat();
    }));
    $$('#msBody [data-kp]').forEach(c => c.addEventListener('click', () => {
      state.mineFilter.kpId = (state.mineFilter.kpId === c.dataset.kp) ? null : c.dataset.kp; paintMineStat();
    }));
    $$('#msBody [data-src]').forEach(c => c.addEventListener('click', () => {
      state.mineFilter.srcId = (state.mineFilter.srcId === c.dataset.src) ? null : c.dataset.src; paintMineStat();
    }));
    $$('#msBody [data-added]').forEach(c => c.addEventListener('click', () => {
      state.mineFilter.added = c.dataset.added || null; paintMineStat();
    }));
  }

  function openKwManage(type) {
    const subjects = DB.getSubjects();
    let sel = subjects[0];
    let selRType = 'stable';   // 新增知识点时一并选题型（稳定型 / 记忆型）
    let editingId = null;      // 正在行内编辑的知识点 id
    let editRType = 'stable';  // 编辑态中临时选中的题型
    function itemHTML(k, errsAll) {
      const cnt = errsAll.filter(e => e.kpId === k.id || e.srcId === k.id).length;
      // 编辑态：名称输入框 + 题型选择（仅知识点有题型），可保存 / 取消
      if (k.id === editingId) {
        const seg = (type === 'kp')
          ? `<div class="seg" style="margin:10px 0 0">
               <span class="seg-lab">题型</span>
               <button type="button" class="chip ${editRType === 'stable' ? 'active' : ''}" data-edit-rt="stable">稳定型</button>
               <button type="button" class="chip ${editRType === 'drill' ? 'active' : ''}" data-edit-rt="drill">记忆型</button>
             </div>` : '';
        return `
        <div class="item kw-edit" style="cursor:default">
          <input class="input" id="kwEditName" value="${esc(k.name)}" placeholder="名称" />
          ${seg}
          <div style="display:flex;gap:10px;margin-top:10px;justify-content:flex-end">
            <button class="btn small ghost" data-edit-cancel="${k.id}">取消</button>
            <button class="btn small" data-edit-save="${k.id}">保存</button>
          </div>
        </div>`;
      }
      const rTag = (type === 'kp')
        ? `<button class="opt rt ${k.rType === 'drill' ? 'on' : ''}" data-rt-toggle="${k.id}">${k.rType === 'drill' ? '记忆型' : '稳定型'}</button>`
        : '';
      return `
      <div class="item" style="display:flex;align-items:center;gap:10px;cursor:default">
        <div style="flex:1">${esc(k.name)}${cnt ? `<span class="kw-cnt">${cnt} 道</span>` : ''}</div>
        ${rTag}
        <button class="opt" data-edit="${k.id}">编辑</button>
        <button class="opt" data-del="${k.id}" style="color:var(--bad)">删</button>
      </div>`;
    }
    // 按学科分类顺序（语文→英语→数学→其他）分组展示全部知识点/来源；替代原单科切换 + 加入时间顺序
    function listHTML() {
      const errsAll = DB.getErrors();
      const all = sortKwBySubject(DB.getKeywords(type));
      const groups = {};
      all.forEach(k => { const key = k.subject || '未分类'; (groups[key] = groups[key] || []).push(k); });
      const order = [...DB.getSubjects(), '未分类'];
      const keys = order.filter(s => groups[s] && groups[s].length)
        .concat(Object.keys(groups).filter(s => order.indexOf(s) < 0));
      if (!keys.length) return '<div class="empty">暂无，点击下方新增</div>';
      return keys.map(s => `
        <div class="kw-group">
          <div class="kw-group-h">${esc(s)}<span class="kw-grp-cnt">${groups[s].length}</span></div>
          ${groups[s].map(k => itemHTML(k, errsAll)).join('')}
        </div>`).join('');
    }
    function sheetHTML() {
      const rTypeSeg = (type === 'kp')
        ? `<div class="seg" id="kwRType" style="margin-top:10px">
             <span class="seg-lab">题型</span>
             <button class="chip ${selRType === 'stable' ? 'active' : ''}" data-rt-sel="stable">稳定型</button>
             <button class="chip ${selRType === 'drill' ? 'active' : ''}" data-rt-sel="drill">记忆型</button>
           </div>` : '';
      return `
        <button class="close-x">✕</button>
        <h3>${kwTypeLabel(type)}管理</h3>
        <div class="seg" id="kwSubj">
          ${subjects.map(s => { const c = getSubjectColor(s); return `<button class="chip kw-sc ${s === sel ? 'active' : ''}" style="${scStyle(c)}" data-s="${s}"><i class="subj-dot" style="background:${c}"></i>${s}</button>`; }).join('')}
        </div>
        ${rTypeSeg}
        <p class="f-hint" style="margin:6px 2px 0">下方按学科分类（语文→英语→数学→其他）分组展示全部${kwTypeLabel(type)}，点击「新增」加入上方选中科目。</p>
        <div id="kwList" style="margin-top:8px">${listHTML()}</div>
        <button class="btn" id="kwAdd" style="margin-top:12px">＋ 新增${kwTypeLabel(type)}（${sel}）</button>`;
    }
    const body = openSheet(sheetHTML());
    function rebind() {
      body.innerHTML = sheetHTML();
      body.querySelector('.close-x').addEventListener('click', closeSheet);
      body.querySelectorAll('#kwSubj .chip').forEach(c => c.addEventListener('click', () => { sel = c.dataset.s; rebind(); }));
      body.querySelectorAll('#kwRType .chip').forEach(c => c.addEventListener('click', () => { selRType = c.dataset.rtSel; rebind(); }));
      body.querySelectorAll('[data-rt-toggle]').forEach(b => b.addEventListener('click', () => {
        const k = DB.getKeywords('kp').find(x => x.id === b.dataset.rtToggle);
        if (k) { DB.setKeywordRType(k.id, k.rType === 'drill' ? 'stable' : 'drill'); rebind(); }
      }));
      // 进入行内编辑（名称 + 题型一起改）
      body.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => {
        const k = DB.getKeywords(type).find(x => x.id === b.dataset.edit);
        if (!k) return;
        editingId = k.id; editRType = k.rType || 'stable';
        rebind();
        const inp = body.querySelector('#kwEditName');
        if (inp) { inp.focus(); inp.select(); }
      }));
      // 编辑态内切换题型：只切高亮，不重绘，避免输入框里已改的名称丢失
      body.querySelectorAll('[data-edit-rt]').forEach(c => c.addEventListener('click', () => {
        editRType = c.dataset.editRt;
        body.querySelectorAll('[data-edit-rt]').forEach(x => x.classList.toggle('active', x === c));
      }));
      // 取消编辑
      body.querySelectorAll('[data-edit-cancel]').forEach(b => b.addEventListener('click', () => {
        editingId = null; rebind();
      }));
      // 保存：名称与题型一并写入（改名 / 改题型都会推进版本号，跨端按新版本生效）
      body.querySelectorAll('[data-edit-save]').forEach(b => b.addEventListener('click', () => {
        const id = b.dataset.editSave;
        const inp = body.querySelector('#kwEditName');
        const name = ((inp && inp.value) || '').trim();
        if (!name) { toast('名称不能为空'); if (inp) inp.focus(); return; }
        DB.updateKeyword(id, name);
        if (type === 'kp') DB.setKeywordRType(id, editRType);
        editingId = null; rebind(); toast('已保存 ✓');
      }));
      // 编辑框内回车保存、Esc 取消
      const editInput = body.querySelector('#kwEditName');
      if (editInput) editInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); const s = body.querySelector('[data-edit-save]'); if (s) s.click(); }
        if (e.key === 'Escape') { editingId = null; rebind(); }
      });
      body.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => {
        const used = DB.getErrors().filter(e => e.kpId === b.dataset.del || e.srcId === b.dataset.del || e.causeId === b.dataset.del).length;
        if (used > 0) { toast('该' + (kwTypeLabel(type)) + '下还有 ' + used + ' 道错题，暂不可删除（请先处理相关错题）'); return; }
        if (confirm('删除该' + (kwTypeLabel(type)) + '？')) { DB.deleteKeyword(b.dataset.del); rebind(); }
      }));
      body.querySelector('#kwAdd').addEventListener('click', () => {
        const n = prompt('输入名称：'); if (n && n.trim()) { DB.addKeyword(type, n, sel, selRType); rebind(); }
      });
    }
    rebind();
  }

  /* ---------------- 图片裁剪（矩形框，可拖动/缩放） ---------------- */
  function openCropper(src, cb) {
    const mask = $('#cropper'), panel = $('#cropPanel');
    panel.innerHTML = `
      <button class="close-x" id="cropClose">✕</button>
      <h3>裁剪图片</h3>
      <p class="crop-tip">拖动选框选择要保留的区域，可移动或缩放，裁掉多余部分。</p>
      <div class="crop-stage" id="cropStage">
        <img id="cropImg" src="${src}" />
        <div class="crop-rect" id="cropRect">
          <span class="rh rh-nw" data-h="nw"></span>
          <span class="rh rh-ne" data-h="ne"></span>
          <span class="rh rh-sw" data-h="sw"></span>
          <span class="rh rh-se" data-h="se"></span>
        </div>
      </div>
      <div class="btn-row" style="margin-top:14px">
        <button class="btn ghost" id="cropReset">重置</button>
        <button class="btn" id="cropOk">确定裁剪</button>
      </div>`;
    mask.hidden = false;
    const img = $('#cropImg'), stage = $('#cropStage'), rect = $('#cropRect');
    let natW = 0, natH = 0;

    function initBox() {
      const iw = img.clientWidth, ih = img.clientHeight;
      if (!iw || !ih) return;
      const w = iw * 0.8, h = ih * 0.8;
      rect.style.left = (iw - w) / 2 + 'px';
      rect.style.top = (ih - h) / 2 + 'px';
      rect.style.width = w + 'px';
      rect.style.height = h + 'px';
    }
    if (img.complete) setTimeout(initBox, 0);
    img.onload = initBox;

    let drag = null;
    function onDown(e, mode) {
      e.preventDefault(); e.stopPropagation();
      drag = { mode, sx: e.clientX, sy: e.clientY, o: { l: rect.offsetLeft, t: rect.offsetTop, w: rect.offsetWidth, h: rect.offsetHeight } };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    }
    function onMove(e) {
      if (!drag) return;
      const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      const iw = img.clientWidth, ih = img.clientHeight, MIN = 30;
      let l = drag.o.l, t = drag.o.t, w = drag.o.w, h = drag.o.h;
      const m = drag.mode;
      if (m === 'move') { l += dx; t += dy; }
      else {
        if (m.includes('e')) w = drag.o.w + dx;
        if (m.includes('w')) { w = drag.o.w - dx; l = drag.o.l + (drag.o.w - w); }
        if (m.includes('s')) h = drag.o.h + dy;
        if (m.includes('n')) { h = drag.o.h - dy; t = drag.o.t + (drag.o.h - h); }
      }
      w = Math.max(MIN, w); h = Math.max(MIN, h);
      if (l < 0) { w += l; l = 0; }
      if (t < 0) { h += t; t = 0; }
      if (l + w > iw) w = iw - l;
      if (t + h > ih) h = ih - t;
      w = Math.max(MIN, w); h = Math.max(MIN, h);
      rect.style.left = l + 'px'; rect.style.top = t + 'px';
      rect.style.width = w + 'px'; rect.style.height = h + 'px';
    }
    function onUp() { drag = null; window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); }
    rect.addEventListener('pointerdown', e => onDown(e, 'move'));
    $$('.rh', rect).forEach(h => h.addEventListener('pointerdown', e => onDown(e, h.dataset.h)));

    $('#cropReset').addEventListener('click', initBox);
    $('#cropClose').addEventListener('click', () => { mask.hidden = true; panel.innerHTML = ''; });
    $('#cropOk').addEventListener('click', () => {
      const iw = img.clientWidth, ih = img.clientHeight;
      if (!iw || !ih) { toast('图片还在加载，请稍候再点确定'); return; }
      // 点击时实时读取自然尺寸（避免图片未加载完导致 0 宽高）
      const nW = img.naturalWidth || natW, nH = img.naturalHeight || natH;
      const scale = (nW && nH) ? nW / iw : 1; // 显示坐标 -> 原始分辨率
      const sx = rect.offsetLeft * scale;
      const sy = rect.offsetTop * scale;
      let sw = rect.offsetWidth * scale;
      let sh = rect.offsetHeight * scale;
      if (sw <= 0 || sh <= 0) { toast('裁剪区域无效，请重新调整选框'); return; }
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(sw)); c.height = Math.max(1, Math.round(sh));
      const ctx = c.getContext('2d');
      try {
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
      } catch (err) {
        toast('裁剪失败，请重试'); return;
      }
      mask.hidden = true; panel.innerHTML = '';
      cb(c.toDataURL('image/jpeg', 0.92));
    });
    const setNat = () => { natW = img.naturalWidth; natH = img.naturalHeight; };
    if (img.complete) setNat(); img.onload = () => { setNat(); initBox(); };
  }

  /* ---------------- 导出 PDF（先筛选勾选，再生成 A4） ---------------- */
  // 语文、英语不预留作答区域，其余科目预留
  function needWrite(e) { return e.subject !== '语文' && e.subject !== '英语'; }
  // 导出默认排版：纯语文/英语 → 紧凑连排；含数学等其他科目 → 留白作答
  function defaultModeFor(items) {
    const langOnly = items.length > 0 && items.every(e => e.subject === '语文' || e.subject === '英语');
    return langOnly ? 'compact' : 'write';
  }
  // 短题判定：题干「汉字当量」< 13（1 汉字=1，1 英文字母=0.5 → 26 英文字符等价 13 汉字）。
  // 带图片的题即使文字短也不按短题处理（3 栏窄列会挤坏图片）。
  function textCharWeight(s) {
    const str = String(s || '');
    let han = 0, en = 0;
    for (const ch of str) {
      if (/[\u3400-\u9fff]/.test(ch)) han++;
      else if (/[A-Za-z]/.test(ch)) en++;
    }
    return han + en / 2;
  }
  function isShortQuestion(e) {
    if ((imgList(e) || []).length) return false;
    const q = isDictError(e) ? (e.pinyin || e.text || '') : (e.text || '');
    return textCharWeight(q) < 13;
  }

  // 第一步：在当前筛选结果（或指定 id 集合）中勾选要导出的题目
  // ids：勾选的错题 id
  // presetList：直接给定要导出的完整列表（复习页用，已套用当前页签 + 筛选）
  // hint：弹层顶部说明文字，缺省按笔记本当前筛选描述
  function openExportSelect(ids, presetList, hint) {
    let list;
    if (presetList && presetList.length) {
      list = presetList.slice();
    } else if (ids && ids.length) {
      const all = DB.getErrors();
      list = all.filter(e => ids.includes(e.id));
    } else {
      list = DB.getErrors().filter(matchBookFilter);
    }
    if (!list.length) { toast('当前没有可导出的错题'); return; }
    // 打印默认按学科排序（同学科内保持原顺序）
    list = sortBySubject(list);
    let expMode = 'auto';                // auto 默认（按学科） / compact / write / page
    let expSort = 'subject';             // pick 勾选顺序 / subject 按科目分组（默认按学科）
    const body = openSheet(`
      <button class="close-x">✕</button>
      <h3>选择要导出的错题</h3>
      <p class="f-hint" style="margin:-4px 2px 12px">${hint || `已按当前筛选列出共 ${list.length} 道，勾选后导出为 A4 PDF。单份超过 5 页会自动拆分为多份 PDF（每份 ≤5 页），请逐份「另存为 PDF」。`}</p>
      <p class="f-hint" style="margin:-8px 2px 12px;color:var(--bad)">打印提示：纸张选 A4、缩放选 100%（实际大小，不要用「适合纸张」）；若在苹果手机/平板上导出的 PDF 拿到打印机上丢字，请改用电脑浏览器（Chrome/Edge）导出后再打印。</p>
      <div class="exp-opts">
        <div class="exp-opt-row"><span class="exp-opt-k">排版</span><div class="kw-box" id="expMode">
          <span class="kw ${expMode === 'auto' ? 'active' : ''}" data-v="auto">默认</span>
          <span class="kw ${expMode === 'compact' ? 'active' : ''}" data-v="compact">紧凑连排</span>
          <span class="kw ${expMode === 'write' ? 'active' : ''}" data-v="write">留白作答</span>
          <span class="kw ${expMode === 'page' ? 'active' : ''}" data-v="page">一题一页</span>
        </div></div>
        <p class="exp-mode-tip" id="expModeTip"></p>
        <div class="exp-opt-row"><span class="exp-opt-k">排序</span><div class="kw-box" id="expSort">
          <span class="kw ${expSort === 'pick' ? 'active' : ''}" data-v="pick">勾选顺序</span>
          <span class="kw ${expSort === 'subject' ? 'active' : ''}" data-v="subject">按科目分组</span>
        </div></div>
      </div>
      <div class="btn-row" style="margin-bottom:10px">
        <button class="btn ghost xs" id="expAll">全选</button>
        <button class="btn ghost xs" id="expNone">全不选</button>
      </div>
      <div id="expList" style="max-height:42vh;overflow:auto">
        ${list.map(e => {
          const q = (isDictError(e) ? (e.pinyin || e.text || '') : (e.text || '')).slice(0, 40);
          return `
          <label class="exp-row">
            <input type="checkbox" class="exp-chk" data-id="${e.id}" checked/>
            <span class="exp-info">${subjTag(e.subject)}<span class="exp-q">${fmtQuestion(e, q)}</span></span>
          </label>`;
        }).join('')}
      </div>
      <button class="btn" id="expGo" style="margin-top:14px">导出选中（<span id="expCnt">${list.length}</span>）</button>`);
    // 排版 / 排序：单选 chip
    const bindSingle = (boxId, onPick) => {
      const box = body.querySelector('#' + boxId);
      box.querySelectorAll('.kw').forEach(w => w.addEventListener('click', () => {
        box.querySelectorAll('.kw').forEach(y => y.classList.remove('active'));
        w.classList.add('active');
        onPick(w.dataset.v);
      }));
    };
    // 默认排版提示：选「默认」时按所选科目实时显示实际采用的排版
    const updateModeTip = () => {
      const tip = body.querySelector('#expModeTip'); if (!tip) return;
      if (expMode !== 'auto') { tip.textContent = ''; return; }
      const checked = Array.from(body.querySelectorAll('.exp-chk:checked')).map(c => c.dataset.id);
      const sel = list.filter(e => checked.includes(e.id));
      const m = defaultModeFor(sel);
      let t = '默认按学科：' + ({ compact: '紧凑连排', write: '留白作答' }[m] || '留白作答');
      // 统计真正会并排的短题：留白模式下，需要作答区的科目（数学等）不参与三栏
      const n3 = sel.filter(e => isShortQuestion(e) && !(m === 'write' && needWrite(e))).length;
      if (n3) t += ` · 其中 ${n3} 道短题 3 栏并排（<13 汉字/26 英文字符）`;
      tip.textContent = t;
    };
    bindSingle('expMode', v => { expMode = v; updateModeTip(); });
    bindSingle('expSort', v => { expSort = v; });
    const syncCnt = () => {
      $('#expCnt').textContent = body.querySelectorAll('.exp-chk:checked').length;
      updateModeTip();
    };
    updateModeTip();
    body.querySelectorAll('.exp-chk').forEach(c => c.addEventListener('change', syncCnt));
    $('#expAll').addEventListener('click', () => { body.querySelectorAll('.exp-chk').forEach(c => (c.checked = true)); syncCnt(); });
    $('#expNone').addEventListener('click', () => { body.querySelectorAll('.exp-chk').forEach(c => (c.checked = false)); syncCnt(); });
    $('#expGo').addEventListener('click', () => {
      const ids = Array.from(body.querySelectorAll('.exp-chk:checked')).map(c => c.dataset.id);
      if (!ids.length) { toast('请至少勾选一道题'); return; }
      const sel = list.filter(e => ids.includes(e.id));
      const mode = expMode === 'auto' ? defaultModeFor(sel) : expMode;
      closeSheet();
      exportPDF(sel, mode, expSort);
    });
  }

  // 把有序题目切成「行」：紧凑模式下短题每 3 道一行（3 栏），其余题单独一行。
  // 每行形如 { items:[e,...], grid:boolean }；测量与打印共用此函数，保证排版一致。
  function printRows(chunk, mode, grid3, reserve) {
    const rows = [];
    let buf = [];
    // buf 内均为短题：无论 1/2/3 道都用三栏容器（不足 3 道则留空列），保证短题排布一致
    const flush = () => { if (buf.length) { rows.push({ items: buf.slice(), grid: true }); buf = []; } };
    chunk.forEach(e => {
      // 短题即进三栏：即使是「留白作答」模式，语文/英语这类不需要作答区的短题也并排；
      // 需要留白的大题（数学等）仍独占整行，保证有书写空间。
      const short = grid3 && isShortQuestion(e) && !(reserve && needWrite(e));
      if (short) {
        buf.push(e);
        if (buf.length === 3) flush();
      } else { flush(); rows.push({ items: [e], grid: false }); }
    });
    flush();
    return rows;
  }
  // 渲染单行（行内题号按全局起始号 + 块内偏移）
  function renderPrintRow(row, mode, reserve, baseNo, sort) {
    const itemHTML = row.items.map((e, j) => {
      const gNo = baseNo + j + 1;
      const isP = isDictError(e);
      const q = isP ? (e.pinyin || e.text || '') : (e.text || '');
      const nowrite = mode === 'write' && reserve && !needWrite(e); // 语文/英语：留白模式下仍按紧凑排
      return `
      <div class="pf-item${nowrite ? ' nowrite' : ''}">
        <div class="pf-meta">
          <span class="pf-no">第 ${gNo} 题</span>
          ${subjTag(e.subject)}
          ${kwName(e.kpId) ? `<span class="pf-kw">${esc(kwName(e.kpId))}</span>` : ''}
        </div>
        ${q ? `<div class="pf-q">${fmtQuestion(e, q)}</div>` : ''}
        ${imgList(e).length ? `<div class="pf-imgs">${imgList(e).map(s => `<img class="pf-img zoomable" src="${s}" alt=""/>`).join('')}</div>` : ''}
        ${(reserve && needWrite(e)) ? `<div class="pf-write"><span>作答区域</span></div>` : ''}
      </div>`;
    }).join('');
    return row.grid
      ? `<div class="pf-row pf-grid3">${itemHTML}</div>`
      : `<div class="pf-row">${itemHTML}</div>`;
  }
  // 单册打印区 HTML（startNo 为全局起始题号，保证分册合并后题号连续）
  function buildPrintBook(chunk, mode, reserve, modeName, sort, bookNo, bookTotal, totalCount, startNo, grid3) {
    const bookInfo = bookTotal > 1 ? ` · 第 ${bookNo}/${bookTotal} 册` : '';
    const head = `
      <div class="pf-head">
        <h1 class="pf-title">错题练习卷${bookTotal > 1 ? `（${bookNo}/${bookTotal}）` : ''}</h1>
        <p class="pf-sub">本册 ${chunk.length} 道 / 共 ${totalCount} 道 · ${modeName}${sort === 'subject' ? ' · 按科目分组' : ''}${bookInfo}</p>
      </div>`;
    const rows = printRows(chunk, mode, grid3, reserve);
    let no = (startNo || 0);
    const body = rows.map(row => {
      const html = renderPrintRow(row, mode, reserve, no, sort);
      no += row.items.length;
      return html;
    }).join('');
    return `<div class="pf-doc pf-mode-${mode}">${head}${body}</div>`;
  }

  // A4 打印内容区（@page margin:6mm）：宽 198mm、高 285mm；单份最多 5 页
  const A4_CONTENT_H_MM = 297 - 12;
  const MAX_PAGES_PER_PDF = 5;
  // 页高安全系数：略小于真实页高，宁可提前拆分，确保每份 ≤5 页
  const PAGE_SAFETY = 0.98;

  // 离屏测量：把整份内容按打印版式渲染，等图片就位后量出表头与每行的真实高度
  async function measurePrintLayout(arr, mode, reserve, modeName, sort, grid3) {
    const box = document.createElement('div');
    box.className = 'pf-measure';
    box.innerHTML = buildPrintBook(arr, mode, reserve, modeName, sort, 1, 1, arr.length, 0, grid3);
    document.body.appendChild(box);
    // 等图片加载完（最多 3 秒兜底），否则图片高度为 0 会低估页数
    const imgs = Array.from(box.querySelectorAll('img'));
    await Promise.all(imgs.map(img => img.complete ? Promise.resolve()
      : new Promise(res => {
          let done = false; const fin = () => { if (done) return; done = true; res(); };
          img.addEventListener('load', fin, { once: true });
          img.addEventListener('error', fin, { once: true });
          setTimeout(fin, 3000);
        })));
    // mm→px 校准（屏幕 96dpi；用 100mm 探针，兼容浏览器缩放）
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;left:0;top:0;width:100mm;height:0;visibility:hidden;';
    box.appendChild(probe);
    const pxPerMm = (probe.getBoundingClientRect().width || (100 * 96 / 25.4)) / 100;
    probe.remove();
    const rectH = el => {
      const cs = getComputedStyle(el);
      return el.getBoundingClientRect().height + (parseFloat(cs.marginBottom) || 0);
    };
    const head = box.querySelector('.pf-head');
    const headerH = head ? rectH(head) : 0;
    // 以「行」为测量单位：grid3 行把多题并排高度压成一行高，避免按题重复累加导致页数翻倍
    const rows = Array.from(box.querySelectorAll('.pf-row')).map(el => ({
      height: rectH(el), count: el.querySelectorAll('.pf-item').length
    }));
    return { box, headerH, rows, pageH: A4_CONTENT_H_MM * pxPerMm };
  }

  // 按真实页高把「行」分组成若干份，每份 ≤ MAX_PAGES_PER_PDF 页；返回每份的题目数组
  // rows: [{height, count}]，count 为该行题目数（grid3 行可能含 3 题）
  // 以行索引切分（行不可分割），再把行索引映射回题目数组，保证短题 3 栏不被拆散到不同分册
  function splitByPages(arr, rows, headerH, pageH) {
    const books = [];
    let curRows = [], filled = headerH, pages = 1;
    for (let i = 0; i < rows.length; i++) {
      const h = rows[i].height;
      let nFilled = filled, nPages = pages;
      if (nFilled + h > pageH) { nPages++; nFilled = 0; }
      nFilled += h;
      // 加入后超过 5 页 → 当前份收尾，从新的一份重新开始（新份带表头）
      if (nPages > MAX_PAGES_PER_PDF && curRows.length) {
        books.push(curRows);
        curRows = []; filled = headerH; pages = 1;
        nFilled = headerH; nPages = 1;
        if (nFilled + h > pageH) { nPages++; nFilled = 0; }
        nFilled += h;
      }
      curRows.push(i); filled = nFilled; pages = nPages;
    }
    if (curRows.length) books.push(curRows);
    // 行索引 → 题目数组（按 arr 顺序累计题数）
    const rowStart = [];
    let acc = 0;
    rows.forEach(r => { rowStart.push(acc); acc += r.count; });
    return books.map(idxs => {
      const out = [];
      idxs.forEach(ri => { for (let j = 0; j < rows[ri].count; j++) out.push(arr[rowStart[ri] + j]); });
      return out;
    });
  }

  // 第二步：生成 A4 打印区
  // mode: compact=紧凑连排（无作答区，多题/页）/ write=每题留白作答 / page=一题一页
  // sort: pick=按勾选顺序 / subject=按科目分组
  // 自动按真实页高计算：总页数 ≤5 时输出 1 份；>5 时自动拆成多份，每份 ≤5 页
  async function exportPDF(list, mode, sort) {
    if (!list.length) { toast('没有可导出的错题'); return; }
    mode = mode || 'compact';
    const arr = list.slice();
    if (sort === 'subject') {
      const order = DB.getSubjects();
      arr.sort((a, b) => {
        const ia = order.indexOf(a.subject), ib = order.indexOf(b.subject);
        return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
      });
    }
    const reserve = mode === 'write' || mode === 'page';
    const modeName = { compact: '紧凑连排', write: '留白作答', page: '一题一页' }[mode] || '紧凑连排';
    // 三栏仅用于紧凑连排（含「默认」解析出的紧凑）：有短题才启用
    // 短题三栏：紧凑连排与留白作答都启用（"一题一页"不启用）；留白模式下只对不需作答区的短题生效
    const grid3 = mode !== 'page' && arr.some(isShortQuestion);
    const pf = $('#printArea');

    toast('正在计算分页…');
    const m = await measurePrintLayout(arr, mode, reserve, modeName, sort, grid3);
    // 留白作答为固定版式，实测高即可靠；用 0.995 而非 0.98，避免把「2 题/页」误算成 1 题/页
    const pageH = m.pageH * (mode === 'write' ? 0.995 : PAGE_SAFETY);
    const books = splitByPages(arr, m.rows, m.headerH, pageH);
    if (m.box.parentNode) m.box.parentNode.removeChild(m.box);

    const total = books.length;
    if (total <= 1) {
      pf.innerHTML = buildPrintBook(arr, mode, reserve, modeName, sort, 1, 1, arr.length, 0, grid3);
      setTimeout(() => window.print(), 60);
      return;
    }
    // 超过 5 页：自动拆成多份，逐份弹出打印（每份另存为一个 PDF）
    toast(`共 ${arr.length} 道，已按 5 页/份自动拆分为 ${total} 份 PDF。将依次弹出 ${total} 次打印，请逐份「另存为 PDF」。`);
    let idx = 0, startNo = 0;
    const nextBook = () => {
      if (idx >= total) { toast(`已全部导出 ${total} 份 PDF（每份 ≤5 页）`); return; }
      const chunk = books[idx];
      const n = idx + 1;
      pf.innerHTML = buildPrintBook(chunk, mode, reserve, modeName, sort, n, total, arr.length, startNo, grid3);
      startNo += chunk.length;
      idx++;
      setTimeout(() => {
        window.print();
        setTimeout(nextBook, 500);
      }, 80);
    };
    setTimeout(nextBook, 600);
  }

  // 立即同步一次：先拉取云端最新，若云端无数据 / 拉取失败则改为上传本地
  async function cloudSyncNow() {
    const a = DB.getCurrentAccount();
    const c = DB.getCloud() || {};
    if (!a) { toast('请先登录账户后再同步'); return false; }
    if (!c.token || !c.gistId) { toast('本机未配置云端：请退出登录后重新登录，按提示填一次 Token'); return false; }
    try {
      await DB.gistUpload().catch(() => {}); // 合并云端 + 本地后上传（双向同步，避免覆盖）
      setView(state.view); updateRevBadge();
      return true;
    } catch (e) { toast('同步失败：' + e.message); return false; }
  }

  /* ---------------- 下拉同步：页面顶部下拉即同步（手机 / iPad 触屏） ---------------- */
  function initPullToSync() {
    const THRESHOLD = 62, MAX = 110;
    // 指示器样式随组件注入，保持与逻辑内聚
    if (!document.getElementById('pullStyle')) {
      const st = document.createElement('style');
      st.id = 'pullStyle';
      st.textContent = '.pull-ind{position:fixed;left:50%;transform:translateX(-50%);top:8px;z-index:9999;height:0;overflow:hidden;opacity:0;display:flex;align-items:center;justify-content:center;min-width:132px;padding:0 14px;background:rgba(122,189,154,.94);color:#fff;border-radius:16px;font-size:13px;font-weight:700;box-shadow:0 4px 14px rgba(0,0,0,.14);pointer-events:none;transition:height .12s ease,opacity .12s ease;}.pull-ind.ready{background:rgba(83,163,124,.96);}';
      document.head.appendChild(st);
    }
    let ind = document.getElementById('pullInd');
    if (!ind) { ind = document.createElement('div'); ind.id = 'pullInd'; ind.className = 'pull-ind'; document.body.appendChild(ind); }
    let startY = 0, pulling = false, dy = 0, busy = false;

    function scrollTopNow() {
      const v = document.getElementById('view');
      if (v) {
        const cs = getComputedStyle(v);
        if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && v.scrollHeight > v.clientHeight + 2) return v.scrollTop;
      }
      return (document.scrollingElement || document.documentElement).scrollTop || window.scrollY || 0;
    }
    function setInd(text, h) { ind.textContent = text; ind.style.height = (h || 0) + 'px'; ind.style.opacity = h ? 1 : 0; }
    function reset() { pulling = false; dy = 0; setInd('', 0); ind.classList.remove('ready'); }
    function onStart(y) {
      if (busy) return;
      if (scrollTopNow() > 2) return;              // 仅在页面顶部才允许下拉，避免与滚动冲突
      startY = y; pulling = true; dy = 0;
    }
    function onMove(y, ev) {
      if (!pulling || busy) return;
      dy = y - startY;
      if (dy <= 0 || scrollTopNow() > 2) { reset(); return; }
      if (ev && ev.cancelable) ev.preventDefault();
      const ready = dy >= THRESHOLD;
      ind.classList.toggle('ready', ready);
      setInd(ready ? '↓ 松手同步' : '↓ 下拉同步', Math.min(MAX, dy * 0.5));
    }
    async function onEnd() {
      if (!pulling || busy) return;
      const ok = dy >= THRESHOLD;
      pulling = false;
      if (!ok) { reset(); return; }
      busy = true;
      setInd('同步中…', 38);
      const done = await cloudSyncNow();
      setInd(done ? '同步完成 ✓' : '同步失败', 38);
      if (done) toast('已同步 ✓');
      dy = 0;
      setTimeout(() => { busy = false; reset(); }, 900);
    }

    document.addEventListener('touchstart', e => { if (e.touches.length === 1) onStart(e.touches[0].clientY); }, { passive: true });
    document.addEventListener('touchmove', e => { if (e.touches.length === 1) onMove(e.touches[0].clientY, e); }, { passive: false });
    document.addEventListener('touchend', onEnd, { passive: true });
  }

  /* ---------------- 启动 ---------------- */
  // 朗读按钮统一走事件委托：详情页 / 批改页 / 各类展开块都是动态渲染，绑一次即可全覆盖
  document.addEventListener('click', ev => {
    const b = ev.target && ev.target.closest ? ev.target.closest('[data-speak]') : null;
    if (!b) return;
    ev.preventDefault(); ev.stopPropagation();
    speakWord(b.getAttribute('data-speak'));
    b.classList.add('speaking');
    setTimeout(() => b.classList.remove('speaking'), 600);
  });
  DB.migrateLegacy();
  DB.seedAccounts();
  initPullToSync();
  if (DB.getCurrentName()) afterLogin(); else openLoginModal();
})();
