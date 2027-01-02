// Stands in for the Claude parts of the page: saving, photos and lookups all go to the laptop instead.
(function () {
  var H = { 'x-family-tv': '1' }, watchers = [];
  var ask = function (path, body, type) { return fetch(path, { method: 'POST', headers: type ? { 'x-family-tv': '1', 'Content-Type': type } : H, body: body && !type ? JSON.stringify(body) : body }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw Object.assign(new Error(j.error || 'failed'), { code: j.code }); return j; }); }); };
  var snap = function (d) { return { exists: !!d, data: function () { return d; }, metadata: {} }; };
  var list = function (o) { return { docs: Object.keys(o).map(function (id) { return { id: id, data: function () { return o[id]; } }; }), metadata: {} }; };
  var watch = function (path, all, cb, bad) { var go = function () { ask('/db', { op: all ? 'list' : 'get', path: path }).then(function (r) { cb(all ? list(r.docs) : snap(r.doc)); }).catch(bad || function () {}); }; watchers.push([path, go]); go(); return function () {}; };
  var db = {
    doc: function (p) { return { get: function () { return ask('/db', { op: 'get', path: p }).then(function (r) { return snap(r.doc); }); }, set: function (v) { return ask('/db', { op: 'set', path: p, value: v }); }, delete: function () { return ask('/db', { op: 'delete', path: p }); }, onSnapshot: function (cb, bad) { return watch(p, false, cb, bad); } }; },
    collection: function (p) { return { onSnapshot: function (cb, bad) { return watch(p, true, cb, bad); } }; }
  };
  var sample = { limits: function () { return Promise.resolve({ webSearch: true }); }, json: function (_, o) { return ask('/look', { what: o.what, person: o.person, name: o.name }); } };
  window.FAMILY_ASK = ask;
  window.claude = { use: function (n) { return Promise.resolve(n === 'db' ? db : n === 'sample' ? sample : n === 'assets' ? { upload: function (b) { return ask('/photo', b, 'image/jpeg'); } } : null); } };
  var es = new EventSource('/changes');
  es.onmessage = function (e) { if (e.data.indexOf('v:') === 0) { if (e.data.slice(2) !== window.FAMILY_TV_V && (window.FAMILY_TV_SCREEN || !document.querySelector('#set:not([hidden])'))) location.reload(); return; } watchers.forEach(function (w) { if (e.data.indexOf(w[0]) === 0) w[1](); }); };
  if (!window.FAMILY_TV_SCREEN) { // on a phone: a way to teach the TV where a show is
    setInterval(function () { var p = document.querySelector('#live .picks'); if (!p || p.querySelector('.teach')) return; var a = document.createElement('a'); a.className = 'plain teach'; a.href = '/shows'; a.textContent = 'Add show'; a.style.textDecoration = 'none'; p.appendChild(a); }, 300);
    return;
  }
  // Only on the TV itself: open the TV's own apps, and remember whose screen is up.
  var toast = function (t) { var d = document.createElement('div'); d.textContent = t; d.style.cssText = 'position:fixed;left:50%;bottom:6%;transform:translateX(-50%);z-index:99;background:#fff;color:#16181c;font:600 24px sans-serif;padding:16px 26px;border-radius:14px'; document.body.appendChild(d); setTimeout(function () { d.remove(); }, 4500); };
  var open = function (b) { ask('/open', b).then(function (r) { if (r.say) toast(r.say); }).catch(function () { toast('The laptop is not answering.'); }); };
  window.TV = { openUrl: function (u) { open({ url: u }); }, open: function (p) { open({ pkg: p }); }, saver: function () { open({ saver: 1 }); } };
  var last, errs = [], hello = function () { ask('/hello', { ua: navigator.userAgent, w: innerWidth, h: innerHeight, errors: errs }).catch(function () {}); };
  // A small pencil in the corner of Who's watching. Pressing it shows the code to scan, big, in the middle.
  var css = document.createElement('style');
  css.textContent = '#edit{position:absolute;right:2.6vw;bottom:2.6vw;width:3.4vw;height:3.4vw;min-width:0;min-height:0;padding:0;border-radius:50%;background:#ffffff1f;color:#fff;display:grid;place-items:center;opacity:.75}#edit:focus{opacity:1}#edit svg{width:58%;height:58%;display:block}' +
    '#scan{position:fixed;inset:0;z-index:99;background:#070a10e0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2.6vh;color:#fff;font:600 2vw/1.3 Inter,Arial,sans-serif;text-align:center}#scan div{height:54vh;width:54vh;background:#fff;border-radius:2vh;overflow:hidden;line-height:0}#scan svg{width:100%;height:100%}#scan p{margin:0}#scan small{font:500 1.3vw Inter,Arial,sans-serif;opacity:.75}';
  (document.head || document.documentElement).appendChild(css);
  var code = null, close = function () { if (!code) return; code.remove(); code = null; var b = document.getElementById('edit'); if (b) b.focus({ preventScroll: true }); };
  var show = function () { if (code) return; code = document.createElement('div'); code.id = 'scan'; code.setAttribute('role', 'dialog'); code.innerHTML = '<div>' + window.FAMILY_TV_QR + '</div><p>Scan with your phone to change a screen</p><small>Press Back or OK to close</small>'; code.onclick = close; document.body.appendChild(code); };
  // While the code is up, the remote only closes it.
  addEventListener('keydown', function (e) { if (!code) return; e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat && /^(Enter|Escape|Backspace|GoBack|BrowserBack| )$/.test(e.key)) close(); }, true);
  setInterval(function () {
    var p = document.querySelector('#live .pickscr');
    if (!p) return close();
    if (p.querySelector('#edit')) return;
    var b = document.createElement('button'); b.id = 'edit'; b.setAttribute('aria-label', 'Change a screen');
    b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.6 11.5A8.6 8.6 0 1 1 12.5 3.4"/><path d="M9 15l.8-3.4L18 3.4a1.8 1.8 0 0 1 2.6 2.6l-8.2 8.2z"/></svg>';
    b.onclick = function (e) { e.stopPropagation(); show(); }; p.appendChild(b);
  }, 150);
  setInterval(function () { var h = location.hash.slice(1); if (h === last || !document.querySelector('#live .scr')) return; last = h; ask('/who', { who: h }).catch(function () {}); }, 300);
  addEventListener('error', function (e) { errs.push(String(e.message).slice(0, 200)); hello(); });
  addEventListener('load', function () { setTimeout(hello, 800); });
})();
