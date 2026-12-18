import { formatRR, eventDay, localClock, localStamp, eventSeconds } from './timefmt.js';
import { parseSes, eventToPackage, packageToEvent } from './ses.js';
import { kv, passings as PS, statuses as SS, uid, requestPersistence } from './store.js';
import { interpret, fetchRemote, checkClock, STATUS } from './api.js';
import { shareFile, shareText, saveFile, native } from './share.js';
import * as OCR from './ocr.js';

const VERSION = '1.0.0';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const DEFAULT_CFG = {
  tp: '', device: '', alwaysDay: true, decimals: 0,
  sep: ',', header: true, incTp: false, firstOnly: false,
  offsetMs: 0, apiUrl: '', apiEvery: 60, apiOn: false, bibList: false,
  ocrAuto: false, ocrSave: false, dupSec: 60,
  keySize: 'L', sound: true, vibrate: true, queue: true,
  phone: '', email: ''
};

const S = {
  ev: null, cfg: { ...DEFAULT_CFG },
  passings: [], statuses: [],
  remote: { map: new Map(), at: 0, info: '', err: '' },
  bib: '', view: 'v-timing',
  byBib: new Map(), contests: new Map(), tpOrder: new Map(),
  pendFilter: 'all'
};

/* ---------------- utilidades ---------------- */
const now = () => Date.now() - (S.cfg.offsetMs || 0);
const fmt = ms => formatRR(ms, S.ev.date, S.ev.tz, { alwaysDay: S.cfg.alwaysDay, decimals: S.cfg.decimals });
const fmtShow = ms => formatRR(ms, S.ev.date, S.ev.tz, { alwaysDay: true, decimals: 1 });
const pname = p => p ? `${p.first} ${p.last}`.trim() : '';
const cname = id => (S.contests.get(id) || {}).name || '';

function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast ' + kind;
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 2600);
}

let actx = null;
function feedback(ok = true) {
  if (S.cfg.vibrate && navigator.vibrate) navigator.vibrate(ok ? 50 : [80, 60, 80]);
  if (!S.cfg.sound) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = ok ? 1400 : 380; o.type = 'square';
    g.gain.setValueAtTime(0.15, actx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + 0.12);
    o.connect(g).connect(actx.destination); o.start(); o.stop(actx.currentTime + 0.13);
  } catch (e) { /* sin audio */ }
}

function sheet(html, onClick) {
  const sh = $('#sheet');
  $('#sheetBody').innerHTML = html;
  sh.classList.remove('hidden');
  const close = () => sh.classList.add('hidden');
  sh.onclick = e => {
    if (e.target === sh) return close();
    const b = e.target.closest('[data-act]');
    if (b) onClick(b.dataset.act, b, close);
  };
  return close;
}
function confirmSheet(text, okLabel = 'Confirmar') {
  return new Promise(res => {
    sheet(`<p>${text}</p><div class="row gap"><button class="btn grow" data-act="no">Cancelar</button><button class="btn primary grow" data-act="yes">${esc(okLabel)}</button></div>`,
      (a, b, close) => { close(); res(a === 'yes'); });
  });
}

/* ---------------- datos derivados ---------------- */
function indexEvent() {
  S.byBib = new Map(S.ev.participants.map(p => [p.bib, p]));
  S.contests = new Map(S.ev.contests.map(c => [c.id, c]));
  S.tpOrder = new Map(S.ev.timingPoints.map((t, i) => [t.name, t.order ?? i]));
}
const tpObj = name => S.ev.timingPoints.find(t => t.name === name);
function contestsAtTp(tp) {
  return new Set(S.ev.splits.filter(s => s.tp === tp).map(s => s.contest));
}
function splitAt(contest, tp) { return S.ev.splits.find(s => s.contest === contest && s.tp === tp); }
const tpPassings = (tp = S.cfg.tp) => S.passings.filter(p => p.tp === tp && !p.deleted && !p.imported);

/** Estado efectivo: el último estado local manda; si no, el de RaceResult (API o .ses). */
function effStatus(bib) {
  const loc = S.statuses.filter(s => s.bib === bib && ['DNF', 'DNS', 'DSQ', 'OK'].includes(s.code)).sort((a, b) => b.t - a.t)[0];
  if (loc) return { code: loc.code, src: 'local' };
  const r = S.remote.map.get(bib);
  const st = r ? r.status : (S.byBib.get(bib) || {}).status || 0;
  return { code: STATUS[st] || 'OK', src: r ? 'api' : 'ses' };
}
function passedHere(bib, tp = S.cfg.tp) {
  if (S.passings.some(p => p.bib === bib && p.tp === tp && !p.deleted)) return 'local';
  const r = S.remote.map.get(bib);
  if (r && r.passed[tp]) return 'api';
  return '';
}
function lastSeen(bib) {
  let best = null;
  const r = S.remote.map.get(bib);
  if (r) for (const tp of Object.keys(r.passed)) {
    const o = S.tpOrder.get(tp) ?? 0;
    if (!best || o > best.o) best = { tp, o, txt: r.passed[tp] };
  }
  for (const p of S.passings) if (p.bib === bib && !p.deleted) {
    const o = S.tpOrder.get(p.tp) ?? 0;
    if (!best || o > best.o || (o === best.o && p.t > (best.t || 0))) best = { tp: p.tp, o, txt: fmtShow(p.t).replace(/\.\d$/, ''), t: p.t };
  }
  return best;
}

/* ---------------- arranque ---------------- */
async function boot() {
  $('#appVer').textContent = VERSION + (native ? ' (Android)' : ' (PWA)');
  requestPersistence();
  S.cfg = { ...DEFAULT_CFG, ...(await kv.get('cfg') || {}) };
  S.ev = await kv.get('event') || null;
  S.passings = await PS.all();
  S.statuses = await SS.all();
  const rem = await kv.get('remote');
  if (rem) S.remote = { map: new Map(rem.rows), at: rem.at, info: rem.info, err: '' };
  if (!S.cfg.device) { S.cfg.device = 'DISP-' + Math.random().toString(36).slice(2, 6).toUpperCase(); await saveCfg(); }
  bindStatic();
  if (!S.ev) showSetup(); else startMain();
  if ('serviceWorker' in navigator && !native && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

function showSetup() {
  $('#setup').classList.remove('hidden');
  $('#main').classList.add('hidden');
}

async function loadEventFile(file, msgEl) {
  try {
    msgEl && (msgEl.textContent = 'Leyendo ' + file.name + '…');
    const buf = await file.arrayBuffer();
    let ev;
    const head = new Uint8Array(buf.slice(0, 16));
    const isSqlite = String.fromCharCode(...head).startsWith('SQLite format 3');
    if (isSqlite) ev = await parseSes(buf, file.name);
    else ev = packageToEvent(new TextDecoder().decode(buf));
    S.ev = ev;
    await kv.set('event', ev);
    indexEvent();
    if (!S.cfg.tp || !tpObj(S.cfg.tp)) S.cfg.tp = '';
    await saveCfg();
    toast(`Evento cargado: ${ev.name} · ${ev.participants.length} participantes · ${ev.timingPoints.length} TP`, 'ok');
    startMain();
    if (!S.cfg.tp) chooseTp(true);
  } catch (e) {
    console.error(e);
    const m = 'No se pudo leer el archivo: ' + e.message;
    msgEl ? (msgEl.textContent = m) : toast(m, 'err');
  }
}

function startMain() {
  indexEvent();
  $('#setup').classList.add('hidden');
  $('#main').classList.remove('hidden');
  applyCfgToUi();
  renderAll();
  tick();
  clearInterval(startMain._t); startMain._t = setInterval(tick, 100);
  scheduleApi();
  keepAwake();
}

/* ---------------- reloj ---------------- */
let lastSec = -1;
function tick() {
  if (!S.ev) return;
  const t = now();
  const sec = Math.floor(t / 1000);
  if (sec === lastSec) return;
  lastSec = sec;
  $('#clock').textContent = formatRR(t, S.ev.date, S.ev.tz, { alwaysDay: true, decimals: 0 });
  const d = eventDay(t, S.ev.date, S.ev.tz);
  $('#clockDay').textContent = d >= 1 ? `Día ${d}` : `Antes del evento (${S.ev.date})`;
  $('#clockLocal').textContent = localClock(t, S.ev.tz) + ' ' + S.ev.tz.split('/').pop().replace('_', ' ');
  if (S.view === 'v-settings') $('#devClock').textContent = localClock(Date.now(), S.ev.tz);
  if (sec % 15 === 0) renderQueue();
}

let wakeLock = null;
async function keepAwake() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen');
  } catch (e) { /* no soportado */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });

/* ---------------- configuración ---------------- */
async function saveCfg() { await kv.set('cfg', S.cfg); }

function applyCfgToUi() {
  const tp = tpObj(S.cfg.tp);
  $('#tpName').textContent = tp ? tp.name : 'Elegir TP';
  $('#tpDot').style.background = tp ? tp.color : '#999';
  document.body.dataset.keysize = S.cfg.keySize;
  const opts = S.ev.timingPoints.map(t => `<option value="${esc(t.name)}">${esc(t.name)}</option>`).join('');
  $('#cfgTp').innerHTML = '<option value="">— elegir —</option>' + opts;
  $('#exTp').innerHTML = opts;
  $('#cfgTp').value = S.cfg.tp; $('#exTp').value = S.cfg.tp || (S.ev.timingPoints[0] || {}).name;
  $('#cfgDevice').value = S.cfg.device;
  $('#cfgAlwaysDay').checked = S.cfg.alwaysDay;
  $('#cfgDecimals').value = String(S.cfg.decimals);
  $('#cfgSep').value = S.cfg.sep;
  $('#cfgHeader').checked = S.cfg.header;
  $('#cfgIncTp').checked = S.cfg.incTp;
  $('#cfgFirstOnly').checked = S.cfg.firstOnly;
  $('#cfgOffset').value = (S.cfg.offsetMs / 1000).toFixed(1);
  $('#offsetTxt').textContent = (S.cfg.offsetMs / 1000).toFixed(1) + ' s';
  $('#cfgApiUrl').value = S.cfg.apiUrl;
  $('#cfgApiEvery').value = S.cfg.apiEvery;
  $('#cfgApiOn').checked = S.cfg.apiOn;
  $('#cfgBibList').checked = S.cfg.bibList;
  $('#cfgOcrAuto').checked = S.cfg.ocrAuto;
  $('#cfgOcrSave').checked = S.cfg.ocrSave;
  $('#cfgDup').value = S.cfg.dupSec;
  $('#cfgKeySize').value = S.cfg.keySize;
  $('#cfgSound').checked = S.cfg.sound;
  $('#cfgVibrate').checked = S.cfg.vibrate;
  $('#cfgQueue').checked = S.cfg.queue;
  $('#cfgPhone').value = S.cfg.phone;
  $('#cfgEmail').value = S.cfg.email;
  $('#clockWarn').classList.toggle('hidden', Math.abs(S.cfg.offsetMs) < 2000);
  const ex = Date.UTC(...S.ev.date.split('-').map((v, i) => i === 1 ? v - 1 : +v)) ;
  const d2 = new Date(ex + 86400000).toISOString().slice(0, 10);
  $('#fmtExplain').innerHTML = `El día se calcula desde la fecha del evento en el .ses (<b>${S.ev.date}</b> = día 0) en la zona <b>${esc(S.ev.tz)}</b>. Ej.: ${S.ev.date} 22:52:01 → <code>${S.cfg.alwaysDay ? '0:' : ''}22:52:01</code>; ${d2} 17:01:44 → <code>1:17:01:44</code>.`;
  renderEvInfo();
}

function renderEvInfo() {
  const ev = S.ev;
  const cs = ev.contests.map(c => `<li><b>${esc(c.name)}</b> · ${c.length} ${esc(c.unit)} · salida día ${c.day} ${formatRR(Date.UTC(2000, 0, 1) + c.start * 1000, '2000-01-01', 'UTC', { alwaysDay: false })} · ${ev.participants.filter(p => p.contest === c.id).length} part.</li>`).join('');
  $('#evInfo').innerHTML = `<p><b>${esc(ev.name)}</b>${ev.eventId ? ' · ID ' + esc(ev.eventId) : ''}<br>${esc(ev.date)}${ev.date2 ? ' → ' + esc(ev.date2) : ''} · ${esc(ev.tz)}<br><span class="muted">${esc(ev.location || '')}</span></p><ul>${cs}</ul>`;
}

function chooseTp(force = false) {
  const html = `<h3>Timing Point de este dispositivo</h3><div class="tp-grid">${S.ev.timingPoints.map(t => {
    const cs = [...contestsAtTp(t.name)].map(cname).join(', ');
    return `<button class="tp-btn ${t.name === S.cfg.tp ? 'sel' : ''}" data-act="tp" data-tp="${esc(t.name)}"><span class="dot" style="background:${esc(t.color)}"></span><b>${esc(t.name)}</b><small>${esc(cs || 'sin carreras asignadas')}</small></button>`;
  }).join('')}</div>${force ? '' : '<button class="btn" data-act="close">Cerrar</button>'}`;
  sheet(html, async (a, b, close) => {
    if (a === 'close') return close();
    if (a === 'tp') {
      S.cfg.tp = b.dataset.tp; await saveCfg(); close();
      applyCfgToUi(); renderAll(); toast('Timing Point: ' + S.cfg.tp, 'ok');
      if (S.cfg.apiOn) pollApi();
    }
  });
}

/* ---------------- registro de pasos ---------------- */
function queue() { return tpPassings().filter(p => p.bib == null).sort((a, b) => a.t - b.t); }

async function addStamp(src = 'tap') {
  if (!S.cfg.tp) return chooseTp(true);
  const p = { id: uid(), bib: null, t: now(), tp: S.cfg.tp, dev: S.cfg.device, src, created: Date.now(), deleted: false, exportedAt: 0 };
  S.passings.push(p); await PS.put(p);
  feedback(true);
  renderTiming();
}

/** Guarda un bib. Si hay tiempos sin bib y el modo Fast-tap está activo, se asigna al más antiguo. */
async function saveBib(bib, opts = {}) {
  if (!S.cfg.tp) return chooseTp(true);
  if (bib === '' || bib == null || isNaN(bib)) { return addStamp(opts.src || 'tap'); }
  bib = parseInt(bib, 10);
  const q = queue();
  let p;
  if (!opts.t && S.cfg.queue && q.length) {
    p = q[0]; p.bib = bib; p.src = (p.src || 'tap') + '+key'; p.edited = Date.now();
  } else {
    p = { id: uid(), bib, t: opts.t || now(), tp: S.cfg.tp, dev: S.cfg.device, src: opts.src || 'key', created: Date.now(), deleted: false, exportedAt: 0 };
    S.passings.push(p);
  }
  await PS.put(p);
  const warn = checkBib(bib, p.id);
  feedback(!warn.bad);
  toast(`${bib} ${pname(S.byBib.get(bib))} · ${fmt(p.t)}${warn.msg ? ' · ' + warn.msg : ''}`, warn.bad ? 'warn' : 'ok');
  renderTiming();
  if (S.view === 'v-pending') renderPending();
  return p;
}

function checkBib(bib, exceptId) {
  if (bib === 0) return { msg: 'marcador', bad: false };
  const p = S.byBib.get(bib);
  if (!p) return { msg: 'bib NO inscrito', bad: true };
  const cs = contestsAtTp(S.cfg.tp);
  if (cs.size && !cs.has(p.contest)) return { msg: `${cname(p.contest)} no pasa por ${S.cfg.tp}`, bad: true };
  const dup = S.passings.find(x => x.bib === bib && x.tp === S.cfg.tp && !x.deleted && x.id !== exceptId);
  if (dup) return { msg: `ya registrado ${fmtShow(dup.t)}`, bad: true };
  const st = effStatus(bib);
  if (st.code !== 'OK') return { msg: `estado ${st.code}`, bad: true };
  return { msg: '', bad: false };
}

function bibPreview(bibStr) {
  if (!bibStr) {
    const q = queue();
    return q.length ? `GUARDAR asignará el bib al tiempo ${fmtShow(q[0].t)}` : 'Escribe el bib y pulsa GUARDAR (o TIEMPO para marcar sin bib)';
  }
  const bib = parseInt(bibStr, 10);
  if (bib === 0) return '0 = marcador manual';
  const p = S.byBib.get(bib);
  if (!p) return '<span class="bad">No inscrito</span>';
  const w = checkBib(bib);
  return `<b>${esc(pname(p))}</b> · ${esc(cname(p.contest))} ${p.nation ? '· ' + esc(p.nation) : ''}${w.msg ? ` · <span class="bad">${esc(w.msg)}</span>` : ''}`;
}

/* ---------------- render: timing ---------------- */
function renderQueue() {
  const q = queue();
  const bar = $('#queueBar');
  if (!q.length) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  bar.innerHTML = `<b>${q.length}</b> tiempo${q.length > 1 ? 's' : ''} sin bib · siguiente: <b>${fmtShow(q[0].t)}</b> <button class="btn small" id="qList">ver</button>`;
  $('#qList').onclick = () => openPassing(q[0]);
}

function renderTiming() {
  $('#bibText').textContent = S.bib;
  $('#bibInfo').innerHTML = bibPreview(S.bib);
  renderQueue();
  const list = tpPassings().sort((a, b) => b.t - a.t);
  const total = list.filter(p => p.bib != null && p.bib !== 0);
  const uniq = new Set(total.map(p => p.bib)).size;
  const pend = computePending().pending.length;
  $('#counts').innerHTML = `<span><b>${uniq}</b> registrados</span><span><b>${pend}</b> pendientes</span><span><b>${list.filter(p => !p.exportedAt).length}</b> sin enviar</span>`;
  const seqMap = new Map([...list].reverse().map((p, i) => [p.id, i + 1]));
  $('#recent').innerHTML = list.slice(0, 60).map(p => {
    const part = S.byBib.get(p.bib);
    const w = p.bib != null ? checkBib(p.bib, p.id) : { bad: false };
    return `<li data-id="${p.id}" class="${p.bib == null ? 'nobib' : ''} ${w.bad ? 'warnrow' : ''}">
      <span class="seq">${seqMap.get(p.id)}</span>
      <span class="b">${p.bib == null ? '—' : p.bib}</span>
      <span class="n">${p.bib == null ? '<i>sin bib</i>' : esc(pname(part) || (p.bib === 0 ? 'marcador' : 'no inscrito'))}<small>${esc(part ? cname(part.contest) : '')}${p.src.includes('ocr') ? ' · OCR' : ''}${p.exportedAt ? ' · enviado' : ''}</small></span>
      <span class="t">${fmt(p.t)}</span></li>`;
  }).join('') || '<li class="empty">Sin registros todavía en este Timing Point.</li>';
}

function openPassing(p) {
  const part = S.byBib.get(p.bib);
  const html = `<h3>${p.bib == null ? 'Tiempo sin bib' : 'Bib ' + p.bib}</h3>
    <p class="small">${esc(pname(part))} ${part ? '· ' + esc(cname(part.contest)) : ''}<br>Hora: <b>${fmt(p.t)}</b> (${localClock(p.t, S.ev.tz)}) · ${esc(p.tp)} · ${esc(p.dev)}</p>
    <label class="field">Bib (corregir)<input type="number" inputmode="numeric" id="edBib" value="${p.bib ?? ''}"></label>
    <div class="row gap wrap">
      <button class="btn primary grow" data-act="save">Guardar cambio</button>
      <button class="btn" data-act="status">Estado…</button>
      <button class="btn bad" data-act="del">Eliminar</button>
      <button class="btn" data-act="close">Cerrar</button>
    </div>`;
  sheet(html, async (a, b, close) => {
    if (a === 'close') return close();
    if (a === 'save') {
      const v = $('#edBib').value.trim();
      p.bib = v === '' ? null : parseInt(v, 10); p.edited = Date.now(); p.exportedAt = 0;
      await PS.put(p); close(); renderAll(); toast('Registro actualizado', 'ok');
    }
    if (a === 'del') {
      if (!(await confirmSheet(`¿Eliminar el registro ${p.bib ?? ''} ${fmt(p.t)}?`, 'Eliminar'))) return;
      p.deleted = true; p.edited = Date.now(); await PS.put(p); renderAll(); toast('Registro eliminado');
    }
    if (a === 'status' && p.bib) { close(); openStatusFor(p.bib); }
  });
  setTimeout(() => { const i = $('#edBib'); i && i.focus(); }, 50);
}

/* ---------------- pendientes ---------------- */
function computePending(tp = S.cfg.tp) {
  const cs = contestsAtTp(tp);
  const eligible = S.ev.participants.filter(p => !cs.size || cs.has(p.contest));
  const pending = [], passed = [], out = [];
  for (const p of eligible) {
    const st = effStatus(p.bib);
    if (st.code !== 'OK') out.push(p);
    else if (passedHere(p.bib, tp)) passed.push(p);
    else pending.push(p);
  }
  return { eligible, pending, passed, out, contests: cs };
}

function renderPending() {
  if (!S.cfg.tp) return;
  const r = computePending();
  $('#pendCount').textContent = r.pending.length;
  $('#pendTp').textContent = S.cfg.tp;
  const ago = S.remote.at ? Math.round((Date.now() - S.remote.at) / 60000) : null;
  $('#pendSync').textContent = S.cfg.apiUrl ? (S.remote.err ? '⚠ ' + S.remote.err : (ago == null ? 'Sin datos online' : `Online: hace ${ago} min`)) : 'Solo datos locales (sin API)';
  const chips = [['all', 'Todas', r.pending.length, r.eligible.length]];
  for (const c of S.ev.contests) if (!r.contests.size || r.contests.has(c.id)) {
    chips.push([String(c.id), c.name, r.pending.filter(p => p.contest === c.id).length, r.eligible.filter(p => p.contest === c.id).length]);
  }
  $('#pendContests').innerHTML = chips.map(([id, n, a, b]) => `<button class="chip ${S.pendFilter === id ? 'sel' : ''}" data-c="${id}">${esc(n)} <b>${a}</b>/${b}</button>`).join('');
  const mode = $('#pendMode').value;
  let list = mode === 'pending' ? r.pending : mode === 'passed' ? r.passed : mode === 'out' ? r.out : r.eligible;
  if (S.pendFilter !== 'all') list = list.filter(p => String(p.contest) === S.pendFilter);
  const q = $('#pendSearch').value.trim().toLowerCase();
  if (q) list = list.filter(p => String(p.bib).startsWith(q) || pname(p).toLowerCase().includes(q));
  const sort = $('#pendSort').value;
  const ls = new Map(list.map(p => [p.bib, lastSeen(p.bib)]));
  list = [...list].sort((a, b) => {
    if (sort === 'name') return pname(a).localeCompare(pname(b));
    if (sort === 'last') return ((ls.get(b.bib) || {}).o ?? -1) - ((ls.get(a.bib) || {}).o ?? -1) || a.bib - b.bib;
    return a.bib - b.bib;
  });
  $('#pendList').innerHTML = list.map(p => {
    const st = effStatus(p.bib); const l = ls.get(p.bib); const here = passedHere(p.bib);
    const sp = splitAt(p.contest, S.cfg.tp);
    return `<li data-bib="${p.bib}"><span class="b">${p.bib}</span>
      <span class="n">${esc(pname(p))}<small>${esc(cname(p.contest))}${sp && sp.distance ? ' · km ' + sp.distance.toFixed(1) : ''}${p.nation ? ' · ' + esc(p.nation) : ''}${l ? ' · visto: ' + esc(l.tp) + ' ' + esc(l.txt) : ''}</small></span>
      ${st.code !== 'OK' ? `<span class="st ${st.code}">${st.code}</span>` : here ? '<span class="st OK">✓</span>' : ''}</li>`;
  }).join('') || '<li class="empty">Nadie en esta lista 🎉</li>';
}

function pendingText() {
  const r = computePending();
  const lines = [`${S.ev.name}`, `PENDIENTES en ${S.cfg.tp} (${r.pending.length}) – ${localClock(now(), S.ev.tz)} – ${S.cfg.device}`];
  for (const c of S.ev.contests) {
    const l = r.pending.filter(p => p.contest === c.id);
    if (!l.length) continue;
    lines.push('', `▶ ${c.name} (${l.length})`);
    for (const p of l) { const ls = lastSeen(p.bib); lines.push(`${p.bib} ${pname(p)}${ls ? ' – visto ' + ls.tp + ' ' + ls.txt : ''}`); }
  }
  return lines.join('\n');
}

/* ---------------- estados ---------------- */
function statusText(s) {
  const p = S.byBib.get(s.bib);
  return `🚩 ${S.ev.name}\n${s.code} · Bib ${s.bib} ${pname(p)}${p ? ' (' + cname(p.contest) + ')' : ''}\n📍 ${s.tp} · ${localClock(s.t, S.ev.tz)} (${fmt(s.t)})${s.note ? '\n📝 ' + s.note : ''}\n— ${s.dev}`;
}

async function addStatus(bib, code, note) {
  const s = { id: uid(), bib, code, note, t: now(), tp: S.cfg.tp, dev: S.cfg.device, sharedAt: 0 };
  S.statuses.push(s); await SS.put(s);
  feedback(true);
  toast(`Estado ${code} para ${bib}`, 'ok');
  renderStatuses(); renderTiming();
  return s;
}

function openStatusFor(bib) {
  switchView('v-status');
  $('#stBib').value = bib; $('#stBib').dispatchEvent(new Event('input'));
  $('#stNote').focus();
}

function renderStatuses() {
  const list = [...S.statuses].sort((a, b) => b.t - a.t);
  $('#stCount').textContent = `(${list.length})`;
  $('#statusList').innerHTML = list.map(s => {
    const p = S.byBib.get(s.bib);
    return `<li data-sid="${s.id}"><span class="b">${s.bib}</span>
      <span class="n">${esc(pname(p) || 'no inscrito')}<small>${esc(s.tp)} · ${localClock(s.t, S.ev.tz)}${s.note ? ' · ' + esc(s.note) : ''}${s.sharedAt ? ' · compartido' : ''}</small></span>
      <span class="st ${s.code}">${s.code}</span></li>`;
  }).join('') || '<li class="empty">Sin estados registrados.</li>';
}

function openStatusItem(s) {
  sheet(`<h3>${s.code} · Bib ${s.bib}</h3><pre class="preview">${esc(statusText(s))}</pre>
    <div class="row gap wrap">
      <button class="btn wa" data-act="whatsapp">WhatsApp</button><button class="btn" data-act="sms">SMS</button>
      <button class="btn" data-act="email">Correo</button><button class="btn" data-act="other">Otro…</button>
    </div>
    <div class="row gap"><button class="btn bad" data-act="del">Eliminar</button><button class="btn grow" data-act="close">Cerrar</button></div>`,
  async (a, b, close) => {
    if (a === 'close') return close();
    if (a === 'del') { await SS.del(s.id); S.statuses = S.statuses.filter(x => x.id !== s.id); close(); renderStatuses(); renderTiming(); return; }
    await shareText(statusText(s), a, { subject: `${S.ev.name} – ${s.code} bib ${s.bib}`, phone: S.cfg.phone, email: S.cfg.email });
    s.sharedAt = Date.now(); await SS.put(s); renderStatuses();
  });
}

function statusCsv() {
  const sep = S.cfg.sep === '\\t' ? '\t' : S.cfg.sep;
  const code = { OK: 0, DSQ: 2, DNF: 3, DNS: 4 };
  const rows = [['Bib', 'Status', 'StatusText', 'TimingPoint', 'Time', 'LocalTime', 'Note', 'Device']];
  for (const s of [...S.statuses].sort((a, b) => a.t - b.t)) {
    rows.push([s.bib, code[s.code] ?? '', s.code, s.tp, fmt(s.t), localClock(s.t, S.ev.tz), (s.note || '').replace(/[\r\n]+/g, ' '), s.dev]);
  }
  return rows.map(r => r.map(v => /[",;\t\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(sep)).join('\r\n');
}

/* ---------------- exportación CSV ---------------- */
function safe(s) { return String(s).replace(/[^A-Za-z0-9_\-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, ''); }
function exportName(tp) {
  return `${safe(tp)}_${safe(S.cfg.device)}_${localStamp(now(), S.ev.tz)}.csv`;
}
function buildCsv(tp, onlyNew) {
  const sep = S.cfg.sep === '\\t' ? '\t' : S.cfg.sep;
  let list = S.passings.filter(p => p.tp === tp && !p.deleted && !p.imported && p.bib != null).sort((a, b) => a.t - b.t);
  if (S.cfg.firstOnly) { const seen = new Set(); list = list.filter(p => (seen.has(p.bib) ? false : (seen.add(p.bib), true))); }
  if (onlyNew) list = list.filter(p => !p.exportedAt);
  const lines = [];
  if (S.cfg.header) lines.push((S.cfg.incTp ? ['Bib', 'Time', 'TimingPoint'] : ['Bib', 'Time']).join(sep));
  for (const p of list) lines.push((S.cfg.incTp ? [p.bib, fmt(p.t), tp] : [p.bib, fmt(p.t)]).join(sep));
  return { text: lines.join('\r\n') + '\r\n', list };
}
function renderExport() {
  const tp = $('#exTp').value || S.cfg.tp;
  const all = S.passings.filter(p => p.tp === tp && !p.deleted && !p.imported);
  const withBib = all.filter(p => p.bib != null);
  const { text, list } = buildCsv(tp, $('#exOnlyNew').checked);
  const nob = all.length - withBib.length;
  $('#exSummary').innerHTML = `${withBib.length} registros con bib · ${withBib.filter(p => !p.exportedAt).length} sin enviar${nob ? ` · <span class="bad">${nob} tiempos sin bib (no se exportan)</span>` : ''} · se exportarán <b>${list.length}</b>`;
  $('#exName').textContent = exportName(tp);
  $('#exPreview').textContent = text.split('\r\n').slice(0, 12).join('\n') + (list.length > 11 ? '\n…' : '');
}
async function doExport(share) {
  const tp = $('#exTp').value || S.cfg.tp;
  const { text, list } = buildCsv(tp, $('#exOnlyNew').checked);
  if (!list.length) return toast('No hay registros para exportar', 'warn');
  const name = exportName(tp);
  try {
    const r = share ? await shareFile(name, text, 'text/csv', `${S.ev.name} – ${tp}`) : (saveFile(name, text, 'text/csv'), 'downloaded');
    if (r === 'cancel') return;
    const t = Date.now();
    list.forEach(p => { p.exportedAt = t; });
    await PS.putMany(list);
    toast(`${list.length} tiempos exportados: ${name}`, 'ok');
    renderExport(); renderTiming();
  } catch (e) { toast('Error al exportar: ' + e.message, 'err'); }
}

/* ---------------- API online ---------------- */
let apiTimer = null;
function scheduleApi() {
  clearInterval(apiTimer);
  if (S.cfg.apiOn && S.cfg.apiUrl) {
    pollApi();
    apiTimer = setInterval(pollApi, Math.max(15, +S.cfg.apiEvery || 60) * 1000);
  }
  renderSyncState();
}
async function pollApi(manual = false) {
  if (!S.cfg.apiUrl) { if (manual) toast('Configura la URL en Ajustes', 'warn'); return; }
  if (!navigator.onLine) { S.remote.err = 'sin conexión'; renderSyncState(); return; }
  try {
    $('#syncState').textContent = '↻';
    const { text } = await fetchRemote(S.cfg.apiUrl);
    const r = interpret(text, S.ev, { bibListMode: S.cfg.bibList, tp: S.cfg.tp });
    if (S.cfg.bibList) {
      // conservar pasos de otros TP de lecturas anteriores
      for (const [bib, e] of r.map) { const old = S.remote.map.get(bib); if (old) e.passed = { ...old.passed, ...e.passed }; }
    }
    S.remote = { map: r.map, at: Date.now(), info: r.info, err: '' };
    await kv.set('remote', { rows: [...r.map], at: S.remote.at, info: r.info });
    $('#apiMsg').textContent = 'OK · ' + r.info;
    if (manual) toast('Datos online actualizados: ' + r.info, 'ok');
  } catch (e) {
    S.remote.err = e.name === 'TypeError' ? 'no se pudo conectar (¿CORS/sin red?)' : e.message;
    $('#apiMsg').textContent = 'Error: ' + S.remote.err;
    if (manual) toast('Error API: ' + S.remote.err, 'err');
  }
  renderSyncState();
  if (S.view === 'v-pending') renderPending();
  renderTiming();
}
function renderSyncState() {
  const on = navigator.onLine;
  $('#netState').className = 'net ' + (on ? 'on' : 'off');
  $('#netState').title = on ? 'En línea' : 'Sin conexión (todo se guarda en el dispositivo)';
  const el = $('#syncState');
  if (!S.cfg.apiOn || !S.cfg.apiUrl) el.textContent = on ? 'online' : 'offline';
  else el.textContent = S.remote.err ? '⚠ API' : S.remote.at ? 'API ' + localClock(S.remote.at, S.ev.tz).slice(0, 5) : 'API…';
}
window.addEventListener('online', () => { renderSyncState(); if (S.cfg.apiOn) pollApi(); });
window.addEventListener('offline', renderSyncState);

/* ---------------- OCR ---------------- */
const O = { auto: false, busy: false, last: null, lastT: 0, capT: 0, pendingSave: null, recent: new Map() };
const GUIDE = { x: 0.06, y: 0.3, w: 0.88, h: 0.26 };

async function openOcr() {
  if (!S.cfg.tp) return chooseTp(true);
  $('#ocrScreen').classList.remove('hidden');
  $('#ocrBib').value = ''; $('#ocrCands').innerHTML = ''; $('#ocrWho').textContent = ''; $('#ocrTime').textContent = '';
  O.capT = 0;
  try {
    await OCR.startCamera($('#video'));
  } catch (e) {
    $('#ocrStatus').textContent = 'No se pudo abrir la cámara: ' + e.message;
    return;
  }
  $('#ocrStatus').textContent = 'Cargando OCR…';
  OCR.initOcr(m => { if (m.status && m.progress != null) $('#ocrStatus').textContent = `OCR: ${m.status} ${Math.round(m.progress * 100)}%`; })
    .then(() => { $('#ocrStatus').textContent = O.auto ? 'Escaneo automático…' : 'Listo: pulsa Capturar'; })
    .catch(e => { $('#ocrStatus').textContent = 'OCR no disponible: ' + e.message; });
  setAuto(S.cfg.ocrAuto);
}
function closeOcr() {
  setAuto(false);
  OCR.stopCamera();
  $('#ocrScreen').classList.add('hidden');
}
function setAuto(on) {
  O.auto = on;
  $('#ocrAuto').classList.toggle('on', on);
  if (on) loopOcr();
}
async function loopOcr() {
  while (O.auto && !$('#ocrScreen').classList.contains('hidden')) {
    if (!O.busy) await captureOcr(true);
    await new Promise(r => setTimeout(r, 250));
  }
}
async function captureOcr(fromAuto = false) {
  if (O.busy) return;
  const t = now();
  const gv = OCR.guideToVideo($('#video'), GUIDE);
  const raw = OCR.grabFrame($('#video'), gv, false, false);
  if (!raw) return;
  const c = OCR.grabFrame($('#video'), gv, false, true);
  O.busy = true;
  if (!fromAuto) { O.capT = t; $('#ocrTime').textContent = 'Hora: ' + fmt(t); }
  const th = $('#ocrThumb').getContext('2d');
  th.clearRect(0, 0, 160, 60); th.drawImage(raw, 0, 0, 160, 60);
  try {
    const cands = await OCR.recognize([[raw, '11'], [c, '7'], [raw, '7']], new Set(S.byBib.keys()));
    const top = cands[0];
    if (fromAuto) {
      if (!top || !top.known) { O.last = null; return; }
      if (O.last && O.last.bib === top.bib) {
        const firstSeen = O.lastT;
        O.last = null;
        const recentT = O.recent.get(top.bib) || 0;
        if (t - recentT < S.cfg.dupSec * 1000) return; // ya leído hace poco
        O.recent.set(top.bib, t);
        if (S.cfg.ocrSave && !checkBib(top.bib).bad) {
          await saveBib(top.bib, { t: firstSeen, src: 'ocr-auto' });
          showOcrCands([top], firstSeen);
          $('#ocrStatus').textContent = `Guardado ${top.bib} · ${fmt(firstSeen)}`;
        } else {
          O.capT = firstSeen;
          $('#ocrTime').textContent = 'Hora: ' + fmt(firstSeen);
          showOcrCands(cands, firstSeen);
          feedback(true);
          setAuto(false);
          $('#ocrStatus').textContent = 'Confirma o corrige el bib';
        }
      } else { O.last = top; O.lastT = t; }
    } else {
      showOcrCands(cands, t);
      if (!cands.length) $('#ocrStatus').textContent = 'No se leyó ningún número. Escríbelo o vuelve a capturar.';
    }
  } catch (e) {
    $('#ocrStatus').textContent = 'Error OCR: ' + e.message;
  } finally { O.busy = false; }
}
function showOcrCands(cands, t) {
  $('#ocrCands').innerHTML = cands.map(c => `<button class="chip ${c.known ? 'sel' : ''}" data-bib="${c.bib}">${c.bib}<small>${c.known ? '' : ' ?'}</small></button>`).join('');
  if (cands[0]) { $('#ocrBib').value = cands[0].bib; ocrWho(); }
}
function ocrWho() {
  const v = $('#ocrBib').value.trim();
  $('#ocrWho').innerHTML = v ? bibPreview(v) : '';
}
async function ocrSave() {
  const v = $('#ocrBib').value.trim();
  if (!v) return toast('Escribe o captura un bib', 'warn');
  const t = O.capT || now();
  await saveBib(parseInt(v, 10), { t, src: 'ocr' });
  O.recent.set(parseInt(v, 10), t);
  $('#ocrBib').value = ''; $('#ocrCands').innerHTML = ''; $('#ocrWho').textContent = ''; $('#ocrTime').textContent = '';
  O.capT = 0;
  if (S.cfg.ocrAuto) setAuto(true);
}

/* ---------------- respaldo ---------------- */
async function doBackup() {
  const data = JSON.stringify({ format: 'yourlaps-backup', version: 1, event: S.ev.name, device: S.cfg.device, at: Date.now(), passings: S.passings.filter(p => !p.imported), statuses: S.statuses }, null, 1);
  await shareFile(`RESPALDO_${safe(S.cfg.tp || 'ALL')}_${safe(S.cfg.device)}_${localStamp(now(), S.ev.tz)}.json`, data, 'application/json', 'Respaldo YourLaps');
}
async function importBackup(file) {
  try {
    const o = JSON.parse(await file.text());
    if (o.format !== 'yourlaps-backup') throw new Error('archivo no válido');
    const own = o.device === S.cfg.device;
    const ids = new Set(S.passings.map(p => p.id));
    const add = o.passings.filter(p => !ids.has(p.id)).map(p => ({ ...p, imported: !own }));
    S.passings.push(...add); await PS.putMany(add);
    const sids = new Set(S.statuses.map(s => s.id));
    const sadd = o.statuses.filter(s => !sids.has(s.id));
    for (const s of sadd) { S.statuses.push(s); await SS.put(s); }
    toast(`Importados ${add.length} pasos y ${sadd.length} estados de ${o.device}`, 'ok');
    renderAll();
  } catch (e) { toast('No se pudo importar: ' + e.message, 'err'); }
}

/* ---------------- navegación ---------------- */
function switchView(id) {
  S.view = id;
  $$('.view').forEach(v => v.classList.toggle('hidden', v.id !== id));
  $$('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.view === id));
  if (id === 'v-pending') renderPending();
  if (id === 'v-status') renderStatuses();
  if (id === 'v-export') { $('#exTp').value = $('#exTp').value || S.cfg.tp; renderExport(); }
  window.scrollTo(0, 0);
}
function renderAll() {
  renderTiming(); renderSyncState();
  if (S.view === 'v-pending') renderPending();
  if (S.view === 'v-status') renderStatuses();
  if (S.view === 'v-export') renderExport();
}

function typeKey(k) {
  if (k === 'C') S.bib = '';
  else if (k === 'B') S.bib = S.bib.slice(0, -1);
  else if (S.bib.length < 6) S.bib = (S.bib + k).replace(/^0+(?=\d)/, '');
  $('#bibText').textContent = S.bib;
  $('#bibInfo').innerHTML = bibPreview(S.bib);
}
async function commitBib() {
  const v = S.bib;
  S.bib = '';
  await saveBib(v === '' ? '' : parseInt(v, 10));
}

/* ---------------- eventos ---------------- */
function bindStatic() {
  $('#setupFile').onchange = e => e.target.files[0] && loadEventFile(e.target.files[0], $('#setupMsg'));
  $('#evFile').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    if (await confirmSheet('¿Cargar este evento? Los registros actuales se conservan.', 'Cargar')) loadEventFile(f);
    e.target.value = '';
  };
  $$('.tabs button').forEach(b => b.onclick = () => switchView(b.dataset.view));
  $('#tpChip').onclick = () => chooseTp(false);

  // Teclado en pantalla (pointerdown = respuesta inmediata)
  $('#keypad').addEventListener('pointerdown', e => {
    const b = e.target.closest('button'); if (!b) return;
    e.preventDefault(); typeKey(b.dataset.k);
    if (S.cfg.vibrate && navigator.vibrate) navigator.vibrate(10);
  });
  $('#btnSave').addEventListener('pointerdown', e => { e.preventDefault(); commitBib(); });
  $('#btnStamp').addEventListener('pointerdown', e => { e.preventDefault(); addStamp('tap'); });
  $('#btnOcr').onclick = openOcr;
  $('#recent').onclick = e => {
    const li = e.target.closest('li[data-id]'); if (!li) return;
    const p = S.passings.find(x => x.id === li.dataset.id); if (p) openPassing(p);
  };

  // Teclado físico / Bluetooth (botón Flic, teclado, lector): dígitos, Enter = guardar, Espacio o + = tiempo
  document.addEventListener('keydown', e => {
    if ($('#main').classList.contains('hidden') || S.view !== 'v-timing') return;
    if (!$('#sheet').classList.contains('hidden') || !$('#ocrScreen').classList.contains('hidden')) return;
    if (e.target.matches('input, select, textarea')) return;
    if (/^\d$/.test(e.key)) { typeKey(e.key); e.preventDefault(); }
    else if (e.key === 'Backspace') { typeKey('B'); e.preventDefault(); }
    else if (e.key === 'Escape') typeKey('C');
    else if (e.key === 'Enter') { commitBib(); e.preventDefault(); }
    else if (e.key === ' ' || e.key === '+' || e.key === 'AudioVolumeUp' || e.key === 'F8') { addStamp('key'); e.preventDefault(); }
  });

  // Pendientes
  $('#pendContests').onclick = e => { const c = e.target.closest('[data-c]'); if (c) { S.pendFilter = c.dataset.c; renderPending(); } };
  ['#pendSearch', '#pendMode', '#pendSort'].forEach(s => $(s).addEventListener('input', renderPending));
  $('#btnSyncNow').onclick = () => pollApi(true);
  $('#pendList').onclick = e => {
    const li = e.target.closest('li[data-bib]'); if (!li) return;
    const bib = +li.dataset.bib, p = S.byBib.get(bib);
    sheet(`<h3>${bib} · ${esc(pname(p))}</h3><p class="small">${esc(cname(p.contest))} · ${esc(p.club || '')} ${esc(p.nation)}</p>
      <div class="row gap wrap">
        <button class="btn save grow" data-act="pass">Registrar paso ahora</button>
        <button class="btn" data-act="DNF">DNF</button><button class="btn" data-act="DNS">DNS</button>
        <button class="btn" data-act="DSQ">DSQ</button><button class="btn" data-act="OK">OK</button>
        ${p.phone ? `<a class="btn" href="tel:${esc(p.phone)}">📞 Llamar</a>` : ''}
        <button class="btn" data-act="close">Cerrar</button></div>`,
    async (a, b, close) => {
      close();
      if (a === 'pass') { await saveBib(bib, { t: now(), src: 'list' }); renderPending(); }
      else if (['DNF', 'DNS', 'DSQ', 'OK'].includes(a)) { await addStatus(bib, a, ''); renderPending(); openStatusItem(S.statuses[S.statuses.length - 1]); }
    });
  };
  $('#btnSharePending').onclick = () => {
    const txt = pendingText();
    sheet(`<h3>Compartir pendientes</h3><pre class="preview">${esc(txt.slice(0, 1500))}${txt.length > 1500 ? '\n…' : ''}</pre>
      <div class="row gap wrap"><button class="btn wa" data-act="whatsapp">WhatsApp</button><button class="btn" data-act="sms">SMS</button><button class="btn" data-act="email">Correo</button><button class="btn" data-act="other">Otro…</button><button class="btn" data-act="close">Cerrar</button></div>`,
    (a, b, close) => { if (a === 'close') return close(); shareText(txt, a, { subject: `${S.ev.name} – pendientes ${S.cfg.tp}`, phone: S.cfg.phone, email: S.cfg.email }); });
  };

  // Estados
  $('#stBib').addEventListener('input', () => {
    const v = $('#stBib').value.trim();
    const p = S.byBib.get(parseInt(v, 10));
    $('#stWho').innerHTML = v ? (p ? `${esc(pname(p))} · ${esc(cname(p.contest))} · estado actual: ${effStatus(p.bib).code}` : '<span class="bad">No inscrito</span>') : '';
  });
  $('#btnAddStatus').onclick = async () => {
    const bib = parseInt($('#stBib').value, 10);
    if (!bib) return toast('Indica el bib', 'warn');
    const s = await addStatus(bib, $('#stCode').value, $('#stNote').value.trim());
    $('#stBib').value = ''; $('#stNote').value = ''; $('#stWho').textContent = '';
    openStatusItem(s);
  };
  $('#statusList').onclick = e => { const li = e.target.closest('li[data-sid]'); if (!li) return; const s = S.statuses.find(x => x.id === li.dataset.sid); if (s) openStatusItem(s); };
  $$('[data-share-all]').forEach(b => b.onclick = async () => {
    const list = S.statuses.filter(s => !s.sharedAt).sort((a, b) => a.t - b.t);
    if (!list.length) return toast('No hay estados nuevos por compartir', 'warn');
    const txt = `🚩 ${S.ev.name} – ${S.cfg.tp} – ${S.cfg.device}\n` + list.map(s => { const p = S.byBib.get(s.bib); return `${s.code} · ${s.bib} ${pname(p)} · ${localClock(s.t, S.ev.tz)}${s.note ? ' · ' + s.note : ''}`; }).join('\n');
    await shareText(txt, b.dataset.shareAll, { subject: `${S.ev.name} – estados ${S.cfg.tp}`, phone: S.cfg.phone, email: S.cfg.email });
    const t = Date.now(); for (const s of list) { s.sharedAt = t; await SS.put(s); }
    renderStatuses();
  });
  $('#btnStatusCsv').onclick = () => shareFile(`ESTADOS_${safe(S.cfg.tp)}_${safe(S.cfg.device)}_${localStamp(now(), S.ev.tz)}.csv`, statusCsv(), 'text/csv', 'Estados');

  // Exportar
  $('#exTp').onchange = renderExport; $('#exOnlyNew').onchange = renderExport;
  $('#btnExShare').onclick = () => doExport(true);
  $('#btnExDownload').onclick = () => doExport(false);
  $('#btnBackup').onclick = doBackup;
  $('#importBackup').onchange = e => { e.target.files[0] && importBackup(e.target.files[0]); e.target.value = ''; };

  // Ajustes
  const bindCfg = (sel, key, conv = v => v, after) => $(sel).addEventListener('change', async e => {
    const el = e.target; S.cfg[key] = conv(el.type === 'checkbox' ? el.checked : el.value);
    await saveCfg(); applyCfgToUi(); renderAll(); after && after();
  });
  bindCfg('#cfgTp', 'tp', v => v, () => S.cfg.apiOn && pollApi());
  bindCfg('#cfgDevice', 'device', v => safe(v).toUpperCase() || S.cfg.device);
  bindCfg('#cfgAlwaysDay', 'alwaysDay'); bindCfg('#cfgDecimals', 'decimals', Number);
  bindCfg('#cfgSep', 'sep'); bindCfg('#cfgHeader', 'header'); bindCfg('#cfgIncTp', 'incTp'); bindCfg('#cfgFirstOnly', 'firstOnly');
  bindCfg('#cfgOffset', 'offsetMs', v => Math.round(parseFloat(v || 0) * 1000));
  bindCfg('#cfgApiUrl', 'apiUrl', v => v.trim(), scheduleApi);
  bindCfg('#cfgApiEvery', 'apiEvery', v => Math.max(15, +v || 60), scheduleApi);
  bindCfg('#cfgApiOn', 'apiOn', v => v, scheduleApi);
  bindCfg('#cfgBibList', 'bibList');
  bindCfg('#cfgOcrAuto', 'ocrAuto'); bindCfg('#cfgOcrSave', 'ocrSave'); bindCfg('#cfgDup', 'dupSec', v => Math.max(0, +v || 0));
  bindCfg('#cfgKeySize', 'keySize'); bindCfg('#cfgSound', 'sound'); bindCfg('#cfgVibrate', 'vibrate'); bindCfg('#cfgQueue', 'queue');
  bindCfg('#cfgPhone', 'phone', v => v.trim()); bindCfg('#cfgEmail', 'email', v => v.trim());
  $('#btnApiTest').onclick = () => pollApi(true);
  $('#btnCheckClock').onclick = async () => {
    $('#clockMsg').textContent = 'Consultando…';
    try {
      const diff = await checkClock(native);
      const s = (diff / 1000).toFixed(1);
      $('#clockMsg').innerHTML = `El dispositivo va ${diff >= 0 ? 'adelantado' : 'atrasado'} ${Math.abs(s)} s respecto al servidor (precisión ±1 s). ${Math.abs(diff) > 2000 ? '<b class="bad">Diferencia mayor a 2 s.</b>' : 'OK.'}`;
      if (Math.abs(diff) > 2000 && await confirmSheet(`¿Aplicar corrección de ${s} s a los tiempos de este dispositivo?`, 'Aplicar')) {
        S.cfg.offsetMs = diff; await saveCfg(); applyCfgToUi();
      }
    } catch (e) { $('#clockMsg').textContent = 'No se pudo comprobar (requiere internet): ' + e.message; }
  };
  $('#btnEvPackage').onclick = () => shareFile(`EVENTO_${safe(S.ev.name)}.json`, eventToPackage(S.ev), 'application/json', 'Paquete de evento ' + S.ev.name);
  $('#btnClearTp').onclick = async () => {
    const n = tpPassings().length;
    if (!(await confirmSheet(`¿Borrar ${n} registros de ${S.cfg.tp}? Haz un respaldo antes. No se puede deshacer.`, 'Borrar'))) return;
    S.passings = S.passings.filter(p => !(p.tp === S.cfg.tp && !p.imported));
    await PS.clear(); await PS.putMany(S.passings);
    renderAll(); toast('Registros borrados');
  };
  $('#btnReset').onclick = async () => {
    if (!(await confirmSheet('¿Borrar TODO (evento, registros, estados y ajustes) de este dispositivo?', 'Borrar todo'))) return;
    await PS.clear(); await SS.clear(); await kv.del('event'); await kv.del('remote'); await kv.del('cfg');
    location.reload();
  };

  // OCR
  $('#ocrClose').onclick = closeOcr;
  $('#ocrShot').onclick = () => captureOcr(false);
  $('#ocrSave').onclick = ocrSave;
  $('#ocrAuto').onclick = () => setAuto(!O.auto);
  let torch = false;
  $('#ocrTorch').onclick = async () => { torch = !torch; if (!(await OCR.setTorch(torch))) toast('Linterna no disponible', 'warn'); };
  $('#ocrBib').addEventListener('input', ocrWho);
  $('#ocrCands').onclick = e => { const c = e.target.closest('[data-bib]'); if (c) { $('#ocrBib').value = c.dataset.bib; ocrWho(); } };
  $('#video').onclick = () => captureOcr(false);
  const g = $('#guide');
  g.style.left = GUIDE.x * 100 + '%'; g.style.top = GUIDE.y * 100 + '%'; g.style.width = GUIDE.w * 100 + '%'; g.style.height = GUIDE.h * 100 + '%';

  // Volver con el botón atrás de Android: cerrar hojas/cámara
  window.addEventListener('popstate', () => { if (!$('#sheet').classList.contains('hidden')) $('#sheet').classList.add('hidden'); else if (!$('#ocrScreen').classList.contains('hidden')) closeOcr(); });
}

// Botones de volumen (APK): Vol+ = TIEMPO, Vol- = GUARDAR; en la cámara Vol+ captura
window.__ylHwKey = k => {
  if (!$('#ocrScreen').classList.contains('hidden')) { if (k === 'volup') captureOcr(false); else ocrSave(); return; }
  if ($('#main').classList.contains('hidden') || S.view !== 'v-timing' || !$('#sheet').classList.contains('hidden')) return;
  if (k === 'volup') addStamp('vol'); else commitBib();
};

// Exponer para pruebas
window.__yl = { S, formatRR, eventSeconds, buildCsv, computePending, saveBib, addStamp };

boot();
