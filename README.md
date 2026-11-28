# El mismo Sol, trece cielos distintos (`astronomical-distances`)

Cuatro simuladores interactivos en español (HTML + CSS + JavaScript puro, **cero librerías externas ni paso de compilación**) más una galería de referencia generada por path-tracing Monte Carlo volumétrico en **Blender 4.2.7 Cycles sobre KU HPC (`sixhour`)**, dedicados a responder con física real una sola pregunta: **¿cómo se ven de verdad el Sol y el cielo si vivieras en otro mundo del Sistema Solar?**

> **Repositorio hermano (del átomo a la estrella):** [atomic-simulation](https://github.com/alrobles/atomic-simulation) ([demo en vivo](https://alrobles.github.io/atomic-simulation/)) construye la escala desde los orbitales cuánticos y los espectros NIST hasta la fusión nuclear del Sol.

## Las vistas

| Página | Qué muestra |
|---|---|
| [`index.html`](index.html) | **Portada**: recorrido narrativo en cuatro actos con vista previa en vivo en el héroe, comparativa partida Tierra/Marte, indicadores de verificación física, limitaciones declaradas y tres rutas de entrada según el tiempo disponible. |
| [`cielo.html`](cielo.html) | **Ray-tracer solar y atmosférico en tiempo real**: motor WebGL2 GLSL 300 es (con fallback automático en Canvas 2D) para **13 escenarios** (`Mercurio`, `Venus 0 km`, `Venus 55 km`, `Venus 72 km`, `Tierra`, `Marte`, `Júpiter 1 bar`, `Europa`, `Saturno + Anillos`, `Titán`, `Urano`, `Neptuno` y `Plutón`). Incluye **lupa telescópica con filtro ND**, **tarjeta gris lambertiana (18 %)**, **fotómetro puntual** al clic y pantalla partida con la Tierra. |
| [`escala.html`](escala.html) | **Escala angular, cono 1/*r*² y teorema de Liouville**: galería de todos los discos solares dibujados a escala angular exacta (con zoom 1×, 6× y 24×), cono divergente de fotones, pulso de luz animado a velocidad *c* y el reto conceptual interactivo del telescopio frente a la tarjeta gris al pasar de 1 a 2 au. |
| [`mercurio.html`](mercurio.html) | **Resonancia 3:2 y el doble amanecer de Mercurio**: integración exacta de la ecuación de Kepler (*e* = 0,20563) mostrando los **8,11 días terrestres** alrededor del perihelio donde ν̇ > ω<sub>rot</sub> y las tres bandas de longitud Oeste cerca de 90° O (con las bandas de limbo superior e inferior disjuntas entre sí y la banda del centro solar solapando parcialmente con ambas). |
| [`renders.html`](renders.html) | **Laboratorio KU HPC (Cycles vs WebGL2)**: siete horizontes y animaciones volumétricas renderizadas con Blender 4.2.7 Cycles en el clúster `kuhpc` confrontadas lado a lado con el ray-tracer en tiempo real del navegador. |

## La física implementada

- **Geometría solar y teorema de Liouville (`js/astro.js`):** radio angular exacto α<sub>☉</sub> = arcsin(*R*<sub>☉</sub>/*r*), ángulo sólido racionalizado Ω<sub>☉</sub> = 2π*x*²/(1 + √(1 − *x*²)) libre de cancelación numérica, oscurecimiento de limbo dependiente de λ de Neckel & Labs (1994) para 650/550/450 nm con normalización exacta *F*<sub>⊥,λ</sub> = π*x*²*I*<sub>λ,c</sub>(1 − *u*<sub>λ</sub>/3). La radiancia superficial resuelta *I*<sub>λ,c</sub> permanece invariante con *r* en el vacío, mientras que la irradiancia normal cae como 1/*r*².
- **Integración sub-píxel sin parpadeo ni pérdida en `float32` (`js/astro.js`, `js/raytracer.js`):** formulación del cono solar mediante producto vectorial centrado |**Δ** × **s**|² ≤ sin²α<sub>☉</sub>|**d**|² sobre cuerdas analíticas exactas recortadas a cada píxel cuadrado. Evita por completo `1 − sin²α` (que en `float32` redondea a `1,0` en Neptuno y Plutón) y conserva el flujo total al < 0,1 % al cruzar bordes de píxel dentro y fuera del eje óptico.
- **Transferencia radiativa esférica + órdenes sucesivos (`js/atmosphere.js`):** intersección rayo-esfera restada *C* = (*h*₀ − *H*)(2*R* + *h*₀ + *H*) estable en `float32` incluso sobre Júpiter (*R* = 69 911 km, observador a 1,7 m). Combina marcha esférica de primer orden (Rayleigh + doble Henyey-Greenstein cromática para el **atardecer azul de Marte**) con un solver estratificado de Órdenes Sucesivos de Dispersión (SOS) con integración exponencial exacta por celda, matriz de fase doblemente estocástica (Sinkhorn) y contabilidad independiente de absorción física (*R* + *T* + *A* ≈ 1 con residuo < 0,05 % incluso a τ = 32).
- **Renders volumétricos de referencia en KU HPC (`hpc/`):** `blender_sky_worker.py` construye geometría procedimental de horizonte, cáscara atmosférica parabólica *h* = max(0, *z* + (*x*² + *y*²)/(2*R<sub>p</sub>*)), tres cierres `Volume Scatter` monocromáticos RGB y `Volume Absorption` calibrado con la ley `1 − Color` del kernel SVM de Cycles 4.2.7.

## Estructura del repositorio

```
index.html                  portada narrativa en cuatro actos
cielo.html                  ray-tracer atmosférico y solar WebGL2 + Canvas 2D
escala.html                 comparador angular exacto, cono 1/r² y pulso de luz
mercurio.html               resonancia 3:2 y bandas de doble amanecer en Mercurio
renders.html                comparador interactivo Blender Cycles (KU HPC) vs WebGL2
css/style.css               sistema visual compartido sin dependencias
js/astro.js                 constantes IAU, Kepler, Mercurio 3:2 y cuadratura solar
js/atmosphere.js            cáscara esférica estable, anillos de Saturno y solver SOS
js/raytracer.js             shader WebGL2 GLSL 300 es, fallback 2D, fotómetro y lupa
js/cielo.js                 interfaz de cielo.html
js/escala.js                interfaz de escala.html
js/mercurio.js              interfaz de mercurio.html
js/renders.js               interfaz de renders.html
assets/renders/             fotogramas PNG y animaciones WebM/MP4 generadas en KU HPC
hpc/blender_sky_worker.py   escenas volumétricas headless para Blender 4.2.7 Cycles
hpc/submit_kuhpc.py         despacho Slurm en sixhour y codificación verificada FFmpeg
tests/check.js              suite automática de física, activos HPC y regresión numérica
docs/AGENT_DISCUSSIONS.md   registro de rondas de revisión entre Antigravity, Devin y Muse
```

## Verificación automática

```bash
# Sintaxis y suite física completa en Node (sin navegador ni dependencias)
for f in js/*.js tests/*.js; do node --check "$f" || exit 1; done
node tests/check.js

# Compuerta de calidad Python para los scripts de KU HPC
python-factory-gate --with-ruff .
```

Para explorar la web en local basta cualquier servidor estático (`python3 -m http.server 8080`) o abrir directamente los `.html` en el navegador.

## Licencia

MIT — ver [`LICENSE`](LICENSE). © 2026 Ángel Luis Robles Fernández.
