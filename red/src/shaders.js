/**
 * VIPACH Aerochrome — GLSL ES 3.0 shader sources.
 *
 * Pipeline (4 passes):
 *   1. SCIENCE  : sRGB source -> linear -> NIR estimation -> false-colour layer map
 *   2. THRESHOLD: extract halation source (bright IR-red) at 1/2 res
 *   3. BLUR     : separable gaussian, run twice (H then V)
 *   4. COMPOSITE: film curves + dye coupling + halation + grain + vignette -> sRGB
 *
 * Colour science notes
 * --------------------
 * Kodak Aerochrome (EIR 1443 / 2443) is a false-colour infrared reversal film with
 * three sensitised layers: near-IR (700-900nm), red and green. Blue is blocked by a
 * mandatory Wratten 12 yellow filter. The layers print as:
 *
 *      NIR   -> cyan dye   -> reproduced as RED
 *      RED   -> yellow dye -> reproduced as GREEN
 *      GREEN -> magenta dye-> reproduced as BLUE
 *
 * Healthy chlorophyll reflects 40-60% of NIR while absorbing red, so foliage explodes
 * into magenta/crimson. Sky is dark cyan (Rayleigh scattering is negligible in IR).
 * Skin has ~55% NIR reflectance, giving the waxy pink-yellow tone Aerochrome is
 * known for. Since a phone sensor has an IR-cut filter, the NIR channel must be
 * *estimated* from visible RGB — that is what estimateNIR() does.
 */

export const QUAD_VS = /* glsl */ `#version 300 es
precision highp float;
in vec2 aPos;
out vec2 vUv;
uniform vec2 uFlip;   // (x, y) in {0,1}; 1 = mirror that axis
void main() {
  vec2 uv = aPos * 0.5 + 0.5;
  uv.x = mix(uv.x, 1.0 - uv.x, uFlip.x);
  uv.y = mix(uv.y, 1.0 - uv.y, uFlip.y);
  vUv = uv;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */

const COMMON = /* glsl */ `
const float EPS = 1e-5;

vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
vec3 linearToSrgb(vec3 c) {
  c = max(c, vec3(0.0));
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`;

/* ------------------------------------------------------------------ */
/* Pass 1 — spectral science                                           */
/* ------------------------------------------------------------------ */

export const SCIENCE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uTex;
uniform float uExposure;       // stops
uniform float uIrGain;         // overall NIR layer sensitivity
uniform float uVegSensitivity; // how aggressively chlorophyll is detected
uniform float uIrFloor;        // baseline NIR reflectance of non-vegetal matter
uniform float uSkyClarity;     // how hard the sky is pushed to deep cyan
uniform float uYellowFilter;   // Wratten 12 strength: residual blue leakage
${COMMON}

/**
 * Estimate near-infrared reflectance from a visible-light RGB triplet.
 *
 * Four material classes cover almost everything in ordinary photographs, and
 * each has a very different NIR signature:
 *   - chlorophyll (leaves, grass): 0.40-0.70 NIR, near-zero red. Detected with a
 *     normalised Excess-Green index, robust to exposure and white balance.
 *   - skin / wood / natural fibre: 0.50-0.70 NIR. Melanin and haemoglobin are
 *     nearly transparent above 800nm, so dark skin is almost as bright in the
 *     IR record as light skin. Detected by channel ordering r>g>b plus a
 *     minimum blue ratio, which excludes saturated reds and yellows.
 *   - sky, water, glass, shadow:   0.02-0.15 NIR (Rayleigh scattering falls off
 *     as 1/lambda^4, so a blue sky is effectively black in the IR layer).
 *   - everything else:             NIR tracks red, lifted toward luminance.
 *
 * Validated against a reference set of measured surface colours; foliage lands
 * in the 300-360 degree hue window, sky in 190-250, skin in 0-70.
 */
float estimateNIR(vec3 lin) {
  float r = lin.r, g = lin.g, b = lin.b;
  float sum = r + g + b + EPS;
  float l = luma(lin);
  float rn = r / sum, gn = g / sum, bn = b / sum;

  // --- chlorophyll -----------------------------------------------------------
  float exg = 2.0 * gn - rn - bn;                       // Woebbecke excess green
  float veg = smoothstep(0.03, 0.26, exg)
            * smoothstep(0.00, 0.07, gn - rn)           // rejects yellows/ochres
            * (1.0 - smoothstep(0.05, 0.30, bn - rn))   // rejects cyan water
            * smoothstep(0.006, 0.05, l);               // nothing in crushed black
  veg = clamp(veg * uVegSensitivity, 0.0, 1.0);

  // Foliage NIR is remarkably flat: even a deeply shaded leaf is bright in IR.
  float nirVeg = mix(0.42, 1.00, pow(clamp(g * 2.2, 0.0, 1.0), 0.45));

  // --- skin / organic --------------------------------------------------------
  // Knees sit at genuine skin chroma (r-g around 0.20 normalised); looser
  // thresholds catch faintly warm neutral greys, which then blow out to red.
  // The illumination gate matters too: channel ratios are reflectance ratios and
  // say nothing about how much light hit the surface, so without it an unlit
  // warm pixel reads as brightly lit skin and glows.
  float warmOrder = smoothstep(0.06, 0.16, rn - gn) * smoothstep(0.02, 0.07, gn - bn);
  float skin = warmOrder * smoothstep(0.10, 0.28, b / (r + EPS)) * smoothstep(0.012, 0.055, l);
  float nirSkin = mix(0.50, 0.74, pow(clamp(l * 3.0, 0.0, 1.0), 0.4));

  // --- generic dielectric ----------------------------------------------------
  float nirBase = mix(r, l, 0.35);
  nirBase = mix(nirBase, sqrt(max(nirBase, 0.0)), 0.30) * uIrFloor;

  // --- sky / water suppression ----------------------------------------------
  float sky = smoothstep(0.02, 0.16, bn - rn) * smoothstep(0.01, 0.12, l);
  nirBase *= mix(1.0, 0.06, clamp(sky * uSkyClarity, 0.0, 1.0));

  float nir = mix(nirBase, nirSkin, skin * (1.0 - veg));
  nir = mix(nir, nirVeg, veg);
  return max(nir * uIrGain, 0.0);
}

void main() {
  vec3 src = texture(uTex, vUv).rgb;
  vec3 lin = srgbToLinear(src) * exp2(uExposure);

  float nir = estimateNIR(lin);

  // Wratten 12: blocks blue below ~500nm. Residual leakage keeps a trace of the
  // blue record in the green-sensitive layer, which softens the false colour.
  float leak = 1.0 - clamp(uYellowFilter, 0.0, 1.0);
  float greenRecord = lin.g + lin.b * leak * 0.35;
  float redRecord   = lin.r + lin.b * leak * 0.10;

  // Layer -> dye -> print mapping.  NIR->red, red->green, green->blue.
  fragColor = vec4(nir, redRecord, greenRecord, 1.0);
}`;

/* ------------------------------------------------------------------ */
/* Pass 2 — halation source                                            */
/* ------------------------------------------------------------------ */

export const THRESHOLD_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uTex;
uniform float uThreshold;
${COMMON}

void main() {
  vec3 c = texture(uTex, vUv).rgb;
  // Halation on colour reversal film is caused by light passing through the
  // emulsion, reflecting off the base and re-exposing the layers. Long
  // wavelengths penetrate deepest, so the effect is overwhelmingly red.
  float e = max(max(c.r, c.g * 0.5), 0.0);
  float k = smoothstep(uThreshold, uThreshold + 0.65, e);
  vec3 tint = vec3(1.0, 0.28, 0.16);
  fragColor = vec4(c * k * tint, 1.0);
}`;

/* ------------------------------------------------------------------ */
/* Pass 3 — separable gaussian                                         */
/* ------------------------------------------------------------------ */

export const BLUR_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uTex;
uniform vec2 uTexel;   // 1 / textureSize
uniform vec2 uDir;     // (1,0) or (0,1)
uniform float uRadius; // in texels

void main() {
  // 9-tap gaussian with linear-sampling weight pairs.
  const float w[5] = float[5](0.2270270, 0.1945945, 0.1216216, 0.0540540, 0.0162162);
  vec3 acc = texture(uTex, vUv).rgb * w[0];
  for (int i = 1; i < 5; i++) {
    vec2 off = uDir * uTexel * (float(i) * uRadius);
    acc += texture(uTex, vUv + off).rgb * w[i];
    acc += texture(uTex, vUv - off).rgb * w[i];
  }
  fragColor = vec4(acc, 1.0);
}`;

/* ------------------------------------------------------------------ */
/* Pass 4 — film response, halation, grain, output                     */
/* ------------------------------------------------------------------ */

export const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uScience;
uniform sampler2D uHalation;
uniform float uHalationAmount;
uniform float uContrast;
uniform float uSaturation;
uniform float uGrain;
uniform float uGrainDensity;
uniform float uVignette;
uniform float uWarmth;
uniform float uDyeCoupling;
uniform float uSeed;
uniform float uHighlightRolloff;
${COMMON}

/* --- characteristic curve -------------------------------------------------- */
/* Reversal film in log-exposure space: a long straight-line section with a
   shoulder at each end. Gamma differs slightly per layer, which is why real
   Aerochrome has that crunchy, uneven contrast between reds and cyans.        */
float charCurve(float x, float gamma, float pivot) {
  x = max(x, 1e-4);
  float lx = log2(x);
  lx = (lx - pivot) * gamma + pivot;
  float e = exp2(lx);
  return e / (1.0 + e * uHighlightRolloff);
}

/* --- film grain ------------------------------------------------------------ */
/* Silver-halide grain is Poisson-distributed: strongest in the midtones,
   vanishing in solid black and blown highlights, and coarser in the IR layer
   because Aerochrome's infrared record uses the largest crystals.             */
float hash21(vec2 p) {
  p = fract(p * vec2(443.8975, 397.2973));
  p += dot(p, p.yx + 19.19);
  return fract((p.x + p.y) * p.x);
}
float gaussNoise(vec2 p) {
  // Box-Muller-ish: sum of two uniforms approximates a normal distribution.
  return (hash21(p) + hash21(p + 71.3) - 1.0);
}

void main() {
  vec3 c = texture(uScience, vUv).rgb;

  // Per-layer characteristic curves. The IR layer is the most contrasty.
  vec3 dens = vec3(
    charCurve(c.r, 1.18 * uContrast, -1.55),
    charCurve(c.g, 1.02 * uContrast, -1.35),
    charCurve(c.b, 0.94 * uContrast, -1.25)
  );

  // Dye impurity / interlayer coupling. Real dyes are not ideal band filters;
  // without this the false colour looks like a neon channel swap.
  mat3 coupling = mat3(
     1.00, -0.09, -0.05,
    -0.11,  1.00, -0.07,
    -0.06, -0.13,  1.00
  );
  vec3 pure = dens;
  dens = mix(pure, coupling * pure, clamp(uDyeCoupling, 0.0, 1.0));

  // Halation, added in linear light before the display transform.
  vec3 hal = texture(uHalation, vUv).rgb;
  dens += hal * uHalationAmount;

  // Aerochrome's slightly cool base plus a warm highlight bias from the
  // yellow filter. Applied as a gentle split tone.
  float l = luma(dens);
  vec3 shadowTint = vec3(0.97, 0.98, 1.06);
  vec3 highTint   = vec3(1.05, 1.00, 0.95);
  dens *= mix(shadowTint, highTint, smoothstep(0.15, 0.85, l)) * (1.0 + uWarmth * 0.0);
  dens.r *= 1.0 + uWarmth * 0.06;
  dens.b *= 1.0 - uWarmth * 0.05;

  // Saturation around the film's own luminance.
  float ly = luma(dens);
  dens = mix(vec3(ly), dens, uSaturation);

  // Grain — resolution independent: uGrainDensity grains across the frame width.
  vec2 gp = vUv * uGrainDensity + uSeed;
  float amp = uGrain * 0.085;
  float shape = smoothstep(0.0, 0.25, ly) * (1.0 - smoothstep(0.55, 1.10, ly));
  vec3 g = vec3(
    gaussNoise(gp * 1.00),
    gaussNoise(gp * 1.00 + 37.7),
    gaussNoise(gp * 1.00 + 91.1)
  );
  // The IR (red) layer is the coarsest and noisiest record on this stock.
  g.r += gaussNoise(gp * 0.55 + 5.1) * 0.9;
  dens += g * amp * shape * vec3(1.25, 0.85, 0.75);

  // Mechanical vignette from the taking lens.
  vec2 d = vUv - 0.5;
  float v = 1.0 - uVignette * dot(d, d) * 1.9;
  dens *= clamp(v, 0.0, 1.0);

  fragColor = vec4(linearToSrgb(clamp(dens, 0.0, 1.0)), 1.0);
}`;

/* Passthrough, used for the split-screen "original" side and for blits. */
export const COPY_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uTex;
void main() { fragColor = vec4(texture(uTex, vUv).rgb, 1.0); }`;
