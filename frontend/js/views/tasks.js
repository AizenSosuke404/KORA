import * as api from '../api.js';
import { h, icon, toast } from '../ui.js';

export function mountTasks(root, params = {}) {
  let tasks = [];
  let filter = 'open';
  let alive = true;

  const sub = h('p', { class: 'vs' });
  const list = h('div', { class: 'list' });
  const input = h('input', { class: 'input', placeholder: 'Nouvelle tâche…', maxlength: '300', autocomplete: 'off', 'aria-label': 'Nouvelle tâche' });
  const tabs = h('div', { class: 'chips' });

  function paintTabs() {
    tabs.replaceChildren(...[['open', 'En cours'], ['done', 'Terminées'], ['all', 'Toutes']].map(([k, label]) =>
      h('button', { class: 'chip' + (filter === k ? ' on' : ''), type: 'button', 'aria-pressed': String(filter === k), onClick: () => { filter = k; paintTabs(); paint(); } }, label)));
  }

  function paint() {
    const open = tasks.filter((t) => !t.done).length;
    sub.textContent = `${open} en cours · ${tasks.length - open} terminée${tasks.length - open > 1 ? 's' : ''}`;
    const shown = tasks.filter((t) => filter === 'all' || (filter === 'done' ? t.done : !t.done));
    if (!shown.length) {
      list.replaceChildren(h('div', { class: 'empty' }, icon('task', 'big'),
        h('p', {}, filter === 'done' ? 'Aucune tâche terminée.' : 'Rien à faire. Profites-en !')));
      return;
    }
    list.replaceChildren(...shown.map((t) => h('div', { class: 'glow' }, h('div', { class: 'panel' }, h('div', { class: 'panel-in task' },
      h('button', {
        class: 'check' + (t.done ? ' on' : ''), type: 'button', role: 'checkbox', 'aria-checked': String(t.done), 'aria-label': t.done ? 'Marquer comme à faire' : 'Marquer comme terminée',
        onClick: async () => {
          const next = !t.done; t.done = next; paint();
          try { await api.patch(`/api/tasks/${t.id}`, { done: next }); } catch (e) { t.done = !next; paint(); toast(e.message, 'error'); }
        },
      }, t.done ? icon('check') : null),
      h('span', { class: 'grow' + (t.done ? ' done' : '') }, t.title),
      h('button', {
        class: 'icon-btn', type: 'button', 'aria-label': 'Supprimer la tâche', onClick: async () => {
          const keep = tasks;
          tasks = tasks.filter((x) => x.id !== t.id); paint();
          try { await api.del(`/api/tasks/${t.id}`); } catch (e) { tasks = keep; paint(); toast(e.message, 'error'); }
        },
      }, icon('trash')))))));
  }

  async function add() {
    const title = input.value.trim();
    if (!title) return;
    input.value = '';
    try { const t = await api.post('/api/tasks', { title }); tasks.unshift(t); filter = filter === 'done' ? 'open' : filter; paintTabs(); paint(); } catch (e) { input.value = title; toast(e.message, 'error'); }
  }

  root.replaceChildren(h('section', { class: 'view' },
    h('h1', { class: 'vh' }, 'Tâches'), sub, tabs, list,
    h('form', { class: 'composer-lite sticky', onSubmit: (e) => { e.preventDefault(); add(); } },
      input, h('button', { class: 'send-btn', type: 'submit', 'aria-label': 'Ajouter la tâche' }, icon('plus')))));
  paintTabs(); paint();
  api.get('/api/tasks').then((r) => { tasks = r.tasks; if (alive) paint(); }).catch((e) => toast(e.message, 'error'));
  if (params.focusInput) setTimeout(() => input.focus(), 150);
  return () => { alive = false; };
}
