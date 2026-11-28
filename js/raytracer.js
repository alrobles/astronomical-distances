/* js/raytracer.js — Motor híbrido de ray-tracing atmosférico y solar en tiempo real
 * en WebGL2 puro (GLSL 300 es, cero librerías externas) con:
 *  - Cono solar formulado por producto vectorial centrado |Δ × s|² ≤ sin²α |d|²
 *    (sin 1 − sin²α, inmune a pérdida de mantisa float32 en Neptuno y Plutón)
 *  - Banco único de uniformes (< 224, ≈ 219 vectores) + scissor de 2 pasadas para vista partida
 *  - Sondeo de enlace WebGL2 en canvas auxiliar para no bloquear nunca el contexto 2D
 *  - Caché de solver SOS y de localizaciones de uniformes para interacción a 60 fps. */
(function (root) {
  "use strict";

  var Astro = (typeof module !== "undefined" && module.exports)
    ? require("./astro.js")
    : root.Astro;
  var Atmosphere = (typeof module !== "undefined" && module.exports)
    ? require("./atmosphere.js")
    : root.Atmosphere;

  var N_PROF = 36; // 36 × 4 = 144 vectores de perfil vertical (< límite mínimo 224 de WebGL2)

  // Caché LRU simple del solver SOS por (worldId, rAU, sunElevDeg, sunAzDeg)
  var sosCache = {};
  var sosKeys = [];

  function getCachedMultipleScattering(world, rAU, sunElevDeg, sunAzDeg) {
    var key = world.id + "|" + rAU.toFixed(5) + "|" + sunElevDeg.toFixed(3) + "|" + (sunAzDeg || 0).toFixed(2);
    if (sosCache[key]) return sosCache[key];
    var res = Atmosphere.solveMultipleScattering(world, rAU, sunElevDeg, sunAzDeg);
    sosCache[key] = res;
    sosKeys.push(key);
    if (sosKeys.length > 32) {
      var old = sosKeys.shift();
      delete sosCache[old];
    }
    return res;
  }

  function buildRenderPack(world, opts) {
    var rAU = opts.rAU !== undefined ? opts.rAU : world.aAU;
    var sunElevDeg = opts.sunElevDeg !== undefined ? opts.sunElevDeg : 22.0;
    var sunAzDeg = opts.sunAzDeg !== undefined ? opts.sunAzDeg : 0.0;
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
      betaExtFlat[idx] = p.betaExt[0];
      betaExtFlat[idx + 1] = p.betaExt[1];
      betaExtFlat[idx + 2] = p.betaExt[2];

      betaScaRFlat[idx] = p.betaScaR[0];
      betaScaRFlat[idx + 1] = p.betaScaR[1];
      betaScaRFlat[idx + 2] = p.betaScaR[2];

      betaScaMFlat[idx] = p.betaScaM[0];
      betaScaMFlat[idx + 1] = p.betaScaM[1];
      betaScaMFlat[idx + 2] = p.betaScaM[2];

      mieG1Flat[idx] = p.g1[0];
      mieG1Flat[idx + 1] = p.g1[1];
      mieG1Flat[idx + 2] = p.g1[2];

      mieG2AlphaFlat[k * 2] = p.g2;
      mieG2AlphaFlat[k * 2 + 1] = p.alpha;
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

    var irrVis = 0.22 * (ms.obsDirectIrrRGB[0] + ms.obsDiffuseIrrRGB[0]) +
                 0.70 * (ms.obsDirectIrrRGB[1] + ms.obsDiffuseIrrRGB[1]) +
                 0.08 * (ms.obsDirectIrrRGB[2] + ms.obsDiffuseIrrRGB[2]);
    var ambientLux = Math.max(0.02, (irrVis / Astro.SOLAR_IRR_1AU) * Astro.SOLAR_LUX_1AU);

    var BASE_GAIN_EARTH = 0.0030;
    var exposureMode = opts.exposureMode || "adapted";
    var exposureEV = opts.exposureEV || 0.0;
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
      exposureGain: exposureGain,
      enableMesopic: exposureMode === "adapted",
      terrainCode: terrainCodeMap[world.terrainType] !== undefined ? terrainCodeMap[world.terrainType] : 1
    };
  }

  /** Simulación exacta en float32 del integrador GLSL |Δ × s|² ≤ sin²α |d|² (exportada para pruebas de paridad GPU/CPU en Node) */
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

  // ===================== SHADERS WEBGL2 (BANCO ÚNICO + SCISSOR) =====================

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
    "in vec2 vUv;",
    "out vec4 fragColor;",
    "",
    "uniform vec2 uRes;",
    "uniform float uFovYRad;",
    "uniform float uCamPitchRad;",
    "uniform float uCamYawRad;",
    "uniform int uDrawSplitLine;",
    "",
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
    "uniform float uAmbientLux;",
    "uniform int uEnableMesopic;",
    "uniform int uHasLayers;",
    "uniform int uHasStars;",
    "uniform int uHasCorona;",
    "uniform int uHasRings;",
    "uniform float uRingLatRad;",
    "uniform int uTerrainCode;",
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
    "const float MU6[6] = float[6](0.03376524, 0.16939531, 0.38069041, 0.61930959, 0.83060469, 0.96623476);",
    "const float GL6_X[6] = float[6](0.03376524, 0.16939531, 0.38069041, 0.61930959, 0.83060469, 0.96623476);",
    "const float GL6_W[6] = float[6](0.08566225, 0.18038079, 0.23395697, 0.23395697, 0.18038079, 0.08566225);",
    "",
    "float angularSep(vec3 a, vec3 b) {",
    "  return 2.0 * atan(length(a - b), length(a + b));",
    "}",
    "",
    "float phaseRayleigh(float cg) {",
    "  return (3.0 / (16.0 * PI)) * (1.0 + cg * cg);",
    "}",
    "",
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
    "vec3 interpMu6(bool isDownwardView, float absMu) {",
    "  float m = clamp(absMu, 0.0, 1.0);",
    "  int k = 0;",
    "  for (int i = 0; i < 4; i++) { if (m > MU6[i + 1]) k = i + 1; }",
    "  float u = clamp((m - MU6[k]) / (MU6[k + 1] - MU6[k]), 0.0, 1.0);",
    "  return isDownwardView ? mix(uMsGround[k], uMsGround[k + 1], u) : mix(uMsSky[k], uMsSky[k + 1], u);",
    "}",
    "",
    "vec3 opticalDepthRay(float h0, float mu) {",
    "  vec2 gHits;",
    "  vec2 topHits;",
    "  bool hasTop = raySphereKm(uRadiusKm, h0, uTopKm, mu, topHits) && (topHits.y > 0.0);",
    "  float t1 = hasTop ? topHits.y : 1e6;",
    "  if (raySphereKm(uRadiusKm, h0, uBaseKm, mu, gHits) && gHits.x > 1e-5 && gHits.x < t1) {",
    "    return vec3(1e6);",
    "  }",
    "  if (uHasLayers == 0 || !hasTop) return vec3(0.0);",
    "  float t0 = max(0.0, topHits.x);",
    "  float len = max(0.0, t1 - t0);",
    "  if (len <= 0.0) return vec3(0.0);",
    "  vec3 tau = vec3(0.0);",
    "  for (int s = 0; s < 14; s++) {",
    "    float u0 = float(s) / 14.0, u1 = float(s + 1) / 14.0;",
    "    float ta = t0 + len * (0.25 * u0 + 0.75 * u0 * u0);",
    "    float tb = t0 + len * (0.25 * u1 + 0.75 * u1 * u1);",
    "    float dt = tb - ta;",
    "    float h = stableAltKm(0.5 * (ta + tb), uRadiusKm, h0, mu);",
    "    vec3 bE, bR, bM, g1; vec2 g2a;",
    "    sampleProfile(h, bE, bR, bM, g1, g2a);",
    "    tau += bE * dt;",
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
    "  float bSun = dot(hp, uSunDir);",
    "  float cSun = dot(hp, hp) - uRadiusKm * uRadiusKm;",
    "  bool shadow = (bSun < 0.0) && (bSun * bSun - cSun > 0.0);",
    "  float sunDotN = dot(uSunDir, n);",
    "  float sunMu = abs(sunDotN);",
    "  if (shadow || sunMu <= 0.0) { rad = vec3(0.0); return; }",
    "  bool sameSide = (denom * sunDotN) < 0.0;",
    "  float sheet = sameSide ? (sunMu * (1.0 - trans) / PI) : (sunMu * (1.0 - trans) * max(0.18, trans) / PI);",
    "  rad = uBandIrr * alb * sheet;",
    "}",
    "",
    "float ocularPSF(float psi) {",
    "  float s1 = 0.0022, s2 = 0.055;",
    "  float z1 = (2.0 * PI * s1 * s1) / (1.0 + s1 * s1);",
    "  float z2 = (2.0 * PI * s2 * s2) / (1.0 + s2 * s2);",
    "  return 0.72 * exp(-psi / s1) / z1 + 0.28 * exp(-psi / s2) / z2;",
    "}",
    "",
    "float hash21(vec2 p) {",
    "  p = fract(p * vec2(234.34, 435.345));",
    "  p += dot(p, p + 34.23);",
    "  return fract(p.x * p.y);",
    "}",
    "",
    "float noise2(vec2 p) {",
    "  vec2 i = floor(p), f = fract(p);",
    "  vec2 u = f * f * (3.0 - 2.0 * f);",
    "  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),",
    "             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);",
    "}",
    "",
    "float fbm(vec2 p) {",
    "  float v = 0.0, a = 0.5;",
    "  for (int k = 0; k < 5; k++) { v += a * noise2(p); p = p * 2.03 + vec2(17.1, 31.7); a *= 0.5; }",
    "  return v;",
    "}",
    "",
    "vec3 starfieldRadiance(vec3 dir, float psiSun) {",
    "  if (psiSun < 0.02) return vec3(0.0);",
    "  vec2 sph = vec2(atan(dir.x, dir.z), asin(clamp(dir.y, -1.0, 1.0)));",
    "  vec2 cell = floor(sph * 260.0);",
    "  vec2 f = fract(sph * 260.0) - 0.5;",
    "  float h = hash21(cell);",
    "  if (h < 0.986) return vec3(0.0);",
    "  vec2 jitter = vec2(hash21(cell + 7.1), hash21(cell + 13.7)) - 0.5;",
    "  float d = length(f - 0.55 * jitter);",
    "  float mag = pow((h - 0.986) / 0.014, 3.0);",
    "  float spot = exp(-d * d * 95.0) * mag;",
    "  vec3 tint = mix(vec3(1.0, 0.82, 0.65), vec3(0.74, 0.86, 1.0), hash21(cell + 3.3));",
    "  return tint * spot * 0.22;",
    "}",
    "",
    "float horizonRidgeElev(int code, float az) {",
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
    "vec3 shadeSurface(vec3 viewDir, vec3 Tview, vec3 L1, vec3 Lms) {",
    "  bool nearSurf = (uObsAltKm - uBaseKm) < 0.5;",
    "  vec2 uv = (viewDir.xz / max(0.018, -viewDir.y + 0.022)) * 1.6;",
    "  float hCenter = fbm(uv);",
    "  float hx = fbm(uv + vec2(0.04, 0.0));",
    "  float hz = fbm(uv + vec2(0.0, 0.04));",
    "  float bumpScale = (uTerrainCode == 6 || uTerrainCode == 8 || uTerrainCode == 10 || uTerrainCode == 11) ? 0.16 : 0.62;",
    "  vec3 norm = normalize(vec3((hCenter - hx) * bumpScale, 0.14, (hCenter - hz) * bumpScale));",
    "  vec3 alb = uGroundAlbedo * (0.84 + 0.32 * hCenter);",
    "  if (uTerrainCode == 6 || uTerrainCode == 8) {",
    "    float band = 0.5 + 0.5 * sin(uv.y * 1.4 + 2.2 * fbm(uv * 0.5));",
    "    alb = uGroundAlbedo * mix(vec3(0.84, 0.72, 0.62), vec3(1.12, 1.08, 1.02), band);",
    "  } else if (uTerrainCode == 7) {",
    "    float crack = smoothstep(0.04, 0.0, abs(fract(uv.x * 0.9 + 0.7 * hCenter) - 0.5));",
    "    alb = mix(alb, vec3(0.46, 0.32, 0.24), crack * 0.55);",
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
    "// Integración 2D exacta |Δ × s|² ≤ sin²α |d|² en coordenadas centradas (inmune a float32 en Neptuno/Plutón)",
    "vec3 integrateSunClipped(vec2 p0, vec2 p1, mat3 camToWorld) {",
    "  vec3 sCam = normalize(transpose(camToWorld) * uSunDir);",
    "  if (sCam.z <= 0.05) return vec3(0.0);",
    "  vec2 sTan = sCam.xy / sCam.z;",
    "  float sec2 = 1.0 + dot(sTan, sTan);",
    "  float x = uSinAlpha;",
    "  float x2 = x * x;",
    "",
    "  float Av = (sCam.z * sCam.z + sCam.x * sCam.x) - x2;",
    "  if (Av <= 1e-7) return vec3(0.0);",
    "  float b1 = -sCam.x * sCam.y, b0 = -x2 * sTan.y;",
    "  float c2 = (sCam.z * sCam.z + sCam.y * sCam.y) - x2;",
    "  float c1 = -2.0 * x2 * sTan.x;",
    "  float c0 = -x2 * sec2;",
    "",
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
    "",
    "  vec2 pm = 0.5 * (p0 + p1);",
    "  float r2p = 1.0 + dot(pm, pm);",
    "  float omegaPix = ((p1.x - p0.x) * (p1.y - p0.y)) / (r2p * sqrt(r2p));",
    "  if (omegaPix <= 0.0) return vec3(0.0);",
    "",
    "  float duSpan = bu - au;",
    "  vec3 acc = vec3(0.0);",
    "  for (int i = 0; i < 6; i++) {",
    "    float u = au + duSpan * GL6_X[i];",
    "    float du = u - sTan.x;",
    "    float Bv = b1 * du + b0;",
    "    float Cv = c2 * du * du + c1 * du + c0;",
    "    float disc = Bv * Bv - Av * Cv;",
    "    if (disc <= 0.0) continue;",
    "    float sDisc = sqrt(disc);",
    "    float dvLo = (-Bv - sDisc) / Av;",
    "    float dvHi = (-Bv + sDisc) / Av;",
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
    "      float az = atan(dirW.x, dirW.z);",
    "      if (asin(clamp(dirW.y, -1.0, 1.0)) <= horizonRidgeElev(uTerrainCode, az)) continue;",
    "      vec3 cr = vec3(dv * sCam.z, -du * sCam.z, du * sCam.y - dv * sCam.x);",
    "      float sinPsi2 = dot(cr, cr) / r2;",
    "      float ratio2 = min(1.0, sinPsi2 / x2);",
    "      float mu = sqrt(max(0.0, 1.0 - ratio2));",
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
    "  float ridge = horizonRidgeElev(uTerrainCode, az);",
    "  bool hitRidge = (elev <= ridge);",
    "",
    "  vec2 topHits;",
    "  bool hasTop = raySphereKm(uRadiusKm, h0, uTopKm, muV, topHits) && (topHits.y > 0.0);",
    "  float tStart = hasTop ? max(0.0, topHits.x) : 0.0;",
    "  float tEnd = hasTop ? topHits.y : 0.0;",
    "  bool hitGround = hitRidge;",
    "  vec2 gHits;",
    "  if (raySphereKm(uRadiusKm, h0, uBaseKm, muV, gHits) && gHits.x > 1e-5 && gHits.x < tEnd) {",
    "    tEnd = gHits.x;",
    "    hitGround = true;",
    "  } else if (hitRidge) {",
    "    tEnd = min(tEnd, 18.0);",
    "  }",
    "",
    "  float cosGamma = clamp(dot(viewDir, uSunDir), -1.0, 1.0);",
    "  float psi = angularSep(viewDir, uSunDir);",
    "  vec3 L1 = vec3(0.0);",
    "  vec3 Tview = vec3(1.0);",
    "",
    "  if (uHasLayers == 1 && tEnd > tStart) {",
    "    int NSTEPS = (abs(muV) < 0.16) ? 28 : 20;",
    "    float totalLen = tEnd - tStart;",
    "    float pR = phaseRayleigh(cosGamma);",
    "    for (int i = 0; i < 28; i++) {",
    "      if (i >= NSTEPS) break;",
    "      float s0 = float(i) / float(NSTEPS);",
    "      float s1 = float(i + 1) / float(NSTEPS);",
    "      float t0 = tStart + totalLen * (0.35 * s0 + 0.65 * s0 * s0);",
    "      float t1 = tStart + totalLen * (0.35 * s1 + 0.65 * s1 * s1);",
    "      float dt = t1 - t0;",
    "      float tm = 0.5 * (t0 + t1);",
    "      float hm = stableAltKm(tm, uRadiusKm, h0, muV);",
    "      vec3 bExt, bScaR, bScaM, g1; vec2 g2a;",
    "      sampleProfile(hm, bExt, bScaR, bScaM, g1, g2a);",
    "      vec3 posP = vec3(tm * viewDir.x, uRadiusKm + h0 + tm * viewDir.y, tm * viewDir.z);",
    "      float muSunLoc = dot(posP, uSunDir) / length(posP);",
    "      vec3 tauSun = opticalDepthRay(hm, muSunLoc);",
    "      bool rHit; float rTrans = 1.0; vec3 rRad;",
    "      if (uHasRings == 1) evalSaturnRing(vec3(posP.x, posP.y - uRadiusKm, posP.z), uSunDir, rHit, rTrans, rRad);",
    "      vec3 dTauSeg = bExt * dt;",
    "      vec3 segT = exp(-dTauSeg);",
    "      float g2 = g2a.x, alp = g2a.y;",
    "      vec3 pM = vec3(",
    "        alp * phaseHG(cosGamma, g1.r) + (1.0 - alp) * phaseHG(cosGamma, g2),",
    "        alp * phaseHG(cosGamma, g1.g) + (1.0 - alp) * phaseHG(cosGamma, g2),",
    "        alp * phaseHG(cosGamma, g1.b) + (1.0 - alp) * phaseHG(cosGamma, g2)",
    "      );",
    "      vec3 attSun = step(tauSun, vec3(80.0)) * exp(-min(tauSun, vec3(80.0))) * rTrans;",
    "      vec3 jSca = (bScaR * pR + bScaM * pM) * uBandIrr * attSun;",
    "      vec3 integ = mix((vec3(1.0) - segT) / max(bExt, vec3(1e-8)), vec3(dt) * (vec3(1.0) - 0.5 * dTauSeg), lessThan(dTauSeg, vec3(1e-4)));",
    "      L1 += Tview * jSca * integ;",
    "      Tview *= segT;",
    "    }",
    "  }",
    "",
    "  vec3 Lms = interpMu6(muV < 0.0, abs(muV));",
    "  vec3 LdirDisk = integrateSunClipped(p0, p1, camToWorld);",
    "  if (hitGround && dot(LdirDisk, vec3(1.0)) <= 0.0) {",
    "    return shadeSurface(viewDir, Tview, L1, Lms);",
    "  }",
    "",
    "  vec3 Ltot = hitGround ? shadeSurface(viewDir, Tview, L1, Lms) : (L1 + Lms);",
    "  if (!hitGround && uHasStars == 1) {",
    "    Ltot += Tview * starfieldRadiance(viewDir, psi);",
    "  }",
    "",
    "  float ringViewT = 1.0;",
    "  if (!hitGround && uHasRings == 1) {",
    "    bool rh; float rt; vec3 rr;",
    "    evalSaturnRing(vec3(0.0, h0, 0.0), viewDir, rh, rt, rr);",
    "    if (rh) { ringViewT = rt; Ltot += Tview * rr; }",
    "  }",
    "",
    "  float alphaRad = asin(min(1.0, uSinAlpha));",
    "  float sunRidge = horizonRidgeElev(uTerrainCode, atan(uSunDir.x, uSunDir.z));",
    "  float sunCenterEl = asin(clamp(uSunDir.y, -1.0, 1.0));",
    "  float sunVisFrac = clamp(0.5 + (sunCenterEl - sunRidge) / max(1e-5, 2.0 * alphaRad), 0.0, 1.0);",
    "  float effSunMu = (sunVisFrac > 0.0) ? sin(max(sunCenterEl, max(0.0005, sunRidge + 0.25 * alphaRad))) : uSunDir.y;",
    "  vec3 tauSunDir = opticalDepthRay(h0, effSunMu);",
    "",
    "  bool rSunHit; float rSunT = 1.0; vec3 rSunRad;",
    "  if (uHasRings == 1) evalSaturnRing(vec3(0.0, h0, 0.0), uSunDir, rSunHit, rSunT, rSunRad);",
    "  vec3 tSunBase = step(tauSunDir, vec3(80.0)) * exp(-min(tauSunDir, vec3(80.0)));",
    "  vec3 tSunHalo = tSunBase * rSunT * sunVisFrac;",
    "",
    "  if (!hitGround && uHasCorona == 1 && psi > alphaRad && psi < alphaRad * 16.0 && sunVisFrac > 0.05) {",
    "    float rho = psi / alphaRad;",
    "    float streamer = 1.0 + 0.38 * cos(2.0 * atan(viewDir.x - uSunDir.x, viewDir.y - uSunDir.y));",
    "    float kCor = 2.2e-6 * pow(rho, -2.35) * streamer * uCentralRad.g * sunVisFrac;",
    "    Ltot += Tview * vec3(1.03, 1.00, 0.95) * kCor;",
    "  }",
    "",
    "  float psf = hitGround ? 0.0 : ocularPSF(psi);",
    "  Ltot += (1.0 - OCULAR_ETA) * LdirDisk * ringViewT * tSunBase",
    "        + OCULAR_ETA * uBandIrr * tSunHalo * psf;",
    "  return Ltot;",
    "}",
    "",
    "vec3 tonemapAndEncode(vec3 rad) {",
    "  vec3 c = max(vec3(0.0), rad);",
    "  if (uEnableMesopic == 1 && uAmbientLux < 50.0) {",
    "    float rf = clamp(1.0 - uAmbientLux / 50.0, 0.0, 0.68);",
    "    float scot = dot(c, vec3(0.06, 0.62, 0.32));",
    "    c = mix(c, vec3(0.82, 1.02, 1.18) * scot, rf);",
    "  }",
    "  vec3 x = c * uExposureGain;",
    "  vec3 ac = clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);",
    "  bvec3 lo = lessThanEqual(ac, vec3(0.0031308));",
    "  vec3 hi = 1.055 * pow(max(ac, vec3(1e-6)), vec3(1.0 / 2.4)) - 0.055;",
    "  return mix(hi, 12.92 * ac, lo);",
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
    "  fragColor = vec4(tonemapAndEncode(renderScene(viewDir, p0, p1, camToWorld)), 1.0);",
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

  /** Crea el motor de cielo probando primero el enlace WebGL2 en un canvas auxiliar fuera del DOM
   *  para jamás bloquear `canvas.getContext("2d")` si una GPU modesta rechazara el shader. */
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
    if (canUseGL) {
      try {
        gl = canvas.getContext("webgl2", { antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true });
        if (gl) {
          prog = tryLinkProgram(gl, VERT_SRC, FRAG_SRC);
          vao = gl.createVertexArray();
          mode = "webgl2";
          var uniNames = [
            "uRes", "uFovYRad", "uCamPitchRad", "uCamYawRad", "uDrawSplitLine",
            "uRadiusKm", "uBaseKm", "uTopKm", "uObsAltKm", "uSunDir", "uSinAlpha",
            "uCentralRad", "uBandIrr", "uLimbU", "uGroundAlbedo", "uObsDirectIrr",
            "uObsDiffuseIrr", "uBaseTotalIrr", "uExposureGain", "uAmbientLux",
            "uEnableMesopic", "uHasLayers", "uHasStars", "uHasCorona", "uHasRings",
            "uRingLatRad", "uTerrainCode",
            "uBetaExt[0]", "uBetaScaR[0]", "uBetaScaM[0]", "uMieG1[0]", "uMieG2Alpha[0]",
            "uMsSky[0]", "uMsGround[0]"
          ];
          for (var u = 0; u < uniNames.length; u++) {
            locs[uniNames[u]] = gl.getUniformLocation(prog, uniNames[u]);
          }
        }
      } catch (err2) {
        gl = null;
        mode = "canvas2d";
      }
    }

    var ctx2d = (mode === "canvas2d") ? canvas.getContext("2d") : null;
    var lastPack0 = null, lastPack1 = null, lastView = null;

    function uploadPack(pack) {
      var W = pack.world;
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
      var dpr = Math.min(2.0, (typeof window !== "undefined" && window.devicePixelRatio) || 1.0);
      var w = Math.max(2, Math.round((canvas.clientWidth || 320) * dpr));
      var h = Math.max(2, Math.round((canvas.clientHeight || 200) * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      var world = Astro.getWorld(state.worldId);
      var pack0 = buildRenderPack(world, state);
      var pack1 = null;
      if (state.splitEarth) {
        pack1 = buildRenderPack(Astro.getWorld("earth"), {
          rAU: 1.0,
          sunElevDeg: state.sunElevDeg,
          sunAzDeg: state.sunAzDeg,
          exposureMode: state.exposureMode,
          exposureEV: state.exposureEV
        });
      }

      var fovYRad = (state.fovYDeg || 52.0) * (Math.PI / 180.0);
      var camPitchRad = (state.camPitchDeg !== undefined ? state.camPitchDeg : 14.0) * (Math.PI / 180.0);
      var camYawRad = (state.camYawDeg || 0.0) * (Math.PI / 180.0);

      lastPack0 = pack0;
      lastPack1 = pack1;
      lastView = { w: w, h: h, fovYRad: fovYRad, camPitchRad: camPitchRad, camYawRad: camYawRad, splitEarth: !!state.splitEarth };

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
          uploadPack(pack0);
          gl.drawArrays(gl.TRIANGLES, 0, 3);

          gl.scissor(halfW, 0, w - halfW, h);
          uploadPack(pack1);
          gl.drawArrays(gl.TRIANGLES, 0, 3);

          gl.disable(gl.SCISSOR_TEST);
        } else {
          gl.uniform1i(locs.uDrawSplitLine, 0);
          uploadPack(pack0);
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
      var img = ctx.createImageData(sw, sh);
      var data = img.data;

      var aspect = sw / sh;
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
          var srgb = Astro.tonemapRadianceToSRGB(rad, activePack.exposureGain, activePack.ambientLux, activePack.enableMesopic);
          var off = (py * sw + px) * 4;
          data[off] = srgb[0]; data[off + 1] = srgb[1]; data[off + 2] = srgb[2]; data[off + 3] = 255;
        }
      }

      var offCv = document.createElement("canvas");
      offCv.width = sw; offCv.height = sh;
      offCv.getContext("2d").putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(offCv, 0, 0, W, H);
    }

    function probePixel(normX, normY) {
      if (!lastPack0 || !lastView) return null;
      var activePack = (lastView.splitEarth && normX > 0.5 && lastPack1) ? lastPack1 : lastPack0;
      var aspect = lastView.w / Math.max(1, lastView.h);
      var tanHalfY = Math.tan(0.5 * lastView.fovYRad);
      var uc = (normX * 2.0 - 1.0) * aspect * tanHalfY;
      var vc = ((1.0 - normY) * 2.0 - 1.0) * tanHalfY;
      var du = (2.0 * aspect * tanHalfY) / lastView.w;
      var dv = (2.0 * tanHalfY) / lastView.h;

      var basis = camBasisJS(lastView.camPitchRad, lastView.camYawRad);
      var dir = camToWorldNormJS(basis, uc, vc, 1.0);
      var sCam = worldToCamJS(basis, activePack.sunDir);
      var psi = Astro.angularSeparation(dir, activePack.sunDir);
      var fp = sCam[2] > 0.05 ? {
        u0: uc - 0.5 * du, u1: uc + 0.5 * du,
        v0: vc - 0.5 * dv, v1: vc + 0.5 * dv,
        su: sCam[0] / sCam[2], sv: sCam[1] / sCam[2]
      } : null;

      var radRGB = Atmosphere.traceSkyRayRGB(activePack.world, activePack, dir, fp);
      var ridge = Atmosphere.horizonRidgeElevRad(activePack.world, Math.atan2(dir[0], dir[2]));
      var seg = Atmosphere.atmosphereSegmentKm(activePack.world, activePack.obsAltKm, dir[1]);
      var elevRad = Math.asin(Math.max(-1.0, Math.min(1.0, dir[1])));
      return {
        worldName: activePack.world.name,
        radianceRGB: radRGB,
        radianceMean: (radRGB[0] + radRGB[1] + radRGB[2]) / 3.0,
        diskCentralSurfaceRadG: activePack.geom.centralRadianceRGB[1],
        psiDeg: psi * (180.0 / Math.PI),
        inSolarDisk: psi <= activePack.geom.alphaRad && elevRad > ridge,
        hitGround: seg.hitGround || elevRad <= ridge,
        elevDeg: elevRad * (180.0 / Math.PI)
      };
    }

    return {
      mode: mode,
      render: render,
      probePixel: probePixel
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

  /** Lupa Telescópica Solar con integrador sub-píxel exacto reutilizado de Astro.integrateSolarPixelTangentRGB */
  function drawTelescopeLoupe(canvas, pack, fovDeg, timeSec) {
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
    var sunRidge = Atmosphere.horizonRidgeElevRad(world, Math.atan2(sunDir[0], sunDir[2]));
    var tauSun = sunElRad > sunRidge - pack.geom.alphaRad
      ? Atmosphere.opticalDepthAlongRay(world, pack.obsAltKm, sunDir[1], 14)
      : [1e6, 1e6, 1e6];
    var ringSun = world.hasRings ? Atmosphere.evaluateSaturnRingRay(world, [0, pack.obsAltKm, 0], sunDir, sunDir, [1, 1, 1]) : null;
    var rTrans = (ringSun && ringSun.hit) ? ringSun.transmittance : 1.0;
    var tSun = [
      (tauSun[0] > 80.0 ? 0.0 : Math.exp(-tauSun[0])) * rTrans,
      (tauSun[1] > 80.0 ? 0.0 : Math.exp(-tauSun[1])) * rTrans,
      (tauSun[2] > 80.0 ? 0.0 : Math.exp(-tauSun[2])) * rTrans
    ];

    var offAng = Math.max(0.012, pack.geom.alphaRad * 1.6);
    var offDir = [sunDir[0] + offAng, sunDir[1], sunDir[2]];
    var nOff = Math.hypot(offDir[0], offDir[1], offDir[2]);
    var bgSkyRad = sunElRad > -0.08
      ? Atmosphere.traceSkyRayRGB(world, pack, [offDir[0] / nOff, offDir[1] / nOff, offDir[2] / nOff], null)
      : [0.0, 0.0, 0.0];

    var SOLAR_FILTER_GAIN = 0.92 / pack.geom.centralRadianceRGB[0];
    var tAnim = (timeSec || 0.0) * 0.10;

    for (var py = 0; py < H; py++) {
      var vc = (cy - (py + 0.5)) * stepTan;
      var pixelElev = sunElRad + Math.atan(vc);
      for (var px = 0; px < W; px++) {
        var uc = ((px + 0.5) - cx) * stepTan;
        var psi = Math.atan(Math.hypot(uc, vc));
        var occluded = pixelElev <= sunRidge;
        var rad = occluded ? [0.0, 0.0, 0.0] : [bgSkyRad[0], bgSkyRad[1], bgSkyRad[2]];

        if (!occluded && sunElRad > -pack.geom.alphaRad * 2.0) {
          if (rDiskPx >= 2.2) {
            if (psi < pack.geom.alphaRad) {
              var rho = Math.sin(psi) / pack.geom.sinAlpha;
              var mu = Math.sqrt(Math.max(0.0, 1.0 - rho * rho));
              var sx = uc / Math.tan(pack.geom.alphaRad);
              var sy = vc / Math.tan(pack.geom.alphaRad);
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
            // Disco sub-píxel o apenas resuelto: usar exactamente el integrador conservativo 2D por cuerdas
            var subRad = Astro.integrateSolarPixelTangentRGB(
              uc - 0.5 * stepTan, uc + 0.5 * stepTan,
              vc - 0.5 * stepTan, vc + 0.5 * stepTan,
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

        var off = (py * W + px) * 4;
        data[off]     = Astro.linearToSrgbByte(Astro.acesTonemapChannel(rad[0] * SOLAR_FILTER_GAIN * 1.45));
        data[off + 1] = Astro.linearToSrgbByte(Astro.acesTonemapChannel(rad[1] * SOLAR_FILTER_GAIN * 1.45));
        data[off + 2] = Astro.linearToSrgbByte(Astro.acesTonemapChannel(rad[2] * SOLAR_FILTER_GAIN * 1.45));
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
    ctx.fillStyle = "rgba(154, 164, 176, 0.92)";
    ctx.font = Math.round(10 * dpr) + "px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText("anillo azul = Sol en la Tierra (32')", 7 * dpr, H - 7 * dpr);
    ctx.restore();
  }

  function cellularGranulation(x, y) {
    var v1 = Math.sin(x * 1.7 + Math.cos(y * 1.9)) * Math.cos(y * 1.6 - Math.sin(x * 1.4));
    var v2 = Math.sin(x * 3.9 - y * 2.7) * 0.5;
    return 0.5 + 0.5 * Math.tanh(1.6 * (v1 + 0.45 * v2));
  }

  var api = {
    N_PROF: N_PROF,
    buildRenderPack: buildRenderPack,
    integrateSolarPixelFloat32Sim: integrateSolarPixelFloat32Sim,
    createSkyRenderer: createSkyRenderer,
    drawTelescopeLoupe: drawTelescopeLoupe
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Raytracer = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
