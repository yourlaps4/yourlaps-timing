// Reconocimiento de dorsales (OCR) 100% local con Tesseract.js (sin internet).
// La hora se toma en el instante de la captura, no al confirmar.

let worker = null;
let loading = null;

export async function initOcr(onProgress) {
  if (worker) return worker;
  if (loading) return loading;
  const base = location.href.replace(/[^/]*$/, '');
  loading = (async () => {
    const w = await window.Tesseract.createWorker('eng', 1, {
      workerPath: base + 'vendor/tesseract/worker.min.js',
      corePath: base + 'vendor/tesseract/core',
      langPath: base + 'vendor/tesseract/lang',
      workerBlobURL: false,
      gzip: true,
      cacheMethod: 'none',
      logger: m => onProgress && onProgress(m)
    });
    await w.setParameters({
      tessedit_char_whitelist: '0123456789',
      tessedit_pageseg_mode: '11', // texto disperso: encuentra números en cualquier parte del recorte
      classify_bln_numeric_mode: '1'
    });
    worker = w;
    return w;
  })();
  return loading;
}

/** Convierte la guía (fracciones del elemento en pantalla, object-fit: cover) a fracciones del fotograma. */
export function guideToVideo(video, g) {
  const vw = video.videoWidth, vh = video.videoHeight, ew = video.clientWidth, eh = video.clientHeight;
  if (!vw || !ew) return g;
  const sc = Math.max(ew / vw, eh / vh);
  const dw = vw * sc, dh = vh * sc, ox = (dw - ew) / 2, oy = (dh - eh) / 2;
  const clamp = v => Math.max(0, Math.min(1, v));
  const x = clamp((g.x * ew + ox) / dw), y = clamp((g.y * eh + oy) / dh);
  return { x, y, w: Math.min(1 - x, g.w * ew / dw), h: Math.min(1 - y, g.h * eh / dh) };
}

/** Recorta la zona guía del video, escala, pasa a gris y binariza (Otsu). */
export function grabFrame(video, guide, invert = false, binarize = true) {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw) return null;
  const sx = Math.round(guide.x * vw), sy = Math.round(guide.y * vh);
  const sw = Math.round(guide.w * vw), sh = Math.round(guide.h * vh);
  const scale = Math.min(2, 260 / sh);
  const c = document.createElement('canvas');
  c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(video, sx, sy, sw, sh, 0, 0, c.width, c.height);
  if (!binarize) return c;
  const img = g.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  const hist = new Array(256).fill(0);
  for (let i = 0; i < d.length; i += 4) {
    const y = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0;
    d[i] = y; hist[y]++;
  }
  // Otsu
  const total = d.length / 4; let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, max = 0, thr = 127;
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue; const wF = total - wB; if (!wF) break;
    sumB += i * hist[i]; const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2; if (between > max) { max = between; thr = i; }
  }
  // Los dorsales suelen ser texto oscuro sobre fondo claro; si la mayoría es oscura, invertir.
  let dark = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < thr) dark++;
  const inv = invert !== (dark > total / 2);
  for (let i = 0; i < d.length; i += 4) {
    let v = d[i] < thr ? 0 : 255; if (inv) v = 255 - v;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  g.putImageData(img, 0, 0);
  return c;
}

/**
 * Reconoce números en el recorte. validBibs: Set de bibs inscritos (prioriza coincidencias).
 * Devuelve candidatos ordenados [{bib, conf, known}]
 */
export async function recognize(canvases, validBibs) {
  const w = await initOcr();
  const cands = new Map();
  // Varias pasadas: imagen original (bloque disperso) y binarizada (una línea). Se combinan candidatos.
  const passes = Array.isArray(canvases) ? canvases : [[canvases, '11']];
  for (const [canvas, psm] of passes) {
    await w.setParameters({ tessedit_pageseg_mode: psm });
    const { data } = await w.recognize(canvas);
    const words = (data.words && data.words.length) ? data.words : [{ text: data.text, confidence: data.confidence, bbox: { y0: 0, y1: 1 } }];
    for (const wd of words) {
      for (const m of String(wd.text).matchAll(/\d{1,5}/g)) {
        const bib = parseInt(m[0], 10);
        if (!bib) continue;
        const hgt = wd.bbox ? (wd.bbox.y1 - wd.bbox.y0) : 1;
        const known = validBibs ? validBibs.has(bib) : false;
        const score = (wd.confidence || 0) + (known ? 40 : 0) + Math.min(hgt, 200) / 4 + m[0].length * 2;
        const prev = cands.get(bib);
        if (!prev || prev.score < score) cands.set(bib, { bib, conf: Math.round(wd.confidence || 0), known, score });
        else prev.score += 10; // leído en más de una pasada
      }
    }
    const best = [...cands.values()].sort((a, b) => b.score - a.score)[0];
    if (best && best.known && best.conf >= 80) break; // suficiente
  }
  return [...cands.values()].sort((a, b) => b.score - a.score).slice(0, 4);
}

let stream = null;
export async function startCamera(video) {
  stopCamera();
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }
  });
  video.srcObject = stream;
  await video.play();
  return stream;
}
export function stopCamera() {
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
}
export async function setTorch(on) {
  if (!stream) return false;
  const t = stream.getVideoTracks()[0];
  try { await t.applyConstraints({ advanced: [{ torch: on }] }); return true; } catch (e) { return false; }
}
