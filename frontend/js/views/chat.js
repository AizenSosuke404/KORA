import * as api from '../api.js';
import { renderMarkdown } from '../md.js';
import { voice, tts } from '../native.js';
import { h, icon, sheet, toast, confirmDialog, promptDialog, copyText, dayGroup } from '../ui.js';
import { state, displayName, saveSettings } from '../state.js';

// L'état de la conversation survit aux changements d'onglet (la vue est reconstruite à chaque affichage).
const chat = { convId: null, title: '', messages: [], streaming: false, abort: null, attachments: [], draft: '', convs: null };
let ui = null; // références DOM quand la vue est affichée, sinon null
let stick = true; // coller en bas pendant le streaming

const COMMANDS = [
  { cmd: '/règle', hint: 'Ajouter une règle que Kora doit respecter' },
  { cmd: '/ton', hint: 'Changer le ton de Kora' },
  { cmd: '/mémoire', hint: 'Retenir une information' },
  { cmd: '/tâche', hint: 'Ajouter une tâche' },
  { cmd: '/blague', hint: 'Une petite blague' },
  { cmd: '/nouveau', hint: 'Nouvelle conversation' },
  { cmd: '/aide', hint: 'Voir les commandes' },
];
const SUGGESTIONS = [
  'Aide-moi à planifier ma journée',
  'Explique-moi un concept simplement',
  'Rédige un message poli pour décliner une invitation',
  'Donne-moi des idées pour mon projet',
];
const PROVIDER_LABEL = { groq: 'Groq', gemini: 'Gemini', openrouter: 'OpenRouter', llm7: 'LLM7', kora: 'Kora' };
const strip = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const isCoarse = () => matchMedia('(pointer: coarse)').matches;

// ------------------------------------------------------------------ rendu des messages
function actionBtn(name, label, onClick, extra = '') {
  return h('button', { class: 'act-btn ' + extra, type: 'button', 'aria-label': label, title: label, onClick }, icon(name));
}

function attChip(a) {
  const chip = h('button', { class: 'att', type: 'button', title: a.name, onClick: async () => {
    try { window.open(await api.fileUrl(a.key), '_blank', 'noopener'); } catch (e) { toast(e.message, 'error'); }
  } }, icon(a.type && a.type.startsWith('image/') ? 'image' : 'file'), h('span', {}, a.name));
  return chip;
}

function paintBot(m) {
  if (!m._body) return;
  if (m.error && !m.content) {
    m._body.replaceChildren(h('div', { class: 'msg-error' }, icon('close'), h('span', {}, m.error),
      h('button', { class: 'btn small', type: 'button', onClick: () => retry() }, 'Réessayer')));
    return;
  }
  if (m.pending && !m.content) {
    m._body.innerHTML = '<span class="typing" aria-label="Kora réfléchit"><i></i><i></i><i></i></span>';
    return;
  }
  m._body.innerHTML = renderMarkdown(m.content) + (m.pending ? '<span class="cursor"></span>' : '');
  if (m.error) m._body.append(h('div', { class: 'msg-error inline' }, m.error));
}

let paintQueued = new Set();
function schedulePaint(m) {
  if (paintQueued.has(m)) return;
  paintQueued.add(m);
  requestAnimationFrame(() => { paintQueued.delete(m); paintBot(m); if (ui && stick) ui.thread.scrollTop = ui.thread.scrollHeight; });
}

function msgEl(m, isLast) {
  if (m.role === 'user') {
    return h('article', { class: 'msg user' },
      m.attachments && m.attachments.length ? h('div', { class: 'atts' }, m.attachments.map(attChip)) : null,
      m.content ? h('div', { class: 'bubble' }, m.content) : null,
      h('div', { class: 'msg-actions' }, actionBtn('copy', 'Copier', async () => { toast((await copyText(m.content)) ? 'Copié' : 'Copie impossible'); })));
  }
  m._body = h('div', { class: 'md' });
  const actions = h('div', { class: 'msg-actions' });
  if (!m.pending && m.content) {
    actions.append(...[
      actionBtn('copy', 'Copier', async () => { toast((await copyText(m.content)) ? 'Copié' : 'Copie impossible'); }),
      tts.supported ? actionBtn('speaker', 'Lire à voix haute', () => { if (tts.speaking) tts.stop(); else tts.speak(m.content); }) : null,
      isLast && !chat.streaming ? actionBtn('refresh', 'Régénérer', () => send('', { regenerate: true })) : null,
      m.model ? h('span', { class: 'via' }, PROVIDER_LABEL[m.model] || m.model) : null].filter(Boolean)); // append(null) écrirait « null »
  }
  const el = h('article', { class: 'msg bot' },
    h('img', { class: 'avatar-bot', src: 'assets/logo-96.png', alt: '', width: 28, height: 28 }),
    h('div', { class: 'bot-main' }, m._body, actions));
  m._el = el;
  paintBot(m);
  return el;
}

function emptyState() {
  return h('div', { class: 'chat-empty' },
    h('img', { class: 'orb', src: 'assets/logo-512.png', alt: '', width: 112, height: 112 }),
    h('h2', {}, `Comment puis-je t’aider, ${displayName()} ?`),
    h('div', { class: 'suggest' }, SUGGESTIONS.map((s) => h('button', { class: 'chip', type: 'button', onClick: () => send(s) }, s))),
    h('p', { class: 'muted small' }, 'Astuce : tape ', h('code', {}, '/'), ' pour voir les commandes (/règle, /ton, /mémoire…).'));
}

function renderThread() {
  if (!ui) return;
  if (!chat.messages.length) { ui.thread.replaceChildren(emptyState()); return; }
  const last = chat.messages.length - 1;
  ui.thread.replaceChildren(h('div', { class: 'thread-in' }, chat.messages.map((m, i) => msgEl(m, i === last))));
}

function setTitle() { if (ui) ui.title.textContent = chat.title || 'Kora'; }

function setComposerState() {
  if (!ui) return;
  const idleEmpty = !ui.input.value.trim() && !chat.attachments.length;
  ui.send.replaceChildren(icon(chat.streaming ? 'stop' : 'send'));
  ui.send.setAttribute('aria-label', chat.streaming ? 'Arrêter' : 'Envoyer');
  ui.send.classList.toggle('stop', chat.streaming);
  ui.send.disabled = !chat.streaming && idleEmpty;
  ui.send.type = chat.streaming ? 'button' : 'submit';
  ui.model.textContent = state.settings.model || 'Auto';
}

// ------------------------------------------------------------------ envoi
function retry() { if (!chat.streaming) send('', { regenerate: true }); }

async function send(text, opts = {}) {
  if (chat.streaming) return;
  const regenerate = !!opts.regenerate;
  text = (text || '').trim();
  const atts = regenerate ? [] : chat.attachments.filter((a) => a.key).map(({ key, name, type, size }) => ({ key, name, type, size }));
  if (!regenerate) {
    if (chat.attachments.some((a) => a.uploading)) { toast('Envoi du fichier en cours, patiente un instant…'); return; }
    if (!text && !atts.length) return;
    if (/^\/nouveau\s*$/i.test(text)) { if (ui) ui.input.value = ''; newChat(); return; }
    chat.messages.push({ role: 'user', content: text, attachments: atts });
    chat.attachments = [];
    if (ui) { ui.input.value = ''; autosize(); paintAtts(); hideSlash(); }
  } else {
    if (!chat.convId) return;
    while (chat.messages.length && chat.messages[chat.messages.length - 1].role === 'assistant') chat.messages.pop();
  }
  const bot = { role: 'assistant', content: '', pending: true };
  chat.messages.push(bot);
  chat.streaming = true;
  chat.abort = new AbortController();
  stick = true;
  renderThread(); setComposerState();
  if (ui) ui.thread.scrollTop = ui.thread.scrollHeight;
  try {
    await api.chatStream({
      message: regenerate ? undefined : text,
      conversation_id: chat.convId || undefined,
      model: state.settings.model,
      attachments: atts,
      regenerate,
    }, {
      meta: (d) => { chat.convId = d.conversation_id; },
      token: (d) => { bot.content += d.t; schedulePaint(bot); },
      done: (d) => { bot.id = d.message_id; bot.model = d.provider; },
      title: (d) => { chat.title = d.title; chat.convs = null; setTitle(); },
      error: (d) => { bot.error = d.message; },
    }, chat.abort.signal);
  } catch (e) {
    if (e.name !== 'AbortError') bot.error = e.message || 'Erreur inattendue';
  }
  bot.pending = false; chat.streaming = false; chat.abort = null;
  if (!bot.content && !bot.error) chat.messages.pop();
  renderThread(); setComposerState();
  if (ui && stick) ui.thread.scrollTop = ui.thread.scrollHeight;
}

function stop() { if (chat.abort) chat.abort.abort(); }

function newChat() {
  stop();
  chat.convId = null; chat.title = ''; chat.messages = []; chat.attachments = [];
  renderThread(); setTitle(); paintAtts(); setComposerState();
  if (ui) ui.input.focus();
}

// ------------------------------------------------------------------ pièces jointes
function paintAtts() {
  if (!ui) return;
  ui.atts.hidden = !chat.attachments.length;
  ui.atts.replaceChildren(...chat.attachments.map((a) => h('div', { class: 'att-pending' + (a.uploading ? ' up' : '') },
    a.preview ? h('img', { src: a.preview, alt: '' }) : icon('file'),
    h('span', {}, a.name, a.uploading ? ` ${Math.round((a.progress || 0) * 100)}%` : ''),
    h('button', { type: 'button', class: 'icon-btn tiny', 'aria-label': `Retirer ${a.name}`, onClick: () => { chat.attachments = chat.attachments.filter((x) => x !== a); paintAtts(); setComposerState(); } }, icon('close')))));
  setComposerState();
}

function addFiles(files) {
  for (const f of files) {
    if (chat.attachments.length >= 5) { toast('5 fichiers maximum par message'); break; }
    if (f.size > 15 * 1024 * 1024) { toast(`${f.name} dépasse 15 Mo`, 'error'); continue; }
    const a = { name: f.name, type: f.type, size: f.size, uploading: true, progress: 0, preview: f.type.startsWith('image/') ? URL.createObjectURL(f) : null };
    chat.attachments.push(a);
    paintAtts();
    api.uploadFile(f, (p) => { a.progress = p; paintAtts(); })
      .then((r) => { Object.assign(a, r, { uploading: false }); paintAtts(); })
      .catch((e) => { chat.attachments = chat.attachments.filter((x) => x !== a); paintAtts(); toast(e.message, 'error'); });
  }
}

// ------------------------------------------------------------------ saisie
function autosize() {
  if (!ui) return;
  ui.input.style.height = 'auto';
  ui.input.style.height = Math.min(ui.input.scrollHeight, 168) + 'px';
}

function hideSlash() { if (ui) ui.slash.hidden = true; }

function updateSlash() {
  const v = ui.input.value;
  if (!/^\/[^\s]*$/.test(v)) { hideSlash(); return; }
  const q = strip(v);
  const items = COMMANDS.filter((c) => strip(c.cmd).startsWith(q));
  if (!items.length || (items.length === 1 && strip(items[0].cmd) === q)) { hideSlash(); return; }
  ui.slash.replaceChildren(...items.map((c) => h('button', { class: 'slash-item', type: 'button', onClick: () => {
    ui.input.value = c.cmd + ' '; hideSlash(); ui.input.focus(); autosize(); setComposerState();
  } }, h('strong', {}, c.cmd), h('span', { class: 'muted' }, c.hint))));
  ui.slash.hidden = false;
}

let rec = null;
async function toggleMic() {
  if (rec) { rec.stop(); return; }
  if (!voice.supported) { toast('La dictée vocale n’est pas disponible sur ce navigateur.', 'info'); return; }
  const base = ui.input.value ? ui.input.value.trimEnd() + ' ' : '';
  ui.mic.classList.add('rec'); ui.mic.setAttribute('aria-pressed', 'true');
  try {
    rec = voice.listen({ onPartial: (t) => { if (ui) { ui.input.value = base + t; autosize(); } } });
    const text = await rec.result;
    if (ui && text) ui.input.value = base + text;
  } catch (e) {
    toast(e.message || 'Dictée impossible', 'error');
  } finally {
    rec = null;
    if (ui) { ui.mic.classList.remove('rec'); ui.mic.setAttribute('aria-pressed', 'false'); autosize(); setComposerState(); ui.input.focus(); }
  }
}

// ------------------------------------------------------------------ historique (tiroir)
function openDrawer() {
  ui.drawer.classList.add('open'); ui.backdrop.hidden = false;
  ui.drawer.removeAttribute('inert');
  loadConvs();
}
function closeDrawer() {
  if (!ui) return;
  ui.drawer.classList.remove('open'); ui.backdrop.hidden = true;
  ui.drawer.setAttribute('inert', '');
}

async function loadConvs(force) {
  if (!chat.convs || force) {
    try { chat.convs = (await api.get('/api/conversations')).conversations; } catch (e) { toast(e.message, 'error'); chat.convs = chat.convs || []; }
  }
  paintConvs();
}

function paintConvs() {
  if (!ui) return;
  const q = strip(ui.search.value || '');
  const items = (chat.convs || []).filter((c) => !q || strip(c.title).includes(q));
  if (!items.length) { ui.convList.replaceChildren(h('p', { class: 'muted pad' }, chat.convs && chat.convs.length ? 'Aucun résultat.' : 'Aucune conversation pour l’instant.')); return; }
  const nodes = [];
  let group = '';
  for (const c of items) {
    const g = dayGroup(c.updated_at);
    if (g !== group) { group = g; nodes.push(h('h3', { class: 'conv-group' }, g)); }
    nodes.push(h('div', { class: 'conv' + (c.id === chat.convId ? ' on' : '') },
      h('button', { class: 'conv-main', type: 'button', onClick: () => openConv(c.id) }, c.title),
      h('button', { class: 'icon-btn tiny', type: 'button', 'aria-label': `Renommer ${c.title}`, onClick: async () => {
        const t = await promptDialog('Renommer la conversation', c.title);
        if (!t) return;
        try { await api.patch(`/api/conversations/${c.id}`, { title: t }); c.title = t; if (c.id === chat.convId) { chat.title = t; setTitle(); } paintConvs(); } catch (e) { toast(e.message, 'error'); }
      } }, icon('edit')),
      h('button', { class: 'icon-btn tiny', type: 'button', 'aria-label': `Supprimer ${c.title}`, onClick: async () => {
        if (!await confirmDialog(`Supprimer « ${c.title} » ?`, { ok: 'Supprimer', danger: true })) return;
        try {
          await api.del(`/api/conversations/${c.id}`);
          chat.convs = chat.convs.filter((x) => x.id !== c.id);
          if (c.id === chat.convId) newChat();
          paintConvs();
        } catch (e) { toast(e.message, 'error'); }
      } }, icon('trash'))));
  }
  ui.convList.replaceChildren(...nodes);
}

async function openConv(id) {
  stop();
  closeDrawer();
  try {
    const r = await api.get(`/api/conversations/${id}/messages`);
    chat.convId = id; chat.title = r.conversation.title; chat.attachments = [];
    chat.messages = r.messages.map((m) => ({ id: m.id, role: m.role, content: m.content, model: m.model, attachments: m.attachments || [] }));
    renderThread(); setTitle(); paintAtts();
    stick = true;
    if (ui) ui.thread.scrollTop = ui.thread.scrollHeight;
  } catch (e) { toast(e.message, 'error'); }
}

// ------------------------------------------------------------------ choix du modèle
function openModelSheet() {
  const providers = state.config.providers || [];
  const opts = [{ id: 'Auto', label: 'Auto', hint: 'Kora choisit le meilleur modèle selon ta demande et bascule en cas de panne' },
    ...providers.map((p) => ({ id: p.label, label: p.label, hint: 'Toujours ce fournisseur en premier' }))];
  const s = sheet({
    title: 'Modèle IA',
    body: h('div', { class: 'stack' }, opts.map((o) => h('button', {
      class: 'option' + (state.settings.model === o.id ? ' on' : ''), type: 'button', onClick: async () => {
        s.close();
        try { await saveSettings({ model: o.id }); setComposerState(); } catch { /* toast déjà affiché */ }
      },
    }, h('strong', {}, o.label), h('span', { class: 'muted small' }, o.hint)))),
  });
}

// ------------------------------------------------------------------ montage
export function mountChat(root, params = {}) {
  if (params.fresh) newChat();
  stick = true;

  const input = h('textarea', { class: 'composer-input', rows: '1', placeholder: 'Écris à Kora…', 'aria-label': 'Message pour Kora', enterkeyhint: 'send', maxlength: '20000' });
  input.value = chat.draft || '';
  const send_ = h('button', { class: 'send-btn', type: 'submit', 'aria-label': 'Envoyer' }, icon('send'));
  const mic = h('button', { class: 'tool-btn', type: 'button', 'aria-label': 'Dictée vocale', 'aria-pressed': 'false', onClick: toggleMic }, icon('mic'));
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true, accept: 'image/*,.pdf,.txt,.md,.csv,.json,.doc,.docx', onChange: (e) => { addFiles([...e.target.files]); e.target.value = ''; } });
  const attach = state.config.features && state.config.features.files
    ? h('button', { class: 'tool-btn', type: 'button', 'aria-label': 'Joindre un fichier', onClick: () => fileInput.click() }, icon('attach'))
    : null;
  const model = h('button', { class: 'chip small', type: 'button', 'aria-label': 'Choisir le modèle IA', onClick: openModelSheet });
  const slash = h('div', { class: 'slash', hidden: true, role: 'listbox' });
  const atts = h('div', { class: 'atts-row', hidden: true });
  const title = h('span', { class: 'chat-title-text' });
  const toBottom = h('button', { class: 'to-bottom', type: 'button', hidden: true, 'aria-label': 'Aller en bas', onClick: () => { stick = true; ui.thread.scrollTo({ top: ui.thread.scrollHeight, behavior: 'smooth' }); } }, icon('down'));
  const thread = h('div', { class: 'thread', role: 'log', 'aria-live': 'polite', tabindex: '0' });
  const backdrop = h('div', { class: 'drawer-backdrop', hidden: true, onClick: closeDrawer });
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Rechercher…', 'aria-label': 'Rechercher une conversation', onInput: paintConvs });
  const convList = h('div', { class: 'conv-list' });
  const drawer = h('aside', { class: 'drawer', 'aria-label': 'Historique des conversations', inert: true },
    h('div', { class: 'drawer-head' },
      h('button', { class: 'btn primary block', type: 'button', onClick: () => { closeDrawer(); newChat(); } }, icon('plus'), ' Nouvelle conversation'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Fermer l’historique', onClick: closeDrawer }, icon('close'))),
    search, convList);

  const form = h('form', { class: 'composer', onSubmit: (e) => { e.preventDefault(); if (chat.streaming) { stop(); return; } send(input.value); } },
    slash, atts,
    h('div', { class: 'composer-box' },
      input,
      h('div', { class: 'composer-bar' }, attach, mic, h('span', { class: 'grow' }), model, send_)),
    h('p', { class: 'composer-note' }, 'Kora peut se tromper. Vérifie les informations importantes.'),
    fileInput);
  send_.addEventListener('click', (e) => { if (chat.streaming) { e.preventDefault(); stop(); } });

  const view = h('section', { class: 'view chat-view' },
    h('header', { class: 'chat-top' },
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Historique', onClick: openDrawer }, icon('menu')),
      h('h1', { class: 'chat-title' }, title),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Nouvelle conversation', onClick: newChat }, icon('edit'))),
    thread, toBottom, form, backdrop, drawer);

  root.replaceChildren(view);
  ui = { thread, input, send: send_, mic, model, slash, atts, title, toBottom, drawer, backdrop, search, convList };

  input.addEventListener('input', () => { autosize(); updateSlash(); setComposerState(); chat.draft = input.value; });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isCoarse()) { e.preventDefault(); form.requestSubmit(); }
    if (e.key === 'Escape') hideSlash();
  });
  // On ne décroche du bas que si l'utilisateur remonte lui-même. Quand la réponse grandit d'un coup (tableau, long
  // paragraphe), la distance au bas dépasse 90 px sans que l'utilisateur ait bougé : il ne faut pas lâcher le suivi.
  let lastTop = thread.scrollTop;
  thread.addEventListener('scroll', () => {
    const top = thread.scrollTop;
    const dist = thread.scrollHeight - top - thread.clientHeight;
    if (top < lastTop - 2) stick = dist < 90;        // il remonte : on décroche (sauf s'il est encore tout en bas)
    else if (dist < 90) stick = true;                // il est revenu en bas : on recolle
    lastTop = top;
    toBottom.hidden = stick;
  }, { passive: true });
  thread.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-copy]');
    if (!btn) return;
    const code = btn.closest('.md-code').querySelector('code').textContent;
    const ok = await copyText(code);
    btn.textContent = ok ? 'Copié ✓' : 'Échec';
    setTimeout(() => { btn.textContent = 'Copier'; }, 1500);
  });
  const onKey = (e) => { if (e.key === 'Escape') closeDrawer(); };
  document.addEventListener('keydown', onKey);

  renderThread(); setTitle(); paintAtts(); autosize(); setComposerState();
  if (chat.messages.length) thread.scrollTop = thread.scrollHeight;

  return () => {
    chat.draft = input.value;
    document.removeEventListener('keydown', onKey);
    if (rec) rec.stop();
    ui = null;
  };
}
