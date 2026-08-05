/**
 * VIPACH Aerochrome — framework-agnostic WebGL2 renderer.
 *
 *   import { AerochromeRenderer, PRESETS, DEFAULTS } from './aerochrome.js';
 *
 *   const r = new AerochromeRenderer(canvas);
 *   r.setParams({ irGain: 1.1 });
 *   r.render(videoOrImageOrCanvas);          // draws into `canvas`
 *   const blob = await r.renderToBlob(img);  // full-resolution offscreen export
 *   r.dispose();
 *
 * No dependencies. Works in any framework, or with plain <script type="module">.
 */

import {
  QUAD_VS, SCIENCE_FS, THRESHOLD_FS, BLUR_FS, COMPOSITE_FS, COPY_FS
} from './shaders.js';

export const DEFAULTS = Object.freeze({
  exposure: 0.0,           // stops applied before the film response
  irGain: 1.00,            // sensitivity of the simulated infrared layer
  vegetationSensitivity: 1.00,
  irFloor: 0.70,           // NIR reflectance of non-vegetal materials
  skyClarity: 1.00,        // how deeply blue sky is pushed toward cyan
  yellowFilter: 1.00,      // Wratten 12 strength (1 = full blue cut)
  contrast: 1.00,
  saturation: 1.06,
  halation: 0.55,
  halationRadius: 2.4,
  halationThreshold: 0.55,
  grain: 0.55,
  grainDensity: 1150.0,
  vignette: 0.30,
  warmth: 0.35,
  dyeCoupling: 0.85,
  highlightRolloff: 0.72
});

export const PRESETS = Object.freeze({
  aerochrome: {},
  'aerochrome-1443': { irGain: 1.15, contrast: 1.12, saturation: 1.14, halation: 0.7, grain: 0.7 },
  'faded-stock':     { irGain: 0.85, contrast: 0.88, saturation: 0.9, warmth: 0.6, grain: 0.85, vignette: 0.42, highlightRolloff: 0.95 },
  'deep-summer':     { vegetationSensitivity: 1.35, irGain: 1.25, skyClarity: 1.2, saturation: 1.18 },
  portrait:          { vegetationSensitivity: 0.75, irFloor: 0.78, halation: 0.75, grain: 0.4, contrast: 0.95 }
});

/* ------------------------------------------------------------------ */

function compile(gl, type, src, label) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`[aerochrome] ${label} shader failed:\n${log}`);
  }
  return sh;
}

function link(gl, fsSrc, label) {
  const p = gl.createProgram();
  const vs = compile(gl, gl.VERTEX_SHADER, QUAD_VS, `${label} vertex`);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc, `${label} fragment`);
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.bindAttribLocation(p, 0, 'aPos');
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(p);
    gl.deleteProgram(p);
    throw new Error(`[aerochrome] ${label} link failed:\n${log}`);
  }
  // Cache uniform locations lazily.
  const cache = new Map();
  p.u = (name) => {
    if (!cache.has(name)) cache.set(name, gl.getUniformLocation(p, name));
    return cache.get(name);
  };
  return p;
}

class Target {
  constructor(gl, internalFormat, type) {
    this.gl = gl;
    this.w = 0; this.h = 0;
    this.internalFormat = internalFormat;
    this.type = type;
    this.tex = gl.createTexture();
    this.fbo = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  size(w, h) {
    w = Math.max(1, w | 0); h = Math.max(1, h | 0);
    if (w === this.w && h === this.h) return this;
    const gl = this.gl;
    this.w = w; this.h = h;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, this.internalFormat, w, h, 0, gl.RGBA, this.type, null);
    return this;
  }
  dispose() {
    this.gl.deleteTexture(this.tex);
    this.gl.deleteFramebuffer(this.fbo);
  }
}

/* ------------------------------------------------------------------ */

export class AerochromeRenderer {
  /**
   * @param {HTMLCanvasElement|OffscreenCanvas} canvas
   * @param {object} [params] initial parameter overrides
   */
  constructor(canvas, params = {}) {
    this.canvas = canvas;
    const opts = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,   // needed for toBlob / toDataURL after render
      powerPreference: 'high-performance'
    };
    const gl = canvas.getContext('webgl2', opts);
    if (!gl) throw new Error('WebGL2 not supported on this device.');
    this.gl = gl;

    // Half-float intermediates keep the IR layer's highlight range intact.
    // Fall back to 8-bit if the device cannot render to float.
    const hasFloat = !!gl.getExtension('EXT_color_buffer_float');
    const linearFloat = !!gl.getExtension('OES_texture_float_linear') ||
                        !!gl.getExtension('OES_texture_half_float_linear');
    this.hdr = hasFloat && linearFloat;
    const IF = this.hdr ? gl.RGBA16F : gl.RGBA8;
    const TY = this.hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

    this.programs = {
      science: link(gl, SCIENCE_FS, 'science'),
      threshold: link(gl, THRESHOLD_FS, 'threshold'),
      blur: link(gl, BLUR_FS, 'blur'),
      composite: link(gl, COMPOSITE_FS, 'composite'),
      copy: link(gl, COPY_FS, 'copy')
    };

    this.vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.vbo = vbo;

    this.srcTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

    this.rtScience = new Target(gl, IF, TY);
    this.rtA = new Target(gl, IF, TY);
    this.rtB = new Target(gl, IF, TY);

    this.params = { ...DEFAULTS, ...params };
    this.mirror = false;
    this.seed = Math.random() * 1000;
    this.animateGrain = true;
    this._srcW = 0; this._srcH = 0;
    this._disposed = false;
  }

  /** Merge parameter overrides. Accepts a preset name too. */
  setParams(p) {
    if (typeof p === 'string') p = PRESETS[p] ?? {};
    this.params = { ...this.params, ...p };
    return this;
  }

  /** Reset to stock Aerochrome and optionally apply a preset. */
  setPreset(name) {
    this.params = { ...DEFAULTS, ...(PRESETS[name] ?? {}) };
    return this;
  }

  /** Mirror horizontally — use for the front-facing camera. */
  setMirror(on) { this.mirror = !!on; return this; }

  get maxTextureSize() { return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE); }

  _uploadSource(source) {
    const gl = this.gl;
    const w = source.videoWidth || source.naturalWidth || source.width;
    const h = source.videoHeight || source.naturalHeight || source.height;
    if (!w || !h) return null;
    gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
    if (w !== this._srcW || h !== this._srcH) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
      this._srcW = w; this._srcH = h;
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
    }
    return { w, h };
  }

  _draw(prog, target, flipY = false) {
    const gl = this.gl;
    if (target) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
      gl.viewport(0, 0, target.w, target.h);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }
    gl.uniform2f(prog.u('uFlip'), 0, flipY ? 1 : 0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  /**
   * Render one frame from a <video>, <img>, <canvas> or ImageBitmap into the
   * bound canvas. Safe to call every rAF tick.
   */
  render(source) {
    if (this._disposed) return;
    const gl = this.gl;
    const dims = this._uploadSource(source);
    if (!dims) return;

    const W = this.canvas.width, H = this.canvas.height;
    const p = this.params;

    this.rtScience.size(W, H);
    const bw = Math.max(1, W >> 1), bh = Math.max(1, H >> 1);
    this.rtA.size(bw, bh);
    this.rtB.size(bw, bh);

    /* --- pass 1: science ---------------------------------------------- */
    const sci = this.programs.science;
    gl.useProgram(sci);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
    gl.uniform1i(sci.u('uTex'), 0);
    gl.uniform1f(sci.u('uExposure'), p.exposure);
    gl.uniform1f(sci.u('uIrGain'), p.irGain);
    gl.uniform1f(sci.u('uVegSensitivity'), p.vegetationSensitivity);
    gl.uniform1f(sci.u('uIrFloor'), p.irFloor);
    gl.uniform1f(sci.u('uSkyClarity'), p.skyClarity);
    gl.uniform1f(sci.u('uYellowFilter'), p.yellowFilter);
    // Source textures from <video>/<img> arrive top-down; flip once here so
    // every later pass works in a consistent orientation.
    gl.uniform2f(sci.u('uFlip'), this.mirror ? 1 : 0, 1);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.rtScience.fbo);
    gl.viewport(0, 0, W, H);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    /* --- pass 2: halation threshold ----------------------------------- */
    const th = this.programs.threshold;
    gl.useProgram(th);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.rtScience.tex);
    gl.uniform1i(th.u('uTex'), 0);
    gl.uniform1f(th.u('uThreshold'), p.halationThreshold);
    this._draw(th, this.rtA);

    /* --- pass 3: separable blur (two ping-pong iterations) ------------- */
    const bl = this.programs.blur;
    gl.useProgram(bl);
    gl.uniform1i(bl.u('uTex'), 0);
    gl.uniform2f(bl.u('uTexel'), 1 / bw, 1 / bh);
    for (let i = 0; i < 2; i++) {
      const radius = p.halationRadius * (1 + i * 1.8);
      gl.uniform1f(bl.u('uRadius'), radius);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.rtA.tex);
      gl.uniform2f(bl.u('uDir'), 1, 0);
      this._draw(bl, this.rtB);
      gl.bindTexture(gl.TEXTURE_2D, this.rtB.tex);
      gl.uniform2f(bl.u('uDir'), 0, 1);
      this._draw(bl, this.rtA);
    }

    /* --- pass 4: composite to screen ---------------------------------- */
    const co = this.programs.composite;
    gl.useProgram(co);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.rtScience.tex);
    gl.uniform1i(co.u('uScience'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.rtA.tex);
    gl.uniform1i(co.u('uHalation'), 1);
    gl.uniform1f(co.u('uHalationAmount'), p.halation);
    gl.uniform1f(co.u('uContrast'), p.contrast);
    gl.uniform1f(co.u('uSaturation'), p.saturation);
    gl.uniform1f(co.u('uGrain'), p.grain);
    gl.uniform1f(co.u('uGrainDensity'), p.grainDensity);
    gl.uniform1f(co.u('uVignette'), p.vignette);
    gl.uniform1f(co.u('uWarmth'), p.warmth);
    gl.uniform1f(co.u('uDyeCoupling'), p.dyeCoupling);
    gl.uniform1f(co.u('uHighlightRolloff'), p.highlightRolloff);
    if (this.animateGrain) this.seed = (this.seed + 7.31) % 1000;
    gl.uniform1f(co.u('uSeed'), this.seed);
    this._draw(co, null);
    gl.activeTexture(gl.TEXTURE0);
  }

  /**
   * Render a still at its native resolution (capped by MAX_TEXTURE_SIZE) and
   * return a Blob. Does not disturb the live preview sizing beyond a resize.
   * @returns {Promise<Blob>}
   */
  async renderToBlob(source, { type = 'image/jpeg', quality = 0.94, maxSize = null } = {}) {
    const srcW = source.videoWidth || source.naturalWidth || source.width;
    const srcH = source.videoHeight || source.naturalHeight || source.height;
    const cap = Math.min(maxSize || Infinity, this.maxTextureSize, 8192);
    const scale = Math.min(1, cap / Math.max(srcW, srcH));
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));

    const prevW = this.canvas.width, prevH = this.canvas.height;
    const prevAnim = this.animateGrain, prevMirror = this.mirror;
    this.canvas.width = w; this.canvas.height = h;
    this.animateGrain = false;
    // Uploaded stills are never mirrored, only the front camera preview is.
    this.mirror = source instanceof HTMLVideoElement ? prevMirror : false;

    this.render(source);
    this.gl.finish();

    const blob = await new Promise((res) => {
      if (this.canvas.convertToBlob) res(this.canvas.convertToBlob({ type, quality }));
      else this.canvas.toBlob(res, type, quality);
    });

    this.canvas.width = prevW; this.canvas.height = prevH;
    this.animateGrain = prevAnim;
    this.mirror = prevMirror;
    return blob;
  }

  dispose() {
    if (this._disposed) return;
    const gl = this.gl;
    Object.values(this.programs).forEach((p) => gl.deleteProgram(p));
    [this.rtScience, this.rtA, this.rtB].forEach((t) => t.dispose());
    gl.deleteTexture(this.srcTex);
    gl.deleteBuffer(this.vbo);
    gl.deleteVertexArray(this.vao);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    this._disposed = true;
  }
}

export default AerochromeRenderer;
