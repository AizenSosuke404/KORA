// Rendu Markdown léger et SÛR (tout le texte est échappé avant toute mise en forme).
// Tolérant au streaming : un bloc de code non fermé s'affiche déjà comme du code.

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const SAFE_URL = /^(https?:\/\/|mailto:)/i;

function inline(text) {
  const codes = [];
  text = text.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
  text = esc(text);
  // [texte](url) — uniquement http(s) et mailto
  text = text.replace(/\[([^\]\n]+)\]\(([^\s)]+)\)/g, (m, t, u) => {
    const raw = u.replace(/&amp;/g, '&');
    return SAFE_URL.test(raw) ? `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>` : m;
  });
  text = text.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
  text = text.replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/g, '$1<em>$2</em>');
  text = text.replace(/(^|[\s(])_(?!\s)([^_\n]+?)(?<!\s)_(?=[\s).,!?;:]|$)/g, '$1<em>$2</em>');
  text = text.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
  // liens nus
  text = text.replace(/(^|[\s(>])(https?:\/\/[^\s<]+)/g, (m, pre, url) => {
    const trail = (/[.,;:!?)]+$/.exec(url) || [''])[0];
    const clean = trail ? url.slice(0, -trail.length) : url;
    return `${pre}<a href="${clean}" target="_blank" rel="noopener noreferrer">${clean}</a>${trail}`;
  });
  return text.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[+i])}</code>`);
}

function codeBlock(code, lang) {
  const label = esc(lang || 'code');
  return `<div class="md-code"><div class="md-code-head"><span>${label}</span><button type="button" class="md-copy" data-copy>Copier</button></div><pre><code>${esc(code)}</code></pre></div>`;
}

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

function parseList(lines, i) {
  const items = [];
  while (i < lines.length) {
    const m = LIST_RE.exec(lines[i]);
    if (m) {
      let text = m[3];
      const task = /^\[( |x|X)\]\s+(.*)$/.exec(text);
      if (task) text = (task[1] === ' ' ? '☐ ' : '☑ ') + task[2];
      items.push({ indent: m[1].replace(/\t/g, '    ').length, ordered: /\d/.test(m[2]), text });
      i++; continue;
    }
    if (lines[i].trim() === '') {
      if (i + 1 < lines.length && LIST_RE.test(lines[i + 1])) { i++; continue; }
      break;
    }
    if (/^\s{2,}\S/.test(lines[i]) && items.length) { items[items.length - 1].text += ' ' + lines[i].trim(); i++; continue; }
    break;
  }
  return { items, next: i };
}

function renderItems(items, idx, indent) {
  const ordered = items[idx].ordered;
  const tag = ordered ? 'ol' : 'ul';
  let html = `<${tag}>`;
  while (idx < items.length && items[idx].indent >= indent) {
    if (items[idx].indent > indent) {
      const [sub, next] = renderItems(items, idx, items[idx].indent);
      html = html.endsWith('</li>') ? html.slice(0, -5) + sub + '</li>' : html + sub;
      idx = next; continue;
    }
    if (items[idx].ordered !== ordered) break;
    html += `<li>${inline(items[idx].text)}</li>`;
    idx++;
  }
  return [html + `</${tag}>`, idx];
}

const splitRow = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const isBlockStart = (l) => /^\s{0,3}(`{3,}|~{3,})/.test(l) || /^#{1,6}\s/.test(l) || /^\s{0,3}>/.test(l) || LIST_RE.test(l)
  || /^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(l);

export function renderMarkdown(src) {
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    let m = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/.exec(line);
    if (m) {
      const fence = m[1]; const buf = [];
      const close = new RegExp('^\\s{0,3}' + (fence[0] === '`' ? '`' : '~') + '{' + fence.length + ',}\\s*$');
      i++;
      while (i < lines.length && !close.test(lines[i])) { buf.push(lines[i]); i++; }
      i++;
      out.push(codeBlock(buf.join('\n'), m[2]));
      continue;
    }
    if (!line.trim()) { i++; continue; }

    m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) { out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); i++; continue; }

    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }

    if (/^\s{0,3}>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) { buf.push(lines[i].replace(/^\s{0,3}>\s?/, '')); i++; }
      out.push(`<blockquote>${renderMarkdown(buf.join('\n'))}</blockquote>`);
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('|')) {
      const head = splitRow(line);
      const aligns = splitRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : ''));
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) { rows.push(splitRow(lines[i])); i++; }
      const cell = (tag, c, k) => `<${tag}${aligns[k] ? ` style="text-align:${aligns[k]}"` : ''}>${inline(c || '')}</${tag}>`;
      out.push('<div class="md-table"><table><thead><tr>' + head.map((c, k) => cell('th', c, k)).join('') + '</tr></thead><tbody>'
        + rows.map((r) => '<tr>' + head.map((_, k) => cell('td', r[k], k)).join('') + '</tr>').join('') + '</tbody></table></div>');
      continue;
    }

    if (LIST_RE.test(line)) {
      const { items, next } = parseList(lines, i);
      let idx = 0;
      while (idx < items.length) { const [html, n] = renderItems(items, idx, items[idx].indent); out.push(html); idx = n; }
      i = next;
      continue;
    }

    const buf = [];
    while (i < lines.length && lines[i].trim() && !(buf.length && isBlockStart(lines[i]))) { buf.push(lines[i]); i++; }
    out.push(`<p>${buf.map(inline).join('<br>')}</p>`);
  }
  return out.join('');
}

export { esc };
