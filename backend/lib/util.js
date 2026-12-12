'use strict';
const crypto = require('node:crypto');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const eq = (v) => 'eq.' + v;
const gte = (v) => 'gte.' + v;
const lt = (v) => 'lt.' + v;

function clampStr(v, max) {
  if (typeof v !== 'string') return '';
  return v.trim().slice(0, max);
}

class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function tzParts(date, tz) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const o = {};
  for (const p of f.formatToParts(date)) o[p.type] = p.value;
  return o;
}

// Minuit « local » (fuseau tz) exprimé en ISO UTC.
function startOfDayIso(tz, now = new Date()) {
  const o = tzParts(now, tz);
  const localMs = Date.UTC(+o.year, +o.month - 1, +o.day, +o.hour, +o.minute, +o.second);
  const nowS = Math.floor(now.getTime() / 1000) * 1000;
  const offset = localMs - nowS;
  return new Date(Date.UTC(+o.year, +o.month - 1, +o.day) - offset).toISOString();
}

function localTimeString(tz, now = new Date()) {
  return new Intl.DateTimeFormat('fr-FR', { timeZone: tz, dateStyle: 'full', timeStyle: 'short' }).format(now);
}

// Heure « murale » (AAAA-MM-JJ HH:MM dans le fuseau tz) -> instant UTC (ms). Gère les fuseaux à décalage non nul.
function zonedToUtc(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess));
  const g = (t) => Number(parts.find((x) => x.type === t).value);
  const asLocal = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'));
  return guess - (asLocal - guess);
}

// Limiteur de débit en mémoire (fenêtre glissante).
function makeLimiter() {
  const hits = new Map();
  return function allow(key, max, windowMs = 60000) {
    const now = Date.now();
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) { hits.set(key, arr); return false; }
    arr.push(now);
    hits.set(key, arr);
    if (hits.size > 5000) {
      for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > windowMs) hits.delete(k);
    }
    return true;
  };
}

const normName = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const digits = (s) => String(s || '').replace(/\D+/g, '');

module.exports = { isUuid, sha256, eq, gte, lt, clampStr, HttpError, startOfDayIso, localTimeString, zonedToUtc, makeLimiter, normName, digits };
