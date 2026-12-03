import * as api from '../api.js';
import { h, icon } from '../ui.js';
import { state } from '../state.js';

export function mountLogin(root, { onDone }) {
  const err = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const email = h('input', { class: 'input', type: 'email', name: 'email', autocomplete: 'username', inputmode: 'email', placeholder: 'Email', required: true, autocapitalize: 'none' });
  const pass = h('input', { class: 'input', type: 'password', name: 'password', autocomplete: 'current-password', placeholder: 'Mot de passe', required: true });
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, 'Se connecter');
  const warn = state.config && state.config.configured === false
    ? h('p', { class: 'notice warn' }, 'Le serveur n’est pas encore entièrement configuré (clés Supabase ou IA manquantes). Vois le guide de déploiement.')
    : null;

  const form = h('form', {
    class: 'login-card stack', onSubmit: async (e) => {
      e.preventDefault();
      err.hidden = true; btn.disabled = true; btn.textContent = 'Connexion…';
      try {
        await api.login(email.value.trim(), pass.value);
        await onDone();
      } catch (ex) {
        err.textContent = ex.message || 'Connexion impossible';
        err.hidden = false;
        btn.disabled = false; btn.textContent = 'Se connecter';
      }
    },
  },
  h('div', { class: 'login-logo' }, h('img', { src: 'assets/logo-512.png', alt: '', width: 120, height: 120 })),
  h('h1', { class: 'login-title' }, 'Kora'),
  h('p', { class: 'muted center' }, 'Ton assistant personnel privé'),
  warn, email, pass, err, btn,
  h('p', { class: 'muted small center' }, icon('shield'), ' Accès sur invitation uniquement. Demande un compte au propriétaire.'));

  root.replaceChildren(h('main', { class: 'login' }, form));
  setTimeout(() => email.focus(), 50);
  return () => {};
}
