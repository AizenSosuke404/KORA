// Petits utilitaires d'interface (sans framework).

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// h('div', {class:'x', onClick: fn}, 'texte', autreNoeud) — le texte est toujours inséré en tant que texte (sûr).
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v; // réservé aux chaînes de confiance (ex. sortie de md.js)
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function icon(name, cls = '') {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('class', ('ic ' + cls).trim());
  s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS(SVG_NS, 'use');
  u.setAttribute('href', '#i-' + name);
  s.append(u);
  return s;
}

export function toast(msg, kind = 'info', ms = 3400) {
  const host = $('#toasts');
  if (!host) return;
  const t = h('div', { class: 'toast ' + kind, role: 'status' }, msg);
  host.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
}

// Les fenêtres modales ajoutent une entrée d'historique : le bouton Retour d'Android les ferme au lieu de quitter l'app.
const sheetStack = [];
export const hasOpenSheet = () => sheetStack.length > 0;
let ignorePops = 0; // retours déclenchés par notre propre fermeture de fenêtre : ils ne doivent pas fermer la fenêtre d'en dessous
window.addEventListener('popstate', () => {
  if (ignorePops > 0) { ignorePops -= 1; return; }
  const top = sheetStack[sheetStack.length - 1];
  if (top) top.viaPop();
});

// Feuille modale (depuis le bas sur mobile). Retourne { close, el }.
export function sheet({ title, body, onClose, wide = false }) {
  const host = $('#overlays');
  const prevFocus = document.activeElement;
  const backdrop = h('div', { class: 'backdrop' });
  const closeBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Fermer' }, icon('close'));
  const panel = h('div', { class: 'sheet' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title || 'Fenêtre' },
    h('div', { class: 'sheet-head' }, h('h2', {}, title || ''), closeBtn),
    h('div', { class: 'sheet-body' }, body));
  const wrap = h('div', { class: 'sheet-wrap' }, backdrop, panel);
  let closed = false;
  let fromPop = false;
  const entry = { viaPop: () => { fromPop = true; close(); } };
  sheetStack.push(entry);
  try { history.pushState({ ...(history.state || {}), sheet: true }, ''); } catch { /* historique indisponible */ }
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  function close() {
    if (closed) return;
    closed = true;
    const at = sheetStack.indexOf(entry);
    if (at >= 0) sheetStack.splice(at, 1);
    if (!fromPop) { ignorePops += 1; try { history.back(); } catch { ignorePops -= 1; } }
    document.removeEventListener('keydown', onKey);
    wrap.classList.add('out');
    setTimeout(() => wrap.remove(), 200);
    if (prevFocus && prevFocus.focus) try { prevFocus.focus(); } catch { /* ignoré */ }
    if (onClose) onClose();
  }
  backdrop.addEventListener('click', close);
  closeBtn.addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  host.append(wrap);
  const first = panel.querySelector('input, textarea, select, button.primary');
  if (first) setTimeout(() => first.focus(), 60);
  return { close, el: panel };
}

export function confirmDialog(message, { ok = 'Confirmer', danger = false, title = 'Confirmation' } = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const done = (v) => { if (!answered) { answered = true; resolve(v); s.close(); } };
    const s = sheet({
      title,
      onClose: () => { if (!answered) { answered = true; resolve(false); } },
      body: h('div', { class: 'stack' },
        h('p', {}, message),
        h('div', { class: 'row-actions' },
          h('button', { class: 'btn ghost', type: 'button', onClick: () => done(false) }, 'Annuler'),
          h('button', { class: 'btn primary' + (danger ? ' danger' : ''), type: 'button', onClick: () => done(true) }, ok))),
    });
  });
}

export function promptDialog(title, value = '', { placeholder = '', ok = 'Enregistrer', type = 'text' } = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const input = h('input', { class: 'input', type, value, placeholder, maxlength: '120', autocomplete: 'off' });
    const done = (v) => { if (!answered) { answered = true; resolve(v); s.close(); } };
    const form = h('form', { class: 'stack', onSubmit: (e) => { e.preventDefault(); done(input.value.trim() || null); } },
      input,
      h('div', { class: 'row-actions' },
        h('button', { class: 'btn ghost', type: 'button', onClick: () => done(null) }, 'Annuler'),
        h('button', { class: 'btn primary', type: 'submit' }, ok)));
    const s = sheet({ title, body: form, onClose: () => { if (!answered) { answered = true; resolve(null); } } });
    setTimeout(() => { input.focus(); input.select(); }, 80);
  });
}

// ---- formats ----
const pad = (n) => String(n).padStart(2, '0');
export function fmtTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return hm;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Hier ${hm}`;
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
}

export function dayGroup(iso) {
  const d = new Date(iso);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = d.getTime();
  if (t >= startToday) return 'Aujourd’hui';
  if (t >= startToday - 86400000) return 'Hier';
  if (t >= startToday - 7 * 86400000) return '7 derniers jours';
  if (t >= startToday - 30 * 86400000) return '30 derniers jours';
  return 'Plus ancien';
}

export function fmtUptime(s) {
  s = Math.max(0, Math.round(s || 0));
  const hh = Math.floor(s / 3600); const mm = Math.floor((s % 3600) / 60);
  if (hh) return `${hh}h ${pad(mm)}m`;
  if (mm) return `${mm}m`;
  return `${s}s`;
}

export const initial = (name) => (String(name || '?').trim().charAt(0) || '?').toUpperCase();

const APP_STYLE = {
  whatsapp: 'app-whatsapp', messenger: 'app-messenger', sms: 'app-sms', kalchat: 'app-kalchat', telegram: 'app-sms',
};
export function appBadge(app) {
  const key = String(app || '').toLowerCase();
  return h('span', { class: 'app-badge ' + (APP_STYLE[key] || 'app-other'), title: app }, icon(key === 'sms' ? 'chat' : 'chat'));
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: 'position:fixed;opacity:0;top:0;left:0' }, text);
    document.body.append(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* ignoré */ }
    ta.remove();
    return ok;
  }
}

export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
