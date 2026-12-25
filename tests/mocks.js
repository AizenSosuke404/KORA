'use strict';
// Faux Supabase (auth + PostgREST en mémoire) et faux fournisseurs IA, pour tester sans réseau.
const http = require('node:http');
const crypto = require('node:crypto');

const SERVICE_KEY = 'service-key-test';
const ANON_KEY = 'anon-key-test';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}
const readJson = (req) => new Promise((resolve) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch { resolve({}); } });
});
const send = (res, status, obj) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(obj === undefined ? '' : JSON.stringify(obj));
};

// ---------------- Supabase ----------------
async function startSupabase() {
  const db = { profiles: [], settings: [], conversations: [], messages: [], contacts: [], tasks: [], rules: [], memories: [], activity: [], devices: [] };
  const users = []; // { id, email, password, display_name }

  function createUser(email, password, display_name) {
    const id = crypto.randomUUID();
    users.push({ id, email, password, display_name, created_at: new Date().toISOString() });
    // même effet que le déclencheur SQL handle_new_user()
    db.profiles.push({ id, display_name: display_name || email.split('@')[0], role: db.profiles.length ? 'user' : 'admin', created_at: new Date().toISOString() });
    db.settings.push({ user_id: id, auto_reply: false, notif: true, zen: false, theme: 'Sombre', model: 'Auto', tone: 'Décontracté' });
    return id;
  }

  const tokensFor = (u) => ({
    access_token: `jwt_${u.id}`, refresh_token: `rt_${u.id}`, expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: u.id, email: u.email },
  });

  function matches(row, params) {
    for (const [k, v] of params) {
      if (['select', 'order', 'limit'].includes(k)) continue;
      const [op, ...rest] = v.split('.');
      const val = rest.join('.');
      const cell = row[k];
      if (op === 'eq' && String(cell) !== val) return false;
      if (op === 'gte' && !(String(cell) >= val)) return false;
      if (op === 'gt' && !(Number(cell) > Number(val))) return false;
      if (op === 'lt' && !(String(cell) < val)) return false;
    }
    return true;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const body = ['POST', 'PATCH'].includes(req.method) ? await readJson(req) : {};

    // ---- Auth ----
    if (p === '/auth/v1/token') {
      if (req.headers.apikey !== ANON_KEY) return send(res, 401, { msg: 'bad apikey' });
      const gt = url.searchParams.get('grant_type');
      if (gt === 'password') {
        const u = users.find((x) => x.email === body.email && x.password === body.password);
        return u ? send(res, 200, tokensFor(u)) : send(res, 400, { error: 'invalid_grant' });
      }
      if (gt === 'refresh_token') {
        const u = users.find((x) => `rt_${x.id}` === body.refresh_token);
        return u ? send(res, 200, tokensFor(u)) : send(res, 400, { error: 'invalid_grant' });
      }
    }
    if (p === '/auth/v1/user') {
      const m = /^Bearer jwt_(.+)$/.exec(req.headers.authorization || '');
      const u = m && users.find((x) => x.id === m[1]);
      return u ? send(res, 200, { id: u.id, email: u.email }) : send(res, 401, { msg: 'invalid' });
    }
    if (p === '/auth/v1/admin/users') {
      if (req.headers.authorization !== `Bearer ${SERVICE_KEY}`) return send(res, 403, { msg: 'forbidden' });
      if (req.method === 'POST') {
        if (users.some((x) => x.email === body.email)) return send(res, 422, { msg: 'User already registered' });
        const id = createUser(body.email, body.password, body.user_metadata && body.user_metadata.display_name);
        return send(res, 200, { id, email: body.email });
      }
      return send(res, 200, { users: users.map((u) => ({ id: u.id, email: u.email, created_at: u.created_at })) });
    }

    // ---- PostgREST ----
    const m = /^\/rest\/v1\/(\w+)$/.exec(p);
    if (m) {
      if (req.headers.apikey !== SERVICE_KEY || req.headers.authorization !== `Bearer ${SERVICE_KEY}`) {
        return send(res, 401, { message: 'service key required' });
      }
      const table = m[1];
      if (!db[table]) return send(res, 404, { message: 'unknown table' });
      const params = [...url.searchParams.entries()];

      if (req.method === 'GET') {
        let rows = db[table].filter((r) => matches(r, params));
        const order = url.searchParams.get('order');
        if (order) {
          const [col, dir] = order.split('.');
          rows = [...rows].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : String(a[col]) > String(b[col]) ? 1 : 0) * (dir === 'desc' ? -1 : 1));
        }
        const lim = url.searchParams.get('limit');
        if (lim) rows = rows.slice(0, Number(lim));
        return send(res, 200, rows);
      }
      if (req.method === 'POST') {
        const list = Array.isArray(body) ? body : [body];
        const out = list.map((r) => {
          const row = { ...r };
          if (!['profiles', 'settings'].includes(table)) row.id = row.id || crypto.randomUUID();
          row.created_at = row.created_at || new Date().toISOString();
          if (table === 'conversations') { row.updated_at = row.created_at; row.title = row.title || 'Nouvelle conversation'; }
          if (table === 'messages') { row.attachments = row.attachments || []; row.model = row.model || null; }
          if (table === 'contacts') { row.auto_reply = !!row.auto_reply; row.phone = row.phone || null; row.mode = row.mode || 'default'; row.note = row.note || null; }
          if (table === 'tasks') { row.done = !!row.done; row.status = row.status || 'confirmed'; row.due_at = row.due_at || null; row.contact_name = row.contact_name || null; }
          if (table === 'settings') Object.assign(row, { auto_reply: false, notif: true, zen: false, theme: 'Sombre', model: 'Auto', tone: 'Décontracté' }, r);
          if (table === 'devices') row.last_seen = null;
          db[table].push(row);
          if (table === 'messages') {
            const c = db.conversations.find((x) => x.id === row.conversation_id);
            if (c) c.updated_at = new Date().toISOString();
          }
          return row;
        });
        return send(res, 201, out);
      }
      if (req.method === 'PATCH') {
        const rows = db[table].filter((r) => matches(r, params));
        rows.forEach((r) => Object.assign(r, body));
        return send(res, 200, rows);
      }
      if (req.method === 'DELETE') {
        const rows = db[table].filter((r) => matches(r, params));
        db[table] = db[table].filter((r) => !rows.includes(r));
        // suppression en cascade des messages d'une conversation
        if (table === 'conversations') db.messages = db.messages.filter((x) => !rows.some((c) => c.id === x.conversation_id));
        return send(res, 200, rows);
      }
    }
    send(res, 404, { message: 'not found' });
  });

  // `db` est réaffecté lors des DELETE : on expose un accès via fonction
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`, server, users, createUser,
    table: (t) => db[t],
    close: () => new Promise((r) => { server.close(r); server.closeAllConnections && server.closeAllConnections(); }),
  };
}

// ---------------- Fournisseurs IA ----------------
async function startAi() {
  const calls = [];
  const behavior = { groq: 'ok', gemini: 'ok', openrouter: 'ok', llm7: 'ok' };

  const server = http.createServer(async (req, res) => {
    const m = /^\/(\w+)\/chat\/completions$/.exec(req.url);
    if (!m || req.method !== 'POST') return send(res, 404, {});
    const provider = m[1];
    const body = await readJson(req);
    calls.push({ provider, body, auth: req.headers.authorization || '' });
    const mode = behavior[provider];
    if (mode === '429') { res.writeHead(429, { 'Retry-After': '1' }); return res.end('rate limited'); }
    if (mode === '500') return send(res, 500, { error: 'boom' });
    if (mode === '401') return send(res, 401, { error: 'bad key' });

    const msgs = body.messages || [];
    const sys = (msgs[0] && msgs[0].content) || '';
    const last = msgs[msgs.length - 1] || {};
    const lastText = Array.isArray(last.content) ? last.content.map((x) => x.text || '[img]').join(' ') : String(last.content || '');

    let answer;
    if (/titre de 2 à 5 mots/.test(sys)) answer = 'Salut Kora';
    else if (/Tu réponds à un message reçu/.test(sys)) answer = /urgent/i.test(lastText) ? '[NE_PAS_REPONDRE]' : /MSG_OK/.test(lastText) ? 'Je lui transmets.\n[MSG!: Maman demande de la rappeler vite]' : /RDV_OK/.test(lastText) ? 'Parfait, c’est noté pour samedi.\n[RDV: ' + new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10) + ' 15:00 | café]' : 'D’accord, je suis là !';
    else answer = `[${provider}] Voici ma réponse à: ${lastText.slice(0, 40)}`;

    if (!body.stream) return send(res, 200, { choices: [{ message: { role: 'assistant', content: answer } }] });

    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const words = answer.split(/(?<=\s)/);
    const delay = mode === 'slow' ? 60 : 0;
    let closed = false;
    res.on('close', () => { closed = true; });
    for (const w of mode === 'slow' ? [...words, ...words, ...words] : words) {
      if (closed) return;
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`);
      if (delay) await new Promise((r) => setTimeout(r, delay));
    }
    res.write('data: [DONE]\n\n');
    res.end();
  });

  const port = await listen(server);
  return {
    base: (p) => `http://127.0.0.1:${port}/${p}`, calls, behavior, server,
    close: () => new Promise((r) => { server.close(r); server.closeAllConnections && server.closeAllConnections(); }),
  };
}

module.exports = { startSupabase, startAi, SERVICE_KEY, ANON_KEY };
