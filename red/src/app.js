/**
 * VIPACH Aerochrome — demo application shell.
 * Everything reusable lives in aerochrome.js / camera.js; this file is only glue.
 */

import { AerochromeRenderer, PRESETS, DEFAULTS } from './aerochrome.js';
import { Camera, cameraErrorMessage } from './camera.js';

const $ = (sel) => document.querySelector(sel);

const canvas = $('#stage');
const video = $('#video');
const still = new Image();
still.crossOrigin = 'anonymous';

let renderer;
let camera;
let mode = 'idle';          // 'camera' | 'photo' | 'idle'
let rafId = 0;
let stillDirty = false;
let lastCapture = null;      // { blob, url, name }

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

try {
  renderer = new AerochromeRenderer(canvas);
  if (!renderer.hdr) console.warn('[aerochrome] float render targets unavailable — 8-bit fallback.');
} catch (err) {
  fatal(err.message + ' Próbáld egy frissebb böngészővel (WebGL2 szükséges).');
}

function fatal(msg) {
  $('#fatal').hidden = false;
  $('#fatal-msg').textContent = msg;
  $('#app').hidden = true;
  throw new Error(msg);
}

function toast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 3200);
}

/* ------------------------------------------------------------------ */
/* Sizing                                                              */
/* ------------------------------------------------------------------ */

function fitCanvas(srcW, srcH) {
  const box = $('#stage-wrap').getBoundingClientRect();
  // Cap the backing store: 1x DPR on phones keeps the four-pass pipeline at 60fps.
  const dpr = Math.min(window.devicePixelRatio || 1, mode === 'camera' ? 1.5 : 2);
  const aspect = srcW / srcH;
  let w = box.width, h = box.width / aspect;
  if (h > box.height) { h = box.height; w = box.height * aspect; }
  canvas.style.width = `${Math.round(w)}px`;
  canvas.style.height = `${Math.round(h)}px`;
  const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw; canvas.height = bh;
    stillDirty = true;
  }
}

/* ------------------------------------------------------------------ */
/* Render loops                                                        */
/* ------------------------------------------------------------------ */

function loop() {
  rafId = requestAnimationFrame(loop);
  if (mode !== 'camera' || video.readyState < 2) return;
  fitCanvas(video.videoWidth, video.videoHeight);
  renderer.render(video);
}

function drawStill() {
  if (mode !== 'photo' || !still.naturalWidth) return;
  fitCanvas(still.naturalWidth, still.naturalHeight);
  renderer.animateGrain = false;
  renderer.render(still);
  stillDirty = false;
}

function requestStill() {
  if (mode !== 'photo') return;
  stillDirty = true;
  cancelAnimationFrame(requestStill._r);
  requestStill._r = requestAnimationFrame(drawStill);
}

function refresh() {
  if (mode === 'photo') requestStill();
}

/* ------------------------------------------------------------------ */
/* Camera                                                              */
/* ------------------------------------------------------------------ */

async function startCamera(facing) {
  camera ??= new Camera(video);
  try {
    await camera.start(facing);
  } catch (err) {
    toast(cameraErrorMessage(err), true);
    return;
  }
  mode = 'camera';
  renderer.animateGrain = true;
  renderer.setMirror(camera.isFront);
  document.body.dataset.mode = 'camera';
  $('#torch').hidden = !camera.hasTorch;
  cancelAnimationFrame(rafId);
  loop();
}

function stopCamera() {
  camera?.stop();
  cancelAnimationFrame(rafId);
  rafId = 0;
}

/* ------------------------------------------------------------------ */
/* Photo loading                                                       */
/* ------------------------------------------------------------------ */

async function loadFile(file) {
  if (!file || !file.type.startsWith('image/')) {
    toast('Csak képfájlt tudok megnyitni.', true);
    return;
  }
  const url = URL.createObjectURL(file);
  await new Promise((res, rej) => {
    still.onload = res;
    still.onerror = () => rej(new Error('A kép nem olvasható.'));
    still.src = url;
  }).catch((e) => toast(e.message, true));

  stopCamera();
  mode = 'photo';
  document.body.dataset.mode = 'photo';
  lastCapture = { name: file.name.replace(/\.[^.]+$/, '') };
  requestStill();
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

async function exportCurrent() {
  const source = mode === 'camera' ? video : still;
  if (!source || (mode === 'camera' && video.readyState < 2)) return;
  $('#shutter').classList.add('busy');
  try {
    // The live preview runs at screen resolution; export re-renders the same
    // pipeline at the source's native size so nothing is upscaled.
    const blob = await renderer.renderToBlob(source, { type: 'image/jpeg', quality: 0.95 });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const base = lastCapture?.name || 'vipach';
    const name = `${base}-aerochrome-${stamp}.jpg`;
    const url = URL.createObjectURL(blob);
    const file = new File([blob], name, { type: 'image/jpeg' });

    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'VIPACH Aerochrome' }); }
      catch { /* user cancelled */ }
    }
    const a = $('#download');
    a.href = url; a.download = name;
    a.hidden = false;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    flash();
  } catch (err) {
    toast('Mentés sikertelen: ' + err.message, true);
  } finally {
    $('#shutter').classList.remove('busy');
  }
}

function flash() {
  const f = $('#flash');
  f.classList.remove('go');
  void f.offsetWidth;
  f.classList.add('go');
}

/* ------------------------------------------------------------------ */
/* Controls                                                            */
/* ------------------------------------------------------------------ */

const SLIDERS = [
  ['irGain', 'IR érzékenység', 0.2, 2.0, 0.01],
  ['vegetationSensitivity', 'Növényzet', 0.0, 2.0, 0.01],
  ['exposure', 'Expozíció (EV)', -2.0, 2.0, 0.05],
  ['contrast', 'Kontraszt', 0.6, 1.6, 0.01],
  ['saturation', 'Telítettség', 0.0, 1.8, 0.01],
  ['halation', 'Halation', 0.0, 1.5, 0.01],
  ['grain', 'Szemcse', 0.0, 1.5, 0.01],
  ['vignette', 'Vignetta', 0.0, 1.0, 0.01],
  ['skyClarity', 'Ég tisztaság', 0.0, 1.5, 0.01],
  ['warmth', 'Melegség', 0.0, 1.0, 0.01]
];

function buildControls() {
  const wrap = $('#sliders');
  wrap.innerHTML = '';
  for (const [key, label, min, max, step] of SLIDERS) {
    const row = document.createElement('label');
    row.className = 'slider';
    row.innerHTML = `
      <span class="slider-label">${label}<b data-val="${key}"></b></span>
      <input type="range" min="${min}" max="${max}" step="${step}" data-key="${key}">`;
    const input = row.querySelector('input');
    input.value = renderer.params[key];
    row.querySelector('b').textContent = (+input.value).toFixed(2);
    input.addEventListener('input', () => {
      renderer.setParams({ [key]: parseFloat(input.value) });
      row.querySelector('b').textContent = (+input.value).toFixed(2);
      refresh();
    });
    wrap.appendChild(row);
  }
}

function syncControls() {
  for (const input of document.querySelectorAll('#sliders input')) {
    const k = input.dataset.key;
    input.value = renderer.params[k];
    document.querySelector(`b[data-val="${k}"]`).textContent = (+input.value).toFixed(2);
  }
}

function buildPresets() {
  const wrap = $('#presets');
  wrap.innerHTML = '';
  const labels = {
    aerochrome: 'Aerochrome',
    'aerochrome-1443': 'EIR 1443',
    'faded-stock': 'Lejárt film',
    'deep-summer': 'Nyár',
    portrait: 'Portré'
  };
  for (const name of Object.keys(PRESETS)) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = labels[name] ?? name;
    b.addEventListener('click', () => {
      renderer.setPreset(name);
      wrap.querySelectorAll('.chip').forEach((c) => c.classList.remove('on'));
      b.classList.add('on');
      syncControls();
      refresh();
    });
    wrap.appendChild(b);
  }
  wrap.firstChild.classList.add('on');
}

/* ------------------------------------------------------------------ */
/* Wiring                                                              */
/* ------------------------------------------------------------------ */

buildControls();
buildPresets();

$('#start-camera').addEventListener('click', () => startCamera('environment'));
$('#flip').addEventListener('click', async () => {
  await camera?.flip();
  renderer.setMirror(camera.isFront);
  $('#torch').hidden = !camera.hasTorch;
});
$('#torch').addEventListener('click', async (e) => {
  const on = !e.currentTarget.classList.contains('on');
  if (await camera?.setTorch(on)) e.currentTarget.classList.toggle('on', on);
});
$('#shutter').addEventListener('click', exportCurrent);
$('#file').addEventListener('change', (e) => loadFile(e.target.files[0]));
$('#upload').addEventListener('click', () => $('#file').click());
$('#reset').addEventListener('click', () => {
  renderer.setPreset('aerochrome');
  document.querySelectorAll('#presets .chip').forEach((c, i) => c.classList.toggle('on', i === 0));
  syncControls();
  refresh();
});
$('#panel-toggle').addEventListener('click', () => {
  document.body.classList.toggle('panel-open');
});

// Hold anywhere on the image to peek at the original.
let peeking = false;
const peek = (on) => {
  if (on === peeking) return;
  peeking = on;
  canvas.classList.toggle('hidden', on);
  $('#original').classList.toggle('show', on);
  if (on) {
    const el = $('#original');
    el.src = mode === 'photo' ? still.src : '';
    el.hidden = mode !== 'photo';
    video.classList.toggle('peek', mode === 'camera');
  } else {
    video.classList.remove('peek');
  }
};
['pointerdown'].forEach((ev) => $('#stage-wrap').addEventListener(ev, () => peek(true)));
['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) =>
  $('#stage-wrap').addEventListener(ev, () => peek(false)));

// Drag & drop.
['dragenter', 'dragover'].forEach((ev) => document.addEventListener(ev, (e) => {
  e.preventDefault(); document.body.classList.add('dragging');
}));
['dragleave', 'drop'].forEach((ev) => document.addEventListener(ev, (e) => {
  e.preventDefault(); document.body.classList.remove('dragging');
}));
document.addEventListener('drop', (e) => loadFile(e.dataTransfer?.files?.[0]));

// Paste from clipboard.
document.addEventListener('paste', (e) => {
  const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
  if (item) loadFile(item.getAsFile());
});

window.addEventListener('resize', () => { stillDirty = true; refresh(); });
window.addEventListener('orientationchange', () => setTimeout(refresh, 300));

// Pause the camera while the tab is hidden — saves a lot of battery on phones.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { cancelAnimationFrame(rafId); rafId = 0; }
  else if (mode === 'camera' && !rafId) loop();
});

// Recover from a lost GL context (common when a phone backgrounds the app).
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  toast('Grafikus kontextus elveszett — újratöltés…', true);
  setTimeout(() => location.reload(), 800);
});

if (!Camera.supported) $('#start-camera').disabled = true;
document.body.dataset.mode = 'idle';
