# VIPACH · Aerochrome

Kodak Aerochrome (EIR) infravörös hamisszín-film szimuláció, valós időben a mobil kamerájára és feltöltött fotókra. Nulla függőség, tiszta ES modulok, WebGL2. GitHub Pages-re változtatás nélkül feltölthető.

## Mit csinál

Az Aerochrome egy háromrétegű hamisszín reverzálfilm: az egyik réteg a közeli infravörösre (700–900 nm) érzékeny, a másik kettő a vörösre és a zöldre. A kék rétegzést egy kötelező sárga (Wratten 12) szűrő vágja le. A rétegek így nyomtatódnak:

| felvevő réteg | festék | megjelenő szín |
|---|---|---|
| NIR | cián | **piros** |
| vörös | sárga | **zöld** |
| zöld | magenta | **kék** |

Mivel a klorofill a NIR 40–60%-át visszaveri, de a vöröset elnyeli, a növényzet karmazsin/magenta lesz. Az ég sötét cián (a Rayleigh-szórás IR-ben elhanyagolható), a bőr pedig viaszos rózsaszín-sárga (~55% NIR-reflexió).

Telefonkamerában van IR-vágó szűrő, tehát a NIR csatornát **becsülni** kell a látható RGB-ből. Ezt teszi az `estimateNIR()` a shaderben, három anyagosztályra bontva: klorofill (Excess-Green index alapján), dielektrikumok/bőr, illetve ég/víz (kékdominancia alapján elnyomva).

A pipeline négy menetes:

1. **science** – sRGB → lineáris → NIR becslés → hamisszín rétegleképzés (RGBA16F pufferbe)
2. **threshold** – halation forrás kinyerése fél felbontáson
3. **blur** – szeparábilis Gauss, két iteráció
4. **composite** – rétegenkénti karakterisztikus görbe, festékáthallás-mátrix, halation, filmszemcse, vignetta → sRGB

Nem csatornacsere és nem LUT: a görbék, a szemcse és a halation fizikai modellből jönnek, ezért nagy felbontáson is tartja magát.

## Használat

```bash
# bármilyen statikus szerver, ES modulokhoz kell a http(s)
python3 -m http.server 8080
```

Majd `http://localhost:8080`. A kamera **HTTPS-t vagy localhostot igényel** — GitHub Pages jó.

### GitHub Pages

A repo gyökerébe másolva Settings → Pages → Source: GitHub Actions. A `.github/workflows/pages.yml` már bent van. (Vagy „Deploy from branch”, mert a `.nojekyll` is megvan.)

## Integráció a meglévő rendszerbe

A `src/aerochrome.js` és `src/shaders.js` önmagában teljes és framework-független — a többi fájl csak demó héj. Bármilyen stackbe bemásolható.

```js
import { AerochromeRenderer, PRESETS } from './aerochrome.js';

const renderer = new AerochromeRenderer(canvas);

// élő kamera
function loop() {
  requestAnimationFrame(loop);
  canvas.width = video.videoWidth; canvas.height = video.videoHeight;
  renderer.render(video);          // <video>, <img>, <canvas> vagy ImageBitmap
}

// feltöltött fotó, natív felbontáson exportálva
const blob = await renderer.renderToBlob(imgElement, { type: 'image/jpeg', quality: 0.95 });
```

### API

| tag | leírás |
|---|---|
| `new AerochromeRenderer(canvas, params?)` | WebGL2 kontextust nyit a canvasen |
| `.render(source)` | egy kocka kirajzolása; rAF-ból hívható |
| `.renderToBlob(source, opts)` | offscreen újrarenderelés natív felbontáson → `Promise<Blob>` |
| `.setParams({...})` | paraméterek összefésülése |
| `.setPreset(name)` | visszaállítás alapra + preset |
| `.setMirror(bool)` | tükrözés (előlapi kamerához) |
| `.animateGrain` | `true` élőben, `false` állóképnél (különben villog a szemcse) |
| `.hdr` | `false`, ha az eszköz nem tud float target — automatikus 8 bites tartalék |
| `.dispose()` | GL erőforrások felszabadítása |

### Paraméterek

`exposure`, `irGain`, `vegetationSensitivity`, `irFloor`, `skyClarity`, `yellowFilter`, `contrast`, `saturation`, `halation`, `halationRadius`, `halationThreshold`, `grain`, `grainDensity`, `vignette`, `warmth`, `dyeCoupling`, `highlightRolloff`. Alapértékek: `DEFAULTS`.

Presetek: `aerochrome`, `aerochrome-1443`, `faded-stock`, `deep-summer`, `portrait`.

### React példa

```jsx
function AerochromeView({ source }) {
  const ref = useRef(null);
  const r = useRef(null);
  useEffect(() => {
    r.current = new AerochromeRenderer(ref.current);
    return () => r.current.dispose();
  }, []);
  useEffect(() => { source && r.current.render(source); }, [source]);
  return <canvas ref={ref} />;
}
```

## Teljesítmény

- Élőben a canvas backing store DPR-je 1.5-re van vágva; 1080p-n négy menet mobil GPU-n ~60fps.
- A halation fél felbontáson fut.
- Az export külön, natív felbontáson renderel — a preview minősége nem korlátozza a mentést.
- A rejtett tabon leáll a rAF loop; a `webglcontextlost` kezelve van.

## Tesztek

```bash
npm test
```

- `test/colour-science.test.mjs` — a shader színtudományának CPU portja. Mért valós felszínszínekre ellenőrzi, hogy a hue a valódi Aerochrome ablakaiba esik: lombozat 300–360°, ég 190–250°, bőr 0–70°.
- `test/uniforms.test.mjs` — statikus egyeztetés a renderer és a shaderek között. Az elgépelt uniform-nevet a WebGL némán elnyeli (null location), ezt fogja meg.

Mindkettő fut CI-ban (`.github/workflows/test.yml`).

## Böngészőtámogatás

WebGL2 szükséges (iOS 15+, Chrome/Firefox/Edge minden aktuális verzió). Float render target hiányában automatikus 8 bites fallback. A kamera secure contextet igényel.

## Licenc

MIT.
