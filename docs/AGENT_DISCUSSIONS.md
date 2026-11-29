# Registro de Discusiones Multi-Agente (`Antigravity` + `Devin GPT-6.2 Astra` + `Muse`)

Siguiendo la metodología **Orchestrator-Signed Agentic Factory**, el modelo astrofísico, los shaders GLSL, el pipeline volumétrico de Blender 4.2.7 Cycles en `kuhpc` y las vistas educativas de `astronomical-distances` pasaron por rondas iterativas de debate y auditoría adversarial entre tres agentes independientes:
- **Antigravity (Gemini 4 Carbon High)** — arquitectura, síntesis matemática, implementación e integración HPC.
- **Devin (`gpt-6-2-astra-high`)** — auditoría astrofísica, pruebas en GPU OpenGL ES 3.2 y verificación de código fuente de Cycles 4.2.7.
- **Muse (`muse-spark-1.3`, Meta US)** — análisis de transferencia radiativa, invariantes fotométricos, ergonomía didáctica y coherencia GPU/CPU.

---

## Ronda 1A — Diseño Físico y Arquitectónico Inicial

### Hallazgos clave consensuados
1. **Invariancia de la radiancia superficial (Teorema de Liouville) vs ley $1/r^2$:**
   - Tanto **Devin** como **Muse** remarcaron que escalar los píxeles resueltos del disco solar por $1/r^2$ viola la conservación de la intensidad específica en el vacío. La radiancia central $I_{\lambda,c} = F_{\perp,\lambda}(1\,\text{au}) / [\pi (R_\odot/\text{au})^2 (1 - u_\lambda/3)]$ se calibra una sola vez a $1\,\text{au}$; lo que decrece como $1/r^2$ es el ángulo sólido $\Omega_\odot = \frac{2\pi x^2}{1 + \sqrt{1-x^2}}$.
2. **Cancelación catastrófica en `float32` sobre gigantes gaseosos:**
   - En Júpiter ($R_p = 69\,911\,\text{km}$), la separación entre dos `float32` consecutivos a escala planetocéntrica es **7,81 m**, borrando la altura de un observador a 1,7 m. Ambos agentes derivaron la intersección cuadrática restada $C = (h_0 - H)(2R_p + h_0 + H)$ y la altitud racionalizada $h(t) = u / (\sqrt{R_p^2 + u} + R_p)$.
3. **Corrección del selector vertical de Venus:**
   - **Devin** señaló que $55\,\text{km}$ en Venus se encuentra *dentro* del manto nuboso de $\text{H}_2\text{SO}_4$ ($48\text{–}70\,\text{km}$), no sobre su cima. Se incorporaron los tres niveles físicos: `0 km` (superficie, 92 bar), `55 km` (interior nuboso templado) y `72 km` (cima despejada sobre el techo de nubes).
4. **Atardecer azul marciano:**
   - Requiere tanto $\omega_0(\lambda)$ decreciente hacia el azul (absorción hematítica) como asimetría frontal $g_1(\lambda)$ creciente hacia $450\,\text{nm}$ ($2\pi r/\lambda$ mayor en el azul).
5. **Trampa del nodo `Volume Absorption` y `volume_bounces` en Blender 4.2.7 Cycles:**
   - **Devin** identificó en `intern/cycles/kernel/svm/closure.h` que `ShaderNodeVolumeAbsorption` multiplica `Density × (1 − Color)` (al revés que `Volume Scatter`, que usa `Density × Color`), y que `volume_bounces` vale `0` por defecto en Blender 4.2.7. Antigravity lo verificó empíricamente en Blender 4.2.7 local con una losa EXR (`[0.8184, 0.4485, 0.367]` frente a $e^{-(1-C)} = [0.8187, 0.4493, 0.3679]$), evitando que el metano de Neptuno se renderizara rojo en lugar de azul cobalto.

---

## Ronda 1B — Cruce de Críticas y Cierre de Ecuaciones

1. **Eliminación de umbral sub-píxel y no duplicación de PSF ocular:**
   - **Devin** y **Muse** coincidieron en eliminar cualquier corte abrupto en $3\sigma_{\text{pix}}$ (que causaba un salto de brillo en Júpiter/Saturno) y en repartir el flujo solar como $(1 - \eta)L_{\text{dir}} + \eta F_\perp T_{\text{sol}} P_{\text{halo}}(\psi)$ con $\int_{4\pi} P_{\text{halo}}\,d\Omega = 1$ para no contar dos veces la energía del disco.
2. **Signo planetográfico exacto y topología de las bandas del doble amanecer en Mercurio:**
   - El cruce entre **Muse**, **Devin** y **Antigravity** fijó $H_\odot(t, \lambda_O) = \frac{3}{2}nt - \nu(t) - \lambda_O$ (positivo hacia el Oeste), demostrando que en $\Delta t = 8,11\,\text{d}$ el centro solar retrocede $\Delta H = 1,114^\circ$. Como $\alpha_{\odot,\text{peri}} = 0,864^\circ < \Delta H < 2\alpha_{\odot,\text{peri}} = 1,729^\circ$, las bandas de doble amanecer del **limbo superior** ($90,29^\circ\text{–}91,41^\circ\,\text{O}$) y del **limbo inferior** ($88,59^\circ\text{–}89,70^\circ\,\text{O}$) son **mutuamente disjuntas**, mientras que la banda del **centro solar** ($89,44^\circ\text{–}90,56^\circ\,\text{O}$) solapa parcialmente con ambas.

---

## Ronda 2 — Auditoría Adversarial del Código Implementado y del Worker HPC

Con los módulos iniciales pasando 37 pruebas, **Devin** (ejecutando además el shader GLSL sobre OpenGL ES 3.2 en GPU local) y **Muse** destaparon errores sutiles que fueron corregidos antes del despliegue:

1. **Pérdida total del disco solar en GPU `float32` para Neptuno y Plutón (`js/raytracer.js`):**
   - *Causa detectada por Devin:* `cosAlpha2 = 1.0 - sinAlpha * sinAlpha` redondeaba exactamente a `1.0` en `float32` cuando $\sin\alpha_\odot \sim 1,2\times 10^{-4}$ ($\sin^2\alpha_\odot \sim 1,4\times 10^{-8} < \varepsilon_{\text{float32}}$), anulando la fotosfera en GPU mientras en CPU (`float64`) pasaba los tests.
   - *Solución aplicada:* reformulación del cono mediante $|\mathbf{\Delta} \times \mathbf{s}|^2 \le \sin^2\alpha_\odot |\mathbf{d}|^2$ en coordenadas centradas $(u - s_u, v - s_v, 0)$, verificada con simulación `Math.fround` bit a bit (`0,109 %` de diferencia GPU/CPU en Plutón).
2. **Cierre energético no tautológico en el solver SOS (`js/atmosphere.js`):**
   - *Causa detectada por Devin y Muse:* definir $A = 1 - R - T$ ocultaba pérdidas de discretización a $\tau = 32$.
   - *Solución aplicada:* integración exponencial analítica exacta de la fuente solar y difusa dentro de cada celda, matriz de fase doblemente normalizada por Sinkhorn y cálculo independiente de $A_{\text{atm}}$ integrando $(1 - \omega_0)$, reduciendo el residuo real $|1 - R - T - A|$ en $\tau = 32, \omega_0 = 1$ de `54 %` a **`0,03 %`**.
3. **Bloqueo de contexto HTML5 y límite de uniformes WebGL2 (`js/raytracer.js`):**
   - *Causa detectada por Devin:* pedir dos bancos de perfiles superaba los 224 vectores mínimos garantizados por WebGL2, y llamar `getContext("webgl2")` sobre el canvas visible impedía obtener después `getContext("2d")` si fallaba el enlace.
   - *Solución aplicada:* sondeo previo en un canvas auxiliar fuera del DOM, banco único de 36 nodos con `gl.scissor` en dos pasadas para la vista partida y caché LRU del solver SOS.
4. **Geometría de cámara, lámpara `SUN`, ventana `[-8,2, +8,2] d` y cáscara parabólica en `hpc/blender_sky_worker.py`:**
   - *Causas detectadas por Antigravity, Devin y Muse:* rotación `90 - elev` ponía el Sol detrás de la cámara; faltaba conectar $(x^2+y^2)/(2R_p)$ en `AtmosphereShellBox`; la ventana `[-6,2, +6,2] d` de Mercurio dejaba fuera los contactos de $\pm 7,1\,\text{d}$ y la cresta del cráter tapaba los $0,56^\circ$ de la primera salida.
   - *Solución aplicada:* `elev - 90°` con esfera fotosférica `visible_camera` sin doble iluminación, grafo nodal parabólico completo, brecha despejada en el acimut del amanecer con ventana `[-8,2, +8,2] d` en reproducción cronológica, anillos concéntricos reales para Saturno y `--python-exit-code 1` en Slurm.

---

## Ronda 3 — Revisión Integral Pre-Publicación (Frontend, HPC Sharded y Regresión)

En la última ronda previa al despliegue en GitHub Pages, **Devin** y **Muse** auditaron las cinco vistas HTML, los controladores interactivos, los scripts de Slurm y la suite `tests/check.js`:

1. **Paridad de oblicuidad `cosPsi` en `float32` y conservación fuera de eje (`js/raytracer.js`, `tests/check.js`):**
   - Se incorporó el factor exacto de escorzo $\cos\psi$ dentro del simulador bit a bit `integrateSolarPixelFloat32Sim` para reflejar el shader GLSL y se verificó la conservación del flujo sub-píxel fuera del eje óptico tanto en `float64` (`< 0,2 %`) como en `float32` (`< 0,4 %`).
2. **Cierre analítico de absorbente puro y umbral estricto en SOS (`tests/check.js`):**
   - Se endureció la prueba conservativa ($\tau = 32, \omega_0 = 1$) a un residuo `< 0,05 %` y se añadió la verificación analítica exacta para un medio puramente absorbente ($\omega_0 = 0, A_{\text{suelo}} = 0 \implies R = 0, T = e^{-\tau/\mu_0}, A = 1 - e^{-\tau/\mu_0}$).
3. **Ejecución distribuida `cpu-sharded` en `kuhpc` sin condiciones de carrera (`hpc/`):**
   - Ante la ocupación de ranuras GPU por usuario en `sixhour`, se incorporó el modo `cpu-sharded` (`56 tareas × 24 CPUs = 1 344 núcleos`) con escritura atómica de `render_meta.json` restringida al shard inicial (`start_frame == 1`), guarda para shards ociosos (`START > TOTAL_FRAMES`) y validación íntegra de cabeceras/`IEND` tanto en secuencias PNG como en los fotogramas maestros `*_still.png`.
4. **Coherencia editorial, accesibilidad y CI estricta (`*.html`, `tests/check.js`):**
   - Se unificó el catálogo de **13 escenarios** en textos y metadatos, se precisó la disjunción entre las bandas de limbo superior e inferior de Mercurio frente al solapamiento parcial del centro solar, y se añadieron controles accesibles por teclado y `prefers-reduced-motion`.

---

## Ciclo v2.0 — Rondas V2-1 y V2-2: Base Espectral `ADL2`, DEMs Abiertos NASA/USGS, Panoramas 360° HDR y UX Contemplativa

Para elevar la calidad visual, el realismo topográfico y la inmediatez de la interfaz aprovechando el clúster `kuhpc` sin rebasar los límites de GitHub Pages, se celebraron dos nuevas rondas de diseño y crítica cruzada entre **Antigravity**, **Devin (`gpt-6-2-astra-high`)** y **Muse**:

### Consensos técnicos de Rondas V2-1 y V2-2
1. **Separación estricta de ramas en el horizonte geométrico $\mu_g(h)$ y perspectiva aérea finita (`ADL2`):**
   - **Devin** advirtió que interpolar una única tabla 4D a través de $\mu_v = \mu_g(h)$ mezcla el cielo brillante del horizonte con la superficie oscura bajo la tangente, generando un halo falso. Se dividió `ADL2` Tipo 1 en dos texturas WebGL2 3D `RGB9_E5` independientes (`uAdlSkyTex` para $\mu_v \ge \mu_g$ y `uAdlGndTex` para $\mu_v \le \mu_g$) en **CIE 1931 XYZ** integradas sobre **41 bandas (`380–780 nm`)** con bandas *correlated-k* ($\text{O}_3$ Chappuis, $\text{CH}_4$ en $619/727\,\text{nm}$, $\text{H}_2\text{O}$ y $\text{H}_2\text{SO}_4$), más teselas perezosas Tipo 2 de **32 bandas** para el espectrómetro interactivo.
   - Sobre relieve cercano (`hitDEM`), la marcha atmosférica termina exactamente en la intersección $d_{\text{hit}}$ ($0 \to d_{\text{hit}}$) en lugar de aplicar extinción hasta el infinito.
2. **Almacenamiento óptimo en GitHub Pages (cero Git LFS, cero trampas CORS de Releases):**
   - **Devin** y **Muse** demostraron que Git LFS publica punteros de texto en GitHub Pages y que `github.com/.../releases/download/...` redirige (`302`) a `objects.githubusercontent.com` sin cabecera `Access-Control-Allow-Origin`, bloqueando `fetch()` y texturas WebGL2. Servir `.bin.gz` (descomprimidos con `DecompressionStream('gzip')`) y Dual-WebP desde el mismo origen mantiene todo el proyecto v2.0 muy por debajo del límite de `1 GB` de Pages con cero fricción CORS.
3. **DEMs reales en `gl.R16UI` (`ADDM`), penumbra exacta $f_u(q)$ y honestidad `¿Qué está medido?`:**
   - **Muse** propuso cuantificar el contraste extremo de penumbra solar $w = 2D\tan(\theta_\odot/2)$ (**$128,4\times$** entre Mercurio en perihelio y Plutón) mediante la integral analítica cerrada $f_u(q)$ con oscurecimiento de limbo lineal y cotas de horizonte en 24 sectores acimutales ($4,12''$ de resolución).
   - **Devin** verificó la disponibilidad real de DEMs en NASA PDS / USGS: se adoptaron 7 estaciones sólidas medidas (**Cráter Gale / Monte Sharp** en Marte, **costa volcánica de Hawái** en la Tierra, **cuenca $90,85^\circ\,\text{O}$** en Mercurio, **pie de Maxwell Montes** en Venus, **Sputnik Planitia / Al-Idrisi Montes** en Plutón, **Rhadamanthys Linea** en Europa y **sitio Huygens DISR** en Titán) más una capa interactiva **`¿Qué está medido?`** que distingue píxel a píxel altimetría observada, relieve derivado y micro-relieve sintetizado.
4. **Panoramas 360° HDR Dual-WebP con micro-desplazamiento adaptativo en Cycles 4.2.7:**
   - Se dividió la malla polar en `NearMicroTerrain360` ($r \le 90\,\text{m}$, subdivisión adaptativa experimental desplazando solo el residuo métrico de alta frecuencia) y `FarDEMTerrain360` ($90\,\text{m}\text{–}28\,\text{km}$), reduciendo el pico de memoria de `7,4 GB` a `< 1 GB` local / `~5 GB` en 24 hilos CPU.
   - Para evitar la desaturación cromática de un mapa de ganancia escalar sobre aureolas saturadas (Venus, Marte, Neptuno), `hdr_packager.py` codifica un **mapa de ganancia RGB por canal en $\log_2$** sobre la base SDR AgX real decodificada (`~1,9 %` de error mediano de reconstrucción HDR).
5. **Interfaz en dos capas (*Modo Contemplación* + *Modo Instrumentos*):**
   - Ambos agentes coincidieron en eliminar el `setInterval` automático de la portada y la barra lateral fija de `cielo.html`: el usuario entra en `< 2 s` a un cielo a pantalla completa donde puede arrastrar directamente el Sol, conservar siempre accesible el deslizador `Momento` y abrir bajo demanda el cajón deslizante de instrumentos (sin reflujo del lienzo).

---

## Ronda V2-3 — Auditoría Adversarial Pre-Publicación v2.0

Antes de publicar v2.0, **Devin (`gpt-6-2-astra-high`)** (probando también los shaders sobre GLES 3 nativo y contrastando numéricamente los binarios generados) y **Muse** auditaron de forma independiente el árbol completo sin modificar archivos. Todos los hallazgos críticos, altos y medios fueron corregidos y convertidos en pruebas automáticas:

1. **Conservación de energía y escala radiométrica común en `ADL2` (`hpc/spectral_optics.py`, `hpc/spectral_db.py`):**
   - *Hallazgos de Devin:* el modo isotrópico `m = 0` ya estaba normalizado por Sinkhorn a suma unitaria, por lo que un factor adicional `0,5` en `j_ms` atenuaba los rebotes múltiples; además, las funciones CIE 1931 sin escalar producían `Y ≈ 187` frente a `1361 W/m²` en `L1`, y `nh × ns = 320` excedía el mínimo `MAX_3D_TEXTURE_SIZE = 256` garantizado por WebGL2.
   - *Solución aplicada:* eliminación del factor `0,5` redundante en `j_ms`, normalización radiométrica D65 de `CIE_CMFS` a `1361,0` a $1\,\text{au}$, rejilla `nh = 12, ns = 20` (`240 <= 256`) con coincidencia exacta `hNodes` CPU/GPU, diferencia estratificada `Lms(obs) − T·Lms(hit)` para perspectiva aérea finita y teselas Tipo 2 independientes por altitud para `venus_clouds` ($55\,\text{km}$) y `venus_top` ($72\,\text{km}$).
2. **Cotas conservadoras de penumbra y honestidad de procedencia en DEMs (`hpc/planetary_dem.py`, `js/raytracer.js`):**
   - *Hallazgos de Devin:* en `pluto_sputnik` `(151, 101)` a azimut `218°`, el submuestreo geométrico subestimaba una cresta de `8,85°` como `6,24°`; y `titan_huygens` etiquetaba como clase `1` un relieve paramétrico ajustado a rangos de Huygens DISR.
   - *Solución aplicada:* dilatación/erosión morfológica $3\times 3$ sobre mínimos/máximos $2\times 2$ con barrido entero `1..128` en 7 sub-ángulos por sector y refinamiento GLSL/CPU de 32 pasos (verificado con el contraejemplo exacto de Plutón en `tests/check.js`), más clasificación honesta de `titan_huygens` como síntesis informada por observaciones (`clase 2`).
3. **Coherencia entre GPU, `probePixel`, telescopio ND, tarjeta gris y comparador 360° (`js/raytracer.js`, `js/cielo.js`, `js/renders.js`):**
   - *Hallazgos de Devin y Muse:* `probePixel` no intersectaba el DEM en CPU (pudiendo filtrar flujo solar tras montañas); `drawTelescopeLoupe` desplazaba en `+X` (quedando dentro del disco solar cuando `sunAz = 90°` en Mercurio); `registerDEMPackage` sobrescribía entradas al llamarse dos veces; y `renders.js` podía mostrar `"live"` bajo la etiqueta Cycles si aún no había cargado el panorama.
   - *Solución aplicada:* ray-marching y penumbra DEM compartidos en `probePixel`, vector tangente estrictamente ortogonal a `sunDir` y horizonte DEM por columna en el telescopio, idempotencia y comprobación `gl.getError()` en registros de texturas, operador tonal unificado (`AgX`/`PBR Neutral`) en tarjeta gris y Canvas 2D, guardas de generación/secuencia (`worldGen`, `specReqSeq`, `AbortController`), superposición explícita de estado en `renders.html` y controles accesibles (`inert`, `Escape`, rumbo solar `#slAz` y teclado en comparador).

---

## Ronda Móvil (Playwright + `Devin GPT-6.2 Astra` + `Muse`) — Ergonomía Táctil, Retrato/Paisaje y Safari/Android

Mediante auditoría automatizada con **Playwright** sobre Chrome WebGL2 en vistas móviles (`320×568`, `375×667`, `390×844` y `844×390` en paisaje) seguida de revisión adversarial con **Devin (`gpt-6-2-astra-high`)** y **Muse**, se implementaron y verificaron las siguientes mejoras:

1. **Despeje del cielo contemplativo, hoja inferior (`bottom sheet`) y modo `Solo cielo` (`css/style.css`, `cielo.html`, `js/cielo.js`):**
   - El cielo libre en `375×667` subió de `19 %` a **`63 %`** y en paisaje `844×390` de `12 %` (`47 px`) a **`60 %`** (`234 px`), eliminando la colisión entre `#probeToast` y `.obs-dock` mediante `.obs-bottom-stack` y corrigiendo la especificidad de `.obs-world-strip .wtab.on` (oro solar `#f0c000` sobre `#05070b`).
   - En móvil (`<= 760px`), `#labDrawer` pasa a ser una **hoja inferior de `58svh`**, dejando `~300 px` de cielo en vivo visible arriba para observar en tiempo real el efecto de la órbita, el rumbo solar, la exposición y el espectrómetro de 32 bandas; se incorporó además el conmutador **`⛶ Solo cielo`** (`H`).
2. **Gestos multitáctiles sin saltos y respaldo Canvas 2D en retrato (`js/cielo.js`, `js/raytracer.js`, `js/renders.js`):**
   - Zoom por pellizco a 2 dedos (`18°–75°`) con recalibración automática de par `pairKey` (evitando el salto de FOV con 3 dedos reproducido por **Devin**), limpieza idempotente en `lostpointercapture` (**Devin** y **Muse**), radio táctil solar ampliado a `56 px` en punteros gruesos y `touch-action: none` en los visores 360° de `renders.html`.
   - Corrección del aspecto retrato en `renderCanvas2DFallback` y huella exacta `effW/effH` en `probePixel` (**Devin**), más tope `maxDpr = 1,5` en pantallas móviles para mantener fluidez en WebGL2.
3. **Modo `Cine`, áreas seguras (`viewport-fit=cover`), `100dvh`, etiquetas escalonadas y accesibilidad (`*.html`, `js/escala.js`, `js/mercurio.js`, `tests/mobile_check.py`):**
   - **Devin** y **Muse** detectaron que `.obs-dock` interceptaba los controles nativos de `#cineVideo[controls]`: en `data-view-mode="cine"`, `#cineWrap` (`object-fit: contain`) y `.obs-bottom-stack` pasan a flujo flex vertical sin superposición.
   - Se añadieron `viewport-fit=cover` + `env(safe-area-inset-*)`, cascada `100vh / 100svh / 100dvh` con `min-height: 0`, prefijos `-webkit-backdrop-filter`, gestión de foco al abrir/cerrar `#labDrawer` (`#btnCloseLab` ↔ `#btnToggleLab`), limpieza de `has-probe` al cambiar de mundo, etiquetas en dos niveles en `escala.js` (11 columnas sin solape en `375 px`), apilado limpio de `#retroBadge` en `mercurio.html` y la suite permanente `tests/mobile_check.py` (38 aserciones E2E en Playwright).

---

## Diálogo Cuantitativo Multi-Máquina Post-Publicación y Cierre `v2.1` (`reumanlab` + `reumanlab-delta` + `reumanlab-gamma`)

Con la aplicación publicada en GitHub Pages (`https://alrobles.github.io/astronomical-distances/`), se ejecutó un diálogo cuantitativo en dos rondas entre las **3 estaciones activas de la malla KU** sobre telemetría real medida contra producción:
- **`reumanlab` (`EEB-JJT3284`) — `Muse` (`muse-spark-1.3`)**: física radiativa, colorimetría espectral y valor pedagógico.
- **`reumanlab-delta` (`EEB-63T5S32`) — `Antigravity` (`Gemini 4 Carbon High`)**: ergonomía móvil, carga progresiva en redes celulares y accesibilidad WAI-ARIA.
- **`reumanlab-gamma` (`EEB-6W47243`) — `Devin` (`gpt-6-2-astra-high`)**: auditoría adversarial de shaders GLSL, activos binarios e invariantes numéricos.

### Rúbrica cuantitativa $Q_{\text{AD}} \in [0, 100]$ (`D1..D6`) y progresión `v2.0 → v2.1`
$$Q_{\text{AD}} = D_1\text{ (Física, /25)} + D_2\text{ (DEM/HDR, /20)} + D_3\text{ (Móvil, /15)} + D_4\text{ (Pedagogía, /15)} + D_5\text{ (Ingeniería/Red, /15)} + D_6\text{ (A11y/CSP/Gob, /10)}$$

- **Ronda 1 → Ronda 2 (consenso línea base `v2.0`, commit `3941b1e`):** `Muse@reumanlab = 78,0`, `Antigravity@delta = 83,7`, `Devin@gamma = 87,0` → media inter-máquina **`Q_AD = 82,90 / 100` (`DE = 4,55`)**, reduciendo el rango entre estaciones de `20,1` puntos en R1 a `9,0` puntos en R2.
- **Ronda 3 Post-`v2.1` (verificación en vivo de `fea17b4` en las 3 estaciones):** `Muse@reumanlab = 84,0`, `Antigravity@delta = 89,6`, `Devin@gamma = 90,7` → media inter-máquina **`Q_AD = 88,10 / 100` (`DE = 3,59`, `+5,20` pts sobre `v2.0`, dispersión reducida a `6,7` pts)**.

### Hoja de ruta consensuada implementada en `v2.1` (`P1 + P2 + P3` + Endurecimiento CSP)
1. **`P1` — Extinción y dispersión simple GPU en 8 bandas *correlated-k*, refracción atmosférica, anillos 360° e integridad `SHA-256` (`js/astro.js`, `js/adl_loader.js`, `js/raytracer.js`):**
   - Subida a WebGL2 de las tablas `tSun8` (`uAdlTSunTex`, `RGBA32F`) y `bExt8 / bSr8 / bSm8 / g18` (`uAdlOptics8Tex`, `36×8 RGBA32F`) junto con la matriz radiométrica `uAdlM8XYZ[8]` calibrada a $1361\,\text{W/m}^2$ para integrar $L_1$, $T_{\text{view}}$ y la extinción directa del Sol en **8 bandas espectrales** antes de proyectar a CIE 1931 XYZ (capturando la absorción de Chappuis $\text{O}_3$ y $\text{CH}_4$ $619/727\,\text{nm}$ sin el atajo RGB de 3 canales).
   - Aplicación de la transmitancia de los anillos de Saturno (`rPanoT`) al disco solar sub-píxel en `renderPanorama360`, transmitancia directa de 32 canales (`directSunTrans32`) en el espectrómetro al sondear la fotosfera y verificación criptográfica WebCrypto `SHA-256` de las 22 teselas `.bin.gz` frente a `assets/adl2/manifest.json`.
   - Modelo de refracción atmosférica diferencial en el horizonte (Saemundsson/Bennett escalada por refractividad planetaria: $34,5'$ y compresión vertical del $\sim 15,9\,\%$ al ponerse el Sol en la Tierra; trampa crítica de super-refracción a $1,68^\circ$ en los $92\,\text{bar}$ de `venus_surface`; $0^\circ$ exactos en Mercurio, Europa y Plutón), sincronizado entre shader WebGL2, telescopio solar ND y `probePixel`.
2. **`P2` — Presupuesto de red diferido en móvil y portada (`index.html`, `js/index.js`, `js/cielo.js`):**
   - Sustitución de `assets/renders/saturn.png` (`3,5 MB`) por `assets/panos/saturn_hero.webp` (`40 KB`) e inicialización diferida por `IntersectionObserver` de `#miniSkyCard` bajo el pliegue en `index.html`, reduciendo el peso inicial medido en producción de **`4 177,3 KB` (`14` peticiones) a `1 208,4 KB` (`9` peticiones, `-71,1 %`)**.
   - Carga estrictamente bajo demanda de los panoramas 4K Dual-WebP en `cielo.html` únicamente al activar `Observatorio 360°` (`state.viewMode === "pano360"`), ahorrando `~770–850 KB` por cambio de planeta en modo `En vivo`.
3. **`P3` — Gesto táctil *swipe-down*, teclado WAI-ARIA, paisaje y accesibilidad científica (`css/style.css`, `cielo.html`, `js/cielo.js`, `js/mercurio.js`):**
   - Arrastre táctil hacia abajo (*swipe-down*) sobre `#drawerGrabber` / `#drawerHead` para cerrar la hoja inferior `#labDrawer` en móvil, altura táctil `>= 34–36 px` en paisaje (`max-height: 500px`), navegación por flechas (`ArrowLeft`/`ArrowRight`/`Home`/`End`) con `tabindex` rotativo WAI-ARIA en `#worldTabs`, marcadores moleculares dependientes del planeta + tabla numérica accesible en vivo (`#specTable`, `aria-live="polite"`) bajo `#specCanvas`, y avance discreto por hitos orbitales en `mercurio.html` cuando `prefers-reduced-motion: reduce` está activo.
4. **Endurecimiento y auditoría defensiva de seguridad web (`*.html`, `js/index.js`, `js/renders.js`, `js/cielo.js`, `tests/security_check.py`):**
   - Extracción del script de portada a `js/index.js`, eliminación de manejadores `onerror` en línea y despliegue de cabecera `<meta http-equiv="Content-Security-Policy">` estricta (`default-src 'self'; script-src 'self'`, sin `'unsafe-inline'` ni `'unsafe-eval'` en scripts, `object-src 'none'`, `base-uri 'self'`, `form-action 'none'`, `connect-src 'self'`) + `referrer="strict-origin-when-cross-origin"` + `rel="noopener noreferrer"` en las 5 vistas HTML.
   - Verificado con **`31/31` comprobaciones en vivo** (`tests/security_check.py --url https://alrobles.github.io/astronomical-distances`), **`82/82`** en `tests/check.js`, **`38/38`** en `tests/mobile_check.py` y **`10/10`** en `python-factory-gate --with-ruff .`.
