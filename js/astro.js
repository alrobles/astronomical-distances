/* js/astro.js — Constantes astrofísicas IAU, mecánica orbital kepleriana,
 * resonancia espín-órbita 3:2 de Mercurio, fotometría solar exacta,
 * oscurecimiento de limbo de Neckel & Labs e integrador 2D sub-píxel/resuelto
 * formulado con producto vectorial centrado libre de cancelación en float32/float64.
 * Sin dependencias externas; funciona en navegador (window.Astro) y en Node. */
(function (root) {
  "use strict";

  var AU_M = 149597870700.0;          // 1 au exacta (IAU 2012) en metros
  var R_SUN_M = 695700000.0;          // radio solar nominal IAU en metros
  var C_LIGHT = 299792458.0;          // velocidad de la luz en m/s
  var SOLAR_IRR_1AU = 1361.0;         // constante solar bolométrica TSI (W/m²)
  var SOLAR_LUX_1AU = 127500.0;       // iluminancia fotópica exoatmosférica a 1 au (lx)
  var SOLAR_MAG_1AU = -26.74;         // magnitud aparente visual V del Sol a 1 au
  var DEG = Math.PI / 180.0;
  var RAD = 180.0 / Math.PI;

  var WAVELENGTHS_NM = [650.0, 550.0, 450.0];
  var LIMB_U_RGB = [0.52, 0.63, 0.74];
  var SOLAR_BAND_IRR_1AU = [1361.0 * 1.000, 1361.0 * 0.992, 1361.0 * 0.962];
  var OCULAR_HALO_FRAC = 0.038;

  var GL8_X = [
    0.019855071751231884, 0.10166676129318663, 0.2372337950418355, 0.4082826787521751,
    0.5917173212478249,   0.7627662049581645,  0.8983332387068134, 0.9801449282487681
  ];
  var GL8_W = [
    0.05061426814518813, 0.11119051722668723, 0.15685332293894364, 0.181341891689181,
    0.181341891689181,   0.15685332293894364, 0.11119051722668723, 0.05061426814518813
  ];

  var WORLDS = [
    {
      id: "mercury",
      name: "Mercurio",
      subtitle: "Superficie craterizada · exosfera en vacío",
      shortLabel: "0,39 au",
      aAU: 0.387098,
      ecc: 0.205630,
      radiusKm: 2439.7,
      obsAltKm: 0.0017,
      topAltKm: 40.0,
      pressureBar: 0.0,
      gravityMs2: 3.70,
      orbPeriodDays: 87.9691,
      rotPeriodDays: 58.6462,
      terrainType: "crater",
      groundAlbedo: [0.115, 0.106, 0.094],
      hasStarsDaytime: true,
      hasCorona: true,
      station: {
        stationId: "mercury_90w", profileId: "mercury", demId: "mercury_90w",
        stationName: "Cuenca ecuatorial 90,85° O · MESSENGER MLA+MDIS",
        defaultYawDeg: 90.0,
        pdsId: "Mercury_Messenger_USGS_DEM_Global_665m_v2",
        provenanceNote: "82,3 % altimetría láser/estéreo MESSENGER (665 m/px); 17,7 % micro-cráteres < 50 m sintetizados"
      },
      layers: [],
      summary: "Sin atmósfera apreciable: el cielo es negro incluso a mediodía, las penumbras solares miden 30,3 m a 1 km (128× más anchas que en Plutón) y el Sol abarca hasta 1,73° en perihelio."
    },
    {
      id: "venus_surface",
      name: "Venus · Superficie",
      subtitle: "0 km · Pie de Maxwell Montes (92 bar de CO₂ bajo H₂SO₄)",
      shortLabel: "0,72 au · 0 km",
      aAU: 0.723332,
      ecc: 0.006772,
      radiusKm: 6051.8,
      obsAltKm: 0.0017,
      topAltKm: 105.0,
      pressureBar: 92.0,
      gravityMs2: 8.87,
      orbPeriodDays: 224.701,
      rotPeriodDays: -243.025,
      terrainType: "basalt",
      groundAlbedo: [0.09, 0.06, 0.03],
      hasStarsDaytime: false,
      hasCorona: false,
      station: {
        stationId: "venus_maxwell_foot", profileId: "venus_column", demId: "venus_maxwell_foot",
        stationName: "Llanura al pie de Maxwell Montes · Magellan GTDR",
        defaultYawDeg: 15.0,
        pdsId: "MGN-V-RDRS-5-GDR-TOPOGRAPHIC-V1.0",
        provenanceNote: "82,3 % altímetro radar Magellan (4,6 km/px, 9,4 km de desnivel); 17,7 % lajas basálticas tipo Venera sintetizadas"
      },
      layers: [
        { kind: "exp", mode: "rayleigh", tau: [2.10, 4.15, 9.25], w0: [0.998, 0.992, 0.945], scaleKm: 15.9 },
        { kind: "gauss", mode: "mie", tau: [30.0, 31.5, 34.0], w0: [0.9985, 0.9965, 0.978], g1: [0.76, 0.76, 0.77], g2: -0.20, alpha: 0.92, centerKm: 56.5, sigmaKm: 6.2 },
        { kind: "exp", mode: "mie", tau: [0.06, 0.08, 0.14], w0: [0.99, 0.98, 0.88], g1: [0.72, 0.72, 0.74], g2: -0.18, alpha: 0.90, scaleKm: 4.5, baseKm: 68.0 }
      ],
      summary: "Columna venusina unificada (0–105 km) vista a 0 km: el haz directo se extingue por completo (τ > 32) y deja una bóveda difusa ámbar-anaranjada (~5–10 klx, Venera 11/12) frente a la mole de Maxwell Montes."
    },
    {
      id: "venus_clouds",
      name: "Venus · Nubes (55 km)",
      subtitle: "55 km · interior de la capa templada (~0,5 bar, 27 °C)",
      shortLabel: "0,72 au · 55 km",
      aAU: 0.723332,
      ecc: 0.006772,
      radiusKm: 6051.8,
      obsAltKm: 55.0,
      topAltKm: 105.0,
      pressureBar: 0.53,
      gravityMs2: 8.71,
      orbPeriodDays: 224.701,
      rotPeriodDays: -243.025,
      terrainType: "cloud_sea",
      groundAlbedo: [0.09, 0.06, 0.03],
      hasStarsDaytime: false,
      hasCorona: false,
      station: {
        stationId: "venus_clouds_55", profileId: "venus_column", specId: "venus_clouds", demId: null,
        stationName: "Estación intranube a 55 km (0,53 bar) · Columna común Venus",
        defaultYawDeg: 0.0,
        pdsId: "Pioneer Venus / Venera Cloud Profile",
        provenanceNote: "Estación atmosférica en la misma columna unificada (0–105 km) que 0 km y 72 km; sin superficie sólida"
      },
      layers: [
        { kind: "exp", mode: "rayleigh", tau: [2.10, 4.15, 9.25], w0: [0.998, 0.992, 0.945], scaleKm: 15.9 },
        { kind: "gauss", mode: "mie", tau: [30.0, 31.5, 34.0], w0: [0.9985, 0.9965, 0.978], g1: [0.76, 0.76, 0.77], g2: -0.20, alpha: 0.92, centerKm: 56.5, sigmaKm: 6.2 },
        { kind: "exp", mode: "mie", tau: [0.06, 0.08, 0.14], w0: [0.99, 0.98, 0.88], g1: [0.72, 0.72, 0.74], g2: -0.18, alpha: 0.90, scaleKm: 4.5, baseKm: 68.0 }
      ],
      summary: "A 55 km dentro de la misma columna unificada estás inmerso en el banco de H₂SO₄: queda τ ≈ 18 por encima y otra masa nubosa debajo que devuelve intensa luz difusa ascendente."
    },
    {
      id: "venus_top",
      name: "Venus · Cima (72 km)",
      subtitle: "72 km · sobre el techo nuboso de ácido sulfúrico",
      shortLabel: "0,72 au · 72 km",
      aAU: 0.723332,
      ecc: 0.006772,
      radiusKm: 6051.8,
      obsAltKm: 72.0,
      topAltKm: 105.0,
      pressureBar: 0.03,
      gravityMs2: 8.66,
      orbPeriodDays: 224.701,
      rotPeriodDays: -243.025,
      terrainType: "cloud_deck",
      groundAlbedo: [0.09, 0.06, 0.03],
      hasStarsDaytime: false,
      hasCorona: false,
      station: {
        stationId: "venus_top_72", profileId: "venus_column", specId: "venus_top", demId: null,
        stationName: "Cima de nubes a 72 km (0,03 bar) · Columna común Venus",
        defaultYawDeg: 0.0,
        pdsId: "Akatsuki / Venus Express Cloud-Top Profile",
        provenanceNote: "Observador a 72 km sobre la misma columna unificada (0–105 km); el manto nuboso inferior refleja ~78 % de la luz"
      },
      layers: [
        { kind: "exp", mode: "rayleigh", tau: [2.10, 4.15, 9.25], w0: [0.998, 0.992, 0.945], scaleKm: 15.9 },
        { kind: "gauss", mode: "mie", tau: [30.0, 31.5, 34.0], w0: [0.9985, 0.9965, 0.978], g1: [0.76, 0.76, 0.77], g2: -0.20, alpha: 0.92, centerKm: 56.5, sigmaKm: 6.2 },
        { kind: "exp", mode: "mie", tau: [0.06, 0.08, 0.14], w0: [0.99, 0.98, 0.88], g1: [0.72, 0.72, 0.74], g2: -0.18, alpha: 0.90, scaleKm: 4.5, baseKm: 68.0 }
      ],
      summary: "A 72 km en la misma columna de Venus, el banco principal de H₂SO₄ queda debajo como un mar reflectante brillante y sobre ti solo resta CO₂ tenue: el Sol de 44' brilla nítido."
    },
    {
      id: "earth",
      name: "Tierra",
      subtitle: "Costa volcánica de Hawái · Horizonte Pacífico, N₂/O₂ y ozono Chappuis",
      shortLabel: "1,00 au",
      aAU: 1.000000,
      ecc: 0.0167086,
      radiusKm: 6371.0,
      obsAltKm: 0.0022,
      topAltKm: 85.0,
      pressureBar: 1.013,
      gravityMs2: 9.81,
      orbPeriodDays: 365.256,
      rotPeriodDays: 0.99727,
      terrainType: "earth",
      groundAlbedo: [0.14, 0.17, 0.12],
      hasStarsDaytime: false,
      hasCorona: false,
      station: {
        stationId: "earth_hawaii", profileId: "earth", demId: "earth_hawaii",
        stationName: "Costa oriental de Hawái (Puna) · USGS 3DEP + Océano Cox–Munk",
        defaultYawDeg: 88.0,
        pdsId: "USGS 3DEP / NOAA Coastal DEM (36 m/px)",
        provenanceNote: "100 % topografía costera medida USGS 3DEP; oleaje oceánico paramétrico de Cox–Munk"
      },
      layers: [
        { kind: "exp", mode: "rayleigh", tau: [0.0493, 0.0973, 0.2213], w0: [1.0, 1.0, 1.0], scaleKm: 8.4 },
        { kind: "exp", mode: "mie", tau: [0.064, 0.080, 0.104], w0: [0.95, 0.95, 0.94], g1: [0.68, 0.68, 0.68], g2: -0.20, alpha: 0.92, scaleKm: 1.4 },
        { kind: "gauss", mode: "abs", tau: [0.021, 0.028, 0.003], w0: [0.0, 0.0, 0.0], centerKm: 22.0, sigmaKm: 5.5 }
      ],
      summary: "Estación de referencia en la costa volcánica oriental de Hawái mirando al Pacífico: dispersión λ⁻⁴ de N₂/O₂, reflejo marino de Cox–Munk y absorción de Chappuis del ozono estratosférico."
    },
    {
      id: "mars",
      name: "Marte",
      subtitle: "Cráter Gale frente al Monte Sharp (5 500 m) · Ocaso azul sol 956",
      shortLabel: "1,52 au",
      aAU: 1.523679,
      ecc: 0.0934,
      radiusKm: 3389.5,
      obsAltKm: 0.00175,
      topAltKm: 65.0,
      pressureBar: 0.0061,
      gravityMs2: 3.72,
      orbPeriodDays: 686.980,
      rotPeriodDays: 1.02596,
      terrainType: "mars_regolith",
      groundAlbedo: [0.25, 0.14, 0.07],
      hasStarsDaytime: false,
      hasCorona: false,
      station: {
        stationId: "mars_gale", profileId: "mars", demId: "mars_gale",
        stationName: "Cráter Gale frente a Aeolis Mons (Monte Sharp) · HRSC+MOLA 200 m",
        defaultYawDeg: 135.0,
        pdsId: "Mars_HRSC_MOLA_BlendDEM_Global_200mp_v2 (USGS)",
        provenanceNote: "100 % relieve medido HRSC+MOLA (5 148 m de desnivel real); aureola calibrada con Curiosity Mastcam sol 956"
      },
      layers: [
        { kind: "exp", mode: "rayleigh", tau: [0.0005, 0.0010, 0.0023], w0: [1.0, 1.0, 1.0], scaleKm: 10.8 },
        { kind: "exp", mode: "mie", tau: [0.54, 0.57, 0.60], w0: [0.92, 0.85, 0.72], g1: [0.71, 0.77, 0.85], g2: -0.25, alpha: 0.91, scaleKm: 11.2 }
      ],
      summary: "Desde la cuenca del cráter Gale frente a los 5,15 km del Monte Sharp: el polvo de hematita tiñe de ocre la bóveda diurna, pero su difracción frontal más estrecha en el azul enciende el célebre atardecer azul."
    },
    {
      id: "jupiter",
      name: "Júpiter · 1 bar",
      subtitle: "Cima de nubes de amoníaco · atmósfera profunda de H₂/He",
      shortLabel: "5,20 au",
      aAU: 5.2044,
      ecc: 0.0489,
      radiusKm: 69911.0,
      obsAltKm: 0.002,
      topAltKm: 180.0,
      pressureBar: 1.0,
      gravityMs2: 24.79,
      orbPeriodDays: 4332.59,
      rotPeriodDays: 0.41354,
      terrainType: "gas_bands",
      groundAlbedo: [0.72, 0.65, 0.52],
      hasStarsDaytime: false,
      hasCorona: false,
      station: {
        stationId: "jupiter_1bar", profileId: "jupiter", demId: null,
        stationName: "Estación isobárica 1 bar (Borde SEB) · Hubble OPAL",
        defaultYawDeg: 0.0,
        pdsId: "HST OPAL / Galileo Probe Profile",
        provenanceNote: "Estación atmosférica a 1 bar sobre nubes zonales de NH₃; sin superficie sólida"
      },
      layers: [
        { kind: "exp", mode: "rayleigh", tau: [0.038, 0.075, 0.170], w0: [1.0, 1.0, 1.0], scaleKm: 27.0 },
        { kind: "exp", mode: "mie", tau: [0.22, 0.25, 0.32], w0: [0.97, 0.93, 0.82], g1: [0.70, 0.72, 0.74], g2: -0.20, alpha: 0.88, scaleKm: 16.0 }
      ],
      summary: "Sin suelo sólido: flotas a 1 bar sobre bandas de amoníaco en un planeta de 69 911 km de radio. El Sol mide apenas 6,1' (una quinta parte que en la Tierra) y entrega ~50 W/m²."
    },
    {
      id: "europa",
      name: "Europa",
      subtitle: "Caos y crestas de hielo en Rhadamanthys Linea · 5,20 au",
      shortLabel: "5,20 au · hielo",
      aAU: 5.2044,
      ecc: 0.0489,
      radiusKm: 1560.8,
      obsAltKm: 0.0017,
      topAltKm: 30.0,
      pressureBar: 0.0,
      gravityMs2: 1.315,
      orbPeriodDays: 4332.59,
      rotPeriodDays: 3.551,
      terrainType: "ice_ridges",
      groundAlbedo: [0.64, 0.67, 0.70],
      hasStarsDaytime: true,
      hasCorona: true,
      station: {
        stationId: "europa_rhadamanthys", profileId: "europa", demId: "europa_rhadamanthys",
        stationName: "Rhadamanthys Linea · Galileo SSI + Estéreo USGS",
        defaultYawDeg: 90.0,
        pdsId: "Europa_Voyager_GalileoSSI_global_mosaic_500m",
        provenanceNote: "95,5 % relieve derivado de reflectancia Galileo SSI acotada (±140 m); 4,5 % crestas métricas de hielo sintetizadas"
      },
      layers: [],
      summary: "Sobre las crestas translúcidas de hielo de agua en Rhadamanthys Linea el cielo es negro estrellado, la corona solar rodea un disco de 6,1' y el hielo devuelve dispersión subsuperficial fría."
    },
    {
      id: "saturn",
      name: "Saturno · 1 bar",
      subtitle: "28°N mirando al sur · arco ecuatorial y sombras de los anillos A, B y C",
      shortLabel: "9,58 au",
      aAU: 9.5826,
      ecc: 0.0565,
      radiusKm: 58232.0,
      obsAltKm: 0.002,
      latitudeDeg: 28.0,
      hasRings: true,
      topAltKm: 260.0,
      pressureBar: 1.0,
      gravityMs2: 10.44,
      orbPeriodDays: 10759.22,
      rotPeriodDays: 0.444,
      terrainType: "gold_clouds",
      groundAlbedo: [0.76, 0.69, 0.50],
      hasStarsDaytime: false,
      hasCorona: false,
      station: {
        stationId: "saturn_28n", profileId: "saturn", demId: null,
        stationName: "Estación isobárica 1 bar a 28° N · Anillos Cassini UVIS",
        defaultYawDeg: 0.0,
        pdsId: "Cassini UVIS/VIMS Ring Optical Depth + HST OPAL",
        provenanceNote: "Geometría exacta de anillos C, B, Cassini, A y Encke con sombra del planeta; cubierta nubosa volumétrica"
      },
      layers: [
        { kind: "exp", mode: "rayleigh", tau: [0.042, 0.083, 0.188], w0: [1.0, 1.0, 1.0], scaleKm: 59.5 },
        { kind: "exp", mode: "mie", tau: [0.28, 0.32, 0.42], w0: [0.98, 0.94, 0.80], g1: [0.72, 0.73, 0.75], g2: -0.20, alpha: 0.90, scaleKm: 32.0 }
      ],
      summary: "Desde 28°N mirando al ecuador, los anillos A, la división de Cassini y el anillo B se arquean frente al Sol de 3,3' mientras el globo de Saturno proyecta su cono de sombra sobre el arco anular."
    },
    {
      id: "titan",
      name: "Titán · Superficie",
      subtitle: "Sitio Huygens DISR (Adiri / Shangri-La) · 1,47 bar y tolinas",
      shortLabel: "9,58 au · luna",
      aAU: 9.5826,
      ecc: 0.0565,
      radiusKm: 2574.7,
      obsAltKm: 0.0015,
      topAltKm: 320.0,
      pressureBar: 1.467,
      gravityMs2: 1.352,
      orbPeriodDays: 10759.22,
      rotPeriodDays: 15.945,
      terrainType: "titan_dunes",
      groundAlbedo: [0.16, 0.11, 0.05],
      hasStarsDaytime: false,
      hasCorona: false,
      station: {
        stationId: "titan_huygens", profileId: "titan", demId: "titan_huygens",
        stationName: "Sitio de aterrizaje Huygens DISR · Adiri / Shangri-La",
        defaultYawDeg: 35.0,
        pdsId: "ESA/NASA Huygens DISR (Soderblom et al. 2007) + Cassini ISS",
        provenanceNote: "Albedo regional Cassini ISS medido; relieve paramétrico de paleocauces y colinas (~125 m) calibrado con rangos publicados de Huygens DISR"
      },
      layers: [
        { kind: "exp", mode: "rayleigh", tau: [0.32, 0.63, 1.42], w0: [0.96, 0.99, 1.0], scaleKm: 21.0 },
        { kind: "slab", mode: "mie", tau: [2.75, 3.45, 4.55], w0: [0.94, 0.85, 0.62], g1: [0.74, 0.76, 0.79], g2: -0.18, alpha: 0.88, minKm: 0.0, maxKm: 30.0 },
        { kind: "slab", mode: "mie", tau: [2.25, 3.05, 4.45], w0: [0.93, 0.82, 0.56], g1: [0.76, 0.79, 0.83], g2: -0.15, alpha: 0.90, minKm: 30.0, maxKm: 80.0 },
        { kind: "exp",  mode: "mie", tau: [1.04, 1.61, 2.67], w0: [0.90, 0.78, 0.50], g1: [0.78, 0.82, 0.86], g2: -0.12, alpha: 0.92, scaleKm: 45.0, baseKm: 80.0 }
      ],
      summary: "En el lecho de guijarros de hielo donde posó la sonda Huygens, la neblina de tolinas y las bandas de CH₄ sumergen las colinas de Adiri en un crepúsculo cobrizo (~180 lx a mediodía)."
    },
    {
      id: "uranus",
      name: "Urano · 1 bar",
      subtitle: "H₂/He con absorción roja del metano (CH₄) y neblina de hielo de CH₄",
      shortLabel: "19,2 au",
      aAU: 19.1913,
      ecc: 0.0472,
      radiusKm: 25362.0,
      obsAltKm: 0.002,
      topAltKm: 200.0,
      pressureBar: 1.0,
      gravityMs2: 8.87,
      orbPeriodDays: 30688.5,
      rotPeriodDays: -0.7183,
      terrainType: "cyan_clouds",
      groundAlbedo: [0.35, 0.68, 0.74],
      hasStarsDaytime: false,
      hasCorona: false,
      station: {
        stationId: "uranus_1bar", profileId: "uranus", demId: null,
        stationName: "Estación isobárica 1 bar · Karkoschka CH₄ + OPAL",
        defaultYawDeg: 0.0,
        pdsId: "Karkoschka (1998) CH₄ + HST OPAL",
        provenanceNote: "Estación atmosférica a 1 bar con bandas vibracionales de metano (correlated-k)"
      },
      layers: [
        { kind: "exp", mode: "rayleigh", tau: [0.055, 0.110, 0.250], w0: [1.0, 1.0, 1.0], scaleKm: 27.7 },
        { kind: "exp", mode: "abs", tau: [1.45, 0.24, 0.015], w0: [0.0, 0.0, 0.0], scaleKm: 18.0 },
        { kind: "exp", mode: "mie", tau: [0.26, 0.27, 0.29], w0: [0.98, 0.98, 0.97], g1: [0.70, 0.70, 0.71], g2: -0.20, alpha: 0.88, scaleKm: 15.0 }
      ],
      summary: "A 19,2 au el Sol mide 1,67' (cerca del límite de agudeza del ojo humano) y aporta 3,7 W/m². Las bandas de metano absorben 619 y 727 nm tiñendo la bóveda de cian."
    },
    {
      id: "neptune",
      name: "Neptuno · 1 bar",
      subtitle: "H₂/He, fuerte absorción de CH₄ y neblina tenue (Irwin et al. 2022)",
      shortLabel: "30,1 au",
      aAU: 30.0690,
      ecc: 0.00859,
      radiusKm: 24622.0,
      obsAltKm: 0.002,
      topAltKm: 190.0,
      pressureBar: 1.0,
      gravityMs2: 11.15,
      orbPeriodDays: 60195.0,
      rotPeriodDays: 0.6713,
      terrainType: "cobalt_clouds",
      groundAlbedo: [0.18, 0.46, 0.76],
      hasStarsDaytime: false,
      hasCorona: false,
      station: {
        stationId: "neptune_1bar", profileId: "neptune", demId: null,
        stationName: "Estación isobárica 1 bar · Irwin et al. (2022) + OPAL",
        defaultYawDeg: 0.0,
        pdsId: "Irwin et al. (2022) / HST OPAL",
        provenanceNote: "Estación atmosférica a 1 bar con absorción profunda de CH₄ y neblina tenue"
      },
      layers: [
        { kind: "exp", mode: "rayleigh", tau: [0.062, 0.122, 0.278], w0: [1.0, 1.0, 1.0], scaleKm: 20.3 },
        { kind: "exp", mode: "abs", tau: [2.35, 0.38, 0.022], w0: [0.0, 0.0, 0.0], scaleKm: 15.0 },
        { kind: "exp", mode: "mie", tau: [0.11, 0.12, 0.13], w0: [0.98, 0.98, 0.97], g1: [0.70, 0.70, 0.71], g2: -0.20, alpha: 0.88, scaleKm: 12.0 }
      ],
      summary: "A 30,1 au (900 veces menos energía por m² que en la Tierra), el Sol mide apenas 1,06': un alfiler cegador de magnitud −19,35 (~360 lunas llenas) sobre azul cobalto profundo."
    },
    {
      id: "pluto",
      name: "Plutón",
      subtitle: "Margen de Sputnik Planitia frente a Al-Idrisi Montes (New Horizons)",
      shortLabel: "39,5 au",
      aAU: 39.482,
      ecc: 0.2488,
      radiusKm: 1188.3,
      obsAltKm: 0.0017,
      topAltKm: 180.0,
      pressureBar: 0.000012,
      gravityMs2: 0.62,
      orbPeriodDays: 90560.0,
      rotPeriodDays: -6.3872,
      terrainType: "pluto_ice",
      groundAlbedo: [0.46, 0.40, 0.33],
      hasStarsDaytime: true,
      hasCorona: true,
      station: {
        stationId: "pluto_sputnik", profileId: "pluto", demId: "pluto_sputnik",
        stationName: "Sputnik Planitia frente a Al-Idrisi Montes · Schenk 2018 (300 m)",
        defaultYawDeg: 255.0,
        pdsId: "NH-P/PSA-LORRI/MVIC-5-GEOPHYS-V1.0 (300 m DEM)",
        provenanceNote: "100 % DEM estéreo LORRI/MVIC de New Horizons (1 621 m de relieve medido); estratos de bruma radiales"
      },
      layers: [
        { kind: "exp", mode: "mie", tau: [0.006, 0.010, 0.018], w0: [0.96, 0.96, 0.95], g1: [0.70, 0.74, 0.78], g2: -0.15, alpha: 0.90, scaleKm: 50.0 }
      ],
      summary: "Frente a los bloques de hielo de agua de Al-Idrisi Montes junto a Sputnik Planitia: el Sol de 0,81' proyecta sombras quirúrgicas de 24 cm de penumbra a 1 km bajo finas capas de bruma azulada."
    }
  ];

  var REFRACT_SPECS = {
    mercury:       { r0: 0.0,   crit: 0.0  },
    venus_surface: { r0: 2.35,  crit: 1.68 },
    venus_clouds:  { r0: 0.36,  crit: 0.0  },
    venus_top:     { r0: 0.03,  crit: 0.0  },
    earth:         { r0: 0.575, crit: 0.0  },
    mars:          { r0: 0.007, crit: 0.0  },
    jupiter:       { r0: 0.24,  crit: 0.0  },
    europa:        { r0: 0.0,   crit: 0.0  },
    saturn:        { r0: 0.28,  crit: 0.0  },
    titan:         { r0: 1.45,  crit: 0.0  },
    uranus:        { r0: 0.38,  crit: 0.0  },
    neptune:       { r0: 0.42,  crit: 0.0  },
    pluto:         { r0: 0.0,   crit: 0.0  }
  };

  var WORLD_BY_ID = {};
  for (var i = 0; i < WORLDS.length; i++) {
    var wi = WORLDS[i];
    var rs = REFRACT_SPECS[wi.id] || { r0: 0.0, crit: 0.0 };
    wi.refractHorizonDeg = rs.r0;
    wi.superRefractCritDeg = rs.crit;
    WORLD_BY_ID[wi.id] = wi;
  }

  var BENNETT_TAN0 = Math.tan((7.31 / 4.4) * (Math.PI / 180.0));

  /** Refracción astronómica Δe(e_aparente) en radianes (Saemundsson/Bennett escalada por n₀ − 1 planetario). */
  function refractionOffsetRad(world, apparentElevRad) {
    var r0Deg = (world && world.refractHorizonDeg) || 0.0;
    if (r0Deg <= 0.0) return 0.0;
    var eDeg = Math.max(-2.6, Math.min(89.99, apparentElevRad * (180.0 / Math.PI)));
    if (eDeg >= 89.95) return 0.0;
    var argRad = (eDeg + 7.31 / (eDeg + 4.4)) * (Math.PI / 180.0);
    var scale = BENNETT_TAN0 / Math.max(1e-4, Math.tan(argRad));
    return Math.max(0.0, Math.min(r0Deg * 1.45, r0Deg * scale)) * (Math.PI / 180.0);
  }

  /** Dirección aparente refractada del centro solar a partir de su dirección geométrica exoatmosférica. */
  function apparentSunDirection(world, geomSunDir) {
    var r0Deg = (world && world.refractHorizonDeg) || 0.0;
    if (r0Deg <= 0.0) return geomSunDir;
    var elG = Math.asin(Math.max(-1.0, Math.min(1.0, geomSunDir[1])));
    var elA = elG + refractionOffsetRad(world, elG);
    elA = elG + refractionOffsetRad(world, elA);
    elA = Math.min(0.5 * Math.PI - 1e-5, elG + refractionOffsetRad(world, elA));
    var horiz = Math.hypot(geomSunDir[0], geomSunDir[2]);
    if (horiz < 1e-6) return geomSunDir;
    var cs = Math.cos(elA) / horiz;
    return [geomSunDir[0] * cs, Math.sin(elA), geomSunDir[2] * cs];
  }

  function getWorld(id) {
    return WORLD_BY_ID[id] || WORLD_BY_ID.earth;
  }

  function orbitalDistanceAU(aAU, ecc, nuRad) {
    if (ecc === 0) return aAU;
    return (aAU * (1.0 - ecc * ecc)) / (1.0 + ecc * Math.cos(nuRad));
  }

  function solveKeplerE(MRad, ecc) {
    var M = MRad - 2.0 * Math.PI * Math.floor((MRad + Math.PI) / (2.0 * Math.PI));
    var E = M + ecc * Math.sin(M) + 0.5 * ecc * ecc * Math.sin(2.0 * M);
    for (var k = 0; k < 12; k++) {
      var s = Math.sin(E), c = Math.cos(E);
      var f = E - ecc * s - M;
      var fp = 1.0 - ecc * c;
      var dE = -f / (fp - 0.5 * f * (ecc * s) / fp);
      E += dE;
      if (Math.abs(dE) < 1e-13) break;
    }
    return E;
  }

  function unwrappedTrueAnomaly(MRad, ecc) {
    var turns = Math.round(MRad / (2.0 * Math.PI));
    var Mrem = MRad - turns * 2.0 * Math.PI;
    var Erem = solveKeplerE(Mrem, ecc);
    var nuRem = 2.0 * Math.atan2(
      Math.sqrt(1.0 + ecc) * Math.sin(0.5 * Erem),
      Math.sqrt(1.0 - ecc) * Math.cos(0.5 * Erem)
    );
    return turns * 2.0 * Math.PI + nuRem;
  }

  function angularSeparation(v, s) {
    var dx = v[0] - s[0], dy = v[1] - s[1], dz = v[2] - s[2];
    var sx = v[0] + s[0], sy = v[1] + s[1], sz = v[2] + s[2];
    return 2.0 * Math.atan2(
      Math.sqrt(dx * dx + dy * dy + dz * dz),
      Math.sqrt(sx * sx + sy * sy + sz * sz)
    );
  }

  /** Ángulo sólido exacto de un rectángulo [u0, u1] × [v0, v1] en el plano tangente z = 1 */
  function rectPixelSolidAngleSr(u0, u1, v0, v1) {
    function corner(u, v) {
      return Math.atan2(u * v, Math.sqrt(1.0 + u * u + v * v));
    }
    return (corner(u1, v1) - corner(u0, v1)) - (corner(u1, v0) - corner(u0, v0));
  }

  function solarGeometry(rAU) {
    var rM = rAU * AU_M;
    var x = R_SUN_M / rM;
    var cosAlpha = Math.sqrt(Math.max(0.0, 1.0 - x * x));
    var alphaRad = Math.asin(Math.min(1.0, x));
    var thetaRad = 2.0 * alphaRad;
    var solidAngleSr = (2.0 * Math.PI * x * x) / (1.0 + cosAlpha);
    var projectedOmegaSr = Math.PI * x * x;

    var invR2 = 1.0 / (rAU * rAU);
    var irradianceWm2 = SOLAR_IRR_1AU * invR2;
    var illuminanceLux = SOLAR_LUX_1AU * invR2;
    var apparentMagV = SOLAR_MAG_1AU + 5.0 * Math.log10(rAU);
    var lightTimeSec = rM / C_LIGHT;

    var x1 = R_SUN_M / AU_M;
    var projOmega1AU = Math.PI * x1 * x1;
    var meanRadianceRGB = [0.0, 0.0, 0.0];
    var centralRadianceRGB = [0.0, 0.0, 0.0];
    var bandIrradianceRGB = [0.0, 0.0, 0.0];
    for (var c = 0; c < 3; c++) {
      bandIrradianceRGB[c] = SOLAR_BAND_IRR_1AU[c] * invR2;
      meanRadianceRGB[c] = SOLAR_BAND_IRR_1AU[c] / projOmega1AU;
      centralRadianceRGB[c] = meanRadianceRGB[c] / (1.0 - LIMB_U_RGB[c] / 3.0);
    }

    return {
      rAU: rAU,
      rM: rM,
      sinAlpha: x,
      alphaRad: alphaRad,
      thetaRad: thetaRad,
      thetaDeg: thetaRad * RAD,
      thetaArcmin: thetaRad * RAD * 60.0,
      thetaArcsec: thetaRad * RAD * 3600.0,
      solidAngleSr: solidAngleSr,
      projectedOmegaSr: projectedOmegaSr,
      irradianceWm2: irradianceWm2,
      illuminanceLux: illuminanceLux,
      apparentMagV: apparentMagV,
      lightTimeSec: lightTimeSec,
      bandIrradianceRGB: bandIrradianceRGB,
      meanRadianceRGB: meanRadianceRGB,
      centralRadianceRGB: centralRadianceRGB
    };
  }

  function limbFactorRGB(sinPsiOverX) {
    if (sinPsiOverX >= 1.0) return [0.0, 0.0, 0.0];
    var mu = Math.sqrt(Math.max(0.0, 1.0 - sinPsiOverX * sinPsiOverX));
    return [
      1.0 - LIMB_U_RGB[0] * (1.0 - mu),
      1.0 - LIMB_U_RGB[1] * (1.0 - mu),
      1.0 - LIMB_U_RGB[2] * (1.0 - mu)
    ];
  }

  /** Integrador 2D exacto sobre píxel ∩ cono solar usando la identidad libre de cancelación:
   *    |d × s|² ≤ x² |d|², con d = d0 + (du, dv, 0), d0 = (su, sv, 1) || s, x = sin(α_☉).
   *  Como d0 × s = 0 exactamente, d × s = (du, dv, 0) × s = (dv sz, -du sz, du sy - dv sx).
   *  NO usa 1 - x², por lo que conserva precisión completa incluso en float32 para Plutón (x ~ 1e-4)
   *  y funciona fuera del eje óptico (su, sv arbitrarios) con ángulo sólido exacto atan2. */
  function integrateSolarPixelTangentRGB(u0, u1, v0, v1, su, sv, geom, cosineWeight) {
    var sec2 = 1.0 + su * su + sv * sv;
    var sInv = 1.0 / Math.sqrt(sec2);
    var sx = su * sInv, sy = sv * sInv, sz = sInv;
    var x = geom.sinAlpha;
    var x2 = x * x;

    // Coeficientes exactos de la cónica |Δ × s|² - x² |(su+du, sv+dv, 1)|² ≤ 0 en (du, dv):
    // |(du, dv, 0) × s|² = dv² (sz² + sx²) - 2 du dv sx sy + du² (sz² + sy²)
    // Restando x² (sec2 + 2 su du + 2 sv dv + du² + dv²):
    //   Av dv² + 2 Bv(du) dv + Cv(du) ≤ 0, con Av = sz² + sx² - x² = 1 - sy² - x²
    var Av = (sz * sz + sx * sx) - x2;
    if (Av <= 1e-12) return [0.0, 0.0, 0.0]; // cono abierto casi 90° en tangente (no ocurre para sCam.z > 0.05)

    // Extremos exactos en du donde el discriminante Bv(du)² - Av Cv(du) ≥ 0:
    // Usando la simetría en u: Au du² + 2 Bu0 du + Cu0 ≤ 0 en el mínimo respecto a dv:
    //   disc_v(du) = -[(sz² - x²(1 - sy²/Av?))] → calculemos los coeficientes polinómicos exactos de Bv² - Av Cv:
    //   Bv(du) = -(sx sy + x² sv) du - x² sv? No: |d|² = (su+du)² + (sv+dv)² + 1 = sec2 + 2 su du + du² + 2 sv dv + dv²
    //   Por tanto:
    //     Bv(du) = -(sx sy) du - x² sv
    //     Cv(du) = (sz² + sy² - x²) du² - (2 x² su) du - x² sec2
    //   Sea b1 = -sx sy, b0 = -x² sv; c2 = sz² + sy² - x², c1 = -2 x² su, c0 = -x² sec2.
    //   disc(du) = (b1 du + b0)² - Av (c2 du² + c1 du + c0) = q2 du² + 2 q1 du + q0 ≥ 0!
    var b1 = -sx * sy, b0 = -x2 * sv;
    var c2 = (sz * sz + sy * sy) - x2;
    var c1 = -2.0 * x2 * su;
    var c0 = -x2 * sec2;

    var q2 = b1 * b1 - Av * c2; // < 0 para cono elíptico acotado
    var q1 = b1 * b0 - 0.5 * Av * c1;
    var q0 = b0 * b0 - Av * c0;
    if (q2 >= -1e-15) return [0.0, 0.0, 0.0];
    var qDisc = q1 * q1 - q2 * q0;
    if (qDisc <= 0.0) return [0.0, 0.0, 0.0];
    var sqD = Math.sqrt(qDisc);
    var duMinCone = Math.min((-q1 - sqD) / q2, (-q1 + sqD) / q2);
    var duMaxCone = Math.max((-q1 - sqD) / q2, (-q1 + sqD) / q2);

    // Recortar además a los cruces del borde del cono con v = v0 y v = v1 para no desperdiciar nodos GL8!
    var au = Math.max(u0, su + duMinCone);
    var bu = Math.min(u1, su + duMaxCone);
    if (au >= bu) return [0.0, 0.0, 0.0];

    // Partir [au, bu] en los puntos críticos donde vMinCone(u) o vMaxCone(u) cruza v0 o v1
    var splits = [au, bu];
    addHorizontalClipRoots(v0 - sv);
    addHorizontalClipRoots(v1 - sv);
    splits.sort(function (a, b) { return a - b; });

    function addHorizontalClipRoots(dvEdge) {
      // Resolver c2 du² + (2 b1 dvEdge + c1) du + (Av dvEdge² + 2 b0 dvEdge + c0) = 0
      if (Math.abs(c2) < 1e-14) return;
      var B_u = 2.0 * b1 * dvEdge + c1;
      var C_u = Av * dvEdge * dvEdge + 2.0 * b0 * dvEdge + c0;
      var d_u = B_u * B_u - 4.0 * c2 * C_u;
      if (d_u <= 0.0) return;
      var sd = Math.sqrt(d_u);
      var uA = su + (-B_u - sd) / (2.0 * c2);
      var uB = su + (-B_u + sd) / (2.0 * c2);
      if (uA > au + 1e-12 && uA < bu - 1e-12) splits.push(uA);
      if (uB > au + 1e-12 && uB < bu - 1e-12) splits.push(uB);
    }

    var omegaPix = rectPixelSolidAngleSr(u0, u1, v0, v1);
    if (omegaPix <= 0.0) return [0.0, 0.0, 0.0];

    var useCos = cosineWeight !== false; // por defecto true para conservar ∑ L_p Ω_p = F_⊥; false para radiancia pura
    var accR = 0.0, accG = 0.0, accB = 0.0;

    for (var segIdx = 0; segIdx < splits.length - 1; segIdx++) {
      var segA = splits[segIdx], segB = splits[segIdx + 1];
      var duSpan = segB - segA;
      if (duSpan <= 1e-15) continue;

      for (var i = 0; i < 8; i++) {
        var u = segA + duSpan * GL8_X[i];
        var du = u - su;
        var Bv = b1 * du + b0;
        var Cv = c2 * du * du + c1 * du + c0;
        var disc = Bv * Bv - Av * Cv;
        if (disc <= 0.0) continue;
        var sDisc = Math.sqrt(disc);
        var dvLo = (-Bv - sDisc) / Av;
        var dvHi = (-Bv + sDisc) / Av;
        var av = Math.max(v0, sv + dvLo);
        var bv = Math.min(v1, sv + dvHi);
        if (av >= bv) continue;

        var dvSpan = bv - av;
        var wu = GL8_W[i] * duSpan * dvSpan;
        for (var j = 0; j < 8; j++) {
          var v = av + dvSpan * GL8_X[j];
          var dv = v - sv;
          var r2 = 1.0 + u * u + v * v;
          // |Δ × s|² exacto sin cancelación:
          var cx = dv * sz, cy = -du * sz, cz = du * sy - dv * sx;
          var sinPsi2 = (cx * cx + cy * cy + cz * cz) / r2;
          var ratio2 = Math.min(1.0, sinPsi2 / x2);
          var mu = Math.sqrt(Math.max(0.0, 1.0 - ratio2));
          var jac = 1.0 / (r2 * Math.sqrt(r2));
          var cosPsi = useCos ? Math.sqrt(Math.max(0.0, 1.0 - sinPsi2)) : 1.0;
          var w = wu * GL8_W[j] * jac * cosPsi;
          accR += w * geom.centralRadianceRGB[0] * (1.0 - LIMB_U_RGB[0] * (1.0 - mu));
          accG += w * geom.centralRadianceRGB[1] * (1.0 - LIMB_U_RGB[1] * (1.0 - mu));
          accB += w * geom.centralRadianceRGB[2] * (1.0 - LIMB_U_RGB[2] * (1.0 - mu));
        }
      }
    }

    return [accR / omegaPix, accG / omegaPix, accB / omegaPix];
  }

  function ocularHaloPSF(psiRad) {
    var s1 = 0.0022, s2 = 0.055;
    var z1 = (2.0 * Math.PI * s1 * s1 * (1.0 + Math.exp(-Math.PI / s1))) / (1.0 + s1 * s1);
    var z2 = (2.0 * Math.PI * s2 * s2 * (1.0 + Math.exp(-Math.PI / s2))) / (1.0 + s2 * s2);
    return 0.72 * Math.exp(-psiRad / s1) / z1 + 0.28 * Math.exp(-psiRad / s2) / z2;
  }

  /** Estado orbital y topocéntrico exacto del Sol desde el ecuador de Mercurio (plano horizontal local).
   *  Usa geometría topocéntrica exacta (z = r sin(e_g) - R_M, ρ = r cos(e_g)), de modo que en el
   *  punto subsolar (e_g = 90°) la elevación topocéntrica del centro es exactamente 90°. */
  function mercuryStateAtDay(tDays, lonWestDeg) {
    var merc = WORLD_BY_ID.mercury;
    var a = merc.aAU, e = merc.ecc;
    var n = (2.0 * Math.PI) / merc.orbPeriodDays;
    var omegaRot = 1.5 * n;
    var M = n * tDays;
    var nu = unwrappedTrueAnomaly(M, e);
    var rAU = orbitalDistanceAU(a, e, nu);
    var onePlusECos = 1.0 + e * Math.cos(nu);
    var nuDot = (n * onePlusECos * onePlusECos) / Math.pow(1.0 - e * e, 1.5);

    var qRad = omegaRot * tDays - nu;
    var lonWRad = (lonWestDeg || 0.0) * DEG;
    var HRad = qRad - lonWRad;
    var HWrap = HRad - 2.0 * Math.PI * Math.floor((HRad + Math.PI) / (2.0 * Math.PI));

    // Elevación planetocéntrica en el ecuador: e_g = π/2 - |HWrap|
    var egRad = 0.5 * Math.PI - Math.abs(HWrap);
    var rKm = rAU * (AU_M / 1000.0);
    var rSunKm = R_SUN_M / 1000.0;

    // Vector topocéntrico desde la superficie ecuatorial (R_M) hasta el centro del Sol:
    var zTop = rKm * Math.sin(egRad) - merc.radiusKm;
    var rhoTop = rKm * Math.cos(egRad);
    var distTopKm = Math.hypot(zTop, rhoTop);
    var elevCenterRad = Math.atan2(zTop, rhoTop);
    var alphaTopoRad = Math.asin(Math.min(1.0, rSunKm / distTopKm));

    return {
      tDays: tDays,
      rAU: rAU,
      MRad: M,
      nuRad: nu,
      nuDeg: nu * RAD,
      qDeg: qRad * RAD,
      nuDotDegPerDay: nuDot * RAD,
      rotDegPerDay: omegaRot * RAD,
      dHDtDegPerDay: (omegaRot - nuDot) * RAD,
      isRetrograde: nuDot > omegaRot,
      hourAngleDeg: HWrap * RAD,
      elevCenterDeg: elevCenterRad * RAD,
      elevUpperLimbDeg: (elevCenterRad + alphaTopoRad) * RAD,
      elevLowerLimbDeg: (elevCenterRad - alphaTopoRad) * RAD,
      solarDiamDeg: 2.0 * alphaTopoRad * RAD
    };
  }

  /** Bandas exactas de longitud Oeste en el ecuador de Mercurio donde el limbo superior,
   *  el centro o el limbo inferior cruzan el plano horizontal (elev = 0°) tres veces.
   *  Extrema numéricamente por sección áurea cada curva de contacto por separado. */
  function mercuryDoubleSunriseBands() {
    var merc = WORLD_BY_ID.mercury;
    var e = merc.ecc;
    var n = (2.0 * Math.PI) / merc.orbPeriodDays;
    var cosNuC = (Math.sqrt(1.5 * Math.pow(1.0 - e * e, 1.5)) - 1.0) / e;
    var nuC = Math.acos(Math.max(-1.0, Math.min(1.0, cosNuC)));
    var tanHalfE = Math.sqrt((1.0 - e) / (1.0 + e)) * Math.tan(0.5 * nuC);
    var EC = 2.0 * Math.atan(tanHalfE);
    var MC = EC - e * Math.sin(EC);
    var tC = MC / n;

    function contactLonW(t, sLimb) {
      var M = n * t;
      var nu = unwrappedTrueAnomaly(M, e);
      var q = 1.5 * n * t - nu;
      var rKm = orbitalDistanceAU(merc.aAU, e, nu) * (AU_M / 1000.0);
      var corr = Math.asin((sLimb * (R_SUN_M / 1000.0) - merc.radiusKm) / rKm);
      return 90.0 + (q + corr) * RAD;
    }

    function goldenExtrema(fn, a0, b0, findMax) {
      var phi = 0.5 * (Math.sqrt(5.0) - 1.0);
      var a = a0, b = b0;
      var c = b - phi * (b - a), d = a + phi * (b - a);
      var fc = fn(c), fd = fn(d);
      for (var k = 0; k < 48; k++) {
        if (findMax ? (fc > fd) : (fc < fd)) {
          b = d; d = c; fd = fc; c = b - phi * (b - a); fc = fn(c);
        } else {
          a = c; c = d; fc = fd; d = a + phi * (b - a); fd = fn(d);
        }
      }
      return fn(0.5 * (a + b));
    }

    function exactBandFor(sLimb) {
      var f = function (t) { return contactLonW(t, sLimb); };
      // En t ≈ -tC alcanza el mínimo de longitud Oeste; en t ≈ +tC alcanza el máximo?
      // q(-tC) = -1.5 n tC + nuC > 0 ⇒ contactLonW(-tC) > 90° (máximo local); en +tC es mínimo local.
      var hi = goldenExtrema(f, -5.0, -3.0, true);
      var lo = goldenExtrema(f, 3.0, 5.0, false);
      return [Math.min(lo, hi), Math.max(lo, hi)];
    }

    return {
      nuStationaryDeg: nuC * RAD,
      tStationaryDays: tC,
      retrogradeDurationDays: 2.0 * tC,
      retrogradeExcursionDeg: 2.0 * Math.abs(1.5 * n * tC - nuC) * RAD,
      upperLimbLonW: exactBandFor(1.0),
      centerLonW: exactBandFor(0.0),
      lowerLimbLonW: exactBandFor(-1.0)
    };
  }

  function acesTonemapChannel(x) {
    if (x <= 0.0) return 0.0;
    var y = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
    return y < 0.0 ? 0.0 : (y > 1.0 ? 1.0 : y);
  }

  function linearToSrgbByte(u) {
    var c = u <= 0.0 ? 0.0 : (u >= 1.0 ? 1.0 : u);
    var s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1.0 / 2.4) - 0.055;
    return Math.max(0, Math.min(255, Math.round(s * 255.0)));
  }

  function tonemapRadianceToSRGB(radRGB, exposureGain, ambientLux, enableMesopic) {
    var r = radRGB[0], g = radRGB[1], b = radRGB[2];
    if (enableMesopic && ambientLux < 50.0) {
      var rodFrac = Math.max(0.0, Math.min(0.68, 1.0 - ambientLux / 50.0));
      var scot = 0.06 * r + 0.62 * g + 0.32 * b;
      r = r * (1.0 - rodFrac) + scot * 0.82 * rodFrac;
      g = g * (1.0 - rodFrac) + scot * 1.02 * rodFrac;
      b = b * (1.0 - rodFrac) + scot * 1.18 * rodFrac;
    }
    return [
      linearToSrgbByte(acesTonemapChannel(r * exposureGain)),
      linearToSrgbByte(acesTonemapChannel(g * exposureGain)),
      linearToSrgbByte(acesTonemapChannel(b * exposureGain))
    ];
  }

  var api = {
    AU_M: AU_M,
    R_SUN_M: R_SUN_M,
    C_LIGHT: C_LIGHT,
    SOLAR_IRR_1AU: SOLAR_IRR_1AU,
    SOLAR_LUX_1AU: SOLAR_LUX_1AU,
    SOLAR_MAG_1AU: SOLAR_MAG_1AU,
    WAVELENGTHS_NM: WAVELENGTHS_NM,
    LIMB_U_RGB: LIMB_U_RGB,
    SOLAR_BAND_IRR_1AU: SOLAR_BAND_IRR_1AU,
    OCULAR_HALO_FRAC: OCULAR_HALO_FRAC,
    WORLDS: WORLDS,
    WORLD_BY_ID: WORLD_BY_ID,
    getWorld: getWorld,
    refractionOffsetRad: refractionOffsetRad,
    apparentSunDirection: apparentSunDirection,
    orbitalDistanceAU: orbitalDistanceAU,
    solveKeplerE: solveKeplerE,
    unwrappedTrueAnomaly: unwrappedTrueAnomaly,
    angularSeparation: angularSeparation,
    rectPixelSolidAngleSr: rectPixelSolidAngleSr,
    solarGeometry: solarGeometry,
    limbFactorRGB: limbFactorRGB,
    integrateSolarPixelTangentRGB: integrateSolarPixelTangentRGB,
    ocularHaloPSF: ocularHaloPSF,
    mercuryStateAtDay: mercuryStateAtDay,
    mercuryDoubleSunriseBands: mercuryDoubleSunriseBands,
    acesTonemapChannel: acesTonemapChannel,
    linearToSrgbByte: linearToSrgbByte,
    tonemapRadianceToSRGB: tonemapRadianceToSRGB
  };

  if (typeof document !== "undefined" && document.querySelector) {
    var centerActiveAltNav = function () {
      var nav = document.querySelector(".alt-nav");
      var cur = nav && nav.querySelector("a.cur");
      if (nav && cur && nav.scrollWidth > nav.clientWidth) {
        nav.scrollLeft = Math.max(0, cur.offsetLeft - (nav.clientWidth - cur.offsetWidth) * 0.5);
      }
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", centerActiveAltNav);
    } else {
      centerActiveAltNav();
    }
  }

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Astro = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
