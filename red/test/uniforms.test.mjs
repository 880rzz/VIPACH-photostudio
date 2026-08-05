/**
 * Static cross-check between the renderer and its shaders.
 *
 * Verifies that every uniform the renderer sets exists in the shader it targets,
 * that every declared uniform is actually written, that every DEFAULTS key is
 * consumed, and that every preset key is a real parameter. This catches the
 * silent-no-op class of bug that WebGL never reports at runtime — a typo in a
 * uniform name simply returns a null location and the setter does nothing.
 *
 *   node test/uniforms.test.mjs
 */

import { readFileSync } from 'node:fs';

const SHADERS_URL = new URL('../src/shaders.js', import.meta.url);
const RENDERER_URL = new URL('../src/aerochrome.js', import.meta.url);

const S = await import(SHADERS_URL);
const mod = await import(RENDERER_URL);
const js = readFileSync(RENDERER_URL, 'utf8');

const PROGRAMS = {
  science: 'SCIENCE_FS',
  threshold: 'THRESHOLD_FS',
  blur: 'BLUR_FS',
  composite: 'COMPOSITE_FS'
};
// Local variable name used for each program inside render().
const ALIAS = { sci: 'science', th: 'threshold', bl: 'blur', co: 'composite' };

let fail = 0;
const declared = {};
for (const [prog, key] of Object.entries(PROGRAMS)) {
  const src = `${S.QUAD_VS}\n${S[key]}`;
  declared[prog] = new Set([...src.matchAll(/uniform\s+\w+\s+(\w+)\s*;/g)].map((m) => m[1]));
}

const used = Object.fromEntries(Object.keys(PROGRAMS).map((p) => [p, new Set()]));
for (const m of js.matchAll(/\b(sci|th|bl|co)\.u\('(\w+)'\)/g)) used[ALIAS[m[1]]].add(m[2]);
// uFlip is set centrally in _draw() for every program, not at each call site.
for (const p of Object.keys(used)) used[p].add('uFlip');

for (const p of Object.keys(PROGRAMS)) {
  for (const u of used[p]) {
    if (!declared[p].has(u)) {
      console.log(`FAIL  ${p}: a JS beállítja '${u}'-t, de a shader nem deklarálja`); fail++;
    }
  }
  for (const d of declared[p]) {
    if (!used[p].has(d)) {
      console.log(`FAIL  ${p}: a shader deklarálja '${d}'-t, de a JS soha nem állítja be`); fail++;
    }
  }
  console.log(`${p}: ${used[p].size} uniform beállítva / ${declared[p].size} deklarálva`);
}

const consumed = new Set([...js.matchAll(/p\.(\w+)/g)].map((m) => m[1]));
for (const k of Object.keys(mod.DEFAULTS)) {
  if (!consumed.has(k)) { console.log(`FAIL  DEFAULTS.${k} soha nincs felhasználva`); fail++; }
}
for (const [name, preset] of Object.entries(mod.PRESETS)) {
  for (const k of Object.keys(preset)) {
    if (!(k in mod.DEFAULTS)) { console.log(`FAIL  PRESETS.${name}.${k} ismeretlen paraméter`); fail++; }
  }
}

console.log(fail ? `\n${fail} probléma` : '\nUniform + paraméter egyeztetés rendben');
process.exit(fail ? 1 : 0);
