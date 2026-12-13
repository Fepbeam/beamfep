/* =====================================================================
   ScholarQuest – app.js
   Single Page Application: auth, state, exam engine (practice + mock),
   results analytics, leaderboard, shop/customizer, profile, history,
   database inspector and admin question editor.
   ===================================================================== */
(() => {
  'use strict';

  const TOKEN_KEY = 'sq_token';
  const EXAM_KEY = 'sq_active_exam';
  const SETUP_KEY = 'sq_setup';
  const EXAM_RESUME_MAX_MS = 6 * 60 * 60 * 1000;
  const LETTERS = ['ก', 'ข', 'ค', 'ง', 'จ', 'ฉ'];
  const LETTERS_EN = ['A', 'B', 'C', 'D', 'E', 'F'];

  const VIEW_TITLES = {
    dashboard: 'แดชบอร์ด',
    setup: 'คลังข้อสอบ & สอบจำลอง',
    exam: 'กำลังทำข้อสอบ',
    result: 'ผลการสอบและบทวิเคราะห์',
    leaderboard: 'กระดานจัดอันดับ',
    shop: 'ร้านค้าของตกแต่ง',
    profile: 'โปรไฟล์ & คลังไอเทม',
    history: 'ประวัติการสอบ',
    database: 'ตรวจสอบฐานข้อมูล',
    admin: 'จัดการคลังข้อสอบ',
  };

  const DEFAULT_SETUP = {
    mode: 'practice', subject: 'all', subcategories: [], educationLevel: 'all', examType: 'all',
    diffMin: 1, diffMax: 10, count: 10, durationMin: 15,
  };

  const state = {
    token: localStorage.getItem(TOKEN_KEY),
    meta: null,
    user: null,
    inventory: [],
    rank: null,
    recentHistory: [],
    shop: null,
    view: 'dashboard',
    exam: null,
    lastResult: null,
    socket: null,
    pollTimer: null,
    lastActivityId: null,
    online: 0,
    onlineUserIds: new Set(),
    setup: { ...DEFAULT_SETUP, ...safeJSON(localStorage.getItem(SETUP_KEY)) },
    leaderboardSort: 'xp',
    shopCategory: 'theme',
    dbTable: 'Users',
    timerId: null,
  };

  /* ================================================================ */
  /* Utilities                                                         */
  /* ================================================================ */
  function safeJSON(str) { try { return JSON.parse(str) || {}; } catch (e) { return {}; } }
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (v) => String(v === null || v === undefined ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const fmt = (n) => Number(n || 0).toLocaleString('th-TH');
  const fmtTime = (sec) => {
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600); const m = Math.floor((sec % 3600) / 60); const s = sec % 60;
    const pad = (x) => String(x).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  };
  const fmtDuration = (sec) => {
    sec = Math.round(sec || 0);
    if (sec < 60) return `${sec} วินาที`;
    const m = Math.floor(sec / 60); const s = sec % 60;
    return s ? `${m} นาที ${s} วินาที` : `${m} นาที`;
  };
  const fmtDate = (str) => {
    if (!str) return '-';
    const d = new Date(str.includes('T') ? str : `${str.replace(' ', 'T')}Z`);
    return d.toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' });
  };

  async function api(path, { method = 'GET', body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    let res;
    try {
      res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      throw new Error('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้ กรุณาตรวจสอบอินเทอร์เน็ต');
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && state.user && path !== '/api/auth/login') {
      forceLogout('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
    }
    if (!res.ok) {
      const err = new Error(data.error || `เกิดข้อผิดพลาด (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  /* ---------------- Labels ---------------- */
  const subjectName = (s) => (s === 'all' ? 'ทุกวิชา' : (state.meta.subjects[s] ? state.meta.subjects[s].name : s));
  const subjectIcon = (s) => (s === 'all' ? '🌐' : (state.meta.subjects[s] ? state.meta.subjects[s].icon : '📘'));
  const subName = (s, c) => (state.meta.subjects[s] && state.meta.subjects[s].subcategories[c]) || c;
  const levelName = (l) => (l === 'all' ? 'ทุกระดับชั้น' : ((state.meta.educationLevels.find((x) => x.key === l) || {}).name || l));
  const typeName = (t) => (t === 'all' ? 'ทุกประเภทการสอบ' : ((state.meta.examTypes.find((x) => x.key === t) || {}).name || t));
  const diffLabel = (d) => state.meta.difficultyLabels[d] || '';
  const titleOf = (key) => state.meta.titles.find((t) => t.key === key);
  const diffBadgeClass = (d) => (d >= 8 ? 'badge-danger' : d >= 5 ? 'badge-warning' : 'badge-success');

  /* ---------------- Cosmetics renderers ---------------- */
  function avatarHTML(avatar, frame, size = '') {
    return `<span class="avatar ${size} ${frame ? esc(frame) : ''}"><span class="face">${esc(avatar || '🎓')}</span></span>`;
  }
  const nameHTML = (name, effect) => `<span class="uname ${effect ? esc(effect) : ''}">${esc(name)}</span>`;

  /* ================================================================ */
  /* Toasts, modals, celebrations                                      */
  /* ================================================================ */
  function toast(message, type = 'info', ms = 3200) {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = message;
    $('#toast-root').appendChild(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, ms);
  }

  function showActivity({ message, icon }) {
    const feed = $('#activity-feed');
    const el = document.createElement('div');
    el.className = 'activity';
    el.textContent = `${icon || '✨'} ${message}`;
    feed.appendChild(el);
    while (feed.children.length > 3) feed.firstChild.remove();
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 420); }, 4200);
  }

  function floatReward(text, anchor) {
    const rect = anchor ? anchor.getBoundingClientRect() : { left: window.innerWidth / 2, top: window.innerHeight / 2, width: 0 };
    const el = document.createElement('div');
    el.className = 'float-reward';
    el.textContent = text;
    el.style.left = `${rect.left + rect.width / 2 - 40}px`;
    el.style.top = `${rect.top - 10}px`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 1400);
  }

  function modal({ title = '', html = '', actions = [], wide = false, dismissible = true }) {
    const root = $('#modal-root');
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
        ${title ? `<h3>${title}</h3>` : ''}
        <div class="modal-body">${html}</div>
        ${actions.length ? `<div class="modal-actions">${actions.map((a, i) => `<button class="btn ${a.cls || ''}" data-i="${i}">${a.label}</button>`).join('')}</div>` : ''}
      </div>`;
    root.appendChild(backdrop);
    const close = () => { backdrop.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape' && dismissible) close(); };
    document.addEventListener('keydown', onKey);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && dismissible) close();
      const btn = e.target.closest('[data-i]');
      if (btn && btn.closest('.modal-actions')) {
        const a = actions[Number(btn.dataset.i)];
        const keepOpen = a.onClick ? a.onClick(backdrop) === false : false;
        if (!keepOpen) close();
      }
    });
    const firstBtn = $('.modal-actions .btn', backdrop);
    if (firstBtn) firstBtn.focus();
    return { el: backdrop, close };
  }

  function confirmModal(title, html, okLabel = 'ยืนยัน', okCls = 'btn-primary') {
    return new Promise((resolve) => {
      let done = false;
      const m = modal({
        title, html,
        actions: [
          { label: 'ยกเลิก', cls: 'btn-ghost', onClick: () => { done = true; resolve(false); } },
          { label: okLabel, cls: okCls, onClick: () => { done = true; resolve(true); } },
        ],
      });
      const observer = new MutationObserver(() => {
        if (!document.body.contains(m.el)) { observer.disconnect(); if (!done) resolve(false); }
      });
      observer.observe($('#modal-root'), { childList: true });
    });
  }

  function celebrate({ levelUp, newTitles }) {
    (newTitles || []).forEach((t, i) => setTimeout(() => toast(`${t.icon} ปลดล็อกฉายาใหม่: <b>${esc(t.name)}</b><br><span class="small muted">ไปที่หน้าโปรไฟล์เพื่อสวมใส่ฉายา</span>`, 'reward', 5000), 400 * i));
    if (levelUp) {
      modal({
        html: `<div class="levelup">
          <span class="big">🎉</span>
          <p class="muted">ยินดีด้วย! คุณเลื่อนระดับเป็น</p>
          <div class="lv text-gradient">เลเวล ${levelUp}</div>
          <p>ความพยายามของคุณกำลังผลิดอกออกผล สู้ต่อไปนะ นักปราชญ์!</p>
        </div>`,
        actions: [{ label: 'ลุยต่อเลย! 🚀', cls: 'btn-primary' }],
      });
    }
  }

  /* ================================================================ */
  /* Background particles                                              */
  /* ================================================================ */
  const Particles = (() => {
    const canvas = $('#particles');
    const ctx = canvas.getContext('2d');
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const MATH_SYMBOLS = ['π', '∑', '∫', '√', '∞', 'Δ', 'θ', '±', '÷', '×', '≈', '∂', 'λ', 'φ', 'x²', 'eˣ', '≠', '∈', 'α', 'β'];
    let type = null; let parts = []; let raf = null; let w = 0; let h = 0; let color = '79,91,213'; let dark = false;
    let previewTimer = null;

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    function readColors() {
      const cs = getComputedStyle(document.body);
      color = (cs.getPropertyValue('--particle-color') || '79,91,213').trim();
      dark = cs.colorScheme === 'dark';
    }
    const rand = (a, b) => a + Math.random() * (b - a);

    function spawn(initial) {
      const y = initial ? rand(0, h) : null;
      switch (type) {
        case 'bubbles': return { x: rand(0, w), y: y !== null ? y : h + 20, r: rand(4, 16), vy: rand(0.3, 1.1), phase: rand(0, 6.28) };
        case 'snow': return { x: rand(0, w), y: y !== null ? y : -10, r: rand(1.2, 3.6), vy: rand(0.4, 1.4), phase: rand(0, 6.28) };
        case 'sakura': return { x: rand(-50, w), y: y !== null ? y : -20, size: rand(6, 12), vy: rand(0.6, 1.5), vx: rand(0.3, 1.1), rot: rand(0, 6.28), vr: rand(-0.03, 0.03), phase: rand(0, 6.28) };
        case 'stars': return { x: rand(0, w), y: rand(0, h), r: rand(0.6, 2), phase: rand(0, 6.28), speed: rand(0.01, 0.04) };
        case 'math': return { x: rand(0, w), y: y !== null ? y : h + 30, size: rand(14, 30), vy: rand(0.2, 0.6), rot: rand(-0.4, 0.4), sym: MATH_SYMBOLS[Math.floor(rand(0, MATH_SYMBOLS.length))], alpha: rand(0.12, 0.35) };
        default: return null;
      }
    }

    let shooting = null;
    function step(t) {
      ctx.clearRect(0, 0, w, h);
      for (let i = 0; i < parts.length; i += 1) {
        const p = parts[i];
        switch (type) {
          case 'bubbles':
            p.y -= p.vy; p.x += Math.sin(t / 900 + p.phase) * 0.4;
            if (p.y < -20) parts[i] = spawn(false);
            ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(${color},0.45)`; ctx.lineWidth = 1.2; ctx.stroke();
            ctx.beginPath(); ctx.arc(p.x - p.r * 0.35, p.y - p.r * 0.35, p.r * 0.25, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(255,255,255,0.6)'; ctx.fill();
            break;
          case 'snow':
            p.y += p.vy; p.x += Math.sin(t / 1200 + p.phase) * 0.5;
            if (p.y > h + 10) parts[i] = spawn(false);
            ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fillStyle = dark ? 'rgba(255,255,255,0.85)' : `rgba(${color},0.35)`; ctx.fill();
            break;
          case 'sakura':
            p.y += p.vy; p.x += p.vx + Math.sin(t / 700 + p.phase) * 0.6; p.rot += p.vr;
            if (p.y > h + 20 || p.x > w + 50) parts[i] = spawn(false);
            ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
            ctx.beginPath(); ctx.ellipse(0, 0, p.size, p.size * 0.55, 0, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(255,170,200,0.75)'; ctx.fill();
            ctx.beginPath(); ctx.ellipse(p.size * 0.2, 0, p.size * 0.5, p.size * 0.22, 0, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(255,215,230,0.7)'; ctx.fill();
            ctx.restore();
            break;
          case 'stars': {
            const a = 0.25 + 0.75 * Math.abs(Math.sin(t * p.speed * 0.05 + p.phase));
            ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fillStyle = dark ? `rgba(255,255,255,${a})` : `rgba(${color},${a * 0.6})`; ctx.fill();
            break;
          }
          case 'math':
            p.y -= p.vy;
            if (p.y < -40) parts[i] = spawn(false);
            ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
            ctx.font = `${p.size}px "Times New Roman", serif`;
            ctx.fillStyle = `rgba(${color},${p.alpha})`; ctx.fillText(p.sym, 0, 0);
            ctx.restore();
            break;
          default: break;
        }
      }
      if (type === 'stars') {
        if (!shooting && Math.random() < 0.004) shooting = { x: rand(w * 0.2, w), y: rand(0, h * 0.4), life: 1 };
        if (shooting) {
          const s = shooting;
          const grad = ctx.createLinearGradient(s.x, s.y, s.x + 90, s.y - 45);
          grad.addColorStop(0, `rgba(255,255,255,${s.life})`); grad.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.strokeStyle = grad; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.x + 90, s.y - 45); ctx.stroke();
          s.x -= 9; s.y += 4.5; s.life -= 0.02;
          if (s.life <= 0) shooting = null;
        }
      }
      raf = requestAnimationFrame(step);
    }

    function stop() { if (raf) cancelAnimationFrame(raf); raf = null; ctx.clearRect(0, 0, w, h); }

    function start(itemKey) {
      stop();
      type = itemKey ? itemKey.replace('particle_', '') : null;
      parts = [];
      if (!type || reduceMotion.matches) return;
      resize(); readColors();
      const base = { bubbles: 30, snow: 90, sakura: 35, stars: 140, math: 26 }[type] || 30;
      const n = Math.round(base * Math.min(1.4, Math.max(0.4, (w * h) / (1440 * 900))));
      for (let i = 0; i < n; i += 1) parts.push(spawn(true));
      raf = requestAnimationFrame(step);
    }

    function set(itemKey) { clearTimeout(previewTimer); start(itemKey); }
    function preview(itemKey, ms = 6000) {
      clearTimeout(previewTimer);
      start(itemKey);
      previewTimer = setTimeout(() => start(state.user ? state.user.equipped.particle : null), ms);
    }

    window.addEventListener('resize', () => { if (type) { resize(); } });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { if (raf) cancelAnimationFrame(raf); raf = null; } else if (type && !raf) raf = requestAnimationFrame(step);
    });
    return { set, preview, refreshColors: readColors };
  })();

  function applyCosmetics() {
    const eq = state.user ? state.user.equipped : { theme: 'theme_default' };
    document.body.dataset.theme = eq.theme || 'theme_default';
    Particles.set(eq.particle);
  }

  /* ================================================================ */
  /* Sidebar & top bar                                                 */
  /* ================================================================ */
  function renderChrome() {
    const u = state.user;
    if (!u) return;
    const t = titleOf(u.equipped.title);
    $('#side-profile').innerHTML = `
      ${avatarHTML(u.avatar, u.equipped.frame, 'lg')}
      <div class="name-line">${nameHTML(u.displayName, u.equipped.effect)}</div>
      <div class="title-line">${t ? `${t.icon} ${esc(t.name)}` : ''}</div>
      <div class="progress sm"><i style="width:${u.levelProgress.percent}%"></i></div>
      <div class="xp-line"><span>Lv. ${u.level}</span><span>${fmt(u.levelProgress.xpIntoLevel)} / ${fmt(u.levelProgress.xpForNext)} XP</span></div>`;
    $('#top-level').textContent = `Lv. ${u.level}`;
    $('#top-coins').textContent = `🪙 ${fmt(u.coins)}`;
    $('#online-count').textContent = fmt(state.online);
    $('#nav-admin').classList.toggle('hidden', u.role !== 'admin');
    $('#nav-database').classList.toggle('hidden', !(u.role === 'admin' || state.meta.dbDumpOpen));
  }

  function setUser(user) {
    const themeChanged = !state.user || state.user.equipped.theme !== user.equipped.theme || state.user.equipped.particle !== user.equipped.particle;
    state.user = user;
    renderChrome();
    if (themeChanged) applyCosmetics();
  }

  async function refreshMe() {
    const data = await api('/api/me');
    state.inventory = data.inventory;
    state.rank = data.rank;
    state.recentHistory = data.recentHistory;
    setUser(data.user);
    return data;
  }

  /* ================================================================ */
  /* Authentication                                                    */
  /* ================================================================ */
  function initAuthScreen() {
    $$('[data-auth-tab]').forEach((tab) => tab.addEventListener('click', () => {
      $$('[data-auth-tab]').forEach((t) => t.classList.toggle('active', t === tab));
      $('#login-form').classList.toggle('hidden', tab.dataset.authTab !== 'login');
      $('#register-form').classList.toggle('hidden', tab.dataset.authTab !== 'register');
    }));

    const picker = $('#register-avatars');
    picker.innerHTML = state.meta.avatars.map((a, i) => `<button type="button" class="avatar-option ${i === 0 ? 'selected' : ''}" data-avatar="${esc(a)}">${esc(a)}</button>`).join('');
    picker.addEventListener('click', (e) => {
      const b = e.target.closest('[data-avatar]');
      if (!b) return;
      $$('.avatar-option', picker).forEach((x) => x.classList.toggle('selected', x === b));
      $('#register-form [name="avatar"]').value = b.dataset.avatar;
    });

    const submit = (form, path) => form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('button[type="submit"]', form);
      const errEl = $('[data-error]', form);
      errEl.textContent = '';
      btn.disabled = true;
      try {
        const body = Object.fromEntries(new FormData(form).entries());
        const data = await api(path, { method: 'POST', body });
        state.token = data.token;
        localStorage.setItem(TOKEN_KEY, data.token);
        form.reset();
        await enterApp();
        toast(path.endsWith('register') ? `🎉 ยินดีต้อนรับ ${esc(data.user.displayName)}! รับ 300 เหรียญนักปราชญ์ฟรี` : `👋 ยินดีต้อนรับกลับ ${esc(data.user.displayName)}`, 'success');
      } catch (err) {
        errEl.textContent = err.message;
      } finally {
        btn.disabled = false;
      }
    });
    submit($('#login-form'), '/api/auth/login');
    submit($('#register-form'), '/api/auth/register');
  }

  async function loadHeroStats() {
    try {
      const s = await api('/api/stats');
      $('#hero-stats').innerHTML = `
        <div><b>${fmt(s.questions)}</b><span class="muted small">ข้อสอบในคลัง</span></div>
        <div><b>${fmt(s.users)}</b><span class="muted small">นักปราชญ์ที่ลงทะเบียน</span></div>
        <div><b>${fmt(s.examsTaken)}</b><span class="muted small">ชุดสอบที่ทำแล้ว</span></div>`;
    } catch (e) { /* stats are optional */ }
  }

  function showAuth() {
    $('#app').classList.add('hidden');
    $('#auth-screen').classList.remove('hidden');
    $('[data-auth-tab="login"]').click();
    document.body.dataset.theme = 'theme_default';
    Particles.set(null);
    loadHeroStats();
  }

  async function enterApp() {
    await refreshMe();
    $('#auth-screen').classList.add('hidden');
    $('#app').classList.remove('hidden');
    connectSocket();
    const saved = safeJSON(localStorage.getItem(EXAM_KEY));
    if (saved && saved.sessionId && saved.userId === state.user.id && Date.now() - saved.localStart < EXAM_RESUME_MAX_MS) {
      state.exam = saved;
      toast('📌 พบข้อสอบที่ทำค้างไว้ ระบบพากลับมาทำต่อให้แล้ว', 'info', 4500);
      navigate('exam');
      return;
    }
    localStorage.removeItem(EXAM_KEY);
    const hashView = location.hash.replace('#', '');
    navigate(VIEW_TITLES[hashView] && !['exam', 'result'].includes(hashView) ? hashView : 'dashboard');
  }

  function forceLogout(message) {
    state.token = null; state.user = null; state.exam = null;
    localStorage.removeItem(TOKEN_KEY);
    stopRealtime();
    stopTimer();
    showAuth();
    if (message) toast(message, 'error');
  }

  async function logout() {
    const ok = await confirmModal('ออกจากระบบ', '<p>ต้องการออกจากระบบใช่หรือไม่? ความคืบหน้าทั้งหมดถูกบันทึกบนเซิร์ฟเวอร์แล้ว</p>', 'ออกจากระบบ', 'btn-danger');
    if (!ok) return;
    try { await api('/api/auth/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
    localStorage.removeItem(EXAM_KEY);
    forceLogout();
    toast('ออกจากระบบเรียบร้อย แล้วพบกันใหม่ 👋', 'success');
  }

  /* ================================================================ */
  /* Realtime                                                          */
  /* ================================================================ */
  // Node server: Socket.io pushes updates. Cloudflare Workers: poll every few seconds.
  const POLL_MS = 15000;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src;
      el.onload = resolve;
      el.onerror = () => reject(new Error(`load failed: ${src}`));
      document.head.appendChild(el);
    });
  }

  function applyPresence(online, ids) {
    state.online = online;
    state.onlineUserIds = new Set(ids);
    $('#online-count').textContent = fmt(online);
    if (state.view === 'leaderboard') $$('[data-online-user]').forEach((el) => el.classList.toggle('hidden', !state.onlineUserIds.has(Number(el.dataset.onlineUser))));
  }

  function stopRealtime() {
    if (state.socket) { state.socket.disconnect(); state.socket = null; }
    clearInterval(state.pollTimer);
    state.pollTimer = null;
    state.lastActivityId = null;
  }

  async function connectSocket() {
    stopRealtime();
    if (state.meta.realtime === 'socket') {
      try {
        if (typeof io === 'undefined') await loadScript('/socket.io/socket.io.js');
        state.socket = io({ auth: { token: state.token } });
        state.socket.on('presence', (p) => applyPresence(p.online, p.onlineUserIds));
        state.socket.on('leaderboard:update', () => {
          if (state.view === 'leaderboard') loadLeaderboard(false);
        });
        state.socket.on('activity', showActivity);
        return;
      } catch (e) {
        /* fall back to polling */
      }
    }
    startPolling();
  }

  async function pollOnce() {
    if (!state.token || document.hidden) return;
    try {
      const p = await api('/api/presence', { method: 'POST' });
      applyPresence(p.online, p.onlineUserIds);
      if (state.lastActivityId === null) {
        state.lastActivityId = p.latestActivityId; // don't replay old events on first poll
      } else if (p.latestActivityId > state.lastActivityId) {
        const { activity } = await api(`/api/activity?after=${state.lastActivityId}`);
        state.lastActivityId = p.latestActivityId;
        activity.slice(-3).forEach(showActivity);
      }
      if (state.view === 'leaderboard') loadLeaderboard(false);
    } catch (e) { /* temporary network issue: try again next tick */ }
  }

  function startPolling() {
    pollOnce();
    state.pollTimer = setInterval(pollOnce, POLL_MS);
  }

  /* ================================================================ */
  /* Navigation                                                        */
  /* ================================================================ */
  function stopTimer() { if (state.timerId) { clearInterval(state.timerId); state.timerId = null; } }

  function navigate(view) {
    if (state.view === 'exam' && view !== 'exam' && state.exam) trackTime();
    stopTimer();
    document.removeEventListener('keydown', examKeyHandler);
    state.view = view;
    $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === view || (view === 'exam' && b.dataset.view === 'setup') || (view === 'result' && b.dataset.view === 'setup')));
    $('#page-title').textContent = VIEW_TITLES[view] || '';
    $('#sidebar').classList.remove('open');
    if (!['exam', 'result'].includes(view)) history.replaceState(null, '', `#${view}`);
    const el = $('#view');
    el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
    window.scrollTo({ top: 0 });
    const renderers = {
      dashboard: renderDashboard, setup: renderSetup, exam: renderExam, result: renderResult,
      leaderboard: renderLeaderboard, shop: renderShop, profile: renderProfile, history: renderHistory,
      database: renderDatabase, admin: renderAdmin,
    };
    (renderers[view] || renderDashboard)();
  }

  function loadingHTML(text = 'กำลังโหลด...') { return `<div class="empty"><span class="big">⏳</span>${text}</div>`; }
  function errorHTML(msg) { return `<div class="empty"><span class="big">⚠️</span>${esc(msg)}</div>`; }

  function resumeBanner() {
    if (!state.exam) return '';
    const ex = state.exam;
    const answered = Object.keys(ex.mode === 'mock' ? ex.answers : ex.results).length;
    return `<div class="card mb row-between" style="border-color:var(--warning)">
      <div><b>📌 มีข้อสอบที่ทำค้างอยู่</b><div class="muted small">${ex.mode === 'mock' ? 'สอบจำลอง' : 'ฝึกทำโจทย์'} · ทำไปแล้ว ${answered}/${ex.questions.length} ข้อ</div></div>
      <div class="row"><button class="btn btn-ghost btn-sm" data-action="abandon-exam">ยกเลิกชุดนี้</button><button class="btn btn-primary btn-sm" data-action="resume-exam">ทำต่อ ▶</button></div>
    </div>`;
  }

  function bindResumeBanner(root) {
    const r = $('[data-action="resume-exam"]', root);
    if (r) r.addEventListener('click', () => navigate('exam'));
    const a = $('[data-action="abandon-exam"]', root);
    if (a) a.addEventListener('click', abandonExam);
  }

  async function abandonExam() {
    const ex = state.exam;
    if (!ex) return;
    const ok = await confirmModal('ยกเลิกชุดข้อสอบ', ex.mode === 'mock'
      ? '<p>คำตอบในชุดสอบจำลองนี้จะไม่ถูกตรวจและไม่ได้รับรางวัล ต้องการยกเลิกใช่หรือไม่?</p>'
      : '<p>รางวัลจากข้อที่ตอบไปแล้วยังคงอยู่ และระบบจะบันทึกประวัติเฉพาะข้อที่ทำแล้ว</p>', 'ยกเลิกชุดนี้', 'btn-danger');
    if (!ok) return;
    if (ex.mode === 'practice') {
      try { await api(`/api/exam/${ex.sessionId}/finish`, { method: 'POST', body: { timeSpent: ex.timeSpent } }); } catch (e) { /* session may be gone */ }
    }
    clearExam();
    navigate(state.view === 'exam' ? 'setup' : state.view);
  }

  /* ================================================================ */
  /* Dashboard                                                         */
  /* ================================================================ */
  function renderDashboard() {
    const u = state.user;
    const t = titleOf(u.equipped.title);
    const locked = state.meta.titles.filter((x) => !u.unlockedTitles.includes(x.key)).slice(0, 4);
    const recent = state.recentHistory;
    const view = $('#view');
    view.innerHTML = `
      ${resumeBanner()}
      <div class="card hero-card mb">
        ${avatarHTML(u.avatar, u.equipped.frame, 'xl')}
        <div class="grow">
          <div class="muted small">สวัสดี นักปราชญ์ ✨</div>
          <h2>${nameHTML(u.displayName, u.equipped.effect)}</h2>
          <div class="mb">${t ? `${t.icon} ${esc(t.name)}` : ''}</div>
          <div class="row-between small"><span>เลเวล ${u.level}</span><span>${fmt(u.levelProgress.xpIntoLevel)} / ${fmt(u.levelProgress.xpForNext)} XP</span></div>
          <div class="progress"><i style="width:${u.levelProgress.percent}%"></i></div>
          <div class="small muted mt">อีก ${fmt(u.levelProgress.xpForNext - u.levelProgress.xpIntoLevel)} XP จะเลื่อนเป็นเลเวล ${u.level + 1}</div>
        </div>
      </div>

      <div class="grid grid-4 mb">
        <div class="card stat-tile"><span class="icon">⭐</span><span class="label">XP สะสมทั้งหมด</span><span class="value">${fmt(u.xp)}</span></div>
        <div class="card stat-tile"><span class="icon">🪙</span><span class="label">เหรียญนักปราชญ์</span><span class="value">${fmt(u.coins)}</span></div>
        <div class="card stat-tile"><span class="icon">🎯</span><span class="label">ตอบถูก / ความแม่นยำ</span><span class="value">${fmt(u.stats.totalCorrect)} <span class="small muted">(${u.stats.accuracy}%)</span></span></div>
        <div class="card stat-tile"><span class="icon">🏆</span><span class="label">อันดับบนเซิร์ฟเวอร์</span><span class="value">#${fmt(state.rank)}</span></div>
      </div>

      <h3>🚀 เริ่มทำโจทย์ด่วน</h3>
      <div class="grid grid-4 mb">
        ${['math', 'english', 'science', 'all'].map((s) => `
          <div class="card quick-card" data-quick="${s}">
            <span class="icon">${subjectIcon(s)}</span>
            <b>${subjectName(s)}</b>
            <span class="small muted">${s === 'all' ? 'ผสมทุกวิชา ทุกหมวด' : Object.values(state.meta.subjects[s].subcategories).slice(0, 3).join(' · ') + ' ...'}</span>
          </div>`).join('')}
      </div>

      <div class="grid grid-2">
        <div class="card">
          <div class="card-title"><h3>🕘 กิจกรรมล่าสุด</h3><button class="btn btn-sm btn-ghost" data-go="history">ดูทั้งหมด</button></div>
          ${recent.length ? `<div class="list">${recent.map((h) => `
            <div class="list-item clickable" data-history="${h.id}">
              <span style="font-size:1.4rem">${h.mode === 'mock' ? '⏱️' : '📝'}</span>
              <div class="grow"><b>${h.mode === 'mock' ? 'สอบจำลอง' : 'ฝึกทำโจทย์'} · ${subjectName(h.subject)}</b>
                <div class="small muted">${fmtDate(h.created_at)}</div></div>
              <div style="text-align:right"><b>${h.correct_count}/${h.total_questions}</b><div class="small muted">+${fmt(h.xp_earned)} XP</div></div>
            </div>`).join('')}</div>` : '<div class="empty"><span class="big">📭</span>ยังไม่มีประวัติ เริ่มทำโจทย์ชุดแรกกันเลย!</div>'}
        </div>
        <div class="card">
          <div class="card-title"><h3>🎖️ ฉายาที่รอปลดล็อก</h3><button class="btn btn-sm btn-ghost" data-go="profile">ดูทั้งหมด</button></div>
          ${locked.length ? `<div class="list">${locked.map((x) => `
            <div class="list-item"><span style="font-size:1.4rem;filter:grayscale(1)">${x.icon}</span>
              <div class="grow"><b>${esc(x.name)}</b><div class="small muted">${esc(x.requirement)}</div></div></div>`).join('')}</div>`
            : '<div class="empty"><span class="big">👑</span>คุณปลดล็อกฉายาครบทุกอันแล้ว สุดยอด!</div>'}
          <div class="mt small muted">💡 ยิ่งเลือกความยากสูง ยิ่งได้ XP และเหรียญมากขึ้นแบบทวีคูณ</div>
        </div>
      </div>`;
    bindResumeBanner(view);
    $$('[data-quick]', view).forEach((c) => c.addEventListener('click', () => {
      state.setup.subject = c.dataset.quick; state.setup.subcategories = [];
      navigate('setup');
    }));
    $$('[data-go]', view).forEach((b) => b.addEventListener('click', () => navigate(b.dataset.go)));
    $$('[data-history]', view).forEach((b) => b.addEventListener('click', () => openHistory(b.dataset.history)));
  }

  /* ================================================================ */
  /* Exam setup                                                        */
  /* ================================================================ */
  let countTimer = null;
  function saveSetup() { localStorage.setItem(SETUP_KEY, JSON.stringify(state.setup)); }

  function rewardEstimate(s = state.setup) {
    const mult = s.mode === 'mock' ? state.meta.mockMultiplier : 1;
    let xp = 0; let coins = 0; let n = 0;
    for (let d = s.diffMin; d <= s.diffMax; d += 1) { xp += state.meta.rewards[d].xp; coins += state.meta.rewards[d].coins; n += 1; }
    return { xpPer: Math.round((xp / n) * mult), coinsPer: Math.round((coins / n) * mult), maxXp: Math.round((xp / n) * mult * s.count), maxCoins: Math.round((coins / n) * mult * s.count) };
  }

  function renderSetup() {
    const s = state.setup;
    const view = $('#view');
    const subjects = ['all', 'math', 'english', 'science'];
    const levelGroups = {};
    state.meta.educationLevels.forEach((l) => { (levelGroups[l.group] = levelGroups[l.group] || []).push(l); });

    view.innerHTML = `
      ${resumeBanner()}
      <div class="setup-layout">
        <div class="card">
          <div class="setup-section">
            <h4>1️⃣ เลือกโหมด</h4>
            <div class="mode-switch">
              <div class="card mode-card ${s.mode === 'practice' ? 'selected' : ''}" data-mode="practice">
                <span class="icon">📚</span><h3>คลังข้อสอบ (ฝึกทำโจทย์)</h3>
                <p class="small muted">ตอบแล้วรู้ผลทันที พร้อมเฉลยละเอียดทีละขั้นตอนเป็นภาษาไทย เหมาะสำหรับทบทวนบทเรียน</p>
              </div>
              <div class="card mode-card ${s.mode === 'mock' ? 'selected' : ''}" data-mode="mock">
                <span class="icon">⏱️</span><h3>สอบจำลองเสมือนจริง</h3>
                <p class="small muted">จับเวลาถอยหลัง ปักธงข้อที่ไม่มั่นใจ ส่งคำตอบครั้งเดียว พร้อมรายงานวิเคราะห์ผล · รางวัล x${state.meta.mockMultiplier}</p>
              </div>
            </div>
          </div>

          <div class="setup-section">
            <h4>2️⃣ เลือกวิชา</h4>
            <div class="subject-grid">
              ${subjects.map((k) => `<div class="subject-card ${s.subject === k ? 'selected' : ''}" data-subject="${k}"><span class="icon">${subjectIcon(k)}</span>${subjectName(k)}</div>`).join('')}
            </div>
          </div>

          ${s.subject !== 'all' ? `
          <div class="setup-section">
            <h4>3️⃣ เลือกหมวดหมู่ย่อย <span class="small muted">(เลือกได้หลายหมวด)</span></h4>
            <div class="chips-select" id="subcat-chips">
              <button class="chip-toggle ${s.subcategories.length === 0 ? 'selected' : ''}" data-subcat="__all">✅ เลือกทุกหมวด</button>
              ${Object.entries(state.meta.subjects[s.subject].subcategories).map(([k, v]) => `<button class="chip-toggle ${s.subcategories.includes(k) ? 'selected' : ''}" data-subcat="${k}">${esc(v)}</button>`).join('')}
            </div>
          </div>` : ''}

          <div class="setup-section grid grid-2">
            <label class="field"><span>🎒 ระดับการศึกษา</span>
              <select id="sel-level">
                <option value="all">ทุกระดับชั้น</option>
                ${Object.entries(levelGroups).map(([g, items]) => `<optgroup label="${esc(g)}">${items.map((l) => `<option value="${l.key}" ${s.educationLevel === l.key ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</optgroup>`).join('')}
              </select>
            </label>
            <label class="field"><span>📋 ประเภทการสอบ</span>
              <select id="sel-type">
                <option value="all">ทุกประเภทการสอบ</option>
                ${state.meta.examTypes.map((t) => `<option value="${t.key}" ${s.examType === t.key ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
              </select>
            </label>
          </div>

          <div class="setup-section">
            <h4>🎚️ ปรับระดับความยากง่ายอิสระ</h4>
            <div class="diff-display">
              <span>ตั้งแต่ <b id="diff-min-label"></b></span>
              <span>ถึง <b id="diff-max-label"></b></span>
            </div>
            <div class="dual-range">
              <div class="track"></div><div class="track-fill" id="diff-fill"></div>
              <input type="range" min="1" max="10" step="1" id="diff-min" value="${s.diffMin}" aria-label="ความยากต่ำสุด">
              <input type="range" min="1" max="10" step="1" id="diff-max" value="${s.diffMax}" aria-label="ความยากสูงสุด">
            </div>
            <div class="range-scale">${Array.from({ length: 10 }, (_, i) => `<span>${i + 1}</span>`).join('')}</div>
            <div class="diff-presets">
              <button class="btn btn-sm" data-preset="1,3">🌱 พื้นฐาน (1–3)</button>
              <button class="btn btn-sm" data-preset="4,6">📘 ปานกลาง (4–6)</button>
              <button class="btn btn-sm" data-preset="7,8">🔥 ท้าทาย (7–8)</button>
              <button class="btn btn-sm" data-preset="9,10">🌠 โอลิมปิก (9–10)</button>
              <button class="btn btn-sm" data-preset="1,10">🌐 ทุกระดับ (1–10)</button>
            </div>
          </div>

          <div class="setup-section grid grid-2">
            <label class="field"><span>🔢 จำนวนข้อ</span>
              <input type="number" id="inp-count" min="1" max="100" value="${s.count}">
            </label>
            <label class="field ${s.mode === 'mock' ? '' : 'hidden'}" id="field-duration"><span>⏱️ เวลาสอบ (นาที)</span>
              <input type="number" id="inp-duration" min="1" max="300" value="${s.durationMin}">
            </label>
          </div>
        </div>

        <div class="card setup-summary">
          <h3>📋 สรุปชุดข้อสอบ</h3>
          <div class="list small mb" id="setup-summary-list"></div>
          <div class="reward-preview mb" id="reward-preview"></div>
          <div class="small muted mb" id="avail-text">กำลังตรวจสอบจำนวนข้อสอบ...</div>
          <button class="btn btn-primary btn-lg btn-block" id="start-btn">เริ่มทำข้อสอบ 🚀</button>
          <p class="tiny muted mt">หากข้อสอบตรงเงื่อนไขมีไม่พอ ระบบจะผ่อนปรนเงื่อนไขอัตโนมัติ (ประเภทการสอบ → ระดับชั้น → ช่วงความยาก) และแจ้งให้ทราบก่อนเริ่ม</p>
        </div>
      </div>`;

    bindResumeBanner(view);
    $$('[data-mode]', view).forEach((c) => c.addEventListener('click', () => { s.mode = c.dataset.mode; saveSetup(); renderSetup(); }));
    $$('[data-subject]', view).forEach((c) => c.addEventListener('click', () => { s.subject = c.dataset.subject; s.subcategories = []; saveSetup(); renderSetup(); }));
    $$('[data-subcat]', view).forEach((c) => c.addEventListener('click', () => {
      const k = c.dataset.subcat;
      if (k === '__all') s.subcategories = [];
      else if (s.subcategories.includes(k)) s.subcategories = s.subcategories.filter((x) => x !== k);
      else s.subcategories = [...s.subcategories, k];
      const all = Object.keys(state.meta.subjects[s.subject].subcategories);
      if (s.subcategories.length === all.length) s.subcategories = [];
      saveSetup(); renderSetup();
    }));
    $('#sel-level').addEventListener('change', (e) => { s.educationLevel = e.target.value; updateSetupSummary(); });
    $('#sel-type').addEventListener('change', (e) => { s.examType = e.target.value; updateSetupSummary(); });
    const minEl = $('#diff-min'); const maxEl = $('#diff-max');
    const onRange = (which) => {
      let a = Number(minEl.value); let b = Number(maxEl.value);
      if (a > b) { if (which === 'min') b = a; else a = b; minEl.value = a; maxEl.value = b; }
      s.diffMin = a; s.diffMax = b; updateSetupSummary();
    };
    minEl.addEventListener('input', () => onRange('min'));
    maxEl.addEventListener('input', () => onRange('max'));
    $$('[data-preset]', view).forEach((b) => b.addEventListener('click', () => {
      const [a, c] = b.dataset.preset.split(',').map(Number);
      minEl.value = a; maxEl.value = c; s.diffMin = a; s.diffMax = c; updateSetupSummary();
    }));
    $('#inp-count').addEventListener('input', (e) => {
      s.count = Math.min(100, Math.max(1, Number(e.target.value) || 1));
      if (s.mode === 'mock') { s.durationMin = Math.max(5, Math.ceil(s.count * 1.5)); $('#inp-duration').value = s.durationMin; }
      updateSetupSummary();
    });
    $('#inp-duration').addEventListener('input', (e) => { s.durationMin = Math.min(300, Math.max(1, Number(e.target.value) || 1)); updateSetupSummary(); });
    $('#start-btn').addEventListener('click', startExam);
    updateSetupSummary();
  }

  function updateSetupSummary() {
    const s = state.setup;
    saveSetup();
    $('#diff-min-label').textContent = `ระดับ ${s.diffMin} · ${diffLabel(s.diffMin)}`;
    $('#diff-max-label').textContent = `ระดับ ${s.diffMax} · ${diffLabel(s.diffMax)}`;
    const fill = $('#diff-fill');
    fill.style.left = `${((s.diffMin - 1) / 9) * 100}%`;
    fill.style.width = `${((s.diffMax - s.diffMin) / 9) * 100}%`;
    const subs = s.subject === 'all' ? 'ทุกหมวด' : (s.subcategories.length ? s.subcategories.map((c) => subName(s.subject, c)).join(', ') : 'เลือกทุกหมวด');
    $('#setup-summary-list').innerHTML = `
      <div class="row-between"><span class="muted">โหมด</span><b>${s.mode === 'mock' ? '⏱️ สอบจำลอง' : '📚 ฝึกทำโจทย์'}</b></div>
      <div class="row-between"><span class="muted">วิชา</span><b>${subjectIcon(s.subject)} ${subjectName(s.subject)}</b></div>
      <div class="row-between"><span class="muted">หมวดหมู่</span><b style="text-align:right">${esc(subs)}</b></div>
      <div class="row-between"><span class="muted">ระดับชั้น</span><b>${esc(levelName(s.educationLevel))}</b></div>
      <div class="row-between"><span class="muted">ประเภท</span><b style="text-align:right">${esc(typeName(s.examType))}</b></div>
      <div class="row-between"><span class="muted">ความยาก</span><b>${s.diffMin === s.diffMax ? s.diffMin : `${s.diffMin}–${s.diffMax}`}</b></div>
      <div class="row-between"><span class="muted">จำนวน</span><b>${s.count} ข้อ${s.mode === 'mock' ? ` · ${s.durationMin} นาที` : ''}</b></div>`;
    const r = rewardEstimate();
    $('#reward-preview').innerHTML = `
      <div class="reward-box"><span class="small muted">XP/ข้อ</span><b>+${fmt(r.xpPer)}</b></div>
      <div class="reward-box"><span class="small muted">เหรียญ/ข้อ</span><b>+${fmt(r.coinsPer)}</b></div>
      <div class="reward-box"><span class="small muted">สูงสุด</span><b>${fmt(r.maxXp)}</b><span class="tiny muted">XP</span></div>`;
    clearTimeout(countTimer);
    countTimer = setTimeout(async () => {
      const qs = new URLSearchParams({ subject: s.subject, subcategories: s.subcategories.join(','), educationLevel: s.educationLevel, examType: s.examType, diffMin: s.diffMin, diffMax: s.diffMax });
      try {
        const c = await api(`/api/questions/count?${qs}`);
        const el = $('#avail-text');
        if (!el) return;
        el.innerHTML = c.exact >= s.count
          ? `✅ มีข้อสอบตรงเงื่อนไข <b>${fmt(c.exact)}</b> ข้อ`
          : `⚠️ ตรงเงื่อนไขทุกข้อ <b>${fmt(c.exact)}</b> ข้อ · ในวิชา/หมวดนี้มีทั้งหมด <b>${fmt(c.available)}</b> ข้อ ระบบจะผ่อนปรนเงื่อนไขให้อัตโนมัติ`;
      } catch (e) { /* ignore */ }
    }, 250);
  }

  async function startExam() {
    if (state.exam) {
      const ok = await confirmModal('เริ่มชุดใหม่?', '<p>คุณมีข้อสอบที่ทำค้างอยู่ การเริ่มชุดใหม่จะยกเลิกชุดเดิม ต้องการดำเนินการต่อหรือไม่?</p>', 'เริ่มชุดใหม่');
      if (!ok) return;
      if (state.exam.mode === 'practice') { try { await api(`/api/exam/${state.exam.sessionId}/finish`, { method: 'POST', body: { timeSpent: state.exam.timeSpent } }); } catch (e) { /* ignore */ } }
      clearExam();
    }
    const btn = $('#start-btn');
    btn.disabled = true; btn.textContent = 'กำลังจัดชุดข้อสอบ...';
    try {
      const data = await api('/api/exam/start', { method: 'POST', body: state.setup });
      state.exam = {
        ...data,
        userId: state.user.id,
        index: 0,
        answers: {},
        results: {},
        flagged: [],
        timeSpent: {},
        earned: { xp: 0, coins: 0 },
        localStart: Date.now(),
        enteredAt: Date.now(),
      };
      saveExam();
      if (data.notes && data.notes.length) toast(`ℹ️ ปรับเงื่อนไขอัตโนมัติ: ${esc(data.notes.join(' · '))}`, 'info', 6000);
      navigate('exam');
    } catch (err) {
      toast(esc(err.message), 'error');
      btn.disabled = false; btn.textContent = 'เริ่มทำข้อสอบ 🚀';
    }
  }

  /* ================================================================ */
  /* Exam engine                                                       */
  /* ================================================================ */
  function saveExam() { if (state.exam) localStorage.setItem(EXAM_KEY, JSON.stringify(state.exam)); }
  function clearExam() { state.exam = null; localStorage.removeItem(EXAM_KEY); stopTimer(); }

  function trackTime() {
    const ex = state.exam;
    if (!ex) return;
    const q = ex.questions[ex.index];
    const now = Date.now();
    if (q && !(ex.mode === 'practice' && ex.results[q.id] && ex.results[q.id].locked)) {
      ex.timeSpent[q.id] = Math.round(((ex.timeSpent[q.id] || 0) + (now - ex.enteredAt) / 1000) * 10) / 10;
    }
    ex.enteredAt = now;
    saveExam();
  }

  function goTo(index) {
    const ex = state.exam;
    if (index < 0 || index >= ex.questions.length) return;
    trackTime();
    ex.index = index;
    saveExam();
    renderExam();
  }

  function questionCardHTML(q, idx, total) {
    return `
      <div class="question-meta">
        <span class="question-no">ข้อ ${idx + 1} / ${total}</span>
        <span class="badge">${subjectIcon(q.subject)} ${esc(subjectName(q.subject))} · ${esc(subName(q.subject, q.subcategory))}</span>
        <span class="badge ${diffBadgeClass(q.difficulty)}">ระดับ ${q.difficulty} · ${esc(diffLabel(q.difficulty))}</span>
        <span class="badge badge-muted">${esc(levelName(q.educationLevel))}</span>
        <span class="badge badge-muted">${esc(typeName(q.examType))}</span>
      </div>
      ${q.passage ? `<div class="passage"><span class="passage-label">📖 อ่านบทความต่อไปนี้แล้วตอบคำถาม</span>${esc(q.passage)}</div>` : ''}
      <div class="question-text">${esc(q.text)}</div>`;
  }

  const choiceLetter = (q, i) => (q.subject === 'english' ? LETTERS_EN[i] : LETTERS[i]);

  function renderExam() {
    const ex = state.exam;
    if (!ex) { navigate('setup'); return; }
    document.removeEventListener('keydown', examKeyHandler);
    document.addEventListener('keydown', examKeyHandler);
    if (ex.mode === 'mock') renderMock(); else renderPractice();
  }

  /* ---------------- Practice mode ---------------- */
  function renderPractice() {
    const ex = state.exam;
    const q = ex.questions[ex.index];
    const res = ex.results[q.id];
    const answeredCount = Object.keys(ex.results).length;
    const correctCount = Object.values(ex.results).filter((r) => r.correct).length;
    const isLast = ex.index === ex.questions.length - 1;
    const view = $('#view');

    view.innerHTML = `
      <div class="exam-header">
        <div>
          <h2 style="margin:0">📚 โหมดฝึกทำโจทย์</h2>
          <div class="small muted">ตอบแล้วรู้ผลทันที พร้อมเฉลยละเอียด</div>
        </div>
        <div class="row">
          <span class="chip">✅ ถูก ${correctCount}/${answeredCount}</span>
          <span class="chip chip-level">+${fmt(ex.earned.xp)} XP</span>
          <span class="chip chip-coins">+${fmt(ex.earned.coins)} 🪙</span>
          <button class="btn btn-sm" id="finish-practice">🏁 จบการฝึก</button>
        </div>
      </div>
      ${ex.notes && ex.notes.length ? `<div class="notes-box">ℹ️ ระบบปรับเงื่อนไขอัตโนมัติ: ${esc(ex.notes.join(' · '))}</div>` : ''}
      <div class="progress sm mb"><i style="width:${(answeredCount / ex.questions.length) * 100}%"></i></div>
      <div class="exam-layout">
        <div class="card">
          ${questionCardHTML(q, ex.index, ex.questions.length)}
          <div class="choices">
            ${q.choices.map((c, i) => {
              let cls = '';
              if (res) {
                if (i === res.correctIndex) cls = 'correct';
                else if (i === res.choice) cls = 'wrong';
              }
              return `<button class="choice ${cls}" data-choice="${i}" ${res ? 'disabled' : ''}><span class="letter">${choiceLetter(q, i)}</span><span>${esc(c)}</span></button>`;
            }).join('')}
          </div>
          ${res ? `
            <div class="feedback ${res.correct ? 'ok' : 'bad'}">
              <h4>${res.correct ? `🎉 ถูกต้อง! ได้รับ +${res.xpGained} XP และ +${res.coinsGained} เหรียญ` : `❌ ยังไม่ถูก คำตอบที่ถูกคือข้อ ${choiceLetter(q, res.correctIndex)} (+${res.xpGained} XP สำหรับความพยายาม)`}</h4>
              <b>📝 เฉลยและวิธีคิดทีละขั้นตอน</b>
              <div class="explanation">${esc(res.explanation)}</div>
            </div>` : '<p class="small muted mt">💡 คีย์ลัด: กด 1–4 หรือ A–D เพื่อเลือกคำตอบ · ← → เพื่อเปลี่ยนข้อ</p>'}
          <div class="exam-nav">
            <button class="btn" id="prev-q" ${ex.index === 0 ? 'disabled' : ''}>← ข้อก่อนหน้า</button>
            ${isLast
              ? `<button class="btn btn-primary" id="finish-practice-2">🏁 ดูสรุปผลการฝึก</button>`
              : `<button class="btn ${res ? 'btn-primary' : ''}" id="next-q">${res ? 'ข้อถัดไป →' : 'ข้ามข้อนี้ →'}</button>`}
          </div>
        </div>
        <div class="side-sticky">
          <div class="card">
            <h3>🗺️ แผงข้อสอบ</h3>
            <div class="palette">
              ${ex.questions.map((qq, i) => {
                const r = ex.results[qq.id];
                return `<button data-goto="${i}" class="${i === ex.index ? 'current' : ''} ${r ? (r.correct ? 'p-correct' : 'p-wrong') : ''}">${i + 1}</button>`;
              }).join('')}
            </div>
            <div class="legend"><span><i style="background:var(--success-soft);border-color:var(--success)"></i>ถูก</span><span><i style="background:var(--danger-soft);border-color:var(--danger)"></i>ผิด</span><span><i></i>ยังไม่ทำ</span></div>
          </div>
          <div class="card small">
            <b>🎁 รางวัลข้อนี้</b>
            <div class="muted">ตอบถูก: +${state.meta.rewards[q.difficulty].xp} XP · +${state.meta.rewards[q.difficulty].coins} เหรียญ</div>
          </div>
        </div>
      </div>`;

    $$('[data-choice]', view).forEach((b) => b.addEventListener('click', () => answerPractice(Number(b.dataset.choice), b)));
    $$('[data-goto]', view).forEach((b) => b.addEventListener('click', () => goTo(Number(b.dataset.goto))));
    $('#prev-q').addEventListener('click', () => goTo(ex.index - 1));
    const next = $('#next-q'); if (next) next.addEventListener('click', () => goTo(ex.index + 1));
    $('#finish-practice').addEventListener('click', finishPractice);
    const f2 = $('#finish-practice-2'); if (f2) f2.addEventListener('click', finishPractice);
  }

  let answering = false;
  async function answerPractice(choice, btn) {
    const ex = state.exam;
    const q = ex.questions[ex.index];
    if (answering || ex.results[q.id]) return;
    answering = true;
    $$('.choice').forEach((b) => { b.disabled = true; });
    btn.classList.add('selected');
    trackTime();
    try {
      const r = await api(`/api/exam/${ex.sessionId}/answer`, { method: 'POST', body: { questionId: q.id, choice } });
      ex.results[q.id] = { ...r, choice, locked: true, user: undefined };
      ex.answers[q.id] = choice;
      ex.earned.xp += r.xpGained; ex.earned.coins += r.coinsGained;
      saveExam();
      setUser(r.user);
      floatReward(r.correct ? `+${r.xpGained} XP  +${r.coinsGained} 🪙` : `+${r.xpGained} XP`, btn);
      renderPractice();
      celebrate(r);
    } catch (err) {
      toast(esc(err.message), 'error');
      if (err.status === 404) { clearExam(); navigate('setup'); } else renderPractice();
    } finally {
      answering = false;
    }
  }

  async function finishPractice() {
    const ex = state.exam;
    const answered = Object.keys(ex.results).length;
    if (answered < ex.questions.length) {
      const ok = await confirmModal('จบการฝึก?', `<p>คุณทำไปแล้ว ${answered} จาก ${ex.questions.length} ข้อ ระบบจะสรุปผลเฉพาะข้อที่ทำแล้ว</p>`, 'จบและดูสรุปผล');
      if (!ok) return;
    }
    trackTime();
    try {
      const r = await api(`/api/exam/${ex.sessionId}/finish`, { method: 'POST', body: { timeSpent: ex.timeSpent } });
      clearExam();
      if (r.user) setUser(r.user);
      refreshMe().catch(() => {});
      if (!r.report) { toast('ยังไม่ได้ตอบข้อใดเลย จึงไม่มีการบันทึกผล', 'info'); navigate('setup'); return; }
      state.lastResult = { report: r.report, xpEarned: r.xpEarned, coinsEarned: r.coinsEarned, mode: 'practice', createdAt: new Date().toISOString(), fresh: true };
      navigate('result');
    } catch (err) {
      toast(esc(err.message), 'error');
      if (err.status === 404 || err.status === 409) { clearExam(); navigate('setup'); }
    }
  }

  /* ---------------- Mock exam mode ---------------- */
  function mockRemaining() {
    const ex = state.exam;
    return ex.timeLimitSec - (Date.now() - ex.localStart) / 1000;
  }

  function renderMock() {
    const ex = state.exam;
    const q = ex.questions[ex.index];
    const chosen = ex.answers[q.id];
    const flagged = ex.flagged.includes(q.id);
    const answeredCount = Object.keys(ex.answers).length;
    const view = $('#view');

    view.innerHTML = `
      <div class="exam-header">
        <div>
          <h2 style="margin:0">⏱️ สอบจำลองเสมือนจริง</h2>
          <div class="small muted">ตอบแล้ว ${answeredCount}/${ex.questions.length} ข้อ · ปักธง ${ex.flagged.length} ข้อ</div>
        </div>
        <div class="row">
          <span class="timer" id="timer">--:--</span>
          <button class="btn btn-primary" id="submit-mock">📤 ส่งคำตอบ</button>
        </div>
      </div>
      ${ex.notes && ex.notes.length ? `<div class="notes-box">ℹ️ ระบบปรับเงื่อนไขอัตโนมัติ: ${esc(ex.notes.join(' · '))}</div>` : ''}
      <div class="exam-layout">
        <div class="card">
          ${questionCardHTML(q, ex.index, ex.questions.length)}
          <div class="choices">
            ${q.choices.map((c, i) => `<button class="choice ${chosen === i ? 'selected' : ''}" data-choice="${i}"><span class="letter">${choiceLetter(q, i)}</span><span>${esc(c)}</span></button>`).join('')}
          </div>
          <div class="exam-nav">
            <button class="btn" id="prev-q" ${ex.index === 0 ? 'disabled' : ''}>← ก่อนหน้า</button>
            <div class="row">
              <button class="btn flag-btn ${flagged ? 'active' : ''}" id="flag-q">🚩 ${flagged ? 'ยกเลิกปักธง' : 'ปักธงไว้ทบทวน'}</button>
              ${chosen !== undefined ? '<button class="btn btn-ghost" id="clear-q">ล้างคำตอบ</button>' : ''}
            </div>
            ${ex.index === ex.questions.length - 1
              ? '<button class="btn btn-primary" id="submit-mock-2">📤 ส่งคำตอบ</button>'
              : '<button class="btn btn-primary" id="next-q">ถัดไป →</button>'}
          </div>
          <p class="tiny muted mt">💡 คีย์ลัด: 1–4 / A–D เลือกคำตอบ · ← → เปลี่ยนข้อ · F ปักธง</p>
        </div>
        <div class="side-sticky">
          <div class="card">
            <h3>🗺️ แผงนำทางข้อสอบ</h3>
            <div class="palette">
              ${ex.questions.map((qq, i) => `<button data-goto="${i}" class="${i === ex.index ? 'current' : ''} ${ex.answers[qq.id] !== undefined ? 'answered' : ''} ${ex.flagged.includes(qq.id) ? 'flagged' : ''}">${i + 1}</button>`).join('')}
            </div>
            <div class="legend"><span><i class="l-answered"></i>ตอบแล้ว</span><span><i></i>ยังไม่ตอบ</span><span>🚩 ปักธง</span></div>
          </div>
          <div class="card small">
            <b>📏 กติกาการสอบ</b>
            <ul style="padding-left:1.1rem;margin:0.4rem 0 0" class="muted">
              <li>เปลี่ยนคำตอบได้ตลอดจนกว่าจะส่ง</li>
              <li>เมื่อหมดเวลา ระบบจะส่งคำตอบให้อัตโนมัติ</li>
              <li>ได้รางวัล x${state.meta.mockMultiplier} และโบนัสตามคะแนน</li>
            </ul>
          </div>
        </div>
      </div>`;

    $$('[data-choice]', view).forEach((b) => b.addEventListener('click', () => selectMock(Number(b.dataset.choice))));
    $$('[data-goto]', view).forEach((b) => b.addEventListener('click', () => goTo(Number(b.dataset.goto))));
    $('#prev-q').addEventListener('click', () => goTo(ex.index - 1));
    const next = $('#next-q'); if (next) next.addEventListener('click', () => goTo(ex.index + 1));
    $('#flag-q').addEventListener('click', toggleFlag);
    const clr = $('#clear-q'); if (clr) clr.addEventListener('click', () => { delete ex.answers[q.id]; saveExam(); renderMock(); });
    $('#submit-mock').addEventListener('click', () => submitMock(false));
    const s2 = $('#submit-mock-2'); if (s2) s2.addEventListener('click', () => submitMock(false));
    startTimer();
  }

  function selectMock(i) {
    const ex = state.exam;
    const q = ex.questions[ex.index];
    if (i >= q.choices.length) return;
    ex.answers[q.id] = i;
    saveExam();
    renderMock();
  }

  function toggleFlag() {
    const ex = state.exam;
    const id = ex.questions[ex.index].id;
    ex.flagged = ex.flagged.includes(id) ? ex.flagged.filter((x) => x !== id) : [...ex.flagged, id];
    saveExam();
    renderMock();
  }

  function startTimer() {
    stopTimer();
    const tick = () => {
      const el = $('#timer');
      if (!el || !state.exam) { stopTimer(); return; }
      const rem = mockRemaining();
      el.textContent = fmtTime(rem);
      el.classList.toggle('warn', rem <= 300 && rem > 60);
      el.classList.toggle('danger', rem <= 60);
      if (rem <= 0) { stopTimer(); submitMock(true); }
    };
    tick();
    state.timerId = setInterval(tick, 1000);
  }

  let submitting = false;
  async function submitMock(auto) {
    const ex = state.exam;
    if (!ex || submitting) return;
    if (!auto) {
      const unanswered = ex.questions.length - Object.keys(ex.answers).length;
      const ok = await confirmModal('ยืนยันการส่งคำตอบ', `
        <p>เมื่อส่งแล้วจะไม่สามารถแก้ไขคำตอบได้อีก</p>
        <div class="list small">
          <div class="row-between"><span>ตอบแล้ว</span><b>${ex.questions.length - unanswered} ข้อ</b></div>
          <div class="row-between"><span>ยังไม่ได้ตอบ</span><b style="color:var(--danger)">${unanswered} ข้อ</b></div>
          <div class="row-between"><span>ปักธงไว้</span><b style="color:var(--warning)">${ex.flagged.length} ข้อ</b></div>
          <div class="row-between"><span>เวลาคงเหลือ</span><b>${fmtTime(mockRemaining())}</b></div>
        </div>`, 'ส่งคำตอบ');
      if (!ok || !state.exam) return;
    } else {
      $('#modal-root').innerHTML = '';
      toast('⏰ หมดเวลา! ระบบส่งคำตอบให้อัตโนมัติ', 'info');
    }
    submitting = true;
    trackTime();
    stopTimer();
    try {
      const r = await api(`/api/exam/${ex.sessionId}/submit`, { method: 'POST', body: { answers: ex.answers, timeSpent: ex.timeSpent, flagged: ex.flagged } });
      clearExam();
      setUser(r.user);
      refreshMe().catch(() => {});
      state.lastResult = { report: r.report, xpEarned: r.xpEarned, coinsEarned: r.coinsEarned, mode: 'mock', createdAt: new Date().toISOString(), fresh: true };
      navigate('result');
      celebrate(r);
    } catch (err) {
      toast(esc(err.message), 'error');
      if (err.status === 404 || err.status === 409) { clearExam(); navigate('setup'); } else startTimer();
    } finally {
      submitting = false;
    }
  }

  function examKeyHandler(e) {
    if (state.view !== 'exam' || !state.exam) return;
    if (e.target.matches('input, textarea, select') || $('#modal-root').children.length) return;
    const ex = state.exam;
    const keyMap = { 1: 0, 2: 1, 3: 2, 4: 3, 5: 4, a: 0, b: 1, c: 2, d: 3, e: 4 };
    const k = e.key.toLowerCase();
    if (k === 'arrowright') { goTo(ex.index + 1); e.preventDefault(); } else if (k === 'arrowleft') { goTo(ex.index - 1); e.preventDefault(); } else if (k === 'f' && ex.mode === 'mock') toggleFlag();
    else if (Object.prototype.hasOwnProperty.call(keyMap, k)) {
      const btn = $(`[data-choice="${keyMap[k]}"]`);
      if (btn && !btn.disabled) btn.click();
    }
  }

  /* ================================================================ */
  /* Results & analytics                                               */
  /* ================================================================ */
  function renderResult() {
    const view = $('#view');
    const res = state.lastResult;
    if (!res || !res.report) { navigate('history'); return; }
    const rep = res.report;
    const s = rep.summary;
    const grade = s.percent >= 90 ? ['🏆', 'ยอดเยี่ยม! ระดับปราชญ์ตัวจริง'] : s.percent >= 75 ? ['🌟', 'ดีมาก! เข้าใจเนื้อหาอย่างแน่นแฟ้น'] : s.percent >= 50 ? ['👍', 'ผ่านเกณฑ์ ลองทบทวนข้อที่ผิดอีกนิด'] : ['💪', 'อย่าเพิ่งท้อ! อ่านเฉลยแล้วลองใหม่อีกครั้ง'];
    const maxTime = Math.max(1, ...rep.questions.map((q) => q.timeSpent));
    const weakest = [...rep.bySubcategory].sort((a, b) => a.percent - b.percent)[0];

    view.innerHTML = `
      <div class="card mb">
        <div class="result-hero">
          <div class="score-ring" style="--p:${s.percent}"><div><b>${s.percent}%</b><span class="small muted">${s.correct}/${s.total} ข้อ</span></div></div>
          <div>
            <span class="badge">${res.mode === 'mock' ? '⏱️ สอบจำลอง' : '📚 ฝึกทำโจทย์'}</span>
            <span class="small muted"> ${fmtDate(res.createdAt)}</span>
            <h2 class="mt">${grade[0]} ${grade[1]}</h2>
            <div class="row mb">
              <span class="chip chip-level">+${fmt(res.xpEarned)} XP</span>
              <span class="chip chip-coins">+${fmt(res.coinsEarned)} เหรียญ</span>
              <span class="chip">🎯 คะแนนถ่วงความยาก ${fmt(s.points)} / ${fmt(s.maxPoints)}</span>
            </div>
            ${rep.rewards && rep.rewards.bonus ? `<div class="small muted">โบนัส: เหรียญตามคะแนน +${rep.rewards.bonus.completionCoins}${rep.rewards.bonus.perfectXp ? ` · ทำได้เต็ม! XP โบนัส +${rep.rewards.bonus.perfectXp}` : ''} · ตัวคูณสอบจำลอง x${rep.rewards.multiplier}</div>` : ''}
            ${weakest && weakest.percent < 100 ? `<div class="small mt">📌 หมวดที่ควรทบทวน: <b>${esc(weakest.name)}</b> (ถูก ${weakest.percent}%)</div>` : ''}
          </div>
        </div>
      </div>

      <div class="grid grid-4 mb">
        <div class="card stat-tile"><span class="label">✅ ตอบถูก</span><span class="value" style="color:var(--success)">${s.correct}</span></div>
        <div class="card stat-tile"><span class="label">❌ ตอบผิด</span><span class="value" style="color:var(--danger)">${s.wrong}</span></div>
        <div class="card stat-tile"><span class="label">⭕ ไม่ได้ตอบ</span><span class="value">${s.unanswered}</span></div>
        <div class="card stat-tile"><span class="label">⏱️ เวลาที่ใช้${s.timeLimitSec ? ` / ${fmtDuration(s.timeLimitSec)}` : ''}</span><span class="value">${fmtTime(s.timeSpentSec)}</span><span class="tiny muted">เฉลี่ย ${fmtDuration(s.avgTimePerQuestion)} ต่อข้อ</span></div>
      </div>

      <div class="grid grid-2 mb">
        <div class="card">
          <h3>📊 คะแนนแยกตามหมวดหมู่ย่อย</h3>
          ${rep.bySubcategory.map((b) => `
            <div class="bar-row">
              <span>${subjectIcon(b.subject)} ${esc(b.name)}</span>
              <div class="progress ${b.percent >= 75 ? 'success' : b.percent >= 50 ? 'warning' : 'danger'}"><i style="width:${b.percent}%"></i></div>
              <span class="right">${b.correct}/${b.total}</span>
            </div>
            <div class="tiny muted" style="margin:-0.4rem 0 0.6rem">ความแม่นยำ ${b.percent}% · เวลาเฉลี่ย ${fmtDuration(b.avgTime)}/ข้อ</div>`).join('')}
        </div>
        <div class="card">
          <h3>🎚️ ความแม่นยำตามระดับความยาก</h3>
          ${rep.byDifficulty.map((d) => {
            const p = Math.round((d.correct / d.total) * 100);
            return `<div class="bar-row"><span>ระดับ ${d.difficulty} · ${esc(diffLabel(d.difficulty))}</span><div class="progress ${p >= 75 ? 'success' : p >= 50 ? 'warning' : 'danger'}"><i style="width:${p}%"></i></div><span class="right">${d.correct}/${d.total}</span></div>`;
          }).join('')}
        </div>
      </div>

      <div class="card mb">
        <h3>⏳ เวลาที่ใช้ในแต่ละข้อ</h3>
        <div class="time-chart">
          ${rep.questions.map((q) => `<div class="bar ${q.chosen === null ? 'skip' : (q.correct ? '' : 'wrong')}" style="height:${Math.max(4, (q.timeSpent / maxTime) * 100)}%" title="ข้อ ${q.no}: ${fmtDuration(q.timeSpent)} · ${q.chosen === null ? 'ไม่ได้ตอบ' : q.correct ? 'ถูก' : 'ผิด'}"></div>`).join('')}
        </div>
        <div class="legend"><span><i style="background:var(--primary)"></i>ตอบถูก</span><span><i style="background:var(--danger)"></i>ตอบผิด</span><span><i style="background:var(--text-muted)"></i>ไม่ได้ตอบ</span><span>ข้อที่ใช้เวลานานที่สุด: ${fmtDuration(maxTime)}</span></div>
      </div>

      ${rep.notes && rep.notes.length ? `<div class="notes-box">ℹ️ ${esc(rep.notes.join(' · '))}</div>` : ''}

      <div class="card mb">
        <div class="card-title">
          <h3>🔍 ทบทวนคำตอบและเฉลยละเอียด</h3>
          <div class="tabs" id="review-tabs">
            <button class="tab active" data-filter="all">ทั้งหมด</button>
            <button class="tab" data-filter="wrong">ตอบผิด</button>
            <button class="tab" data-filter="correct">ตอบถูก</button>
            <button class="tab" data-filter="skip">ไม่ได้ตอบ</button>
            ${res.mode === 'mock' ? '<button class="tab" data-filter="flagged">ปักธง</button>' : ''}
          </div>
        </div>
        <div id="review-list"></div>
      </div>

      <div class="row" style="justify-content:center">
        <button class="btn" data-go="dashboard">🏠 กลับแดชบอร์ด</button>
        <button class="btn" data-go="history">📊 ประวัติการสอบ</button>
        <button class="btn btn-primary" id="again-btn">🔁 ทำชุดใหม่ด้วยเงื่อนไขเดิม</button>
      </div>`;

    const renderReview = (filter) => {
      const list = rep.questions.filter((q) => filter === 'all'
        || (filter === 'wrong' && q.chosen !== null && !q.correct)
        || (filter === 'correct' && q.correct)
        || (filter === 'skip' && q.chosen === null)
        || (filter === 'flagged' && q.flagged));
      $('#review-list').innerHTML = list.length ? list.map((q) => `
        <div class="review-item ${q.chosen === null ? 'skip' : q.correct ? 'ok' : 'bad'}">
          <div class="row-between">
            <b>ข้อ ${q.no} ${q.flagged ? '🚩' : ''} ${q.chosen === null ? '⭕ ไม่ได้ตอบ' : q.correct ? '✅ ถูก' : '❌ ผิด'}</b>
            <div class="row"><span class="badge">${esc(subName(q.subject, q.subcategory))}</span><span class="badge ${diffBadgeClass(q.difficulty)}">ระดับ ${q.difficulty}</span><span class="badge badge-muted">⏱️ ${fmtDuration(q.timeSpent)}</span></div>
          </div>
          ${q.passage ? `<details class="mt"><summary>📖 ดูบทความ</summary><div class="passage mt">${esc(q.passage)}</div></details>` : ''}
          <div class="pre mt">${esc(q.text)}</div>
          <ul class="review-choices">
            ${q.choices.map((c, i) => `<li class="${i === q.correctIndex ? 'correct' : (i === q.chosen ? 'wrong' : '')}">${choiceLetter(q, i)}. ${esc(c)} ${i === q.correctIndex ? '✔' : ''}${i === q.chosen && i !== q.correctIndex ? ' (คำตอบของคุณ)' : ''}</li>`).join('')}
          </ul>
          <details ${q.correct ? '' : 'open'}><summary>📝 เฉลยและวิธีคิด</summary><div class="explanation">${esc(q.explanation)}</div></details>
        </div>`).join('') : '<div class="empty">ไม่มีข้อในหมวดนี้</div>';
    };
    renderReview('all');
    $$('#review-tabs .tab').forEach((t) => t.addEventListener('click', () => {
      $$('#review-tabs .tab').forEach((x) => x.classList.toggle('active', x === t));
      renderReview(t.dataset.filter);
    }));
    $$('[data-go]', view).forEach((b) => b.addEventListener('click', () => navigate(b.dataset.go)));
    $('#again-btn').addEventListener('click', () => {
      if (rep.config) {
        state.setup = { ...state.setup, ...rep.config, mode: res.mode, count: rep.config.count || state.setup.count };
        saveSetup();
      }
      navigate('setup');
    });
  }

  /* ================================================================ */
  /* Leaderboard                                                       */
  /* ================================================================ */
  const LB_SORTS = {
    xp: { label: '⭐ XP รวม', value: (e) => `${fmt(e.xp)} XP` },
    level: { label: '📈 เลเวล', value: (e) => `Lv. ${e.level}` },
    hardest: { label: '🔥 ความยากสูงสุดที่พิชิต', value: (e) => (e.hardestCleared ? `ระดับ ${e.hardestCleared}` : '-') },
    mock: { label: '📝 คะแนนสอบจำลองสูงสุด', value: (e) => `${fmt(e.bestMockPoints)} คะแนน` },
  };

  function renderLeaderboard() {
    $('#view').innerHTML = `
      <div class="row-between mb">
        <div class="tabs" id="lb-tabs">${Object.entries(LB_SORTS).map(([k, v]) => `<button class="tab ${state.leaderboardSort === k ? 'active' : ''}" data-sort="${k}">${v.label}</button>`).join('')}</div>
        <span class="small muted">🔴 ${state.meta.realtime === 'socket' ? 'อัปเดตแบบเรียลไทม์' : 'อัปเดตอัตโนมัติทุก 15 วินาที'}</span>
      </div>
      <div id="lb-content">${loadingHTML()}</div>`;
    $$('#lb-tabs .tab').forEach((t) => t.addEventListener('click', () => {
      state.leaderboardSort = t.dataset.sort;
      $$('#lb-tabs .tab').forEach((x) => x.classList.toggle('active', x === t));
      loadLeaderboard(true);
    }));
    loadLeaderboard(true);
  }

  function lbUserHTML(e, size = 'sm') {
    return `<div class="lb-user">
      ${avatarHTML(e.avatar, e.frame, size)}
      <div class="info">
        <div>${nameHTML(e.displayName, e.effect)} <span class="online-dot ${state.onlineUserIds.has(e.id) ? '' : 'hidden'}" data-online-user="${e.id}" title="ออนไลน์"></span>${e.role === 'admin' ? ' <span class="badge badge-muted">ผู้ดูแล</span>' : ''}</div>
        <div class="title">${e.title ? `${e.title.icon} ${esc(e.title.name)}` : ''}</div>
      </div>
    </div>`;
  }

  async function loadLeaderboard(showLoading) {
    const box = $('#lb-content');
    if (!box) return;
    if (showLoading) box.innerHTML = loadingHTML();
    try {
      const data = await api(`/api/leaderboard?sort=${state.leaderboardSort}`);
      if (state.view !== 'leaderboard') return;
      state.onlineUserIds = new Set(data.onlineUserIds);
      const sort = LB_SORTS[data.sort];
      const top = data.entries.slice(0, 3);
      const medals = ['🥇', '🥈', '🥉'];
      const order = [1, 0, 2];
      box.innerHTML = `
        ${top.length ? `<div class="podium">${order.filter((i) => top[i]).map((i) => `
          <div class="card podium-spot ${i === 0 ? 'first' : ''}">
            <span class="medal">${medals[i]}</span>
            ${avatarHTML(top[i].avatar, top[i].frame, i === 0 ? 'xl' : 'lg')}
            <div class="mt">${nameHTML(top[i].displayName, top[i].effect)}</div>
            <div class="small muted">${top[i].title ? `${top[i].title.icon} ${esc(top[i].title.name)}` : ''}</div>
            <div class="stat mt">${sort.value(top[i])}</div>
            ${top[i].theme ? `<span class="theme-badge">${esc(top[i].theme.icon)} ${esc(top[i].theme.name)}</span>` : ''}
          </div>`).join('')}</div>` : ''}
        <div class="card table-scroll">
          <table class="lb-table">
            <thead><tr><th>อันดับ</th><th>ผู้เล่น</th><th>เลเวล</th><th>XP</th><th class="lb-hide-sm">ความยากสูงสุด</th><th class="lb-hide-sm">สอบจำลองสูงสุด</th><th class="lb-hide-sm">ความแม่นยำ</th><th class="lb-hide-sm">ธีม</th></tr></thead>
            <tbody>${data.entries.map((e) => `
              <tr class="${e.id === state.user.id ? 'me' : ''}">
                <td>${e.rank <= 3 ? medals[e.rank - 1] : e.rank}</td>
                <td>${lbUserHTML(e)}</td>
                <td><b>${e.level}</b></td>
                <td>${fmt(e.xp)}</td>
                <td class="lb-hide-sm">${e.hardestCleared ? `<span class="badge ${diffBadgeClass(e.hardestCleared)}">ระดับ ${e.hardestCleared}</span>` : '-'}</td>
                <td class="lb-hide-sm">${e.bestMockPoints ? `${fmt(e.bestMockPoints)} <span class="tiny muted">(${e.bestMockPercent}%)</span>` : '-'}</td>
                <td class="lb-hide-sm">${e.accuracy}%</td>
                <td class="lb-hide-sm">${e.theme ? `<span class="theme-badge">${esc(e.theme.icon)} ${esc(e.theme.name)}</span>` : ''}</td>
              </tr>`).join('')}</tbody>
          </table>
        </div>`;
    } catch (err) {
      box.innerHTML = errorHTML(err.message);
    }
  }

  /* ================================================================ */
  /* Shop                                                              */
  /* ================================================================ */
  async function renderShop() {
    const view = $('#view');
    view.innerHTML = loadingHTML('กำลังเปิดร้านค้า...');
    try {
      state.shop = await api('/api/shop');
      if (state.view === 'shop') drawShop();
    } catch (err) {
      view.innerHTML = errorHTML(err.message);
    }
  }

  const equippedKeyFor = (cat) => state.user.equipped[cat];

  function shopPreviewHTML(it) {
    const u = state.user;
    if (it.category === 'theme') {
      return `<div class="shop-preview theme-preview" data-theme="${esc(it.key)}"><div class="theme-mini"><div class="m-side"></div><div class="m-main"><div class="m-card"><span class="m-icon">${esc(it.preview)}</span>ข้อ 1</div><div class="m-card"><span class="m-btn"></span></div></div></div></div>`;
    }
    if (it.category === 'frame') return `<div class="shop-preview plain">${avatarHTML(u.avatar, it.key, 'lg')}</div>`;
    if (it.category === 'effect') return `<div class="shop-preview plain"><span class="name-preview">${nameHTML(u.displayName, it.key)}</span></div>`;
    return `<div class="shop-preview plain"><span class="big-icon">${esc(it.preview)}</span></div>`;
  }

  const RARITY = { common: 'ธรรมดา', rare: 'หายาก', epic: 'มหากาพย์', legendary: 'ตำนาน' };

  function drawShop() {
    const view = $('#view');
    const cats = state.shop.categories;
    const items = state.shop.items.filter((it) => it.category === state.shopCategory);
    view.innerHTML = `
      <div class="card mb row-between">
        <div><h3 style="margin:0">🛍️ ร้านค้าเหรียญนักปราชญ์</h3><div class="small muted">ตกแต่งหน้าเว็บและโปรไฟล์ของคุณ ทุกไอเทมแสดงบนกระดานจัดอันดับให้ทุกคนเห็น</div></div>
        <span class="chip chip-coins" style="font-size:1.1rem;padding:0.4rem 1rem">🪙 ${fmt(state.user.coins)} เหรียญ</span>
      </div>
      <div class="tabs mb" id="shop-tabs">${Object.entries(cats).map(([k, v]) => `<button class="tab ${state.shopCategory === k ? 'active' : ''}" data-cat="${k}">${esc(v)}</button>`).join('')}</div>
      <div class="grid grid-auto">
        ${items.map((it) => {
          const equipped = equippedKeyFor(it.category) === it.key || (it.category === 'theme' && it.key === 'theme_default' && !equippedKeyFor('theme'));
          let action;
          if (equipped) action = it.category === 'theme' ? '<button class="btn btn-block" disabled>✔ กำลังใช้งาน</button>' : `<button class="btn btn-block" data-unequip="${it.category}">✔ กำลังใช้งาน · ถอดออก</button>`;
          else if (it.owned) action = `<button class="btn btn-success btn-block" data-equip="${esc(it.key)}" data-cat="${it.category}">ใช้งาน</button>`;
          else if (state.user.coins >= it.price) action = `<button class="btn btn-primary btn-block" data-buy="${esc(it.key)}">ซื้อ 🪙 ${fmt(it.price)}</button>`;
          else action = `<button class="btn btn-block" disabled>🔒 ขาดอีก ${fmt(it.price - state.user.coins)} เหรียญ</button>`;
          return `
          <div class="card shop-item r-${it.rarity}">
            ${it.owned ? '<span class="badge badge-success owned-tag">มีแล้ว</span>' : ''}
            ${shopPreviewHTML(it)}
            <div class="row-between"><b>${esc(it.name)}</b><span class="rarity rarity-${it.rarity}">${RARITY[it.rarity]}</span></div>
            <div class="small muted grow">${esc(it.description)}</div>
            <div class="row-between"><span class="price">${it.price ? `🪙 ${fmt(it.price)}` : 'ฟรี'}</span>
              ${it.category === 'particle' ? `<button class="btn btn-sm btn-ghost" data-try="${esc(it.key)}">👀 ทดลองดู</button>` : ''}
              ${it.category === 'theme' && !equipped ? `<button class="btn btn-sm btn-ghost" data-try-theme="${esc(it.key)}">👀 ทดลองดู</button>` : ''}
            </div>
            ${action}
          </div>`;
        }).join('')}
      </div>`;

    $$('#shop-tabs .tab').forEach((t) => t.addEventListener('click', () => { state.shopCategory = t.dataset.cat; drawShop(); }));
    $$('[data-buy]', view).forEach((b) => b.addEventListener('click', () => buyItem(b.dataset.buy)));
    $$('[data-equip]', view).forEach((b) => b.addEventListener('click', () => equip(b.dataset.cat, b.dataset.equip).then(drawShop)));
    $$('[data-unequip]', view).forEach((b) => b.addEventListener('click', () => equip(b.dataset.unequip, null).then(drawShop)));
    $$('[data-try]', view).forEach((b) => b.addEventListener('click', () => { Particles.preview(b.dataset.try); toast('👀 กำลังแสดงตัวอย่างเอฟเฟกต์ 6 วินาที', 'info', 2500); }));
    $$('[data-try-theme]', view).forEach((b) => b.addEventListener('click', () => {
      document.body.dataset.theme = b.dataset.tryTheme;
      toast('👀 ทดลองธีม 5 วินาที', 'info', 2500);
      setTimeout(() => { if (state.user) document.body.dataset.theme = state.user.equipped.theme; }, 5000);
    }));
  }

  async function buyItem(key) {
    const it = state.shop.items.find((x) => x.key === key);
    const pending = confirmModal('ยืนยันการซื้อ', `
      ${shopPreviewHTML(it)}
      <p class="mt"><b>${esc(it.name)}</b><br><span class="small muted">${esc(it.description)}</span></p>
      <div class="row-between"><span>ราคา</span><b class="price">🪙 ${fmt(it.price)}</b></div>
      <div class="row-between"><span>เหรียญคงเหลือหลังซื้อ</span><b>🪙 ${fmt(state.user.coins - it.price)}</b></div>
      <label class="row mt small"><input type="checkbox" id="equip-after" checked> ใช้งานทันทีหลังซื้อ</label>`, 'ซื้อเลย');
    let equipNow = true;
    const cb = $('#equip-after');
    if (cb) cb.addEventListener('change', () => { equipNow = cb.checked; });
    const ok = await pending;
    if (!ok) return;
    try {
      const r = await api('/api/shop/buy', { method: 'POST', body: { itemKey: key, equip: equipNow } });
      state.inventory = r.inventory;
      it.owned = true;
      setUser(r.user);
      toast(`🎁 ซื้อ <b>${esc(it.name)}</b> สำเร็จ!`, 'success');
      drawShop();
    } catch (err) {
      toast(esc(err.message), 'error');
    }
  }

  async function equip(category, key) {
    try {
      const r = await api('/api/me/equip', { method: 'POST', body: { category, key } });
      setUser(r.user);
      toast(key ? '✨ เปลี่ยนการตกแต่งเรียบร้อย' : 'ถอดไอเทมเรียบร้อย', 'success', 2000);
    } catch (err) {
      toast(esc(err.message), 'error');
    }
  }

  /* ================================================================ */
  /* Profile & inventory                                               */
  /* ================================================================ */
  async function renderProfile() {
    const view = $('#view');
    view.innerHTML = loadingHTML();
    try {
      await refreshMe();
      if (!state.shop) state.shop = await api('/api/shop');
    } catch (err) { view.innerHTML = errorHTML(err.message); return; }
    if (state.view !== 'profile') return;
    drawProfile();
  }

  function drawProfile() {
    const u = state.user;
    const view = $('#view');
    const t = titleOf(u.equipped.title);
    const owned = new Set(state.inventory);
    const byCat = {};
    state.shop.items.forEach((it) => { if (it.price === 0 || owned.has(it.key)) (byCat[it.category] = byCat[it.category] || []).push(it); });

    view.innerHTML = `
      <div class="card mb profile-head">
        ${avatarHTML(u.avatar, u.equipped.frame, 'xl')}
        <div class="grow">
          <h2 style="margin:0">${nameHTML(u.displayName, u.equipped.effect)}</h2>
          <div class="muted">@${esc(u.username)} · เป็นสมาชิกตั้งแต่ ${fmtDate(u.createdAt)}</div>
          <div class="mt">${t ? `<span class="badge">${t.icon} ${esc(t.name)}</span>` : ''} <span class="badge badge-warning">Lv. ${u.level}</span></div>
        </div>
        <button class="btn" id="edit-profile">✏️ แก้ไขโปรไฟล์</button>
      </div>

      <div class="grid grid-4 mb">
        <div class="card stat-tile"><span class="label">📐 คณิตศาสตร์ (ข้อที่ถูก)</span><span class="value">${fmt(u.stats.mathCorrect)}</span></div>
        <div class="card stat-tile"><span class="label">🔤 ภาษาอังกฤษ (ข้อที่ถูก)</span><span class="value">${fmt(u.stats.englishCorrect)}</span></div>
        <div class="card stat-tile"><span class="label">🔬 วิทยาศาสตร์ (ข้อที่ถูก)</span><span class="value">${fmt(u.stats.scienceCorrect)}</span></div>
        <div class="card stat-tile"><span class="label">🏆 ข้อสอบแนว สอวน. (ข้อที่ถูก)</span><span class="value">${fmt(u.stats.posnCorrect)}</span></div>
        <div class="card stat-tile"><span class="label">🔥 ความยากสูงสุดที่พิชิต</span><span class="value">${u.stats.hardestCleared || '-'}</span></div>
        <div class="card stat-tile"><span class="label">📝 สอบจำลอง (ครั้ง)</span><span class="value">${fmt(u.stats.mockCount)}</span></div>
        <div class="card stat-tile"><span class="label">🥇 สอบจำลองสูงสุด</span><span class="value">${fmt(u.stats.bestMockPoints)} <span class="small muted">(${u.stats.bestMockPercent}%)</span></span></div>
        <div class="card stat-tile"><span class="label">🎯 ความแม่นยำรวม</span><span class="value">${u.stats.accuracy}%</span></div>
      </div>

      <div class="card mb">
        <h3>🎖️ ฉายาผู้ใช้งาน <span class="small muted">(${u.unlockedTitles.length}/${state.meta.titles.length} ปลดล็อกแล้ว)</span></h3>
        <div class="grid grid-auto">
          ${state.meta.titles.map((x) => {
            const unlocked = u.unlockedTitles.includes(x.key);
            const eq = u.equipped.title === x.key;
            return `<div class="title-card ${unlocked ? '' : 'locked'} ${eq ? 'equipped' : ''}">
              <span class="icon">${unlocked ? x.icon : '🔒'}</span>
              <div class="grow"><b>${esc(x.name)}</b><div class="tiny muted">${esc(x.requirement)}</div></div>
              ${unlocked ? (eq ? '<span class="badge">สวมอยู่</span>' : `<button class="btn btn-sm" data-title="${x.key}">สวมใส่</button>`) : ''}
            </div>`;
          }).join('')}
        </div>
      </div>

      <div class="card">
        <div class="card-title"><h3>🎒 คลังไอเทมของฉัน</h3><button class="btn btn-sm btn-primary" data-go="shop">🛍️ ไปร้านค้า</button></div>
        <div class="grid grid-2">
          ${Object.entries(state.shop.categories).map(([cat, label]) => `
            <div>
              <h4>${esc(label)}</h4>
              <div class="list">
                ${cat !== 'theme' ? `<div class="inv-item ${!u.equipped[cat] ? 'equipped' : ''}"><span class="icon">🚫</span><div class="grow">ไม่ใช้งาน</div>${u.equipped[cat] ? `<button class="btn btn-sm" data-inv-unequip="${cat}">เลือก</button>` : '<span class="badge">ใช้งานอยู่</span>'}</div>` : ''}
                ${(byCat[cat] || []).map((it) => {
                  const eq = u.equipped[cat] === it.key;
                  return `<div class="inv-item ${eq ? 'equipped' : ''}">
                    <span class="icon">${cat === 'frame' ? avatarHTML(u.avatar, it.key, 'xs') : esc(it.preview)}</span>
                    <div class="grow">${cat === 'effect' ? nameHTML(it.name, it.key) : esc(it.name)}</div>
                    ${eq ? '<span class="badge">ใช้งานอยู่</span>' : `<button class="btn btn-sm" data-inv-equip="${esc(it.key)}" data-cat="${cat}">ใช้งาน</button>`}
                  </div>`;
                }).join('') || '<div class="small muted">ยังไม่มีไอเทมในหมวดนี้</div>'}
              </div>
            </div>`).join('')}
        </div>
      </div>`;

    $('#edit-profile').addEventListener('click', editProfile);
    $$('[data-title]', view).forEach((b) => b.addEventListener('click', () => equip('title', b.dataset.title).then(drawProfile)));
    $$('[data-inv-equip]', view).forEach((b) => b.addEventListener('click', () => equip(b.dataset.cat, b.dataset.invEquip).then(drawProfile)));
    $$('[data-inv-unequip]', view).forEach((b) => b.addEventListener('click', () => equip(b.dataset.invUnequip, null).then(drawProfile)));
    $$('[data-go]', view).forEach((b) => b.addEventListener('click', () => navigate(b.dataset.go)));
  }

  function editProfile() {
    const u = state.user;
    let avatar = u.avatar;
    const m = modal({
      title: '✏️ แก้ไขโปรไฟล์',
      html: `
        <label class="field"><span>ชื่อที่ใช้แสดง</span><input type="text" id="pf-name" maxlength="30" value="${esc(u.displayName)}"></label>
        <div class="field"><span>รูปโปรไฟล์</span><div class="avatar-picker" id="pf-avatars">
          ${state.meta.avatars.map((a) => `<button type="button" class="avatar-option ${a === avatar ? 'selected' : ''}" data-avatar="${esc(a)}">${esc(a)}</button>`).join('')}
        </div></div>
        <p class="form-error" id="pf-error"></p>`,
      actions: [
        { label: 'ยกเลิก', cls: 'btn-ghost' },
        {
          label: 'บันทึก', cls: 'btn-primary',
          onClick: () => {
            api('/api/me/profile', { method: 'PUT', body: { displayName: $('#pf-name').value, avatar } })
              .then((r) => { setUser(r.user); m.close(); toast('บันทึกโปรไฟล์เรียบร้อย', 'success'); if (state.view === 'profile') drawProfile(); })
              .catch((err) => { $('#pf-error').textContent = err.message; });
            return false;
          },
        },
      ],
    });
    $('#pf-avatars').addEventListener('click', (e) => {
      const b = e.target.closest('[data-avatar]');
      if (!b) return;
      avatar = b.dataset.avatar;
      $$('#pf-avatars .avatar-option').forEach((x) => x.classList.toggle('selected', x === b));
    });
  }

  /* ================================================================ */
  /* History                                                           */
  /* ================================================================ */
  async function renderHistory() {
    const view = $('#view');
    view.innerHTML = loadingHTML();
    try {
      const { history } = await api('/api/history');
      if (state.view !== 'history') return;
      view.innerHTML = `
        ${resumeBanner()}
        <div class="card">
          <h3>📊 ประวัติการสอบทั้งหมด <span class="small muted">(${history.length} รายการล่าสุด)</span></h3>
          ${history.length ? `<div class="table-scroll"><table class="data-table">
            <thead><tr><th>วันที่</th><th>โหมด</th><th>วิชา / หมวด</th><th>ความยาก</th><th>คะแนน</th><th>เวลา</th><th>รางวัล</th><th></th></tr></thead>
            <tbody>${history.map((h) => `
              <tr>
                <td>${fmtDate(h.created_at)}</td>
                <td>${h.mode === 'mock' ? '⏱️ สอบจำลอง' : '📚 ฝึกทำโจทย์'}</td>
                <td>${subjectIcon(h.subject)} ${esc(subjectName(h.subject))}<div class="tiny muted">${h.subcategories.length ? h.subcategories.map((c) => esc(subName(h.subject, c))).join(', ') : 'ทุกหมวด'}</div></td>
                <td>${h.difficulty_min}–${h.difficulty_max}</td>
                <td><b>${h.correct_count}/${h.total_questions}</b> <span class="tiny muted">(${h.score_percent}%)</span></td>
                <td>${fmtTime(h.time_spent_sec)}</td>
                <td><span class="tiny">+${fmt(h.xp_earned)} XP · +${fmt(h.coins_earned)} 🪙</span></td>
                <td><button class="btn btn-sm" data-history="${h.id}">ดูรายงาน</button></td>
              </tr>`).join('')}</tbody></table></div>`
            : '<div class="empty"><span class="big">📭</span>ยังไม่มีประวัติการสอบ</div>'}
        </div>`;
      bindResumeBanner(view);
      $$('[data-history]', view).forEach((b) => b.addEventListener('click', () => openHistory(b.dataset.history)));
    } catch (err) {
      view.innerHTML = errorHTML(err.message);
    }
  }

  async function openHistory(id) {
    try {
      const h = await api(`/api/history/${id}`);
      state.lastResult = { report: h.details, xpEarned: h.xp_earned, coinsEarned: h.coins_earned, mode: h.mode, createdAt: h.created_at };
      navigate('result');
    } catch (err) {
      toast(esc(err.message), 'error');
    }
  }

  /* ================================================================ */
  /* Database inspector                                                */
  /* ================================================================ */
  let dbDump = null;
  async function renderDatabase() {
    const view = $('#view');
    view.innerHTML = `
      <div class="card mb row-between">
        <div><h3 style="margin:0">🗄️ ตรวจสอบฐานข้อมูล SQLite</h3>
          <div class="small muted">ข้อมูลดิบจาก <code>exam_platform.db</code> ผ่าน API <code>/api/admin/db-dump</code> (รหัสผ่านและโทเคนถูกซ่อนไว้)</div></div>
        <div class="row">
          <label class="small row"><input type="checkbox" id="db-details"> รวม JSON รายละเอียดการสอบ</label>
          <button class="btn btn-sm" id="db-refresh">🔄 รีเฟรช</button>
          <a class="btn btn-sm" href="/api/admin/db-dump" target="_blank" rel="noopener">🔗 เปิด JSON ดิบ</a>
        </div>
      </div>
      <div id="db-content">${loadingHTML('กำลังดึงข้อมูลฐานข้อมูล...')}</div>`;
    $('#db-refresh').addEventListener('click', loadDump);
    $('#db-details').addEventListener('change', loadDump);
    loadDump();
  }

  async function loadDump() {
    const box = $('#db-content');
    box.innerHTML = loadingHTML('กำลังดึงข้อมูลฐานข้อมูล...');
    try {
      dbDump = await api(`/api/admin/db-dump${$('#db-details').checked ? '?details=1' : ''}`);
      if (state.view === 'database') drawDump();
    } catch (err) {
      box.innerHTML = errorHTML(err.message);
    }
  }

  function cellHTML(v) {
    if (v === null || v === undefined) return '<td class="muted">NULL</td>';
    if (typeof v === 'object') return `<td class="cell-json">${esc(JSON.stringify(v, null, 1)).slice(0, 1500)}</td>`;
    return `<td>${esc(v)}</td>`;
  }

  function drawDump() {
    const box = $('#db-content');
    const tables = { ...dbDump.tables, 'View: user_inventory_joined': { count: dbDump.views.user_inventory_joined.length, rows: dbDump.views.user_inventory_joined } };
    if (!tables[state.dbTable] && state.dbTable !== '__raw') state.dbTable = 'Users';
    const tabsHTML = `<div class="tabs mb" id="db-tabs">
      ${Object.entries(tables).map(([k, v]) => `<button class="tab ${state.dbTable === k ? 'active' : ''}" data-table="${esc(k)}">${esc(k)} <span class="badge badge-muted">${v.count}</span></button>`).join('')}
      <button class="tab ${state.dbTable === '__raw' ? 'active' : ''}" data-table="__raw">{ } JSON ทั้งหมด</button>
    </div>`;
    let body;
    if (state.dbTable === '__raw') {
      body = `<pre class="json">${esc(JSON.stringify(dbDump, null, 2))}</pre>`;
    } else {
      const { rows } = tables[state.dbTable];
      const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
      body = rows.length ? `<div class="db-scroll"><table class="data-table">
        <thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
        <tbody>${rows.slice(0, 500).map((r) => `<tr>${cols.map((c) => cellHTML(r[c])).join('')}</tr>`).join('')}</tbody>
      </table></div>${rows.length > 500 ? '<p class="small muted">แสดง 500 แถวแรก ดูทั้งหมดได้ที่ JSON ดิบ</p>' : ''}` : '<div class="empty">ตารางนี้ยังไม่มีข้อมูล</div>';
    }
    box.innerHTML = `${tabsHTML}<div class="small muted mb">ดึงข้อมูลเมื่อ ${new Date(dbDump.generated_at).toLocaleString('th-TH')} · ไฟล์ ${esc(dbDump.database_file)}</div>${body}`;
    $$('#db-tabs .tab').forEach((t) => t.addEventListener('click', () => { state.dbTable = t.dataset.table; drawDump(); }));
  }

  /* ================================================================ */
  /* Admin: question bank editor                                       */
  /* ================================================================ */
  const SAMPLE_BULK = JSON.stringify([{
    subject: 'math', subcategory: 'algebra', educationLevel: 'm3', examType: 'lower_secondary', difficulty: 2,
    text: 'ถ้า 2x + 3 = 11 แล้ว x มีค่าเท่าใด', choices: ['3', '4', '5', '7'], correctIndex: 1,
    explanation: '2x = 11 − 3 = 8\nดังนั้น x = 4',
  }], null, 2);

  async function renderAdmin() {
    const view = $('#view');
    const m = state.meta;
    view.innerHTML = `
      <div class="grid grid-2 mb">
        <div class="card">
          <h3>➕ เพิ่มข้อสอบทีละข้อ</h3>
          <form id="q-form">
            <div class="grid grid-2">
              <label class="field"><span>วิชา</span><select name="subject" id="qf-subject">${Object.entries(m.subjects).map(([k, v]) => `<option value="${k}">${esc(v.name)}</option>`).join('')}</select></label>
              <label class="field"><span>หมวดหมู่ย่อย</span><select name="subcategory" id="qf-subcat"></select></label>
              <label class="field"><span>ระดับการศึกษา</span><select name="educationLevel">${m.educationLevels.map((l) => `<option value="${l.key}">${esc(l.name)}</option>`).join('')}</select></label>
              <label class="field"><span>ประเภทการสอบ</span><select name="examType">${m.examTypes.map((t) => `<option value="${t.key}">${esc(t.name)}</option>`).join('')}</select></label>
            </div>
            <label class="field"><span>ระดับความยาก (1–10)</span><input type="number" name="difficulty" min="1" max="10" value="3" required></label>
            <label class="field"><span>บทความประกอบ (ถ้ามี)</span><textarea name="passage" style="min-height:60px;font-family:inherit"></textarea></label>
            <label class="field"><span>โจทย์</span><textarea name="text" required style="min-height:80px;font-family:inherit"></textarea></label>
            <div class="field"><span>ตัวเลือก (เลือกวงกลมหน้าข้อที่ถูก)</span>
              ${[0, 1, 2, 3].map((i) => `<label class="row" style="flex-wrap:nowrap;margin-bottom:0.4rem"><input type="radio" name="correctIndex" value="${i}" ${i === 0 ? 'checked' : ''}><input type="text" name="choice${i}" placeholder="ตัวเลือกที่ ${i + 1}" ${i < 2 ? 'required' : ''}></label>`).join('')}
            </div>
            <label class="field"><span>เฉลยและคำอธิบายละเอียด</span><textarea name="explanation" required style="min-height:80px;font-family:inherit"></textarea></label>
            <p class="form-error" id="qf-error"></p>
            <button class="btn btn-primary btn-block" type="submit">บันทึกข้อสอบ</button>
          </form>
        </div>
        <div class="card">
          <h3>📦 นำเข้าข้อสอบแบบ JSON (หลายข้อพร้อมกัน)</h3>
          <p class="small muted">วางอาร์เรย์ JSON ตามรูปแบบตัวอย่าง หรือเรียก API <code>POST /api/admin/questions</code> โดยตรง (ส่ง header <code>Authorization: Bearer &lt;token&gt;</code> หรือ <code>x-admin-key</code>)</p>
          <textarea id="bulk-json" style="min-height:300px">${esc(SAMPLE_BULK)}</textarea>
          <p class="form-error" id="bulk-error"></p>
          <button class="btn btn-primary btn-block" id="bulk-btn">นำเข้า JSON</button>
          <details class="mt small"><summary>คีย์ที่ใช้ได้</summary>
            <div class="mt"><b>subject / subcategory:</b> ${Object.entries(m.subjects).map(([k, v]) => `${k} (${Object.keys(v.subcategories).join(', ')})`).join('; ')}</div>
            <div><b>educationLevel:</b> ${m.educationLevels.map((l) => l.key).join(', ')}</div>
            <div><b>examType:</b> ${m.examTypes.map((t) => t.key).join(', ')}</div>
          </details>
        </div>
      </div>
      <div class="card">
        <div class="card-title"><h3>📚 ข้อสอบทั้งหมดในคลัง</h3><input type="text" id="q-search" placeholder="🔍 ค้นหาโจทย์..." style="max-width:260px"></div>
        <div id="q-list">${loadingHTML()}</div>
      </div>`;

    const fillSubcats = () => {
      const s = $('#qf-subject').value;
      $('#qf-subcat').innerHTML = Object.entries(m.subjects[s].subcategories).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
    };
    $('#qf-subject').addEventListener('change', fillSubcats);
    fillSubcats();

    $('#q-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(e.target).entries());
      const raw = [0, 1, 2, 3].map((i) => ({ i, v: (fd[`choice${i}`] || '').trim() }));
      const choices = raw.filter((c) => c.v);
      const correctIndex = choices.findIndex((c) => c.i === Number(fd.correctIndex));
      if (correctIndex < 0) { $('#qf-error').textContent = 'ตัวเลือกที่ระบุว่าถูกต้องต้องไม่เว้นว่าง'; return; }
      try {
        await api('/api/admin/questions', {
          method: 'POST',
          body: { subject: fd.subject, subcategory: fd.subcategory, educationLevel: fd.educationLevel, examType: fd.examType, difficulty: Number(fd.difficulty), passage: fd.passage.trim() || null, text: fd.text, choices: choices.map((c) => c.v), correctIndex, explanation: fd.explanation },
        });
        toast('✅ เพิ่มข้อสอบเรียบร้อย', 'success');
        e.target.reset(); fillSubcats(); $('#qf-error').textContent = '';
        loadAdminQuestions();
      } catch (err) { $('#qf-error').textContent = err.message; }
    });

    $('#bulk-btn').addEventListener('click', async () => {
      $('#bulk-error').textContent = '';
      let parsed;
      try { parsed = JSON.parse($('#bulk-json').value); } catch (e) { $('#bulk-error').textContent = 'รูปแบบ JSON ไม่ถูกต้อง'; return; }
      try {
        const r = await api('/api/admin/questions', { method: 'POST', body: parsed });
        toast(`✅ นำเข้าข้อสอบสำเร็จ ${r.inserted} ข้อ`, 'success');
        loadAdminQuestions();
      } catch (err) { $('#bulk-error').textContent = err.message; }
    });
    $('#q-search').addEventListener('input', drawAdminQuestions);
    loadAdminQuestions();
  }

  let adminQuestions = [];
  async function loadAdminQuestions() {
    try {
      const r = await api('/api/admin/questions');
      adminQuestions = r.questions;
      drawAdminQuestions();
    } catch (err) {
      const el = $('#q-list'); if (el) el.innerHTML = errorHTML(err.message);
    }
  }

  function drawAdminQuestions() {
    const el = $('#q-list');
    if (!el) return;
    const term = ($('#q-search').value || '').toLowerCase();
    const list = adminQuestions.filter((q) => !term || q.question_text.toLowerCase().includes(term));
    el.innerHTML = `<div class="small muted mb">ทั้งหมด ${list.length} ข้อ</div><div class="db-scroll"><table class="data-table">
      <thead><tr><th>ID</th><th>วิชา/หมวด</th><th>ระดับ</th><th>ประเภท</th><th>ยาก</th><th>โจทย์</th><th></th></tr></thead>
      <tbody>${list.map((q) => `<tr>
        <td>${q.id}</td>
        <td>${subjectIcon(q.subject)} ${esc(subName(q.subject, q.subcategory))}</td>
        <td>${esc(levelName(q.education_level))}</td>
        <td class="tiny">${esc(typeName(q.exam_type))}</td>
        <td><span class="badge ${diffBadgeClass(q.difficulty)}">${q.difficulty}</span></td>
        <td class="pre" style="max-width:420px">${esc(q.question_text.slice(0, 160))}${q.question_text.length > 160 ? '…' : ''}</td>
        <td><button class="btn btn-sm btn-danger" data-del="${q.id}">ลบ</button></td>
      </tr>`).join('')}</tbody></table></div>`;
    $$('[data-del]', el).forEach((b) => b.addEventListener('click', async () => {
      const ok = await confirmModal('ลบข้อสอบ', `<p>ต้องการลบข้อสอบ ID ${b.dataset.del} ใช่หรือไม่? ไม่สามารถย้อนกลับได้</p>`, 'ลบ', 'btn-danger');
      if (!ok) return;
      try { await api(`/api/admin/questions/${b.dataset.del}`, { method: 'DELETE' }); toast('ลบข้อสอบแล้ว', 'success'); loadAdminQuestions(); } catch (err) { toast(esc(err.message), 'error'); }
    }));
  }

  /* ================================================================ */
  /* Boot                                                              */
  /* ================================================================ */
  async function boot() {
    try {
      state.meta = await api('/api/meta');
    } catch (err) {
      document.body.innerHTML = `<div class="empty" style="padding-top:20vh"><span class="big">⚠️</span>${esc(err.message)}</div>`;
      return;
    }
    initAuthScreen();
    $$('.nav-item').forEach((b) => b.addEventListener('click', () => navigate(b.dataset.view)));
    $('#logout-btn').addEventListener('click', logout);
    $('#menu-toggle').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
    document.addEventListener('click', (e) => {
      const sb = $('#sidebar');
      if (sb.classList.contains('open') && !sb.contains(e.target) && !e.target.closest('#menu-toggle')) sb.classList.remove('open');
    });
    window.addEventListener('beforeunload', () => { if (state.exam && state.view === 'exam') trackTime(); });

    if (state.token) {
      try {
        await enterApp();
        return;
      } catch (err) {
        localStorage.removeItem(TOKEN_KEY);
        state.token = null;
      }
    }
    showAuth();
  }

  boot();
})();
