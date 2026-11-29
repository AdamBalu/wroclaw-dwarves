(() => {
'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[̀-ͯ]/g, '');

const HAT = '<svg viewBox="0 0 60 80" aria-hidden="true"><path d="M30 2c7 9 13 20 15 32H15C17 22 23 11 30 2z"/><circle cx="30" cy="44" r="11"/><path d="M12 80c0-16 8-26 18-26s18 10 18 26z"/></svg>';
const TICK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 17-7-4-7 4z" fill="currentColor"/></svg>';
const CAM = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 7h3l2-3h6l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="13" r="3.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
const LOC = { overhead: 'up high, look up', indoor: 'indoors', 'shop window': 'in a shop window', windowsill: 'on a windowsill', window: 'in a window', wall: 'on a wall', bench: 'on a bench', rooftop: 'on a roof', stone: 'on a stone', table: 'on a table', surface: 'at ground level' };
const ACC = { private: 'private ground, look from outside', customers: 'customers only', permit: 'needs permission', permissive: 'during opening hours' };

const CENTER = [51.1100, 17.0320];   // Rynek
const REACH = 40;                    // metres: close enough to catch
const PIN_ZOOM = 17;                 // from this zoom on, dwarves are full pins instead of dots
const CAP = '#d62839', FOIL = '#f4c95d';
// The sync service for shared albums (worker/worker.js). On this PC it is the local test copy.
const SYNC_URL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'http://' + location.hostname + ':8787' : 'https://dwarf-hunt-sync.a-baluseskul.workers.dev';
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTVWXYZ23456789', CODE_RE = /^[A-HJKMNP-TV-Z2-9]{10}$/;
const store = {
  get(k) { try { return localStorage.getItem('dh.' + k); } catch (e) { return null; } },
  set(k, v) { try { if (v == null) localStorage.removeItem('dh.' + k); else localStorage.setItem('dh.' + k, String(v)); } catch (e) { /* storage blocked */ } },
};

const S = { list: [], byId: {}, caught: {}, pos: null, acc: 0, follow: true, hideCaught: false, inReach: new Set(), nearest: null,
  pinSize: 0, geo: 'wait', view: 'map', sheetId: null, sheetUrl: null, mode: null, pending: null, target: null, nearHtml: '',
  album: store.get('album'), me: store.get('name') || '', cursor: +store.get('cursor') || 0, joinCode: null, syncErr: null, waiting: 0, stuck: 0 };

/* ---------- storage: photos live in this browser; a shared album also copies them to the sync service ---------- */
let idb = null;
const openDb = () => new Promise((res, rej) => {
  const r = indexedDB.open('dwarf-hunt', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('caught', { keyPath: 'id' });
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const tx = (mode, fn) => new Promise((res, rej) => {
  const t = idb.transaction('caught', mode); const req = fn(t.objectStore('caught'));
  t.oncomplete = () => res(req && req.result); t.onerror = t.onabort = () => rej(t.error);
});

/* ---------- small helpers ---------- */
const dist = (a, b, c, d) => { const k = 111320; return Math.hypot((d - b) * k * Math.cos(a * Math.PI / 180), (c - a) * k); };
const bearing = (a, b, c, d) => (Math.atan2((d - b) * Math.cos(a * Math.PI / 180), c - a) * 180 / Math.PI + 360) % 360;
const compass = b => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(b / 45) % 8];
const fmtDist = m => m < 10 ? 'right here' : m < 1000 ? Math.round(m / 5) * 5 + ' m' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km';
const fmtDate = at => { try { return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); } catch (e) { return ''; } };
const addr = d => d.s + (d.h ? ' ' + d.h : '');
function hint(d) {
  const p = []; if (d.d) p.push(d.d);
  if (d.loc && LOC[d.loc]) p.push(LOC[d.loc]); else if (d.loc && !/^(outdoor|overground)$/.test(d.loc)) p.push(d.loc);
  if (d.ind) p.push('indoors'); if (d.lv) p.push('floor ' + d.lv); if (d.ac && ACC[d.ac]) p.push(ACC[d.ac]); if (d.oh) p.push('open ' + d.oh);
  return p.join(' · ');
}
let toastTimer = 0;
function toast(text) { const t = $('toast'); t.textContent = text; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3500); }
const caughtCount = () => Object.keys(S.caught).length;

function shrink(file, max, q) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), im = new Image();
    im.onload = () => {
      const s = Math.min(1, max / Math.max(im.width, im.height)), c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(im.width * s)); c.height = Math.max(1, Math.round(im.height * s));
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      c.toBlob(b => b ? res(b) : rej(new Error('image')), 'image/jpeg', q);
    };
    im.onerror = () => { URL.revokeObjectURL(url); rej(new Error('image')); };
    im.src = url;
  });
}
// Where a JPEG says it was taken, when the phone left that in the file.
function exifGps(buf) {
  try {
    const v = new DataView(buf); if (v.getUint16(0) !== 0xFFD8) return null; let o = 2;
    while (o + 4 < v.byteLength) {
      const m = v.getUint16(o), len = v.getUint16(o + 2);
      if (m === 0xFFE1 && v.getUint32(o + 4) === 0x45786966) {
        const t = o + 10, le = v.getUint16(t) === 0x4949, u16 = p => v.getUint16(p, le), u32 = p => v.getUint32(p, le);
        const ifd = (p, fn) => { const n = u16(p); for (let k = 0; k < n; k++) fn(u16(p + 2 + k * 12), p + 2 + k * 12); };
        let g = 0; ifd(t + u32(t + 4), (tag, e) => { if (tag === 0x8825) g = t + u32(e + 8); }); if (!g) return null;
        const r = {}, dms = e => { const p = t + u32(e + 8); return [0, 8, 16].reduce((s, x, k) => s + u32(p + x) / (u32(p + x + 4) || 1) / Math.pow(60, k), 0); };
        ifd(g, (tag, e) => { if (tag === 1) r.ns = String.fromCharCode(v.getUint8(e + 8)); if (tag === 3) r.ew = String.fromCharCode(v.getUint8(e + 8)); if (tag === 2) r.la = dms(e); if (tag === 4) r.lo = dms(e); });
        if (r.la == null || r.lo == null || (!r.la && !r.lo)) return null;
        return [r.ns === 'S' ? -r.la : r.la, r.ew === 'W' ? -r.lo : r.lo];
      }
      if ((m & 0xFF00) !== 0xFF00) break; o += 2 + len;
    }
  } catch (e) { /* not a readable JPEG header */ }
  return null;
}

/* ---------- map ---------- */
const dark = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches;
const map = L.map('map', { zoomControl: false, minZoom: 11, maxZoom: 19, attributionControl: false }).setView(CENTER, 16);
L.control.attribution({ position: 'bottomleft', prefix: false }).addTo(map);
const OSM_ATTR = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: OSM_ATTR }).addTo(map);
if (dark) $('map').classList.add('night');

const dotCanvas = L.canvas({ padding: 0.3, tolerance: 10 });
const dots = L.layerGroup(), pinLayer = L.layerGroup().addTo(map), pins = new Map();
let meMarker = null, accCircle = null;

const shown = d => !(S.hideCaught && S.caught[d.i]);
function pinIcon(d) {
  const c = S.caught[d.i], reach = !c && S.inReach.has(d.i);
  const inner = c ? (c.thumb ? '<img src="' + c.thumb + '" alt="">' : TICK) : HAT;
  const s = S.pinSize;
  return L.divIcon({ className: '', html: '<div class="pin' + (c ? ' got' : '') + (reach ? ' reach' : '') + '" style="--s:' + s + 'px">' + inner + '</div>', iconSize: [s, s + 8], iconAnchor: [s / 2, s + 8] });
}
function refreshMap() {
  if (map.getZoom() < PIN_ZOOM) {
    pins.forEach(m => pinLayer.removeLayer(m)); pins.clear();
    if (!map.hasLayer(dots)) dots.addTo(map);
    S.list.forEach(d => { const on = shown(d), has = dots.hasLayer(d._dot); if (on && !has) dots.addLayer(d._dot); else if (!on && has) dots.removeLayer(d._dot); });
  } else {
    if (map.hasLayer(dots)) map.removeLayer(dots);
    const size = map.getZoom() >= 18 ? 42 : 30;   // small pins while the street is still crowded on screen
    if (size !== S.pinSize) { pins.forEach(m => pinLayer.removeLayer(m)); pins.clear(); S.pinSize = size; }
    const b = map.getBounds().pad(0.25);
    S.list.forEach(d => {
      const on = shown(d) && b.contains([d.la, d.lo]), m = pins.get(d.i);
      if (on && !m) {
        const mk = L.marker([d.la, d.lo], { icon: pinIcon(d), keyboard: false, zIndexOffset: S.caught[d.i] ? 0 : 200 }).on('click', () => openDwarf(d));
        pinLayer.addLayer(mk); pins.set(d.i, mk);
      } else if (!on && m) { pinLayer.removeLayer(m); pins.delete(d.i); }
    });
  }
}
function repaintPin(d) {
  const m = pins.get(d.i); if (m) { m.setIcon(pinIcon(d)); m.setZIndexOffset(S.caught[d.i] ? 0 : 200); }
  d._dot.setStyle({ fillColor: S.caught[d.i] ? FOIL : CAP });
}
map.on('moveend zoomend', refreshMap);
map.on('dragstart', () => { S.follow = false; $('btn-locate').classList.remove('on'); });

function showOnMap(d) {
  show('map'); closeSheet(); S.follow = false; $('btn-locate').classList.remove('on');
  if (S.hideCaught && S.caught[d.i]) setHideCaught(false);
  map.setView([d.la, d.lo], 18, { animate: false }); refreshMap();
  const m = pins.get(d.i), el = m && m.getElement(); if (el && el.firstChild) el.firstChild.classList.add('ping');
}

/* ---------- where am I ---------- */
function onPos(lat, lon, acc) {
  const first = !S.pos; S.pos = [lat, lon]; S.acc = acc || 0; S.geo = 'ok';
  if (!meMarker) {
    meMarker = L.marker(S.pos, { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }), interactive: false, zIndexOffset: 1000 }).addTo(map);
    accCircle = L.circle(S.pos, { radius: S.acc, stroke: false, fillColor: '#2f6fed', fillOpacity: 0.12, interactive: false }).addTo(map);
  } else { meMarker.setLatLng(S.pos); accCircle.setLatLng(S.pos).setRadius(S.acc); }
  updateNear();
  // Far from Wrocław (trying it at home): leave the map on the dwarves instead of jumping away.
  if (first && S.nearest && S.nearest._m > 30000) { S.follow = false; $('btn-locate').classList.remove('on'); }
  if (S.follow) { if (first) map.setView(S.pos, Math.max(map.getZoom(), 18), { animate: false }); else map.panTo(S.pos, { animate: true }); }
  if (first) refreshMap();
}
let watchId = null;
function startGeo() {
  const fake = new URLSearchParams(location.search).get('at');   // ?at=51.1099,17.0326 for trying it at a desk
  if (fake) { const p = fake.split(',').map(Number); if (p.length === 2 && p.every(isFinite)) { onPos(p[0], p[1], 8); return; } }
  if (!navigator.geolocation) { S.geo = 'none'; renderNear(); return; }
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  S.geo = S.pos ? 'ok' : 'wait'; renderNear();
  watchId = navigator.geolocation.watchPosition(
    p => onPos(p.coords.latitude, p.coords.longitude, p.coords.accuracy),
    e => { if (e.code === 1) S.geo = 'denied'; else if (!S.pos) S.geo = 'lost'; renderNear(); },
    { enableHighAccuracy: true, maximumAge: 4000, timeout: 20000 });
}
function updateNear() {
  if (S.pos) {
    let best = null; const now = new Set();
    for (const d of S.list) {
      d._m = dist(S.pos[0], S.pos[1], d.la, d.lo);
      if (S.caught[d.i]) continue;
      if (d._m <= REACH) now.add(d.i);
      if (!best || d._m < best._m) best = d;
    }
    const changed = [...now].filter(i => !S.inReach.has(i)), gone = [...S.inReach].filter(i => !now.has(i));
    S.inReach = now; S.nearest = best;
    changed.concat(gone).forEach(i => repaintPin(S.byId[i]));
    if (changed.length && navigator.vibrate) { try { navigator.vibrate(180); } catch (e) { /* not allowed before a tap */ } }
  }
  renderNear();
}
function renderNear() {
  const el = $('near'); let html, cls = 'near';
  if (!S.list.length) html = '<div class="txt"><b>Opening the map…</b></div>';
  else if (!S.pos) {
    cls += ' wrap';
    if (S.geo === 'denied') html = '<div class="txt"><b>Location is switched off</b><span>Allow location for this page in your browser settings to see the dwarves near you.</span></div><button class="btn" data-near="geo">Try again</button>';
    else if (S.geo === 'none') html = '<div class="txt"><b>This browser has no location</b><span>You can still browse the map and add photos by hand.</span></div>';
    else if (S.geo === 'lost') html = '<div class="txt"><b>Can\'t find you yet</b><span>Step outside or wait a moment for GPS.</span></div><button class="btn" data-near="geo">Try again</button>';
    else html = '<div class="txt"><b>Finding you…</b><span>Allow location when your phone asks.</span></div>';
  } else if (!S.nearest) { cls += ' wrap'; html = '<div class="txt"><b>Every dwarf is caught</b><span>All ' + S.list.length + ' of them. The album is complete.</span></div>'; }
  else {
    const d = S.nearest, n = S.inReach.size, b = bearing(S.pos[0], S.pos[1], d.la, d.lo);
    if (d._m > 30000) { cls += ' wrap'; html = '<div class="txt"><b>The dwarves are ' + fmtDist(d._m) + ' away</b><span>Browse the map now. Pins light up around you once you are in Wrocław.</span></div>'; }
    else {
      if (n) cls += ' reach';
      html = '<div class="arrow"><div style="transform:rotate(' + Math.round(b) + 'deg)">' + ARROW + '</div></div>' +
        '<button class="txt" data-near="fly"><b>' + (n ? 'In reach: ' : '') + esc(d.n) + '</b><span>' + fmtDist(d._m) + (d._m >= 10 ? ' ' + compass(b) : '') + ' · ' + esc(addr(d)) + (n > 1 ? ' · +' + (n - 1) + ' more in reach' : '') + '</span></button>' +
        '<button class="btn main" data-near="' + (n ? 'catch' : 'open') + '">' + (n ? CAM + ' Catch' : 'Details') + '</button>';
    }
  }
  if (html === S.nearHtml && el.className === cls) return;
  S.nearHtml = html; el.className = cls; el.innerHTML = html;
}

/* ---------- sheets ---------- */
function openSheet(html) { $('sheet').innerHTML = html; $('sheet').scrollTop = 0; $('shade').hidden = false; }
function closeSheet() {
  $('shade').hidden = true; $('sheet').textContent = ''; S.sheetId = null; S.mode = null;
  if (S.sheetUrl) { URL.revokeObjectURL(S.sheetUrl); S.sheetUrl = null; }
  if (S.pending) { URL.revokeObjectURL(S.pending.url); S.pending = null; }
  S.joinCode = null;
}
const headHtml = (title, sub, pre) => '<div class="head">' + (pre || '') + '<div>' + title + (sub || '') + '</div><button class="x" data-act="close" aria-label="Close">×</button></div>';

function openDwarf(d, askRelease) {
  const c = S.caught[d.i], h = hint(d);
  let html = headHtml('<p class="sub">No. ' + d.no + (c ? ' · caught ' + esc(fmtDate(c.at)) + (c.by ? ' by ' + esc(c.by) : '') : '') + '</p><h3>' + esc(d.n) + '</h3>', d.a ? '<p class="sub">also ' + esc(d.a) + '</p>' : '');
  if (c && c.thumb) html += '<img class="big" id="bigphoto" alt="Your photo of ' + esc(d.n) + '" src="' + c.thumb + '">';
  if (!c && S.inReach.has(d.i)) html += '<p class="inreach">He is within reach. Go and get him.</p>';
  html += '<dl><dt>Where</dt><dd>' + esc(addr(d)) + (S.pos && d._m != null && d._m < 30000 ? ' · ' + fmtDist(d._m) + (d._m >= 10 ? ' from you' : '') : '') + '</dd>' +
    (h ? '<dt>Hint</dt><dd>' + esc(h) + '</dd>' : '') + (d.ins ? '<dt>Plaque</dt><dd>' + esc(d.ins) + '</dd>' : '') +
    (d.y ? '<dt>Since</dt><dd>' + esc(d.y) + (d.ar ? ', by ' + esc(d.ar) : '') + '</dd>' : '') + '</dl>';
  html += '<div class="acts"><button class="btn main grow" data-act="cam">' + CAM + (c ? ' Take a new photo' : ' Catch with a photo') + '</button>' +
    '<button class="btn" data-act="gal">Pick from gallery</button>' +
    (S.view === 'album' ? '<button class="btn" data-act="goto">Show on map</button>' : '') +
    '<a class="btn" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=' + d.la + ',' + d.lo + '&travelmode=walking">Walk there</a>' +
    (d.im ? '<a class="btn" target="_blank" rel="noopener" href="' + esc(d.im) + '">What he looks like</a>' : '') + '</div>';
  html += '<div class="acts">' + (c
    ? (askRelease ? '<button class="btn danger" data-act="release">Yes, release him and delete the photo</button>' : '<button class="btn danger" data-act="ask-release">Release him</button>')
    : '<button class="btn quiet" data-act="nophoto">Mark as caught without a photo</button>') + '</div><p class="msg" id="msg" hidden></p>';
  openSheet(html); S.sheetId = d.i;
  if (c && c.has && idb) tx('readonly', s => s.get(d.i)).then(rec => {
    const img = $('bigphoto'); if (!rec || !rec.photo || !img || S.sheetId !== d.i) return;
    if (S.sheetUrl) URL.revokeObjectURL(S.sheetUrl); S.sheetUrl = URL.createObjectURL(rec.photo); img.src = S.sheetUrl;
  }).catch(() => {});
}

function rowHtml(d, extra) {
  const far = S.pos && d._m != null && d._m < 30000 ? fmtDist(d._m) : '';
  return '<button class="row" data-pick="' + d.i + '"><b>' + d.no + '</b><span>' + esc(d.n) + '<em>' + esc(addr(d)) + (far ? ' · ' + far : '') + (extra ? ' · ' + esc(extra) : '') + '</em></span>' + (S.caught[d.i] ? '<i>caught</i>' : '') + '</button>';
}
function openSearch(mode) {
  let html;
  if (mode === 'assign') {
    html = headHtml('<h3>Which dwarf is this?</h3>', '<p class="sub">Type the street it was taken on, or the name on his plaque.</p>', '<img class="thumb" alt="" src="' + S.pending.url + '">');
    if (S.pending.near.length) html += '<p class="lbl">Closest to where the photo was taken</p><div class="rows">' + S.pending.near.map(x => rowHtml(x.d, Math.round(x.m) + ' m from the photo')).join('') + '</div>';
  } else html = headHtml('<h3>Find a dwarf</h3>', '<p class="sub">Type a street or a dwarf\'s name.</p>');
  html += '<input class="field" id="pq" type="search" placeholder="Street or dwarf name" aria-label="Street or dwarf name" autocomplete="off" style="flex:none"><div class="rows" id="pr"></div><p class="msg" id="msg" hidden></p>';
  openSheet(html); S.mode = mode; renderResults();
  if (mode === 'goto') $('pq').focus();
}
function renderResults() {
  const q = norm($('pq').value.trim()), box = $('pr'); let hits, label = '';
  if (q.length < 2) {
    if (S.mode !== 'goto' || !S.pos || !S.nearest || S.nearest._m > 30000) { box.textContent = ''; return; }
    hits = S.list.filter(d => !S.caught[d.i]).sort((a, b) => a._m - b._m).slice(0, 8); label = '<p class="lbl" style="margin:4px 0">Closest ones you still need</p>';
  } else {
    hits = S.list.filter(d => d.key.includes(q)).sort((a, b) => (!!S.caught[a.i]) - (!!S.caught[b.i]) || (S.pos ? a._m - b._m : 0)).slice(0, 40);
  }
  box.innerHTML = hits.length ? label + hits.map(d => rowHtml(d, hint(d))).join('') : '<p class="sub">Nothing found. Try a shorter part of the name.</p>';
}

/* ---------- catching ---------- */
function sheetMsg(text) { const m = $('msg'); if (m && !$('shade').hidden) { m.hidden = false; m.textContent = text; } else toast(text); }
async function catchDwarf(d, file) {
  const old = S.caught[d.i];
  const rec = { id: d.i, at: old ? old.at : new Date().toISOString(), by: S.me || (old && old.by) || '', photo: null, thumb: null, seq: null, dirty: S.album ? 'put' : null, rev: Date.now() };
  if (file) {
    sheetMsg('Sticking him in…');
    try { rec.photo = await shrink(file, 1400, 0.82); rec.thumb = await shrink(file, 360, 0.8); }
    catch (e) { sheetMsg('That file is not a photo this album can read. Pick a JPEG or PNG picture.'); return; }
  }
  if (idb) {
    try { await tx('readwrite', s => s.put(rec)); }
    catch (e) { sheetMsg('The phone refused to save the photo, probably out of storage. Free some space and try again.'); return; }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }
  if (old && old.thumb) URL.revokeObjectURL(old.thumb);
  S.caught[d.i] = { at: rec.at, by: rec.by, has: !!rec.photo, thumb: rec.thumb ? URL.createObjectURL(rec.thumb) : null };
  closeSheet(); afterChange(d); localChange();
  if (old) openDwarf(d); else celebrate(d);
}
async function release(d) {
  const c = S.caught[d.i]; if (!c) return;
  if (idb) {
    try { await tx('readwrite', s => S.album ? s.put({ id: d.i, gone: true, at: new Date().toISOString(), dirty: 'del', rev: Date.now() }) : s.delete(d.i)); }
    catch (e) { sheetMsg('Could not release him. Try again.'); return; }
  }
  if (c.thumb) URL.revokeObjectURL(c.thumb);
  delete S.caught[d.i]; closeSheet(); afterChange(d); localChange();
}
function afterChange(d) { repaintPin(d); refreshMap(); updateNear(); paintSlot(d); renderCounts(); filterAlbum(); }
function celebrate(d) {
  const c = S.caught[d.i];
  let rays = ''; for (let k = 0; k < 12; k++) rays += '<i style="--k:' + k + '"></i>';
  $('party').innerHTML = '<div class="party"><div class="rays">' + rays + '</div><div class="sticker">' + (c.thumb ? '<img alt="" src="' + c.thumb + '">' : HAT) + '</div>' +
    '<p class="eyebrow">Caught · No. ' + d.no + '</p><h2>' + esc(d.n) + '</h2><p class="tally">' + caughtCount() + ' of ' + S.list.length + ' in your album</p>' +
    '<button class="btn" type="button">Keep hunting</button></div>';
  $('party').hidden = false;
  if (navigator.vibrate) { try { navigator.vibrate([60, 40, 120]); } catch (e) { /* ignore */ } }
}
async function gotFile(file) {
  if (S.target) { const d = S.target; S.target = null; await catchDwarf(d, file); return; }
  let near = [];
  try { const p = exifGps(await file.slice(0, 262144).arrayBuffer()); if (p) near = S.list.map(d => ({ d, m: dist(p[0], p[1], d.la, d.lo) })).filter(x => x.m < 400).sort((a, b) => a.m - b.m).slice(0, 5); } catch (e) { /* no location in the file */ }
  let url; try { url = URL.createObjectURL(await shrink(file, 360, 0.8)); } catch (e) { toast('That file is not a photo this album can read.'); return; }
  closeSheet(); S.pending = { file, url, near }; openSearch('assign');
}

/* ---------- shared album: sync ---------- */
// Local first: a catch is saved on the phone at once and marked dirty; sync() sends dirty ones, then fetches what the
// other phone did since the last cursor. The service numbers every change per album (seq); the newest write wins.
let syncing = false, syncQueued = false, syncTimer = 0;
const setCursor = n => { S.cursor = n; store.set('cursor', n); };
const net = (url, opts) => fetch(url, opts).catch(() => { throw new Error('offline'); });
function localChange() { if (!S.album) return; countWaiting().then(renderSync); clearTimeout(syncTimer); syncTimer = setTimeout(sync, 300); }
async function countWaiting() {
  if (!idb) return; const all = await tx('readonly', s => s.getAll());
  S.waiting = all.filter(r => r.dirty === 'put' || r.dirty === 'del').length; S.stuck = all.filter(r => r.dirty === 'stuck').length;
}
async function sync() {
  if (!S.album || !idb) return;
  if (syncing) { syncQueued = true; return; }
  syncing = true; const album = S.album;
  try {
    if (store.get('merge')) { await pull(album); await markLocalOnly(); store.set('merge', null); }   // just joined: take theirs, then offer mine
    await push(album); await pull(album);
    S.syncErr = null;
  } catch (e) { if (S.album === album) S.syncErr = e.message === 'gone' ? 'gone' : 'offline'; }
  syncing = false; await countWaiting().catch(() => {}); renderSync();
  if (syncQueued) { syncQueued = false; sync(); }
}
async function push(album) {
  const all = await tx('readonly', s => s.getAll());
  for (const r of all) {
    if (r.dirty !== 'put' && r.dirty !== 'del') continue;
    if (S.album !== album) throw new Error('stale');
    const url = SYNC_URL + '/a/' + album + '/c/' + r.id; let res;
    if (r.dirty === 'del') res = await net(url, { method: 'DELETE' });
    else {
      const f = new FormData(); f.set('at', r.at); f.set('by', r.by || S.me || '');
      if (r.photo) {
        f.set('photo', r.photo.size > 600000 ? await shrink(r.photo, 1280, 0.72) : r.photo, 'photo.jpg');
        f.set('thumb', r.thumb || await shrink(r.photo, 360, 0.8), 'thumb.jpg');
      }
      res = await net(url, { method: 'PUT', body: f });
    }
    if (res.status === 404) throw new Error('gone');
    if (res.status >= 500 && res.status !== 507) throw new Error('offline');
    const cur = await tx('readonly', s => s.get(r.id));
    if (!cur || cur.rev !== r.rev) continue;                       // changed again while it was being sent
    if (!res.ok) { cur.dirty = 'stuck'; await tx('readwrite', s => s.put(cur)); continue; }
    const out = await res.json();
    if (r.dirty === 'del') await tx('readwrite', s => s.delete(r.id));
    else { cur.dirty = null; cur.seq = out.seq; await tx('readwrite', s => s.put(cur)); }
  }
}
async function pull(album) {
  const news = [];
  try {
    for (;;) {
      const res = await net(SYNC_URL + '/a/' + album + '/changes?since=' + S.cursor);
      if (res.status === 404) throw new Error('gone'); if (!res.ok) throw new Error('offline');
      const data = await res.json();
      for (const c of data.changes) {
        if (S.album !== album) throw new Error('stale');
        const got = await applyRemote(album, c); if (got) news.push(got);
        setCursor(c.seq);
      }
      setCursor(Math.max(S.cursor, data.seq));
      if (data.changes.length < 500) break;
    }
  } finally {
    if (news.length) {
      refreshMap(); updateNear(); renderCounts(); filterAlbum();
      const fresh = news.filter(n => n.fresh && n.by !== S.me);
      if (fresh.length === 1) toast((fresh[0].by || 'Your partner') + ' caught ' + fresh[0].d.n);
      else if (fresh.length > 1) toast(fresh.length + ' new catches in the shared album');
    }
  }
}
async function applyRemote(album, c) {
  const d = S.byId[c.d]; if (!d) return null;
  const cur = await tx('readonly', s => s.get(c.d));
  if (cur && cur.seq === c.seq) return null;                                   // my own change coming back
  if (cur && (cur.dirty === 'put' || cur.dirty === 'del')) return null;        // mine is newer and still to be sent
  const old = S.caught[c.d];
  if (c.del) {
    if (!cur) return null;
    await tx('readwrite', s => s.delete(c.d));
    if (old) { if (old.thumb) URL.revokeObjectURL(old.thumb); delete S.caught[c.d]; repaintPin(d); paintSlot(d); }
    return { d, by: c.by, fresh: false };
  }
  let thumb = null, photo = null;
  if (c.photo) { thumb = await remoteBlob(album, c, 'thumb'); photo = thumb && await remoteBlob(album, c, 'photo'); }
  await tx('readwrite', s => s.put({ id: c.d, at: c.at, by: c.by, thumb, photo, seq: c.seq, dirty: null, rev: Date.now() }));
  if (old && old.thumb) URL.revokeObjectURL(old.thumb);
  S.caught[c.d] = { at: c.at, by: c.by, has: !!photo, thumb: thumb ? URL.createObjectURL(thumb) : null };
  repaintPin(d); paintSlot(d);
  return { d, by: c.by, fresh: !old };
}
async function remoteBlob(album, c, part) {
  const res = await net(SYNC_URL + '/a/' + album + '/c/' + c.d + '/' + part + '?v=' + c.seq);
  if (res.status === 404) return null; if (!res.ok) throw new Error('offline');
  return res.blob();
}
async function markLocalOnly() {
  const all = await tx('readonly', s => s.getAll());
  for (const r of all) { if (r.gone || r.seq != null || r.dirty) continue; r.dirty = 'put'; r.by = r.by || S.me; r.rev = Date.now(); await tx('readwrite', s => s.put(r)); }
}
async function resetSyncMarks() {
  const all = await tx('readonly', s => s.getAll());
  for (const r of all) {
    if (r.gone) await tx('readwrite', s => s.delete(r.id));
    else if (r.seq != null || r.dirty) { r.seq = null; r.dirty = null; await tx('readwrite', s => s.put(r)); }
  }
}
function newCode() { const a = new Uint8Array(10); crypto.getRandomValues(a); return Array.from(a, x => CODE_CHARS[x % CODE_CHARS.length]).join(''); }
async function enterAlbum(code, create) {
  let res;
  try { res = await fetch(SYNC_URL + '/a/' + code + (create ? '' : '/changes?since=999999999'), { method: create ? 'PUT' : 'GET' }); } catch (e) { return 'offline'; }
  if (res.status === 404) return 'nocode'; if (!res.ok) return res.status === 507 ? 'full' : 'offline';
  await resetSyncMarks();
  S.album = code; store.set('album', code); setCursor(0); store.set('merge', '1'); S.syncErr = null;
  sync(); return null;
}
async function leaveAlbum() {
  S.album = null; store.set('album', null); store.set('merge', null); setCursor(0); S.syncErr = null; S.waiting = 0; S.stuck = 0;
  if (idb) await resetSyncMarks();
  renderSync();
}
function syncText() {
  if (S.syncErr === 'gone') return 'This shared album no longer exists on the service. Your photos are still on this phone.';
  const w = S.waiting ? S.waiting + (S.waiting === 1 ? ' catch' : ' catches') + ' waiting to be sent' : '';
  if (S.syncErr) return 'No connection' + (w ? ', ' + w : '') + '. It retries by itself.';
  return (w ? w.charAt(0).toUpperCase() + w.slice(1) : 'Everything is shared') + (S.stuck ? ' · ' + S.stuck + ' could not be shared' : '');
}
function renderSync() {
  const line = $('syncline'); line.hidden = !S.album; line.textContent = S.album ? 'Shared album · ' + syncText() : '';
  $('btn-share').classList.toggle('on', !!S.album);
  $('btn-share').classList.toggle('warn', !!S.album && (!!S.syncErr || S.waiting > 0 || S.stuck > 0));
  $('btn-share2').textContent = S.album ? 'Shared album' : 'Share the album';
  const st = $('syncstate'); if (st) st.textContent = syncText();
}

function openShare(askLeave) {
  const name = '<label class="lbl" for="myname">Your name</label><input class="field" id="myname" maxlength="20" autocomplete="given-name" value="' + esc(S.me) + '" placeholder="Shown next to your catches" style="flex:none">';
  let html;
  if (!idb) html = headHtml('<h3>Hunt together</h3>', '<p class="sub">This browser is not keeping data (private window?), so a shared album cannot work here.</p>');
  else if (S.joinCode) {
    html = headHtml('<h3>Join the shared album</h3>', '<p class="sub">You were invited to a shared dwarf album. Every catch and photo shows up for both of you.' +
      (S.album ? ' You are in another shared album now; joining switches this phone to the new one.' : '') + ' Catches already on this phone are added to it.</p>') +
      name + '<div class="acts"><button class="btn main grow" data-act="join-link">Join</button></div>';
  } else if (!S.album) {
    html = headHtml('<h3>Hunt together</h3>', '<p class="sub">Share one album with someone. Every catch and photo shows up for both of you.</p>') + name +
      '<div class="acts"><button class="btn main grow" data-act="create">Start a shared album</button></div>' +
      '<p class="lbl">Or join theirs</p><div class="acts"><input class="field" id="joincode" placeholder="Their code, like ABCDE-FGHJK" aria-label="Their code" autocapitalize="characters" autocomplete="off" spellcheck="false"><button class="btn" data-act="join-code">Join</button></div>';
  } else {
    html = headHtml('<h3>Shared album</h3>', '<p class="sub" id="syncstate">' + esc(syncText()) + '</p>') +
      '<p class="lbl">Invite link</p><p class="link" id="invite">' + esc(location.origin + location.pathname + '#join=' + S.album) + '</p>' +
      '<div class="acts"><button class="btn main" data-act="send">Send the link</button><button class="btn" data-act="copy">Copy the link</button></div>' +
      '<p class="lbl">Or the code to type in</p><p class="code">' + S.album.slice(0, 5) + '-' + S.album.slice(5) + '</p>' + name +
      '<div class="acts">' + (askLeave ? '<button class="btn danger" data-act="leave">Yes, stop sharing on this phone</button>' : '<button class="btn danger" data-act="ask-leave">Leave the shared album</button>') + '</div>';
  }
  openSheet(html + '<p class="msg" id="msg" hidden></p>'); S.mode = 'share';
}
function shareAct(act) {
  if (act === 'create' || act === 'join-code' || act === 'join-link') {
    const name = ($('myname').value || '').trim().slice(0, 20);
    if (!name) { sheetMsg('Type your name first.'); $('myname').focus(); return true; }
    S.me = name; store.set('name', name);
    let code = act === 'create' ? newCode() : S.joinCode;
    if (act === 'join-code') {
      code = ($('joincode').value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!CODE_RE.test(code)) { sheetMsg('That code does not look right. It has 10 letters and digits.'); return true; }
    }
    sheetMsg(act === 'create' ? 'Starting…' : 'Joining…');
    enterAlbum(code, act === 'create').then(err => {
      if (err) { sheetMsg(err === 'nocode' ? 'No shared album has that code. Check it with the person who invited you.' : err === 'full' ? 'The sync service is full, so a new shared album cannot be started.' : 'No connection to the sync service. Try again in a moment.'); return; }
      S.joinCode = null; renderSync();
      if (S.mode === 'share') { if (act === 'create') openShare(); else { closeSheet(); toast('Joined. The shared catches are coming in.'); } }
    });
    return true;
  }
  if (act === 'send' || act === 'copy') {
    const link = $('invite').textContent;
    if (act === 'send' && navigator.share) { navigator.share({ title: 'Dwarf Hunt Wrocław', text: 'Join my dwarf album', url: link }).catch(() => {}); return true; }
    (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(() => sheetMsg('Link copied.'), () => {
      const r = document.createRange(); r.selectNodeContents($('invite')); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); sheetMsg('Copy the selected link.');
    });
    return true;
  }
  if (act === 'ask-leave') { openShare(true); return true; }
  if (act === 'leave') { leaveAlbum().then(() => { closeSheet(); toast('Sharing stopped. Your photos stay on this phone.'); }); return true; }
  return false;
}
function readInvite() {
  const m = /^#join=([A-Za-z0-9-]+)$/.exec(location.hash); if (!m) return;
  const code = m[1].toUpperCase().replace(/-/g, '');
  history.replaceState(null, '', location.pathname + location.search);
  if (!CODE_RE.test(code) || code === S.album) return;
  closeSheet(); S.joinCode = code; openShare();
}

/* ---------- album ---------- */
function buildAlbum() {
  const frag = document.createDocumentFragment(); let cur = null, grid = null;
  S.list.forEach(d => {
    if (d.s !== cur) {
      cur = d.s; const sec = document.createElement('section'); sec.className = 'street';
      sec.innerHTML = '<h2>' + esc(d.s) + ' <small></small></h2><div class="grid"></div>'; frag.appendChild(sec); grid = sec.lastChild;
    }
    const b = document.createElement('button'); b.type = 'button'; b.className = 'slot'; b.id = 's' + d.i; b.dataset.i = d.i;
    b.innerHTML = '<span class="no">' + d.no + '</span>' + HAT + '<span class="nm">' + esc(d.n) + '</span>'; grid.appendChild(b);
  });
  $('album').appendChild(frag);
  S.list.forEach(d => { if (S.caught[d.i]) paintSlot(d); });
}
function paintSlot(d) {
  const el = $('s' + d.i); if (!el) return; const c = S.caught[d.i]; let img = el.querySelector('img');
  el.classList.toggle('got', !!c);
  if (c && c.thumb) { if (!img) { img = document.createElement('img'); img.alt = ''; img.loading = 'lazy'; el.insertBefore(img, el.firstChild); } img.src = c.thumb; }
  else if (img) img.remove();
}
function renderCounts() {
  const n = caughtCount(), all = S.list.length;
  $('score').innerHTML = HAT + esc(n + ' / ' + all); $('got').textContent = n; $('total').textContent = all;
  $('meter').style.width = (all ? 100 * n / all : 0) + '%';
}
function filterAlbum() {
  const q = norm($('q').value.trim()), mode = $('show').value; let any = false;
  document.querySelectorAll('#album .street').forEach(sec => {
    let vis = 0, have = 0, all = 0;
    sec.querySelectorAll('.slot').forEach(el => {
      const d = S.byId[el.dataset.i], g = !!S.caught[d.i]; all++; if (g) have++;
      const ok = (!q || d.key.includes(q)) && (mode === 'all' || (mode === 'got') === g); el.hidden = !ok; if (ok) vis++;
    });
    sec.querySelector('small').textContent = have + ' / ' + all; sec.hidden = !vis; if (vis) any = true;
  });
  $('none').hidden = any || !S.list.length;
}

/* ---------- wiring ---------- */
function show(view) {
  S.view = view; $('view-map').hidden = view !== 'map'; $('view-album').hidden = view !== 'album';
  $('tab-map').toggleAttribute('aria-current', view === 'map'); $('tab-album').toggleAttribute('aria-current', view === 'album');
  if (view === 'map') { $('tab-map').setAttribute('aria-current', 'page'); setTimeout(() => { map.invalidateSize(); refreshMap(); }, 0); }
  else $('tab-album').setAttribute('aria-current', 'page');
}
function setHideCaught(on) { S.hideCaught = on; $('btn-filter').setAttribute('aria-pressed', String(on)); refreshMap(); }
function pickFile(input, d) { S.target = d || null; input.value = ''; input.click(); }

$('tab-map').onclick = () => show('map');
$('tab-album').onclick = () => show('album');
$('btn-filter').onclick = () => setHideCaught(!S.hideCaught);
$('btn-search').onclick = () => openSearch('goto');
$('btn-share').onclick = $('btn-share2').onclick = () => openShare();
$('btn-gallery').onclick = () => pickFile($('gal'), null);
$('btn-locate').onclick = () => {
  if (!S.pos) { startGeo(); return; }
  S.follow = true; $('btn-locate').classList.add('on'); map.setView(S.pos, Math.max(map.getZoom(), 18), { animate: false });
};
$('near').onclick = e => {
  const a = e.target.closest('[data-near]'); if (!a) return; const d = S.nearest;
  if (a.dataset.near === 'geo') startGeo();
  else if (!d) return;
  else if (a.dataset.near === 'catch') pickFile($('cam'), d);
  else if (a.dataset.near === 'open') openDwarf(d);
  else if (a.dataset.near === 'fly') showOnMap(d);
};
[$('cam'), $('gal')].forEach(inp => { inp.onchange = () => { const f = inp.files && inp.files[0]; if (f) gotFile(f); }; });
$('q').oninput = filterAlbum; $('show').onchange = filterAlbum;
$('album').onclick = e => { const b = e.target.closest('.slot'); if (b) openDwarf(S.byId[b.dataset.i]); };
$('shade').onclick = e => {
  if (e.target === $('shade')) { closeSheet(); return; }
  const pick = e.target.closest('[data-pick]');
  if (pick) { const d = S.byId[pick.dataset.pick]; if (S.mode === 'assign' && S.pending) catchDwarf(d, S.pending.file); else showOnMap(d); return; }
  const a = e.target.closest('[data-act]'); if (!a) return; const d = S.byId[S.sheetId], act = a.dataset.act;
  if (act === 'close') closeSheet();
  else if (shareAct(act)) return;
  else if (!d) return;
  else if (act === 'cam') pickFile($('cam'), d);
  else if (act === 'gal') pickFile($('gal'), d);
  else if (act === 'nophoto') catchDwarf(d, null);
  else if (act === 'goto') showOnMap(d);
  else if (act === 'ask-release') openDwarf(d, true);
  else if (act === 'release') release(d);
};
$('shade').addEventListener('input', e => {
  if (e.target.id === 'pq') renderResults();
  else if (e.target.id === 'myname' && S.album) { const v = e.target.value.trim().slice(0, 20); if (v) { S.me = v; store.set('name', v); } }   // saved as you type
});
window.addEventListener('hashchange', readInvite);
window.addEventListener('online', sync);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
setInterval(() => { if (document.visibilityState === 'visible') sync(); }, 15000);
$('party').onclick = e => { if (e.target === $('party') || e.target.closest('button')) { $('party').hidden = true; $('party').textContent = ''; } };
document.addEventListener('keydown', e => { if (e.key !== 'Escape') return; if (!$('party').hidden) { $('party').hidden = true; } else if (!$('shade').hidden) closeSheet(); });

(async function init() {
  try {
    idb = await openDb();
    (await tx('readonly', s => s.getAll())).forEach(r => { if (!r.gone) S.caught[r.id] = { at: r.at, by: r.by || '', has: !!r.photo, thumb: r.thumb ? URL.createObjectURL(r.thumb) : null }; });
  } catch (e) { idb = null; $('volatile').hidden = false; }
  let list;
  try { list = await (await fetch('dwarves.json')).json(); }
  catch (e) { $('near').innerHTML = '<div class="txt"><b>The dwarf list did not load</b><span>Check your connection and reload the page.</span></div>'; return; }
  list.forEach((d, k) => {
    d.no = k + 1; d.key = norm(d.n + ' ' + (d.a || '') + ' ' + d.s); S.byId[d.i] = d;
    d._dot = L.circleMarker([d.la, d.lo], { renderer: dotCanvas, radius: 5, weight: 1.5, color: '#ffffff', fillColor: S.caught[d.i] ? FOIL : CAP, fillOpacity: 1 }).on('click', () => openDwarf(d));
  });
  S.list = list;
  buildAlbum(); renderCounts(); filterAlbum(); refreshMap(); renderNear(); startGeo();
  await countWaiting().catch(() => {}); renderSync(); readInvite(); sync();
})();
})();
