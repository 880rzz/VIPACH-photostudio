// Run from the project root: node .github/qa/check-photostudio.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';

const html = readFileSync('index.html', 'utf8');
const css = readFileSync('vipach-editorial.css', 'utf8');
const privacy = readFileSync('gdpr-ai-trust.html', 'utf8');

assert.match(html, /href="\/vipach-editorial\.css\?v=[^"]+"/);
assert.equal((html.match(/id="studio-open-image"/g) ?? []).length, 1);
assert.equal((html.match(/id="fileinput"/g) ?? []).length, 1);
for (const locale of ['en', 'de', 'hu']) {
  assert.match(html, new RegExp('data-lang="' + locale + '"'));
}
assert.match(html, /container\.closest\('#m-panel'\)/);
assert.match(css, /\.hdr \.lang-btn,\.hdr #btnDL\{inline-size:44px;min-inline-size:44px;block-size:44px;min-block-size:44px\}/);
assert.match(html, /const PORTRAIT_ASSET_ROOT = 'https:\/\/cdn\.jsdelivr\.net\/npm\/@mediapipe\/selfie_segmentation@0\.1\.1675465747'/);
assert.equal((html.match(/cdn\.jsdelivr\.net\/npm\/@mediapipe/g) ?? []).length, 1);
for (const locale of ['hu','en','de-AT']) {
  const block = privacy.match(new RegExp('<section[^>]+lang="' + locale + '">([\\s\\S]+?)<\\/section>'))?.[1] ?? '';
  assert.match(block, /GitHub Pages/);
  assert.match(block, /ZVR.*079797621/);
  assert.match(block, /mailto:iroda@kozpontiszovetseg\.at/);
  assert.match(block, /mailto:vipach@ukkv\.at/);
}
assert.equal((html.match(/mailto:vipach@ukkv\.at/g) ?? []).length, 2);
assert.doesNotMatch(html + privacy, /hello@norbertbanhalmi\.com|office@vipach\.at/i);
assert.doesNotMatch(html, /fonts\.(?:googleapis|gstatic)\.com|api\.counterapi\.dev|img-expand-btn/);
for (const [index, script] of [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].entries()) {
  if (script[1].trim()) new Script(script[1], { filename: 'index.html script ' + (index + 1) });
}
console.log('Photostudio: static mobile, localization and privacy checks passed.');
