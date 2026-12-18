// Consulta periódica de un "Simple API" de RaceResult (Access Rights / Simple API).
// Acepta CSV/TXT (separador , ; o tab) o JSON. Busca columnas:
//   Bib (Bib/Dorsal/StartNr), Status (código 0..4 o texto DNF/DNS/DSQ)
//   y una columna por Timing Point o Split (no vacía = ya pasó).
// Modo "lista de bibs": la URL devuelve solo los bibs que ya pasaron ESTE timing point.

export const STATUS = { 0: 'OK', 1: 'OOC', 2: 'DSQ', 3: 'DNF', 4: 'DNS' };
const STATUS_TEXT = { OK: 0, '': 0, OOC: 1, DSQ: 2, DQ: 2, DNF: 3, DNS: 4 };

function splitCsvLine(line, sep) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
    } else if (c === '"') q = true;
    else if (c === sep) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out.map(s => s.trim());
}

function parseTable(text) {
  text = text.replace(/^﻿/, '').trim();
  if (!text) return { header: [], data: [] };
  if (text[0] === '[' || text[0] === '{') {
    let j = JSON.parse(text);
    // Formatos RR habituales: array de arrays, array de objetos, o {list:..., data:{grupo:[...]}}
    const flat = [];
    const walk = v => {
      if (Array.isArray(v)) {
        if (v.length && (Array.isArray(v[0]) || (typeof v[0] === 'object' && v[0] !== null && !Array.isArray(v[0]) && !hasNestedArrays(v[0])))) flat.push(...v);
        else v.forEach(walk);
      } else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    const hasNestedArrays = o => Object.values(o).some(x => Array.isArray(x));
    if (j && j.data !== undefined) {
      const fields = (j.list && j.list.Fields) ? j.list.Fields.map(f => f.Label || f.Expression) : null;
      walk(j.data);
      if (fields && flat.length && Array.isArray(flat[0])) {
        // RR antepone a veces un ID interno; alinear por la derecha
        const header = fields;
        const data = flat.map(r => r.slice(r.length - header.length));
        return { header, data };
      }
    } else walk(j);
    if (!flat.length) return { header: [], data: [] };
    if (Array.isArray(flat[0])) {
      const looksHeader = flat[0].some(x => /bib|dorsal|status/i.test(String(x)));
      return looksHeader ? { header: flat[0].map(String), data: flat.slice(1) } : { header: flat[0].map((_, i) => i === 0 ? 'Bib' : 'C' + i), data: flat };
    }
    const header = Object.keys(flat[0]);
    return { header, data: flat.map(o => header.map(k => o[k])) };
  }
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  const first = lines[0];
  const sep = [';', '\t', ','].map(s => [s, first.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rowsArr = lines.map(l => splitCsvLine(l, sep));
  const looksHeader = rowsArr[0].some(x => /[a-z]/i.test(x));
  if (!looksHeader) return { header: rowsArr[0].map((_, i) => i === 0 ? 'Bib' : 'C' + i), data: rowsArr };
  return { header: rowsArr[0], data: rowsArr.slice(1) };
}

const norm = s => String(s || '').toLowerCase().replace(/^tp[_\s-]*/, '').replace(/[^a-z0-9]/g, '');

/**
 * Devuelve Map bib -> { status, passed: {tpName: valor} }
 */
export function interpret(text, event, opts = {}) {
  const { header, data } = parseTable(text);
  const res = new Map();
  if (!header.length) return { map: res, info: 'Respuesta vacía' };
  const h = header.map(x => String(x).trim());
  const bibCol = h.findIndex(x => /^(bib|dorsal|startnr|start\s*no|nr|numero|número|#)$/i.test(x));
  const bi = bibCol >= 0 ? bibCol : 0;
  const statusCol = h.findIndex(x => /^status(text)?$/i.test(x) || /^estado$/i.test(x));
  // columnas de timing point por nombre de TP o de split
  const tpCols = [];
  const keyToTp = new Map();
  for (const tp of event.timingPoints) keyToTp.set(norm(tp.name), tp.name);
  for (const sp of event.splits) if (!keyToTp.has(norm(sp.name))) keyToTp.set(norm(sp.name), sp.tp);
  h.forEach((x, i) => {
    if (i === bi || i === statusCol) return;
    const k = norm(x.replace(/\.(time|tod|ok|passed)$/i, ''));
    if (keyToTp.has(k)) tpCols.push([i, keyToTp.get(k)]);
  });
  for (const r of data) {
    const bib = parseInt(String(r[bi]).replace(/\D/g, ''), 10);
    if (!bib) continue;
    const e = { status: 0, passed: {} };
    if (statusCol >= 0) {
      const v = String(r[statusCol] ?? '').trim().toUpperCase();
      e.status = /^\d+$/.test(v) ? +v : (STATUS_TEXT[v] ?? 0);
    }
    for (const [i, tp] of tpCols) {
      const v = String(r[i] ?? '').trim();
      if (v && v !== '0' && v !== '-' && v !== '–' && !/^0?0:00(:00)?$/.test(v)) e.passed[tp] = v;
    }
    if (opts.bibListMode && opts.tp) e.passed[opts.tp] = e.passed[opts.tp] || '✓';
    res.set(bib, e);
  }
  const info = `${res.size} filas · columnas: Bib${statusCol >= 0 ? ', Status' : ''}${tpCols.length ? ', ' + tpCols.map(c => c[1]).join(', ') : ''}`;
  return { map: res, info, tpCols: tpCols.length, hasStatus: statusCol >= 0 };
}

export async function fetchRemote(url) {
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 20000);
  try {
    const sep = url.includes('?') ? '&' : '?';
    const r = await fetch(url + sep + '_ts=' + Date.now(), { cache: 'no-store', signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const serverDate = r.headers.get('date');
    return { text: await r.text(), serverDate };
  } finally { clearTimeout(to); }
}

/** Compara el reloj del dispositivo con el de un servidor (cabecera Date, precisión ~1 s).
 *  En el APK se consulta raceresult.com (petición nativa); en la PWA el propio servidor
 *  de la app (misma procedencia), porque el navegador oculta la cabecera Date entre dominios. */
export async function checkClock(nativeMode) {
  const url = nativeMode ? 'https://www.raceresult.com/' : (location.origin + location.pathname.replace(/[^/]*$/, '') + 'manifest.webmanifest?clock=' + Date.now());
  const t0 = Date.now();
  const r = await fetch(url, { method: nativeMode ? 'GET' : 'HEAD', cache: 'no-store' });
  const t1 = Date.now();
  const d = r.headers.get('date');
  if (!d) throw new Error('El servidor no envía la hora');
  const server = new Date(d).getTime() + 500; // la cabecera Date trunca a segundos
  return Math.round((t0 + t1) / 2 - server); // ms que el dispositivo va adelantado
}
