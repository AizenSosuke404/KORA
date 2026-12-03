// Client du backend Kora : session (jeton + refresh automatique), requêtes JSON, flux SSE du chat.

const API = String(window.KORA_API || '').replace(/\/+$/, '');
export const apiBase = API || location.origin;

export class ApiError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignoré */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignoré */ } },
};

let session = null;
try { session = JSON.parse(store.get('kora_session') || 'null'); } catch { session = null; }

export const hasSession = () => !!(session && session.access_token);
export const sessionEmail = () => (session && session.user && session.user.email) || '';

function saveSession(s) {
  session = s;
  if (s) store.set('kora_session', JSON.stringify(s)); else store.del('kora_session');
}

function forceLogout() {
  if (!session) return;
  saveSession(null);
  window.dispatchEvent(new CustomEvent('kora:logout'));
}

// Détecte un serveur « endormi » (offre gratuite de Render) et prévient l'interface.
async function net(fn) {
  const timer = setTimeout(() => window.dispatchEvent(new CustomEvent('kora:slow', { detail: true })), 5000);
  try {
    return await fn();
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    throw new ApiError(0, 'Impossible de joindre le serveur. Vérifie ta connexion.');
  } finally {
    clearTimeout(timer);
    window.dispatchEvent(new CustomEvent('kora:slow', { detail: false }));
  }
}

async function rawJson(path, init) {
  const res = await net(() => fetch(API + path, init));
  let data = null;
  try { data = await res.json(); } catch { /* corps vide */ }
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || `Erreur ${res.status}`, data && data.code);
  return data;
}

let refreshing = null;
async function refresh() {
  if (!session || !session.refresh_token) throw new ApiError(401, 'Session expirée');
  if (!refreshing) {
    refreshing = rawJson('/api/auth/refresh', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: session.refresh_token }),
    }).then((s) => { saveSession(s); }).finally(() => { refreshing = null; });
  }
  return refreshing;
}

async function ensureFresh() {
  if (!session) throw new ApiError(401, 'Non connecté');
  const left = (session.expires_at || 0) - Math.floor(Date.now() / 1000);
  if (left < 60) {
    try { await refresh(); } catch (e) { if (e.status === 401) { forceLogout(); throw e; } /* réseau : on tente quand même */ }
  }
}

async function authedFetch(path, init = {}) {
  await ensureFresh();
  const go = () => net(() => fetch(API + path, {
    ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${session.access_token}` },
  }));
  let res = await go();
  if (res.status === 401) {
    try { await refresh(); res = await go(); } catch { forceLogout(); throw new ApiError(401, 'Session expirée, reconnecte-toi'); }
    if (res.status === 401) { forceLogout(); throw new ApiError(401, 'Session expirée, reconnecte-toi'); }
  }
  return res;
}

export async function request(method, path, body, { signal } = {}) {
  const res = await authedFetch(path, {
    method, signal,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* corps vide */ }
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || `Erreur ${res.status}`, data && data.code);
  return data;
}

export const get = (p, o) => request('GET', p, undefined, o);
export const post = (p, b, o) => request('POST', p, b === undefined ? {} : b, o);
export const patch = (p, b, o) => request('PATCH', p, b, o);
export const del = (p, o) => request('DELETE', p, undefined, o);

// ---- authentification & config publique ----
export async function getConfig() {
  return rawJson('/api/config', {});
}

export async function login(email, password) {
  const s = await rawJson('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  saveSession(s);
  return s;
}

export function logout() {
  saveSession(null);
  window.dispatchEvent(new CustomEvent('kora:logout'));
}

// ---- chat en streaming (SSE) ----
// handlers : { meta, token, done, title, error }
export async function chatStream(payload, handlers, signal) {
  const res = await authedFetch('/api/chat', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const type = res.headers.get('content-type') || '';
  if (!type.includes('text/event-stream')) {
    let data = null;
    try { data = await res.json(); } catch { /* ignoré */ }
    throw new ApiError(res.status, (data && data.error) || `Erreur ${res.status}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const dispatch = (block) => {
    const ev = /^event: (.+)$/m.exec(block);
    const d = /^data: (.+)$/m.exec(block);
    if (!ev || !d) return;
    let data; try { data = JSON.parse(d[1]); } catch { return; }
    const fn = handlers[ev[1]];
    if (fn) fn(data);
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) { dispatch(buf.slice(0, i)); buf = buf.slice(i + 2); }
  }
  if (buf.trim()) dispatch(buf);
}

// ---- fichiers (R2) : on envoie directement depuis le navigateur via une URL signée ----
export async function uploadFile(file, onProgress) {
  const { key, uploadUrl, headers } = await post('/api/files/presign', { name: file.name, type: file.type || 'application/octet-stream', size: file.size });
  await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl);
    for (const [k, v] of Object.entries(headers || {})) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new ApiError(xhr.status, 'Envoi du fichier refusé (vérifie la config CORS du bucket R2)')));
    xhr.onerror = () => reject(new ApiError(0, 'Envoi du fichier impossible (CORS du bucket R2 ?)'));
    xhr.send(file);
  });
  return { key, name: file.name, type: file.type || 'application/octet-stream', size: file.size };
}

export async function fileUrl(key) {
  return (await get(`/api/files/url?key=${encodeURIComponent(key)}`)).url;
}
