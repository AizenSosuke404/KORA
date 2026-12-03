'use strict';
const { createApp } = require('./app');
const { loadConfig, missingConfig } = require('./lib/config');

const cfg = loadConfig();
const missing = missingConfig(cfg);
if (missing.length) {
  console.warn('[kora] Configuration incomplète. Variables manquantes :');
  for (const m of missing) console.warn('  -', m);
}

const { server } = createApp(cfg);
server.listen(cfg.port, '0.0.0.0', () => {
  const on = cfg.providers.filter((p) => p.enabled).map((p) => p.label).join(', ') || 'aucun';
  console.log(`[kora] en ligne sur le port ${cfg.port} — modèles actifs : ${on} — fichiers : ${cfg.r2.bucket ? 'R2' : 'désactivés'}`);
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
}
