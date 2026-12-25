import * as api from '../api.js';
import { native } from '../native.js';
import { h, icon, sheet, toast, confirmDialog, initial, appBadge } from '../ui.js';
import { state, syncNative } from '../state.js';

const APPS = ['WhatsApp', 'Messenger', 'SMS', 'Kalchat', 'Telegram', 'Autre'];
// Modes de réponse par contact (mêmes clés que CONTACT_MODES côté serveur).
const MODES = [
  ['default', 'Par défaut'], ['friend', 'Ami(e)'], ['family', 'Famille'],
  ['pro', 'Professionnel'], ['brief', 'Très bref'], ['ack', 'Accusé de réception'],
];
// Un contact = un style de base + (en option) la « roue libre », stockés ensemble : « friend,roast ».
const ADDON_KEYS = ['roast', 'libre', 'zero', 'rdvask', 'rdvauto', 'game'];
const splitMode = (m) => { const p = String(m || 'default').split(','); return { base: p.find((x) => !ADDON_KEYS.includes(x)) || 'default', roast: p.includes('roast'), libre: p.includes('libre'), zero: p.includes('zero'), game: p.includes('game'), rdv: p.includes('rdvauto') ? 'rdvauto' : p.includes('rdvask') ? 'rdvask' : '' }; };
const joinMode = (base, roast, libre, zero, rdv, game) => { const o = []; if (base && base !== 'default') o.push(base); if (game) o.push('game'); if (libre) o.push('libre'); if (zero) o.push('zero'); if (rdv) o.push(rdv); if (roast) o.push('roast'); return o.length ? o.join(',') : 'default'; };
const modeLabels = (m) => { const { base, roast, libre, zero, rdv, game } = splitMode(m); return [game ? 'Mode occupé ⏳' : null, base !== 'default' ? (MODES.find(([k]) => k === base) || MODES[0])[1] : null, libre ? 'Mode libre 🔓' : null, zero ? 'Sans filtre 🔥' : null, rdv === 'rdvauto' ? 'RDV auto 📅' : rdv === 'rdvask' ? 'RDV à valider 📅' : null, roast ? 'Chambreur 😈' : null].filter(Boolean); };

export function mountContacts(root) {
  let contacts = [];
  let query = '';
  let appFilter = 'Toutes';
  let alive = true;

  const sub = h('p', { class: 'vs' });
  const list = h('div', { class: 'list' });
  const filters = h('div', { class: 'chips' });
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Rechercher un contact…', 'aria-label': 'Rechercher', onInput: (e) => { query = e.target.value.toLowerCase(); paint(); } });

  function paint() {
    const n = contacts.filter((c) => c.auto_reply).length;
    sub.textContent = contacts.length ? `${n} sur ${contacts.length} autorisés à la réponse auto` : 'Aucun contact pour l’instant';
    search.hidden = contacts.length < 8;
    const present = ['Toutes', 'Activés', ...APPS.filter((a) => contacts.some((c) => c.app === a))];
    if (!present.includes(appFilter)) appFilter = 'Toutes';
    filters.hidden = !contacts.length;
    filters.replaceChildren(...present.map((a) => h('button', { class: 'chip' + (appFilter === a ? ' on' : ''), type: 'button', 'aria-pressed': String(appFilter === a),
      onClick: () => { appFilter = a; paint(); } }, a === 'Activés' ? `Activés (${n})` : a)));
    const shown = contacts.filter((c) => (appFilter === 'Toutes' || (appFilter === 'Activés' ? c.auto_reply : c.app === appFilter))
      && (!query || c.name.toLowerCase().includes(query) || (c.phone || '').includes(query)));
    if (!shown.length) {
      list.replaceChildren(h('div', { class: 'empty' },
        icon('users', 'big'),
        h('p', {}, contacts.length ? 'Aucun résultat.' : 'Ajoute les personnes à qui Kora peut répondre à ta place.'),
        h('p', { class: 'muted small' }, 'Kora ne répond jamais à un contact que tu n’as pas autorisé.')));
      return;
    }
    list.replaceChildren(...shown.map(row));
  }

  function row(c) {
    const toggle = async () => {
      const next = !c.auto_reply;
      c.auto_reply = next; paint();
      try { await api.patch(`/api/contacts/${c.id}`, { auto_reply: next }); syncNative(); } catch (e) { c.auto_reply = !next; paint(); toast(e.message, 'error'); }
    };
    return h('div', { class: 'glow' }, h('div', { class: 'panel' }, h('div', { class: 'panel-in contact' },
      h('div', { class: 'avatar' }, initial(c.name)),
      h('button', { class: 'grow row-btn', type: 'button', onClick: () => editSheet(c), 'aria-label': `Modifier ${c.name}` },
        h('span', { class: 'row-title' }, c.name),
        h('span', { class: 'row-sub' }, appBadge(c.app), ' ', h('span', { class: 'tagpill' }, c.app), ' ',
          modeLabels(c.mode).map((l) => [h('span', { class: 'tagpill' }, l), ' ']),
          c.auto_reply ? 'Réponse auto activée' : 'Réponse auto coupée')),
      h('button', { class: 'switch' + (c.auto_reply ? ' on' : ''), type: 'button', role: 'switch', 'aria-checked': String(c.auto_reply), 'aria-label': `Réponse automatique pour ${c.name}`, onClick: toggle }, h('i', {})))));
  }

  function form(c) {
    const name = h('input', { class: 'input', value: c ? c.name : '', placeholder: 'Nom (tel qu’il apparaît dans la notification)', required: true, maxlength: '80' });
    const app = h('select', { class: 'input', 'aria-label': 'Application' }, APPS.map((a) => h('option', { value: a, selected: c ? c.app === a : a === 'WhatsApp' }, a)));
    const phone = h('input', { class: 'input', value: c && c.phone ? c.phone : '', placeholder: 'Téléphone (optionnel)', inputmode: 'tel', maxlength: '30' });
    const cur = splitMode(c && c.mode);
    const base = h('select', { class: 'input', 'aria-label': 'Mode de réponse' }, MODES.map(([k, l]) => h('option', { value: k, selected: cur.base === k }, l)));
    const roast = h('input', { type: 'checkbox', checked: cur.roast });
    const libre = h('input', { type: 'checkbox', checked: cur.libre });
    const zero = h('input', { type: 'checkbox', checked: cur.zero });
    const game = h('input', { type: 'checkbox', checked: cur.game });
    const rdv = h('select', { class: 'input', 'aria-label': 'Rendez-vous' },
      [['', 'Désactivé'], ['rdvask', 'Proposer, je valide'], ['rdvauto', 'Fixer automatiquement']].map(([k, l]) => h('option', { value: k, selected: cur.rdv === k }, l)));
    const mode = { get value() { return joinMode(base.value, roast.checked, libre.checked, zero.checked, rdv.value, game.checked); } };
    const note = h('input', { class: 'input', value: c && c.note ? c.note : '', placeholder: 'Consigne (ex. « C’est mon frère, tutoie-le »)', maxlength: '200' });
    const modeHint = h('p', { class: 'muted small' });
    const paintHint = () => { modeHint.textContent = zero.checked ? 'Mode zéro restriction : Kora pense et parle librement, avec ses propres avis, sans filtre ni morale. À réserver aux contacts qui l’ont demandé.' : libre.checked && !roast.checked ? 'Kora parle librement comme toi avec ce proche : décontractée, sarcastique, argot et emojis, elle répond même aux petits messages. Elle se tait seulement en cas de vraie urgence ou de détresse.' : roast.checked ? 'Kora répond calmement aux vannes de ce pote en lui renvoyant la pareille, et lui lance parfois une petite pique en premier. Pour un simple bonjour, elle répond normalement. Jamais de physique, famille, santé ou sujets sensibles.' : ''; modeHint.hidden = !modeHint.textContent; };
    roast.addEventListener('change', paintHint); libre.addEventListener('change', paintHint); zero.addEventListener('change', paintHint); paintHint();
    const roastRow = h('div', { class: 'stack' },
      h('label', { class: 'field' }, h('span', {}, game, ' Mode occupé ⏳ (prévient « je suis en partie / en réunion… » quand j’active le mode occupé)')),
      h('label', { class: 'field' }, h('span', {}, libre, ' Mode libre 🔓 (parle comme un pote, répond à tout, même « hmm »)')),
      h('label', { class: 'field' }, h('span', {}, zero, ' Sans filtre 🔥 (franc, cru, avis tranchés, sans langue de bois)')),
      h('label', { class: 'field' }, h('span', {}, roast, ' Chambreur 😈 (renvoie les vannes, parfois en premier)')));
    return { name, app, phone, mode, base, roastRow, rdv, note, modeHint };
  }

  function editSheet(c) {
    const f = form(c);
    const s = sheet({
      title: 'Modifier le contact',
      body: h('form', {
        class: 'stack', onSubmit: async (e) => {
          e.preventDefault();
          try {
            const updated = await api.patch(`/api/contacts/${c.id}`, { name: f.name.value, app: f.app.value, phone: f.phone.value, mode: f.mode.value, note: f.note.value });
            Object.assign(c, updated); paint(); s.close(); syncNative();
          } catch (ex) { toast(ex.message, 'error'); }
        },
      },
      h('label', { class: 'field' }, 'Nom', f.name),
      h('label', { class: 'field' }, 'Application', f.app),
      h('label', { class: 'field' }, 'Téléphone', f.phone),
      h('label', { class: 'field' }, 'Mode de réponse', f.base),
      f.roastRow,
      f.modeHint,
      h('label', { class: 'field' }, 'Rendez-vous (Kora peut en fixer pour moi)', f.rdv),
      h('label', { class: 'field' }, 'Consigne pour ce contact (facultatif)', f.note),
      h('p', { class: 'muted small' }, 'Le nom doit correspondre à celui affiché dans la notification de l’application.'),
      h('div', { class: 'row-actions' },
        h('button', {
          class: 'btn ghost danger-text', type: 'button', onClick: async () => {
            if (!await confirmDialog(`Supprimer ${c.name} ?`, { ok: 'Supprimer', danger: true })) return;
            try { await api.del(`/api/contacts/${c.id}`); contacts = contacts.filter((x) => x.id !== c.id); paint(); s.close(); syncNative(); } catch (ex) { toast(ex.message, 'error'); }
          },
        }, icon('trash'), ' Supprimer'),
        h('button', { class: 'btn primary', type: 'submit' }, 'Enregistrer'))),
    });
  }

  function addSheet() {
    const f = form(null);
    const s = sheet({
      title: 'Ajouter un contact',
      body: h('form', {
        class: 'stack', onSubmit: async (e) => {
          e.preventDefault();
          try {
            const c = await api.post('/api/contacts', { name: f.name.value, app: f.app.value, phone: f.phone.value, mode: f.mode.value, note: f.note.value });
            contacts.push(c); paint(); s.close();
          } catch (ex) { toast(ex.message, 'error'); }
        },
      },
      h('label', { class: 'field' }, 'Nom', f.name),
      h('label', { class: 'field' }, 'Application', f.app),
      h('label', { class: 'field' }, 'Téléphone', f.phone),
      h('label', { class: 'field' }, 'Mode de réponse', f.base),
      f.roastRow,
      f.modeHint,
      h('label', { class: 'field' }, 'Rendez-vous (Kora peut en fixer pour moi)', f.rdv),
      h('label', { class: 'field' }, 'Consigne pour ce contact (facultatif)', f.note),
      h('button', { class: 'btn primary block', type: 'submit' }, 'Ajouter')),
    });
  }

  async function importFromPhone() {
    try {
      if (native.available) {
        const st = await native.status();
        if (st && !st.contacts) { await native.requestContacts(); }
      }
      const picked = await native.pickContacts();
      if (picked === null) { toast('L’import n’est pas disponible ici. Ajoute les contacts à la main ou utilise l’app Android.', 'info'); return; }
      if (!picked.length) { toast('Aucun contact lu. Vérifie l’autorisation « Contacts » dans les Paramètres.', 'info'); return; }
      const apps = await chooseApps(picked.length);
      if (!apps || !apps.length) return;
      const r = await api.post('/api/contacts/bulk', { apps, contacts: picked.slice(0, 500) });
      toast(r.added ? `${r.added} contact(s) ajouté(s). Active ensuite ceux à qui Kora peut répondre.` : 'Tous ces contacts sont déjà dans la liste.', 'ok');
      await load();
    } catch (e) { toast(e.message || 'Import impossible', 'error'); }
  }

  // Choix d'une ou plusieurs applications (un contact est créé par application choisie)
  function chooseApps(count) {
    return new Promise((resolve) => {
      let done = false;
      const chosen = new Set(['WhatsApp']);
      const finish = (v) => { if (!done) { done = true; resolve(v); s.close(); } };
      const chipRow = h('div', { class: 'chips' });
      const paintChips = () => chipRow.replaceChildren(...APPS.slice(0, 5).map((a) => h('button', { class: 'chip' + (chosen.has(a) ? ' on' : ''), type: 'button', 'aria-pressed': String(chosen.has(a)),
        onClick: () => { if (chosen.has(a)) chosen.delete(a); else chosen.add(a); paintChips(); } }, a)));
      paintChips();
      const s = sheet({
        title: 'Importer pour quelles applications ?',
        onClose: () => { if (!done) { done = true; resolve(null); } },
        body: h('div', { class: 'stack' },
          h('p', { class: 'muted small' }, `${count} contact(s) trouvé(s) dans le téléphone. Ils sont ajoutés sans réponse automatique : tu actives ensuite un par un ceux que tu veux.`),
          chipRow,
          h('button', { class: 'btn primary block', type: 'button', onClick: () => finish([...chosen]) }, 'Importer')),
      });
    });
  }

  async function disableAll() {
    const n = contacts.filter((c) => c.auto_reply).length;
    if (!n) { toast('Aucune réponse automatique n’est activée.', 'info'); return; }
    if (!await confirmDialog(`Couper la réponse automatique pour ${n} contact(s) ?`, { ok: 'Tout couper', danger: true })) return;
    try {
      await api.post('/api/contacts/disable-all', {});
      contacts.forEach((c) => { c.auto_reply = false; });
      paint(); syncNative();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function load() {
    try { contacts = (await api.get('/api/contacts')).contacts; } catch (e) { toast(e.message, 'error'); }
    if (alive) paint();
  }

  root.replaceChildren(h('section', { class: 'view' },
    h('h1', { class: 'vh' }, 'Contacts'), sub, filters, search, list,
    h('div', { class: 'row-actions sticky' },
      h('button', { class: 'btn ghost', type: 'button', onClick: importFromPhone }, icon('phone'), ' Importer du téléphone'),
      h('button', { class: 'btn ghost danger-text', type: 'button', onClick: disableAll }, 'Tout couper'),
      h('button', { class: 'btn primary', type: 'button', onClick: addSheet }, icon('plus'), ' Ajouter'))));
  paint();
  load();
  return () => { alive = false; };
}
