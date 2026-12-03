'use strict';
const path = require('node:path');

// Lit la configuration depuis les variables d'environnement (jamais en dur dans le code).
function loadConfig(env = process.env) {
  const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
  const trimSlash = (s) => (s || '').replace(/\/+$/, '');
  const list = (s, d) => (s === undefined || s === '' ? d : s.split(',').map((x) => x.trim()).filter(Boolean));

  const r2Account = env.R2_ACCOUNT_ID || '';

  const providers = [
    {
      id: 'groq', label: 'Groq', vision: false,
      base: trimSlash(env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1'),
      key: env.GROQ_API_KEY || '',
      model: env.GROQ_MODEL || 'llama-3.3-70b-versatile',
      enabled: !!env.GROQ_API_KEY,
    },
    {
      id: 'gemini', label: 'Gemini', vision: true,
      base: trimSlash(env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai'),
      key: env.GEMINI_API_KEY || '',
      model: env.GEMINI_MODEL || 'gemini-2.5-flash',
      enabled: !!env.GEMINI_API_KEY,
    },
    {
      id: 'openrouter', label: 'OpenRouter', vision: false,
      base: trimSlash(env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1'),
      key: env.OPENROUTER_API_KEY || '',
      model: env.OPENROUTER_MODEL || 'meta-llama/llama-3.3-70b-instruct:free',
      extraHeaders: { 'HTTP-Referer': env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || 'https://kora.app', 'X-Title': 'Kora' },
      enabled: !!env.OPENROUTER_API_KEY,
    },
    {
      id: 'llm7', label: 'LLM7', vision: false,
      base: trimSlash(env.LLM7_BASE_URL || 'https://api.llm7.io/v1'),
      key: env.LLM7_API_KEY || '',
      model: env.LLM7_MODEL || 'default',
      // LLM7 fonctionne sans clé ; on peut le couper avec LLM7_ENABLED=0
      enabled: env.LLM7_ENABLED !== '0',
    },
  ];

  return {
    port: num(env.PORT, 3000),
    webRoot: env.WEB_ROOT || path.join(__dirname, '..', '..', 'frontend'),
    tz: env.KORA_TZ || 'Africa/Abidjan',
    publicUrl: env.RENDER_EXTERNAL_URL || env.PUBLIC_URL || '',
    keepAwake: env.KEEP_AWAKE === '1',
    allowedOrigins: list(env.ALLOWED_ORIGINS, ['https://localhost', 'capacitor://localhost', 'http://localhost']),
    supabase: {
      url: trimSlash(env.SUPABASE_URL),
      anon: env.SUPABASE_ANON_KEY || '',
      service: env.SUPABASE_SERVICE_ROLE_KEY || '',
      // Anciennes clés (JWT eyJ…) : apikey + Bearer. Nouvelles clés (sb_secret_…) : ce ne sont pas des JWT, apikey seule.
      serviceHeaders: (() => {
        const k = env.SUPABASE_SERVICE_ROLE_KEY || '';
        return k.startsWith('sb_') ? { apikey: k } : { apikey: k, Authorization: `Bearer ${k}` };
      })(),
    },
    r2: {
      accountId: r2Account,
      accessKeyId: env.R2_ACCESS_KEY_ID || '',
      secretAccessKey: env.R2_SECRET_ACCESS_KEY || '',
      bucket: env.R2_BUCKET || '',
      endpoint: trimSlash(env.R2_ENDPOINT || (r2Account ? `https://${r2Account}.r2.cloudflarestorage.com` : '')),
    },
    providers,
    limits: {
      perMinute: num(env.RATE_LIMIT_PER_MIN, 120),
      chatPerMinute: num(env.CHAT_LIMIT_PER_MIN, 20),
      loginPerMinute: num(env.LOGIN_LIMIT_PER_MIN, 8),
      maxMessageChars: 20000,
      maxFileBytes: 15 * 1024 * 1024,
      historyMessages: 24,
    },
  };
}

function missingConfig(cfg) {
  const out = [];
  if (!cfg.supabase.url) out.push('SUPABASE_URL');
  if (!cfg.supabase.anon) out.push('SUPABASE_ANON_KEY');
  if (!cfg.supabase.service) out.push('SUPABASE_SERVICE_ROLE_KEY');
  if (!cfg.providers.some((p) => p.enabled)) out.push('au moins une clé IA (GROQ_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY ou LLM7)');
  return out;
}

module.exports = { loadConfig, missingConfig };
