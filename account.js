'use strict';
/* 专注飞行 ALeft Focus — 云端账号（Supabase REST 直连，无第三方依赖）
 * - config.js 未填 SUPABASE_URL / SUPABASE_ANON_KEY 时：纯本地模式，所有函数安静返回。
 * - 登录后同步：飞行记录（flights 表，client_id 去重合并）、当前机场/到达图鉴/勋章
 *   （user_state 表，图鉴与勋章取并集，当前机场以 updated_at 新者胜）。
 * - 离线先存本地（ff_sync_pending 标记），联网/回前台/登录后自动补传。
 * 纯合并函数同时导出给 tests/regression.mjs 做断言（Node 环境无 DOM 时只导出逻辑）。 */
(function (global) {

  /* ---------- 纯逻辑（可测） ---------- */
  function recordId(r, idx) {
    if (r && r.client_id) return r.client_id;
    return 'r_' + (r && r.at || 0) + '_' + (r && r.from || '') + '_' + (r && r.to || '') + (idx ? '_' + idx : '');
  }
  function ensureIds(records) {
    const seen = {};
    return (records || []).map(r => {
      const copy = Object.assign({}, r);
      let id = recordId(copy);
      if (seen[id]) id = recordId(copy, seen[id]);
      seen[recordId(copy)] = (seen[recordId(copy)] || 0) + 1;
      copy.client_id = id;
      return copy;
    });
  }
  // 记录合并：按 client_id 取并集，同一条以 at 新者胜，按 at 倒序，封顶 300
  function mergeRecords(local, cloud) {
    const byId = new Map();
    for (const r of ensureIds(cloud).concat(ensureIds(local))) {
      const old = byId.get(r.client_id);
      if (!old || (r.at || 0) >= (old.at || 0)) byId.set(r.client_id, r);
    }
    return [...byId.values()].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 300);
  }
  // 状态合并：visited/badges 并集（勋章保留最早解锁时间），current 新者胜
  function mergeState(local, cloud) {
    local = local || {}; cloud = cloud || {};
    const visited = [...new Set([].concat(local.visited || [], cloud.visited || []))];
    const badges = {};
    for (const src of [cloud.badges || {}, local.badges || {}])
      for (const [k, v] of Object.entries(src))
        if (!badges[k] || v < badges[k]) badges[k] = v;
    const localNewer = (local.updated_at || 0) >= (cloud.updated_at || 0);
    return {
      current: (localNewer ? local.current : cloud.current) || local.current || cloud.current || 'SHA',
      visited, badges,
      updated_at: Math.max(local.updated_at || 0, cloud.updated_at || 0),
    };
  }
  function avatarColor(seed) {
    const colors = ['#f7c948', '#4da3ff', '#3ddc97', '#ff7a59', '#b18cff', '#ff5c8a', '#39c2d7'];
    let h = 0; const s = String(seed || 'A');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return colors[h % colors.length];
  }
  const pure = { recordId, ensureIds, mergeRecords, mergeState, avatarColor };
  if (typeof module !== 'undefined' && module.exports) { module.exports = pure; return; }
  if (typeof document === 'undefined') return;

  /* ---------- 浏览器端 ---------- */
  const $ = s => document.querySelector(s);
  const cfg = () => global.FF_CONFIG || {};
  const configured = () => /^https:\/\/.+\.supabase\.co\/?$/.test(cfg().SUPABASE_URL || '') && (cfg().SUPABASE_ANON_KEY || '').length > 20;
  const base = () => (cfg().SUPABASE_URL || '').replace(/\/$/, '');
  const ls = {
    get(k, d) { try { const v = localStorage.getItem('ff_' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { v == null ? localStorage.removeItem('ff_' + k) : localStorage.setItem('ff_' + k, JSON.stringify(v)); } catch (e) {} },
  };
  let session = ls.get('session', null);       // {access_token, refresh_token, expires_at, user:{id,email}}
  let profile = ls.get('profile', null);       // {nickname}
  let syncing = false, syncTimer = null, lastSyncAt = ls.get('last_sync', 0);

  const user = () => session && session.user;
  const nickname = () => (profile && profile.nickname) || (user() && (user().user_metadata || {}).nickname) || (user() ? user().email.split('@')[0] : '');

  async function api(path, opts) {
    opts = opts || {};
    // 新版 publishable key（sb_publishable_…）不是 JWT，只能放 apikey 头；
    // Authorization 只带登录后的用户 access_token，未登录时不发该头。
    const headers = Object.assign({
      'apikey': cfg().SUPABASE_ANON_KEY,
      'Content-Type': 'application/json',
    }, (session && session.access_token) ? { 'Authorization': 'Bearer ' + session.access_token } : {}, opts.headers || {});
    const res = await fetch(base() + path, { method: opts.method || 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
    const text = await res.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch (e) {}
    if (!res.ok) {
      const msg = (data && (data.msg || data.message || data.error_description || data.error)) || ('请求失败 ' + res.status);
      throw new Error(translateErr(msg));
    }
    return data;
  }
  function translateErr(m) {
    if (/Invalid login credentials/i.test(m)) return '邮箱或密码不对';
    if (/already registered|already exists/i.test(m)) return '这个邮箱已经注册过了，直接登录';
    if (/Password should be at least/i.test(m)) return '密码至少 6 位';
    if (/valid email|invalid.*email/i.test(m)) return '邮箱格式不对';
    if (/Email not confirmed/i.test(m)) return '邮箱还没验证，去邮箱点确认链接（或在 Supabase 关掉 Confirm email）';
    if (/rate limit|too many/i.test(m)) return '操作太频繁，等一会儿再试';
    return m;
  }
  function saveSession(data) {
    if (!data || !data.access_token) return false;
    session = {
      access_token: data.access_token, refresh_token: data.refresh_token,
      expires_at: Date.now() + (data.expires_in || 3600) * 1000,
      user: data.user ? { id: data.user.id, email: data.user.email, user_metadata: data.user.user_metadata || {} } : (session && session.user),
    };
    ls.set('session', session);
    return true;
  }
  async function ensureFresh() {
    if (!session) return false;
    if (session.expires_at - Date.now() > 60000) return true;
    try {
      const data = await api('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: session.refresh_token } });
      return saveSession(data);
    } catch (e) { session = null; ls.set('session', null); renderAccount(); return false; }
  }

  /* ---------- 同步 ---------- */
  function localState() {
    return {
      current: ls.get('current', 'SHA'),
      visited: ls.get('visited', []),
      badges: ls.get('badges', {}),
      updated_at: ls.get('state_updated_at', 0),
    };
  }
  function applyLocal(records, st) {
    ls.set('records', records);
    ls.set('visited', st.visited);
    ls.set('badges', st.badges);
    ls.set('current', st.current);
    ls.set('state_updated_at', st.updated_at);
    if (global.FF_refreshFromStore) global.FF_refreshFromStore();
  }
  async function syncNow(manual) {
    if (!configured() || !user() || syncing) return false;
    if (!(await ensureFresh())) return false;
    syncing = true; renderAccount();
    try {
      const uid = user().id;
      const [cloudFlights, cloudStateRows, cloudProfiles] = await Promise.all([
        api('/rest/v1/flights?select=data&user_id=eq.' + uid + '&order=at.desc&limit=300'),
        api('/rest/v1/user_state?select=*&user_id=eq.' + uid),
        api('/rest/v1/profiles?select=*&id=eq.' + uid),
      ]);
      const mergedRecords = mergeRecords(ls.get('records', []), (cloudFlights || []).map(r => r.data));
      const cloudState = cloudStateRows && cloudStateRows[0]
        ? { current: cloudStateRows[0].current_airport, visited: cloudStateRows[0].visited || [], badges: cloudStateRows[0].badges || {}, updated_at: Date.parse(cloudStateRows[0].updated_at) || 0 }
        : {};
      const mergedState = mergeState(localState(), cloudState);
      applyLocal(mergedRecords, mergedState);
      if (cloudProfiles && cloudProfiles[0] && cloudProfiles[0].nickname) {
        profile = { nickname: cloudProfiles[0].nickname }; ls.set('profile', profile);
      }
      // 回推合并结果（upsert，RLS 保证只能写自己的行）
      if (mergedRecords.length) {
        await api('/rest/v1/flights?on_conflict=user_id,client_id', {
          method: 'POST',
          headers: { 'Prefer': 'resolution=merge-duplicates,return=minimal' },
          body: mergedRecords.map(r => ({ user_id: uid, client_id: r.client_id, at: new Date(r.at || Date.now()).toISOString(), data: r })),
        });
      }
      await api('/rest/v1/user_state?on_conflict=user_id', {
        method: 'POST',
        headers: { 'Prefer': 'resolution=merge-duplicates,return=minimal' },
        body: [{ user_id: uid, current_airport: mergedState.current, visited: mergedState.visited, badges: mergedState.badges, updated_at: new Date(mergedState.updated_at || Date.now()).toISOString() }],
      });
      await api('/rest/v1/profiles?on_conflict=id', {
        method: 'POST',
        headers: { 'Prefer': 'resolution=merge-duplicates,return=minimal' },
        body: [{ id: uid, nickname: nickname() || null, updated_at: new Date().toISOString() }],
      });
      ls.set('sync_pending', null);
      lastSyncAt = Date.now(); ls.set('last_sync', lastSyncAt);
      if (manual && global.FF_toast) global.FF_toast('云端同步完成');
      return true;
    } catch (e) {
      ls.set('sync_pending', 1); // 离线/失败：留标记，联网自动补传
      if (manual && global.FF_toast) global.FF_toast('同步失败：' + e.message);
      return false;
    } finally { syncing = false; renderAccount(); }
  }
  function queueSync(touchState) {
    if (touchState) ls.set('state_updated_at', Date.now());
    if (!configured() || !user()) return;
    ls.set('sync_pending', 1);
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => syncNow(false), 1500);
  }
  window.addEventListener('online', () => { if (ls.get('sync_pending', 0)) syncNow(false); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && ls.get('sync_pending', 0)) syncNow(false);
  });

  /* ---------- 账号操作 ---------- */
  async function signUp(email, password, nick) {
    const data = await api('/auth/v1/signup', { method: 'POST', body: { email, password, data: { nickname: nick || '' } } });
    if (saveSession(data)) {
      profile = { nickname: nick || email.split('@')[0] }; ls.set('profile', profile);
      await syncNow(false);
      return 'ok';
    }
    return 'confirm'; // 开了邮箱验证：需点确认邮件后再登录
  }
  async function signIn(email, password) {
    const data = await api('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } });
    saveSession(data);
    profile = { nickname: (data.user && data.user.user_metadata || {}).nickname || email.split('@')[0] };
    ls.set('profile', profile);
    await syncNow(false);
    return 'ok';
  }
  async function signOut() {
    try { await api('/auth/v1/logout', { method: 'POST' }); } catch (e) {}
    session = null; profile = null;
    ls.set('session', null); ls.set('profile', null);
    renderAccount();
  }

  /* ---------- UI ---------- */
  function fmtSync() {
    if (!lastSyncAt) return '尚未同步';
    const d = new Date(lastSyncAt);
    return '上次同步 ' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
      String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function renderAccount() {
    const chip = $('#account-chip'); if (!chip) return;
    const logged = !!user();
    chip.classList.toggle('logged', logged);
    const av = $('#account-avatar'), name = $('#account-chip-name');
    if (logged) {
      const n = nickname();
      av.textContent = (n || 'A').slice(0, 1).toUpperCase();
      av.style.background = avatarColor(user().email);
      name.textContent = n;
    } else {
      av.textContent = '✈'; av.style.background = 'rgba(255,255,255,.14)';
      name.textContent = configured() ? '登录同步' : '本地模式';
    }
    const sheet = $('#account-sheet'); if (!sheet) return;
    $('#account-unconfigured').classList.toggle('hidden', configured());
    $('#account-form').classList.toggle('hidden', !configured() || logged);
    $('#account-info').classList.toggle('hidden', !logged);
    if (logged) {
      const n = nickname();
      const big = $('#account-big-avatar');
      big.textContent = (n || 'A').slice(0, 1).toUpperCase();
      big.style.background = avatarColor(user().email);
      $('#account-nickname').textContent = n;
      $('#account-email').textContent = user().email;
      $('#account-sync-state').textContent = syncing ? '正在同步…' : fmtSync() + (ls.get('sync_pending', 0) ? ' · 有待补传' : '');
    }
  }
  function setMode(mode) {
    $$('#account-tabs button').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
    $('#account-nick-row').classList.toggle('hidden', mode !== 'signup');
    $('#account-submit').textContent = mode === 'signup' ? '注册并登录' : '登录';
    $('#account-form').dataset.mode = mode;
    $('#account-error').textContent = '';
  }
  const $$ = s => [...document.querySelectorAll(s)];
  function initUI() {
    const chip = $('#account-chip'); if (!chip) return;
    chip.addEventListener('click', () => { renderAccount(); $('#account-sheet').classList.remove('hidden'); });
    $$('#account-tabs button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
    $('#account-submit').addEventListener('click', async () => {
      const mode = $('#account-form').dataset.mode || 'signin';
      const email = $('#account-email-input').value.trim();
      const password = $('#account-password-input').value;
      const nick = $('#account-nick-input').value.trim();
      const err = $('#account-error'), btn = $('#account-submit');
      err.textContent = '';
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { err.textContent = '邮箱格式不对'; return; }
      if (password.length < 6) { err.textContent = '密码至少 6 位'; return; }
      btn.disabled = true; btn.textContent = '请稍等…';
      try {
        const r = mode === 'signup' ? await signUp(email, password, nick) : await signIn(email, password);
        if (r === 'confirm') {
          err.textContent = '注册成功，去邮箱点确认链接，然后回来登录';
          setMode('signin');
        } else {
          $('#account-sheet').classList.add('hidden');
          if (global.FF_toast) global.FF_toast('已登录，飞行记录开始云端同步');
        }
      } catch (e) { err.textContent = e.message; }
      btn.disabled = false;
      setMode(mode);
      renderAccount();
    });
    $('#account-sync-now').addEventListener('click', () => syncNow(true));
    $('#account-logout').addEventListener('click', async () => {
      await signOut();
      $('#account-sheet').classList.add('hidden');
      if (global.FF_toast) global.FF_toast('已退出登录，本机记录保留');
    });
    renderAccount();
    if (configured() && user()) syncNow(false); // 启动即拉一次云端合并
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initUI);
  else initUI();

  global.FFAccount = { configured, user, nickname, signUp, signIn, signOut, syncNow, queueSync, renderAccount, mergeRecords, mergeState };
})(typeof window !== 'undefined' ? window : globalThis);
