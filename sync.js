// Shares attendance between browsers and devices. app.js keeps attendance in
// localStorage[key]; this module mirrors that list to a JSON file in a private
// GitHub repository through the REST contents API and polls it for changes.
// Additions merge (union by id); the reset button starts a new "epoch" that
// clears the list everywhere. The token comes from the encrypted roster box.
const POLL_MS = 4000;
const idOf = e => (e && e.id ? 'g:' + e.id : 'p:' + (e && e.p));
const b64encode = text => {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
};
const b64decode = text => new TextDecoder().decode(Uint8Array.from(atob(text.replace(/\s/g, '')), c => c.charCodeAt(0)));

export function createSync(cfg, key) {
  const url = (cfg.api || 'https://api.github.com') + '/repos/' + cfg.repo + '/contents/' + cfg.path;
  const branch = cfg.branch || 'main';
  const auth = {Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28'};
  const metaKey = key + '-sync';
  const rawSet = Storage.prototype.setItem;
  let sha = null, etag = null, remote = {epoch: null, entries: []}, timer = null, running = false, badge = null;

  const local = () => {
    try { const v = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
  };
  // Shared by the tabs of one browser: ids added here but not yet on the server, and a pending reset.
  const readMeta = () => {
    try { const m = JSON.parse(localStorage.getItem(metaKey) || 'null'); if (m && Array.isArray(m.pend)) return m; } catch {}
    return null;
  };
  const meta = () => readMeta() || {pend: [], reset: false};
  const saveMeta = m => { try { rawSet.call(localStorage, metaKey, JSON.stringify(m)); } catch {} };
  const applyLocal = list => {
    const value = JSON.stringify(list);
    if (localStorage.getItem(key) === value) return;
    try { rawSet.call(localStorage, key, value); } catch {}
    window.dispatchEvent(new StorageEvent('storage', {key, newValue: value, storageArea: localStorage}));
  };

  function setBadge(state, detail = '') {
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'sync-badge';
      badge.setAttribute('role', 'status');
      badge.style.cssText = 'position:fixed;inset-block-end:10px;inset-inline-start:10px;z-index:50;padding:4px 10px;border-radius:999px;font:500 12px Vazirmatn,sans-serif;background:rgba(0,0,0,.55);color:#fff;pointer-events:none';
      const style = document.createElement('style');
      style.textContent = 'body.meeting-only #sync-badge{display:none}';
      document.head.append(style);
      document.body.append(badge);
    }
    const text = {
      ok: '● همگام با سایر دستگاه‌ها',
      busy: '● در حال همگام‌سازی…',
      error: '● همگام‌سازی انجام نشد؛ دوباره تلاش می‌شود',
      auth: '● توکن همگام‌سازی نامعتبر یا منقضی است',
    }[state];
    badge.textContent = text;
    badge.style.color = state === 'ok' ? '#7CFC9A' : state === 'busy' ? '#fff' : '#ff8a8a';
    badge.title = detail;
  }

  async function fetchRemote() {
    const headers = etag ? {...auth, 'If-None-Match': etag} : auth;
    const res = await fetch(url + '?ref=' + encodeURIComponent(branch), {headers, cache: 'no-store'});
    if (res.status === 304) return;
    if (res.status === 404) { sha = null; etag = null; remote = {epoch: null, entries: []}; return; }
    if (res.status === 401 || res.status === 403) throw Object.assign(Error('GitHub ' + res.status), {auth: res.status === 401});
    if (!res.ok) throw Error('GitHub ' + res.status);
    const body = await res.json();
    const data = JSON.parse(b64decode(body.content || '') || '{}');
    sha = body.sha;
    etag = res.headers.get('ETag');
    remote = {epoch: data.epoch ?? null, entries: Array.isArray(data.entries) ? data.entries : []};
  }

  async function put(next, message) {
    const res = await fetch(url, {
      method: 'PUT', cache: 'no-store', headers: {...auth, 'Content-Type': 'application/json'},
      body: JSON.stringify({message, branch, content: b64encode(JSON.stringify(next, null, 1) + '\n'), ...(sha ? {sha} : {})}),
    });
    if (res.status === 409 || res.status === 422) return false; // someone else wrote first: read again
    if (res.status === 401) throw Object.assign(Error('GitHub 401'), {auth: true});
    if (!res.ok) throw Error('GitHub ' + res.status);
    const body = await res.json();
    sha = body.content.sha;
    etag = null;
    remote = next;
    return true;
  }

  // Bring server and this browser to the same list: push local additions or a
  // local reset, then show the server's list plus anything still waiting.
  async function reconcile() {
    for (let attempt = 0; attempt < 6; attempt++) {
      let m = meta();
      if (m.reset || m.pend.length) etag = null; // about to write: need the current sha
      await fetchRemote();
      m = meta();
      const remoteIds = new Set(remote.entries.map(idOf));
      let next = null;
      if (m.reset) {
        next = {epoch: crypto.randomUUID(), entries: []};
      } else {
        const add = local().filter(e => m.pend.includes(idOf(e)) && !remoteIds.has(idOf(e)));
        if (add.length) next = {epoch: remote.epoch || crypto.randomUUID(), entries: [...remote.entries, ...add]};
      }
      if (next) {
        setBadge('busy');
        if (!(await put(next, m.reset ? 'Reset attendance' : 'Add attendance'))) { etag = null; continue; }
      }
      m = meta();
      if (next && m.reset && !next.entries.length) m.reset = false;
      const ids = new Set(remote.entries.map(idOf));
      m.pend = m.pend.filter(id => !ids.has(id));
      saveMeta(m);
      const waiting = m.reset ? [] : local().filter(e => m.pend.includes(idOf(e)) && !ids.has(idOf(e)));
      applyLocal(m.reset ? [] : [...remote.entries, ...waiting]);
      return;
    }
    throw Error('Too many write conflicts');
  }

  const waitingNow = () => { const m = meta(); return m.reset || m.pend.length > 0; };
  function schedule(ms) { clearTimeout(timer); timer = setTimeout(tick, ms); }
  async function tick() {
    if (running) return schedule(400);
    running = true;
    let delay = POLL_MS;
    try {
      await reconcile();
      setBadge('ok');
      if (waitingNow()) delay = 300;
    } catch (error) {
      console.error(error);
      setBadge(error.auth ? 'auth' : 'error', String(error.message || error));
      delay = POLL_MS * 2;
    } finally {
      running = false;
    }
    schedule(delay);
  }

  return {
    // Before app.js starts: the first time a browser syncs, it shares what it already has.
    async init() {
      if (!readMeta()) saveMeta({pend: local().map(idOf), reset: false});
      try { await reconcile(); setBadge('ok'); } catch (error) { console.error(error); setBadge(error.auth ? 'auth' : 'error'); }
    },
    // After app.js starts: watch its writes and poll the server.
    run() {
      Storage.prototype.setItem = function (k, v) {
        if (this !== localStorage || k !== key) return rawSet.call(this, k, v);
        const before = local();
        rawSet.call(this, k, v);
        let after;
        try { after = JSON.parse(v); } catch { return; }
        if (!Array.isArray(after)) return;
        const m = meta();
        if (!after.length && before.length) { m.reset = true; m.pend = []; }
        else {
          const old = new Set(before.map(idOf));
          for (const e of after) if (!old.has(idOf(e)) && !m.pend.includes(idOf(e))) m.pend.push(idOf(e));
        }
        saveMeta(m);
        schedule(150);
      };
      const reset = document.getElementById('reset');
      reset?.addEventListener('click', event => {
        if (!confirm('همه‌ی حضورهای ثبت‌شده روی همه‌ی دستگاه‌ها پاک شود؟')) event.stopImmediatePropagation();
      }, true);
      schedule(POLL_MS);
    },
  };
}
