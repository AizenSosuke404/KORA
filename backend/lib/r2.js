'use strict';
const crypto = require('node:crypto');

// URL signées AWS SigV4 (compatible Cloudflare R2 / S3), sans SDK.
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const rfc3986 = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const encodePath = (p) => p.split('/').map(rfc3986).join('/');

function presign({
  method = 'GET', host, path, region = 'auto', service = 's3',
  accessKeyId, secretAccessKey, expires = 900, now = new Date(), query = {}, protocol = 'https',
}) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const scope = `${date}/${region}/${service}/aws4_request`;
  const q = {
    ...query,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': 'host',
  };
  const canonicalQuery = Object.keys(q).sort().map((k) => `${rfc3986(k)}=${rfc3986(q[k])}`).join('&');
  const uri = encodePath(path);
  const canonical = [method, uri, canonicalQuery, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha(canonical)].join('\n');
  const kDate = hmac('AWS4' + secretAccessKey, date);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = hmac(kSigning, toSign).toString('hex');
  return `${protocol}://${host}${uri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

function makeR2(cfg) {
  const r = cfg.r2;
  const enabled = !!(r.endpoint && r.accessKeyId && r.secretAccessKey && r.bucket);
  const endpoint = enabled ? new URL(r.endpoint) : null;

  function url(method, key, expires = 900) {
    if (!enabled) throw new Error('R2 non configuré');
    return presign({
      method, host: endpoint.host, protocol: endpoint.protocol.replace(':', ''),
      path: `/${r.bucket}/${key}`,
      accessKeyId: r.accessKeyId, secretAccessKey: r.secretAccessKey, expires,
    });
  }

  return {
    enabled,
    uploadUrl: (key) => url('PUT', key, 900),
    downloadUrl: (key, expires = 3600) => url('GET', key, expires),
    async remove(key) {
      const res = await fetch(url('DELETE', key, 60), { method: 'DELETE', signal: AbortSignal.timeout(15000) });
      if (!res.ok && res.status !== 404) throw new Error(`R2 DELETE ${res.status}`);
    },
    async fetchObject(key, maxBytes) {
      const res = await fetch(url('GET', key, 120), { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`R2 GET ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > maxBytes) throw new Error('Fichier trop gros');
      return buf;
    },
  };
}

module.exports = { presign, makeR2 };
