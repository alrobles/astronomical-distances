/* js/raytracer.js — Motor híbrido v2.0 de ray-tracing solar, atmosférico y topográfico
 * en WebGL2 puro (GLSL 300 es, cero librerías externas) + fallback Canvas 2D:
 *  - Cono solar analítico |Δ × s|² ≤ sin²α |d|² inmune a pérdida de mantisa float32
 *  - Integración progresiva con base espectral ADL2 (41 bandas → CIE 1931 XYZ en RGB9_E5
 *    con dos ramas estrictas sin cruzar el horizonte geométrico μ_g)
 *  - Ray-marching 3D sobre DEMs reales NASA PDS / USGS (gl.R16UI), perspectiva aérea a
 *    distancia finita (0→d), penumbra solar exacta f_u(q) (contraste 128,4× Mercurio/Plutón),
 *    BRDF física (Hapke con oposición, Oren–Nayar, hielo Fresnel+SSS, océano Cox–Munk) y
 *    superposición científica "¿Qué está medido?"
 *  - Visor integrado 360° HDR equirectangular (Dual-WebP con ganancia RGB por canal)
 *  - Mapeo de tonos AgX / Khronos PBR Neutral + Display-P3 opcional + dithering IGN. */
(function (root) {
  "use strict";

  var Astro = (typeof module !== "undefined" && module.exports)
    ? require("./astro.js")
    : root.Astro;
  var Atmosphere = (typeof module !== "undefined" && module.exports)
    ? require("./atmosphere.js")
    : root.Atmosphere;
  var ADLLoader = (typeof module !== "undefined" && module.exports)
    ? require("./adl_loader.js")
    : root.ADLLoader;

  var N_PROF = 36;

  var sosCache = {};
  var sosKeys = [];

  function getCachedMultipleScattering(world, rAU, sunElevDeg, sunAzDeg) {
    var key = world.id + "|" + rAU.toFixed(5) + "|" + sunElevDeg.toFixed(3) + "|" + (sunAzDeg || 0).toFixed(2);
    if (sosCache[key]) return sosCache[key];
    var res = Atmosphere.solveMultipleScattering(world, rAU, sunElevDeg, sunAzDeg);
    sosCache[key] = res;
    sosKeys.push(key);
    if (sosKeys.length > 36) {
      var old = sosKeys.shift();
      delete sosCache[old];
    }
    return res;
  }

  function buildRenderPack(world, opts) {
    var o = opts || {};
    var rAU = o.rAU !== undefined ? o.rAU : world.aAU;
    var sunElevDeg = o.sunElevDeg !== undefined ? o.sunElevDeg : 22.0;
    var sunAzDeg = o.sunAzDeg !== undefined ? o.sunAzDeg : 0.0;
    var geom = Astro.solarGeometry(rAU);
    var ms = getCachedMultipleScattering(world, rAU, sunElevDeg, sunAzDeg);

    var baseKm = world.lowerDeckKm !== undefined ? world.lowerDeckKm : 0.0;
    var topKm = world.topAltKm;
    var spanKm = Math.max(1e-3, topKm - baseKm);

    var betaExtFlat = new Float32Array(N_PROF * 3);
    var betaScaRFlat = new Float32Array(N_PROF * 3);
    var betaScaMFlat = new Float32Array(N_PROF * 3);
    var mieG1Flat = new Float32Array(N_PROF * 3);
    var mieG2AlphaFlat = new Float32Array(N_PROF * 2);

    for (var k = 0; k < N_PROF; k++) {
      var u = k / (N_PROF - 1);
      var h = baseKm + spanKm * (u * u);
      var p = Atmosphere.localOpticalPropsAtKm(world, h);
      var idx = k * 3;
      betaExtFlat[idx] = p.betaExt[0]; betaExtFlat[idx + 1] = p.betaExt[1]; betaExtFlat[idx + 2] = p.betaExt[2];
      betaScaRFlat[idx] = p.betaScaR[0]; betaScaRFlat[idx + 1] = p.betaScaR[1]; betaScaRFlat[idx + 2] = p.betaScaR[2];
      betaScaMFlat[idx] = p.betaScaM[0]; betaScaMFlat[idx + 1] = p.betaScaM[1]; betaScaMFlat[idx + 2] = p.betaScaM[2];
      mieG1Flat[idx] = p.g1[0]; mieG1Flat[idx + 1] = p.g1[1]; mieG1Flat[idx + 2] = p.g1[2];
      mieG2AlphaFlat[k * 2] = p.g2; mieG2AlphaFlat[k * 2 + 1] = p.alpha;
    }

    var msSkyFlat = new Float32Array(18);
    var msGroundFlat = new Float32Array(18);
    for (var m = 0; m < 6; m++) {
      msSkyFlat[m * 3] = ms.msSkyNodesRGB[m][0];
      msSkyFlat[m * 3 + 1] = ms.msSkyNodesRGB[m][1];
      msSkyFlat[m * 3 + 2] = ms.msSkyNodesRGB[m][2];
      msGroundFlat[m * 3] = ms.msGroundNodesRGB[m][0];
      msGroundFlat[m * 3 + 1] = ms.msGroundNodesRGB[m][1];
      msGroundFlat[m * 3 + 2] = ms.msGroundNodesRGB[m][2];
    }

    var elRad = sunElevDeg * (Math.PI / 180.0);
    var azRad = sunAzDeg * (Math.PI / 180.0);
    var sunDir = [
      Math.cos(elRad) * Math.sin(azRad),
      Math.sin(elRad),
      Math.cos(elRad) * Math.cos(azRad)
    ];

    var obsAltKmVal = Math.max(baseKm + 0.0015, world.obsAltKm || 0.0017);
    if (o.adlProfile && !o.adlProfile.isVacuum && ADLLoader) {
      var adlIrr = ADLLoader.sampleADL2IrradianceXYZ(o.adlProfile, obsAltKmVal, sunDir[1], rAU);
      var dirRGB = ADLLoader.xyzToLinearRec709(adlIrr.directXYZ[0], adlIrr.directXYZ[1], adlIrr.directXYZ[2]);
      var difRGB = ADLLoader.xyzToLinearRec709(adlIrr.diffuseXYZ[0], adlIrr.diffuseXYZ[1], adlIrr.diffuseXYZ[2]);
      ms = Object.assign({}, ms, {
        obsDirectIrrRGB: [Math.max(0.0, dirRGB[0]), Math.max(0.0, dirRGB[1]), Math.max(0.0, dirRGB[2])],
        obsDiffuseIrrRGB: [Math.max(0.0, difRGB[0]), Math.max(0.0, difRGB[1]), Math.max(0.0, difRGB[2])],
        directTransRGB: ADLLoader.sampleADL2SunTransRGB(o.adlProfile, obsAltKmVal, sunDir[1])
      });
    }

    var irrVis = 0.22 * (ms.obsDirectIrrRGB[0] + ms.obsDiffuseIrrRGB[0]) +
                 0.70 * (ms.obsDirectIrrRGB[1] + ms.obsDiffuseIrrRGB[1]) +
                 0.08 * (ms.obsDirectIrrRGB[2] + ms.obsDiffuseIrrRGB[2]);
    var ambientLux = Math.max(0.02, (irrVis / Astro.SOLAR_IRR_1AU) * Astro.SOLAR_LUX_1AU);

    var BASE_GAIN_EARTH = 0.0028;
    var exposureMode = o.exposureMode || "adapted";
    var exposureEV = o.exposureEV || 0.0;
    var evMul = Math.pow(2.0, exposureEV);
    var exposureGain = BASE_GAIN_EARTH * evMul;
    if (exposureMode === "adapted") {
      var refIrr = 850.0;
      var effIrr = Math.max(0.18, irrVis);
      var adaptFactor = Math.max(0.08, Math.min(2400.0, Math.pow(refIrr / effIrr, 0.86)));
      exposureGain = BASE_GAIN_EARTH * adaptFactor * evMul;
    }

    var terrainCodeMap = {
      crater: 0, basalt: 1, cloud_sea: 2, cloud_deck: 3, earth: 4, mars_regolith: 5,
      gas_bands: 6, ice_ridges: 7, gold_clouds: 8, titan_dunes: 9, cyan_clouds: 10,
      cobalt_clouds: 11, pluto_ice: 12
    };

    return {
      world: world,
      rAU: rAU,
      sunElevDeg: sunElevDeg,
      sunAzDeg: sunAzDeg,
      sunDir: sunDir,
      geom: geom,
      ms: ms,
      baseKm: baseKm,
      topKm: topKm,
      spanKm: spanKm,
      obsAltKm: Math.max(baseKm + 0.0015, world.obsAltKm || 0.0017),
      betaExtFlat: betaExtFlat,
      betaScaRFlat: betaScaRFlat,
      betaScaMFlat: betaScaMFlat,
      mieG1Flat: mieG1Flat,
      mieG2AlphaFlat: mieG2AlphaFlat,
      msSkyFlat: msSkyFlat,
      msGroundFlat: msGroundFlat,
      ambientLux: ambientLux,
      exposureMode: exposureMode,
      exposureEV: exposureEV,
      exposureGain: exposureGain,
      enableMesopic: exposureMode === "adapted",
      toneMode: o.toneMode === "pbr" ? 1 : 0,
      showProvenance: !!o.showProvenance,
      adlProfile: o.adlProfile || null,
      terrainCode: terrainCodeMap[world.terrainType] !== undefined ? terrainCodeMap[world.terrainType] : 1
    };
  }

  /** Simulación exacta en float32 del integrador GLSL |Δ × s|² ≤ sin²α |d|² (exportada para tests/check.js) */
  function integrateSolarPixelFloat32Sim(u0, u1, v0, v1, sCamIn, sinAlphaIn, centralRadRGB, limbURGB) {
    var f32 = Math.fround;
    var sx = f32(sCamIn[0]), sy = f32(sCamIn[1]), sz = f32(sCamIn[2]);
    var sLen = f32(Math.sqrt(f32(f32(sx * sx) + f32(sy * sy) + f32(sz * sz))));
    sx = f32(sx / sLen); sy = f32(sy / sLen); sz = f32(sz / sLen);
    if (sz <= f32(0.05)) return [0.0, 0.0, 0.0];

    var su = f32(sx / sz), sv = f32(sy / sz);
    var sec2 = f32(f32(1.0) + f32(su * su) + f32(sv * sv));
    var x = f32(sinAlphaIn);
    var x2 = f32(x * x);

    var Av = f32(f32(f32(sz * sz) + f32(sx * sx)) - x2);
    if (Av <= f32(1e-7)) return [0.0, 0.0, 0.0];

    var b1 = f32(-f32(sx * sy)), b0 = f32(-f32(x2 * sv));
    var c2 = f32(f32(f32(sz * sz) + f32(sy * sy)) - x2);
    var c1 = f32(f32(-2.0) * f32(x2 * su));
    var c0 = f32(-f32(x2 * sec2));

    var q2 = f32(f32(b1 * b1) - f32(Av * c2));
    var q1 = f32(f32(b1 * b0) - f32(f32(0.5) * f32(Av * c1)));
    var q0 = f32(f32(b0 * b0) - f32(Av * c0));
    if (q2 >= f32(-1e-12)) return [0.0, 0.0, 0.0];
    var qDisc = f32(f32(q1 * q1) - f32(q2 * q0));
    if (qDisc <= f32(0.0)) return [0.0, 0.0, 0.0];
    var sqD = f32(Math.sqrt(qDisc));
    var rA = f32(f32(-q1 - sqD) / q2), rB = f32(f32(-q1 + sqD) / q2);
    var au = Math.max(f32(u0), f32(su + Math.min(rA, rB)));
    var bu = Math.min(f32(u1), f32(su + Math.max(rA, rB)));
    if (au >= bu) return [0.0, 0.0, 0.0];

    var glX = [0.03376524, 0.16939531, 0.38069041, 0.61930959, 0.83060469, 0.96623476].map(f32);
    var glW = [0.08566225, 0.18038079, 0.23395697, 0.23395697, 0.18038079, 0.08566225].map(f32);

    var pmx = f32(0.5 * (u0 + u1)), pmy = f32(0.5 * (v0 + v1));
    var r2p = f32(1.0 + pmx * pmx + pmy * pmy);
    var omegaPix = f32(f32((u1 - u0) * (v1 - v0)) / f32(r2p * Math.sqrt(r2p)));
    var duSpan = f32(bu - au);
    var acc = [0.0, 0.0, 0.0];

    for (var i = 0; i < 6; i++) {
      var u = f32(au + f32(duSpan * glX[i]));
      var du = f32(u - su);
      var Bv = f32(f32(b1 * du) + b0);
      var Cv = f32(f32(c2 * f32(du * du)) + f32(c1 * du) + c0);
      var disc = f32(f32(Bv * Bv) - f32(Av * Cv));
      if (disc <= f32(0.0)) continue;
      var sDisc = f32(Math.sqrt(disc));
      var dvLo = f32(f32(-Bv - sDisc) / Av);
      var dvHi = f32(f32(-Bv + sDisc) / Av);
      var av = Math.max(f32(v0), f32(sv + Math.min(dvLo, dvHi)));
      var bv = Math.min(f32(v1), f32(sv + Math.max(dvLo, dvHi)));
      if (av >= bv) continue;
      var dvSpan = f32(bv - av);
      var wu = f32(glW[i] * f32(duSpan * dvSpan));
      for (var j = 0; j < 6; j++) {
        var v = f32(av + f32(dvSpan * glX[j]));
        var dv = f32(v - sv);
        var r2 = f32(1.0 + u * u + v * v);
        var cx = f32(dv * sz), cy = f32(-du * sz), cz = f32(f32(du * sy) - f32(dv * sx));
        var sinPsi2 = f32(f32(cx * cx + cy * cy + cz * cz) / r2);
        var ratio2 = Math.min(f32(1.0), f32(sinPsi2 / x2));
        var mu = f32(Math.sqrt(Math.max(0.0, 1.0 - ratio2)));
        var jac = f32(1.0 / f32(r2 * Math.sqrt(r2)));
        var cosPsi = f32(Math.sqrt(Math.max(0.0, 1.0 - sinPsi2)));
        var w = f32(wu * f32(glW[j] * f32(jac * cosPsi)));
        for (var c = 0; c < 3; c++) {
          acc[c] = f32(acc[c] + f32(w * f32(centralRadRGB[c]) * f32(1.0 - limbURGB[c] * (1.0 - mu))));
        }
      }
    }
    return [acc[0] / omegaPix, acc[1] / omegaPix, acc[2] / omegaPix];
  }

  // ===================== SHADERS WEBGL2 GLSL 300 ES (v2.0) =====================

  var VERT_SRC = [
    "#version 300 es",
    "precision highp float;",
    "const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));",
    "out vec2 vUv;",
    "void main() {",
    "  vec2 p = POS[gl_VertexID];",
    "  vUv = 0.5 * (p + 1.0);",
    "  gl_Position = vec4(p, 0.0, 1.0);",
    "}"
  ].join("\n");

  var FRAG_SRC = [
    "#version 300 es",
    "precision highp float;",
    "precision highp int;",
    "precision highp sampler3D;",
    "precision highp usampler2D;",
    "in vec2 vUv;",
    "out vec4 fragColor;",
    "",
    "uniform vec2 uRes;",
    "uniform float uFovYRad;",
    "uniform float uCamPitchRad;",
    "uniform float uCamYawRad;",
    "uniform int uDrawSplitLine;",
    "uniform int uRenderMode;",     // 0 = En vivo físico, 1 = Panorama 360° Cycles HDR
    "uniform int uToneMode;",       // 0 = AgX, 1 = Khronos PBR Neutral
    "uniform int uUseP3;",          // 1 = salida Display-P3 lineal -> sRGB TRC
    "uniform int uShowProvenance;", // 1 = capa ¿Qué está medido?
    "",
    "uniform float uRAU;",
    "uniform float uRadiusKm;",
    "uniform float uBaseKm;",
    "uniform float uTopKm;",
    "uniform float uObsAltKm;",
    "uniform vec3 uSunDir;",
    "uniform float uSinAlpha;",
    "uniform vec3 uCentralRad;",
    "uniform vec3 uBandIrr;",
    "uniform vec3 uLimbU;",
    "uniform vec3 uGroundAlbedo;",
    "uniform vec3 uObsDirectIrr;",
    "uniform vec3 uObsDiffuseIrr;",
    "uniform vec3 uBaseTotalIrr;",
    "uniform float uExposureGain;",
    "uniform float uExposureEV;",
    "uniform float uAmbientLux;",
    "uniform int uEnableMesopic;",
    "uniform int uHasLayers;",
    "uniform int uHasStars;",
    "uniform int uHasCorona;",
    "uniform int uHasRings;",
    "uniform float uRingLatRad;",
    "uniform int uTerrainCode;",
    "",
    "// Base espectral ADL2 (RGB9_E5 en CIE 1931 XYZ con 2 ramas separadas en mu_g)",
    "uniform int uUseADL2;",
    "uniform sampler3D uAdlSkyTex;",
    "uniform sampler3D uAdlGndTex;",
    "uniform sampler2D uAdlTSunTex;",
    "uniform sampler2D uAdlOptics8Tex;",
    "uniform vec3 uAdlM8XYZ[8];",
    "uniform float uAdlScaleMs;",
    "uniform ivec4 uAdlDims;",      // (nh, ns, nphi, nvSky)
    "uniform int uAdlNvGnd;",
    "uniform float uAdlTopKm;",
    "uniform vec2 uRefractParams;", // (refractHorizonDeg, superRefractCritDeg)
    "",
    "// DEM real NASA PDS / USGS (R16UI) + 24 sectores de penumbra (RG16UI)",
    "uniform int uHasDEM;",
    "uniform usampler2D uDemTex;",
    "uniform usampler2D uMetaTex;",
    "uniform usampler2D uHorBoundsTex;",
    "uniform sampler2D uAlbedoTex;",
    "uniform int uHasAlbedoTex;",
    "uniform sampler2D uObsHorizTex;",
    "uniform vec4 uDemParams0;",    // (cellM, zMinM, zSpanM, eyeM)
    "uniform vec4 uDemParams1;",    // (obsIx, obsIy, obsGroundM, float(brdfId))
    "",
    "// Panorama 360° Cycles Dual-WebP HDR",
    "uniform sampler2D uPanoBaseTex;",
    "uniform sampler2D uPanoGainTex;",
    "uniform vec4 uPanoGainParams;", // (gMinLog2, gMaxLog2, eps, panoExposureEV)
    "uniform vec3 uPanoSunDir;",
    "",
    "uniform vec3 uBetaExt[" + N_PROF + "];",
    "uniform vec3 uBetaScaR[" + N_PROF + "];",
    "uniform vec3 uBetaScaM[" + N_PROF + "];",
    "uniform vec3 uMieG1[" + N_PROF + "];",
    "uniform vec2 uMieG2Alpha[" + N_PROF + "];",
    "uniform vec3 uMsSky[6];",
    "uniform vec3 uMsGround[6];",
    "",
    "const float PI = 3.141592653589793;",
    "const float FOUR_PI = 12.566370614359172;",
    "const float OCULAR_ETA = 0.038;",
    "const float HORIZ_OFF = -0.18;",
    "const float HORIZ_STEP = 2.0e-5;",
    "const float MU6[6] = float[6](0.03376524, 0.16939531, 0.38069041, 0.61930959, 0.83060469, 0.96623476);",
    "const float GL6_X[6] = float[6](0.03376524, 0.16939531, 0.38069041, 0.61930959, 0.83060469, 0.96623476);",
    "const float GL6_W[6] = float[6](0.08566225, 0.18038079, 0.23395697, 0.23395697, 0.18038079, 0.08566225);",
    "",
    "const mat3 XYZ_TO_REC709 = mat3(",
    "   3.2404542, -0.9692660,  0.0556434,",
    "  -1.5371385,  1.8760108, -0.2040259,",
    "  -0.4985314,  0.0415560,  1.0572252",
    ");",
    "const mat3 XYZ_TO_P3 = mat3(",
    "   2.4934969, -0.8294889,  0.0358458,",
    "  -0.9313836,  1.7626640, -0.0761724,",
    "  -0.4027108,  0.0236247,  0.9568845",
    ");",
    "",
    "float angularSep(vec3 a, vec3 b) { return 2.0 * atan(length(a - b), length(a + b)); }",
    "float phaseRayleigh(float cg) { return (3.0 / (16.0 * PI)) * (1.0 + cg * cg); }",
    "float phaseHG(float cg, float g) {",
    "  float g2 = g * g;",
    "  float d = max(1e-6, 1.0 + g2 - 2.0 * g * cg);",
    "  return (1.0 - g2) / (FOUR_PI * d * sqrt(d));",
    "}",
    "",
    "float stableAltKm(float t, float R, float h0, float muV) {",
    "  float b = (R + h0) * muV;",
    "  float u = h0 * (2.0 * R + h0) + t * (2.0 * b + t);",
    "  if (u <= -R * R) return -R;",
    "  return u / (sqrt(R * R + u) + R);",
    "}",
    "",
    "bool raySphereKm(float R, float h0, float H, float muV, out vec2 roots) {",
    "  float b = (R + h0) * muV;",
    "  float C = (h0 - H) * (2.0 * R + h0 + H);",
    "  float D = b * b - C;",
    "  if (D < 0.0) return false;",
    "  float sD = sqrt(D);",
    "  float q = (b >= 0.0) ? (-b - sD) : (-b + sD);",
    "  float t1 = (abs(q) < 1e-8) ? -sD : q;",
    "  float t2 = (abs(q) < 1e-8) ?  sD : (C / q);",
    "  roots = (t1 <= t2) ? vec2(t1, t2) : vec2(t2, t1);",
    "  return true;",
    "}",
    "",
    "void sampleProfile(float hKm, out vec3 bExt, out vec3 bScaR, out vec3 bScaM, out vec3 g1, out vec2 g2a) {",
    "  if (hKm < uBaseKm || hKm > uTopKm) {",
    "    bExt = vec3(0.0); bScaR = vec3(0.0); bScaM = vec3(0.0); g1 = vec3(0.7); g2a = vec2(-0.2, 0.9);",
    "    return;",
    "  }",
    "  float u = sqrt(clamp((hKm - uBaseKm) / max(1e-3, uTopKm - uBaseKm), 0.0, 1.0));",
    "  float fk = u * float(" + (N_PROF - 1) + ");",
    "  int k0 = clamp(int(floor(fk)), 0, " + (N_PROF - 2) + ");",
    "  float f = fk - float(k0);",
    "  bExt  = mix(uBetaExt[k0],    uBetaExt[k0 + 1],    f);",
    "  bScaR = mix(uBetaScaR[k0],   uBetaScaR[k0 + 1],   f);",
    "  bScaM = mix(uBetaScaM[k0],   uBetaScaM[k0 + 1],   f);",
    "  g1    = mix(uMieG1[k0],      uMieG1[k0 + 1],      f);",
    "  g2a   = mix(uMieG2Alpha[k0], uMieG2Alpha[k0 + 1], f);",
    "}",
    "",
    "vec3 interpMu6Fallback(bool isDownwardView, float absMu) {",
    "  float m = clamp(absMu, 0.0, 1.0);",
    "  int k = 0;",
    "  for (int i = 0; i < 4; i++) { if (m > MU6[i + 1]) k = i + 1; }",
    "  float u = clamp((m - MU6[k]) / (MU6[k + 1] - MU6[k]), 0.0, 1.0);",
    "  return isDownwardView ? mix(uMsGround[k], uMsGround[k + 1], u) : mix(uMsSky[k], uMsSky[k + 1], u);",
    "}",
    "",
    "// Muestreo 4D ADL2 en CIE 1931 XYZ con 2 ramas separadas sin cruzar el horizonte geométrico mu_g",
    "vec3 sampleADL2MsRGB(float hKm, float muV, float muS, float dPhiRad) {",
    "  int nh = uAdlDims.x, ns = uAdlDims.y, nphi = uAdlDims.z, nvSky = uAdlDims.w;",
    "  float hp = max(0.0, hKm - uBaseKm);",
    "  float rb = uRadiusKm + uBaseKm;",
    "  float muG = -sqrt(hp * (2.0 * rb + hp)) / (rb + hp);",
    "  bool isSky = (muV >= muG);",
    "",
    "  float uh = sqrt(clamp((hKm - uBaseKm) / max(1e-3, uAdlTopKm - uBaseKm), 0.0, 1.0)) * float(nh - 1);",
    "  int ih0 = clamp(int(floor(uh)), 0, nh - 1);",
    "  int ih1 = min(nh - 1, ih0 + 1);",
    "  float fh = uh - float(ih0);",
    "",
    "  float us = ((sign(muS) * sqrt(abs(muS)) + 0.42) / 1.42) * float(ns - 1);",
    "  us = clamp(us, 0.0, float(ns - 1));",
    "  int is0 = clamp(int(floor(us)), 0, ns - 1);",
    "  int is1 = min(ns - 1, is0 + 1);",
    "  float fs = us - float(is0);",
    "",
    "  float dPhi = abs(mod(dPhiRad + PI, 2.0 * PI) - PI);",
    "  float qPhi = acos(clamp(1.0 - (2.0 * dPhi / PI), -1.0, 1.0)) / PI;",
    "  float vTex = (qPhi * float(nphi - 1) + 0.5) / float(nphi);",
    "  float depthTot = float(nh * ns);",
    "",
    "  vec3 xyz;",
    "  if (isSky) {",
    "    float tv = sqrt(clamp((muV - muG) / max(1e-5, 1.0 - muG), 0.0, 1.0));",
    "    float uTex = (tv * float(nvSky - 1) + 0.5) / float(nvSky);",
    "    vec3 c00 = texture(uAdlSkyTex, vec3(uTex, vTex, (float(ih0 * ns + is0) + 0.5) / depthTot)).rgb;",
    "    vec3 c01 = texture(uAdlSkyTex, vec3(uTex, vTex, (float(ih0 * ns + is1) + 0.5) / depthTot)).rgb;",
    "    vec3 c10 = texture(uAdlSkyTex, vec3(uTex, vTex, (float(ih1 * ns + is0) + 0.5) / depthTot)).rgb;",
    "    vec3 c11 = texture(uAdlSkyTex, vec3(uTex, vTex, (float(ih1 * ns + is1) + 0.5) / depthTot)).rgb;",
    "    xyz = mix(mix(c00, c01, fs), mix(c10, c11, fs), fh);",
    "  } else {",
    "    float tv = sqrt(clamp((muG - muV) / max(1e-5, 1.0 + muG), 0.0, 1.0));",
    "    float uTex = (tv * float(uAdlNvGnd - 1) + 0.5) / float(uAdlNvGnd);",
    "    vec3 c00 = texture(uAdlGndTex, vec3(uTex, vTex, (float(ih0 * ns + is0) + 0.5) / depthTot)).rgb;",
    "    vec3 c01 = texture(uAdlGndTex, vec3(uTex, vTex, (float(ih0 * ns + is1) + 0.5) / depthTot)).rgb;",
    "    vec3 c10 = texture(uAdlGndTex, vec3(uTex, vTex, (float(ih1 * ns + is0) + 0.5) / depthTot)).rgb;",
    "    vec3 c11 = texture(uAdlGndTex, vec3(uTex, vTex, (float(ih1 * ns + is1) + 0.5) / depthTot)).rgb;",
    "    xyz = mix(mix(c00, c01, fs), mix(c10, c11, fs), fh);",
    "  }",
    "  xyz *= uAdlScaleMs / max(1e-4, uRAU * uRAU);",
    "  return max(vec3(0.0), XYZ_TO_REC709 * xyz);",
    "}",
    "",
    "// Refracción atmosférica de Saemundsson/Bennett + superrefracción crítica (92 bar en Venus)",
    "float refractOffsetRad(float appElevRad) {",
    "  float r0Deg = uRefractParams.x;",
    "  if (r0Deg <= 0.0) return 0.0;",
    "  float eDeg = clamp(appElevRad * (180.0 / PI), -2.6, 89.99);",
    "  if (eDeg >= 89.95) return 0.0;",
    "  float argRad = (eDeg + 7.31 / (eDeg + 4.4)) * (PI / 180.0);",
    "  float scale = 0.0290042 / max(1e-4, tan(argRad));",
    "  return clamp(r0Deg * scale, 0.0, r0Deg * 1.45) * (PI / 180.0);",
    "}",
    "",
    "vec3 applyInvRefraction(vec3 appDir) {",
    "  if (uRefractParams.x <= 0.0) return appDir;",
    "  float elApp = asin(clamp(appDir.y, -1.0, 1.0));",
    "  float dEl = refractOffsetRad(elApp);",
    "  if (dEl <= 1e-6) return appDir;",
    "  float elTrue = max(-0.5 * PI + 1e-4, elApp - dEl);",
    "  float horiz = length(appDir.xz);",
    "  if (horiz < 1e-5) return appDir;",
    "  float cs = cos(elTrue) / horiz;",
    "  return vec3(appDir.x * cs, sin(elTrue), appDir.z * cs);",
    "}",
    "",
    "vec3 apparentSunDir(vec3 geomSunDir) {",
    "  if (uRefractParams.x <= 0.0) return geomSunDir;",
    "  float elG = asin(clamp(geomSunDir.y, -1.0, 1.0));",
    "  float elA = elG + refractOffsetRad(elG);",
    "  elA = elG + refractOffsetRad(elA);",
    "  elA = min(0.5 * PI - 1e-5, elG + refractOffsetRad(elA));",
    "  float horiz = length(geomSunDir.xz);",
    "  if (horiz < 1e-5) return geomSunDir;",
    "  float cs = cos(elA) / horiz;",
    "  return vec3(geomSunDir.x * cs, sin(elA), geomSunDir.z * cs);",
    "}",
    "",
    "// Extinción solar directa y proyección colorimétrica de 8 bandas correlated-k (ADL2 Tipo 1)",
    "void sampleADL2SunTrans8(float hKm, float muS, out vec4 tLo, out vec4 tHi) {",
    "  int nh = uAdlDims.x, ns = uAdlDims.y;",
    "  float uh = sqrt(clamp((hKm - uBaseKm) / max(1e-3, uAdlTopKm - uBaseKm), 0.0, 1.0)) * float(nh - 1);",
    "  int ih0 = clamp(int(floor(uh)), 0, nh - 1);",
    "  int ih1 = min(nh - 1, ih0 + 1);",
    "  float fh = uh - float(ih0);",
    "  float us = clamp(((sign(muS) * sqrt(abs(muS)) + 0.42) / 1.42) * float(ns - 1), 0.0, float(ns - 1));",
    "  int is0 = clamp(int(floor(us)), 0, ns - 1);",
    "  int is1 = min(ns - 1, is0 + 1);",
    "  float fs = us - float(is0);",
    "  vec4 a00 = texelFetch(uAdlTSunTex, ivec2(is0 * 2, ih0), 0);",
    "  vec4 a01 = texelFetch(uAdlTSunTex, ivec2(is1 * 2, ih0), 0);",
    "  vec4 a10 = texelFetch(uAdlTSunTex, ivec2(is0 * 2, ih1), 0);",
    "  vec4 a11 = texelFetch(uAdlTSunTex, ivec2(is1 * 2, ih1), 0);",
    "  tLo = mix(mix(a00, a01, fs), mix(a10, a11, fs), fh);",
    "  vec4 b00 = texelFetch(uAdlTSunTex, ivec2(is0 * 2 + 1, ih0), 0);",
    "  vec4 b01 = texelFetch(uAdlTSunTex, ivec2(is1 * 2 + 1, ih0), 0);",
    "  vec4 b10 = texelFetch(uAdlTSunTex, ivec2(is0 * 2 + 1, ih1), 0);",
    "  vec4 b11 = texelFetch(uAdlTSunTex, ivec2(is1 * 2 + 1, ih1), 0);",
    "  tHi = mix(mix(b00, b01, fs), mix(b10, b11, fs), fh);",
    "}",
    "",
    "vec3 project8BandsToRGB(float v[8], float scale) {",
    "  vec3 xyz = vec3(0.0);",
    "  for (int b = 0; b < 8; b++) xyz += uAdlM8XYZ[b] * v[b];",
    "  return max(vec3(0.0), XYZ_TO_REC709 * (xyz * scale));",
    "}",
    "",
    "vec3 sampleADL2SunTransRGB(float hKm, float muS) {",
    "  vec4 tLo, tHi;",
    "  sampleADL2SunTrans8(hKm, muS, tLo, tHi);",
    "  float arr[8] = float[8](tLo.x, tLo.y, tLo.z, tLo.w, tHi.x, tHi.y, tHi.z, tHi.w);",
    "  return clamp(project8BandsToRGB(arr, 1.0 / 1361.0), 0.0, 1.0);",
    "}",
    "",
    "// ===================== DEM REAL R16UI + PENUMBRA EXACTA f_u(q) =====================",
    "",
    "float fetchDemElevM(ivec2 ij) {",
    "  ivec2 c = clamp(ij, ivec2(0), ivec2(255));",
    "  uint q = texelFetch(uDemTex, c, 0).r;",
    "  if (q == 0u) return uDemParams1.z;",
    "  return uDemParams0.y + ((float(q) - 1.0) / 65533.0) * uDemParams0.z;",
    "}",
    "",
    "float sampleDemBilinearM(vec2 fxy) {",
    "  vec2 c = clamp(fxy, vec2(0.0), vec2(254.999));",
    "  ivec2 i0 = ivec2(floor(c));",
    "  vec2 f = c - vec2(i0);",
    "  float z00 = fetchDemElevM(i0);",
    "  float z10 = fetchDemElevM(i0 + ivec2(1, 0));",
    "  float z01 = fetchDemElevM(i0 + ivec2(0, 1));",
    "  float z11 = fetchDemElevM(i0 + ivec2(1, 1));",
    "  return mix(mix(z00, z10, f.x), mix(z01, z11, f.x), f.y);",
    "}",
    "",
    "float sampleObsHorizonRad(float azRad) {",
    "  if (uHasDEM == 0) return -1.5;",
    "  float a = mod(azRad, 2.0 * PI);",
    "  if (a < 0.0) a += 2.0 * PI;",
    "  float fk = (a / (2.0 * PI)) * 720.0;",
    "  int k0 = int(floor(fk)) % 720;",
    "  int k1 = (k0 + 1) % 720;",
    "  float t = fk - floor(fk);",
    "  float h0 = texelFetch(uObsHorizTex, ivec2(k0, 0), 0).r;",
    "  float h1 = texelFetch(uObsHorizTex, ivec2(k1, 0), 0).r;",
    "  return mix(h0, h1, t);",
    "}",
    "",
    "float hash21(vec2 p) {",
    "  p = fract(p * vec2(234.34, 435.345));",
    "  p += dot(p, p + 34.23);",
    "  return fract(p.x * p.y);",
    "}",
    "float noise2(vec2 p) {",
    "  vec2 i = floor(p), f = fract(p);",
    "  vec2 u = f * f * (3.0 - 2.0 * f);",
    "  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),",
    "             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);",
    "}",
    "float fbm(vec2 p) {",
    "  float v = 0.0, a = 0.5;",
    "  for (int k = 0; k < 5; k++) { v += a * noise2(p); p = p * 2.03 + vec2(17.1, 31.7); a *= 0.5; }",
    "  return v;",
    "}",
    "",
    "bool raymarchRealDEM(vec3 viewDir, out float hitDistKm, out vec2 hitGrid, out float hitZM, out uint hitMeta) {",
    "  hitDistKm = 0.0; hitGrid = vec2(0.0); hitZM = 0.0; hitMeta = 0u;",
    "  if (uHasDEM == 0 || viewDir.y > 0.36) return false;",
    "  float cellM = uDemParams0.x;",
    "  float eyeAbsM = uDemParams1.z + uDemParams0.w;",
    "  float rPlanetM = uRadiusKm * 1000.0;",
    "  vec2 obsXY = uDemParams1.xy;",
    "  float horizLen = length(viewDir.xz);",
    "  if (horizLen < 1e-4) {",
    "    if (viewDir.y < 0.0) {",
    "      hitDistKm = max(0.0005, uDemParams0.w * 0.001);",
    "      hitGrid = obsXY; hitZM = uDemParams1.z;",
    "      hitMeta = texelFetch(uMetaTex, ivec2(clamp(obsXY, vec2(0.0), vec2(255.0))), 0).r;",
    "      return true;",
    "    }",
    "    return false;",
    "  }",
    "  vec2 dirGrid = vec2(viewDir.x, -viewDir.z) / (horizLen * cellM);",
    "  float slopeRay = viewDir.y / horizLen;",
    "  float maxDistM = min(135.0 * cellM, 42000.0);",
    "  float prevD = 0.8;",
    "  float prevDiff = 1.0;",
    "",
    "  for (int i = 1; i <= 44; i++) {",
    "    float u = float(i) / 44.0;",
    "    float dM = mix(1.2, maxDistM, u * u);",
    "    vec2 gxy = obsXY + dirGrid * dM;",
    "    if (gxy.x < 0.5 || gxy.x > 254.5 || gxy.y < 0.5 || gxy.y > 254.5) break;",
    "    float taper = min(1.0, (dM / 18.0) * (dM / 18.0));",
    "    float zDem = mix(uDemParams1.z, sampleDemBilinearM(gxy), taper);",
    "    float zTerrain = zDem - (dM * dM) / (2.0 * rPlanetM);",
    "    float zRay = eyeAbsM + slopeRay * dM;",
    "    float diff = zRay - zTerrain;",
    "    if (diff <= 0.0) {",
    "      float a = prevD, b = dM;",
    "      for (int k = 0; k < 5; k++) {",
    "        float m = 0.5 * (a + b);",
    "        vec2 gm = obsXY + dirGrid * m;",
    "        float tp = min(1.0, (m / 18.0) * (m / 18.0));",
    "        float zt = mix(uDemParams1.z, sampleDemBilinearM(gm), tp) - (m * m) / (2.0 * rPlanetM);",
    "        if (eyeAbsM + slopeRay * m <= zt) b = m; else a = m;",
    "      }",
    "      float dHitM = 0.5 * (a + b);",
    "      hitGrid = obsXY + dirGrid * dHitM;",
    "      hitZM = sampleDemBilinearM(hitGrid);",
    "      hitMeta = texelFetch(uMetaTex, ivec2(clamp(floor(hitGrid + 0.5), vec2(0.0), vec2(255.0))), 0).r;",
    "      hitDistKm = (dHitM / horizLen) * 0.001;",
    "      return true;",
    "    }",
    "    prevD = dM;",
    "    prevDiff = diff;",
    "  }",
    "  return false;",
    "}",
    "",
    "// Fracción exacta f_u(q) del disco solar finito recortado por una cresta con oscurecimiento lineal u_c",
    "vec3 clippedDiskFractionRGB(float q) {",
    "  if (q <= -1.0) return vec3(0.0);",
    "  if (q >= 1.0) return vec3(1.0);",
    "  float area = acos(clamp(-q, -1.0, 1.0)) + q * sqrt(max(0.0, 1.0 - q * q));",
    "  float limbT = 0.5 * PI * (0.6666667 + q - (q * q * q) / 3.0);",
    "  return ((vec3(1.0) - uLimbU) * area + uLimbU * limbT) / (PI * (vec3(1.0) - uLimbU / 3.0));",
    "}",
    "",
    "vec3 evalTerrainSolarPenumbraRGB(vec2 hitGrid, float hitZM) {",
    "  float sunEl = asin(clamp(uSunDir.y, -1.0, 1.0));",
    "  float alphaRad = asin(min(1.0, uSinAlpha));",
    "  if (sunEl + alphaRad <= -0.02) return vec3(0.0);",
    "",
    "  float sunAz = mod(atan(uSunDir.x, uSunDir.z), 2.0 * PI);",
    "  if (sunAz < 0.0) sunAz += 2.0 * PI;",
    "  int sec = int(floor((sunAz / (2.0 * PI)) * 24.0 + 0.5)) % 24;",
    "  ivec2 g128 = clamp(ivec2(floor(hitGrid * 0.5)), ivec2(0), ivec2(127));",
    "  uvec2 boundsU = texelFetch(uHorBoundsTex, ivec2(g128.x * 24 + sec, g128.y), 0).rg;",
    "  float hLo = HORIZ_OFF + float(boundsU.x) * HORIZ_STEP;",
    "  float hHi = HORIZ_OFF + float(boundsU.y) * HORIZ_STEP;",
    "",
    "  if (sunEl - alphaRad >= hHi) return vec3(1.0);",
    "  if (sunEl + alphaRad <= hLo) return vec3(0.0);",
    "",
    "  // Refinamiento completo (32 pasos hasta el borde de la tesela 256×256) sobre R16UI",
    "  float cellM = uDemParams0.x;",
    "  float rPlanetM = uRadiusKm * 1000.0;",
    "  vec2 stepDir = vec2(sin(sunAz), -cos(sunAz));",
    "  float hBlock = -0.18;",
    "  for (int s = 1; s <= 32; s++) {",
    "    float sPx = 0.8 * pow(1.205, float(s - 1));",
    "    vec2 pxy = hitGrid + stepDir * sPx;",
    "    if (pxy.x < 0.0 || pxy.x > 255.0 || pxy.y < 0.0 || pxy.y > 255.0) break;",
    "    float dM = sPx * cellM;",
    "    float dz = (sampleDemBilinearM(pxy) - hitZM) - (dM * dM) / (2.0 * rPlanetM);",
    "    hBlock = max(hBlock, atan(dz, dM));",
    "  }",
    "  float q = (sunEl - hBlock) / max(1e-5, alphaRad);",
    "  return clippedDiskFractionRGB(q);",
    "}",
    "",
    "vec3 opticalDepthRay(float h0, float mu) {",
    "  vec2 gHits; vec2 topHits;",
    "  bool hasTop = raySphereKm(uRadiusKm, h0, uTopKm, mu, topHits) && (topHits.y > 0.0);",
    "  float t1 = hasTop ? topHits.y : 1e6;",
    "  if (raySphereKm(uRadiusKm, h0, uBaseKm, mu, gHits) && gHits.x > 1e-5 && gHits.x < t1) return vec3(1e6);",
    "  if (uHasLayers == 0 || !hasTop) return vec3(0.0);",
    "  float t0 = max(0.0, topHits.x);",
    "  float len = max(0.0, t1 - t0);",
    "  if (len <= 0.0) return vec3(0.0);",
    "  vec3 tau = vec3(0.0);",
    "  for (int s = 0; s < 14; s++) {",
    "    float u0 = float(s) / 14.0, u1 = float(s + 1) / 14.0;",
    "    float ta = t0 + len * (0.25 * u0 + 0.75 * u0 * u0);",
    "    float tb = t0 + len * (0.25 * u1 + 0.75 * u1 * u1);",
    "    float h = stableAltKm(0.5 * (ta + tb), uRadiusKm, h0, mu);",
    "    vec3 bE, bR, bM, g1; vec2 g2a;",
    "    sampleProfile(h, bE, bR, bM, g1, g2a);",
    "    tau += bE * (tb - ta);",
    "  }",
    "  return tau;",
    "}",
    "",
    "void evalSaturnRing(vec3 localOffsetKm, vec3 rayDir, out bool hit, out float trans, out vec3 rad) {",
    "  hit = false; trans = 1.0; rad = vec3(0.0);",
    "  if (uHasRings == 0) return;",
    "  vec3 n = vec3(0.0, sin(uRingLatRad), -cos(uRingLatRad));",
    "  vec3 p0 = vec3(localOffsetKm.x, uRadiusKm + localOffsetKm.y, localOffsetKm.z);",
    "  float denom = dot(rayDir, n);",
    "  if (abs(denom) < 1e-6) return;",
    "  float t = -dot(p0, n) / denom;",
    "  if (t <= 0.0) return;",
    "  vec3 hp = p0 + t * rayDir;",
    "  float rNorm = length(hp) / uRadiusKm;",
    "  if (rNorm < 1.235 || rNorm > 2.270) return;",
    "  float tauN = 0.04;",
    "  vec3 alb = vec3(0.40, 0.37, 0.32);",
    "  if (rNorm < 1.525) { tauN = 0.11 + 0.04 * sin(42.0 * rNorm); alb = vec3(0.32, 0.30, 0.27); }",
    "  else if (rNorm < 1.950) { tauN = 1.35 + 0.35 * sin(95.0 * rNorm) + 0.15 * cos(210.0 * rNorm); alb = vec3(0.76, 0.69, 0.52); }",
    "  else if (rNorm >= 2.025) {",
    "    float encke = (abs(rNorm - 2.214) < 0.008) ? 0.05 : 1.0;",
    "    tauN = (0.48 + 0.08 * sin(120.0 * rNorm)) * encke;",
    "    alb = vec3(0.70, 0.64, 0.50);",
    "  }",
    "  hit = true;",
    "  float absMu = abs(denom);",
    "  trans = (absMu < 1e-4) ? 0.0 : exp(-max(0.01, tauN) / absMu);",
    "  // Sombra esferoidal oblata de Saturno (f ≈ 0.098) proyectada sobre el arco de anillos",
    "  vec3 hpObl = vec3(hp.x, hp.y / 0.902, hp.z);",
    "  vec3 sObl = normalize(vec3(uSunDir.x, uSunDir.y / 0.902, uSunDir.z));",
    "  float bSun = dot(hpObl, sObl);",
    "  float cSun = dot(hpObl, hpObl) - uRadiusKm * uRadiusKm;",
    "  float discSh = bSun * bSun - cSun;",
    "  float shadowPen = (bSun < 0.0 && discSh > 0.0) ? smoothstep(0.0, uRadiusKm * uRadiusKm * 0.006, -discSh) : 1.0;",
    "  float sunDotN = dot(uSunDir, n);",
    "  float sunMu = abs(sunDotN);",
    "  if (sunMu <= 0.0) { rad = vec3(0.0); return; }",
    "  bool sameSide = (denom * sunDotN) < 0.0;",
    "  float sheet = sameSide ? (sunMu * (1.0 - trans) / PI) : (sunMu * (1.0 - trans) * max(0.18, trans) / PI);",
    "  rad = uBandIrr * alb * sheet * shadowPen;",
    "}",
    "",
    "float ocularPSF(float psi) {",
    "  float s1 = 0.0022, s2 = 0.055;",
    "  float z1 = (2.0 * PI * s1 * s1) / (1.0 + s1 * s1);",
    "  float z2 = (2.0 * PI * s2 * s2) / (1.0 + s2 * s2);",
    "  return 0.72 * exp(-psi / s1) / z1 + 0.28 * exp(-psi / s2) / z2;",
    "}",
    "",
    "vec3 starfieldRadiance(vec3 dir, float psiSun) {",
    "  if (psiSun < 0.02) return vec3(0.0);",
    "  vec2 sph = vec2(atan(dir.x, dir.z), asin(clamp(dir.y, -1.0, 1.0)));",
    "  // Banda suave de la Vía Láctea + luz zodiacal cerca del plano eclíptico",
    "  float galPlane = sin(sph.y) * 0.48 + cos(sph.y) * cos(sph.x - 1.15) * 0.88;",
    "  float mw = exp(-galPlane * galPlane * 14.0) * (0.55 + 0.45 * fbm(sph * 6.5));",
    "  vec3 milky = vec3(0.028, 0.032, 0.044) * mw;",
    "  vec2 cell = floor(sph * 260.0);",
    "  vec2 f = fract(sph * 260.0) - 0.5;",
    "  float h = hash21(cell);",
    "  if (h < 0.985) return milky;",
    "  vec2 jitter = vec2(hash21(cell + 7.1), hash21(cell + 13.7)) - 0.5;",
    "  float d = length(f - 0.55 * jitter);",
    "  float mag = pow((h - 0.985) / 0.015, 3.0);",
    "  vec3 tint = mix(vec3(1.0, 0.82, 0.65), vec3(0.74, 0.86, 1.0), hash21(cell + 3.3));",
    "  return milky + tint * exp(-d * d * 95.0) * mag * 0.24;",
    "}",
    "",
    "float horizonRidgeElev(int code, float az) {",
    "  if (uHasDEM == 1) return sampleObsHorizonRad(az);",
    "  if ((uObsAltKm - uBaseKm) > 0.5) return -1.5;",
    "  if (code == 2 || code == 3 || code == 6 || code == 8 || code == 10 || code == 11) return -1.5;",
    "  float n1 = fbm(vec2(az * 3.2 + float(code) * 4.7, 1.3));",
    "  float n2 = fbm(vec2(az * 11.0 - float(code) * 2.1, 5.9));",
    "  if (code == 0) {",
    "    float notch = 1.0 - 0.85 * exp(-(az * az) / 0.045);",
    "    float rim = pow(max(0.0, sin(az * 2.2 - 0.9)), 3.0) * 0.032;",
    "    return notch * (0.004 + 0.022 * n1 + 0.006 * n2 + rim);",
    "  }",
    "  if (code == 12) return 0.010 + 0.044 * pow(n1, 1.6) + 0.010 * n2;",
    "  if (code == 5)  return 0.005 + 0.022 * n1 + 0.006 * n2;",
    "  if (code == 9)  return 0.004 + 0.014 * sin(az * 6.0 + n1 * 2.5) * 0.5 + 0.010 * n1;",
    "  if (code == 7)  return 0.002 + 0.008 * abs(sin(az * 14.0 + n1 * 4.0));",
    "  return 0.004 + 0.015 * n1 + 0.004 * n2;",
    "}",
    "",
    "vec3 srgbDecodeVec(vec3 s) {",
    "  bvec3 lo = lessThanEqual(s, vec3(0.04045));",
    "  return mix(pow((s + vec3(0.055)) / 1.055, vec3(2.4)), s / 12.92, lo);",
    "}",
    "",
    "vec3 shadeRealDEMSurface(vec3 viewDir, float hitDistKm, vec2 hitGrid, float hitZM, uint hitMeta, vec3 Tview, vec3 L1, vec3 Lms) {",
    "  float cellM = uDemParams0.x;",
    "  float zx1 = sampleDemBilinearM(hitGrid + vec2(1.0, 0.0));",
    "  float zx0 = sampleDemBilinearM(hitGrid - vec2(1.0, 0.0));",
    "  float zy1 = sampleDemBilinearM(hitGrid + vec2(0.0, 1.0));",
    "  float zy0 = sampleDemBilinearM(hitGrid - vec2(0.0, 1.0));",
    "  // En mundo: +X = +grid.x (Este), +Z = -grid.y (Norte) => dz/dZ_world = -(zy1 - zy0)/(2 cellM)",
    "  vec3 gradXZ = vec3((zx1 - zx0) / (2.0 * cellM), 0.0, -(zy1 - zy0) / (2.0 * cellM));",
    "",
    "  float dMeters = hitDistKm * 1000.0;",
    "  vec2 worldPosM = (hitGrid - uDemParams1.xy) * vec2(cellM, -cellM);",
    "  float microFade = exp(-dMeters / 120.0);",
    "  float m0 = fbm(worldPosM * 0.55);",
    "  float mx = fbm(worldPosM * 0.55 + vec2(0.08, 0.0));",
    "  float mz = fbm(worldPosM * 0.55 + vec2(0.0, 0.08));",
    "  bool isWater = ((hitMeta & 4u) != 0u);",
    "  vec3 norm = normalize(vec3(-gradXZ.x + (m0 - mx) * 1.3 * microFade, 1.0, -gradXZ.z + (m0 - mz) * 1.3 * microFade));",
    "  if (isWater) {",
    "    float w0 = fbm(worldPosM * 0.28), wx = fbm(worldPosM * 0.28 + vec2(0.15, 0.0)), wz = fbm(worldPosM * 0.28 + vec2(0.0, 0.15));",
    "    norm = normalize(vec3((w0 - wx) * 0.22, 1.0, (w0 - wz) * 0.22));",
    "  }",
    "",
    "  vec3 alb = uGroundAlbedo * (0.88 + 0.24 * m0);",
    "  if (uHasAlbedoTex == 1) {",
    "    vec3 texSrgb = texture(uAlbedoTex, (hitGrid + 0.5) / 256.0).rgb;",
    "    alb = srgbDecodeVec(texSrgb) * (0.90 + 0.20 * m0);",
    "  }",
    "",
    "  float rough = float(hitMeta >> 3u) / 31.0;",
    "  int brdfId = int(uDemParams1.w + 0.5);",
    "  vec3 penumbraRGB = isWater ? vec3(step(0.0, uSunDir.y)) : evalTerrainSolarPenumbraRGB(hitGrid, hitZM);",
    "  float ndotl = max(0.0, dot(norm, uSunDir));",
    "  float ndotv = max(1e-3, dot(norm, -viewDir));",
    "  float sunMu0 = max(2e-3, uSunDir.y);",
    "  vec3 directIrr = (uSunDir.y > -0.02) ? (uObsDirectIrr * penumbraRGB * (ndotl / sunMu0)) : vec3(0.0);",
    "  float skyView = clamp(0.5 + 0.5 * norm.y, 0.15, 1.0);",
    "  vec3 diffIrr = uObsDiffuseIrr * skyView;",
    "",
    "  vec3 surfRad;",
    "  if (isWater && brdfId == 4) {",
    "    // Océano Pacífico Cox–Munk (reflexión de cielo + sun glint solar integrado)",
    "    vec3 reflDir = reflect(viewDir, norm);",
    "    float fresnel = 0.02 + 0.98 * pow(1.0 - ndotv, 5.0);",
    "    vec3 halfV = normalize(uSunDir - viewDir);",
    "    float nh = max(1e-4, dot(norm, halfV));",
    "    float sigma2 = 0.018;",
    "    float tan2 = (1.0 - nh * nh) / (nh * nh);",
    "    float beck = exp(-tan2 / sigma2) / (PI * sigma2 * nh * nh * nh * nh);",
    "    vec3 glint = uObsDirectIrr * penumbraRGB * fresnel * min(18.0, beck / (4.0 * max(0.06, ndotv)));",
    "    vec3 skyRefl = (uObsDiffuseIrr / PI) * vec3(0.75, 0.92, 1.15) * fresnel;",
    "    vec3 waterBody = alb * (directIrr + diffIrr) / PI * (1.0 - fresnel);",
    "    surfRad = waterBody + skyRefl + glint;",
    "  } else if (brdfId == 1) {",
    "    // Regolito de Hapke con pico de retrodispersión de oposición (Mercurio y Marte)",
    "    float cosPhase = clamp(dot(-viewDir, uSunDir), -1.0, 1.0);",
    "    float phaseG = acos(cosPhase);",
    "    float oppSurge = 1.0 + 0.62 / (1.0 + tan(0.5 * phaseG) / 0.085);",
    "    float lommel = 2.0 / max(0.22, ndotl + ndotv);",
    "    surfRad = (alb / PI) * (directIrr * oppSurge * min(1.85, 0.55 * lommel) + diffIrr);",
    "  } else if (brdfId == 3) {",
    "    // Hielo dieléctrico Fresnel + dispersión subsuperficial envolvente (Plutón y Europa)",
    "    vec3 halfV = normalize(uSunDir - viewDir);",
    "    float spec = pow(max(0.0, dot(norm, halfV)), mix(90.0, 12.0, rough)) * 0.14;",
    "    float wrap = max(0.0, (dot(norm, uSunDir) + 0.35) / 1.35);",
    "    vec3 sssTint = alb * vec3(0.78, 0.92, 1.08) * wrap * 0.22;",
    "    surfRad = (alb / PI) * (directIrr + diffIrr) + uObsDirectIrr * penumbraRGB * (spec + sssTint) / PI;",
    "  } else {",
    "    // Oren–Nayar rugoso (basalto de Venus y lecho de Huygens en Titán)",
    "    float sig2 = rough * rough;",
    "    float Aon = 1.0 - 0.5 * sig2 / (sig2 + 0.33);",
    "    float Bon = 0.45 * sig2 / (sig2 + 0.09);",
    "    float sA = sqrt(max(0.0, 1.0 - ndotl * ndotl)), sB = sqrt(max(0.0, 1.0 - ndotv * ndotv));",
    "    float maxTan = (ndotl < ndotv) ? (sA / max(1e-3, ndotl)) : (sB / max(1e-3, ndotv));",
    "    float minSin = min(sA, sB);",
    "    float onFac = Aon + Bon * max(0.0, dot(normalize(-viewDir - norm * ndotv), normalize(uSunDir - norm * ndotl))) * minSin * min(2.5, maxTan);",
    "    surfRad = (alb / PI) * (directIrr * onFac + diffIrr);",
    "  }",
    "",
    "  // Capa científica ¿Qué está medido? (0=observado, 1=derivado, 2=sintetizado, 3=sin datos)",
    "  if (uShowProvenance == 1) {",
    "    uint pClass = hitMeta & 3u;",
    "    vec3 pCol = (pClass == 0u) ? vec3(0.12, 0.85, 0.48)",
    "              : (pClass == 1u) ? vec3(0.18, 0.72, 0.96)",
    "              : (pClass == 2u) ? vec3(0.98, 0.68, 0.12) : vec3(0.88, 0.25, 0.75);",
    "    float contour = smoothstep(0.92, 1.0, abs(sin(hitZM * (PI / 25.0))));",
    "    float gridLn = max(smoothstep(0.96, 1.0, abs(sin(hitGrid.x * PI * 0.25))), smoothstep(0.96, 1.0, abs(sin(hitGrid.y * PI * 0.25))));",
    "    float lum = max(0.05, dot(surfRad, vec3(0.22, 0.70, 0.08)));",
    "    surfRad = mix(surfRad, pCol * lum * (1.35 + 1.1 * max(contour, 0.6 * gridLn)), 0.52);",
    "  }",
    "",
    "  // Perspectiva aérea de trayecto finito (0 -> hitDistKm): diferencia exacta de radiancia estratificada",
    "  vec3 LmsSeg;",
    "  if (uUseADL2 == 1) {",
    "    float hp0 = max(0.0, uObsAltKm - uBaseKm);",
    "    float rb = uRadiusKm + uBaseKm;",
    "    float muG0 = -sqrt(hp0 * (2.0 * rb + hp0)) / (rb + hp0);",
    "    float muSky = max(muG0 + 0.002, viewDir.y);",
    "    float dPhiS = atan(viewDir.x, viewDir.z) - atan(uSunDir.x, uSunDir.z);",
    "    float hHitKm = clamp(uObsAltKm + max(0.0, (hitZM - uDemParams1.z) * 0.001), uBaseKm, uAdlTopKm);",
    "    vec3 LmsObs = sampleADL2MsRGB(uObsAltKm, muSky, uSunDir.y, dPhiS);",
    "    vec3 LmsHit = sampleADL2MsRGB(hHitKm, muSky, uSunDir.y, dPhiS);",
    "    LmsSeg = max(vec3(0.0), LmsObs - Tview * LmsHit);",
    "  } else {",
    "    LmsSeg = Lms * (vec3(1.0) - Tview);",
    "  }",
    "  return L1 + LmsSeg + Tview * surfRad;",
    "}",
    "",
    "vec3 shadeProceduralSurface(vec3 viewDir, vec3 Tview, vec3 L1, vec3 Lms) {",
    "  bool nearSurf = (uObsAltKm - uBaseKm) < 0.5;",
    "  vec2 uv = (viewDir.xz / max(0.018, -viewDir.y + 0.022)) * 1.6;",
    "  float hCenter = fbm(uv);",
    "  float hx = fbm(uv + vec2(0.04, 0.0)), hz = fbm(uv + vec2(0.0, 0.04));",
    "  float bumpScale = (uTerrainCode == 6 || uTerrainCode == 8 || uTerrainCode == 10 || uTerrainCode == 11) ? 0.16 : 0.62;",
    "  vec3 norm = normalize(vec3((hCenter - hx) * bumpScale, 0.14, (hCenter - hz) * bumpScale));",
    "  vec3 alb = uGroundAlbedo * (0.84 + 0.32 * hCenter);",
    "  if (uTerrainCode == 6 || uTerrainCode == 8 || uTerrainCode == 2 || uTerrainCode == 3) {",
    "    float band = 0.5 + 0.5 * sin(uv.y * 1.4 + 2.2 * fbm(uv * 0.5));",
    "    alb = uGroundAlbedo * mix(vec3(0.84, 0.74, 0.64), vec3(1.12, 1.08, 1.02), band);",
    "  }",
    "  vec3 totalIrr;",
    "  if (nearSurf) {",
    "    float ndotl = max(0.0, dot(norm, uSunDir));",
    "    float sunMu0 = max(1e-3, uSunDir.y);",
    "    vec3 directTerm = (uSunDir.y > 0.0) ? (uObsDirectIrr * (ndotl / sunMu0)) : vec3(0.0);",
    "    totalIrr = directTerm + uObsDiffuseIrr * (0.5 + 0.5 * norm.y);",
    "  } else {",
    "    totalIrr = uBaseTotalIrr;",
    "  }",
    "  vec3 msContrib = nearSurf ? (Lms * (vec3(1.0) - Tview)) : Lms;",
    "  return L1 + msContrib + Tview * ((alb * totalIrr) / PI);",
    "}",
    "",
    "vec3 integrateSunClippedDir(vec2 p0, vec2 p1, mat3 camToWorld, vec3 targetSunDir, bool checkOcc, bool useRefr) {",
    "  vec3 boxSunDir = useRefr ? apparentSunDir(targetSunDir) : targetSunDir;",
    "  vec3 sCam = normalize(transpose(camToWorld) * boxSunDir);",
    "  if (sCam.z <= 0.05) return vec3(0.0);",
    "  vec2 sTan = sCam.xy / sCam.z;",
    "  float sec2 = 1.0 + dot(sTan, sTan);",
    "  float xBox = min(0.95, uSinAlpha * (useRefr && uRefractParams.x > 0.0 ? 1.08 : 1.0));",
    "  float x = uSinAlpha, x2 = x * x, xBox2 = xBox * xBox;",
    "  float Av = (sCam.z * sCam.z + sCam.x * sCam.x) - xBox2;",
    "  if (Av <= 1e-7) return vec3(0.0);",
    "  float b1 = -sCam.x * sCam.y, b0 = -xBox2 * sTan.y;",
    "  float c2 = (sCam.z * sCam.z + sCam.y * sCam.y) - xBox2;",
    "  float c1 = -2.0 * xBox2 * sTan.x, c0 = -xBox2 * sec2;",
    "  float q2 = b1 * b1 - Av * c2;",
    "  float q1 = b1 * b0 - 0.5 * Av * c1;",
    "  float q0 = b0 * b0 - Av * c0;",
    "  if (q2 >= -1e-12) return vec3(0.0);",
    "  float qDisc = q1 * q1 - q2 * q0;",
    "  if (qDisc <= 0.0) return vec3(0.0);",
    "  float sqD = sqrt(qDisc);",
    "  float rA = (-q1 - sqD) / q2, rB = (-q1 + sqD) / q2;",
    "  float au = max(p0.x, sTan.x + min(rA, rB));",
    "  float bu = min(p1.x, sTan.x + max(rA, rB));",
    "  if (au >= bu) return vec3(0.0);",
    "  vec2 pm = 0.5 * (p0 + p1);",
    "  float r2p = 1.0 + dot(pm, pm);",
    "  float omegaPix = ((p1.x - p0.x) * (p1.y - p0.y)) / (r2p * sqrt(r2p));",
    "  if (omegaPix <= 0.0) return vec3(0.0);",
    "  float duSpan = bu - au;",
    "  vec3 acc = vec3(0.0);",
    "  float critRad = uRefractParams.y * (PI / 180.0);",
    "  for (int i = 0; i < 6; i++) {",
    "    float u = au + duSpan * GL6_X[i];",
    "    float du = u - sTan.x;",
    "    float Bv = b1 * du + b0;",
    "    float Cv = c2 * du * du + c1 * du + c0;",
    "    float disc = Bv * Bv - Av * Cv;",
    "    if (disc <= 0.0) continue;",
    "    float sDisc = sqrt(disc);",
    "    float dvLo = (-Bv - sDisc) / Av, dvHi = (-Bv + sDisc) / Av;",
    "    float av = max(p0.y, sTan.y + min(dvLo, dvHi));",
    "    float bv = min(p1.y, sTan.y + max(dvLo, dvHi));",
    "    if (av >= bv) continue;",
    "    float dvSpan = bv - av;",
    "    float wu = GL6_W[i] * duSpan * dvSpan;",
    "    for (int j = 0; j < 6; j++) {",
    "      float v = av + dvSpan * GL6_X[j];",
    "      float dv = v - sTan.y;",
    "      float r2 = 1.0 + u * u + v * v;",
    "      vec3 dirW = camToWorld * (vec3(u, v, 1.0) * inversesqrt(r2));",
    "      float elSub = asin(clamp(dirW.y, -1.0, 1.0));",
    "      float azSub = atan(dirW.x, dirW.z);",
    "      float occLim = (uHasDEM == 1) ? max(sampleObsHorizonRad(azSub), critRad) : max(horizonRidgeElev(uTerrainCode, azSub), critRad);",
    "      if (checkOcc && elSub <= occLim) continue;",
    "      float sinPsi2;",
    "      if (useRefr && uRefractParams.x > 0.0) {",
    "        vec3 dirTrue = applyInvRefraction(dirW);",
    "        vec3 crW = cross(dirTrue, targetSunDir);",
    "        sinPsi2 = dot(crW, crW);",
    "        if (dot(dirTrue, targetSunDir) <= 0.0 || sinPsi2 >= x2) continue;",
    "      } else {",
    "        vec3 cr = vec3(dv * sCam.z, -du * sCam.z, du * sCam.y - dv * sCam.x);",
    "        sinPsi2 = dot(cr, cr) / r2;",
    "        if (sinPsi2 >= x2) continue;",
    "      }",
    "      float mu = sqrt(max(0.0, 1.0 - min(1.0, sinPsi2 / x2)));",
    "      float jac = 1.0 / (r2 * sqrt(r2));",
    "      float w = wu * GL6_W[j] * jac * sqrt(max(0.0, 1.0 - sinPsi2));",
    "      acc += w * uCentralRad * (vec3(1.0) - uLimbU * (1.0 - mu));",
    "    }",
    "  }",
    "  return acc / omegaPix;",
    "}",
    "",
    "vec3 renderScene(vec3 viewDir, vec2 p0, vec2 p1, mat3 camToWorld) {",
    "  float h0 = uObsAltKm;",
    "  float muV = viewDir.y;",
    "  float az = atan(viewDir.x, viewDir.z);",
    "  float elev = asin(clamp(muV, -1.0, 1.0));",
    "  float superCritRad = uRefractParams.y * (PI / 180.0);",
    "",
    "  float demDistKm = 0.0; vec2 demGrid = vec2(0.0); float demZM = 0.0; uint demMeta = 0u;",
    "  // En Venus 0 km (92 bar), rayos bajo el ángulo crítico de superrefracción (1,68°) se curvan de vuelta al basalto",
    "  vec3 demRayDir = viewDir;",
    "  if (superCritRad > 0.0 && elev < superCritRad) {",
    "    float elBent = elev - superCritRad;",
    "    float hz = max(1e-5, length(viewDir.xz));",
    "    demRayDir = vec3(viewDir.x * (cos(elBent) / hz), sin(elBent), viewDir.z * (cos(elBent) / hz));",
    "  }",
    "  bool hitDEM = raymarchRealDEM(demRayDir, demDistKm, demGrid, demZM, demMeta);",
    "  bool hitRidge = (uHasDEM == 0) && (elev <= max(horizonRidgeElev(uTerrainCode, az), superCritRad));",
    "",
    "  vec2 topHits;",
    "  bool hasTop = raySphereKm(uRadiusKm, h0, uTopKm, muV, topHits) && (topHits.y > 0.0);",
    "  float tStart = hasTop ? max(0.0, topHits.x) : 0.0;",
    "  float tEnd = hasTop ? topHits.y : 0.0;",
    "  bool hitGround = hitDEM || hitRidge;",
    "  if (hitDEM) {",
    "    tEnd = min(tEnd, demDistKm);",
    "  } else {",
    "    vec2 gHits;",
    "    if (raySphereKm(uRadiusKm, h0, uBaseKm, demRayDir.y, gHits) && gHits.x > 1e-5 && gHits.x < tEnd) {",
    "      tEnd = gHits.x;",
    "      hitGround = true;",
    "    } else if (hitRidge) {",
    "      tEnd = min(tEnd, 14.0);",
    "    }",
    "  }",
    "",
    "  vec3 appSun = apparentSunDir(uSunDir);",
    "  float cosGamma = clamp(dot(viewDir, appSun), -1.0, 1.0);",
    "  float psi = angularSep(viewDir, appSun);",
    "  vec3 L1 = vec3(0.0);",
    "  vec3 Tview = vec3(1.0);",
    "",
    "  if (uHasLayers == 1 && tEnd > tStart) {",
    "    int NSTEPS = (abs(muV) < 0.16 && !hitDEM) ? 28 : 20;",
    "    float totalLen = tEnd - tStart;",
    "    float pR = phaseRayleigh(cosGamma);",
    "    if (uUseADL2 == 1) {",
    "      float tView8[8] = float[8](1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0);",
    "      float l18[8] = float[8](0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);",
    "      vec3 d1; vec3 d2; vec3 d3; vec3 d4; vec2 g2a0;",
    "      sampleProfile(h0, d1, d2, d3, d4, g2a0);",
    "      float g2 = g2a0.x, alp = g2a0.y;",
    "      for (int i = 0; i < 28; i++) {",
    "        if (i >= NSTEPS) break;",
    "        float s0 = float(i) / float(NSTEPS), s1 = float(i + 1) / float(NSTEPS);",
    "        float t0 = tStart + totalLen * (0.35 * s0 + 0.65 * s0 * s0);",
    "        float t1 = tStart + totalLen * (0.35 * s1 + 0.65 * s1 * s1);",
    "        float dt = t1 - t0, tm = 0.5 * (t0 + t1);",
    "        float hm = stableAltKm(tm, uRadiusKm, h0, muV);",
    "        float uP = sqrt(clamp((hm - uBaseKm) / max(1e-3, uAdlTopKm - uBaseKm), 0.0, 1.0)) * 35.0;",
    "        int k0 = clamp(int(floor(uP)), 0, 34);",
    "        float fP = uP - float(k0);",
    "        vec3 posP = vec3(tm * viewDir.x, uRadiusKm + h0 + tm * viewDir.y, tm * viewDir.z);",
    "        float muSunLoc = dot(posP, uSunDir) / length(posP);",
    "        vec4 tsLo, tsHi;",
    "        sampleADL2SunTrans8(hm, muSunLoc, tsLo, tsHi);",
    "        bool rHit; float rTrans = 1.0; vec3 rRad;",
    "        if (uHasRings == 1) evalSaturnRing(vec3(posP.x, posP.y - uRadiusKm, posP.z), uSunDir, rHit, rTrans, rRad);",
    "        float ts8[8] = float[8](tsLo.x, tsLo.y, tsLo.z, tsLo.w, tsHi.x, tsHi.y, tsHi.z, tsHi.w);",
    "        for (int b = 0; b < 8; b++) {",
    "          vec4 op = mix(texelFetch(uAdlOptics8Tex, ivec2(k0, b), 0), texelFetch(uAdlOptics8Tex, ivec2(k0 + 1, b), 0), fP);",
    "          float bExtB = op.x, bSrB = op.y, bSmB = op.z, g1B = op.w;",
    "          float dTau = bExtB * dt;",
    "          float segT = exp(-dTau);",
    "          float pMB = alp * phaseHG(cosGamma, g1B) + (1.0 - alp) * phaseHG(cosGamma, g2);",
    "          float integ = (dTau < 1e-4) ? (dt * (1.0 - 0.5 * dTau)) : ((1.0 - segT) / max(bExtB, 1e-8));",
    "          l18[b] += tView8[b] * (bSrB * pR + bSmB * pMB) * (ts8[b] * rTrans) * integ;",
    "          tView8[b] *= segT;",
    "        }",
    "      }",
    "      L1 = project8BandsToRGB(l18, 1.0 / max(1e-4, uRAU * uRAU));",
    "      Tview = clamp(project8BandsToRGB(tView8, 1.0 / 1361.0), 0.0, 1.0);",
    "    } else {",
    "      for (int i = 0; i < 28; i++) {",
    "        if (i >= NSTEPS) break;",
    "        float s0 = float(i) / float(NSTEPS), s1 = float(i + 1) / float(NSTEPS);",
    "        float t0 = tStart + totalLen * (0.35 * s0 + 0.65 * s0 * s0);",
    "        float t1 = tStart + totalLen * (0.35 * s1 + 0.65 * s1 * s1);",
    "        float dt = t1 - t0, tm = 0.5 * (t0 + t1);",
    "        float hm = stableAltKm(tm, uRadiusKm, h0, muV);",
    "        vec3 bExt, bScaR, bScaM, g1; vec2 g2a;",
    "        sampleProfile(hm, bExt, bScaR, bScaM, g1, g2a);",
    "        vec3 posP = vec3(tm * viewDir.x, uRadiusKm + h0 + tm * viewDir.y, tm * viewDir.z);",
    "        float muSunLoc = dot(posP, uSunDir) / length(posP);",
    "        vec3 tauSun = opticalDepthRay(hm, muSunLoc);",
    "        bool rHit; float rTrans = 1.0; vec3 rRad;",
    "        if (uHasRings == 1) evalSaturnRing(vec3(posP.x, posP.y - uRadiusKm, posP.z), uSunDir, rHit, rTrans, rRad);",
    "        vec3 dTauSeg = bExt * dt;",
    "        vec3 segT = exp(-dTauSeg);",
    "        float g2 = g2a.x, alp = g2a.y;",
    "        vec3 pM = vec3(",
    "          alp * phaseHG(cosGamma, g1.r) + (1.0 - alp) * phaseHG(cosGamma, g2),",
    "          alp * phaseHG(cosGamma, g1.g) + (1.0 - alp) * phaseHG(cosGamma, g2),",
    "          alp * phaseHG(cosGamma, g1.b) + (1.0 - alp) * phaseHG(cosGamma, g2)",
    "        );",
    "        vec3 attSun = step(tauSun, vec3(80.0)) * exp(-min(tauSun, vec3(80.0))) * rTrans;",
    "        vec3 jSca = (bScaR * pR + bScaM * pM) * uBandIrr * attSun;",
    "        vec3 integ = mix((vec3(1.0) - segT) / max(bExt, vec3(1e-8)), vec3(dt) * (vec3(1.0) - 0.5 * dTauSeg), lessThan(dTauSeg, vec3(1e-4)));",
    "        L1 += Tview * jSca * integ;",
    "        Tview *= segT;",
    "      }",
    "    }",
    "  }",
    "",
    "  float dPhi = az - atan(uSunDir.x, uSunDir.z);",
    "  vec3 Lms = (uUseADL2 == 1) ? sampleADL2MsRGB(h0, muV, uSunDir.y, dPhi) : interpMu6Fallback(muV < 0.0, abs(muV));",
    "  vec3 LdirDisk = integrateSunClippedDir(p0, p1, camToWorld, uSunDir, true, true);",
    "",
    "  if (hitGround && dot(LdirDisk, vec3(1.0)) <= 0.0) {",
    "    return hitDEM ? shadeRealDEMSurface(viewDir, demDistKm, demGrid, demZM, demMeta, Tview, L1, Lms)",
    "                  : shadeProceduralSurface(viewDir, Tview, L1, Lms);",
    "  }",
    "",
    "  vec3 Ltot = hitGround",
    "    ? (hitDEM ? shadeRealDEMSurface(viewDir, demDistKm, demGrid, demZM, demMeta, Tview, L1, Lms) : shadeProceduralSurface(viewDir, Tview, L1, Lms))",
    "    : (L1 + Lms);",
    "",
    "  if (!hitGround && uHasStars == 1) Ltot += Tview * starfieldRadiance(viewDir, psi);",
    "",
    "  float ringViewT = 1.0;",
    "  if (!hitGround && uHasRings == 1) {",
    "    bool rh; float rt; vec3 rr;",
    "    evalSaturnRing(vec3(0.0, h0, 0.0), viewDir, rh, rt, rr);",
    "    if (rh) { ringViewT = rt; Ltot += Tview * rr; }",
    "  }",
    "",
    "  float alphaRad = asin(min(1.0, uSinAlpha));",
    "  float sunAz0 = atan(uSunDir.x, uSunDir.z);",
    "  float sunRidge = (uHasDEM == 1) ? max(sampleObsHorizonRad(sunAz0), superCritRad) : max(horizonRidgeElev(uTerrainCode, sunAz0), superCritRad);",
    "  float appSunCenterEl = asin(clamp(appSun.y, -1.0, 1.0));",
    "  float sunVisFrac = clamp(0.5 + (appSunCenterEl - sunRidge) / max(1e-5, 2.0 * alphaRad), 0.0, 1.0);",
    "  float effSunMu = (sunVisFrac > 0.0) ? sin(max(asin(clamp(uSunDir.y, -1.0, 1.0)), max(0.0005, sunRidge - refractOffsetRad(sunRidge) + 0.25 * alphaRad))) : uSunDir.y;",
    "",
    "  bool rSunHit; float rSunT = 1.0; vec3 rSunRad;",
    "  if (uHasRings == 1) evalSaturnRing(vec3(0.0, h0, 0.0), uSunDir, rSunHit, rSunT, rSunRad);",
    "  vec3 tSunBase;",
    "  if (uUseADL2 == 1) {",
    "    tSunBase = sampleADL2SunTransRGB(h0, effSunMu);",
    "  } else {",
    "    vec3 tauSunDir = opticalDepthRay(h0, effSunMu);",
    "    tSunBase = step(tauSunDir, vec3(80.0)) * exp(-min(tauSunDir, vec3(80.0)));",
    "  }",
    "  vec3 tSunHalo = tSunBase * rSunT * sunVisFrac;",
    "",
    "  if (!hitGround && uHasCorona == 1 && psi > alphaRad && psi < alphaRad * 18.0 && sunVisFrac > 0.05) {",
    "    float rho = psi / alphaRad;",
    "    float streamer = 1.0 + 0.38 * cos(2.0 * atan(viewDir.x - appSun.x, viewDir.y - appSun.y));",
    "    float kCor = 2.2e-6 * pow(rho, -2.35) * streamer * uCentralRad.g * sunVisFrac;",
    "    // Luz zodiacal / corona F intensa en el Sistema Solar interior (< 1 au)",
    "    float fCor = (1.0 / max(0.08, uRAU * uRAU)) * 3.5e-7 * pow(rho, -1.65) * uCentralRad.g * sunVisFrac;",
    "    Ltot += Tview * (vec3(1.03, 1.00, 0.95) * kCor + vec3(1.05, 0.96, 0.84) * fCor);",
    "  }",
    "",
    "  float psf = hitGround ? 0.0 : ocularPSF(psi);",
    "  Ltot += (1.0 - OCULAR_ETA) * LdirDisk * ringViewT * tSunBase",
    "        + OCULAR_ETA * uBandIrr * tSunHalo * psf;",
    "  return Ltot;",
    "}",
    "",
    "// Modo Panorama 360° Cycles Dual-WebP HDR + disco solar analítico sub-píxel exacto",
    "vec3 renderPanorama360(vec3 viewDir, vec2 p0, vec2 p1, mat3 camToWorld) {",
  // Convención equirectangular verificada en Blender 4.2.7 Cycles (cámara rotada (90°, 0, 0) mirando a +Y = Norte):
    "  // u = 0.5 + atan(viewDir.x, viewDir.z) / (2π), v = 0.5 - asin(viewDir.y) / π",
    "  float az = atan(viewDir.x, viewDir.z);",
    "  float el = asin(clamp(viewDir.y, -1.0, 1.0));",
    "  float uEq = fract(0.5 + az / (2.0 * PI));",
    "  float vEq = clamp(0.5 - el / PI, 0.0, 1.0);",
    "  vec3 baseSrgb = texture(uPanoBaseTex, vec2(uEq, vEq)).rgb;",
    "  vec3 gainNorm = texture(uPanoGainTex, vec2(uEq, vEq)).rgb;",
    "  vec3 baseLin = srgbDecodeVec(baseSrgb);",
    "  float eps = uPanoGainParams.z;",
    "  vec3 gLog2 = mix(vec3(uPanoGainParams.x), vec3(uPanoGainParams.y), gainNorm);",
    "  vec3 hdrExp = max(vec3(0.0), (baseLin + vec3(eps)) * exp2(gLog2) - vec3(eps));",
    "",
    "  // Recomponer disco solar analítico conservando flujo, ocultación por horizonte y anillos de Saturno (rSunT)",
    "  vec3 Ldisk = integrateSunClippedDir(p0, p1, camToWorld, uPanoSunDir, true, false);",
    "  vec3 tSun;",
    "  if (uUseADL2 == 1) {",
    "    tSun = sampleADL2SunTransRGB(uObsAltKm, max(0.002, uPanoSunDir.y));",
    "  } else {",
    "    vec3 tauSun = opticalDepthRay(uObsAltKm, max(0.002, uPanoSunDir.y));",
    "    tSun = step(tauSun, vec3(80.0)) * exp(-min(tauSun, vec3(80.0)));",
    "  }",
    "  float rPanoT = 1.0;",
    "  if (uHasRings == 1) {",
    "    bool rhP; float rtP; vec3 rrP;",
    "    evalSaturnRing(vec3(0.0, uObsAltKm, 0.0), viewDir, rhP, rtP, rrP);",
    "    if (rhP) rPanoT = rtP;",
    "  }",
    "  vec3 diskExp = Ldisk * tSun * rPanoT * 0.0028 * exp2(uPanoGainParams.w);",
    "  return (hdrExp + diskExp) * exp2(uExposureEV);",
    "}",
    "",
    "vec3 agxCurveVec(vec3 xIn) {",
    "  const mat3 INSET = mat3(",
    "    0.84247906, 0.04232824, 0.04237565,",
    "    0.07843360, 0.87846864, 0.07843360,",
    "    0.07922375, 0.07916613, 0.87914297",
    "  );",
    "  const mat3 OUTSET = mat3(",
    "     1.1968790, -0.05289685, -0.05297163,",
    "    -0.09802088, 1.1519031,  -0.09804345,",
    "    -0.09902974,-0.09896118,  1.1510737",
    "  );",
    "  vec3 v = INSET * max(vec3(1e-10), xIn);",
    "  vec3 ev = clamp((log2(v) + 12.47393) / 16.5, 0.0, 1.0);",
    "  vec3 x2 = ev * ev, x4 = x2 * x2;",
    "  vec3 s = clamp(15.5*x4*x2 - 40.14*x4*ev + 31.96*x4 - 6.868*x2*ev + 0.4298*x2 + 0.1191*ev - 0.00232, 0.0, 1.0);",
    "  return clamp(OUTSET * pow(s, vec3(2.2)), 0.0, 1.0);",
    "}",
    "",
    "vec3 pbrNeutralVec(vec3 c) {",
    "  float x = min(c.r, min(c.g, c.b));",
    "  float off = (x < 0.08) ? (x - 6.25 * x * x) : 0.04;",
    "  c -= off;",
    "  float peak = max(c.r, max(c.g, c.b));",
    "  if (peak < 0.76) return max(vec3(0.0), c);",
    "  float newPeak = 1.0 - 0.0576 / (peak + 0.24 - 0.76);",
    "  c *= newPeak / max(1e-6, peak);",
    "  float g = 1.0 - 1.0 / (0.15 * (peak - newPeak) + 1.0);",
    "  return clamp(mix(c, vec3(newPeak), g), 0.0, 1.0);",
    "}",
    "",
    "float ignDither(vec2 fragPos) {",
    "  return fract(52.9829189 * fract(dot(fragPos, vec2(0.06711056, 0.00583715))));",
    "}",
    "",
    "vec3 tonemapAndEncode(vec3 rad, bool alreadyExposed) {",
    "  vec3 c = max(vec3(0.0), rad);",
    "  if (!alreadyExposed && uEnableMesopic == 1 && uAmbientLux < 50.0) {",
    "    float rf = clamp(1.0 - uAmbientLux / 50.0, 0.0, 0.68);",
    "    float scot = dot(c, vec3(0.06, 0.62, 0.32));",
    "    c = mix(c, vec3(0.82, 1.02, 1.18) * scot, rf);",
    "  }",
    "  vec3 x = alreadyExposed ? c : (c * uExposureGain);",
    "  vec3 mapped = (uToneMode == 1) ? pbrNeutralVec(x) : agxCurveVec(x);",
    "  if (uUseP3 == 1) {",
    "    // Convertir de primarios Rec.709 lineales a Display-P3 lineales tras el operador tonal:",
    "    const mat3 R709_TO_P3 = mat3(",
    "      0.8224621, 0.0331941, 0.0170827,",
    "      0.1775380, 0.9668058, 0.0723974,",
    "      0.0000000, 0.0000000, 0.9105199",
    "    );",
    "    mapped = clamp(R709_TO_P3 * mapped, 0.0, 1.0);",
    "  }",
    "  bvec3 lo = lessThanEqual(mapped, vec3(0.0031308));",
    "  vec3 hi = 1.055 * pow(max(mapped, vec3(1e-6)), vec3(1.0 / 2.4)) - 0.055;",
    "  vec3 srgb = mix(hi, 12.92 * mapped, lo);",
    "  return clamp(srgb + (ignDither(gl_FragCoord.xy) - 0.5) / 255.0, 0.0, 1.0);",
    "}",
    "",
    "mat3 buildCamBasis(float pitch, float yaw) {",
    "  float cp = cos(pitch), sp = sin(pitch);",
    "  float cy = cos(yaw),   sy = sin(yaw);",
    "  vec3 fwd = vec3(cp * sy, sp, cp * cy);",
    "  vec3 right = vec3(cy, 0.0, -sy);",
    "  vec3 up = cross(fwd, right);",
    "  return mat3(right, up, fwd);",
    "}",
    "",
    "void main() {",
    "  if (uDrawSplitLine == 1 && abs(vUv.x - 0.5) * uRes.x < 1.2) {",
    "    fragColor = vec4(0.94, 0.75, 0.0, 1.0);",
    "    return;",
    "  }",
    "  float aspect = uRes.x / max(1.0, uRes.y);",
    "  float tanHalfY = tan(0.5 * uFovYRad);",
    "  vec2 pxSize = vec2(2.0 * aspect * tanHalfY / uRes.x, 2.0 * tanHalfY / uRes.y);",
    "  vec2 centerTan = vec2((vUv.x * 2.0 - 1.0) * aspect * tanHalfY, (vUv.y * 2.0 - 1.0) * tanHalfY);",
    "  vec2 p0 = centerTan - 0.5 * pxSize;",
    "  vec2 p1 = centerTan + 0.5 * pxSize;",
    "  mat3 camToWorld = buildCamBasis(uCamPitchRad, uCamYawRad);",
    "  vec3 viewDir = normalize(camToWorld * vec3(centerTan, 1.0));",
    "  if (uRenderMode == 1) {",
    "    fragColor = vec4(tonemapAndEncode(renderPanorama360(viewDir, p0, p1, camToWorld), true), 1.0);",
    "  } else {",
    "    fragColor = vec4(tonemapAndEncode(renderScene(viewDir, p0, p1, camToWorld), false), 1.0);",
    "  }",
    "}"
  ].join("\n");

  function compileShader(gl, type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      var msg = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error("GLSL compile error: " + msg);
    }
    return sh;
  }

  function tryLinkProgram(gl, vsSrc, fsSrc) {
    var vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    var fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    var prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      var err = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      throw new Error("GLSL link error: " + err);
    }
    return prog;
  }

  function createSkyRenderer(canvas, options) {
    var force2d = options && options.forceCanvas2D;
    var canUseGL = false;
    if (!force2d && typeof document !== "undefined" && document.createElement) {
      try {
        var probeCv = document.createElement("canvas");
        var probeGl = probeCv.getContext("webgl2");
        if (probeGl) {
          var testProg = tryLinkProgram(probeGl, VERT_SRC, FRAG_SRC);
          probeGl.deleteProgram(testProg);
          canUseGL = true;
        }
      } catch (err) {
        canUseGL = false;
      }
    }

    var gl = null, prog = null, vao = null, locs = {};
    var mode = "canvas2d";
    var supportsP3 = false;
    var gpuADL2 = {};
    var gpuDEM = {};
    var gpuPano = {};
    var dummyTex3D = null, dummyTexU16 = null, dummyTexU8 = null, dummyTexRG16 = null, dummyTex2D = null, dummyTexR32F = null, dummyTexRGBA32F = null;

    if (canUseGL) {
      try {
        gl = canvas.getContext("webgl2", { antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true });
        if (gl) {
          if ("drawingBufferColorSpace" in gl && typeof window !== "undefined" && window.matchMedia && window.matchMedia("(color-gamut: p3)").matches) {
            try {
              gl.drawingBufferColorSpace = "display-p3";
              supportsP3 = gl.drawingBufferColorSpace === "display-p3";
            } catch (eP3) { supportsP3 = false; }
          }
          prog = tryLinkProgram(gl, VERT_SRC, FRAG_SRC);
          vao = gl.createVertexArray();
          mode = "webgl2";

          var uniNames = [
            "uRes", "uFovYRad", "uCamPitchRad", "uCamYawRad", "uDrawSplitLine",
            "uRenderMode", "uToneMode", "uUseP3", "uShowProvenance",
            "uRAU", "uRadiusKm", "uBaseKm", "uTopKm", "uObsAltKm", "uSunDir", "uSinAlpha",
            "uCentralRad", "uBandIrr", "uLimbU", "uGroundAlbedo", "uObsDirectIrr",
            "uObsDiffuseIrr", "uBaseTotalIrr", "uExposureGain", "uExposureEV", "uAmbientLux",
            "uEnableMesopic", "uHasLayers", "uHasStars", "uHasCorona", "uHasRings",
            "uRingLatRad", "uTerrainCode",
            "uUseADL2", "uAdlSkyTex", "uAdlGndTex", "uAdlTSunTex", "uAdlOptics8Tex", "uAdlM8XYZ[0]",
            "uAdlScaleMs", "uAdlDims", "uAdlNvGnd", "uAdlTopKm", "uRefractParams",
            "uHasDEM", "uDemTex", "uMetaTex", "uHorBoundsTex", "uAlbedoTex", "uHasAlbedoTex", "uObsHorizTex",
            "uDemParams0", "uDemParams1",
            "uPanoBaseTex", "uPanoGainTex", "uPanoGainParams", "uPanoSunDir",
            "uBetaExt[0]", "uBetaScaR[0]", "uBetaScaM[0]", "uMieG1[0]", "uMieG2Alpha[0]",
            "uMsSky[0]", "uMsGround[0]"
          ];
          for (var u = 0; u < uniNames.length; u++) {
            locs[uniNames[u]] = gl.getUniformLocation(prog, uniNames[u]);
          }

          // Crear texturas dummy 1×1 válidas para mantener todas las unidades de textura limpias en WebGL2
          dummyTex3D = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_3D, dummyTex3D);
          gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB9_E5, 1, 1, 1, 0, gl.RGB, gl.UNSIGNED_INT_5_9_9_9_REV, new Uint32Array([0]));

          dummyTexU16 = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, dummyTexU16);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, 1, 1, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, new Uint16Array([0]));

          dummyTexU8 = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, dummyTexU8);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, 1, 1, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, new Uint8Array([0]));

          dummyTexRG16 = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, dummyTexRG16);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16UI, 1, 1, 0, gl.RG_INTEGER, gl.UNSIGNED_SHORT, new Uint16Array([0, 0]));

          dummyTex2D = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, dummyTex2D);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 255]));

          dummyTexR32F = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, dummyTexR32F);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 1, 1, 0, gl.RED, gl.FLOAT, new Float32Array([-1.5]));

          dummyTexRGBA32F = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, dummyTexRGBA32F);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array([1.0, 1.0, 1.0, 1.0]));
        }
      } catch (err2) {
        gl = null;
        mode = "canvas2d";
      }
    }

    var ctx2d = (mode === "canvas2d") ? canvas.getContext("2d") : null;
    var lastPack0 = null, lastPack1 = null, lastView = null;

    function buildADL2M8Flat(adl) {
      var m8 = new Float32Array(24);
      for (var b = 0; b < 8; b++) {
        m8[b * 3]     = adl.m8ToXYZ[b];
        m8[b * 3 + 1] = adl.m8ToXYZ[8 + b];
        m8[b * 3 + 2] = adl.m8ToXYZ[16 + b];
      }
      return m8;
    }

    function registerADL2Profile(profileId, adl) {
      if (!adl || gpuADL2[profileId]) return;
      if (adl.isVacuum) {
        gpuADL2[profileId] = { isVacuum: true, adl: adl, m8Flat: buildADL2M8Flat(adl) };
        return;
      }
      var m8Flat = buildADL2M8Flat(adl);
      if (!gl) {
        gpuADL2[profileId] = { isVacuum: false, skyTex: null, gndTex: null, tSunTex: null, optics8Tex: null, m8Flat: m8Flat, adl: adl };
        return;
      }
      var max3D = gl.getParameter(gl.MAX_3D_TEXTURE_SIZE) || 256;
      if (Math.max(adl.nvSky, Math.max(adl.nphi, adl.nh * adl.ns)) > max3D) return;
      gl.getError();

      var skyTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_3D, skyTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB9_E5, adl.nvSky, adl.nphi, adl.nh * adl.ns, 0, gl.RGB, gl.UNSIGNED_INT_5_9_9_9_REV, adl.packedSky);

      var gndTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_3D, gndTex);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB9_E5, adl.nvGnd, adl.nphi, adl.nh * adl.ns, 0, gl.RGB, gl.UNSIGNED_INT_5_9_9_9_REV, adl.packedGnd);

      // Empaquetar tSun8 (nh × ns × 8) en textura 2D RGBA32F (ns*2 × nh) y bExt8/bSr8/bSm8/g18 en (36 × 8) RGBA32F
      var tsData = new Float32Array(adl.nh * adl.ns * 8);
      for (var ih = 0; ih < adl.nh; ih++) {
        for (var is = 0; is < adl.ns; is++) {
          var srcOff = (ih * adl.ns + is) * 8;
          var dstOff = (ih * (adl.ns * 2) + is * 2) * 4;
          for (var c8 = 0; c8 < 8; c8++) tsData[dstOff + c8] = adl.tSun8[srcOff + c8];
        }
      }
      var tSunTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tSunTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, adl.ns * 2, adl.nh, 0, gl.RGBA, gl.FLOAT, tsData);

      var opData = new Float32Array(36 * 8 * 4);
      for (var bIdx = 0; bIdx < 8; bIdx++) {
        for (var kIdx = 0; kIdx < 36; kIdx++) {
          var sIdx = kIdx * 8 + bIdx;
          var dIdx = (bIdx * 36 + kIdx) * 4;
          opData[dIdx]     = adl.bExt8[sIdx];
          opData[dIdx + 1] = adl.bSr8[sIdx];
          opData[dIdx + 2] = adl.bSm8[sIdx];
          opData[dIdx + 3] = adl.g18[sIdx];
        }
      }
      var optics8Tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, optics8Tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 36, 8, 0, gl.RGBA, gl.FLOAT, opData);

      if (gl.getError() !== gl.NO_ERROR) {
        gl.deleteTexture(skyTex);
        gl.deleteTexture(gndTex);
        gl.deleteTexture(tSunTex);
        gl.deleteTexture(optics8Tex);
        return;
      }
      gpuADL2[profileId] = { isVacuum: false, skyTex: skyTex, gndTex: gndTex, tSunTex: tSunTex, optics8Tex: optics8Tex, m8Flat: m8Flat, adl: adl };
    }

    function registerDEMPackage(demId, dem) {
      if (!dem || gpuDEM[demId]) return;
      var entry = { dem: dem, demTex: null, metaTex: null, horTex: null, obsHTex: null, albTex: null };
      if (gl) {
        var max2D = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048;
        if (dem.horGrid * dem.nSectors > max2D) {
          gpuDEM[demId] = entry;
          return;
        }
        gl.getError();
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

        entry.demTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, entry.demTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, dem.width, dem.height, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, dem.gridU16);

        entry.metaTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, entry.metaTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, dem.width, dem.height, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, dem.metaU8);

        entry.horTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, entry.horTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16UI, dem.horGrid * dem.nSectors, dem.horGrid, 0, gl.RG_INTEGER, gl.UNSIGNED_SHORT, dem.horInterleaved);

        entry.obsHTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, entry.obsHTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 720, 1, 0, gl.RED, gl.FLOAT, dem.obsHoriz720);

        if (dem.albedoBitmap) {
          entry.albTex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, entry.albTex);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, dem.albedoBitmap);
        }
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        if (gl.getError() !== gl.NO_ERROR) {
          entry.demTex = null;
        }
      }
      gpuDEM[demId] = entry;
    }

    function registerPanoramaPackage(sceneId, panoInfo, sdrBitmap, gainBitmap) {
      if (!gl || !sdrBitmap || !gainBitmap) return;
      if (gpuPano[sceneId]) {
        if (gpuPano[sceneId].baseTex) gl.deleteTexture(gpuPano[sceneId].baseTex);
        if (gpuPano[sceneId].gainTex) gl.deleteTexture(gpuPano[sceneId].gainTex);
      }
      var baseTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, baseTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sdrBitmap);

      var gainTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, gainTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, gainBitmap);

      gpuPano[sceneId] = { baseTex: baseTex, gainTex: gainTex, info: panoInfo };
    }

    function bindTextureUnitsForPack(pack, state) {
      var W = pack.world;
      var stMeta = W.station || {};
      var adlRec = stMeta.profileId ? gpuADL2[stMeta.profileId] : null;
      var demRec = stMeta.demId ? gpuDEM[stMeta.demId] : null;
      var panoRec = gpuPano[W.id] || null;
      var isPano = (state.viewMode === "pano360") && !!panoRec && !state.splitEarth;

      gl.uniform1i(locs.uRenderMode, isPano ? 1 : 0);

      // Units 0, 1, 9, 10: ADL2 Sky & Ground 3D LUTs + 8-band tSun8 & Optics8 RGBA32F
      var useAdl = (adlRec && !adlRec.isVacuum) ? 1 : 0;
      gl.uniform1i(locs.uUseADL2, useAdl);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_3D, useAdl ? adlRec.skyTex : dummyTex3D);
      gl.uniform1i(locs.uAdlSkyTex, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D, useAdl ? adlRec.gndTex : dummyTex3D);
      gl.uniform1i(locs.uAdlGndTex, 1);
      gl.activeTexture(gl.TEXTURE9);
      gl.bindTexture(gl.TEXTURE_2D, (useAdl && adlRec.tSunTex) ? adlRec.tSunTex : dummyTexRGBA32F);
      gl.uniform1i(locs.uAdlTSunTex, 9);
      gl.activeTexture(gl.TEXTURE10);
      gl.bindTexture(gl.TEXTURE_2D, (useAdl && adlRec.optics8Tex) ? adlRec.optics8Tex : dummyTexRGBA32F);
      gl.uniform1i(locs.uAdlOptics8Tex, 10);
      if (useAdl) {
        var a = adlRec.adl;
        gl.uniform1f(locs.uAdlScaleMs, a.scaleMs);
        gl.uniform4i(locs.uAdlDims, a.nh, a.ns, a.nphi, a.nvSky);
        gl.uniform1i(locs.uAdlNvGnd, a.nvGnd);
        gl.uniform1f(locs.uAdlTopKm, a.topKm);
        gl.uniform3fv(locs["uAdlM8XYZ[0]"], adlRec.m8Flat);
      }
      gl.uniform2f(locs.uRefractParams, W.refractHorizonDeg || 0.0, W.superRefractCritDeg || 0.0);

      // Units 2..6: DEM R16UI, Meta R8UI, HorBounds RG16UI, Albedo RGBA8, ObsHoriz R32F
      var hasDem = (demRec && demRec.demTex && !state.disableDEM) ? 1 : 0;
      gl.uniform1i(locs.uHasDEM, hasDem);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, hasDem ? demRec.demTex : dummyTexU16);
      gl.uniform1i(locs.uDemTex, 2);

      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, hasDem ? demRec.metaTex : dummyTexU8);
      gl.uniform1i(locs.uMetaTex, 3);

      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, hasDem ? demRec.horTex : dummyTexRG16);
      gl.uniform1i(locs.uHorBoundsTex, 4);

      var hasAlb = (hasDem && demRec.albTex) ? 1 : 0;
      gl.uniform1i(locs.uHasAlbedoTex, hasAlb);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, hasAlb ? demRec.albTex : dummyTex2D);
      gl.uniform1i(locs.uAlbedoTex, 5);

      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, hasDem ? demRec.obsHTex : dummyTexR32F);
      gl.uniform1i(locs.uObsHorizTex, 6);

      if (hasDem) {
        var d = demRec.dem;
        gl.uniform4f(locs.uDemParams0, d.cellM, d.zMinM, d.zSpanM, d.eyeM);
        gl.uniform4f(locs.uDemParams1, d.obsIx, d.obsIy, d.obsGroundM, d.brdfId);
      }

      // Units 7, 8: Panorama 360° Base & Gain WebP
      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_2D, isPano ? panoRec.baseTex : dummyTex2D);
      gl.uniform1i(locs.uPanoBaseTex, 7);

      gl.activeTexture(gl.TEXTURE8);
      gl.bindTexture(gl.TEXTURE_2D, isPano ? panoRec.gainTex : dummyTex2D);
      gl.uniform1i(locs.uPanoGainTex, 8);
      if (isPano) {
        var pi = panoRec.info;
        gl.uniform4f(locs.uPanoGainParams, pi.gain_min_log2, pi.gain_max_log2, pi.gain_eps || (1.0 / 1024.0), pi.exposure_ev || 0.0);
        gl.uniform3fv(locs.uPanoSunDir, pi.sun_dir_webgl || pack.sunDir);
      }
    }

    function uploadPack(pack, state) {
      var W = pack.world;
      bindTextureUnitsForPack(pack, state);

      gl.uniform1i(locs.uToneMode, pack.toneMode);
      gl.uniform1i(locs.uUseP3, (supportsP3 && state.useP3 !== false) ? 1 : 0);
      gl.uniform1i(locs.uShowProvenance, pack.showProvenance ? 1 : 0);

      gl.uniform1f(locs.uRAU, pack.rAU);
      gl.uniform1f(locs.uRadiusKm, W.radiusKm);
      gl.uniform1f(locs.uBaseKm, pack.baseKm);
      gl.uniform1f(locs.uTopKm, pack.topKm);
      gl.uniform1f(locs.uObsAltKm, pack.obsAltKm);
      gl.uniform3fv(locs.uSunDir, pack.sunDir);
      gl.uniform1f(locs.uSinAlpha, pack.geom.sinAlpha);
      gl.uniform3fv(locs.uCentralRad, pack.geom.centralRadianceRGB);
      gl.uniform3fv(locs.uBandIrr, pack.geom.bandIrradianceRGB);
      gl.uniform3fv(locs.uLimbU, Astro.LIMB_U_RGB);
      gl.uniform3fv(locs.uGroundAlbedo, W.groundAlbedo);
      gl.uniform3fv(locs.uObsDirectIrr, pack.ms.obsDirectIrrRGB);
      gl.uniform3fv(locs.uObsDiffuseIrr, pack.ms.obsDiffuseIrrRGB);
      gl.uniform3fv(locs.uBaseTotalIrr, pack.ms.baseTotalIrrRGB);
      gl.uniform1f(locs.uExposureGain, pack.exposureGain);
      gl.uniform1f(locs.uExposureEV, pack.exposureEV || 0.0);
      gl.uniform1f(locs.uAmbientLux, pack.ambientLux);
      gl.uniform1i(locs.uEnableMesopic, pack.enableMesopic ? 1 : 0);
      gl.uniform1i(locs.uHasLayers, (W.layers && W.layers.length > 0) ? 1 : 0);
      gl.uniform1i(locs.uHasStars, W.hasStarsDaytime ? 1 : 0);
      gl.uniform1i(locs.uHasCorona, W.hasCorona ? 1 : 0);
      gl.uniform1i(locs.uHasRings, W.hasRings ? 1 : 0);
      gl.uniform1f(locs.uRingLatRad, (W.latitudeDeg !== undefined ? W.latitudeDeg : 28.0) * (Math.PI / 180.0));
      gl.uniform1i(locs.uTerrainCode, pack.terrainCode);

      gl.uniform3fv(locs["uBetaExt[0]"], pack.betaExtFlat);
      gl.uniform3fv(locs["uBetaScaR[0]"], pack.betaScaRFlat);
      gl.uniform3fv(locs["uBetaScaM[0]"], pack.betaScaMFlat);
      gl.uniform3fv(locs["uMieG1[0]"], pack.mieG1Flat);
      gl.uniform2fv(locs["uMieG2Alpha[0]"], pack.mieG2AlphaFlat);
      gl.uniform3fv(locs["uMsSky[0]"], pack.msSkyFlat);
      gl.uniform3fv(locs["uMsGround[0]"], pack.msGroundFlat);
    }

    function render(state) {
      var cw = canvas.clientWidth || 320;
      var ch = canvas.clientHeight || 200;
      var maxDpr = Math.min(cw, ch) <= 500 ? 1.5 : 2.0;
      var dpr = Math.min(maxDpr, (typeof window !== "undefined" && window.devicePixelRatio) || 1.0);
      var w = Math.max(2, Math.round(cw * dpr));
      var h = Math.max(2, Math.round(ch * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      var world = Astro.getWorld(state.worldId);
      var stPid = world.station && world.station.profileId;
      var adlRec0 = stPid ? gpuADL2[stPid] : null;
      var renderState0 = state;
      if (adlRec0 && adlRec0.adl) {
        renderState0 = Object.assign({}, state, { adlProfile: adlRec0.adl });
      }
      var pack0 = buildRenderPack(world, renderState0);
      var pack1 = null;
      if (state.splitEarth) {
        var earthRec = gpuADL2.earth;
        pack1 = buildRenderPack(Astro.getWorld("earth"), {
          rAU: 1.0,
          sunElevDeg: state.sunElevDeg,
          sunAzDeg: state.sunAzDeg,
          exposureMode: state.exposureMode,
          exposureEV: state.exposureEV,
          toneMode: state.toneMode,
          showProvenance: state.showProvenance,
          adlProfile: earthRec ? earthRec.adl : null
        });
      }

      var fovYRad = (state.fovYDeg || 52.0) * (Math.PI / 180.0);
      var camPitchRad = (state.camPitchDeg !== undefined ? state.camPitchDeg : 14.0) * (Math.PI / 180.0);
      var camYawRad = (state.camYawDeg || 0.0) * (Math.PI / 180.0);

      lastPack0 = pack0;
      lastPack1 = pack1;
      lastView = {
        w: w, h: h, effW: w, effH: h, fovYRad: fovYRad, camPitchRad: camPitchRad, camYawRad: camYawRad,
        splitEarth: !!state.splitEarth, viewMode: state.viewMode || "live"
      };

      if (mode === "webgl2" && gl) {
        gl.viewport(0, 0, w, h);
        gl.useProgram(prog);
        gl.uniform2f(locs.uRes, w, h);
        gl.uniform1f(locs.uFovYRad, fovYRad);
        gl.uniform1f(locs.uCamPitchRad, camPitchRad);
        gl.uniform1f(locs.uCamYawRad, camYawRad);
        gl.bindVertexArray(vao);

        if (state.splitEarth && pack1) {
          var halfW = Math.floor(w * 0.5);
          gl.enable(gl.SCISSOR_TEST);
          gl.uniform1i(locs.uDrawSplitLine, 1);

          gl.scissor(0, 0, halfW, h);
          uploadPack(pack0, state);
          gl.drawArrays(gl.TRIANGLES, 0, 3);

          gl.scissor(halfW, 0, w - halfW, h);
          uploadPack(pack1, { splitEarth: true, exposureMode: state.exposureMode, exposureEV: state.exposureEV, toneMode: state.toneMode });
          gl.drawArrays(gl.TRIANGLES, 0, 3);

          gl.disable(gl.SCISSOR_TEST);
        } else {
          gl.uniform1i(locs.uDrawSplitLine, 0);
          uploadPack(pack0, state);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
      } else if (ctx2d) {
        renderCanvas2DFallback(ctx2d, w, h, pack0, pack1, lastView);
      }

      return pack0;
    }

    function renderCanvas2DFallback(ctx, W, H, pack0, pack1, view) {
      var aspectFull = W / Math.max(1, H);
      var sw = Math.max(48, Math.min(180, Math.floor(W / 5)));
      var sh = Math.max(32, Math.min(108, Math.round(sw / aspectFull)));
      view.effW = sw;
      view.effH = sh;
      var img = ctx.createImageData(sw, sh);
      var data = img.data;

      var aspect = aspectFull;
      var tanHalfY = Math.tan(0.5 * view.fovYRad);
      var du = (2.0 * aspect * tanHalfY) / sw;
      var dv = (2.0 * tanHalfY) / sh;
      var basis = camBasisJS(view.camPitchRad, view.camYawRad);

      for (var py = 0; py < sh; py++) {
        var vNorm = 1.0 - (py + 0.5) / sh;
        var vc = (vNorm * 2.0 - 1.0) * tanHalfY;
        for (var px = 0; px < sw; px++) {
          var uNorm = (px + 0.5) / sw;
          var uc = (uNorm * 2.0 - 1.0) * aspect * tanHalfY;
          var activePack = (view.splitEarth && uNorm > 0.5 && pack1) ? pack1 : pack0;
          var sCam = worldToCamJS(basis, activePack.sunDir);
          var dir = camToWorldNormJS(basis, uc, vc, 1.0);
          var fp = sCam[2] > 0.05 ? {
            u0: uc - 0.5 * du, u1: uc + 0.5 * du,
            v0: vc - 0.5 * dv, v1: vc + 0.5 * dv,
            su: sCam[0] / sCam[2], sv: sCam[1] / sCam[2]
          } : null;

          var rad = Atmosphere.traceSkyRayRGB(activePack.world, activePack, dir, fp);
          var srgb = ADLLoader
            ? ADLLoader.tonemapRadianceToSRGB(rad, activePack.exposureGain, activePack.ambientLux, activePack.enableMesopic, activePack.toneMode)
            : Astro.tonemapRadianceToSRGB(rad, activePack.exposureGain, activePack.ambientLux, activePack.enableMesopic);
          var off = (py * sw + px) * 4;
          data[off]     = srgb[0];
          data[off + 1] = srgb[1];
          data[off + 2] = srgb[2];
          data[off + 3] = 255;
        }
      }

      var offCv = document.createElement("canvas");
      offCv.width = sw; offCv.height = sh;
      offCv.getContext("2d").putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(offCv, 0, 0, W, H);
    }

    function projectWorldToScreen(worldDir) {
      if (!lastView) return null;
      var effDir = (lastPack0 && lastView.viewMode !== "pano360" && Astro.apparentSunDirection)
        ? Astro.apparentSunDirection(lastPack0.world, worldDir)
        : worldDir;
      var basis = camBasisJS(lastView.camPitchRad, lastView.camYawRad);
      var c = worldToCamJS(basis, effDir);
      if (c[2] <= 0.05) return null;
      var aspect = lastView.w / Math.max(1, lastView.h);
      var tanHalfY = Math.tan(0.5 * lastView.fovYRad);
      var nx = 0.5 + 0.5 * ((c[0] / c[2]) / (aspect * tanHalfY));
      var ny = 0.5 - 0.5 * ((c[1] / c[2]) / tanHalfY);
      return { nx: nx, ny: ny, visible: nx >= -0.08 && nx <= 1.08 && ny >= -0.08 && ny <= 1.08 };
    }

    function screenToWorldRay(normX, normY) {
      if (!lastView) return [0.0, 0.0, 1.0];
      var aspect = lastView.w / Math.max(1, lastView.h);
      var tanHalfY = Math.tan(0.5 * lastView.fovYRad);
      var uc = (normX * 2.0 - 1.0) * aspect * tanHalfY;
      var vc = ((1.0 - normY) * 2.0 - 1.0) * tanHalfY;
      return camToWorldNormJS(camBasisJS(lastView.camPitchRad, lastView.camYawRad), uc, vc, 1.0);
    }

    function sampleDemCPU(dem, fx, fy) {
      var cx = Math.max(0.0, Math.min(254.999, fx));
      var cy = Math.max(0.0, Math.min(254.999, fy));
      var ix = Math.floor(cx), iy = Math.floor(cy);
      var tx = cx - ix, ty = cy - iy;
      var w = dem.width, el = dem.elevM;
      var z00 = el[iy * w + ix], z10 = el[iy * w + ix + 1];
      var z01 = el[(iy + 1) * w + ix], z11 = el[(iy + 1) * w + ix + 1];
      return (z00 * (1.0 - tx) + z10 * tx) * (1.0 - ty) + (z01 * (1.0 - tx) + z11 * tx) * ty;
    }

    function raymarchCPUDEM(dem, radiusKm, viewDir) {
      if (!dem || viewDir[1] > 0.36) return null;
      var cellM = dem.cellM;
      var eyeAbsM = dem.obsGroundM + dem.eyeM;
      var rPlanetM = radiusKm * 1000.0;
      var horizLen = Math.hypot(viewDir[0], viewDir[2]);
      if (horizLen < 1e-4) {
        return viewDir[1] < 0.0
          ? { distKm: Math.max(0.0005, dem.eyeM * 0.001), gx: dem.obsIx, gy: dem.obsIy, zM: dem.obsGroundM }
          : null;
      }
      var dgx = viewDir[0] / (horizLen * cellM);
      var dgy = -viewDir[2] / (horizLen * cellM);
      var slopeRay = viewDir[1] / horizLen;
      var maxDistM = Math.min(135.0 * cellM, 42000.0);
      var prevD = 0.8;
      for (var i = 1; i <= 44; i++) {
        var u = i / 44.0;
        var dM = 1.2 + (maxDistM - 1.2) * (u * u);
        var gx = dem.obsIx + dgx * dM, gy = dem.obsIy + dgy * dM;
        if (gx < 0.5 || gx > 254.5 || gy < 0.5 || gy > 254.5) break;
        var tp = Math.min(1.0, (dM / 18.0) * (dM / 18.0));
        var zDem = dem.obsGroundM * (1.0 - tp) + sampleDemCPU(dem, gx, gy) * tp;
        var zTerr = zDem - (dM * dM) / (2.0 * rPlanetM);
        if (eyeAbsM + slopeRay * dM <= zTerr) {
          var a = prevD, b = dM;
          for (var k = 0; k < 5; k++) {
            var m = 0.5 * (a + b);
            var mx = dem.obsIx + dgx * m, my = dem.obsIy + dgy * m;
            var mtp = Math.min(1.0, (m / 18.0) * (m / 18.0));
            var zt = (dem.obsGroundM * (1.0 - mtp) + sampleDemCPU(dem, mx, my) * mtp) - (m * m) / (2.0 * rPlanetM);
            if (eyeAbsM + slopeRay * m <= zt) b = m; else a = m;
          }
          var dHit = 0.5 * (a + b);
          var hgx = dem.obsIx + dgx * dHit, hgy = dem.obsIy + dgy * dHit;
          return { distKm: (dHit / horizLen) * 0.001, gx: hgx, gy: hgy, zM: sampleDemCPU(dem, hgx, hgy) };
        }
        prevD = dM;
      }
      return null;
    }

    function evalCPUPenumbra(dem, radiusKm, gx, gy, zM, sunDir, alphaRad) {
      var sunEl = Math.asin(Math.max(-1.0, Math.min(1.0, sunDir[1])));
      if (sunEl + alphaRad <= -0.02) return 0.0;
      var sunAz = Math.atan2(sunDir[0], sunDir[2]);
      if (ADLLoader) {
        var bnd = ADLLoader.sampleReceiverHorizonBounds(dem, gx, gy, sunAz);
        if (sunEl - alphaRad >= bnd[1]) return 1.0;
        if (sunEl + alphaRad <= bnd[0]) return 0.0;
      }
      var rPlanetM = radiusKm * 1000.0;
      var sdx = Math.sin(sunAz), sdy = -Math.cos(sunAz);
      var hBlock = -0.18;
      for (var s = 1; s <= 32; s++) {
        var sPx = 0.8 * Math.pow(1.205, s - 1);
        var px = gx + sdx * sPx, py = gy + sdy * sPx;
        if (px < 0.0 || px > 255.0 || py < 0.0 || py > 255.0) break;
        var dM = sPx * dem.cellM;
        var dz = (sampleDemCPU(dem, px, py) - zM) - (dM * dM) / (2.0 * rPlanetM);
        hBlock = Math.max(hBlock, Math.atan2(dz, dM));
      }
      var q = (sunEl - hBlock) / Math.max(1e-5, alphaRad);
      return ADLLoader ? ADLLoader.solarLimbClippedFraction(q, 0.63) : (q <= -1 ? 0 : (q >= 1 ? 1 : 0.5 + 0.5 * q));
    }

    function probePixel(normX, normY) {
      if (!lastPack0 || !lastView) return null;
      var activePack = (lastView.splitEarth && normX > 0.5 && lastPack1) ? lastPack1 : lastPack0;
      var panoRec = (lastView.viewMode === "pano360" && !lastView.splitEarth) ? gpuPano[activePack.world.id] : null;
      if (panoRec && panoRec.info) {
        activePack = buildRenderPack(activePack.world, {
          rAU: panoRec.info.r_au || activePack.rAU,
          sunElevDeg: panoRec.info.sun_elev_deg,
          sunAzDeg: panoRec.info.sun_az_deg,
          exposureMode: activePack.exposureMode,
          exposureEV: activePack.exposureEV,
          toneMode: activePack.toneMode === 1 ? "pbr" : "agx"
        });
      }

      var aspect = lastView.w / Math.max(1, lastView.h);
      var tanHalfY = Math.tan(0.5 * lastView.fovYRad);
      var uc = (normX * 2.0 - 1.0) * aspect * tanHalfY;
      var vc = ((1.0 - normY) * 2.0 - 1.0) * tanHalfY;
      var du = (2.0 * aspect * tanHalfY) / Math.max(1, lastView.effW || lastView.w);
      var dv = (2.0 * tanHalfY) / Math.max(1, lastView.effH || lastView.h);

      var basis = camBasisJS(lastView.camPitchRad, lastView.camYawRad);
      var dir = camToWorldNormJS(basis, uc, vc, 1.0);
      var appSunProbe = (!panoRec && Astro.apparentSunDirection)
        ? Astro.apparentSunDirection(activePack.world, activePack.sunDir)
        : activePack.sunDir;
      var sCam = worldToCamJS(basis, appSunProbe);
      var psi = Astro.angularSeparation(dir, appSunProbe);

      var stMeta = activePack.world.station || {};
      var demRec = stMeta.demId ? gpuDEM[stMeta.demId] : null;
      var azRad = Math.atan2(dir[0], dir[2]);
      var critProbeRad = ((activePack.world.superRefractCritDeg || 0.0) * Math.PI) / 180.0;
      var ridgeBase = (demRec && ADLLoader)
        ? ADLLoader.sampleObserverHorizonRad(demRec.dem, azRad)
        : Atmosphere.horizonRidgeElevRad(activePack.world, azRad);
      var ridge = Math.max(ridgeBase, critProbeRad);
      var seg = Atmosphere.atmosphereSegmentKm(activePack.world, activePack.obsAltKm, dir[1]);
      var elevRad = Math.asin(Math.max(-1.0, Math.min(1.0, dir[1])));

      var demHit = demRec ? raymarchCPUDEM(demRec.dem, activePack.world.radiusKm, dir) : null;
      var hitGround = !!demHit || seg.hitGround || elevRad <= ridge;

      var fp = (!hitGround && sCam[2] > 0.05) ? {
        u0: uc - 0.5 * du, u1: uc + 0.5 * du,
        v0: vc - 0.5 * dv, v1: vc + 0.5 * dv,
        su: sCam[0] / sCam[2], sv: sCam[1] / sCam[2]
      } : null;

      var diskPix = fp
        ? Astro.integrateSolarPixelTangentRGB(fp.u0, fp.u1, fp.v0, fp.v1, fp.su, fp.sv, activePack.geom, true)
        : [0.0, 0.0, 0.0];
      var hasDiskEnergy = (diskPix[0] + diskPix[1] + diskPix[2]) > 1.0;

      var radRGB;
      if (hitGround && demRec) {
        var d = demRec.dem;
        var effHit = demHit;
        if (!effHit) {
          var hLen = Math.max(1e-4, Math.hypot(dir[0], dir[2]));
          var fDistM = Math.min(115.0 * d.cellM, 36000.0);
          var fgx = Math.max(1.0, Math.min(254.0, d.obsIx + (dir[0] / hLen) * (fDistM / d.cellM)));
          var fgy = Math.max(1.0, Math.min(254.0, d.obsIy - (dir[2] / hLen) * (fDistM / d.cellM)));
          effHit = { distKm: fDistM * 0.001, gx: fgx, gy: fgy, zM: sampleDemCPU(d, fgx, fgy) };
        }
        var zx1 = sampleDemCPU(d, effHit.gx + 1.0, effHit.gy), zx0 = sampleDemCPU(d, effHit.gx - 1.0, effHit.gy);
        var zy1 = sampleDemCPU(d, effHit.gx, effHit.gy + 1.0), zy0 = sampleDemCPU(d, effHit.gx, effHit.gy - 1.0);
        var nx = -(zx1 - zx0) / (2.0 * d.cellM), nz = (zy1 - zy0) / (2.0 * d.cellM);
        var nLen = Math.hypot(nx, 1.0, nz);
        nx /= nLen; var ny = 1.0 / nLen; nz /= nLen;
        var pen = evalCPUPenumbra(d, activePack.world.radiusKm, effHit.gx, effHit.gy, effHit.zM, activePack.sunDir, activePack.geom.alphaRad);
        var ndotl = Math.max(0.0, nx * activePack.sunDir[0] + ny * activePack.sunDir[1] + nz * activePack.sunDir[2]);
        var sunMu0 = Math.max(2e-3, activePack.sunDir[1]);
        var alb = activePack.world.groundAlbedo;
        var tauSeg = Atmosphere.opticalDepthAlongRay(activePack.world, activePack.obsAltKm, Math.max(0.02, Math.abs(dir[1])), 8);
        var scaleSeg = Math.min(1.0, effHit.distKm / 25.0);
        var Tv = [Math.exp(-tauSeg[0] * scaleSeg), Math.exp(-tauSeg[1] * scaleSeg), Math.exp(-tauSeg[2] * scaleSeg)];
        // Evaluar velo atmosférico lejos del disco solar (sin término fotosférico directo)
        var awayDir = [-activePack.sunDir[0], Math.max(0.05, Math.abs(dir[1])), -activePack.sunDir[2]];
        var aNorm = Math.hypot(awayDir[0], awayDir[1], awayDir[2]);
        var skyVeil = Atmosphere.traceSkyRayRGB(activePack.world, activePack, [awayDir[0] / aNorm, awayDir[1] / aNorm, awayDir[2] / aNorm], null);
        radRGB = [0.0, 0.0, 0.0];
        for (var c = 0; c < 3; c++) {
          var dirI = activePack.sunDir[1] > -0.02 ? (activePack.ms.obsDirectIrrRGB[c] * pen * (ndotl / sunMu0)) : 0.0;
          var difI = activePack.ms.obsDiffuseIrrRGB[c] * (0.5 + 0.5 * ny);
          var surf = (alb[c] / Math.PI) * (dirI + difI);
          radRGB[c] = skyVeil[c] * (1.0 - Tv[c]) + Tv[c] * surf;
        }
      } else {
        radRGB = Atmosphere.traceSkyRayRGB(activePack.world, activePack, dir, fp);
      }

      var dPhi = azRad - Math.atan2(activePack.sunDir[0], activePack.sunDir[2]);

      return {
        worldId: activePack.world.id,
        worldName: activePack.world.name,
        profileId: stMeta.profileId || activePack.world.id,
        specId: stMeta.specId || stMeta.profileId || activePack.world.id,
        isPanoEstimate: !!panoRec,
        obsAltKm: activePack.obsAltKm,
        rAU: activePack.rAU,
        muV: dir[1],
        muS: activePack.sunDir[1],
        deltaPhiRad: dPhi,
        radianceRGB: radRGB,
        radianceMean: 0.22 * radRGB[0] + 0.70 * radRGB[1] + 0.08 * radRGB[2],
        diskCentralSurfaceRadG: activePack.geom.centralRadianceRGB[1],
        diskTransmittanceRGB: activePack.ms.directTransRGB,
        psiDeg: psi * (180.0 / Math.PI),
        inSolarDisk: !hitGround && (psi <= activePack.geom.alphaRad || hasDiskEnergy),
        hitGround: hitGround,
        elevDeg: elevRad * (180.0 / Math.PI),
        azDeg: azRad * (180.0 / Math.PI)
      };
    }

    return {
      mode: mode,
      supportsP3: supportsP3,
      render: render,
      probePixel: probePixel,
      projectWorldToScreen: projectWorldToScreen,
      screenToWorldRay: screenToWorldRay,
      registerADL2Profile: registerADL2Profile,
      registerDEMPackage: registerDEMPackage,
      registerPanoramaPackage: registerPanoramaPackage,
      hasPanorama: function (sceneId) { return !!gpuPano[sceneId]; },
      hasDEM: function (demId) { return !!(gpuDEM[demId] && (!gl || gpuDEM[demId].demTex)); },
      getDEM: function (demId) { return gpuDEM[demId] ? gpuDEM[demId].dem : null; },
      evalCPUPenumbra: evalCPUPenumbra
    };
  }

  function camBasisJS(pitch, yaw) {
    var cp = Math.cos(pitch), sp = Math.sin(pitch);
    var cy = Math.cos(yaw), sy = Math.sin(yaw);
    var fwd = [cp * sy, sp, cp * cy];
    var right = [cy, 0.0, -sy];
    var up = [
      fwd[1] * right[2] - fwd[2] * right[1],
      fwd[2] * right[0] - fwd[0] * right[2],
      fwd[0] * right[1] - fwd[1] * right[0]
    ];
    return { right: right, up: up, fwd: fwd };
  }

  function camToWorldNormJS(b, x, y, z) {
    var wx = b.right[0] * x + b.up[0] * y + b.fwd[0] * z;
    var wy = b.right[1] * x + b.up[1] * y + b.fwd[1] * z;
    var wz = b.right[2] * x + b.up[2] * y + b.fwd[2] * z;
    var inv = 1.0 / Math.sqrt(wx * wx + wy * wy + wz * wz);
    return [wx * inv, wy * inv, wz * inv];
  }

  function worldToCamJS(b, w) {
    return [
      b.right[0] * w[0] + b.right[1] * w[1] + b.right[2] * w[2],
      b.up[0] * w[0] + b.up[1] * w[1] + b.up[2] * w[2],
      b.fwd[0] * w[0] + b.fwd[1] * w[1] + b.fwd[2] * w[2]
    ];
  }

  function drawTelescopeLoupe(canvas, pack, fovDeg, timeSec, customHorizonRad) {
    var ctx = canvas.getContext("2d");
    var dpr = Math.min(2.0, (typeof window !== "undefined" && window.devicePixelRatio) || 1.0);
    var W = Math.max(64, Math.round((canvas.clientWidth || 160) * dpr));
    var H = Math.max(64, Math.round((canvas.clientHeight || 160) * dpr));
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }

    var fovRad = (fovDeg || 2.1) * (Math.PI / 180.0);
    var tanHalf = Math.tan(0.5 * fovRad);
    var cx = 0.5 * W, cy = 0.5 * H;
    var stepTan = (2.0 * tanHalf) / Math.min(W, H);
    var rDiskPx = Math.tan(pack.geom.alphaRad) / stepTan;

    var img = ctx.createImageData(W, H);
    var data = img.data;
    var world = pack.world;

    var sunDir = pack.sunDir;
    var sunElRad = Math.asin(Math.max(-1.0, Math.min(1.0, sunDir[1])));
    var appSunLoupe = Astro.apparentSunDirection ? Astro.apparentSunDirection(world, sunDir) : sunDir;
    var appCenterElRad = Math.asin(Math.max(-1.0, Math.min(1.0, appSunLoupe[1])));
    var critLoupeRad = ((world.superRefractCritDeg || 0.0) * Math.PI) / 180.0;
    var sunAzCenter = Math.atan2(sunDir[0], sunDir[2]);
    var horizonAtAz = function (az) {
      if (typeof customHorizonRad === "function") return customHorizonRad(az);
      if (typeof customHorizonRad === "number") return customHorizonRad;
      return Atmosphere.horizonRidgeElevRad(world, az);
    };
    var sunRidgeCenter = Math.max(horizonAtAz(sunAzCenter), critLoupeRad);
    var ringSun = world.hasRings ? Atmosphere.evaluateSaturnRingRay(world, [0, pack.obsAltKm, 0], sunDir, sunDir, [1, 1, 1]) : null;
    var rTrans = (ringSun && ringSun.hit) ? ringSun.transmittance : 1.0;
    var tSun;
    if (appCenterElRad <= sunRidgeCenter - pack.geom.alphaRad) {
      tSun = [0.0, 0.0, 0.0];
    } else if (pack.adlProfile && !pack.adlProfile.isVacuum && ADLLoader) {
      var baseT8 = ADLLoader.sampleADL2SunTransRGB(pack.adlProfile, pack.obsAltKm, Math.max(0.0005, sunDir[1]));
      tSun = [baseT8[0] * rTrans, baseT8[1] * rTrans, baseT8[2] * rTrans];
    } else {
      var tauSun = Atmosphere.opticalDepthAlongRay(world, pack.obsAltKm, Math.max(0.0005, sunDir[1]), 14);
      tSun = [
        (tauSun[0] > 80.0 ? 0.0 : Math.exp(-tauSun[0])) * rTrans,
        (tauSun[1] > 80.0 ? 0.0 : Math.exp(-tauSun[1])) * rTrans,
        (tauSun[2] > 80.0 ? 0.0 : Math.exp(-tauSun[2])) * rTrans
      ];
    }

    // Vector tangente estrictamente ortogonal a sunDir para muestrear cielo fuera de la fotosfera en cualquier azimut!
    var offAng = Math.max(0.015, pack.geom.alphaRad * 2.2);
    var tx = sunDir[2], ty = 0.0, tz = -sunDir[0];
    var tNorm = Math.hypot(tx, ty, tz);
    if (tNorm < 1e-4) { tx = 1.0; ty = 0.0; tz = 0.0; tNorm = 1.0; }
    tx /= tNorm; tz /= tNorm;
    var ca = Math.cos(offAng), sa = Math.sin(offAng);
    var offDir = [ca * sunDir[0] + sa * tx, ca * sunDir[1], ca * sunDir[2] + sa * tz];
    var bgSkyRad = sunElRad > -0.08
      ? Atmosphere.traceSkyRayRGB(world, pack, offDir, null)
      : [0.0, 0.0, 0.0];

    var SOLAR_FILTER_GAIN = 0.92 / pack.geom.centralRadianceRGB[0];
    var tAnim = (timeSec || 0.0) * 0.10;
    var colHoriz = new Float32Array(W);
    var cosElSafe = Math.max(0.08, Math.cos(sunElRad));
    for (var pxH = 0; pxH < W; pxH++) {
      var ucH = ((pxH + 0.5) - cx) * stepTan;
      colHoriz[pxH] = horizonAtAz(sunAzCenter + Math.atan(ucH / cosElSafe));
    }

    for (var py = 0; py < H; py++) {
      var vc = (cy - (py + 0.5)) * stepTan;
      var pixelElev = appCenterElRad + Math.atan(vc);
      var pixelGeomElev = pixelElev - (Astro.refractionOffsetRad ? Astro.refractionOffsetRad(world, pixelElev) : 0.0);
      var vcGeom = Math.tan(pixelGeomElev - sunElRad);
      for (var px = 0; px < W; px++) {
        var uc = ((px + 0.5) - cx) * stepTan;
        var psi = Math.atan(Math.hypot(uc, vcGeom));
        var occluded = pixelElev <= Math.max(colHoriz[px], critLoupeRad);
        var rad = occluded ? [0.0, 0.0, 0.0] : [bgSkyRad[0], bgSkyRad[1], bgSkyRad[2]];

        if (!occluded && appCenterElRad > -pack.geom.alphaRad * 2.0) {
          if (rDiskPx >= 2.2) {
            if (psi < pack.geom.alphaRad) {
              var rho = Math.sin(psi) / pack.geom.sinAlpha;
              var mu = Math.sqrt(Math.max(0.0, 1.0 - rho * rho));
              var sx = uc / Math.tan(pack.geom.alphaRad);
              var sy = vcGeom / Math.tan(pack.geom.alphaRad);
              var gran = 0.955 + 0.075 * cellularGranulation(sx * 18.0 + tAnim, sy * 18.0 - 0.6 * tAnim);
              var sp1 = Math.hypot(sx - 0.28, sy - 0.14);
              var sp2 = Math.hypot(sx + 0.36, sy + 0.21);
              var spot = 1.0 - 0.58 * Math.exp(-sp1 * sp1 / 0.0016) - 0.24 * Math.exp(-sp1 * sp1 / 0.0065)
                             - 0.44 * Math.exp(-sp2 * sp2 / 0.0010);
              for (var c = 0; c < 3; c++) {
                var ld = 1.0 - Astro.LIMB_U_RGB[c] * (1.0 - mu);
                rad[c] += pack.geom.centralRadianceRGB[c] * ld * gran * spot * tSun[c];
              }
            }
          } else {
            var subRad = Astro.integrateSolarPixelTangentRGB(
              uc - 0.5 * stepTan, uc + 0.5 * stepTan,
              vcGeom - 0.5 * stepTan, vcGeom + 0.5 * stepTan,
              0.0, 0.0, pack.geom, true
            );
            rad[0] += subRad[0] * tSun[0];
            rad[1] += subRad[1] * tSun[1];
            rad[2] += subRad[2] * tSun[2];
          }

          if (world.hasCorona && psi > pack.geom.alphaRad) {
            var rhoC = psi / pack.geom.alphaRad;
            var cor = 3.2e-2 * Math.pow(rhoC, -2.3) * pack.geom.centralRadianceRGB[1];
            rad[0] += cor * 1.04; rad[1] += cor; rad[2] += cor * 0.94;
          }
        }

        var gMul = SOLAR_FILTER_GAIN * 1.45;
        var mapped = ADLLoader
          ? ADLLoader.agxTonemapLinearRGB(rad[0] * gMul, rad[1] * gMul, rad[2] * gMul)
          : [Astro.acesTonemapChannel(rad[0] * gMul), Astro.acesTonemapChannel(rad[1] * gMul), Astro.acesTonemapChannel(rad[2] * gMul)];
        var off = (py * W + px) * 4;
        data[off]     = Astro.linearToSrgbByte(mapped[0]);
        data[off + 1] = Astro.linearToSrgbByte(mapped[1]);
        data[off + 2] = Astro.linearToSrgbByte(mapped[2]);
        data[off + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    var rEarthPx = Math.tan(0.2666 * Math.PI / 180.0) / stepTan;
    ctx.save();
    ctx.strokeStyle = "rgba(77, 171, 247, 0.58)";
    ctx.lineWidth = Math.max(1, 1.2 * dpr);
    ctx.setLineDash([4 * dpr, 3 * dpr]);
    ctx.beginPath();
    ctx.arc(cx, cy, rEarthPx, 0, 2.0 * Math.PI);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = Math.round(9.4 * dpr) + "px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    var loupeTxt = "⊕ Tierra = 32,0'";
    var pillW = ctx.measureText(loupeTxt).width + 10 * dpr;
    var pillH = 13 * dpr;
    ctx.fillStyle = "rgba(5, 7, 11, 0.76)";
    ctx.fillRect(cx - 0.5 * pillW, H - pillH - 2 * dpr, pillW, pillH);
    ctx.fillStyle = "rgba(219, 227, 234, 0.96)";
    ctx.fillText(loupeTxt, cx, H - 5.5 * dpr);
    ctx.restore();
  }

  function cellularGranulation(x, y) {
    var v1 = Math.sin(x * 1.7 + Math.cos(y * 1.9)) * Math.cos(y * 1.6 - Math.sin(x * 1.4));
    var v2 = Math.sin(x * 3.9 - y * 2.7) * 0.5;
    return 0.5 + 0.5 * Math.tanh(1.6 * (v1 + 0.45 * v2));
  }

  var api = {
    N_PROF: N_PROF,
    VERT_SRC: VERT_SRC,
    FRAG_SRC: FRAG_SRC,
    buildRenderPack: buildRenderPack,
    integrateSolarPixelFloat32Sim: integrateSolarPixelFloat32Sim,
    createSkyRenderer: createSkyRenderer,
    drawTelescopeLoupe: drawTelescopeLoupe
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Raytracer = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
