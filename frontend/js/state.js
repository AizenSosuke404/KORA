// État partagé de l'application + réglages (apparence, synchronisation avec le service Android).
import * as api from './api.js';
import { native } from './native.js';
import { toast } from './ui.js';

export const state = {
  me: null,        // { user, profile, settings }
  settings: null,
  config: { configured: true, features: {}, providers: [] },
  route: 'home',
  permMissing: 0,  // nb d'autorisations Android manquantes (pastille sur la cloche)
};

const subs = new Set();
export const subscribe = (fn) => { subs.add(fn); return () => subs.delete(fn); };
export const emit = (type, data) => subs.forEach((fn) => { try { fn(type, data); } catch (e) { console.error(e); } });

let nav = () => {};
export const setNavigator = (fn) => { nav = fn; };
export const navigate = (route, params) => nav(route, params);

export const displayName = () => (state.me && state.me.profile && state.me.profile.display_name) || 'toi';
export const isAdmin = () => !!(state.me && state.me.profile && state.me.profile.role === 'admin');

// ---- apparence ----
export function applyAppearance() {
  const s = state.settings || {};
  const theme = s.theme || localStorage.getItem('kora_theme') || 'Sombre';
  const light = theme === 'Clair' || (theme === 'Auto' && matchMedia('(prefers-color-scheme: light)').matches);
  document.documentElement.setAttribute('data-theme', light ? 'light' : 'dark');
  document.documentElement.classList.toggle('zen', !!s.zen);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', light ? '#f6f5fc' : '#04030b');
  try { localStorage.setItem('kora_theme', theme); localStorage.setItem('kora_zen', s.zen ? '1' : '0'); } catch { /* ignoré */ }
}
try {
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (state.settings && state.settings.theme === 'Auto') applyAppearance();
  });
} catch { /* anciens navigateurs */ }

export async function loadMe() {
  const me = await api.get('/api/me');
  state.me = me;
  state.settings = me.settings;
  applyAppearance();
  return me;
}

// Enregistre des réglages (mise à jour immédiate, retour arrière si le serveur refuse)
export async function saveSettings(patch) {
  const before = { ...state.settings };
  Object.assign(state.settings, patch);
  applyAppearance();
  emit('settings');
  try {
    state.settings = await api.patch('/api/settings', patch);
    state.me.settings = state.settings;
  } catch (e) {
    state.settings = before;
    applyAppearance();
    emit('settings');
    toast(e.message || 'Réglage non enregistré', 'error');
    throw e;
  }
  if ('auto_reply' in patch) syncNative();
  emit('settings');
}

// Apps de messagerie activées pour la réponse auto (propre à ce téléphone). Une app absente reste activée.
const APPS_KEY = 'kora.apps';
export function getAppPrefs() {
  try { const v = JSON.parse(localStorage.getItem(APPS_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
export function setAppPref(name, on) {
  const v = { ...getAppPrefs(), [name]: !!on };
  try { localStorage.setItem(APPS_KEY, JSON.stringify(v)); } catch { /* stockage indisponible : l'état natif fait foi */ }
  return v;
}

// Mode occupé automatique (propre à ce téléphone) : { on, pkgs:[packages des jeux surveillés] }
const GAME_KEY = 'kora.autogame';
export function getAutoGame() {
  try { const v = JSON.parse(localStorage.getItem(GAME_KEY) || '{}'); return { on: !!v.on, pkgs: Array.isArray(v.pkgs) ? v.pkgs : [] }; } catch { return { on: false, pkgs: [] }; }
}
export async function setAutoGame(cfg) {
  const v = { ...getAutoGame(), ...cfg };
  try { localStorage.setItem(GAME_KEY, JSON.stringify(v)); } catch { /* l'état natif fait foi */ }
  if (native.available) await native.syncGame({ enabled: v.on, pkgs: v.pkgs });
  return v;
}

// Pousse la config (contacts autorisés, interrupteur, apps activées) au service Android
export async function syncNative() {
  if (!native.available || !state.settings) return;
  try {
    const { contacts } = await api.get('/api/contacts');
    await native.syncConfig({
      backendUrl: api.apiBase,
      autoReply: !!state.settings.auto_reply,
      contacts: contacts.filter((c) => c.auto_reply).map((c) => ({ name: c.name, app: c.app, phone: c.phone || '' })),
      apps: getAppPrefs(),
    });
    const g = getAutoGame();
    await native.syncGame({ enabled: g.on, pkgs: g.pkgs });
  } catch { /* le service se resynchronisera tout seul */ }
  syncReminders();
}

// Envoie au téléphone les rendez-vous confirmés à venir : il programme une alarme à l'heure dite (et 30 min avant).
export async function syncReminders() {
  if (!native.available) return;
  try {
    const { tasks } = await api.get('/api/tasks');
    const now = Date.now();
    const items = tasks.filter((t) => t.due_at && !t.done && (t.status || 'confirmed') === 'confirmed' && Date.parse(t.due_at) > now)
      .map((t) => ({ id: t.id, at: Date.parse(t.due_at), title: t.title }));
    await native.syncReminders(items);
  } catch { /* se resynchronisera à la prochaine ouverture */ }
}

export async function refreshPermissions() {
  if (!native.available) { state.permMissing = 0; return null; }
  const s = await native.status();
  if (!s) return null;
  const needed = [s.notificationAccess, s.overlay, s.contacts, s.microphone, s.postNotifications, s.batteryUnrestricted];
  state.permMissing = needed.filter((x) => x === false).length;
  emit('permissions', s);
  return s;
}
