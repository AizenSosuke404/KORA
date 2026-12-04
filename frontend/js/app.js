import * as api from './api.js';
import { h, icon, toast, hasOpenSheet } from './ui.js';
import { state, setNavigator, applyAppearance, loadMe, syncNative, refreshPermissions, subscribe } from './state.js';
import { native } from './native.js';
import { mountLogin } from './views/login.js';
import { mountHome } from './views/home.js';
import { mountChat } from './views/chat.js';
import { mountContacts } from './views/contacts.js';
import { mountTasks } from './views/tasks.js';
import { mountSettings } from './views/settings.js';

const root = document.getElementById('app');
const TABS = [
  { id: 'home', label: 'Accueil', icon: 'home', mount: mountHome },
  { id: 'chat', label: 'Chat', icon: 'chat', mount: mountChat },
  { id: 'contacts', label: 'Contacts', icon: 'users', mount: mountContacts },
  { id: 'tasks', label: 'Tâches', icon: 'task', mount: mountTasks },
  { id: 'settings', label: 'Réglages', icon: 'sliders', mount: mountSettings },
];

let cleanup = null;
let content = null;
let navEl = null;
let slowBanner = null;

// Pile de navigation, en miroir de l'historique du navigateur : le bouton Retour d'Android remonte d'un écran
// (sous-page → menu → Accueil) et ne quitte l'app que depuis l'Accueil.
let trail = [];
const same = (a, b) => JSON.stringify(a || {}) === JSON.stringify(b || {});

function show(route, params) {
  const tab = TABS.find((t) => t.id === route) || TABS[0];
  if (cleanup) { try { cleanup(); } catch (e) { console.error(e); } cleanup = null; }
  state.route = tab.id;
  content.scrollTop = 0;
  content.className = 'content route-' + tab.id;
  try { cleanup = tab.mount(content, params || {}) || null; } catch (e) {
    console.error(e);
    content.replaceChildren(h('p', { class: 'form-error pad' }, 'Erreur d’affichage : ' + e.message));
  }
  if (navEl) navEl.querySelectorAll('.tab').forEach((b) => {
    const on = b.dataset.id === tab.id;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  try { sessionStorage.setItem('kora_route', tab.id); } catch { /* ignoré */ }
}

function navigate(route, params = {}) {
  const tab = TABS.find((t) => t.id === route) || TABS[0];
  const cur = trail[trail.length - 1];
  const prev = trail[trail.length - 2];
  if (cur && cur.route === tab.id && same(cur.params, params)) { show(tab.id, params); return; } // même écran : on rafraîchit
  if (prev && prev.route === tab.id && same(prev.params, params)) { history.back(); return; }    // revenir = reculer, pas empiler
  trail.push({ route: tab.id, params });
  try { history.pushState({ i: trail.length - 1, route: tab.id, params }, ''); } catch { /* ignoré */ }
  show(tab.id, params);
}

window.addEventListener('popstate', (e) => {
  const st = e.state;
  if (!st || typeof st.i !== 'number' || !content) return;
  if (st.i === trail.length - 1 && st.route === (trail[st.i] || {}).route) return; // fermeture d'une fenêtre : même écran
  trail[st.i] = { route: st.route, params: st.params || {} };
  trail.length = st.i + 1;
  show(st.route, st.params || {});
});

// Appelé par le code natif (bouton Retour d'Android) : true = Retour traité dans l'app, false = on met l'app en arrière-plan
window.__koraBack = () => {
  if (hasOpenSheet() || trail.length > 1) { history.back(); return true; }
  return false;
};

function showShell() {
  content = h('main', { class: 'content' });
  navEl = h('nav', { class: 'tabbar', 'aria-label': 'Navigation principale' }, TABS.map((t) =>
    h('button', { class: 'tab', type: 'button', dataset: { id: t.id }, onClick: () => navigate(t.id) }, icon(t.icon), h('span', {}, t.label))));
  root.replaceChildren(h('div', { class: 'shell' }, content, navEl));
  setNavigator(navigate);
  let first = 'home';
  try { first = sessionStorage.getItem('kora_route') || 'home'; } catch { /* ignoré */ }
  trail = [{ route: 'home', params: {} }];
  try { history.replaceState({ i: 0, route: 'home', params: {} }, ''); } catch { /* ignoré */ }
  if (first !== 'home') navigate(first); else show('home', {});
  syncNative();
  refreshPermissions();
}

async function enter() {
  await loadMe();
  showShell();
}

function showLogin() {
  if (cleanup) { try { cleanup(); } catch { /* ignoré */ } cleanup = null; }
  document.documentElement.classList.remove('zen');
  cleanup = mountLogin(root, { onDone: enter });
}

// Clavier virtuel : on masque la barre d'onglets quand l'espace manque
function watchKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  const check = () => document.documentElement.classList.toggle('kbd', vv.height < window.innerHeight * 0.75);
  vv.addEventListener('resize', check);
}

window.addEventListener('kora:logout', () => { state.me = null; state.settings = null; showLogin(); });
window.addEventListener('kora:slow', (e) => {
  if (e.detail) {
    if (slowBanner) return;
    slowBanner = h('div', { class: 'slow-banner', role: 'status' }, 'Le serveur se réveille, quelques secondes…');
    document.body.append(slowBanner);
  } else if (slowBanner) { slowBanner.remove(); slowBanner = null; }
});
subscribe(() => {});
if (native.available) document.documentElement.classList.add('native');

(async function boot() {
  applyAppearance();
  watchKeyboard();
  try { state.config = await api.getConfig(); } catch (e) { toast(e.message, 'error', 6000); }
  if (api.hasSession()) {
    try { await enter(); return; } catch (e) {
      if (e.status !== 401) toast(e.message, 'error', 6000);
    }
  }
  showLogin();
})();

