'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

let md;
test.before(async () => { md = (await import('../frontend/js/md.js')).renderMarkdown; });

test('markdown : mise en forme de base', () => {
  assert.equal(md('Bonjour **toi** et *toi*'), '<p>Bonjour <strong>toi</strong> et <em>toi</em></p>');
  assert.equal(md('# Titre\n\nTexte'), '<h1>Titre</h1><p>Texte</p>');
  assert.equal(md('a\nb'), '<p>a<br>b</p>');
  assert.equal(md('~~x~~'), '<p><del>x</del></p>');
  assert.match(md('snake_case_name reste intact'), /snake_case_name/);
  assert.equal(md('snake_case_name').includes('<em>'), false);
});

test('markdown : listes imbriquées, ordonnées, tâches', () => {
  assert.equal(md('- a\n- b'), '<ul><li>a</li><li>b</li></ul>');
  assert.equal(md('1. un\n2. deux'), '<ol><li>un</li><li>deux</li></ol>');
  assert.equal(md('- a\n  - b\n- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>');
  assert.match(md('- [x] fait\n- [ ] à faire'), /☑ fait.*☐ à faire/);
});

test('markdown : blocs de code (même non fermés pendant le streaming)', () => {
  const full = md('```js\nconst a = 1 < 2;\n```');
  assert.match(full, /md-code-head"><span>js<\/span>/);
  assert.match(full, /const a = 1 &lt; 2;/);
  const partial = md('Voici :\n```python\nprint("hi")');
  assert.match(partial, /<pre><code>print\(&quot;hi&quot;\)<\/code><\/pre>/);
  assert.match(md('`a<b>`'), /<code>a&lt;b&gt;<\/code>/);
});

test('markdown : tableaux et citations', () => {
  const t = md('| A | B |\n|---|:-:|\n| 1 | 2 |');
  assert.match(t, /<table><thead><tr><th>A<\/th><th style="text-align:center">B<\/th><\/tr>/);
  assert.match(t, /<td>1<\/td><td style="text-align:center">2<\/td>/);
  assert.match(md('> cité'), /<blockquote><p>cité<\/p><\/blockquote>/);
});

test('markdown : AUCUNE injection HTML/JS possible', () => {
  assert.equal(md('<img src=x onerror=alert(1)>').includes('<img'), false);
  assert.equal(md('<script>alert(1)</script>').includes('<script'), false);
  const bad = md('[clic](javascript:alert(1))');
  assert.equal(bad.includes('<a '), false);
  assert.equal(md('[x](data:text/html;base64,AAAA)').includes('<a '), false);
  const evilQuote = md('[x](https://a.com/"onmouseover="alert(1))');
  assert.equal(/onmouseover="/.test(evilQuote), false);
  assert.match(md('[ok](https://exemple.com)'), /<a href="https:\/\/exemple.com" target="_blank" rel="noopener noreferrer">ok<\/a>/);
  assert.match(md('Voir https://exemple.com/page.'), /href="https:\/\/exemple.com\/page"[^>]*>https:\/\/exemple.com\/page<\/a>\./);
  assert.equal(md('```<img onerror=1>\n<b>x</b>\n```').includes('<b>'), false);
});
