'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const { loadConfig, missingConfig } = require('./lib/config');
const { makeDb } = require('./lib/db');
const { makeAuth } = require('./lib/auth');
const { makeRouter, streamWithFallback, completeWithFallback } = require('./lib/ai');
const { makeR2 } = require('./lib/r2');
const { runCommand } = require('./lib/commands');
const { makeRetention, TARGETS } = require('./lib/retention');
const { chatSystemPrompt, autoReplySystemPrompt, TITLE_SYSTEM, CONTACT_MODES, parseModes, BUSY_REASONS } = require('./lib/prompts');
const crypto = require('node:crypto');
const {
  isUuid, eq, gte, clampStr, HttpError, startOfDayIso, localTimeString, zonedToUtc, makeLimiter, normName, digits, sha256,
} = require('./lib/util');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
};
const MODELS = ['Auto', 'Groq', 'Gemini', 'OpenRouter', 'LLM7'];
const THEMES = ['Sombre', 'Clair', 'Auto'];
const DEFAULT_TITLE = 'Nouvelle conversation';
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; "
  + "connect-src 'self' https:; font-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

function createApp(cfg = loadConfig()) {
  const db = makeDb(cfg);
  const auth = makeAuth(cfg, db);
  const router = makeRouter(cfg);
  const r2 = makeR2(cfg);
  const allow = makeLimiter();
  const startedAt = Date.now();
  const routes = [];

  const add = (method, pattern, mode, handler) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    routes.push({ method, re, keys, mode, handler });
  };

  // ---------- helpers ----------
  const uuidParam = (v) => { if (!isUuid(v)) throw new HttpError(400, 'Identifiant invalide'); return v; };

  async function getSettings(userId) {
    let s = await db.one('settings', { filters: { user_id: eq(userId) } });
    if (!s) s = (await db.insert('settings', { user_id: userId }))[0];
    return s;
  }

  function corsHeaders(req) {
    const origin = req.headers.origin;
    if (!origin) return {};
    const host = req.headers.host;
    const ok = cfg.allowedOrigins.includes('*') || cfg.allowedOrigins.includes(origin)
      || origin === `https://${host}` || origin === `http://${host}`;
    if (!ok) return {};
    return {
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin',
      'Access-Control-Allow-Headers': 'authorization, content-type',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    };
  }

  function readBody(req, limit = 1_000_000) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) { reject(new HttpError(413, 'Requête trop volumineuse')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (!chunks.length) return resolve({});
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, 'JSON invalide')); }
      });
      req.on('error', reject);
    });
  }

  function openSse(res, headers) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...headers,
    });
    res.write(': ok\n\n');
    const hb = setInterval(() => { if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n'); }, 15000);
    res.on('close', () => clearInterval(hb));
    return {
      send(event, data) {
        if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      },
      end() { clearInterval(hb); if (!res.writableEnded) res.end(); },
    };
  }

  const friendly = (e) => {
    if (e && e.status === 429) return 'Les modèles IA sont saturés, réessaie dans un instant.';
    if (e && (e.status === 401 || e.status === 403)) return 'Une clé IA est refusée. Vérifie la configuration du serveur.';
    return 'Kora n’arrive pas à joindre les modèles IA pour le moment.';
  };

  // ============ Public ============
  add('GET', '/api/health', 'none', async () => ({ ok: true, time: new Date().toISOString() }));

  add('GET', '/api/config', 'none', async () => ({
    name: 'Kora',
    configured: missingConfig(cfg).length === 0,
    features: { files: r2.enabled },
    providers: router.status().filter((p) => p.enabled).map((p) => ({ id: p.id, label: p.label })),
  }));

  add('POST', '/api/auth/login', 'none', async (c) => {
    if (!allow(`login:${c.ip}`, cfg.limits.loginPerMinute)) throw new HttpError(429, 'Trop de tentatives. Réessaie dans une minute.');
    const email = clampStr(c.body.email, 200).toLowerCase();
    const password = typeof c.body.password === 'string' ? c.body.password.slice(0, 200) : '';
    if (!email || !password) throw new HttpError(400, 'Email et mot de passe requis');
    return auth.login(email, password);
  });

  add('POST', '/api/auth/refresh', 'none', async (c) => {
    if (!allow(`refresh:${c.ip}`, 30)) throw new HttpError(429, 'Trop de requêtes');
    const rt = typeof c.body.refresh_token === 'string' ? c.body.refresh_token.slice(0, 500) : '';
    if (!rt) throw new HttpError(400, 'refresh_token requis');
    return auth.refresh(rt);
  });

  // ============ Profil & réglages ============
  add('GET', '/api/me', 'user', async (c) => {
    const [profile, settings] = await Promise.all([auth.getProfile(c.user.id), getSettings(c.user.id)]);
    return { user: { id: c.user.id, email: c.user.email }, profile, settings };
  });

  add('PATCH', '/api/me', 'user', async (c) => {
    const name = clampStr(c.body.display_name, 60);
    if (!name) throw new HttpError(400, 'Nom invalide');
    const rows = await db.update('profiles', { id: eq(c.user.id) }, { display_name: name });
    auth.invalidateProfile(c.user.id);
    return rows[0];
  });

  add('PATCH', '/api/settings', 'user', async (c) => {
    const b = c.body;
    const patch = {};
    for (const k of ['auto_reply', 'notif', 'zen']) if (typeof b[k] === 'boolean') patch[k] = b[k];
    if (THEMES.includes(b.theme)) patch.theme = b.theme;
    if (MODELS.includes(b.model)) patch.model = b.model;
    if (Number.isInteger(b.retention_days) && b.retention_days >= 0 && b.retention_days <= 3650) patch.retention_days = b.retention_days;
    if (typeof b.tone === 'string' && b.tone.trim()) patch.tone = b.tone.trim().slice(0, 80);
    if (typeof b.availability === 'string') patch.availability = b.availability.trim().slice(0, 400);
    if (typeof b.busy_reason === 'string') {
      if (Object.prototype.hasOwnProperty.call(BUSY_REASONS, b.busy_reason)) patch.busy_reason = b.busy_reason;
      else if (b.busy_reason.startsWith('custom:')) {
        const txt = b.busy_reason.slice(7).replace(/[\[\]\n\r]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
        if (!txt) throw new HttpError(400, 'Écris ta situation (ex. « en train de manger »)');
        patch.busy_reason = `custom:${txt}`;
      }
    }
    if (Number.isInteger(b.game_minutes) && b.game_minutes >= 0 && b.game_minutes <= 720) { patch.game_until = b.game_minutes > 0 ? new Date(Date.now() + b.game_minutes * 60000).toISOString() : null; patch.busy_since = b.game_minutes > 0 ? new Date().toISOString() : null; patch.busy_auto = false; }
    if (!Object.keys(patch).length) throw new HttpError(400, 'Rien à modifier');
    await getSettings(c.user.id);
    patch.updated_at = new Date().toISOString();
    return (await db.update('settings', { user_id: eq(c.user.id) }, patch))[0];
  });

  // Mode occupé automatique : le téléphone signale qu'un jeu est ouvert (bail de 15 min renouvelé toutes les minutes) ou fermé.
  add('POST', '/api/busy/auto', 'any', async (c) => {
    const uid = c.user.id;
    const settings = await getSettings(uid);
    const now = Date.now();
    const active = settings.game_until && Date.parse(settings.game_until) > now;
    if (c.body.active === true) {
      if (active && !settings.busy_auto) return { ok: true, manual: true }; // un mode occupé choisi à la main n'est jamais écrasé
      const patch = { game_until: new Date(now + 15 * 60000).toISOString(), busy_reason: 'game', busy_auto: true, updated_at: new Date().toISOString() };
      if (!(active && settings.busy_auto)) patch.busy_since = new Date().toISOString();
      await db.update('settings', { user_id: eq(uid) }, patch);
      return { ok: true, active: true };
    }
    if (settings.busy_auto) {
      await db.update('settings', { user_id: eq(uid) }, { game_until: null, busy_since: null, busy_auto: false, updated_at: new Date().toISOString() });
    }
    return { ok: true, active: false };
  });

  // ============ Conversations ============
  add('GET', '/api/conversations', 'user', async (c) => {
    const rows = await db.list('conversations', {
      filters: { user_id: eq(c.user.id) }, order: 'updated_at.desc', limit: 200, select: 'id,title,created_at,updated_at',
    });
    return { conversations: rows };
  });

  add('POST', '/api/conversations', 'user', async (c) => {
    const title = clampStr(c.body.title, 120) || DEFAULT_TITLE;
    return (await db.insert('conversations', { user_id: c.user.id, title }))[0];
  });

  add('PATCH', '/api/conversations/:id', 'user', async (c) => {
    const title = clampStr(c.body.title, 120);
    if (!title) throw new HttpError(400, 'Titre invalide');
    const rows = await db.update('conversations', { id: eq(uuidParam(c.params.id)), user_id: eq(c.user.id) }, { title });
    if (!rows.length) throw new HttpError(404, 'Conversation introuvable');
    return rows[0];
  });

  add('DELETE', '/api/conversations/:id', 'user', async (c) => {
    const rows = await db.remove('conversations', { id: eq(uuidParam(c.params.id)), user_id: eq(c.user.id) });
    if (!rows.length) throw new HttpError(404, 'Conversation introuvable');
    return { ok: true };
  });

  add('GET', '/api/conversations/:id/messages', 'user', async (c) => {
    const id = uuidParam(c.params.id);
    const conv = await db.one('conversations', { filters: { id: eq(id), user_id: eq(c.user.id) } });
    if (!conv) throw new HttpError(404, 'Conversation introuvable');
    const rows = await db.list('messages', {
      filters: { conversation_id: eq(id), user_id: eq(c.user.id) }, order: 'created_at.asc', limit: 500,
    });
    return { conversation: conv, messages: rows };
  });

  // ============ Chat (streaming SSE) ============
  function sanitizeAttachments(list, userId) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const a of list.slice(0, 5)) {
      const key = typeof a.key === 'string' ? a.key : '';
      if (!key.startsWith(`${userId}/`) || key.includes('..') || key.length > 300) continue;
      out.push({ key, name: clampStr(a.name, 120) || 'fichier', type: clampStr(a.type, 100), size: Number(a.size) || 0 });
    }
    return out;
  }

  const TEXT_EXT = /\.(txt|md|csv|json|js|ts|py|html|css|xml|yml|yaml|log|sql|java|kt)$/i;

  async function buildUserContent(text, attachments) {
    if (!attachments.length || !r2.enabled) {
      const note = attachments.length ? `\n\n[Fichiers joints : ${attachments.map((a) => a.name).join(', ')}]` : '';
      return { content: text + note, hasImage: false };
    }
    const parts = [];
    let extra = '';
    let hasImage = false;
    for (const a of attachments) {
      try {
        if (a.type.startsWith('image/') && a.size <= 5 * 1024 * 1024) {
          const buf = await r2.fetchObject(a.key, 5 * 1024 * 1024);
          parts.push({ type: 'image_url', image_url: { url: `data:${a.type};base64,${buf.toString('base64')}` } });
          hasImage = true;
        } else if ((a.type.startsWith('text/') || a.type === 'application/json' || TEXT_EXT.test(a.name)) && a.size <= 300 * 1024) {
          const buf = await r2.fetchObject(a.key, 300 * 1024);
          extra += `\n\n--- Fichier « ${a.name} » ---\n${buf.toString('utf8').slice(0, 30000)}`;
        } else {
          extra += `\n\n[Fichier joint non lisible par Kora : ${a.name}]`;
        }
      } catch {
        extra += `\n\n[Fichier « ${a.name} » illisible]`;
      }
    }
    const full = text + extra;
    if (!hasImage) return { content: full, hasImage: false };
    return { content: [{ type: 'text', text: full || 'Décris cette image.' }, ...parts], hasImage: true };
  }

  async function generateTitle(userText, order) {
    try {
      const r = await completeWithFallback(router, order, [
        { role: 'system', content: TITLE_SYSTEM },
        { role: 'user', content: userText.slice(0, 500) },
      ], { maxTokens: 24, temperature: 0.3 });
      const t = r.text.replace(/["«»\n]/g, ' ').replace(/\s+/g, ' ').replace(/[.!]+$/, '').trim().slice(0, 60);
      if (t) return t;
    } catch { /* repli ci-dessous */ }
    return userText.replace(/\s+/g, ' ').slice(0, 40).trim() || DEFAULT_TITLE;
  }

  add('POST', '/api/chat', 'user', async (c) => {
    const { body, user, res } = c;
    if (!allow(`chat:${user.id}`, cfg.limits.chatPerMinute)) throw new HttpError(429, 'Doucement, trop de messages. Réessaie dans une minute.');
    const regenerate = body.regenerate === true;
    let text = clampStr(body.message, cfg.limits.maxMessageChars);
    let attachments = sanitizeAttachments(body.attachments, user.id);
    if (!regenerate && !text && !attachments.length) throw new HttpError(400, 'Message vide');

    // --- conversation ---
    let conv;
    let isNew = false;
    if (body.conversation_id) {
      conv = await db.one('conversations', { filters: { id: eq(uuidParam(body.conversation_id)), user_id: eq(user.id) } });
      if (!conv) throw new HttpError(404, 'Conversation introuvable');
    } else {
      if (regenerate) throw new HttpError(400, 'conversation_id requis');
      conv = (await db.insert('conversations', { user_id: user.id, title: DEFAULT_TITLE }))[0];
      isNew = true;
    }

    const [profile, settings] = await Promise.all([auth.getProfile(user.id), getSettings(user.id)]);

    // --- message utilisateur (ou régénération) ---
    let userMsg;
    if (regenerate) {
      const last = await db.list('messages', {
        filters: { conversation_id: eq(conv.id), user_id: eq(user.id) }, order: 'created_at.desc', limit: 2,
      });
      if (last[0] && last[0].role === 'assistant') await db.remove('messages', { id: eq(last[0].id), user_id: eq(user.id) });
      userMsg = last.find((m) => m.role === 'user');
      if (!userMsg) throw new HttpError(400, 'Rien à régénérer');
      text = userMsg.content;
      attachments = Array.isArray(userMsg.attachments) ? userMsg.attachments : [];
    } else {
      userMsg = (await db.insert('messages', {
        conversation_id: conv.id, user_id: user.id, role: 'user', content: text, attachments,
      }))[0];
    }

    // --- commandes /règle /ton ... ---
    let aiText = text;
    if (!regenerate) {
      const cmd = await runCommand(text, { db, userId: user.id });
      if (cmd && cmd.reply) {
        const saved = (await db.insert('messages', {
          conversation_id: conv.id, user_id: user.id, role: 'assistant', content: cmd.reply, model: 'kora',
        }))[0];
        const s = openSse(res, c.cors);
        s.send('meta', { conversation_id: conv.id, user_message_id: userMsg.id });
        s.send('token', { t: cmd.reply });
        s.send('done', { message_id: saved.id, provider: 'kora', command: true });
        if (isNew) {
          const title = text.slice(0, 40);
          await db.update('conversations', { id: eq(conv.id), user_id: eq(user.id) }, { title }).catch(() => {});
          s.send('title', { title });
        }
        s.end();
        c.streamed = true;
        return;
      }
      if (cmd && cmd.prompt) aiText = cmd.prompt;
    }

    // --- contexte pour l'IA ---
    const [rules, memories, history] = await Promise.all([
      db.list('rules', { filters: { user_id: eq(user.id) }, order: 'created_at.asc', limit: 30 }),
      db.list('memories', { filters: { user_id: eq(user.id) }, order: 'created_at.desc', limit: 20 }),
      db.list('messages', {
        filters: { conversation_id: eq(conv.id), user_id: eq(user.id) }, order: 'created_at.desc', limit: cfg.limits.historyMessages,
      }),
    ]);
    const msgs = history.reverse().map((m) => ({ role: m.role, content: String(m.content).slice(0, 6000) }));
    const built = await buildUserContent(aiText, attachments);
    const lastIdx = msgs.length - 1;
    if (lastIdx >= 0 && msgs[lastIdx].role === 'user') msgs[lastIdx].content = built.content;
    else msgs.push({ role: 'user', content: built.content });

    const system = chatSystemPrompt({
      name: profile.display_name, tone: settings.tone,
      rules: rules.map((r) => r.text), memories: memories.map((m) => m.content),
      now: localTimeString(cfg.tz),
    });
    const order = router.order({ choice: body.model || settings.model, hasImage: built.hasImage, text: aiText });
    if (!order.length) throw new HttpError(503, 'Aucun fournisseur IA configuré sur le serveur');

    // --- streaming ---
    const s = openSse(res, c.cors);
    c.streamed = true;
    s.send('meta', { conversation_id: conv.id, user_message_id: userMsg.id });
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(new Error('client')); });

    let provider = null;
    try {
      const r = await streamWithFallback(router, order, [{ role: 'system', content: system }, ...msgs],
        { signal: ac.signal }, (t) => s.send('token', { t }));
      provider = r.provider;
      const saved = (await db.insert('messages', {
        conversation_id: conv.id, user_id: user.id, role: 'assistant', content: r.text, model: provider.id,
      }))[0];
      s.send('done', { message_id: saved.id, provider: provider.id, model: provider.model });
    } catch (e) {
      if (e.partial) {
        const note = e.aborted ? '' : '\n\n_[réponse interrompue]_';
        await db.insert('messages', {
          conversation_id: conv.id, user_id: user.id, role: 'assistant', content: e.partial + note, model: e.provider ? e.provider.id : null,
        }).catch(() => {});
      }
      if (!e.aborted) {
        console.error('[chat]', e.message);
        s.send('error', { message: friendly(e) });
      }
    }

    // --- titre automatique (1er échange) ---
    if (!res.writableEnded && !regenerate && (isNew || conv.title === DEFAULT_TITLE) && provider) {
      const titleOrder = router.order({ choice: 'groq', text: '' });
      const title = await generateTitle(aiText, titleOrder.length ? titleOrder : order);
      await db.update('conversations', { id: eq(conv.id), user_id: eq(user.id) }, { title }).catch(() => {});
      s.send('title', { title });
    }
    s.end();
  });

  // ============ Contacts ============
  const contactFields = (b, partial) => {
    const out = {};
    if (!partial || b.name !== undefined) { const n = clampStr(b.name, 80); if (!n) throw new HttpError(400, 'Nom requis'); out.name = n; }
    if (b.app !== undefined) out.app = clampStr(b.app, 30) || 'WhatsApp';
    else if (!partial) out.app = 'WhatsApp';
    if (b.phone !== undefined) out.phone = clampStr(b.phone, 30) || null;
    if (typeof b.auto_reply === 'boolean') out.auto_reply = b.auto_reply;
    if (b.mode !== undefined) {
      const m = typeof b.mode === 'string' ? parseModes(b.mode) : null;
      if (!m) throw new HttpError(400, 'Mode inconnu');
      out.mode = m;
    }
    if (b.note !== undefined) out.note = clampStr(b.note, 200) || null;
    return out;
  };

  add('GET', '/api/contacts', 'user', async (c) => ({
    contacts: await db.list('contacts', { filters: { user_id: eq(c.user.id) }, order: 'created_at.asc', limit: 1000 }),
  }));

  add('POST', '/api/contacts', 'user', async (c) => {
    const row = { user_id: c.user.id, auto_reply: false, ...contactFields(c.body, false) };
    return (await db.insert('contacts', row))[0];
  });

  add('POST', '/api/contacts/bulk', 'user', async (c) => {
    // `apps` (liste) ou `app` (une seule) : un contact est créé pour chaque application choisie.
    const requested = Array.isArray(c.body.apps) ? c.body.apps : [c.body.app];
    const apps = [...new Set(requested.map((a) => clampStr(a, 30)).filter(Boolean))].slice(0, 6);
    if (!apps.length) apps.push('WhatsApp');
    const incoming = Array.isArray(c.body.contacts) ? c.body.contacts.slice(0, 500) : [];
    const existing = await db.list('contacts', { filters: { user_id: eq(c.user.id) }, select: 'name,app', limit: 5000 });
    const seen = new Set(existing.map((e) => `${normName(e.name)}|${normName(e.app)}`));
    const rows = [];
    for (const x of incoming) {
      const name = clampStr(x && x.name, 80);
      if (!name) continue;
      for (const app of apps) {
        const k = `${normName(name)}|${normName(app)}`;
        if (seen.has(k)) continue;
        seen.add(k);
        rows.push({ user_id: c.user.id, name, app, phone: clampStr(x.phone, 30) || null, auto_reply: false });
      }
    }
    if (!rows.length) return { added: 0 };
    const added = await db.insert('contacts', rows);
    return { added: added.length };
  });

  // Coupe la réponse automatique de tous les contacts (filtrable par application) : jamais l'inverse, par sécurité.
  add('POST', '/api/contacts/disable-all', 'user', async (c) => {
    const filters = { user_id: eq(c.user.id), auto_reply: eq('true') };
    const app = clampStr(c.body && c.body.app, 30);
    if (app) filters.app = eq(app);
    const rows = await db.update('contacts', filters, { auto_reply: false });
    return { disabled: rows.length };
  });

  add('PATCH', '/api/contacts/:id', 'user', async (c) => {
    const patch = contactFields(c.body, true);
    if (!Object.keys(patch).length) throw new HttpError(400, 'Rien à modifier');
    const rows = await db.update('contacts', { id: eq(uuidParam(c.params.id)), user_id: eq(c.user.id) }, patch);
    if (!rows.length) throw new HttpError(404, 'Contact introuvable');
    return rows[0];
  });

  add('DELETE', '/api/contacts/:id', 'user', async (c) => {
    const rows = await db.remove('contacts', { id: eq(uuidParam(c.params.id)), user_id: eq(c.user.id) });
    if (!rows.length) throw new HttpError(404, 'Contact introuvable');
    return { ok: true };
  });

  // ============ Tâches ============
  add('GET', '/api/tasks', 'user', async (c) => ({
    tasks: await db.list('tasks', { filters: { user_id: eq(c.user.id) }, order: 'created_at.desc', limit: 500 }),
  }));

  add('POST', '/api/tasks', 'user', async (c) => {
    const title = clampStr(c.body.title, 300);
    if (!title) throw new HttpError(400, 'Intitulé requis');
    const row = { user_id: c.user.id, title };
    if (c.body.due_at) { const d = Date.parse(c.body.due_at); if (!Number.isFinite(d)) throw new HttpError(400, 'Date invalide'); row.due_at = new Date(d).toISOString(); }
    return (await db.insert('tasks', row))[0];
  });

  add('PATCH', '/api/tasks/:id', 'user', async (c) => {
    const patch = {};
    if (typeof c.body.done === 'boolean') patch.done = c.body.done;
    if (typeof c.body.title === 'string' && c.body.title.trim()) patch.title = c.body.title.trim().slice(0, 300);
    if (['proposed', 'confirmed'].includes(c.body.status)) patch.status = c.body.status;
    if (c.body.due_at === null) patch.due_at = null;
    else if (c.body.due_at) { const d = Date.parse(c.body.due_at); if (!Number.isFinite(d)) throw new HttpError(400, 'Date invalide'); patch.due_at = new Date(d).toISOString(); }
    if (!Object.keys(patch).length) throw new HttpError(400, 'Rien à modifier');
    const rows = await db.update('tasks', { id: eq(uuidParam(c.params.id)), user_id: eq(c.user.id) }, patch);
    if (!rows.length) throw new HttpError(404, 'Tâche introuvable');
    return rows[0];
  });

  add('DELETE', '/api/tasks/:id', 'user', async (c) => {
    const rows = await db.remove('tasks', { id: eq(uuidParam(c.params.id)), user_id: eq(c.user.id) });
    if (!rows.length) throw new HttpError(404, 'Tâche introuvable');
    return { ok: true };
  });

  // ============ Règles & mémoire ============
  for (const [table, field, label, max] of [['rules', 'text', 'règle', 500], ['memories', 'content', 'souvenir', 1000]]) {
    add('GET', `/api/${table}`, 'user', async (c) => ({
      [table]: await db.list(table, { filters: { user_id: eq(c.user.id) }, order: 'created_at.asc', limit: 200 }),
    }));
    add('POST', `/api/${table}`, 'user', async (c) => {
      const v = clampStr(c.body[field], max);
      if (!v) throw new HttpError(400, `${label} vide`);
      return (await db.insert(table, { user_id: c.user.id, [field]: v }))[0];
    });
    add('DELETE', `/api/${table}/:id`, 'user', async (c) => {
      const rows = await db.remove(table, { id: eq(uuidParam(c.params.id)), user_id: eq(c.user.id) });
      if (!rows.length) throw new HttpError(404, 'Introuvable');
      return { ok: true };
    });
  }

  // ============ Accueil : stats & activité ============
  add('GET', '/api/stats', 'user', async (c) => {
    const uid = c.user.id;
    const [replied, tasks, contacts] = await Promise.all([
      db.list('activity', { filters: { user_id: eq(uid), status: eq('replied'), created_at: gte(startOfDayIso(cfg.tz)) }, select: 'id', limit: 1000 }),
      db.list('tasks', { filters: { user_id: eq(uid) }, select: 'id,done', limit: 1000 }),
      db.list('contacts', { filters: { user_id: eq(uid) }, select: 'id,auto_reply', limit: 1000 }),
    ]);
    const prov = router.status().filter((p) => p.enabled);
    const healthy = prov.filter((p) => p.healthy).length;
    return {
      replied_today: replied.length,
      tasks_open: tasks.filter((t) => !t.done).length,
      tasks_done: tasks.filter((t) => t.done).length,
      contacts_total: contacts.length,
      contacts_auto: contacts.filter((x) => x.auto_reply).length,
      system_percent: prov.length ? Math.round((100 * healthy) / prov.length) : 0,
      uptime_seconds: Math.round((Date.now() - startedAt) / 1000),
      providers: router.status().map(({ id, label, enabled, healthy: h }) => ({ id, label, enabled, healthy: h })),
    };
  });

  add('GET', '/api/activity', 'user', async (c) => {
    const limit = Math.min(Math.max(parseInt(c.query.get('limit') || '20', 10) || 20, 1), 100);
    return { activity: await db.list('activity', { filters: { user_id: eq(c.user.id) }, order: 'created_at.desc', limit }) };
  });

  // ============ Appareils (service d'arrière-plan Android) ============
  add('GET', '/api/devices', 'user', async (c) => ({
    devices: await db.list('devices', { filters: { user_id: eq(c.user.id) }, select: 'id,label,last_seen,created_at', order: 'created_at.desc', limit: 20 }),
  }));

  add('POST', '/api/devices', 'user', async (c) => {
    const existing = await db.list('devices', { filters: { user_id: eq(c.user.id) }, select: 'id', limit: 20 });
    if (existing.length >= 5) throw new HttpError(400, 'Maximum 5 appareils. Supprime-en un d’abord.');
    const token = auth.newDeviceToken();
    const label = clampStr(c.body.label, 60) || 'Téléphone';
    const row = (await db.insert('devices', { user_id: c.user.id, label, token_hash: sha256(token) }))[0];
    return { id: row.id, label: row.label, token }; // le jeton n'est montré qu'UNE fois
  });

  add('DELETE', '/api/devices/:id', 'user', async (c) => {
    const rows = await db.remove('devices', { id: eq(uuidParam(c.params.id)), user_id: eq(c.user.id) });
    if (!rows.length) throw new HttpError(404, 'Appareil introuvable');
    return { ok: true };
  });

  // Config légère pour le service Android (jeton appareil ou session)
  add('GET', '/api/device/config', 'any', async (c) => {
    const [settings, contacts] = await Promise.all([
      getSettings(c.user.id),
      db.list('contacts', { filters: { user_id: eq(c.user.id), auto_reply: eq('true') }, select: 'name,app,phone', limit: 1000 }),
    ]);
    return { auto_reply: settings.auto_reply, contacts, now: new Date().toISOString() };
  });

  // ============ Réponse automatique ============
  add('POST', '/api/autoreply', 'any', async (c) => {
    const uid = c.user.id;
    const app = clampStr(c.body.app, 30);
    const contactName = clampStr(c.body.contact, 120);
    const incoming = clampStr(c.body.text, 1000);
    if (!app || !contactName || !incoming) throw new HttpError(400, 'app, contact et text requis');
    if (!allow(`autoreply:${uid}`, 60)) throw new HttpError(429, 'Trop de réponses automatiques à la minute');

    const settings = await getSettings(uid);
    if (!settings.auto_reply) return { reply: null, status: 'off', reason: 'Réponse automatique désactivée' };

    const contacts = await db.list('contacts', { filters: { user_id: eq(uid) }, limit: 1000 });
    const n = normName(contactName);
    const d = digits(contactName);
    const contact = contacts.find((x) => normName(x.app) === normName(app)
      && (normName(x.name) === n || (d.length >= 8 && x.phone && digits(x.phone).endsWith(d.slice(-8)))));
    if (!contact || !contact.auto_reply) return { reply: null, status: 'unauthorized', reason: 'Contact non autorisé' };

    // Garde-fou anti-boucle (deux robots qui se répondent à l'infini)
    if (!allow(`ar-contact:${uid}:${contact.id}`, 12, 3_600_000)) {
      return { reply: null, status: 'throttled', reason: 'Trop de réponses à ce contact (anti-boucle)' };
    }

    const profile = await auth.getProfile(uid);
    const [rules, past] = await Promise.all([
      db.list('rules', { filters: { user_id: eq(uid) }, order: 'created_at.asc', limit: 30 }),
      db.list('activity', {
        filters: { user_id: eq(uid), contact_name: eq(contact.name), app: eq(contact.app) }, order: 'created_at.desc', limit: 6,
      }),
    ]);
    // Rendez-vous : activé par contact (mode « rdvask » = à valider par toi, « rdvauto » = confirmé automatiquement)
    const cmodes = String(contact.mode || '').split(',');
    const gameOn = cmodes.includes('game') && settings.game_until && Date.parse(settings.game_until) > Date.now();
    let alreadyTold = false;
    if (gameOn && settings.busy_since) {
      const sent = await db.list('activity', { filters: { user_id: eq(uid), status: eq('replied'), created_at: gte(settings.busy_since) }, select: 'contact_name,app', limit: 200 }).catch(() => []);
      alreadyTold = sent.some((a) => normName(a.contact_name) === normName(contact.name) && a.app === app);
    }
    const gameCtx = gameOn ? { alreadyTold, reason: settings.busy_reason || 'game', until: new Intl.DateTimeFormat('fr-FR', { timeZone: cfg.tz, hour: '2-digit', minute: '2-digit' }).format(new Date(settings.game_until)) } : null;
    let rdvCtx = null;
    if (cmodes.includes('rdvask') || cmodes.includes('rdvauto') || gameOn) {
      const nowMs = Date.now();
      const upcoming = (await db.list('tasks', { filters: { user_id: eq(uid) }, order: 'created_at.desc', limit: 200 }).catch(() => []))
        .filter((t) => t.due_at && !t.done && Date.parse(t.due_at) > nowMs && t.status !== 'refused')
        .sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at)).slice(0, 10)
        .map((t) => `${new Intl.DateTimeFormat('fr-FR', { timeZone: cfg.tz, dateStyle: 'full', timeStyle: 'short' }).format(new Date(t.due_at))}${t.status === 'proposed' ? ' (à valider)' : ''}`);
      const dayFmt = new Intl.DateTimeFormat('fr-FR', { timeZone: cfg.tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      const calendar = Array.from({ length: 15 }, (_, i) => `${i === 0 ? 'aujourd’hui' : i === 1 ? 'demain' : 'dans ' + i + ' jours'} = ${dayFmt.format(new Date(nowMs + i * 86400000))}`);
      rdvCtx = { auto: cmodes.includes('rdvauto') && !gameOn, availability: settings.availability || '', upcoming, calendar };
    }
    const msgs = [{
      role: 'system',
      content: autoReplySystemPrompt({
        name: profile.display_name, tone: settings.tone, rules: rules.map((r) => r.text),
        now: localTimeString(cfg.tz), contact: contact.name, mode: contact.mode, note: contact.note, teaseFirst: Math.random() < 0.25, rdv: rdvCtx, game: gameCtx,
      }),
    }];
    // Fusionne les messages consécutifs du même rôle (certains fournisseurs exigent l'alternance)
    const pushMsg = (role, content) => {
      const last = msgs[msgs.length - 1];
      if (last && last.role === role && role !== 'system') last.content += `\n${content}`;
      else msgs.push({ role, content });
    };
    const seenTexts = new Set();
    for (const p of past.reverse()) {
      if (p.status !== 'replied') continue;
      pushMsg('user', p.incoming); pushMsg('assistant', p.reply);
      seenTexts.add(p.incoming); seenTexts.add(p.reply);
    }
    // Contexte lu dans la notification (messages récents de la discussion), sans doublon avec l'historique
    const history = Array.isArray(c.body.history) ? c.body.history.slice(-8) : [];
    for (const m of history) {
      const text = clampStr(m && m.text, 300);
      if (!text || seenTexts.has(text)) continue;
      seenTexts.add(text);
      pushMsg(m.from === 'me' ? 'assistant' : 'user', text);
    }
    if (!(msgs[msgs.length - 1].role === 'user' && msgs[msgs.length - 1].content.endsWith(incoming))) pushMsg('user', incoming);

    const choice = settings.model && settings.model !== 'Auto' ? settings.model : 'groq';
    const order = router.order({ choice, text: incoming });
    if (!order.length) throw new HttpError(503, 'Aucun fournisseur IA configuré');

    let reply = null;
    let rdvOut = null;
    let noteOut = null;
    let status = 'replied';
    let providerId = null;
    try {
      const r = await completeWithFallback(router, order, msgs, { maxTokens: 500, temperature: /roast|libre|zero/.test(String(contact.mode || '')) ? 0.9 : 0.6 });
      providerId = r.provider.id;
      let out = r.text.replace(/^["«\s]+|["»\s]+$/g, '').slice(0, 500);
      // Mode libre : si le modèle se tait, on réessaie une fois en insistant (il est trop prudent par défaut)
      if ((!out || /\[NE_PAS_REPONDRE\]/i.test(out)) && /libre|zero/.test(String(contact.mode || ''))) {
        const retryMsgs = msgs.concat([{ role: 'user', content: '[Consigne de Kora : réponds maintenant par un vrai message court, naturel et dans le ton du mode libre. Ne réponds pas [NE_PAS_REPONDRE].]' }]);
        try {
          const r2 = await completeWithFallback(router, order, retryMsgs, { maxTokens: 500, temperature: 0.9 });
          out = r2.text.replace(/^["«\s]+|["»\s]+$/g, '').slice(0, 500);
        } catch (e2) { console.error('[autoreply] relance', e2.message); }
      }
      // Rendez-vous : on retire la ligne [RDV: …] du message envoyé et on crée la tâche
      if (rdvCtx) {
        const tag = /\[RDV:\s*(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})\s*(?:\|\s*([^\]]*))?\]/i.exec(out);
        if (tag) {
          out = out.replace(tag[0], '').replace(/[ \t]+\n/g, '\n').trim() || 'C’est noté.';
          const at = zonedToUtc(+tag[1], +tag[2], +tag[3], +tag[4], +tag[5], cfg.tz);
          if (Number.isFinite(at) && at > Date.now() && at < Date.now() + 180 * 86400000) {
            const motif = clampStr(tag[6] || '', 120);
            const clash = (await db.list('tasks', { filters: { user_id: eq(uid) }, order: 'created_at.desc', limit: 200 }).catch(() => []))
              .some((t) => t.due_at && !t.done && t.status !== 'refused' && Math.abs(Date.parse(t.due_at) - at) < 45 * 60000);
            const rdvStatus = rdvCtx.auto && !clash ? 'confirmed' : 'proposed';
            try {
              const [t] = await db.insert('tasks', {
                user_id: uid, title: `RDV avec ${contact.name}${motif ? ' — ' + motif : ''}`.slice(0, 300),
                due_at: new Date(at).toISOString(), status: rdvStatus, contact_name: contact.name,
              });
              rdvOut = { id: t.id, title: t.title, due_at: t.due_at, status: rdvStatus, conflict: clash };
            } catch (e) { console.error('[rdv] création impossible (colonnes SQL à ajouter ?)', e.message); }
          } else console.log('[rdv] date invalide ou hors limites, ignorée :', tag[0]);
        }
      }
      // Mode jeu : message laissé par le contact -> tâche avec le résumé
      if (gameCtx) {
        const m = /\[MSG(!?):\s*([^\]]+)\]/i.exec(out);
        if (m) {
          out = out.replace(m[0], '').replace(/[ \t]+\n/g, '\n').trim() || 'C’est noté, je lui transmets.';
          const summary = clampStr(m[2].trim(), 240);
          try {
            const [t] = await db.insert('tasks', { user_id: uid, title: `${m[1] ? '🚨 ' : '📩 '}${contact.name} : ${summary}`.slice(0, 300), status: 'confirmed', contact_name: contact.name });
            noteOut = { id: t.id, title: t.title, urgent: !!m[1] };
          } catch (e) { console.error('[jeu] tâche impossible', e.message); }
        }
      }
      if (!out || /\[NE_PAS_REPONDRE\]/i.test(out)) { status = 'skipped'; console.log(`[autoreply] pas de réponse (mode ${contact.mode}) pour « ${incoming.slice(0, 60)} »`); }
      else reply = out;
    } catch (e) {
      console.error('[autoreply]', e.message);
      status = 'error';
    }
    await db.insert('activity', {
      user_id: uid, app: contact.app, contact_name: contact.name, incoming, reply: reply || '', status, provider: providerId,
    }).catch((e) => console.error('[activity]', e.message));
    return { reply, status, provider: providerId, ...(rdvOut ? { rdv: rdvOut } : {}), ...(noteOut ? { note: noteOut } : {}) };
  });

  // ============ Fichiers (Cloudflare R2) ============
  add('POST', '/api/files/presign', 'user', async (c) => {
    if (!r2.enabled) throw new HttpError(503, 'Stockage de fichiers non configuré');
    const name = clampStr(c.body.name, 120) || 'fichier';
    const type = clampStr(c.body.type, 100) || 'application/octet-stream';
    const size = Number(c.body.size) || 0;
    if (size <= 0 || size > cfg.limits.maxFileBytes) throw new HttpError(400, `Fichier trop gros (max ${Math.round(cfg.limits.maxFileBytes / 1048576)} Mo)`);
    const safe = name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80);
    const key = `${c.user.id}/${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${safe}`;
    return { key, uploadUrl: r2.uploadUrl(key), headers: { 'Content-Type': type } };
  });

  const ownKey = (userId, key) => {
    if (typeof key !== 'string' || !key.startsWith(`${userId}/`) || key.includes('..')) throw new HttpError(403, 'Accès refusé');
    return key;
  };

  add('GET', '/api/files/url', 'user', async (c) => {
    if (!r2.enabled) throw new HttpError(503, 'Stockage de fichiers non configuré');
    return { url: r2.downloadUrl(ownKey(c.user.id, c.query.get('key'))) };
  });

  add('DELETE', '/api/files', 'user', async (c) => {
    if (!r2.enabled) throw new HttpError(503, 'Stockage de fichiers non configuré');
    await r2.remove(ownKey(c.user.id, c.query.get('key')));
    return { ok: true };
  });

  // ============ Données & stockage ============
  const retention = makeRetention({ db, r2 });
  add('GET', '/api/data/usage', 'user', async (c) => retention.usage(c.user.id));
  add('POST', '/api/data/purge', 'user', async (c) => {
    const target = String(c.body.target || '');
    if (!TARGETS.includes(target)) throw new HttpError(400, 'Cible invalide');
    const days = Number.isInteger(c.body.older_than_days) ? c.body.older_than_days : 0;
    if (days < 0 || days > 3650) throw new HttpError(400, 'Durée invalide');
    return { ok: true, deleted: await retention.purge(c.user.id, target, days) };
  });

  // ============ Administration (propriétaire) ============
  add('GET', '/api/admin/users', 'admin', async () => {
    const [users, profiles] = await Promise.all([auth.adminListUsers(), db.list('profiles', { limit: 500 })]);
    const byId = Object.fromEntries(profiles.map((p) => [p.id, p]));
    return { users: users.map((u) => ({ ...u, display_name: (byId[u.id] || {}).display_name, role: (byId[u.id] || {}).role })) };
  });

  add('POST', '/api/admin/users', 'admin', async (c) => {
    const email = clampStr(c.body.email, 200).toLowerCase();
    const password = typeof c.body.password === 'string' ? c.body.password : '';
    const display_name = clampStr(c.body.display_name, 60) || email.split('@')[0];
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Email invalide');
    if (password.length < 8) throw new HttpError(400, 'Mot de passe : 8 caractères minimum');
    return auth.adminCreateUser({ email, password, display_name });
  });

  // ============ Distribution ============
  async function handleApi(req, res, url, cors) {
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();
    const send = (status, obj) => {
      const body = JSON.stringify(obj);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors });
      res.end(body);
    };
    try {
      const route = routes.map((r) => ({ r, m: r.re.exec(url.pathname) })).find((x) => x.m && x.r.method === req.method);
      if (!route) {
        const pathMatch = routes.some((r) => r.re.test(url.pathname));
        throw new HttpError(pathMatch ? 405 : 404, pathMatch ? 'Méthode non autorisée' : 'Route inconnue');
      }
      const { r, m } = route;
      const params = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });

      if (!allow(`ip:${ip}`, cfg.limits.perMinute * 2)) throw new HttpError(429, 'Trop de requêtes');

      let user = null;
      if (r.mode !== 'none') {
        user = await auth.authenticate(req);
        if (!user) throw new HttpError(401, 'Non connecté', 'unauthenticated');
        if (r.mode !== 'any' && user.via === 'device') throw new HttpError(403, 'Ce jeton appareil ne peut pas faire ça');
        if (!allow(`u:${user.id}`, cfg.limits.perMinute)) throw new HttpError(429, 'Trop de requêtes');
        if (r.mode === 'admin') {
          const p = await auth.getProfile(user.id);
          if (p.role !== 'admin') throw new HttpError(403, 'Réservé au propriétaire');
        }
      }
      const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : {};
      const c = { req, res, user, params, body, query: url.searchParams, ip, cors, streamed: false };
      const out = await r.handler(c);
      if (!c.streamed) send(200, out === undefined ? { ok: true } : out);
    } catch (e) {
      if (res.headersSent) { try { res.end(); } catch { /* déjà fermé */ } return; }
      if (e instanceof HttpError) return send(e.status, { error: e.message, code: e.code });
      console.error('[api]', req.method, url.pathname, e && e.message);
      send(500, { error: 'Erreur interne' });
    }
  }

  async function serveStatic(req, res, url, headers) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, headers); return res.end(); }
    const root = path.resolve(cfg.webRoot);
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400, headers); return res.end(); }
    if (rel.includes('\0') || rel.split('/').some((seg) => seg.startsWith('.'))) { res.writeHead(404, headers); return res.end('Introuvable'); }
    let file = path.resolve(path.join(root, rel));
    if (file !== root && !file.startsWith(root + path.sep)) { res.writeHead(403, headers); return res.end(); }
    let st = await fs.promises.stat(file).catch(() => null);
    if (st && st.isDirectory()) { file = path.join(file, 'index.html'); st = await fs.promises.stat(file).catch(() => null); }
    if (!st) {
      if (path.extname(rel)) { res.writeHead(404, headers); return res.end('Introuvable'); }
      file = path.join(root, 'index.html');
      st = await fs.promises.stat(file).catch(() => null);
      if (!st) { res.writeHead(404, headers); return res.end('Interface introuvable'); }
    }
    const ext = path.extname(file).toLowerCase();
    const isHtml = ext === '.html';
    const cache = isHtml ? 'no-cache' : /\.(js|css)$/.test(ext) ? 'public, max-age=60' : 'public, max-age=86400';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': cache,
      ...(isHtml ? { 'Content-Security-Policy': CSP } : {}), ...headers,
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const base = {
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
    };
    const cors = corsHeaders(req);
    for (const [k, v] of Object.entries(base)) res.setHeader(k, v);
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'Access-Control-Max-Age': '86400' }); return res.end(); }
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400); return res.end(); }
    if (url.pathname.startsWith('/api/')) return handleApi(req, res, url, cors);
    return serveStatic(req, res, url, base).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  });
  server.requestTimeout = 0; // les flux SSE peuvent durer
  server.headersTimeout = 30_000;

  // Option : s'auto-pinger pour que l'offre gratuite de Render ne s'endorme pas
  let timer = null; let purgeTimer = null; let firstPurge = null;
  const origListen = server.listen.bind(server);
  server.listen = (...args) => {
    if (cfg.keepAwake && cfg.publicUrl) {
      timer = setInterval(() => { fetch(`${cfg.publicUrl}/api/health`).catch(() => {}); }, 10 * 60_000);
      timer.unref();
    }
    // Purge automatique quotidienne (selon la rétention choisie par chaque utilisateur)
    purgeTimer = setInterval(() => { retention.runAuto((m) => console.warn(m)).catch(() => {}); }, 24 * 3600_000);
    purgeTimer.unref();
    firstPurge = setTimeout(() => { retention.runAuto((m) => console.warn(m)).catch(() => {}); }, 5 * 60_000);
    firstPurge.unref();
    return origListen(...args);
  };
  server.on('close', () => { if (timer) clearInterval(timer); clearInterval(purgeTimer); clearTimeout(firstPurge); });

  return { server, router, db, auth, r2, cfg, retention };
}

module.exports = { createApp };
