'use strict';

// Routeur IA : Groq, Gemini, OpenRouter, LLM7 (tous via l'API compatible OpenAI).
// - mode « Auto » : choisit selon la tâche, bascule sur le suivant si un fournisseur échoue ;
// - un fournisseur en erreur est mis en « pause » quelques instants (cooldown).

class ProviderError extends Error {
  constructor(provider, status, message, retryAfter) {
    super(`${provider}: ${status} ${message}`);
    this.provider = provider;
    this.status = status;
    this.retryAfter = retryAfter ? Number(retryAfter) : null;
  }
}

function adaptMessages(p, messages) {
  return messages.map((m) => {
    if (!Array.isArray(m.content) || p.vision) return m;
    const text = m.content.map((part) => (part.type === 'text' ? part.text : '[image jointe]')).join('\n');
    return { ...m, content: text };
  });
}

function headersFor(p) {
  return {
    'Content-Type': 'application/json',
    ...(p.key ? { Authorization: `Bearer ${p.key}` } : {}),
    ...(p.extraHeaders || {}),
  };
}

async function* streamCompletion(p, messages, { signal, maxTokens, temperature = 0.7 } = {}) {
  const res = await fetch(`${p.base}/chat/completions`, {
    method: 'POST',
    headers: headersFor(p),
    body: JSON.stringify({
      model: p.model, messages: adaptMessages(p, messages), stream: true, temperature,
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      ...(/gpt-oss/i.test(p.model) ? { reasoning_effort: 'low' } : {}),
    }),
    signal,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new ProviderError(p.id, res.status, body.slice(0, 300), res.headers.get('retry-after'));
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const d = line.slice(5).trim();
      if (d === '[DONE]') return;
      try {
        const j = JSON.parse(d);
        const t = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
        if (t) yield t;
      } catch { /* ligne partielle ou keep-alive */ }
    }
  }
}

async function completion(p, messages, { signal, maxTokens, temperature = 0.4 } = {}) {
  const res = await fetch(`${p.base}/chat/completions`, {
    method: 'POST',
    headers: headersFor(p),
    body: JSON.stringify({
      model: p.model, messages: adaptMessages(p, messages), stream: false, temperature,
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      ...(/gpt-oss/i.test(p.model) ? { reasoning_effort: 'low' } : {}),
    }),
    signal: signal || AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new ProviderError(p.id, res.status, body.slice(0, 300), res.headers.get('retry-after'));
  }
  const j = await res.json();
  const text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  if (!text) {
    const ch = (j.choices && j.choices[0]) || {};
    throw new ProviderError(p.id, 0, `réponse vide (arrêt : ${ch.finish_reason || '?'}, tokens : ${JSON.stringify(j.usage || {})})`);
  }
  return String(text).trim();
}

function makeRouter(cfg) {
  const health = new Map(); // id -> { until }

  const enabled = () => cfg.providers.filter((p) => p.enabled);
  const isHealthy = (id) => ((health.get(id) || {}).until || 0) <= Date.now();

  function fail(id, err) {
    let ms = 30_000;
    const s = err && err.status;
    if (s === 429) ms = Math.max(60_000, ((err.retryAfter || 0) * 1000) || 0);
    else if (s === 401 || s === 403 || s === 404) ms = 10 * 60_000;
    health.set(id, { until: Date.now() + ms });
  }
  const ok = (id) => health.delete(id);

  // Ordre d'essai des fournisseurs
  function order({ choice = 'auto', hasImage = false, text = '' } = {}) {
    const complex = text.length > 500 || /```|\b(code|script|fonction|analyse|compare|explique|plan|strat[ée]gie|r[ée]sume|traduis|algorithme)\b/i.test(text);
    const pref = hasImage || complex
      ? ['gemini', 'openrouter', 'groq', 'llm7']
      : ['groq', 'gemini', 'openrouter', 'llm7'];
    let ids = pref;
    const c = String(choice || 'auto').toLowerCase();
    if (c !== 'auto' && pref.includes(c)) ids = [c, ...pref.filter((x) => x !== c)];
    const byId = Object.fromEntries(cfg.providers.map((p) => [p.id, p]));
    const list = ids.map((id) => byId[id]).filter((p) => p && p.enabled);
    // sains d'abord, en pause ensuite (dernier recours)
    return [...list.filter((p) => isHealthy(p.id)), ...list.filter((p) => !isHealthy(p.id))];
  }

  function status() {
    return cfg.providers.map((p) => ({ id: p.id, label: p.label, enabled: p.enabled, healthy: p.enabled && isHealthy(p.id), model: p.model }));
  }

  return { order, fail, ok, status, enabled };
}

// Diffuse en continu ; bascule sur le fournisseur suivant tant qu'aucun mot n'est sorti.
async function streamWithFallback(router, order, messages, { signal, firstTokenMs = 25000, maxTokens, temperature } = {}, onToken) {
  let lastErr;
  for (const p of order) {
    const ctl = new AbortController();
    const onAbort = () => ctl.abort(signal.reason);
    if (signal) {
      if (signal.aborted) throw Object.assign(new Error('Annulé'), { aborted: true, partial: '' });
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => ctl.abort(new Error('délai dépassé')), firstTokenMs);
    let text = '';
    let started = false;
    try {
      for await (const t of streamCompletion(p, messages, { signal: ctl.signal, maxTokens, temperature })) {
        if (!started) { started = true; clearTimeout(timer); }
        text += t;
        onToken(t, p);
      }
      if (!started) throw new ProviderError(p.id, 0, 'réponse vide');
      router.ok(p.id);
      return { provider: p, text };
    } catch (e) {
      if (signal && signal.aborted) { e.aborted = true; e.partial = text; e.provider = p; throw e; }
      router.fail(p.id, e);
      console.error(`[ia] ${p.id} (${p.model}) a échoué : HTTP ${e.status || '?'} ${String(e.message || '').slice(0, 300)}`);
      lastErr = e;
      if (started) { e.partial = text; e.provider = p; throw e; } // en plein milieu : on ne recommence pas
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }
  throw lastErr || new Error('Aucun fournisseur IA configuré');
}

async function completeWithFallback(router, order, messages, { maxTokens, temperature, signal } = {}) {
  let lastErr;
  for (const p of order) {
    try {
      const text = await completion(p, messages, { maxTokens, temperature, signal });
      router.ok(p.id);
      return { provider: p, text };
    } catch (e) {
      router.fail(p.id, e);
      console.error(`[ia] ${p.id} (${p.model}) a échoué : HTTP ${e.status || '?'} ${String(e.message || '').slice(0, 300)}`);
      lastErr = e;
      if (signal && signal.aborted) break;
    }
  }
  throw lastErr || new Error('Aucun fournisseur IA configuré');
}

module.exports = { makeRouter, streamWithFallback, completeWithFallback, ProviderError };
