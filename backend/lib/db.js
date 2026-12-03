'use strict';

class DbError extends Error {
  constructor(status, body) {
    super(`DB ${status}: ${typeof body === 'string' ? body : JSON.stringify(body)}`);
    this.status = status;
    this.body = body;
  }
}

// Petit client PostgREST (Supabase) sans dépendance. Utilise la clé service_role :
// TOUTES les requêtes doivent donc filtrer par user_id (voir routes).
function makeDb(cfg) {
  const base = `${cfg.supabase.url}/rest/v1`;

  async function call(method, table, { filters, order, limit, select, body, prefer } = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(filters || {})) qs.append(k, v);
    if (order) qs.set('order', order);
    if (limit) qs.set('limit', String(limit));
    if (select) qs.set('select', select);
    const url = `${base}/${table}${qs.toString() ? '?' + qs.toString() : ''}`;
    const headers = {
      apikey: cfg.supabase.service,
      Authorization: `Bearer ${cfg.supabase.service}`,
      'Content-Type': 'application/json',
    };
    if (prefer) headers.Prefer = prefer;
    const res = await fetch(url, {
      method, headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch { data = text; } }
    if (!res.ok) throw new DbError(res.status, data);
    return data;
  }

  const needFilters = (f) => {
    if (!f || !Object.keys(f).length) throw new Error('Filtre obligatoire pour update/delete');
  };

  return {
    list: (table, o) => call('GET', table, o),
    async one(table, o) {
      const r = await call('GET', table, { ...o, limit: 1 });
      return (r && r[0]) || null;
    },
    insert: (table, rows) => call('POST', table, { body: rows, prefer: 'return=representation' }),
    update(table, filters, patch) {
      needFilters(filters);
      return call('PATCH', table, { filters, body: patch, prefer: 'return=representation' });
    },
    remove(table, filters) {
      needFilters(filters);
      return call('DELETE', table, { filters, prefer: 'return=representation' });
    },
  };
}

module.exports = { makeDb, DbError };
