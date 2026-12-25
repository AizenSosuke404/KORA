import * as api from '../api.js';
import { native } from '../native.js';
import { h, icon, sheet, toast, confirmDialog, promptDialog, fmtTime, copyText, appBadge } from '../ui.js';
import { navigate, state, displayName, isAdmin, saveSettings, syncNative, refreshPermissions, subscribe, emit, getAppPrefs, setAppPref, getAutoGame, setAutoGame } from '../state.js';

const THEMES = ['Sombre', 'Clair', 'Auto'];
// Apps gérées par Kora (même liste que le plugin Android). Affichée telle quelle hors Android.
const MESSAGING_APPS = ['WhatsApp', 'Messenger', 'Telegram', 'SMS', 'Kalchat'];
const TONES = ['Amical', 'Professionnel', 'Concis', 'Chaleureux', 'Décontracté'];

const card = (title, ...kids) => h('div', { class: 'glow' }, h('div', { class: 'panel' }, h('div', { class: 'panel-in col' },
  title ? h('h2', { class: 'sec-title' }, title) : null, ...kids)));

function switchRow(label, hint, on, onToggle) {
  const sw = h('button', { class: 'switch' + (on ? ' on' : ''), type: 'button', role: 'switch', 'aria-checked': String(!!on), 'aria-label': label }, h('i', {}));
  sw.addEventListener('click', () => onToggle(!sw.classList.contains('on')));
  return { el: h('div', { class: 'set-row' }, h('div', { class: 'grow' }, h('strong', {}, label), hint ? h('p', { class: 'muted small' }, hint) : null), sw),
    set(v) { sw.classList.toggle('on', !!v); sw.setAttribute('aria-checked', String(!!v)); } };
}

function chips(options, current, onPick) {
  const box = h('div', { class: 'chips' });
  const paint = (cur) => box.replaceChildren(...options.map((o) => h('button', { class: 'chip' + (cur === o ? ' on' : ''), type: 'button', 'aria-pressed': String(cur === o), onClick: () => { paint(o); onPick(o); } }, o)));
  paint(current);
  return box;
}

export function mountSettings(root, params = {}) {
  let alive = true;
  const permsBox = h('div', { class: 'stack' });
  const permsCard = card(h('span', {}, icon('shield'), ' Autorisations Android'), permsBox);

  // ---------- réponse automatique
  const auto = switchRow('Réponse automatique', 'Kora répond aux contacts autorisés, même quand l’app est fermée.', state.settings.auto_reply,
    (v) => saveSettings({ auto_reply: v }).catch(() => auto.set(!v)));

  // ---------- autorisations
  async function paintPerms() {
    if (!native.available) {
      permsBox.replaceChildren(h('p', { class: 'muted' }, 'Les fonctions Android (lecture des notifications, réponse en arrière-plan, bulle flottante, contacts, micro) sont disponibles dans l’application Android de Kora.'));
      return;
    }
    const s = (await refreshPermissions()) || {};
    if (!alive) return;
    const row = (ok, label, hint, action, actionLabel = 'Autoriser') => h('div', { class: 'set-row' },
      h('span', { class: 'dot ' + (ok ? 'ok' : 'warn') }),
      h('div', { class: 'grow' }, h('strong', {}, label), h('p', { class: 'muted small' }, hint)),
      ok ? h('span', { class: 'tagpill' }, 'OK') : h('button', { class: 'btn small', type: 'button', onClick: async () => { try { await action(); } catch (e) { toast(e.message, 'error'); } setTimeout(paintPerms, 800); } }, actionLabel));
    const svc = switchRow('Service d’arrière-plan', 'Garde Kora à l’écoute des notifications (affiche une notification permanente).', s.serviceRunning,
      async (v) => { try { await (v ? native.startService() : native.stopService()); } catch (e) { toast(e.message, 'error'); } paintPerms(); });
    const ovl = switchRow('Bulle flottante', 'Petite bulle Kora affichée au-dessus des autres apps.', s.overlayEnabled,
      async (v) => {
        if (v && !s.overlay) { toast('Autorise d’abord l’affichage par-dessus les autres apps.', 'info'); ovl.set(false); return; }
        try { await native.setOverlay(v); } catch (e) { toast(e.message, 'error'); } paintPerms();
      });
    permsBox.replaceChildren(
      row(s.deviceLinked, 'Téléphone connecté à Kora', 'Sans jeton appareil, Kora ne peut pas répondre aux messages.', () => connectPhone(), 'Connecter'),
      row(s.notificationAccess, 'Accès aux notifications', 'Indispensable pour lire les messages reçus.', () => native.openNotificationAccess(), 'Ouvrir'),
      row(s.overlay, 'Superposition', 'Pour afficher la bulle par-dessus les apps.', () => native.openOverlaySettings(), 'Ouvrir'),
      row(s.contacts, 'Contacts', 'Pour importer tes contacts.', () => native.requestContacts()),
      row(s.microphone, 'Microphone', 'Pour la dictée vocale.', () => native.requestMicrophone()),
      row(s.postNotifications, 'Notifications de Kora', 'Pour afficher l’état du service.', () => native.requestPostNotifications()),
      row(s.batteryUnrestricted, 'Batterie sans restriction', 'Évite qu’Android n’arrête Kora en arrière-plan.', () => native.openBatterySettings(), 'Ouvrir'),
      svc.el, ovl.el,
      h('button', { class: 'btn ghost small', type: 'button', onClick: () => native.openAppSettings().catch(() => {}) }, 'Paramètres Android de l’app'));
  }

  // ---------- apps de messagerie compatibles
  const appsBox = h('div', { class: 'stack' });
  const appsCard = card(h('span', {}, icon('chat'), ' Apps de messagerie'),
    h('p', { class: 'muted small' }, 'Kora ne répond que dans les apps activées ici, et seulement aux contacts autorisés. Jamais dans les groupes, et seulement si la notification propose « Répondre ».'),
    appsBox);
  async function paintApps() {
    const prefs = getAppPrefs();
    let list = await native.apps();
    if (!alive) return;
    const fromNative = list.length > 0;
    // L'état natif fait foi : on le recopie localement pour que les prochaines synchronisations ne l'écrasent pas.
    if (fromNative) for (const a of list) if (!(a.name in prefs)) setAppPref(a.name, a.enabled);
    if (!fromNative) list = MESSAGING_APPS.map((name) => ({ name, installed: null, enabled: prefs[name] !== false }));
    const s = native.available ? await native.status() : null;
    if (!alive) return;
    const rows = list.map((a) => {
      const hint = a.installed === null ? 'Disponible dans l’app Android' : a.installed ? 'Installée sur ce téléphone' : 'Non installée sur ce téléphone';
      const sw = h('button', { class: 'switch' + (a.enabled ? ' on' : ''), type: 'button', role: 'switch', 'aria-checked': String(!!a.enabled),
        'aria-label': `Réponse automatique dans ${a.name}`, disabled: !native.available }, h('i', {}));
      sw.addEventListener('click', async () => {
        const on = !sw.classList.contains('on');
        sw.classList.toggle('on', on); sw.setAttribute('aria-checked', String(on));
        setAppPref(a.name, on);
        try { await syncNative(); } catch (e) { toast(e.message, 'error'); }
      });
      return h('div', { class: 'set-row' }, appBadge(a.name),
        h('div', { class: 'grow' }, h('strong', {}, a.name), h('p', { class: 'muted small' }, hint)),
        sw);
    });
    const warn = s && !s.notificationAccess
      ? h('div', { class: 'set-row' }, h('span', { class: 'dot warn' }),
        h('div', { class: 'grow' }, h('strong', {}, 'Accès aux notifications requis'), h('p', { class: 'muted small' }, 'Sans lui, Kora ne voit aucun message.')),
        h('button', { class: 'btn small', type: 'button', onClick: () => native.openNotificationAccess().catch((e) => toast(e.message, 'error')) }, 'Ouvrir'))
      : null;
    appsBox.replaceChildren(...(warn ? [warn] : []), ...rows);
  }

  // ---------- journal du service (diagnostic de la réponse automatique, Android seulement)
  const logBox = h('pre', { class: 'muted small', style: 'white-space:pre-wrap;word-break:break-word;max-height:280px;overflow:auto;margin:0' });
  const logCard = native.available ? card(h('span', {}, icon('shield'), ' Journal du service'),
    h('p', { class: 'muted small' }, 'Ce que Kora a vu et décidé pour chaque message reçu : pratique pour comprendre pourquoi elle répond (ou pas).'),
    logBox,
    h('div', { class: 'row' },
      h('button', { class: 'btn small', type: 'button', onClick: () => paintLog() }, 'Actualiser'),
      h('button', { class: 'btn ghost small', type: 'button', onClick: async () => { try { await native.clearLogs(); } catch { /* rien à effacer */ } paintLog(); } }, 'Effacer'))) : null;
  async function paintLog() {
    if (!logCard) return;
    const lines = await native.logs();
    if (!alive) return;
    logBox.textContent = lines.length ? [...lines].reverse().join('\n') : 'Aucune activité pour l’instant. Demande à un contact autorisé de t’écrire, puis touche Actualiser.';
  }

  // ---------- apparence
  const zen = switchRow('Mode Zen', 'Calme les effets lumineux de l’interface.', state.settings.zen, (v) => saveSettings({ zen: v }).catch(() => zen.set(!v)));
  const appearance = card(h('span', {}, icon('moon'), ' Apparence'),
    chips(THEMES, state.settings.theme, (t) => saveSettings({ theme: t }).catch(() => {})), zen.el);

  // ---------- IA
  const models = ['Auto', ...(state.config.providers || []).map((p) => p.label)];
  const ai = card(h('span', {}, icon('bolt'), ' Intelligence'),
    h('p', { class: 'muted small' }, 'Modèle'),
    chips(models, state.settings.model, (m) => saveSettings({ model: m }).catch(() => {})),
    h('p', { class: 'muted small' }, 'Ton de Kora'),
    chips(TONES, TONES.includes(state.settings.tone) ? state.settings.tone : null, (t) => saveSettings({ tone: t }).catch(() => {})));

  // ---------- règles & mémoire
  function listEditor(kind, field, label, placeholder) {
    const list = h('div', { class: 'stack' });
    let items = [];
    const paint = () => list.replaceChildren(...(items.length ? items.map((it) => h('div', { class: 'set-row' },
      h('span', { class: 'grow' }, it[field]),
      h('button', { class: 'icon-btn tiny', type: 'button', 'aria-label': 'Supprimer', onClick: async () => {
        try { await api.del(`/api/${kind}/${it.id}`); items = items.filter((x) => x !== it); paint(); } catch (e) { toast(e.message, 'error'); }
      } }, icon('trash')))) : [h('p', { class: 'muted small' }, 'Rien pour l’instant.')]));
    const input = h('input', { class: 'input', placeholder, maxlength: '500', 'aria-label': label });
    const form = h('form', { class: 'composer-lite', onSubmit: async (e) => {
      e.preventDefault();
      const v = input.value.trim(); if (!v) return;
      try { items.push(await api.post(`/api/${kind}`, { [field]: v })); input.value = ''; paint(); } catch (ex) { toast(ex.message, 'error'); }
    } }, input, h('button', { class: 'send-btn', type: 'submit', 'aria-label': 'Ajouter' }, icon('plus')));
    api.get(`/api/${kind}`).then((r) => { items = r[kind]; if (alive) paint(); }).catch((e) => toast(e.message, 'error'));
    paint();
    return [list, form];
  }
  const rules = card(h('span', {}, icon('check'), ' Règles de Kora'),
    h('p', { class: 'muted small' }, 'Ex. « Ne réponds jamais avant 8h », « Tutoie toujours ». Appliquées au chat et aux réponses automatiques.'),
    ...listEditor('rules', 'text', 'Nouvelle règle', 'Nouvelle règle…'));
  const avail = h('textarea', { class: 'input', rows: '3', maxlength: '400', placeholder: 'Ex. Lundi à vendredi 16h–19h, samedi matin. Pas le dimanche.', 'aria-label': 'Mes disponibilités' }, state.settings.availability || '');
  const rdvCard = card(h('span', {}, icon('task'), ' Rendez-vous'),
    h('p', { class: 'muted small' }, 'Pour les contacts où tu as activé « Rendez-vous », Kora propose des créneaux dans tes disponibilités. Un rendez-vous confirmé apparaît dans Tâches et déclenche une alarme sur ton téléphone.'),
    h('label', { class: 'field' }, 'Mes disponibilités', avail),
    h('button', { class: 'btn primary', type: 'button', onClick: () => saveSettings({ availability: avail.value.trim() }).then(() => toast('Disponibilités enregistrées', 'info')).catch(() => {}) }, 'Enregistrer'));
  // ---------- mode occupé automatique (jeu ouvert)
  const gameBox = h('div', { class: 'stack' });
  const gameCard = card(h('span', {}, icon('bolt'), ' Occupé automatique'), gameBox);
  async function paintGame() {
    if (!native.available) return;
    const [st, apps] = await Promise.all([native.status(), native.gameApps()]);
    if (!alive) return;
    const cfg = getAutoGame();
    const installed = apps.filter((a) => a.installed);
    const sw = switchRow('Quand j’ouvre un jeu', 'Kora active le mode occupé toute seule tant qu’un des jeux choisis est ouvert, et le coupe 90 secondes après sa fermeture.', cfg.on,
      async (v) => {
        if (v && !(st && st.usageAccess)) { toast('Autorise d’abord l’accès aux statistiques d’utilisation.', 'info'); sw.set(false); return; }
        const pkgs = cfg.pkgs.length ? cfg.pkgs : installed.map((a) => a.pkg);
        try { await setAutoGame({ on: v, pkgs }); } catch (e) { toast(e.message, 'error'); }
        paintGame();
      });
    gameBox.replaceChildren(
      h('p', { class: 'muted small' }, 'Les contacts qui ont « Mode occupé » activé reçoivent alors la réponse « en partie ». Un mode occupé que tu lances toi-même n’est jamais écrasé.'),
      h('div', { class: 'set-row' },
        h('span', { class: 'dot ' + (st && st.usageAccess ? 'ok' : 'warn') }),
        h('div', { class: 'grow' }, h('strong', {}, 'Accès aux statistiques d’utilisation'), h('p', { class: 'muted small' }, 'Permet à Kora de savoir quelle app est au premier plan. Rien n’est envoyé à part « jeu ouvert / fermé ».')),
        st && st.usageAccess ? h('span', { class: 'tagpill' }, 'OK')
          : h('button', { class: 'btn small', type: 'button', onClick: () => native.openUsageAccess().catch((e) => toast(e.message, 'error')) }, 'Ouvrir')),
      sw.el,
      h('h3', { class: 'sec' }, 'Jeux surveillés'),
      ...(installed.length ? installed.map((a) => {
        const on = cfg.pkgs.includes(a.pkg);
        return h('label', { class: 'set-row' }, h('input', { type: 'checkbox', checked: on, onChange: async (e) => {
          const cur = getAutoGame().pkgs.filter((x) => x !== a.pkg);
          if (e.target.checked) cur.push(a.pkg);
          try { await setAutoGame({ pkgs: cur }); } catch (ex) { toast(ex.message, 'error'); }
        } }), h('span', { class: 'grow' }, a.name));
      }) : [h('p', { class: 'muted small' }, 'Aucun jeu de la liste (Free Fire, PUBG, Call of Duty Mobile, Mobile Legends…) n’est installé.')]));
  }
  paintGame();

  const memories = card(h('span', {}, icon('layers'), ' Mémoire'),
    h('p', { class: 'muted small' }, 'Ce que Kora sait de toi. Utilisée dans le chat uniquement, jamais dans les réponses aux contacts.'),
    ...listEditor('memories', 'content', 'Nouveau souvenir', 'Retenir une information…'));

  // ---------- données & stockage
  const usageBox = h('div', { class: 'stack' });
  const RET = [['0', 'Tout garder'], ['30', '30 jours'], ['90', '90 jours'], ['180', '6 mois']];
  async function loadUsage() {
    try {
      const u = await api.get('/api/data/usage');
      if (!alive) return;
      usageBox.replaceChildren(
        h('div', { class: 'kv' }, h('span', {}, 'Conversations / messages'), h('strong', {}, `${u.conversations} / ${u.messages}`)),
        h('div', { class: 'kv' }, h('span', {}, 'Historique des réponses auto'), h('strong', {}, String(u.activity))),
        h('div', { class: 'kv' }, h('span', {}, 'Tâches terminées'), h('strong', {}, String(u.tasks_done))),
        h('div', { class: 'kv' }, h('span', {}, 'Fichiers joints'), h('strong', {}, String(u.files))));
    } catch { /* ignoré */ }
  }
  async function purge(target, days, label) {
    if (!await confirmDialog(`${label} Cette action est définitive.`, { ok: 'Supprimer', danger: true })) return;
    try { await api.post('/api/data/purge', { target, older_than_days: days }); toast('Espace libéré.', 'ok'); loadUsage(); } catch (e) { toast(e.message, 'error'); }
  }
  const retChips = h('div', { class: 'chips' });
  const paintRet = () => retChips.replaceChildren(...RET.map(([d, l]) => h('button', { class: 'chip' + (String(state.settings.retention_days || 0) === d ? ' on' : ''), type: 'button',
    onClick: () => saveSettings({ retention_days: Number(d) }).then(paintRet).catch(() => {}) }, l)));
  paintRet();
  const dataCard = card(h('span', {}, icon('layers'), ' Données & stockage'),
    h('p', { class: 'muted small' }, 'Libère de l’espace dans la base. Les fichiers joints aux conversations supprimées sont effacés aussi. Tes règles, souvenirs et contacts ne sont jamais touchés.'),
    usageBox,
    h('p', { class: 'muted small' }, 'Suppression automatique des conversations et de l’historique plus anciens que :'), retChips,
    h('div', { class: 'stack' },
      h('button', { class: 'btn block', type: 'button', onClick: () => purge('activity', 0, 'Supprimer tout l’historique des réponses automatiques ?') }, 'Vider l’historique des réponses auto'),
      h('button', { class: 'btn block', type: 'button', onClick: () => purge('tasks_done', 0, 'Supprimer toutes les tâches terminées ?') }, 'Supprimer les tâches terminées'),
      h('button', { class: 'btn block', type: 'button', onClick: () => purge('chats', 30, 'Supprimer les conversations de plus de 30 jours ?') }, 'Conversations de plus de 30 jours'),
      h('button', { class: 'btn block danger', type: 'button', onClick: () => purge('chats', 0, 'Supprimer TOUTES les conversations et leurs fichiers ?') }, 'Supprimer toutes les conversations')));

  // ---------- appareils
  const devBox = h('div', { class: 'stack' });
  let devices = [];
  function showToken(token) {
    sheet({ title: 'Jeton de l’appareil', body: h('div', { class: 'stack' },
      h('p', {}, 'Copie ce jeton maintenant : il ne sera plus affiché.'),
      h('code', { class: 'token' }, token),
      h('button', { class: 'btn primary block', type: 'button', onClick: async () => toast((await copyText(token)) ? 'Copié' : 'Copie impossible') }, icon('copy'), ' Copier')) });
  }
  async function connectPhone() {
    try {
      const label = native.available ? 'Ce téléphone' : (await promptDialog('Nom de l’appareil', 'Téléphone', { ok: 'Créer' }));
      if (!label) return;
      const r = await api.post('/api/devices', { label });
      if (native.available) {
        const { contacts } = await api.get('/api/contacts');
        await native.syncConfig({ backendUrl: api.apiBase, deviceToken: r.token, autoReply: !!state.settings.auto_reply,
          contacts: contacts.filter((c) => c.auto_reply).map((c) => ({ name: c.name, app: c.app, phone: c.phone || '' })), apps: getAppPrefs() });
        try { await native.startService(); } catch { /* l’utilisateur doit d’abord accorder les droits */ }
        toast('Téléphone connecté.', 'ok');
        paintPerms();
      } else showToken(r.token);
      loadDevices();
    } catch (e) { toast(e.message, 'error'); }
  }
  function paintDevices() {
    devBox.replaceChildren(...devices.map((d) => h('div', { class: 'set-row' },
      icon('phone'),
      h('div', { class: 'grow' }, h('strong', {}, d.label), h('p', { class: 'muted small' }, d.last_seen ? `Vu ${fmtTime(d.last_seen)}` : 'Jamais utilisé')),
      h('button', { class: 'btn ghost small danger-text', type: 'button', onClick: async () => {
        if (!await confirmDialog(`Révoquer « ${d.label} » ?`, { ok: 'Révoquer', danger: true })) return;
        try { await api.del(`/api/devices/${d.id}`); devices = devices.filter((x) => x !== d); paintDevices(); } catch (e) { toast(e.message, 'error'); }
      } }, 'Révoquer'))),
    h('button', { class: 'btn block', type: 'button', onClick: connectPhone }, icon('plus'), native.available ? ' Connecter ce téléphone' : ' Créer un jeton appareil'));
  }
  async function loadDevices() { try { devices = (await api.get('/api/devices')).devices; } catch { /* ignoré */ } if (alive) paintDevices(); }
  const devCard = card(h('span', {}, icon('key'), ' Appareils'),
    h('p', { class: 'muted small' }, 'Un jeton appareil ne permet que la réponse automatique : jamais d’accès à tes conversations.'), devBox);

  // ---------- compte
  const nameLine = h('strong', {}, displayName());
  const account = card(h('span', {}, icon('gear'), ' Compte'),
    h('div', { class: 'set-row' }, h('div', { class: 'grow' }, nameLine, h('p', { class: 'muted small' }, state.me.user.email + (isAdmin() ? ' • administrateur' : ''))),
      h('button', { class: 'btn ghost small', type: 'button', onClick: async () => {
        const n = await promptDialog('Ton nom', displayName()); if (!n) return;
        try { const p = await api.patch('/api/me', { display_name: n }); state.me.profile = { ...state.me.profile, ...p }; nameLine.textContent = n; emit('settings'); } catch (e) { toast(e.message, 'error'); }
      } }, 'Modifier')),
    h('button', { class: 'btn ghost block', type: 'button', onClick: async () => { if (await confirmDialog('Se déconnecter ?', { ok: 'Se déconnecter' })) api.logout(); } }, icon('logout'), ' Se déconnecter'));

  // ---------- admin
  let adminCard = null;
  if (isAdmin()) {
    const open = async () => {
      const body = h('div', { class: 'stack' }, h('p', { class: 'muted' }, 'Chargement…'));
      const s = sheet({ title: 'Utilisateurs', body, wide: true });
      const render = async () => {
        let users = [];
        try { users = (await api.get('/api/admin/users')).users; } catch (e) { body.replaceChildren(h('p', { class: 'form-error' }, e.message)); return; }
        const email = h('input', { class: 'input', type: 'email', placeholder: 'Email', required: true, autocapitalize: 'none' });
        const name = h('input', { class: 'input', placeholder: 'Nom affiché', maxlength: '60' });
        const pass = h('input', { class: 'input', type: 'text', placeholder: 'Mot de passe temporaire (8+)', minlength: '8', required: true, autocomplete: 'off' });
        body.replaceChildren(
          ...users.map((u) => h('div', { class: 'set-row' }, h('div', { class: 'grow' }, h('strong', {}, u.display_name || u.email), h('p', { class: 'muted small' }, u.email)), h('span', { class: 'tagpill' }, u.role === 'admin' ? 'admin' : 'invité'))),
          h('h3', { class: 'sec' }, 'Inviter quelqu’un'),
          h('form', { class: 'stack', onSubmit: async (e) => {
            e.preventDefault();
            try { await api.post('/api/admin/users', { email: email.value, display_name: name.value, password: pass.value }); toast('Compte créé.', 'ok'); render(); } catch (ex) { toast(ex.message, 'error'); }
          } }, email, name, pass, h('button', { class: 'btn primary block', type: 'submit' }, 'Créer le compte')));
      };
      render();
      return s;
    };
    adminCard = card(h('span', {}, icon('users'), ' Administration'), h('button', { class: 'btn block', type: 'button', onClick: open }, 'Gérer les utilisateurs'));
  }

  const about = h('p', { class: 'muted small center pad' }, 'Kora • assistant personnel privé');

  // ---------- menu : chaque section s'ouvre dans sa propre page (le bouton Retour revient au menu)
  const SECTIONS = [
    { id: 'perms', title: 'Autorisations Android', hint: () => (native.available ? (state.permMissing ? `${state.permMissing} à accorder` : 'Tout est accordé') : 'Disponible dans l’app Android'), icon: 'shield', el: permsCard, native: true },
    { id: 'apps', title: 'Apps de messagerie', hint: () => 'WhatsApp, SMS, Telegram…', icon: 'chat', el: appsCard },
    { id: 'journal', title: 'Journal du service', hint: () => 'Pourquoi Kora répond (ou pas)', icon: 'hist', el: logCard, native: true },
    { id: 'look', title: 'Apparence', hint: () => `Thème ${String(state.settings.theme || '').toLowerCase()}`, icon: 'moon', el: appearance },
    { id: 'ai', title: 'Intelligence', hint: () => 'Modèle, ton, fuseau horaire', icon: 'bolt', el: ai },
    { id: 'rules', title: 'Règles de Kora', hint: () => 'Ce que Kora peut ou ne peut pas faire', icon: 'check', el: rules },
    { id: 'autogame', title: 'Occupé automatique', hint: () => (getAutoGame().on ? 'Activé : jeux surveillés' : 'Détecte quand tu ouvres un jeu'), icon: 'bolt', el: gameCard, native: true },
    { id: 'rdv', title: 'Rendez-vous', hint: () => (state.settings.availability ? 'Disponibilités définies' : 'Tes disponibilités pour Kora'), icon: 'task', el: rdvCard },
    { id: 'memory', title: 'Mémoire', hint: () => 'Ce que Kora retient de toi', icon: 'layers', el: memories },
    { id: 'data', title: 'Données & stockage', hint: () => 'Espace utilisé, nettoyage', icon: 'trash', el: dataCard },
    { id: 'devices', title: 'Appareils', hint: () => 'Jeton de la réponse automatique', icon: 'key', el: devCard },
    { id: 'account', title: 'Compte', hint: () => displayName(), icon: 'gear', el: account },
    { id: 'admin', title: 'Administration', hint: () => 'Gérer les utilisateurs', icon: 'users', el: adminCard },
  ].filter((x) => x.el && (!x.native || native.available));

  const sub = SECTIONS.find((x) => x.id === params.sub) || null;
  const view = h('section', { class: 'view' });
  if (sub) {
    view.append(
      h('div', { class: 'sub-head' },
        h('button', { class: 'icon-btn back-btn', type: 'button', 'aria-label': 'Retour', onClick: () => navigate('settings') }, icon('chevron')),
        h('h1', { class: 'vh' }, sub.title)),
      sub.el);
  } else {
    view.append(h('h1', { class: 'vh' }, 'Paramètres'), card(null, auto.el),
      h('div', { class: 'glow' }, h('div', { class: 'panel' }, h('div', { class: 'panel-in menu-list' },
        SECTIONS.map((x) => h('button', { class: 'menu-row', type: 'button', onClick: () => navigate('settings', { sub: x.id }) },
          h('span', { class: 'menu-ico' }, icon(x.icon)),
          h('span', { class: 'grow' }, h('strong', {}, x.title), h('small', { class: 'muted' }, x.hint())),
          icon('chevron', 'muted')))))),
      about);
  }
  root.replaceChildren(view);

  paintPerms(); paintApps(); paintLog(); loadDevices(); loadUsage();
  const unsub = subscribe((t) => { if (t === 'settings') { auto.set(state.settings.auto_reply); zen.set(state.settings.zen); } });
  const onVis = () => { if (!document.hidden) { paintPerms(); paintApps(); paintGame(); } };
  document.addEventListener('visibilitychange', onVis);
  return () => { alive = false; unsub(); document.removeEventListener('visibilitychange', onVis); };
}
