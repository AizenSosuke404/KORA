'use strict';
// Démo locale SANS clés : faux Supabase + faux fournisseur IA (les mêmes que les tests) + vraie interface.
// Usage : node scripts/demo.js   puis ouvre http://localhost:8787  (kalifa@kora.test / motdepasse1)
const path = require('node:path');
const { loadConfig } = require('../backend/lib/config');
const { createApp } = require('../backend/app');
const { startSupabase, startAi, SERVICE_KEY, ANON_KEY } = require('../tests/mocks');

(async () => {
  const sb = await startSupabase();
  const ai = await startAi();
  sb.createUser('kalifa@kora.test', 'motdepasse1', 'Kalifa');
  const env = {
    SUPABASE_URL: sb.url, SUPABASE_ANON_KEY: ANON_KEY, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
    GROQ_API_KEY: 'g', GROQ_BASE_URL: ai.base('groq'), GEMINI_API_KEY: 'm', GEMINI_BASE_URL: ai.base('gemini'),
    R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', R2_BUCKET: 'b',
    PORT: process.env.PORT || '8787', WEB_ROOT: path.join(__dirname, '..', 'frontend'),
    ALLOWED_ORIGINS: 'http://localhost:8787',
  };
  const app = createApp(loadConfig(env));
  app.server.listen(Number(env.PORT), () => console.log(`Démo : http://localhost:${env.PORT}  (kalifa@kora.test / motdepasse1)`));
})();
