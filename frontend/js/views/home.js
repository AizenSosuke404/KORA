import * as api from '../api.js';
import { native } from '../native.js';
import { h, icon, sheet, toast, fmtTime, fmtUptime, appBadge } from '../ui.js';
import { state, navigate, displayName, saveSettings, refreshPermissions, subscribe } from '../state.js';

function panel(...kids) {
  return h('div', { class: 'glow' }, h('div', { class: 'panel' }, h('div', { class: 'panel-in' }, ...kids)));
}

function activityRow(a, onOpen) {
  return h('button', { class: 'act-row', type: 'button', onClick: () => onOpen(a) },
    appBadge(a.app),
    h('span', { class: 'grow' },
      h('span', { class: 'act-meta' }, h('strong', {}, a.contact_name || a.app), h('span', { class: 'muted' }, ` • ${a.app} • ${fmtTime(a.created_at)}`)),
      h('span', { class: 'act-text' }, a.status === 'replied' ? a.reply : a.status === 'skipped' ? 'Pas de réponse (message sensible ou règle)' : 'Erreur : réponse non envoyée')),
    icon('chevron', 'muted'));
}

function openActivity(a) {
  const statusLabel = { replied: 'Réponse envoyée', skipped: 'Ignoré', error: 'Erreur' }[a.status] || a.status;
  sheet({
    title: `${a.contact_name || a.app}`,
    body: h('div', { class: 'stack' },
      h('p', { class: 'muted small' }, `${a.app} • ${fmtTime(a.created_at)} • ${statusLabel}${a.provider ? ' • ' + a.provider : ''}`),
      h('div', { class: 'bubble-in' }, h('span', { class: 'muted small' }, 'Message reçu'), h('p', {}, a.incoming)),
      a.reply ? h('div', { class: 'bubble-out' }, h('span', { class: 'muted small' }, 'Réponse de Kora'), h('p', {}, a.reply)) : null),
  });
}

async function openAllActivity() {
  const body = h('div', { class: 'stack' }, h('p', { class: 'muted' }, 'Chargement…'));
  sheet({ title: 'Messages répondus', body, wide: true });
  try {
    const { activity } = await api.get('/api/activity?limit=100');
    body.replaceChildren(...(activity.length ? activity.map((a) => activityRow(a, openActivity)) : [h('p', { class: 'muted' }, 'Rien pour l’instant.')]));
  } catch (e) { body.replaceChildren(h('p', { class: 'form-error' }, e.message)); }
}

async function openStats(stats) {
  const s = stats || await api.get('/api/stats');
  sheet({
    title: 'Statistiques',
    body: h('div', { class: 'stack' },
      h('div', { class: 'kv' }, h('span', {}, 'Réponses aujourd’hui'), h('strong', {}, String(s.replied_today))),
      h('div', { class: 'kv' }, h('span', {}, 'Tâches en cours / terminées'), h('strong', {}, `${s.tasks_open} / ${s.tasks_done}`)),
      h('div', { class: 'kv' }, h('span', {}, 'Contacts autorisés'), h('strong', {}, `${s.contacts_auto} sur ${s.contacts_total}`)),
      h('div', { class: 'kv' }, h('span', {}, 'Serveur actif depuis'), h('strong', {}, fmtUptime(s.uptime_seconds))),
      h('h3', { class: 'sec' }, 'Modèles IA'),
      ...s.providers.map((p) => h('div', { class: 'kv' },
        h('span', {}, h('i', { class: 'dot ' + (!p.enabled ? 'off' : p.healthy ? 'ok' : 'warn') }), ' ', p.label),
        h('span', { class: 'muted' }, !p.enabled ? 'non configuré' : p.healthy ? 'disponible' : 'en pause')))),
  });
}

export function mountHome(root) {
  let stats = null;
  let activity = [];
  let alive = true;

  const welcomeName = h('span', {}, displayName());
  const tiles = {
    replied: h('strong', { class: 'stat-v' }, '–'),
    system: h('strong', { class: 'stat-v' }, '–'),
    tasks: h('strong', { class: 'stat-v' }, '–'),
    uptime: h('strong', { class: 'stat-v' }, '–'),
  };
  const tile = (ic, key, label) => h('div', { class: 'stat' }, h('span', { class: 'stat-ic' }, icon(ic)), tiles[key], h('span', { class: 'stat-l' }, label));
  const actList = h('div', { class: 'act-list' }, h('p', { class: 'muted pad' }, 'Chargement…'));
  const bellDot = h('i', { class: 'notif-dot', hidden: !state.permMissing });
  const zenLabel = h('span', {});
  const zenBtn = h('button', { class: 'shortcut', type: 'button', 'aria-pressed': String(!!(state.settings && state.settings.zen)), onClick: () => saveSettings({ zen: !state.settings.zen }).catch(() => {}) },
    h('span', { class: 'sc-ic' }, icon('moon')), zenLabel);
  const syncZen = () => { zenBtn.setAttribute('aria-pressed', String(!!state.settings.zen)); zenLabel.textContent = state.settings.zen ? 'Mode Zen : activé' : 'Mode Zen'; };
  syncZen();

  // ---- Mode occupé : Kora prévient les contacts autorisés (en partie, en réunion, au volant…), prend leurs messages et leurs demandes de rendez-vous
  const REASONS = [['game', 'En partie 🎮'], ['meeting', 'En réunion 💼'], ['drive', 'Au volant 🚗'], ['sleep', 'Je dors 😴'], ['prayer', 'En prière 🙏'], ['custom', 'Autre ✏️']];
  const gameBox = h('div', { class: 'grow stack' });
  let reason = 'game';
  try { reason = localStorage.getItem('kora.busy.reason') || 'game'; } catch { /* sans stockage */ }
  if (!REASONS.some(([k]) => k === reason)) reason = 'game';
  let customText = '';
  try { customText = localStorage.getItem('kora.busy.custom') || ''; } catch { /* sans stockage */ }
  const reasonLabel = (k) => (String(k).startsWith('custom:') ? `✏️ ${String(k).slice(7)}` : (REASONS.find(([x]) => x === k) || REASONS[0])[1]);
  const gameActive = () => !!(state.settings.game_until && Date.parse(state.settings.game_until) > Date.now());
  const setGame = (minutes) => {
    if (minutes && reason === 'custom' && !customText.trim()) { toast('Écris ta situation (ex. « en train de manger »)', 'info'); return Promise.resolve(); }
    return saveSettings({ game_minutes: minutes, ...(minutes ? { busy_reason: reason === 'custom' ? `custom:${customText.trim()}` : reason } : {}) })
    .then(() => toast(minutes ? 'Mode occupé activé : Kora répond à ta place aux contacts autorisés' : 'Mode occupé terminé', 'info')).catch(() => {});
  };
  let minutes = 720; // durée choisie quand on allume (720 = jusqu'à l'arrêt, 12 h maximum)
  try { minutes = Number(localStorage.getItem('kora.busy.minutes')) || 720; } catch { /* sans stockage */ }
  const DURATIONS = [['1 h', 60], ['2 h', 120], ['3 h', 180], ['Jusqu’à l’arrêt', 720]];
  function paintGame() {
    const on = gameActive();
    const until = on ? new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(new Date(state.settings.game_until)) : '';
    const cur = on ? (state.settings.busy_reason || 'game') : reason;
    const sw = h('button', { class: 'switch' + (on ? ' on' : ''), type: 'button', role: 'switch', 'aria-checked': String(on), 'aria-label': 'Mode occupé',
      onClick: () => setGame(on ? 0 : minutes) }, h('i', {}));
    const kids = [
      h('h2', { class: 'sec-title' }, icon('bolt'), ' Mode occupé ⏳'),
      h('div', { class: 'set-row' },
        h('div', { class: 'grow' }, h('strong', {}, on ? `${reasonLabel(cur)} · actif jusqu’à ${until}` : 'Désactivé'),
          h('p', { class: 'muted small' }, on
            ? 'Les contacts cochés « Mode occupé » reçoivent « il est occupé, il te rappelle ». Coupe-le quand tu as fini.'
            : 'Allume-le avant ta partie : seuls les contacts cochés « Mode occupé » sont prévenus.')),
        sw)];
    if (!on) {
      kids.push(h('div', { class: 'chips' }, REASONS.map(([k, l]) => h('button', { class: 'chip' + (reason === k ? ' on' : ''), type: 'button', 'aria-pressed': String(reason === k),
        onClick: () => { reason = k; try { localStorage.setItem('kora.busy.reason', k); } catch { /* ignoré */ } paintGame(); } }, l))));
      if (reason === 'custom') {
        kids.push(h('input', { class: 'input', maxlength: '60', value: customText, placeholder: 'Ex. en train de manger, au match, chez le médecin…', 'aria-label': 'Ma situation',
          onInput: (e) => { customText = e.target.value; try { localStorage.setItem('kora.busy.custom', customText); } catch { /* ignoré */ } } }));
      }
      kids.push(h('div', { class: 'chips' }, DURATIONS.map(([l, m]) => h('button', { class: 'chip small' + (minutes === m ? ' on' : ''), type: 'button', 'aria-pressed': String(minutes === m),
        onClick: () => { minutes = m; try { localStorage.setItem('kora.busy.minutes', String(m)); } catch { /* ignoré */ } paintGame(); } }, l))));
    }
    gameBox.replaceChildren(...kids);
  }
  paintGame();

  // ---- Récap : messages laissés par les contacts (tâches 📩 / 🚨 non terminées)
  const leftBox = h('div', { class: 'grow stack' });
  const leftPanel = panel(leftBox);
  leftPanel.hidden = true;
  // le téléphone peut activer le mode occupé tout seul (jeu ouvert) : on relit les réglages
  async function refreshBusy() {
    try { const me = await api.get('/api/me'); if (!alive) return; state.settings = { ...state.settings, game_until: me.settings.game_until, busy_reason: me.settings.busy_reason }; paintGame(); } catch { /* ignoré */ }
  }
  async function loadLeft() {
    try {
      const { tasks } = await api.get('/api/tasks');
      if (!alive) return;
      const left = tasks.filter((t) => !t.done && /^(📩|🚨)/.test(t.title));
      leftPanel.hidden = !left.length;
      leftBox.replaceChildren(
        h('div', { class: 'sec-head' }, h('h2', {}, icon('chat'), ` Messages laissés (${left.length})`),
          h('button', { class: 'link', type: 'button', onClick: () => navigate('tasks') }, 'Voir tout')),
        ...left.slice(0, 3).map((t) => h('p', { class: 'act-text' }, t.title)));
    } catch { /* ignoré */ }
  }

  const shortcut = (ic, label, onClick) => h('button', { class: 'shortcut', type: 'button', onClick }, h('span', { class: 'sc-ic' }, icon(ic)), h('span', {}, label));

  const view = h('section', { class: 'view home' },
    h('header', { class: 'home-head' },
      h('img', { class: 'home-logo', src: 'assets/logo-192.png', alt: '', width: 84, height: 84 }),
      h('div', { class: 'grow' },
        h('h1', {}, 'Kora'),
        h('p', { class: 'tag' }, 'Votre assistant personnel'),
        h('p', { class: 'quote' }, '« Dis-moi ce dont tu as besoin... »')),
      h('div', { class: 'head-actions' },
        h('button', {
          class: 'sq-btn', type: 'button', 'aria-label': 'Notifications et autorisations',
          onClick: async () => {
            if (!native.available) { toast('Les autorisations se gèrent dans l’app Android (Paramètres).', 'info'); navigate('settings'); return; }
            navigate('settings', { sub: 'perms' });
          },
        }, icon('bell'), bellDot),
        h('button', { class: 'sq-btn', type: 'button', 'aria-label': 'Paramètres', onClick: () => navigate('settings') }, icon('gear')))),

    panel(
      h('span', { class: 'accent-bar' }),
      h('div', { class: 'grow' },
        h('h2', { class: 'welcome' }, h('span', { class: 'wave' }, icon('chat')), ' Salut ', welcomeName, ' !'),
        h('p', { class: 'muted' }, 'Je suis Kora, ton assistant IA.'),
        h('p', { class: 'muted' }, 'Prêt à t’aider aujourd’hui ?'))),

    h('div', { class: 'stats' },
      tile('chat', 'replied', 'Messages répondus'),
      tile('bolt', 'system', 'Système actif'),
      tile('check', 'tasks', 'Tâches en cours'),
      tile('hist', 'uptime', 'Temps actif')),

    panel(gameBox),

    leftPanel,

    panel(h('div', { class: 'grow' },
      h('div', { class: 'sec-head' },
        h('h2', {}, icon('chat'), ' Messages répondus'),
        h('button', { class: 'link', type: 'button', onClick: openAllActivity }, 'Voir tout')),
      actList)),

    panel(h('div', { class: 'grow' },
      h('h2', { class: 'sec-title' }, icon('bolt'), ' Raccourcis'),
      h('div', { class: 'shortcuts' },
        shortcut('chat', 'Nouveau Chat', () => navigate('chat', { fresh: true })),
        shortcut('users', 'Gérer mes Contacts', () => navigate('contacts')),
        shortcut('task', 'Créer une Tâche', () => navigate('tasks', { focusInput: true })),
        shortcut('gear', 'Paramètres', () => navigate('settings')),
        shortcut('bars', 'Statistiques', () => openStats(stats).catch((e) => toast(e.message, 'error'))),
        zenBtn))));

  root.replaceChildren(view);

  function paint() {
    if (!stats) return;
    tiles.replied.textContent = String(stats.replied_today);
    tiles.system.textContent = `${stats.system_percent}%`;
    tiles.tasks.textContent = String(stats.tasks_open);
    tiles.uptime.textContent = fmtUptime(stats.uptime_seconds);
  }

  async function load() {
    try {
      const [s, a] = await Promise.all([api.get('/api/stats'), api.get('/api/activity?limit=3')]);
      if (!alive) return;
      stats = s; activity = a.activity;
      paint();
      actList.replaceChildren(...(activity.length
        ? activity.map((x) => activityRow(x, openActivity))
        : [h('div', { class: 'empty-mini' },
          h('p', {}, 'Aucune réponse automatique pour l’instant.'),
          h('p', { class: 'muted small' }, state.settings.auto_reply
            ? 'Kora répondra aux contacts que tu as autorisés.'
            : 'Active la réponse automatique dans Paramètres, puis autorise des contacts.'))]));
    } catch (e) {
      if (alive) actList.replaceChildren(h('p', { class: 'form-error pad' }, e.message));
    }
  }
  load();
  loadLeft();
  refreshBusy();
  refreshPermissions().then(() => { if (alive) bellDot.hidden = !state.permMissing; });
  const unsub = subscribe((type) => {
    if (type === 'settings') { syncZen(); paintGame(); }
    if (type === 'permissions') bellDot.hidden = !state.permMissing;
  });
  const timer = setInterval(() => { load(); loadLeft(); refreshBusy(); }, 60000);
  return () => { alive = false; clearInterval(timer); unsub(); };
}
