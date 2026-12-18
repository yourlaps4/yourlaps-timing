// Compartir archivos y textos: nativo (Capacitor en el APK) o Web Share API (PWA en Chrome Android).
const Cap = window.Capacitor;
const isNative = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
const plugin = name => (isNative && Cap.registerPlugin) ? Cap.registerPlugin(name) : null;
const Share = plugin('Share');
const Filesystem = plugin('Filesystem');

export const native = isNative;

function download(name, text, mime) {
  const blob = new Blob([text], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

/** Comparte un archivo (CSV/JSON). Devuelve 'shared' | 'downloaded' | 'saved'. */
export async function shareFile(name, text, mime = 'text/csv', title = name) {
  if (Share && Filesystem) {
    const w = await Filesystem.writeFile({ path: name, data: text, directory: 'CACHE', encoding: 'utf8' });
    try { await Filesystem.writeFile({ path: 'YourLaps/' + name, data: text, directory: 'DOCUMENTS', encoding: 'utf8', recursive: true }); } catch (e) { /* opcional */ }
    await Share.share({ title, text: title, files: [w.uri], dialogTitle: 'Enviar ' + name });
    return 'shared';
  }
  const file = new File([text], name, { type: mime });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title }); return 'shared'; } catch (e) { if (e.name === 'AbortError') return 'cancel'; }
  }
  download(name, text, mime);
  return 'downloaded';
}

export function saveFile(name, text, mime) { download(name, text, mime); }

function openExternal(url) {
  // En el APK, Capacitor abre los esquemas externos (sms:, mailto:, wa.me) con la app correspondiente.
  const a = document.createElement('a');
  a.href = url; a.target = '_blank'; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
}

/** channel: 'whatsapp' | 'sms' | 'email' | 'other' */
export async function shareText(text, channel, { subject = '', phone = '', email = '' } = {}) {
  const t = encodeURIComponent(text);
  if (channel === 'whatsapp') return openExternal(`https://wa.me/${phone.replace(/\D/g, '')}?text=${t}`);
  if (channel === 'sms') return openExternal(`sms:${phone}?body=${t}`);
  if (channel === 'email') return openExternal(`mailto:${email}?subject=${encodeURIComponent(subject)}&body=${t}`);
  if (Share) return Share.share({ title: subject, text, dialogTitle: subject });
  if (navigator.share) return navigator.share({ title: subject, text }).catch(() => {});
  await navigator.clipboard.writeText(text);
  return 'copied';
}
