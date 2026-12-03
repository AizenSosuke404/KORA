'use strict';
const { eq, lt } = require('./util');

// Suppression de données pour libérer l'espace (Supabase gratuit = 500 Mo). Les fichiers R2 joints aux
// messages supprimés sont effacés aussi (au mieux : une erreur R2 n'empêche pas la purge).
const TARGETS = ['activity', 'chats', 'tasks_done'];

function cutoffIso(days) {
  return new Date(days > 0 ? Date.now() - days * 86400000 : Date.now() + 60000).toISOString();
}

function makeRetention({ db, r2 }) {
  async function removeFiles(userId, cutoff) {
    if (!r2.enabled) return 0;
    const msgs = await db.list('messages', { filters: { user_id: eq(userId), created_at: lt(cutoff) }, select: 'attachments', limit: 1000 });
    let n = 0;
    for (const m of msgs) {
      for (const a of Array.isArray(m.attachments) ? m.attachments : []) {
        if (a && typeof a.key === 'string' && a.key.startsWith(`${userId}/`) && !a.key.includes('..')) {
          try { await r2.remove(a.key); n++; } catch { /* au mieux */ }
        }
      }
    }
    return n;
  }

  async function purge(userId, target, days) {
    if (!TARGETS.includes(target)) throw new Error('Cible inconnue');
    const cutoff = cutoffIso(days);
    if (target === 'activity') {
      const r = await db.remove('activity', { user_id: eq(userId), created_at: lt(cutoff) });
      return { activity: r.length };
    }
    if (target === 'tasks_done') {
      const r = await db.remove('tasks', { user_id: eq(userId), done: eq('true'), created_at: lt(cutoff) });
      return { tasks: r.length };
    }
    const files = await removeFiles(userId, cutoff);
    const msgs = await db.remove('messages', { user_id: eq(userId), created_at: lt(cutoff) });
    const convs = await db.remove('conversations', { user_id: eq(userId), updated_at: lt(cutoff) });
    return { conversations: convs.length, messages: msgs.length, files };
  }

  async function usage(userId) {
    const ids = (t, extra = {}) => db.list(t, { filters: { user_id: eq(userId), ...extra }, select: 'id', limit: 10000 });
    const [conversations, messages, activity, tasks, att] = await Promise.all([
      ids('conversations'), ids('messages'), ids('activity'), ids('tasks', { done: eq('true') }),
      db.list('messages', { filters: { user_id: eq(userId) }, select: 'attachments', limit: 10000 }),
    ]);
    const files = att.reduce((n, m) => n + (Array.isArray(m.attachments) ? m.attachments.length : 0), 0);
    return { conversations: conversations.length, messages: messages.length, activity: activity.length, tasks_done: tasks.length, files };
  }

  // Purge automatique : pour chaque utilisateur ayant une durée de rétention > 0
  async function runAuto(log = () => {}) {
    const rows = await db.list('settings', { filters: { retention_days: 'gt.0' }, select: 'user_id,retention_days', limit: 500 });
    for (const s of rows) {
      try {
        await purge(s.user_id, 'chats', s.retention_days);
        await purge(s.user_id, 'activity', s.retention_days);
      } catch (e) { log(`purge auto ${s.user_id}: ${e.message}`); }
    }
    return rows.length;
  }

  return { purge, usage, runAuto };
}

module.exports = { makeRetention, TARGETS };
