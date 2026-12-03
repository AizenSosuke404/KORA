'use strict';
const { eq } = require('./util');

const HELP = [
  'Commandes disponibles :',
  '• /règle <texte> — ajoute une règle que Kora doit respecter',
  '• /ton <texte> — change le ton (ex. /ton décontracté, comme un pote)',
  '• /mémoire <texte> — demande à Kora de retenir une information',
  '• /tâche <texte> — ajoute une tâche',
  '• /blague — une petite blague',
  '• /nouveau — démarre une nouvelle conversation',
].join('\n');

const strip = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Retourne null (pas une commande), { reply } (réponse directe) ou { prompt } (à envoyer à l'IA)
async function runCommand(text, { db, userId }) {
  const m = /^\/([A-Za-zÀ-ÿ]+)\s*([\s\S]*)$/.exec(String(text).trim());
  if (!m) return null;
  const name = strip(m[1]);
  const arg = m[2].trim();

  switch (name) {
    case 'regle': {
      if (!arg) return { reply: 'Donne-moi la règle après /règle. Exemple : /règle ne jamais répondre la nuit.' };
      await db.insert('rules', { user_id: userId, text: arg.slice(0, 500) });
      return { reply: `Règle enregistrée : « ${arg.slice(0, 500)} ». Tu la retrouves dans Paramètres.` };
    }
    case 'ton': {
      if (!arg) return { reply: 'Dis-moi quel ton après /ton. Exemple : /ton pro et concis.' };
      await db.update('settings', { user_id: eq(userId) }, { tone: arg.slice(0, 80), updated_at: new Date().toISOString() });
      return { reply: `Ton noté : ${arg.slice(0, 80)}.` };
    }
    case 'memoire':
    case 'retiens': {
      if (!arg) return { reply: 'Dis-moi quoi retenir après /mémoire.' };
      await db.insert('memories', { user_id: userId, content: arg.slice(0, 1000) });
      return { reply: 'C’est noté, je m’en souviendrai.' };
    }
    case 'tache': {
      if (!arg) return { reply: 'Donne-moi l’intitulé après /tâche.' };
      await db.insert('tasks', { user_id: userId, title: arg.slice(0, 300) });
      return { reply: `Tâche ajoutée : « ${arg.slice(0, 300)} ».` };
    }
    case 'blague':
      return { prompt: 'Raconte-moi une blague courte et drôle, différente à chaque fois.' };
    case 'aide':
    case 'help':
      return { reply: HELP };
    default:
      return null; // inconnue : traitée comme un message normal
  }
}

module.exports = { runCommand, HELP };
