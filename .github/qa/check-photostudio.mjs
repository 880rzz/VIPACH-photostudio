// Run from the project root: node .github/qa/check-photostudio.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';

const html = readFileSync('index.html', 'utf8');
const css = readFileSync('vipach-editorial.css', 'utf8');

assert.match(html, /href="\/vipach-editorial\.css\?v=[^"]+"/);
assert.equal((html.match(/id="studio-open-image"/g) ?? []).length, 1);
assert.equal((html.match(/id="fileinput"/g) ?? []).length, 1);
for (const locale of ['en', 'de', 'hu']) {
  assert.match(html, new RegExp('data-lang="' + locale + '"'));
}
assert.match(html, /container\.closest\('#m-panel'\)/);
assert.match(css, /\.hdr \.lang-btn,\.hdr #btnDL\{inline-size:44px;min-inline-size:44px;block-size:44px;min-block-size:44px\}/);
assert.doesNotMatch(html, /fonts\.(?:googleapis|gstatic)\.com|api\.counterapi\.dev|img-expand-btn/);
for (const [index, script] of [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].entries()) {
  if (script[1].trim()) new Script(script[1], { filename: 'index.html script ' + (index + 1) });
}
console.log('Photostudio: static mobile, localization and privacy checks passed.');
