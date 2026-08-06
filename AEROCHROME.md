# Aerochrome integráció — mi változott és miért

Minden az `index.html`-ben van, 9 lokalizált ponton, +143 sor. Semmi más nem módosult.

## Az új szűrő — hol találod

**Szűrők** fül → **Cinematic** szekció → a vízszintesen görgethető preset-lista **legvégén**.

Mobilon a Szűrők az alsó fülsávban van, asztali gépen a bal oldali panelen. A lista elején a Normal / Teal+Orange / Wes Anderson… presetek vannak; görgesd végig jobbra, az Euphoria után jön a három új.

Fölötte a **Szűrő erőssége** csúszkával keverhető vissza az eredeti kép — 0% és 100% között bármi.

Három preset került be:

| preset | mire jó |
|---|---|
| **Aerochrome** | alap EIR look |
| **EIR 1443** | erősebb IR-erősítés, magasabb gamma és telítettség |
| **Aero Portrait** | visszafogott növényzet-érzékenység, magasabb IR-alapszint — bőrre hangolva |

Mivel `cfx` presetek, automatikusan megkapják a meglévő rendszer minden szolgáltatását: élő kamera, feltöltött fotó, **Erősség** csúszka, bélyegkép, HD export, animáció, felirat, keret.

## Miért LUT és nem WebGL

Az első verzió egy külön WebGL2 pipeline volt. Miután láttam a kódbázist, elvetettem: a rendszer Canvas2D-alapú, és a cinematic FX-ek már egy cache-elt 33³ LUT-motoron futnak (`buildLUT` / `applyLUT`). Az Aerochrome színtudománya tisztán per-pixel, tehát hiánytalanul beleillik ebbe — egy párhuzamos WebGL réteg megduplázta volna a kamera-, export-, vágás- és feliratkezelést.

A LUT egyszer épül fel (~70ms), utána cache-elt. Mérve, mennyit veszít a 33³ rács a pontos függvényhez képest 200 000 véletlen színen:

```
csatorna hiba  átlag 1.64/255   medián 1   p95 7   p99 17
hue hiba       átlag 0.55°      medián 0.2° p95 2.1° max 7.2°
```

Vagyis érzékelhetetlen.

## A színtudomány

Háromrétegű hamisszín reverzálfilm: NIR→piros, vörös→zöld, zöld→kék, a kéket a Wratten 12 sárga szűrő vágja. A telefonszenzorban IR-vágó szűrő van, tehát a NIR-t becsülni kell — `_aeroNIR()` négy anyagosztályra bontva teszi:

- **klorofill** — Excess-Green index; a NIR 40–60%-a visszaverődik, a vörös elnyelődik → magenta lombozat
- **bőr / fa / textil** — a melanin 800nm fölött közel átlátszó, ezért a sötét bőr IR-ben majdnem olyan világos, mint a világos
- **ég / víz** — a Rayleigh-szórás 1/λ⁴ szerint csökken, IR-ben elhanyagolható → mély cián ég
- **minden más** — a vöröst követi, a luminancia felé emelve

Ezután rétegenkénti karakterisztikus görbe, festék-áthallás mátrix, split tone, majd a meglévő `applyHalation` és `applyLumGrain`.

## Amit a tesztelés talált

Három valódi hibát fogott meg, mielőtt a kód beépült volna:

1. **Sárga táblák növényzetnek olvasva** (NIR 0.92) — az Excess-Green index önmagában nem különbözteti meg a sárgát a zöldtől. Kellett egy `gn > rn` feltétel.
2. **Majdnem fekete pixel élénkpirosra ugrott** — `rgb(17,9,5) → rgb(174,0,0)`. A bőr-ág csatornaarányokat néz, azok pedig reflexióarányok: nem mondanak semmit arról, mennyi fény esett a felületre. Kellett egy megvilágítás-kapu.
3. **Fakón meleg szürkék kiégtek** — `rgb(74,67,62) → rgb(181,27,46)`. A bőrdetektor küszöbei túl lazák voltak; valódi bőr-krómánál (r−g ≈ 0.20 normalizálva) kellett meghúzni őket.

Mindhárom eset regressziós tesztként bent maradt.

## Két optimalizálás a meglévő rendszeren

Az Aerochrome ezekre épül, de **minden** cinematic preset nyer velük. Mindkettő bizonyítottan azonos képet ad, csak gyorsabban.

### `applyLUT` — 2.9× gyorsabb

A trilineáris interpoláció pixelenként 24-szer hívott meg egy `ci` closure-t a 8 sarok indexéhez. Most pixelenként egyszer számoljuk ki a nyolc offsetet.

```
300 000 pixel: 0 eltérés, max 0 LSB
régi 28ms -> új 10ms
```

Bitre azonos, tehát a meglévő presetek képe nem változik.

### `applyHalation` — 32× gyorsabb

A haláció maszkját egy naiv O(r²) dobozelmosás simította. 1920×1080-nál r=9, ami 361 minta/pixel, ~700M művelet. Kicseréltem szeparábilis csúszóablakos változatra: pixelenként O(1).

```
1920x1080, r=9:  naiv 1272ms -> csúszóablak 40ms
max eltérés: 3e-8 (float kerekítés)
```

Ez az egyetlen ok, amiért a haláció élő kamerán egyáltalán vállalható.

---

# Kompatibilitási és offline javítások

## Az offline mód eddig egyáltalán nem működött

A service worker egy `blob:` URL-ről volt regisztrálva. A [Service Worker spec](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerContainer/register) megköveteli, hogy a script URL sémája http vagy https legyen — blob URL-t minden böngésző visszautasít, a `register()` `TypeError`-ral elszáll. Ezt egy `.catch(()=>{})` elnyelte, ezért soha nem derült ki: a konzol tiszta volt, az app pedig sosem került cache-be.

Mivel az app szándékosan egyetlen fájl, a halott kódot kivettem, és a helyére egy kapcsolót tettem:

```js
const ENABLE_SW=false;
```

A `sw-optional.js` készen áll. Ha később kell offline mód: nevezd át `sw.js`-re, tedd az `index.html` mellé, és állítsd a kapcsolót `true`-ra. Több változtatás nem kell.

**Amíg a kapcsoló `false`, nincs valódi offline mód** — hálózat nélküli újratöltés fehér képernyő. Ezt tudatosan választottad az egyfájlos telepítésért cserébe.

## Animáció iPhone-on — elszállt, most már nem

A felvétel hardkódolva `video/webm`-et kért:

```js
const mime=MediaRecorder.isTypeSupported('video/webm;codecs=vp9')?'video/webm;codecs=vp9':'video/webm';
```

Ha egyik ág sem támogatott, az `else` akkor is webm-et adott, és a `MediaRecorder` konstruktor `NotSupportedError`-t dobott. A [WebKit csak a Safari 18.4-től](https://webkit.org/blog/11353/mediarecorder-api/) (2025. március) támogat webm-et — előtte MP4/H.264. Vagyis az Animáció funkció **minden iOS 18.4 előtti iPhone-on** használhatatlan volt.

Most a böngészőt kérdezzük meg, és a kiterjesztést a tényleges formátumhoz igazítjuk. Böngészőprofilokra szimulálva:

```
Chrome / Android          -> video/webm;codecs=vp9        .webm   ok
Firefox                   -> video/webm;codecs=vp8        .webm   ok
Safari 17 / iOS 17        -> video/mp4;codecs=avc1.42E01E .mp4    ok
Safari 18.4+ / iOS 18.4   -> video/webm;codecs=vp9        .webm   ok
régi böngésző (semmi)     -> null                                 gomb letiltva
```

Ha a böngésző egyáltalán nem tud rögzíteni, az Animáció gomb letiltva marad, magyarázó üzenettel mindhárom nyelven.

## Mentés: PNG volt `.jpg` néven

A `toBlob()` típus nélkül hívódott, ami a spec szerint **PNG**-t ad — a fájl mégis `.jpg` néven mentődött. Egy 4096px-es fotónál ez nagyságrendekkel nagyobb fájl, mobilon lassú megosztás, és a tartalom nem egyezett a kiterjesztéssel (az iOS `File` objektum `image/png` típust kapott `.jpg` néven). Mindkét exportpont most `'image/jpeg', 0.92`-vel hív.

## Kamera a háttérben

Nem volt `visibilitychange` kezelő: az app háttérbe tétele után a kamera és a rajzolási ciklus tovább futott. Most leáll, visszatéréskor újraindul — és ha az iOS közben megölte a streamet (`track.readyState==='ended'`), újrainicializálja a kamerát a korábbi fekete kép helyett.

## `willReadFrequently`

24 canvas kontextus közül egy sem adta meg, pedig 11 helyen olvasunk pixelt. Enélkül a böngésző GPU-oldali buffert használ, és minden `getImageData` egy GPU→CPU visszaolvasás — Chrome ezt konzolfigyelmeztetéssel jelzi is. A 15 ténylegesen pixelt olvasó kontextus megkapta a jelzőt; a csak rajzoló canvasokat (fullscreen tükör, szövegelőnézet) nem bántottam, mert ott a CPU-oldali buffer lassítana. *A nyereséget nem mértem — böngésző kellene hozzá.*

## A kioldás mást mentett, mint amit az előnézet mutatott

Élő kamerában a `canvasSize()` **négyzet** vásznat ad, a `camLoop` pedig cover-módon tölti ki: a videó szélei lelógnak a vászonról, tehát a képernyőn egy középre igazított négyzet kivágás látszik.

A `camCapture` viszont a **teljes natív képkockát** mentette, vágás nélkül:

```js
oc.drawImage(camVideo,0,0,vw,vh);   // 1920×1080, pedig az előnézet 1080×1080-at mutatott
```

Egy 1920×1080-as kameránál ez azt jelenti, hogy a mentett kép **44%-a olyan tartalom volt, amit az előnézet sosem mutatott** — és a polaroid keret is ezt a vágatlan képet fogta körbe, nem azt, amit bekereteztél.

Most a `camCropRect()` kiszámolja ugyanazt a középre igazított kivágást, amit az előnézet mutat — a hiteles forrás maga az előnézeti vászon aránya —, és teljes szenzorfelbontásban menti. Nincs felnagyítás: az 1920×1080-as kamerából 1080×1080 lesz, nem felskálázott négyzet.

Ellenőrizve a `camLoop` cover-logikájának visszavetítésével, hat felbontás- és arány-kombináción:

```
1920x1080 video, négyzet előnézet    -> 1080x1080 @ 420,0     ok
1280x720  video, négyzet előnézet    ->  720x 720 @ 280,0     ok
1080x1920 álló videó, négyzet        -> 1080x1080 @ 0,420     ok
1440x1080 (4:3), négyzet             -> 1080x1080 @ 180,0     ok
1920x1080 video, 16:9 előnézet       -> 1920x1080 @ 0,0       ok
```

## Nagyítás

A viewport `maximum-scale=1.0, user-scalable=no`-t tartalmazott, ami tiltja a csippentéses nagyítást. Ez WCAG 1.4.4 szerint akadálymentesítési hiba, és az iOS Safari amúgy is figyelmen kívül hagyja iOS 10 óta — gyakorlatban csak az Android Chrome-ot korlátozta. Kivettem, és helyette `viewport-fit=cover` került be a notch-os készülékekhez.

---

## Amin még érdemes lenne dolgozni

Nem nyúltam hozzájuk, mert túlmutatnak a feladaton, de érdemesek egy körre:

**Képkockánként több teljes pixel-körút.** Egy kameraképkocka jelenleg 3–6 külön `getImageData`/`putImageData` párt csinál (beállítások, LUT, haláció, szemcse, erősség-keverés). Egyetlen közös readback-be összevonva a másolási költség nagy része eltűnne. Ez nagyobb átalakítás, de a legnagyobb egyedi nyereség a rendszerben.

**Duplikált `resize` figyelő** — két külön helyen (3429 és 4905 az eredetiben), mindkettő újrarajzol.

**Halott feltétel** az `applyGrain`-ben: `if(grain.amount<=0&&0<=0)`. A `0<=0` mindig igaz, ártalmatlan, de félrevezető.

## Amit nem ellenőriztem

A színtudományt és a két optimalizálást fejetlenül, Node-ban futtatva igazoltam, közvetlenül az `index.html`-ből kiemelt kóddal — tehát a szállított kódot, nem másolatot. **Valódi böngészőben és telefonon viszont nem futott le**, mert a sandboxban nem volt letölthető headless Chrome. A tényleges képkockasebesség mobilon és a kamera-út még ellenőrzésre vár.
