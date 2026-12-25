'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('../backend/lib/config');
const { createApp } = require('../backend/app');
const { startSupabase, startAi, SERVICE_KEY, ANON_KEY } = require('./mocks');

let sb, ai, app, base, A, B; // A = propriétaire (admin), B = utilisateur normal

const envFor = (extra = {}) => ({
  SUPABASE_URL: sb.url, SUPABASE_ANON_KEY: ANON_KEY, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  GROQ_API_KEY: 'g', GROQ_BASE_URL: ai.base('groq'),
  GEMINI_API_KEY: 'm', GEMINI_BASE_URL: ai.base('gemini'),
  OPENROUTER_API_KEY: 'o', OPENROUTER_BASE_URL: ai.base('openrouter'),
  LLM7_BASE_URL: ai.base('llm7'),
  R2_ACCOUNT_ID: 'acc', R2_ACCESS_KEY_ID: 'ak', R2_SECRET_ACCESS_KEY: 'sk', R2_BUCKET: 'kora',
  CHAT_LIMIT_PER_MIN: '1000', RATE_LIMIT_PER_MIN: '5000', LOGIN_LIMIT_PER_MIN: '1000',
  WEB_ROOT: path.join(__dirname, '..', 'frontend'),
  ...extra,
});

async function api(method, p, { token, body, headers } = {}) {
  const res = await fetch(base + p, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* pas du JSON */ }
  return { status: res.status, json, headers: res.headers };
}

function parseSse(text) {
  return text.split('\n\n').map((b) => {
    const ev = /^event: (.+)$/m.exec(b); const d = /^data: (.+)$/m.exec(b);
    return ev ? { event: ev[1], data: JSON.parse(d[1]) } : null;
  }).filter(Boolean);
}

async function chat(token, body) {
  const res = await fetch(base + '/api/chat', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!(res.headers.get('content-type') || '').includes('text/event-stream')) return { status: res.status, json: await res.json(), events: [] };
  const events = parseSse(await res.text());
  const text = events.filter((e) => e.event === 'token').map((e) => e.data.t).join('');
  return { status: res.status, events, text, done: events.find((e) => e.event === 'done'), error: events.find((e) => e.event === 'error') };
}

// Appels « chat » (on ignore les appels de génération de titre qui suivent chaque 1er échange)
const chatCalls = () => ai.calls.filter((c) => !/titre de 2 à 5 mots/.test(c.body.messages[0].content));

const resetProviders = () => { for (const k of Object.keys(ai.behavior)) ai.behavior[k] = 'ok'; for (const id of ['groq', 'gemini', 'openrouter', 'llm7']) app.router.ok(id); };

test.before(async () => {
  sb = await startSupabase();
  ai = await startAi();
  sb.createUser('kalifa@kora.test', 'motdepasse1', 'Kalifa'); // premier compte => admin
  sb.createUser('bob@kora.test', 'motdepasse2', 'Bob');
  app = createApp(loadConfig(envFor()));
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});

test.after(async () => {
  app.server.closeAllConnections(); await new Promise((r) => app.server.close(r));
  await sb.close(); await ai.close();
});

// ---------------------------------------------------------------- base
test('health et config sont publics', async () => {
  const h = await api('GET', '/api/health');
  assert.equal(h.status, 200); assert.equal(h.json.ok, true);
  const c = await api('GET', '/api/config');
  assert.equal(c.json.configured, true);
  assert.deepEqual(c.json.providers.map((p) => p.id).sort(), ['gemini', 'groq', 'llm7', 'openrouter']);
  assert.equal(c.json.features.files, true);
  assert.equal(JSON.stringify(c.json).includes(SERVICE_KEY), false);
});

test('connexion, refresh et jetons invalides', async () => {
  const bad = await api('POST', '/api/auth/login', { body: { email: 'kalifa@kora.test', password: 'faux' } });
  assert.equal(bad.status, 401);
  const ok = await api('POST', '/api/auth/login', { body: { email: 'kalifa@kora.test', password: 'motdepasse1' } });
  assert.equal(ok.status, 200); A = ok.json.access_token; assert.ok(A);
  const ref = await api('POST', '/api/auth/refresh', { body: { refresh_token: ok.json.refresh_token } });
  assert.equal(ref.status, 200); assert.ok(ref.json.access_token);
  const ok2 = await api('POST', '/api/auth/login', { body: { email: 'bob@kora.test', password: 'motdepasse2' } });
  B = ok2.json.access_token;
  assert.equal((await api('GET', '/api/me')).status, 401);
  assert.equal((await api('GET', '/api/me', { token: 'jwt_inconnu' })).status, 401);
  assert.equal((await api('POST', '/api/auth/login', { body: { email: 'x' } })).status, 400);
});

test('profil : le premier compte est admin, le second non', async () => {
  const a = await api('GET', '/api/me', { token: A });
  assert.equal(a.json.profile.role, 'admin'); assert.equal(a.json.profile.display_name, 'Kalifa');
  assert.equal(a.json.settings.theme, 'Sombre');
  const b = await api('GET', '/api/me', { token: B });
  assert.equal(b.json.profile.role, 'user');
});

test('réglages : seules les valeurs valides sont acceptées', async () => {
  assert.equal((await api('PATCH', '/api/settings', { token: A, body: { theme: 'Violet', model: 'GPT' } })).status, 400);
  const r = await api('PATCH', '/api/settings', { token: A, body: { theme: 'Clair', model: 'Gemini', zen: true, role: 'admin' } });
  assert.equal(r.status, 200); assert.equal(r.json.theme, 'Clair'); assert.equal(r.json.model, 'Gemini'); assert.equal(r.json.zen, true);
  await api('PATCH', '/api/settings', { token: A, body: { theme: 'Sombre', model: 'Auto', zen: false } });
});

// ---------------------------------------------------------------- chat
test('chat : flux SSE complet, messages enregistrés, titre automatique', async () => {
  const r = await chat(A, { message: 'Salut Kora, ça va ?' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.events.map((e) => e.event).filter((e, i, a) => a.indexOf(e) === i), ['meta', 'token', 'done', 'title']);
  assert.match(r.text, /^\[groq\] Voici ma réponse/); // message simple => Groq (rapide)
  assert.equal(r.done.data.provider, 'groq');
  const convId = r.events[0].data.conversation_id;
  const msgs = await api('GET', `/api/conversations/${convId}/messages`, { token: A });
  assert.deepEqual(msgs.json.messages.map((m) => m.role), ['user', 'assistant']);
  assert.equal(msgs.json.messages[1].content, r.text);
  assert.equal(msgs.json.conversation.title, 'Salut Kora');
  const list = await api('GET', '/api/conversations', { token: A });
  assert.equal(list.json.conversations.length, 1);
});

test('chat : une tâche complexe est routée vers Gemini en mode Auto', async () => {
  const r = await chat(A, { message: 'Explique-moi en détail la différence entre TCP et UDP et compare-les' });
  assert.match(r.text, /^\[gemini\]/);
});

test('chat : choix explicite du modèle', async () => {
  const r = await chat(A, { message: 'Coucou', model: 'LLM7' });
  assert.match(r.text, /^\[llm7\]/);
});

test('chat : bascule automatique quand un fournisseur est saturé (429), puis pause', async () => {
  ai.behavior.groq = '429';
  const before = ai.calls.filter((c) => c.provider === 'groq').length;
  const r = await chat(A, { message: 'Bonjour encore' });
  assert.match(r.text, /^\[gemini\]/);
  assert.equal(ai.calls.filter((c) => c.provider === 'groq').length, before + 1);
  // Groq est en pause : la requête suivante ne le rappelle même pas
  const r2 = await chat(A, { message: 'Et maintenant ?' });
  assert.match(r2.text, /^\[gemini\]/);
  assert.equal(ai.calls.filter((c) => c.provider === 'groq').length, before + 1);
  resetProviders();
});

test('chat : si tous les fournisseurs échouent, erreur propre et pas de message assistant', async () => {
  for (const k of Object.keys(ai.behavior)) ai.behavior[k] = '500';
  const r = await chat(A, { message: 'Test panne' });
  assert.ok(r.error); assert.match(r.error.data.message, /Kora n’arrive pas/); assert.equal(r.done, undefined);
  const convId = r.events[0].data.conversation_id;
  const msgs = await api('GET', `/api/conversations/${convId}/messages`, { token: A });
  assert.deepEqual(msgs.json.messages.map((m) => m.role), ['user']);
  resetProviders();
});

test('chat : le prompt système contient règles, ton et mémoire', async () => {
  await api('POST', '/api/rules', { token: A, body: { text: 'ne jamais répondre la nuit' } });
  await api('POST', '/api/memories', { token: A, body: { content: 'Je suis fan de Free Fire' } });
  await chat(A, { message: 'Dis-moi bonjour' });
  const sys = chatCalls().at(-1).body.messages[0].content;
  assert.match(sys, /Kalifa/); assert.match(sys, /ne jamais répondre la nuit/); assert.match(sys, /Free Fire/);
  assert.match(sys, /Ton souhaité/);
});

test('commandes : /règle /ton /mémoire /tâche /blague /aide', async () => {
  let r = await chat(A, { message: '/règle toujours tutoyer' });
  assert.equal(r.done.data.command, true); assert.match(r.text, /Règle enregistrée/);
  assert.ok(sb.table('rules').some((x) => x.text === 'toujours tutoyer'));
  r = await chat(A, { message: '/ton pro et concis' });
  assert.equal(sb.table('settings').find((s) => s.user_id === sb.users[0].id).tone, 'pro et concis');
  r = await chat(A, { message: '/mémoire mon anniversaire est en mai' });
  assert.ok(sb.table('memories').some((x) => x.content.includes('anniversaire')));
  r = await chat(A, { message: '/tâche appeler le plombier' });
  assert.ok(sb.table('tasks').some((x) => x.title === 'appeler le plombier'));
  r = await chat(A, { message: '/aide' });
  assert.match(r.text, /Commandes disponibles/);
  const n = chatCalls().length;
  r = await chat(A, { message: '/blague' });
  assert.equal(chatCalls().length, n + 1); // /blague passe par l'IA
  assert.match(chatCalls().at(-1).body.messages.at(-1).content, /blague/);
  r = await chat(A, { message: '/inconnue truc' });
  assert.equal(chatCalls().length, n + 2); // commande inconnue = message normal
  assert.equal((await chat(A, { message: '/règle' })).text.includes('Donne-moi la règle'), true);
});

test('régénération : remplace la dernière réponse', async () => {
  const first = await chat(A, { message: 'Une idée de nom pour mon appli ?' });
  const convId = first.events[0].data.conversation_id;
  const before = await api('GET', `/api/conversations/${convId}/messages`, { token: A });
  const regen = await chat(A, { conversation_id: convId, regenerate: true });
  assert.equal(regen.status, 200); assert.ok(regen.done);
  const after = await api('GET', `/api/conversations/${convId}/messages`, { token: A });
  assert.equal(after.json.messages.length, before.json.messages.length);
  assert.notEqual(after.json.messages[1].id, before.json.messages[1].id);
  assert.equal((await chat(A, { regenerate: true })).status, 400);
});

test('chat : validations (message vide, id invalide, JSON invalide)', async () => {
  assert.equal((await chat(A, { message: '   ' })).status, 400);
  assert.equal((await chat(A, { message: 'x', conversation_id: 'pas-un-uuid' })).status, 400);
  const raw = await fetch(base + '/api/chat', { method: 'POST', headers: { authorization: `Bearer ${A}`, 'content-type': 'application/json' }, body: '{oups' });
  assert.equal(raw.status, 400);
});

test('chat : une pièce jointe d’un autre utilisateur est ignorée', async () => {
  const r = await chat(B, { message: 'avec fichier', attachments: [{ key: `${sb.users[0].id}/vol.png`, name: 'vol.png', type: 'image/png', size: 10 }] });
  assert.equal(r.status, 200);
  const rows = sb.table('messages').filter((m) => m.role === 'user' && m.content === 'avec fichier');
  assert.deepEqual(rows[0].attachments, []);
});

test('chat : arrêt par le client => la réponse partielle est conservée', async () => {
  ai.behavior.groq = 'slow';
  const ctl = new AbortController();
  const res = await fetch(base + '/api/chat', {
    method: 'POST', headers: { authorization: `Bearer ${A}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'Réponse lente stp' }), signal: ctl.signal,
  });
  const reader = res.body.getReader(); const dec = new TextDecoder();
  let seen = ''; let tokens = 0;
  while (tokens < 3) {
    const { value, done } = await reader.read(); if (done) break;
    const chunk = dec.decode(value); seen += chunk; tokens = (seen.match(/event: token/g) || []).length;
  }
  ctl.abort();
  await new Promise((r) => setTimeout(r, 400));
  const partial = sb.table('messages').filter((m) => m.role === 'assistant' && m.content.startsWith('[groq]')).pop();
  assert.ok(partial && partial.content.length > 5, 'réponse partielle enregistrée');
  assert.equal(partial.content.includes('interrompue'), false);
  resetProviders();
});

test('limite de débit du chat', async () => {
  const limited = createApp(loadConfig(envFor({ CHAT_LIMIT_PER_MIN: '2' })));
  await new Promise((r) => limited.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${limited.server.address().port}/api/chat`;
  const call = () => fetch(url, { method: 'POST', headers: { authorization: `Bearer ${B}`, 'content-type': 'application/json' }, body: JSON.stringify({ message: '/aide' }) }).then(async (r) => { await r.text(); return r.status; });
  assert.deepEqual([await call(), await call(), await call()], [200, 200, 429]);
  limited.server.closeAllConnections(); await new Promise((r) => limited.server.close(r));
});

// ---------------------------------------------------------------- isolation
test('isolation : B ne voit ni ne modifie rien de A', async () => {
  const convId = sb.table('conversations').find((c) => c.user_id === sb.users[0].id).id;
  assert.equal((await api('GET', `/api/conversations/${convId}/messages`, { token: B })).status, 404);
  assert.equal((await api('PATCH', `/api/conversations/${convId}`, { token: B, body: { title: 'piraté' } })).status, 404);
  assert.equal((await api('DELETE', `/api/conversations/${convId}`, { token: B })).status, 404);
  assert.equal((await chat(B, { message: 'hello', conversation_id: convId })).status, 404);
  const bConvs = await api('GET', '/api/conversations', { token: B });
  assert.ok(bConvs.json.conversations.every((c) => c.id !== convId));
  const aTask = sb.table('tasks').find((t) => t.user_id === sb.users[0].id);
  assert.equal((await api('PATCH', `/api/tasks/${aTask.id}`, { token: B, body: { done: true } })).status, 404);
  assert.equal((await api('DELETE', `/api/tasks/${aTask.id}`, { token: B })).status, 404);
  assert.equal(aTask.done, false);
  const bRules = await api('GET', '/api/rules', { token: B });
  assert.deepEqual(bRules.json.rules, []);
  const bMem = await api('GET', '/api/memories', { token: B });
  assert.deepEqual(bMem.json.memories, []);
  assert.equal((await api('GET', '/api/conversations/123/messages', { token: A })).status, 400);
});

// ---------------------------------------------------------------- contacts & tâches
test('contacts : création, import en masse sans doublon, modification, suppression', async () => {
  const c = await api('POST', '/api/contacts', { token: A, body: { name: 'Maman', app: 'WhatsApp', phone: '+225 07 00 00 00 00' } });
  assert.equal(c.status, 200); assert.equal(c.json.auto_reply, false);
  assert.equal((await api('POST', '/api/contacts', { token: A, body: { name: '  ' } })).status, 400);
  const bulk = await api('POST', '/api/contacts/bulk', { token: A, body: { app: 'WhatsApp', contacts: [{ name: 'Maman' }, { name: 'Papa', phone: '0102030405' }, { name: 'papa' }, { name: 'Léa' }, { name: '' }] } });
  assert.equal(bulk.json.added, 2); // Papa + Léa (Maman et « papa » en doublon)
  const upd = await api('PATCH', `/api/contacts/${c.json.id}`, { token: A, body: { name: 'Maman chérie' } });
  assert.equal(upd.json.name, 'Maman chérie');
  const del = await api('POST', '/api/contacts', { token: A, body: { name: 'À supprimer' } });
  assert.equal((await api('DELETE', `/api/contacts/${del.json.id}`, { token: A })).status, 200);
  assert.equal((await api('DELETE', `/api/contacts/${del.json.id}`, { token: A })).status, 404);
  await api('PATCH', `/api/contacts/${c.json.id}`, { token: A, body: { name: 'Maman' } });
});

test('tâches : cycle complet', async () => {
  const t = await api('POST', '/api/tasks', { token: A, body: { title: 'Tester Kora' } });
  assert.equal(t.json.done, false);
  assert.equal((await api('PATCH', `/api/tasks/${t.json.id}`, { token: A, body: { done: true } })).json.done, true);
  assert.equal((await api('PATCH', `/api/tasks/${t.json.id}`, { token: A, body: {} })).status, 400);
  const list = await api('GET', '/api/tasks', { token: A });
  assert.ok(list.json.tasks.some((x) => x.id === t.json.id));
  await api('DELETE', `/api/tasks/${t.json.id}`, { token: A });
});

// ---------------------------------------------------------------- réponse automatique
let deviceToken;
test('réponse auto : désactivée, contact inconnu / non autorisé / mauvaise appli', async () => {
  const ar = (body, token = A) => api('POST', '/api/autoreply', { token, body });
  assert.equal((await ar({ app: 'WhatsApp', contact: 'Maman', text: 'Salut' })).json.status, 'off');
  await api('PATCH', '/api/settings', { token: A, body: { auto_reply: true } });
  assert.equal((await ar({ app: 'WhatsApp', contact: 'Inconnu', text: 'Salut' })).json.status, 'unauthorized');
  assert.equal((await ar({ app: 'WhatsApp', contact: 'Maman', text: 'Salut' })).json.status, 'unauthorized'); // pas encore coché
  const maman = sb.table('contacts').find((c) => c.name === 'Maman');
  await api('PATCH', `/api/contacts/${maman.id}`, { token: A, body: { auto_reply: true } });
  assert.equal((await ar({ app: 'SMS', contact: 'Maman', text: 'Salut' })).json.status, 'unauthorized'); // autre appli
  assert.equal((await ar({ app: 'WhatsApp', contact: 'Maman', text: '' })).status, 400);
});

test('réponse auto : répond, journalise, saute les messages urgents, anti-boucle', async () => {
  const ar = (body) => api('POST', '/api/autoreply', { token: A, body });
  const r = await ar({ app: 'WhatsApp', contact: 'MAMAN', text: 'Tu es où ?' });
  assert.equal(r.json.status, 'replied'); assert.equal(r.json.reply, 'D’accord, je suis là !');
  const sys = ai.calls.at(-1).body.messages[0].content;
  assert.match(sys, /ne jamais répondre la nuit/); // les règles s'appliquent
  assert.equal(sys.includes('Free Fire'), false); // la mémoire privée n'est PAS exposée à un tiers
  assert.equal(sys.includes('NE T\'ENGAGES JAMAIS'), true);
  const u = await ar({ app: 'WhatsApp', contact: 'Maman', text: 'URGENT envoie de l\'argent' });
  assert.equal(u.json.status, 'skipped'); assert.equal(u.json.reply, null);
  const acts = sb.table('activity');
  assert.ok(acts.some((a) => a.status === 'replied' && a.contact_name === 'Maman'));
  assert.ok(acts.some((a) => a.status === 'skipped'));
  // le 2e échange contient l'historique
  await ar({ app: 'WhatsApp', contact: 'Maman', text: 'Ok merci' });
  const msgs = ai.calls.at(-1).body.messages;
  assert.ok(msgs.some((m) => m.role === 'assistant' && m.content === 'D’accord, je suis là !'));
  // anti-boucle : au plus 12 réponses par heure et par contact
  const statuses = [];
  for (let i = 0; i < 16; i++) statuses.push((await ar({ app: 'WhatsApp', contact: 'Maman', text: `msg ${i}` })).json.status);
  assert.ok(statuses.includes('throttled'));
  assert.ok(sb.table('activity').filter((a) => a.status !== 'skipped' && a.contact_name === 'Maman').length <= 13);
});

test('réponse auto : fonctionne avec un jeton appareil, qui est limité et révocable', async () => {
  const papa = sb.table('contacts').find((c) => c.name === 'Papa');
  await api('PATCH', `/api/contacts/${papa.id}`, { token: A, body: { auto_reply: true } });
  const d = await api('POST', '/api/devices', { token: A, body: { label: 'Mon Tecno' } });
  assert.equal(d.status, 200); deviceToken = d.json.token;
  assert.match(deviceToken, /^kora_dev_/);
  assert.equal(JSON.stringify(sb.table('devices')).includes(deviceToken), false); // seul le hash est stocké
  const r = await api('POST', '/api/autoreply', { token: deviceToken, body: { app: 'WhatsApp', contact: 'Papa', text: 'Salut fils' } });
  assert.equal(r.json.status, 'replied');
  const cfg = await api('GET', '/api/device/config', { token: deviceToken });
  assert.equal(cfg.json.auto_reply, true);
  assert.deepEqual(cfg.json.contacts.map((c) => c.name).sort(), ['Maman', 'Papa']);
  // un jeton appareil ne peut rien faire d'autre
  assert.equal((await chat(deviceToken, { message: 'hello' })).status, 403);
  assert.equal((await api('GET', '/api/me', { token: deviceToken })).status, 403);
  assert.equal((await api('POST', '/api/devices', { token: deviceToken, body: {} })).status, 403);
  // révocation
  assert.equal((await api('DELETE', `/api/devices/${d.json.id}`, { token: A })).status, 200);
  assert.equal((await api('POST', '/api/autoreply', { token: deviceToken, body: { app: 'WhatsApp', contact: 'Papa', text: 'Salut' } })).status, 401);
});

test('réponse auto : si l’IA est en panne, on journalise une erreur sans répondre', async () => {
  for (const k of Object.keys(ai.behavior)) ai.behavior[k] = '500';
  const lea = sb.table('contacts').find((c) => c.name === 'Léa');
  await api('PATCH', `/api/contacts/${lea.id}`, { token: A, body: { auto_reply: true } });
  const r = await api('POST', '/api/autoreply', { token: A, body: { app: 'WhatsApp', contact: 'Léa', text: 'coucou' } });
  assert.equal(r.status, 200); assert.equal(r.json.status, 'error'); assert.equal(r.json.reply, null);
  resetProviders();
});

// ---------------------------------------------------------------- accueil
test('stats et activité de l’accueil', async () => {
  const s = await api('GET', '/api/stats', { token: A });
  assert.equal(s.status, 200);
  assert.ok(s.json.replied_today >= 3);
  assert.equal(s.json.system_percent, 100);
  assert.equal(s.json.contacts_total, 3); assert.equal(s.json.contacts_auto, 3);
  assert.ok(s.json.uptime_seconds >= 0);
  const act = await api('GET', '/api/activity?limit=5', { token: A });
  assert.ok(act.json.activity.length >= 3 && act.json.activity.length <= 5);
  const sB = await api('GET', '/api/stats', { token: B });
  assert.equal(sB.json.replied_today, 0); // pas de fuite entre comptes
  assert.deepEqual((await api('GET', '/api/activity', { token: B })).json.activity, []);
  ai.behavior.groq = '500'; ai.behavior.gemini = '500';
  await chat(A, { message: 'x' }); // fait passer 2 fournisseurs en pause
  const s2 = await api('GET', '/api/stats', { token: A });
  assert.ok(s2.json.system_percent < 100);
  resetProviders();
});

// ---------------------------------------------------------------- fichiers
test('fichiers : URL signée R2, limites, cloisonnement par utilisateur', async () => {
  const p = await api('POST', '/api/files/presign', { token: A, body: { name: 'Mon é CV.pdf', type: 'application/pdf', size: 1234 } });
  assert.equal(p.status, 200);
  assert.ok(p.json.key.startsWith(`${sb.users[0].id}/`));
  assert.match(p.json.uploadUrl, /^https:\/\/acc\.r2\.cloudflarestorage\.com\/kora\//);
  assert.match(p.json.uploadUrl, /X-Amz-Signature=[0-9a-f]{64}$/);
  assert.equal((await api('POST', '/api/files/presign', { token: A, body: { name: 'gros.bin', size: 999999999 } })).status, 400);
  assert.equal((await api('POST', '/api/files/presign', { token: A, body: { name: 'vide.bin', size: 0 } })).status, 400);
  const own = await api('GET', `/api/files/url?key=${encodeURIComponent(p.json.key)}`, { token: A });
  assert.equal(own.status, 200); assert.match(own.json.url, /X-Amz-Expires=3600/);
  assert.equal((await api('GET', `/api/files/url?key=${encodeURIComponent(p.json.key)}`, { token: B })).status, 403);
  assert.equal((await api('DELETE', `/api/files?key=${encodeURIComponent(p.json.key)}`, { token: B })).status, 403);
  assert.equal((await api('GET', `/api/files/url?key=${encodeURIComponent(sb.users[0].id + '/../' + sb.users[1].id + '/x')}`, { token: A })).status, 403);
});

// ---------------------------------------------------------------- admin
test('administration : réservée au propriétaire, création de comptes invités', async () => {
  assert.equal((await api('GET', '/api/admin/users', { token: B })).status, 403);
  assert.equal((await api('POST', '/api/admin/users', { token: B, body: { email: 'c@kora.test', password: 'motdepasse3' } })).status, 403);
  const list = await api('GET', '/api/admin/users', { token: A });
  assert.equal(list.status, 200); assert.equal(list.json.users.length, 2);
  assert.equal(list.json.users.find((u) => u.email === 'kalifa@kora.test').role, 'admin');
  assert.equal((await api('POST', '/api/admin/users', { token: A, body: { email: 'pas-un-email', password: 'motdepasse3' } })).status, 400);
  assert.equal((await api('POST', '/api/admin/users', { token: A, body: { email: 'c@kora.test', password: 'court' } })).status, 400);
  const created = await api('POST', '/api/admin/users', { token: A, body: { email: 'carol@kora.test', password: 'motdepasse3', display_name: 'Carol' } });
  assert.equal(created.status, 200);
  assert.equal((await api('POST', '/api/admin/users', { token: A, body: { email: 'carol@kora.test', password: 'motdepasse3' } })).status, 409);
  const login = await api('POST', '/api/auth/login', { body: { email: 'carol@kora.test', password: 'motdepasse3' } });
  assert.equal(login.status, 200);
  const me = await api('GET', '/api/me', { token: login.json.access_token });
  assert.equal(me.json.profile.role, 'user'); assert.equal(me.json.profile.display_name, 'Carol');
});

// ---------------------------------------------------------------- données & stockage
test('purge : supprime l\'ancien, garde le récent, isole les utilisateurs', async () => {
  const uidOf = async (tok) => (await api('GET', '/api/me', { token: tok })).json.user.id;
  const ua = await uidOf(A); const ub = await uidOf(B);
  const old = new Date(Date.now() - 40 * 86400000).toISOString();
  const rows = (t) => sb.table(t);
  const mk = (uid, created_at, extra = {}) => ({ id: crypto.randomUUID(), user_id: uid, created_at, ...extra });
  const convOld = mk(ua, old, { updated_at: old, title: 'vieille' });
  const convNew = mk(ua, new Date().toISOString(), { updated_at: new Date().toISOString(), title: 'récente' });
  const convB = mk(ub, old, { updated_at: old, title: 'de B' });
  rows('conversations').push(convOld, convNew, convB);
  rows('messages').push(mk(ua, old, { conversation_id: convOld.id, role: 'user', content: 'x', attachments: [] }),
    mk(ua, new Date().toISOString(), { conversation_id: convNew.id, role: 'user', content: 'y', attachments: [] }));
  const actA = mk(ua, old, { app: 'WhatsApp', status: 'replied' }); const actB = mk(ub, old, { app: 'WhatsApp', status: 'replied' });
  rows('activity').push(actA, actB);

  const u = await api('GET', '/api/data/usage', { token: A });
  assert.equal(u.status, 200); assert.ok(u.json.conversations >= 2);

  assert.equal((await api('POST', '/api/data/purge', { token: A, body: { target: 'nimporte' } })).status, 400);
  assert.equal((await api('POST', '/api/data/purge', { token: A, body: { target: 'chats', older_than_days: -1 } })).status, 400);
  const r = await api('POST', '/api/data/purge', { token: A, body: { target: 'chats', older_than_days: 30 } });
  assert.equal(r.status, 200);
  const titles = (await api('GET', '/api/conversations', { token: A })).json.conversations.map((c) => c.title);
  assert.ok(!titles.includes('vieille')); assert.ok(titles.includes('récente'));
  assert.ok((await api('GET', '/api/conversations', { token: B })).json.conversations.some((c) => c.title === 'de B'), 'B intact');

  await api('POST', '/api/data/purge', { token: A, body: { target: 'activity', older_than_days: 30 } });
  assert.ok(!rows('activity').some((a) => a.id === actA.id)); assert.ok(rows('activity').some((a) => a.id === actB.id));

  // rétention automatique
  assert.equal((await api('PATCH', '/api/settings', { token: B, body: { retention_days: 7 } })).json.retention_days, 7);
  assert.equal((await api('PATCH', '/api/settings', { token: B, body: { retention_days: 'x' } })).status, 400);
  await app.retention.runAuto();
  assert.ok(!(await api('GET', '/api/conversations', { token: B })).json.conversations.some((c) => c.title === 'de B'));
  assert.equal((await api('POST', '/api/data/purge', { body: { target: 'chats' } })).status, 401);
});

// ---------------------------------------------------------------- CORS & statique
test('CORS : origines autorisées seulement', async () => {
  const ok = await api('GET', '/api/health', { headers: { origin: 'https://localhost' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://localhost');
  const evil = await api('GET', '/api/health', { headers: { origin: 'https://evil.example' } });
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
  const pre = await fetch(base + '/api/chat', { method: 'OPTIONS', headers: { origin: 'https://localhost', 'access-control-request-method': 'POST' } });
  assert.equal(pre.status, 204);
});

test('fichiers statiques : SPA, CSP, et aucune évasion de dossier', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kora-web-'));
  const root = path.join(dir, 'frontend'); fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><title>Kora</title>');
  fs.writeFileSync(path.join(root, 'app.js'), 'console.log(1)');
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=1');
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'TOP-SECRET');
  const stat = createApp(loadConfig(envFor({ WEB_ROOT: root })));
  await new Promise((r) => stat.server.listen(0, '127.0.0.1', r));
  const port = stat.server.address().port;
  const get = (p) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b, headers: res.headers })); }).on('error', reject);
  });
  const home = await get('/');
  assert.equal(home.status, 200); assert.match(home.headers['content-security-policy'], /script-src 'self'/);
  assert.equal(home.headers['x-content-type-options'], 'nosniff');
  assert.match((await get('/app.js')).headers['content-type'], /javascript/);
  assert.match((await get('/une/page/spa')).body, /<title>Kora/); // repli SPA
  assert.equal((await get('/absent.png')).status, 404);
  for (const bad of ['/../secret.txt', '/..%2fsecret.txt', '/%2e%2e/secret.txt', '/.env', '/%2e%2eenv']) {
    const r = await get(bad);
    assert.ok([403, 404].includes(r.status) || !r.body.includes('SECRET'), `bloqué : ${bad}`);
    assert.equal(r.body.includes('SECRET'), false, `ne fuit pas : ${bad}`);
  }
  stat.server.closeAllConnections(); await new Promise((r) => stat.server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('routes inconnues et méthodes interdites', async () => {
  assert.equal((await api('GET', '/api/nimporte')).status, 404);
  assert.equal((await api('PUT', '/api/health')).status, 405);
});

test('rendez-vous : à valider ou automatique selon le contact', async () => {
  await api('POST', '/api/contacts', { token: A, body: { name: 'Rdv Léa', app: 'WhatsApp', mode: 'rdvask' } });
  const lea = sb.table('contacts').find((c) => c.name === 'Rdv Léa');
  assert.equal((await api('PATCH', `/api/contacts/${lea.id}`, { token: A, body: { mode: 'rdvask,rdvauto' } })).status, 400);
  await api('PATCH', `/api/contacts/${lea.id}`, { token: A, body: { auto_reply: true } });
  await api('PATCH', '/api/settings', { token: A, body: { auto_reply: true, availability: 'Lun-ven 16h-19h' } });
  const r = await api('POST', '/api/autoreply', { token: A, body: { app: 'WhatsApp', contact: 'Rdv Léa', text: 'RDV_OK samedi 15h' } });
  assert.equal(r.json.status, 'replied');
  assert.ok(!/\[RDV/.test(r.json.reply), 'la ligne technique n’est pas envoyée au contact');
  assert.equal(r.json.rdv.status, 'proposed');
  assert.match(ai.calls.at(-1).body.messages[0].content, /Lun-ven 16h-19h/);
  assert.match(ai.calls.at(-1).body.messages[0].content, /CALENDRIER EXACT.*aujourd’hui = \S+ \d+ \S+ \d{4}.*demain = /);
  const t = sb.table('tasks').find((x) => x.contact_name === 'Rdv Léa');
  assert.equal(t.due_at, new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10) + 'T15:00:00.000Z'); assert.match(t.title, /RDV avec Rdv Léa — café/);
  // le même créneau en mode automatique : conflit avec le précédent → reste à valider
  await api('PATCH', `/api/contacts/${lea.id}`, { token: A, body: { mode: 'rdvauto' } });
  const r2 = await api('POST', '/api/autoreply', { token: A, body: { app: 'WhatsApp', contact: 'Rdv Léa', text: 'RDV_OK' } });
  assert.equal(r2.json.rdv.status, 'proposed'); assert.equal(r2.json.rdv.conflict, true);
  // validation par l'utilisateur
  const v = await api('PATCH', `/api/tasks/${t.id}`, { token: A, body: { status: 'confirmed' } });
  assert.equal(v.json.status, 'confirmed');
  // un contact sans option rdv ne crée rien
  const before = sb.table('tasks').length;
  await api('PATCH', `/api/contacts/${lea.id}`, { token: A, body: { mode: 'default' } });
  await api('POST', '/api/autoreply', { token: A, body: { app: 'WhatsApp', contact: 'Rdv Léa', text: 'RDV_OK' } });
  assert.equal(sb.table('tasks').length, before);
  const { zonedToUtc } = require('../backend/lib/util');
  assert.equal(zonedToUtc(2026, 12, 12, 15, 0, 'Africa/Abidjan'), Date.UTC(2026, 11, 12, 15, 0));
  assert.equal(zonedToUtc(2026, 12, 12, 15, 0, 'Europe/Paris'), Date.UTC(2026, 11, 12, 14, 0));
});

test('mode jeu : message transmis en tâche, réservé aux contacts autorisés, durée limitée', async () => {
  await api('POST', '/api/contacts', { token: A, body: { name: 'Pote Jeu', app: 'WhatsApp', mode: 'game' } });
  await api('POST', '/api/contacts', { token: A, body: { name: 'Daron', app: 'WhatsApp' } });
  for (const n of ['Pote Jeu', 'Daron']) await api('PATCH', `/api/contacts/${sb.table('contacts').find((c) => c.name === n).id}`, { token: A, body: { auto_reply: true } });
  await api('PATCH', '/api/settings', { token: A, body: { auto_reply: true, game_minutes: 90, busy_reason: 'meeting' } });
  const until = Date.parse(sb.table('settings').find((x) => x.game_until).game_until);
  assert.ok(until > Date.now() + 85 * 60000 && until < Date.now() + 95 * 60000);
  const r = await api('POST', '/api/autoreply', { token: A, body: { app: 'WhatsApp', contact: 'Pote Jeu', text: 'MSG_OK rappelle moi' } });
  assert.ok(!/\[MSG/.test(r.json.reply));
  assert.match(ai.calls.at(-1).body.messages[0].content, /MODE OCCUPÉ.*en réunion/);
  assert.equal(r.json.note.urgent, true);
  assert.equal((await api('PATCH', '/api/settings', { token: A, body: { busy_reason: 'custom:' } })).status, 400);
  await api('PATCH', '/api/settings', { token: A, body: { busy_reason: 'custom:en train de manger [x]' } });
  await api('POST', '/api/autoreply', { token: A, body: { app: 'WhatsApp', contact: 'Pote Jeu', text: 'coucou 2' } });
  assert.match(ai.calls.at(-1).body.messages[0].content, /est en train de manger x en ce moment/);
  await api('PATCH', '/api/settings', { token: A, body: { busy_reason: 'meeting' } });
  assert.match(sb.table('tasks').find((t) => t.contact_name === 'Pote Jeu').title, /^🚨 Pote Jeu : Maman demande/);
  // le Daron (sans l'option) n'est pas concerné
  const d = await api('POST', '/api/autoreply', { token: A, body: { app: 'WhatsApp', contact: 'Daron', text: 'MSG_OK salut' } });
  assert.doesNotMatch(ai.calls.at(-1).body.messages[0].content, /MODE OCCUPÉ/);
  assert.equal(d.json.note, undefined);
  // une seule annonce par contact : la 2e réponse reçoit la consigne « déjà prévenu »
  await api('POST', '/api/autoreply', { token: A, body: { app: 'WhatsApp', contact: 'Pote Jeu', text: 'ok tu es là ?' } });
  assert.match(ai.calls.at(-1).body.messages[0].content, /DÉJÀ prévenu/);
  // mode occupé automatique (jeton appareil / session) : bail de 15 min, n'écrase pas un mode manuel
  await api('PATCH', '/api/settings', { token: A, body: { game_minutes: 0 } });
  const au = await api('POST', '/api/busy/auto', { token: A, body: { active: true } });
  assert.equal(au.json.active, true);
  const st = sb.table('settings').find((x) => x.busy_auto);
  assert.ok(Date.parse(st.game_until) > Date.now() + 10 * 60000 && Date.parse(st.game_until) < Date.now() + 16 * 60000);
  assert.equal((await api('POST', '/api/busy/auto', { token: A, body: { active: false } })).json.active, false);
  assert.ok(!sb.table('settings').find((x) => x.busy_auto));
  await api('PATCH', '/api/settings', { token: A, body: { game_minutes: 60 } });
  assert.equal((await api('POST', '/api/busy/auto', { token: A, body: { active: true } })).json.manual, true);
  // fin du mode jeu
  await api('PATCH', '/api/settings', { token: A, body: { game_minutes: 0 } });
  await api('POST', '/api/autoreply', { token: A, body: { app: 'WhatsApp', contact: 'Pote Jeu', text: 'salut' } });
  assert.doesNotMatch(ai.calls.at(-1).body.messages[0].content, /MODE OCCUPÉ/);
});

test('contacts : import multi-applications, modes par contact, tout couper', async () => {
  const bulk = await api('POST', '/api/contacts/bulk', { token: A, body: { apps: ['WhatsApp', 'SMS', ' '], contacts: [{ name: 'Zoé Mode', phone: '0700000001' }, { name: 'Zoé Mode' }] } });
  assert.equal(bulk.json.added, 2); // 1 contact x 2 apps (le doublon est ignoré)
  const again = await api('POST', '/api/contacts/bulk', { token: A, body: { apps: ['WhatsApp', 'SMS'], contacts: [{ name: 'zoe mode' }] } });
  assert.equal(again.json.added, 0);

  const zoe = sb.table('contacts').find((c) => c.name === 'Zoé Mode' && c.app === 'WhatsApp');
  assert.equal(zoe.mode, 'default');
  assert.equal((await api('PATCH', `/api/contacts/${zoe.id}`, { token: A, body: { mode: 'hack' } })).status, 400);
  assert.equal((await api('PATCH', `/api/contacts/${zoe.id}`, { token: A, body: { mode: 'constructor' } })).status, 400);
  const ok = await api('PATCH', `/api/contacts/${zoe.id}`, { token: A, body: { mode: 'pro', note: 'Mon patron, reste bref', auto_reply: true } });
  assert.equal(ok.json.mode, 'pro'); assert.equal(ok.json.note, 'Mon patron, reste bref');

  await api('PATCH', '/api/settings', { token: A, body: { auto_reply: true } });
  const r = await api('POST', '/api/autoreply', { token: A, body: { app: 'WhatsApp', contact: 'Zoé Mode', text: 'Bonjour' } });
  assert.equal(r.json.status, 'replied');
  const sys = ai.calls.at(-1).body.messages[0].content;
  assert.match(sys, /vouvoiement/); assert.match(sys, /Mon patron, reste bref/);

  // mode roue libre : style Aizen + garde-fous présents dans le prompt
  assert.equal((await api('PATCH', `/api/contacts/${zoe.id}`, { token: A, body: { mode: 'roast', note: 'Ne vanne pas sa mère' } })).json.mode, 'roast');
  await api('POST', '/api/autoreply', { token: A, body: { app: 'WhatsApp', contact: 'Zoé Mode', text: 'Ton cul' } });
  const roast = ai.calls.at(-1).body;
  assert.match(roast.messages[0].content, /LIMITES STRICTES/);
  assert.equal((await api('PATCH', `/api/contacts/${zoe.id}`, { token: A, body: { mode: 'friend,roast' } })).json.mode, 'friend,roast');
  assert.equal((await api('PATCH', `/api/contacts/${zoe.id}`, { token: A, body: { mode: 'friend,pro' } })).status, 400);
  assert.equal((await api('PATCH', `/api/contacts/${zoe.id}`, { token: A, body: { mode: 'friend,libre,roast' } })).json.mode, 'friend,libre,roast');
  assert.equal((await api('PATCH', `/api/contacts/${zoe.id}`, { token: A, body: { mode: 'libre' } })).json.mode, 'libre');
  assert.equal((await api('PATCH', `/api/contacts/${zoe.id}`, { token: A, body: { mode: 'pro,zero' } })).json.mode, 'pro,zero');
  assert.equal((await api('PATCH', `/api/contacts/${zoe.id}`, { token: A, body: { mode: 'roast' } })).json.mode, 'roast');
  assert.match(roast.messages[0].content, /NE_PAS_REPONDRE/); assert.match(roast.messages[0].content, /Ne vanne pas sa mère/);

  // contexte de la discussion transmis par la notification
  await api('POST', '/api/autoreply', { token: A, body: { app: 'WhatsApp', contact: 'Zoé Mode', text: 'tu viens ce soir ?',
    history: [{ from: 'them', text: 'salut' }, { from: 'me', text: 'yo' }, { from: 'them', text: 'tu viens ce soir ?' }] } });
  const ctxMsgs = ai.calls.at(-1).body.messages;
  assert.equal(ctxMsgs[ctxMsgs.length - 1].role, 'user');
  assert.match(ctxMsgs[ctxMsgs.length - 1].content, /tu viens ce soir/);
  assert.ok(ctxMsgs.some((m) => m.role === 'assistant' && /yo/.test(m.content)), 'les messages envoyés par moi sont gardés comme contexte');
  assert.ok(ctxMsgs.filter((m) => /tu viens ce soir/.test(m.content)).length === 1, 'pas de doublon du dernier message');

  const off = await api('POST', '/api/contacts/disable-all', { token: A, body: {} });
  assert.ok(off.json.disabled >= 1);
  assert.equal(sb.table('contacts').filter((c) => c.auto_reply).length, 0);
  assert.equal((await api('POST', '/api/contacts/disable-all', { token: B, body: {} })).json.disabled, 0); // jamais ceux d'un autre
});
