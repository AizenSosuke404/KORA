'use strict';
// Vérifie la syntaxe de tout le JavaScript (serveur CommonJS + interface en modules ES).
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() && e.name !== 'node_modules' ? walk(path.join(d, e.name)) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []));
let bad = 0;
for (const f of [...walk(path.join(root, 'backend')), ...walk(path.join(root, 'scripts')), ...walk(path.join(root, 'frontend'))]) {
  const web = f.includes(`${path.sep}frontend${path.sep}js${path.sep}`);
  const r = web ? spawnSync('node', ['--check', '--input-type=module'], { input: fs.readFileSync(f) }) : spawnSync('node', ['--check', f]);
  if (r.status !== 0) { bad++; console.error(`✗ ${path.relative(root, f)}\n${r.stderr}`); }
}
console.log(bad ? `${bad} fichier(s) en erreur` : 'Syntaxe OK');
process.exit(bad ? 1 : 0);
