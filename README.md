# El mismo Sol, trece cielos distintos (`astronomical-distances` v2.1)

Observatorio planetario interactivo en español (**HTML + CSS + JavaScript puro, cero librerías externas ni paso de compilación**), respaldado por una **base de datos física precalculada (`ADL2`) de 41 bandas espectrales**, **modelos digitales de elevación abiertos (`ADDM`) de misiones NASA PDS / USGS** y **13 panoramas equirectangulares 360° HDR + 7 secuencias volumétricas** renderizados con **Blender 4.2.7 Cycles** en el supercomputador **`kuhpc` (`sixhour`)**.

> **Repositorio hermano (del átomo a la estrella):** [atomic-simulation](https://github.com/alrobles/atomic-simulation) ([demo en vivo](https://alrobles.github.io/atomic-simulation/)) construye la escala desde los orbitales cuánticos y los espectros NIST hasta la fusión nuclear del Sol.

## Las vistas

| Página | Qué muestra |
|---|---|
| [`index.html`](index.html) | **Portada interactiva**: arranca frente al Monte Sharp en el Cráter Gale de Marte con control en vivo de la elevación solar, recorrido narrativo en cuatro actos, procedencia abierta declarada y tres rutas según el tiempo disponible. |
| [`cielo.html`](cielo.html) | **Observatorio planetario (Modo Contemplación + Instrumentos)**: lienzo WebGL2 a pantalla completa sin barras laterales invasivas, arrastre directo del propio Sol, selector entre **`En vivo`**, **`Observatorio 360°` (Cycles HDR)** y **`Cine HPC`**, capa **`¿Qué está medido?`** y cajón deslizante con **espectrómetro de 32 bandas (`380–780 nm`)**, **telescopio solar ND**, **tarjeta gris del 18 %** y calculadora de **penumbra solar finita**. |
| [`escala.html`](escala.html) | **Escala angular, cono 1/*r*² y teorema de Liouville**: discos solares a escala angular exacta (zoom 1×, 6× y 24×), cono divergente de fotones, pulso de luz a velocidad *c* y reto conceptual del telescopio frente a la tarjeta gris. |
| [`mercurio.html`](mercurio.html) | **Resonancia 3:2 y el doble amanecer de Mercurio**: integración exacta de la ecuación de Kepler (*e* = 0,20563) mostrando los **8,11 días terrestres** retrógrados alrededor del perihelio y las tres bandas de longitud Oeste cerca de 90° O. |
| [`renders.html`](renders.html) | **Archivo completo KU HPC (Cycles 360° HDR vs WebGL2)**: los **13 panoramas 360° HDR Dual-WebP** con micro-desplazamiento adaptativo y las **7 animaciones volumétricas** sincronizados en giro de cámara con el motor WebGL2 en vivo. |

## Arquitectura física v2.1

1. **Fotometría solar exacta, refracción atmosférica y penumbra finita (`js/astro.js`, `js/adl_loader.js`, `js/raytracer.js`):**
   - Radio angular exacto $\alpha_\odot = \arcsin(R_\odot/r)$, ángulo sólido racionalizado $\Omega_\odot = \frac{2\pi x^2}{1 + \sqrt{1 - x^2}}$ inmune a cancelación numérica y cuadratura sub-píxel $|\mathbf{\Delta} \times \mathbf{s}|^2 \le \sin^2\alpha_\odot |\mathbf{d}|^2$ estable en `float32` hasta Plutón ($0,81'$).
   - Refracción atmosférica diferencial en el horizonte (fórmula de Saemundsson/Bennett escalada por refractividad planetaria: $34,5'$ y achatamiento vertical del $\sim 16\,\%$ al ponerse el Sol en la Tierra; ángulo crítico de super-refracción de $1,68^\circ$ a $92\,\text{bar}$ en la superficie de Venus).
   - Integral analítica exacta $f_u(q)$ del disco solar finito recortado por aristas topográficas con oscurecimiento de limbo lineal $u_\lambda$, capturando el **contraste de penumbra de $128,4\times$** entre Mercurio en perihelio ($30,2\,\text{m}$ a $1\,\text{km}$) y Plutón ($24\,\text{cm}$ a $1\,\text{km}$).
2. **Base espectral precalculada `ADL2` en 41λ + 8 bandas GPU *correlated-k* (`hpc/spectral_optics.py`, `hpc/spectral_db.py`, `assets/adl2/`):**
   - Transferencia radiativa esférica de 41 bandas (`380–780 nm`, paso `10 nm`) con absorción molecular *correlated-k* ($\text{O}_3$ Chappuis, $\text{CH}_4$ en $619/727\,\text{nm}$, $\text{H}_2\text{O}$ y gotas de $\text{H}_2\text{SO}_4$), proyectada a **CIE 1931 XYZ** en texturas GPU 3D `RGB9_E5` (órdenes múltiples $L_{\ge 2}$ con ramas estrictamente separadas en $\mu_g(h)$) más tablas GPU `RGBA32F` de **8 bandas espectrales** (`uAdlTSunTex` y `uAdlOptics8Tex`) para extinción solar directa, dispersión simple $L_1$ y atenuación de anillos de Saturno tanto en vivo como en panoramas 360° HDR, con verificación criptográfica `SHA-256` contra `manifest.json`.
   - Teselas perezosas Tipo 2 de **32 bandas** (`*_spec32.bin.gz`) con transmitancia directa de 32 canales (`directSunTrans32`) sobre el disco solar y tabla accesible en vivo (`#specTable`).
3. **Relieve abierto real `ADDM` y procedencia `¿Qué está medido?` (`hpc/planetary_dem.py`, `assets/dem/`):**
   - Extracción por `HTTP Range` de ventanas reales de dominio público en formato entero `R16UI` (`uint16` con codificación delta por filas), curvatura planetaria exacta $d^2/(2R_p)$, cotas de horizonte en 24 sectores acimutales ($4,12''$ de cuantización) y BRDFs físicas (Hapke con pico de oposición, Oren–Nayar, hielo Fresnel + SSS y océano dieléctrico de Cox–Munk):
     - **Marte:** Cráter Gale frente al Monte Sharp (`Mars_HRSC_MOLA_BlendDEM_Global_200mp_v2`, $5\,148\,\text{m}$ de desnivel).
     - **Tierra:** Costa volcánica de Hawái y Océano Pacífico (`USGS 3DEP`, $36\,\text{m/px}$).
     - **Mercurio:** Cuenca ecuatorial del doble amanecer en $90,85^\circ\,\text{O}$ (`MESSENGER MLA+MDIS`, $665\,\text{m/px}$).
     - **Venus (0 km):** Pie de Maxwell Montes (`Magellan GTDR`, escarpe de $9,4\,\text{km}$).
     - **Plutón:** Sputnik Planitia frente a Al-Idrisi Montes (`New Horizons LORRI/MVIC`, $300\,\text{m/px}$).
     - **Europa:** Crestas de hielo en Rhadamanthys Linea (`Galileo SSI` + relieve derivado acotado).
     - **Titán:** Sitio de aterrizaje `Huygens DISR` (Adiri / Shangri-La) + contexto `Cassini ISS`.
4. **Panoramas 360° HDR con micro-desplazamiento adaptativo en KU HPC (`hpc/cycles_panorama_worker.py`, `hpc/hdr_packager.py`, `assets/panos/`):**
   - Malla anular polar dividida en campo cercano con subdivisión adaptativa experimental de Cycles (`NearMicroTerrain360`) + campo lejano DEM (`FarDEMTerrain360`), empaquetada sin Git LFS ni trampas CORS como **Dual-WebP HDR (`4096×2048` Base AgX + `2048×1024` Mapa de ganancia RGB $\log_2$)**.

## Estructura del repositorio

```
index.html                      portada interactiva frente al Monte Sharp y narrativa en 4 actos
cielo.html                      observatorio contemplativo + cajón deslizante de instrumentos
escala.html                     comparador angular exacto, cono 1/r² y pulso de luz
mercurio.html                   resonancia 3:2 y bandas de doble amanecer en Mercurio
renders.html                    comparador sincronizado 360° HDR y vídeos Cycles (KU HPC) vs WebGL2
css/style.css                   sistema visual compartido sin dependencias
js/astro.js                     constantes IAU, Kepler, Mercurio 3:2, columna unificada de Venus y cuadratura
js/atmosphere.js                cáscara esférica estable, anillos de Saturno y solver SOS de respaldo
js/adl_loader.js                decodificador binario ADL2 (RGB9_E5/FP16), ADDM (R16UI), penumbra f_u(q) y AgX
js/raytracer.js                 motor WebGL2 GLSL 300 es (LUTs 3D, DEM R16UI, visor 360° HDR, Display-P3)
js/index.js                     control interactivo de portada y carga diferida bajo el pliegue
js/cielo.js                     interfaz contemplativa, arrastre directo del Sol y espectrómetro de 32 bandas
js/escala.js                    interfaz de escala.html
js/mercurio.js                  interfaz de mercurio.html
js/renders.js                   comparador sincronizado de los 13 panoramas 360° y vídeos HPC
assets/adl2/                    11 perfiles espectrales Tipo 1 (CIE XYZ) y Tipo 2 (32 bandas) (.bin.gz)
assets/dem/                     7 paquetes topográficos reales R16UI + horizontes + albedos WebP
assets/panos/                   13 panoramas 360° HDR Dual-WebP + miniaturas Hero WebP (web)
assets/renders/                 7 secuencias volumétricas WebM/MP4 y fotogramas PNG (web)
data/kuhpc_renders/             maestros sin pérdida de KU HPC (.exr 16-bit 4K + secuencias .png; también en Release v2.0.0)
hpc/spectral_optics.py          óptica espectral de 41 bandas (380–780 nm) y bandas correlated-k
hpc/spectral_db.py              generador de teselas ADL2 Tipo 1 y Tipo 2 con separación en μ_g
hpc/tiff_range_reader.py        lector ligero de ventanas GeoTIFF en la nube vía HTTP Range
hpc/planetary_dem.py            extractor de DEMs NASA PDS / USGS y precalculador de horizontes
hpc/cycles_panorama_worker.py   worker headless Blender 4.2.7 Cycles 360° EXR + micro-desplazamiento
hpc/hdr_packager.py             codificador HDR Dual-WebP con mapa de ganancia RGB log₂
hpc/blender_sky_worker.py       worker de animaciones volumétricas para Blender 4.2.7 Cycles
hpc/submit_kuhpc.py             orquestador Slurm en sixhour (vídeos y panoramas 360° HDR)
tests/check.js                  suite automática de física, colorimetría, DEMs y activos KU HPC
tests/mobile_check.py           suite E2E Playwright para vistas móviles (retrato/paisaje, gestos y accesibilidad)
tests/security_check.py         auditoría defensiva estática + Playwright (CSP estricto, integridad y aislamiento)
docs/AGENT_DISCUSSIONS.md       registro de paneles multi-agente (Antigravity + Devin + Muse)
```

## Verificación automática

```bash
# Sintaxis y suite completa de física, ADL2, DEMs y activos HPC en Node (0 dependencias)
for f in js/*.js tests/*.js; do node --check "$f" || exit 1; done
node tests/check.js

# Suite E2E móvil con Playwright (320x568, 375x667, 390x844, 844x390 paisaje, pellizco multitáctil y modo Cine)
python3 tests/mobile_check.py

# Auditoría defensiva de seguridad web (estática + CSP activo en navegador; admite --url https://...)
python3 tests/security_check.py

# Compuerta estática de calidad Python para todo el pipeline y pruebas
python-factory-gate --with-ruff .
```

## Licencia

MIT — ver [`LICENSE`](LICENSE). © 2026 alrobles Factory · Ángel Luis Robles Fernández.
