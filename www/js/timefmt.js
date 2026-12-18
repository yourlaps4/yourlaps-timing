// Conversión de la hora del dispositivo al formato de tiempo de RaceResult.
// En RaceResult el tiempo de un raw data es "segundos desde las 00:00 de la fecha
// del evento (Eventdate)" en la zona horaria del evento. Si pasa de 24 h se
// muestra como D:HH:MM:SS (p. ej. 1:17:01:44 = Día 2 a las 17:01:44).

const fmtCache = new Map();
function partsIn(tz, ms) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || undefined, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    fmtCache.set(tz, f);
  }
  const o = {};
  for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, H: +o.hour % 24, M: +o.minute, S: +o.second };
}

const pad = (n, l = 2) => String(n).padStart(l, '0');

/** Segundos (con decimales) desde las 00:00 de eventDate en la zona del evento. */
export function eventSeconds(ms, eventDate, tz) {
  const p = partsIn(tz, ms);
  const [ey, em, ed] = eventDate.split('-').map(Number);
  const dayOffset = Math.round((Date.UTC(p.y, p.m - 1, p.d) - Date.UTC(ey, em - 1, ed)) / 86400000);
  return dayOffset * 86400 + p.H * 3600 + p.M * 60 + p.S + (ms % 1000) / 1000;
}

/**
 * Formatea a D:HH:MM:SS[.d]
 * opts.alwaysDay: incluir "0:" el primer día (por defecto true)
 * opts.decimals: 0..3
 */
export function formatRR(ms, eventDate, tz, opts = {}) {
  const { alwaysDay = true, decimals = 0 } = opts;
  let s = eventSeconds(ms, eventDate, tz);
  const neg = s < 0;
  if (neg) s = -s;
  const factor = 10 ** decimals;
  let total = Math.floor(s * factor + 1e-9) / factor; // truncar, como RaceResult
  const D = Math.floor(total / 86400); total -= D * 86400;
  const H = Math.floor(total / 3600); total -= H * 3600;
  const M = Math.floor(total / 60); total -= M * 60;
  const S = Math.floor(total);
  let out = `${pad(H)}:${pad(M)}:${pad(S)}`;
  if (decimals > 0) out += '.' + pad(Math.round((total - S) * factor), decimals);
  if (D > 0 || alwaysDay) out = `${D}:${out}`;
  return (neg ? '-' : '') + out;
}

/** Día del evento (1 = Eventdate) para mostrar en pantalla. */
export function eventDay(ms, eventDate, tz) {
  return Math.floor(eventSeconds(ms, eventDate, tz) / 86400) + 1;
}

/** Hora local del evento HH:MM:SS (para mensajes). */
export function localClock(ms, tz) {
  const p = partsIn(tz, ms);
  return `${pad(p.H)}:${pad(p.M)}:${pad(p.S)}`;
}

export function localStamp(ms, tz) {
  const p = partsIn(tz, ms);
  return `${p.y}${pad(p.m)}${pad(p.d)}-${pad(p.H)}${pad(p.M)}${pad(p.S)}`;
}

/** Convierte un tiempo RaceResult (1/10000 s) en texto D:HH:MM:SS. */
export function rrDecimalToText(dec) {
  return secondsToText(dec / 10000);
}
export function secondsToText(sec, alwaysDay = false) {
  const D = Math.floor(sec / 86400); sec -= D * 86400;
  const H = Math.floor(sec / 3600); sec -= H * 3600;
  const M = Math.floor(sec / 60); const S = Math.floor(sec - M * 60);
  const t = `${pad(H)}:${pad(M)}:${pad(S)}`;
  return D > 0 || alwaysDay ? `${D}:${t}` : t;
}
