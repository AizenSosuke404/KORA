// Pont vers les fonctions natives Android (plugin Capacitor « Kora »).
// Dans un navigateur ordinaire, tout est désactivé proprement (available === false).

const cap = window.Capacitor;
const isNative = !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
// Selon la façon dont Capacitor est injecté dans la page, `registerPlugin` peut manquer : on essaie 3 chemins.
function makePlugin() {
  if (!isNative) return null;
  if (typeof cap.registerPlugin === 'function') { try { return cap.registerPlugin('Kora'); } catch { /* on essaie la suite */ } }
  if (cap.Plugins && cap.Plugins.Kora) return cap.Plugins.Kora;
  if (typeof cap.nativePromise === 'function') {
    return new Proxy({}, { get: (_, m) => (m === 'then' ? undefined : (args) => cap.nativePromise('Kora', String(m), args || {})) });
  }
  return null;
}
const plugin = makePlugin();

async function call(method, args) {
  if (!plugin) throw new Error('Disponible uniquement dans l’app Android');
  return plugin[method](args || {});
}

export const native = {
  available: isNative,

  // { notificationAccess, overlay, contacts, microphone, postNotifications, batteryUnrestricted, serviceRunning, overlayEnabled, deviceLinked }
  async status() {
    if (!plugin) return null;
    try { return await plugin.status(); } catch { return null; }
  },
  openNotificationAccess: () => call('openNotificationAccess'),
  openOverlaySettings: () => call('openOverlaySettings'),
  openBatterySettings: () => call('openBatterySettings'),
  openAppSettings: () => call('openAppSettings'),
  requestContacts: () => call('requestContacts'),
  requestMicrophone: () => call('requestMicrophone'),
  requestPostNotifications: () => call('requestPostNotifications'),

  // Service d'arrière-plan : lit les notifications et répond via le backend
  startService: () => call('startService'),
  stopService: () => call('stopService'),
  setOverlay: (enabled) => call('setOverlay', { enabled }),

  // Journal de diagnostic du service (lignes de texte, la plus ancienne d'abord)
  async logs() {
    if (!plugin) return [];
    try { return (await plugin.logs()).logs || []; } catch { return []; }
  },
  clearLogs: () => call('clearLogs'),

  // Apps de messagerie compatibles : [{ name, installed, enabled }]
  async apps() {
    if (!plugin) return [];
    try { return (await plugin.apps()).apps || []; } catch { return []; }
  },

  // { backendUrl, deviceToken?, autoReply, contacts:[{name,app,phone}], apps:{ WhatsApp:true, SMS:false } }
  syncConfig: (cfg) => call('syncConfig', cfg),

  // Mode occupé automatique (jeu ouvert) : accès « statistiques d'utilisation », liste des jeux, config
  openUsageAccess: () => call('openUsageAccess'),
  async gameApps() { if (!plugin) return []; try { return (await plugin.gameApps()).apps || []; } catch { return []; } },
  syncGame: (cfg) => call('syncGame', cfg),

  // Rappels de rendez-vous : [{ id, at (ms), title }] — le téléphone programme une alarme pour chacun
  syncReminders: (items) => call('syncReminders', { items }),

  async pickContacts() {
    if (plugin) return (await plugin.pickContacts()).contacts || [];
    if (navigator.contacts && navigator.contacts.select) {
      const r = await navigator.contacts.select(['name', 'tel'], { multiple: true });
      return r.map((c) => ({ name: (c.name && c.name[0]) || '', phone: (c.tel && c.tel[0]) || '' })).filter((c) => c.name);
    }
    return null; // non supporté
  },
};

// ---- Dictée vocale ----
const WebSR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const voice = {
  supported: isNative || !!WebSR,

  // Retourne { stop(), result: Promise<string> }
  listen({ lang = 'fr-FR', onPartial } = {}) {
    if (plugin) {
      const result = plugin.speech({ lang }).then((r) => (r && r.text) || '');
      return { stop() { plugin.stopSpeech && plugin.stopSpeech().catch(() => {}); }, result };
    }
    if (!WebSR) return { stop() {}, result: Promise.reject(new Error('Dictée non supportée sur ce navigateur')) };
    const rec = new WebSR();
    rec.lang = lang; rec.interimResults = true; rec.continuous = false;
    let finalText = '';
    const result = new Promise((resolve, reject) => {
      rec.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const t = e.results[i][0].transcript;
          if (e.results[i].isFinal) finalText += t; else interim += t;
        }
        if (onPartial) onPartial((finalText + interim).trim());
      };
      rec.onerror = (e) => (e.error === 'no-speech' || e.error === 'aborted' ? resolve(finalText.trim()) : reject(new Error(e.error === 'not-allowed' ? 'Micro refusé' : `Dictée : ${e.error}`)));
      rec.onend = () => resolve(finalText.trim());
    });
    rec.start();
    return { stop() { try { rec.stop(); } catch { /* ignoré */ } }, result };
  },
};

// ---- Lecture à voix haute ----
export const tts = {
  supported: 'speechSynthesis' in window,
  speak(text, lang = 'fr-FR') {
    if (!tts.supported) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text.replace(/[*_`#>]/g, ''));
    u.lang = lang;
    speechSynthesis.speak(u);
  },
  stop() { if (tts.supported) speechSynthesis.cancel(); },
  get speaking() { return tts.supported && speechSynthesis.speaking; },
};
