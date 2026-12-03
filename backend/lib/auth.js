'use strict';
const crypto = require('node:crypto');
const { sha256, eq, HttpError } = require('./util');

const DEVICE_PREFIX = 'kora_dev_';

function makeAuth(cfg, db) {
  const jwtCache = new Map(); // sha256(token) -> { user, exp }
  const profileCache = new Map(); // userId -> { profile, exp }
  const lastSeen = new Map(); // deviceId -> ts

  async function sb(path, { method = 'GET', headers = {}, body } = {}) {
    const res = await fetch(cfg.supabase.url + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { ok: res.ok, status: res.status, data };
  }

  async function verifyJwt(token) {
    const key = sha256(token);
    const hit = jwtCache.get(key);
    if (hit && hit.exp > Date.now()) return hit.user;
    const r = await sb('/auth/v1/user', { headers: { apikey: cfg.supabase.anon, Authorization: `Bearer ${token}` } });
    if (!r.ok || !r.data || !r.data.id) return null;
    const user = { id: r.data.id, email: r.data.email || '' };
    jwtCache.set(key, { user, exp: Date.now() + 60_000 });
    if (jwtCache.size > 500) {
      const now = Date.now();
      for (const [k, v] of jwtCache) if (v.exp < now) jwtCache.delete(k);
    }
    return user;
  }

  async function verifyDevice(token) {
    const row = await db.one('devices', { filters: { token_hash: eq(sha256(token)) } });
    if (!row) return null;
    const now = Date.now();
    if (now - (lastSeen.get(row.id) || 0) > 5 * 60_000) {
      lastSeen.set(row.id, now);
      db.update('devices', { id: eq(row.id) }, { last_seen: new Date(now).toISOString() }).catch(() => {});
    }
    return { id: row.user_id, email: '', deviceId: row.id };
  }

  // Retourne { id, email, via: 'jwt'|'device' } ou null
  async function authenticate(req) {
    const h = req.headers.authorization || '';
    const m = /^Bearer\s+(.+)$/i.exec(h);
    if (!m) return null;
    const token = m[1].trim();
    if (token.startsWith(DEVICE_PREFIX)) {
      const u = await verifyDevice(token);
      return u ? { ...u, via: 'device' } : null;
    }
    const u = await verifyJwt(token);
    return u ? { ...u, via: 'jwt' } : null;
  }

  async function login(email, password) {
    const r = await sb('/auth/v1/token?grant_type=password', {
      method: 'POST', headers: { apikey: cfg.supabase.anon }, body: { email, password },
    });
    if (!r.ok) {
      // On journalise la vraie raison (visible dans les Logs Render) sans jamais afficher le mot de passe.
      const d = r.data || {};
      const code = d.error_code || d.error || d.code || '';
      console.error(`[kora] connexion refusée par Supabase : HTTP ${r.status} ${code} ${d.msg || d.message || d.error_description || ''}`.trim());
      if (code === 'email_not_confirmed') throw new HttpError(401, 'Email non confirmé : confirme le compte dans Supabase (Authentication → Users)');
      if (r.status === 400 || r.status === 401 || r.status === 422) throw new HttpError(401, 'Email ou mot de passe incorrect');
      throw new HttpError(502, 'Connexion à Supabase impossible : vérifie SUPABASE_URL et SUPABASE_ANON_KEY dans Render');
    }
    return tokens(r.data);
  }

  async function refresh(refreshToken) {
    const r = await sb('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST', headers: { apikey: cfg.supabase.anon }, body: { refresh_token: refreshToken },
    });
    if (!r.ok) throw new HttpError(401, 'Session expirée, reconnecte-toi');
    return tokens(r.data);
  }

  function tokens(d) {
    return {
      access_token: d.access_token,
      refresh_token: d.refresh_token,
      expires_at: d.expires_at || Math.floor(Date.now() / 1000) + (d.expires_in || 3600),
      user: { id: d.user && d.user.id, email: d.user && d.user.email },
    };
  }

  async function adminCreateUser({ email, password, display_name }) {
    const r = await sb('/auth/v1/admin/users', {
      method: 'POST',
      headers: { ...cfg.supabase.serviceHeaders },
      body: { email, password, email_confirm: true, user_metadata: { display_name } },
    });
    if (!r.ok) {
      const msg = (r.data && (r.data.msg || r.data.message || r.data.error_description)) || 'Création impossible';
      throw new HttpError(r.status === 422 ? 409 : 400, msg);
    }
    return { id: r.data.id, email: r.data.email };
  }

  async function adminListUsers() {
    const r = await sb('/auth/v1/admin/users?per_page=200', {
      headers: { ...cfg.supabase.serviceHeaders },
    });
    if (!r.ok) throw new HttpError(502, 'Impossible de lister les utilisateurs');
    const users = Array.isArray(r.data) ? r.data : (r.data && r.data.users) || [];
    return users.map((u) => ({ id: u.id, email: u.email, created_at: u.created_at, last_sign_in_at: u.last_sign_in_at }));
  }

  async function getProfile(userId) {
    const hit = profileCache.get(userId);
    if (hit && hit.exp > Date.now()) return hit.profile;
    let profile = await db.one('profiles', { filters: { id: eq(userId) } });
    if (!profile) {
      // Compte antérieur au schéma : on crée un profil basique (jamais admin automatiquement)
      const rows = await db.insert('profiles', { id: userId, display_name: 'Utilisateur', role: 'user' });
      profile = rows[0];
    }
    profileCache.set(userId, { profile, exp: Date.now() + 30_000 });
    return profile;
  }

  const invalidateProfile = (userId) => profileCache.delete(userId);

  function newDeviceToken() {
    return DEVICE_PREFIX + crypto.randomBytes(32).toString('base64url');
  }

  return { authenticate, login, refresh, adminCreateUser, adminListUsers, getProfile, invalidateProfile, newDeviceToken, DEVICE_PREFIX };
}

module.exports = { makeAuth, DEVICE_PREFIX };
