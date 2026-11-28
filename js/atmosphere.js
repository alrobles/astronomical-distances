/* js/atmosphere.js — Geometría estable de cáscara esférica sin cancelación,
 * coeficientes de extinción/dispersión estratificados, anillos de Saturno,
 * órdenes sucesivos de dispersión múltiple con integración exponencial exacta
 * de celda y balance energético independiente (R + T + A + residuo = 1),
 * y ray-marcher físico de referencia para CPU / Canvas 2D / tests en Node. */
(function (root) {
  "use strict";

  var Astro = (typeof module !== "undefined" && module.exports)
    ? require("./astro.js")
    : root.Astro;

  var FOUR_PI = 4.0 * Math.PI;

  var MU6_X = [0.033765242898424, 0.169395306766868, 0.380690406958402, 0.619309593041598, 0.830604693233132, 0.966234757101576];
  var MU6_W = [0.085662246189585, 0.180380786524069, 0.233956967286345, 0.233956967286345, 0.180380786524069, 0.085662246189585];

  function phaseRayleigh(cosGamma) {
    return (3.0 / (16.0 * Math.PI)) * (1.0 + cosGamma * cosGamma);
  }

  function phaseHG(cosGamma, g) {
    var g2 = g * g;
    var denom = Math.max(1e-7, 1.0 + g2 - 2.0 * g * cosGamma);
    return (1.0 - g2) / (FOUR_PI * denom * Math.sqrt(denom));
  }

  function phaseDoubleHG(cosGamma, g1, g2, alpha) {
    return alpha * phaseHG(cosGamma, g1) + (1.0 - alpha) * phaseHG(cosGamma, g2);
  }

  function stableAltitudeKm(tKm, RKm, h0Km, muV) {
    var b = (RKm + h0Km) * muV;
    var u = h0Km * (2.0 * RKm + h0Km) + tKm * (2.0 * b + tKm);
    if (u <= -RKm * RKm) return -RKm;
    return u / (Math.sqrt(RKm * RKm + u) + RKm);
  }

  function raySphereDistancesKm(RKm, h0Km, HKm, muV) {
    var b = (RKm + h0Km) * muV;
    var C = (h0Km - HKm) * (2.0 * RKm + h0Km + HKm);
    var D = b * b - C;
    if (D < 0.0) return null;
    var sqrtD = Math.sqrt(D);
    var q = b >= 0.0 ? (-b - sqrtD) : (-b + sqrtD);
    var t1, t2;
    if (Math.abs(q) < 1e-12) {
      t1 = -sqrtD; t2 = sqrtD;
    } else {
      t1 = q; t2 = C / q;
    }
    return t1 <= t2 ? [t1, t2] : [t2, t1];
  }

  function atmosphereSegmentKm(world, h0Km, muV) {
    var R = world.radiusKm;
    var baseKm = world.lowerDeckKm !== undefined ? world.lowerDeckKm : 0.0;
    var topHits = raySphereDistancesKm(R, h0Km, world.topAltKm, muV);
    if (!topHits || topHits[1] <= 0.0) {
      return { tStart: 0.0, tEnd: 0.0, hitGround: false };
    }
    var tStart = Math.max(0.0, topHits[0]);
    var tEnd = topHits[1];
    var hitGround = false;
    var groundHits = raySphereDistancesKm(R, h0Km, baseKm, muV);
    if (groundHits && groundHits[0] > 1e-7 && groundHits[0] < tEnd) {
      tEnd = groundHits[0];
      hitGround = true;
    }
    return { tStart: tStart, tEnd: Math.max(tStart, tEnd), hitGround: hitGround };
  }

  function erfApprox(x) {
    var sign = x < 0.0 ? -1.0 : 1.0;
    var ax = Math.abs(x);
    var t = 1.0 / (1.0 + 0.3275911 * ax);
    var y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
    return sign * y;
  }

  function layerDensityWeightPerKm(layer, hKm, topAltKm) {
    var base = layer.baseKm || 0.0;
    if (hKm < base || hKm > topAltKm) return 0.0;
    if (layer.kind === "exp") {
      var H = layer.scaleKm;
      var norm = 1.0 - Math.exp(-(topAltKm - base) / H);
      return norm > 0.0 ? Math.exp(-(hKm - base) / H) / (H * norm) : 0.0;
    }
    if (layer.kind === "gauss") {
      var sig = layer.sigmaKm;
      var z = (hKm - layer.centerKm) / sig;
      var normG = Math.sqrt(2.0 * Math.PI) * sig * 0.5 * (
        erfApprox((topAltKm - layer.centerKm) / (Math.SQRT2 * sig)) -
        erfApprox((base - layer.centerKm) / (Math.SQRT2 * sig))
      );
      return normG > 0.0 ? Math.exp(-0.5 * z * z) / normG : 0.0;
    }
    if (layer.kind === "slab") {
      if (hKm < layer.minKm || hKm > layer.maxKm) return 0.0;
      return 1.0 / Math.max(1e-6, layer.maxKm - layer.minKm);
    }
    return 0.0;
  }

  function localOpticalPropsAtKm(world, hKm) {
    var betaExt = [0.0, 0.0, 0.0];
    var betaScaR = [0.0, 0.0, 0.0];
    var betaScaM = [0.0, 0.0, 0.0];
    var g1Num = [0.0, 0.0, 0.0];
    var g2Num = 0.0, alphaNum = 0.0, mieWeight = 0.0;

    var layers = world.layers || [];
    for (var i = 0; i < layers.length; i++) {
      var L = layers[i];
      var w = layerDensityWeightPerKm(L, hKm, world.topAltKm);
      if (w <= 0.0) continue;
      for (var c = 0; c < 3; c++) {
        var bExt = L.tau[c] * w;
        var bSca = bExt * (L.w0 ? L.w0[c] : 0.0);
        betaExt[c] += bExt;
        if (L.mode === "rayleigh") {
          betaScaR[c] += bSca;
        } else if (L.mode === "mie") {
          betaScaM[c] += bSca;
          g1Num[c] += bSca * L.g1[c];
        }
      }
      if (L.mode === "mie") {
        var wAvg = (L.tau[1] * w) * (L.w0 ? L.w0[1] : 1.0);
        mieWeight += wAvg;
        g2Num += wAvg * (L.g2 !== undefined ? L.g2 : -0.2);
        alphaNum += wAvg * (L.alpha !== undefined ? L.alpha : 0.9);
      }
    }

    return {
      betaExt: betaExt,
      betaScaR: betaScaR,
      betaScaM: betaScaM,
      g1: [
        betaScaM[0] > 1e-12 ? g1Num[0] / betaScaM[0] : 0.7,
        betaScaM[1] > 1e-12 ? g1Num[1] / betaScaM[1] : 0.7,
        betaScaM[2] > 1e-12 ? g1Num[2] / betaScaM[2] : 0.7
      ],
      g2: mieWeight > 1e-12 ? g2Num / mieWeight : -0.2,
      alpha: mieWeight > 1e-12 ? alphaNum / mieWeight : 0.9
    };
  }

  /** Profundidad óptica a lo largo de un rayo desde altitud h0Km con coseno cenital mu.
   *  Comprueba SIEMPRE la ocultación por el cuerpo planetario (incluso en mundos sin atmósfera)
   *  y usa muestreo cuadrático concentrado cerca de h0Km para resolver aerosoles bajos. */
  function opticalDepthAlongRay(world, h0Km, mu, nSteps) {
    var seg = atmosphereSegmentKm(world, h0Km, mu);
    if (seg.hitGround) return [1e9, 1e9, 1e9];
    if (!world.layers || world.layers.length === 0) return [0.0, 0.0, 0.0];
    var len = seg.tEnd - seg.tStart;
    if (len <= 0.0) return [0.0, 0.0, 0.0];
    var steps = nSteps || 18;
    var tau = [0.0, 0.0, 0.0];
    for (var s = 0; s < steps; s++) {
      var u0 = s / steps, u1 = (s + 1) / steps;
      var t0 = seg.tStart + len * (0.25 * u0 + 0.75 * u0 * u0);
      var t1 = seg.tStart + len * (0.25 * u1 + 0.75 * u1 * u1);
      var dt = t1 - t0;
      var tm = 0.5 * (t0 + t1);
      var h = stableAltitudeKm(tm, world.radiusKm, h0Km, mu);
      var p = localOpticalPropsAtKm(world, h);
      tau[0] += p.betaExt[0] * dt;
      tau[1] += p.betaExt[1] * dt;
      tau[2] += p.betaExt[2] * dt;
    }
    return tau;
  }

  function saturnRingProfile(rNorm) {
    if (rNorm < 1.235 || rNorm > 2.270) return null;
    var tauN = 0.04;
    var albedo = [0.40, 0.37, 0.32];
    if (rNorm < 1.525) {
      tauN = 0.11 + 0.04 * Math.sin(42.0 * rNorm);
      albedo = [0.32, 0.30, 0.27];
    } else if (rNorm < 1.950) {
      tauN = 1.35 + 0.35 * Math.sin(95.0 * rNorm) + 0.15 * Math.cos(210.0 * rNorm);
      albedo = [0.76, 0.69, 0.52];
    } else if (rNorm >= 2.025) {
      var encke = Math.abs(rNorm - 2.214) < 0.008 ? 0.05 : 1.0;
      tauN = (0.48 + 0.08 * Math.sin(120.0 * rNorm)) * encke;
      albedo = [0.70, 0.64, 0.50];
    }
    return { tauN: Math.max(0.01, tauN), albedo: albedo };
  }

  /** Intersección rayo-plano ecuatorial de Saturno en base local [X=Oeste, Y=Cenit, Z=Sur/Ecuador].
   *  localOffsetKm = [px, py - R, pz], de modo que el punto planetocéntrico es [px, R + localOffsetKm[1], pz].
   *  En latitud norte φ > 0 mirando al sur (+Z), el polo norte apunta a (0, sin φ, -cos φ), por lo que
   *  los anillos se arquean frente al observador en el cielo meridional. */
  function evaluateSaturnRingRay(world, localOffsetKm, rayDir, sunDir, solarIrrRGB) {
    if (!world.hasRings) return { hit: false, transmittance: 1.0, radianceRGB: [0.0, 0.0, 0.0] };
    var latDeg = world.latitudeDeg !== undefined ? world.latitudeDeg : 28.0;
    var lat = latDeg * (Math.PI / 180.0);
    var nx = 0.0, ny = Math.sin(lat), nz = -Math.cos(lat);
    var R = world.radiusKm;
    var p0x = localOffsetKm[0], p0y = R + localOffsetKm[1], p0z = localOffsetKm[2];
    var denom = rayDir[0] * nx + rayDir[1] * ny + rayDir[2] * nz;
    if (Math.abs(denom) < 1e-7) return { hit: false, transmittance: 1.0, radianceRGB: [0.0, 0.0, 0.0] };
    var t = -(p0x * nx + p0y * ny + p0z * nz) / denom;
    if (t <= 0.0) return { hit: false, transmittance: 1.0, radianceRGB: [0.0, 0.0, 0.0] };

    var hx = p0x + t * rayDir[0], hy = p0y + t * rayDir[1], hz = p0z + t * rayDir[2];
    var rHit = Math.sqrt(hx * hx + hy * hy + hz * hz);
    var prof = saturnRingProfile(rHit / R);
    if (!prof) return { hit: false, transmittance: 1.0, radianceRGB: [0.0, 0.0, 0.0] };

    var absMu = Math.abs(denom);
    var T = absMu < 1e-4 ? 0.0 : Math.exp(-prof.tauN / absMu);

    var bSun = hx * sunDir[0] + hy * sunDir[1] + hz * sunDir[2];
    var cSun = rHit * rHit - R * R;
    var inPlanetShadow = (bSun < 0.0) && (bSun * bSun - cSun > 0.0);

    var sunDotN = sunDir[0] * nx + sunDir[1] * ny + sunDir[2] * nz;
    var sunMuRing = Math.abs(sunDotN);
    if (inPlanetShadow || sunMuRing <= 0.0) {
      return { hit: true, transmittance: T, radianceRGB: [0.0, 0.0, 0.0] };
    }
    // Distinguir cara iluminada directa vs transmisión difusa de lámina translúcida
    var sameSide = (denom * sunDotN) < 0.0; // rayo viene del mismo hemisferio que el Sol
    var sheetFactor = sameSide ? (sunMuRing * (1.0 - T)) / Math.PI : (sunMuRing * (1.0 - T) * Math.max(0.18, T)) / Math.PI;
    return {
      hit: true,
      transmittance: T,
      radianceRGB: [
        solarIrrRGB[0] * prof.albedo[0] * sheetFactor,
        solarIrrRGB[1] * prof.albedo[1] * sheetFactor,
        solarIrrRGB[2] * prof.albedo[2] * sheetFactor
      ]
    };
  }

  /** Construye matriz de fase recíproca y doblemente estocástica en pesos (Sinkhorn simétrico)
   *  a partir de cuadratura azimutal exacta de la fase real Rayleigh + Doble-HG (sin truncar Legendre). */
  function buildPhaseMatrix6(wR, wM, g1, g2, alpha) {
    var wTot = wR + wM;
    var fR = wTot > 1e-12 ? wR / wTot : 1.0;
    var fM = 1.0 - fR;

    var nodes = new Array(12);
    var weights = new Array(12);
    for (var k = 0; k < 6; k++) {
      nodes[k] = -MU6_X[5 - k];
      weights[k] = MU6_W[5 - k];
      nodes[6 + k] = MU6_X[k];
      weights[6 + k] = MU6_W[k];
    }

    function azimAvgPhase(muA, muB) {
      var sA = Math.sqrt(Math.max(0.0, 1.0 - muA * muA));
      var sB = Math.sqrt(Math.max(0.0, 1.0 - muB * muB));
      var acc = 0.0, Nphi = 16;
      for (var p = 0; p < Nphi; p++) {
        var phi = ((p + 0.5) / Nphi) * Math.PI;
        var cg = muA * muB + sA * sB * Math.cos(phi);
        var val = fR * phaseRayleigh(cg) + fM * phaseDoubleHG(cg, g1, g2, alpha);
        acc += val;
      }
      // M(μ, μ') normalizada respecto a ∫_{-1}^1 dμ' = 2π * P_azimAvg(μ, μ')
      return (2.0 * Math.PI * acc) / Nphi;
    }

    var mat = new Array(12);
    for (var a = 0; a < 12; a++) {
      mat[a] = new Array(12);
      for (var b = 0; b < 12; b++) mat[a][b] = Math.max(1e-15, azimAvgPhase(nodes[a], nodes[b]));
    }

    // Escalado simétrico de Sinkhorn para garantizar reciprocidad M[a][b] = M[b][a]
    // y conservación exacta por filas Y por columnas: ∑_b w_b M[a][b] = 1 a < 1e-12
    for (var iter = 0; iter < 12; iter++) {
      var scale = new Array(12);
      for (var r = 0; r < 12; r++) {
        var s = 0.0;
        for (var col = 0; col < 12; col++) s += mat[r][col] * weights[col];
        scale[r] = s > 0.0 ? 1.0 / Math.sqrt(s) : 1.0;
      }
      for (var r2 = 0; r2 < 12; r2++) {
        for (var c2 = 0; c2 < 12; c2++) {
          mat[r2][c2] *= scale[r2] * scale[c2];
        }
      }
    }

    return { nodes: nodes, weights: weights, mat: mat, azimAvgPhase: azimAvgPhase };
  }

  /** Hash y silueta de horizonte compartidos entre CPU y GPU para coherencia de ocultación */
  function fract(x) { return x - Math.floor(x); }
  function hash21(px, py) {
    var x = fract(px * 234.34), y = fract(py * 435.345);
    var d = x * (x + 34.23) + y * (y + 34.23);
    x += d; y += d;
    return fract(x * y);
  }
  function noise2(px, py) {
    var ix = Math.floor(px), iy = Math.floor(py);
    var fx = px - ix, fy = py - iy;
    var ux = fx * fx * (3.0 - 2.0 * fx), uy = fy * fy * (3.0 - 2.0 * fy);
    var a = hash21(ix, iy), b = hash21(ix + 1, iy);
    var c = hash21(ix, iy + 1), d = hash21(ix + 1, iy + 1);
    return (a * (1.0 - ux) + b * ux) * (1.0 - uy) + (c * (1.0 - ux) + d * ux) * uy;
  }
  function fbm2(px, py) {
    var v = 0.0, amp = 0.5, x = px, y = py;
    for (var k = 0; k < 5; k++) {
      v += amp * noise2(x, y);
      x = x * 2.03 + 17.1; y = y * 2.03 + 31.7;
      amp *= 0.5;
    }
    return v;
  }

  function horizonRidgeElevRad(world, azRad) {
    var baseKm = world.lowerDeckKm !== undefined ? world.lowerDeckKm : 0.0;
    if ((world.obsAltKm || 0.0) - baseKm > 0.5) return -1.5; // observador en altura (ej. Venus 55 km / 72 km)
    var tType = world.terrainType;
    if (tType === "cloud_sea" || tType === "cloud_deck" || tType === "gas_bands" ||
        tType === "gold_clouds" || tType === "cyan_clouds" || tType === "cobalt_clouds") {
      return -1.5;
    }
    var codeMap = { crater: 0, basalt: 1, earth: 4, mars_regolith: 5, ice_ridges: 7, titan_dunes: 9, pluto_ice: 12 };
    var code = codeMap[tType] !== undefined ? codeMap[tType] : 1;
    var n1 = fbm2(azRad * 3.2 + code * 4.7, 1.3);
    var n2 = fbm2(azRad * 11.0 - code * 2.1, 5.9);
    if (code === 0) {
      // Mercurio: paso despejado cerca de az ≈ 0 (para no bloquear el doble amanecer de 0,56°), flanqueado por murallas
      var notch = 1.0 - 0.85 * Math.exp(-(azRad * azRad) / 0.045);
      var rim = Math.pow(Math.max(0.0, Math.sin(azRad * 2.2 - 0.9)), 3.0) * 0.032;
      return notch * (0.004 + 0.022 * n1 + 0.006 * n2 + rim);
    }
    if (code === 12) return 0.010 + 0.044 * Math.pow(n1, 1.6) + 0.010 * n2;
    if (code === 5)  return 0.005 + 0.022 * n1 + 0.006 * n2;
    if (code === 9)  return 0.004 + 0.014 * Math.sin(azRad * 6.0 + n1 * 2.5) * 0.5 + 0.010 * n1;
    if (code === 7)  return 0.002 + 0.008 * Math.abs(Math.sin(azRad * 14.0 + n1 * 4.0));
    return 0.004 + 0.015 * n1 + 0.004 * n2;
  }

  function starfieldRadianceCPU(dir, psiSun) {
    if (psiSun < 0.02) return [0.0, 0.0, 0.0];
    var sphx = Math.atan2(dir[0], dir[2]);
    var sphy = Math.asin(Math.max(-1.0, Math.min(1.0, dir[1])));
    var cx = Math.floor(sphx * 260.0), cy = Math.floor(sphy * 260.0);
    var fx = fract(sphx * 260.0) - 0.5, fy = fract(sphy * 260.0) - 0.5;
    var h = hash21(cx, cy);
    if (h < 0.986) return [0.0, 0.0, 0.0];
    var jx = hash21(cx + 7.1, cy + 7.1) - 0.5;
    var jy = hash21(cx + 13.7, cy + 13.7) - 0.5;
    var dx = fx - 0.55 * jx, dy = fy - 0.55 * jy;
    var d2 = dx * dx + dy * dy;
    var mag = Math.pow((h - 0.986) / 0.014, 3.0);
    var spot = Math.exp(-d2 * 95.0) * mag * 0.22;
    var m = hash21(cx + 3.3, cy + 3.3);
    return [
      spot * (1.0 * (1.0 - m) + 0.74 * m),
      spot * (0.82 * (1.0 - m) + 0.86 * m),
      spot * (0.65 * (1.0 - m) + 1.0 * m)
    ];
  }

  /** Solver de Órdenes Sucesivos de Dispersión (SOS) con integración exponencial exacta dentro de cada capa
   *  y contabilidad independiente de absorción física A_atm (no tautológica). */
  function solveMultipleScattering(world, rAU, sunElevDeg, sunAzDeg) {
    var geom = Astro.solarGeometry(rAU);
    var baseKm = world.lowerDeckKm !== undefined ? world.lowerDeckKm : 0.0;
    var topKm = world.topAltKm;
    var hObs = Math.max(baseKm, Math.min(topKm, world.obsAltKm || 0.0));
    var elRad = sunElevDeg * (Math.PI / 180.0);
    var azRad = (sunAzDeg || 0.0) * (Math.PI / 180.0);
    var sinEl = Math.sin(elRad), cosEl = Math.cos(elRad);
    var sunVec = [cosEl * Math.sin(azRad), sinEl, cosEl * Math.cos(azRad)];

    var ringSun = evaluateSaturnRingRay(world, [0.0, hObs, 0.0], sunVec, sunVec, [1, 1, 1]);
    var ringTrans = ringSun.hit ? ringSun.transmittance : 1.0;

    if (!world.layers || world.layers.length === 0) {
      var tDir0 = sinEl > 0.0 ? ringTrans : 0.0;
      var dirIrr0 = sinEl > 0.0 ? [
        geom.bandIrradianceRGB[0] * sinEl * tDir0,
        geom.bandIrradianceRGB[1] * sinEl * tDir0,
        geom.bandIrradianceRGB[2] * sinEl * tDir0
      ] : [0.0, 0.0, 0.0];
      var zero6 = [[0,0,0],[0,0,0],[0,0,0],[0,0,0],[0,0,0],[0,0,0]];
      return {
        muNodes: MU6_X,
        directTransRGB: [tDir0, tDir0, tDir0],
        msSkyNodesRGB: zero6,
        msGroundNodesRGB: zero6,
        baseTotalIrrRGB: dirIrr0,
        obsDirectIrrRGB: dirIrr0,
        obsDiffuseIrrRGB: [0.0, 0.0, 0.0],
        energyBudgetRGB: [
          { R: world.groundAlbedo[0], T: 1.0 - world.groundAlbedo[0], A: 0.0, residual: 0.0 },
          { R: world.groundAlbedo[1], T: 1.0 - world.groundAlbedo[1], A: 0.0, residual: 0.0 },
          { R: world.groundAlbedo[2], T: 1.0 - world.groundAlbedo[2], A: 0.0, residual: 0.0 }
        ]
      };
    }

    var mu0Eff = sinEl > 0.03
      ? sinEl
      : (sinEl > -0.10 ? 0.03 * Math.exp((sinEl - 0.03) * 22.0) : 0.0);

    // Estimar tau máximo para elegir malla vertical suficientemente fina (dτ ≲ 0.6 incluso en Venus τ ≈ 35)
    var tauEstMax = 0.0;
    for (var li = 0; li < world.layers.length; li++) {
      var lt = world.layers[li].tau;
      tauEstMax += Math.max(lt[0], lt[1], lt[2]);
    }
    var NZ = tauEstMax > 15.0 ? 72 : (tauEstMax > 4.0 ? 44 : 28);

    // Malla vertical que garantiza obsIdx exacto y al menos 1 celda a cada lado cuando hObs es interior
    var zEdges = new Array(NZ + 1);
    var obsIdx;
    if (hObs <= baseKm + 1e-4) {
      obsIdx = 0;
      for (var iz0 = 0; iz0 <= NZ; iz0++) zEdges[iz0] = baseKm + (topKm - baseKm) * Math.pow(iz0 / NZ, 1.35);
    } else if (hObs >= topKm - 1e-4) {
      obsIdx = NZ;
      for (var iz1 = 0; iz1 <= NZ; iz1++) zEdges[iz1] = baseKm + (topKm - baseKm) * Math.pow(iz1 / NZ, 1.35);
    } else {
      obsIdx = Math.max(2, Math.min(NZ - 2, Math.round(((hObs - baseKm) / (topKm - baseKm)) * NZ)));
      for (var iz2 = 0; iz2 <= obsIdx; iz2++) zEdges[iz2] = baseKm + (hObs - baseKm) * (iz2 / obsIdx);
      for (var iz3 = obsIdx + 1; iz3 <= NZ; iz3++) zEdges[iz3] = hObs + (topKm - hObs) * ((iz3 - obsIdx) / (NZ - obsIdx));
    }

    var propsZ = new Array(NZ);
    for (var j = 0; j < NZ; j++) {
      // Promedio Gauss de 2 puntos dentro de cada celda para capturar capas finas con exactitud
      var zA = zEdges[j] + 0.211324865 * (zEdges[j + 1] - zEdges[j]);
      var zB = zEdges[j] + 0.788675135 * (zEdges[j + 1] - zEdges[j]);
      var pA = localOpticalPropsAtKm(world, zA);
      var pB = localOpticalPropsAtKm(world, zB);
      propsZ[j] = {
        betaExt: [0.5 * (pA.betaExt[0] + pB.betaExt[0]), 0.5 * (pA.betaExt[1] + pB.betaExt[1]), 0.5 * (pA.betaExt[2] + pB.betaExt[2])],
        betaScaR: [0.5 * (pA.betaScaR[0] + pB.betaScaR[0]), 0.5 * (pA.betaScaR[1] + pB.betaScaR[1]), 0.5 * (pA.betaScaR[2] + pB.betaScaR[2])],
        betaScaM: [0.5 * (pA.betaScaM[0] + pB.betaScaM[0]), 0.5 * (pA.betaScaM[1] + pB.betaScaM[1]), 0.5 * (pA.betaScaM[2] + pB.betaScaM[2])],
        g1: [0.5 * (pA.g1[0] + pB.g1[0]), 0.5 * (pA.g1[1] + pB.g1[1]), 0.5 * (pA.g1[2] + pB.g1[2])],
        g2: 0.5 * (pA.g2 + pB.g2),
        alpha: 0.5 * (pA.alpha + pB.alpha)
      };
    }

    var msSkyNodesRGB = [[0,0,0],[0,0,0],[0,0,0],[0,0,0],[0,0,0],[0,0,0]];
    var msGroundNodesRGB = [[0,0,0],[0,0,0],[0,0,0],[0,0,0],[0,0,0],[0,0,0]];
    var directTransRGB = [0.0, 0.0, 0.0];
    var obsDirectIrrRGB = [0.0, 0.0, 0.0];
    var obsDiffuseIrrRGB = [0.0, 0.0, 0.0];
    var baseTotalIrrRGB = [0.0, 0.0, 0.0];
    var energyBudgetRGB = new Array(3);

    for (var c = 0; c < 3; c++) {
      var Ftop = geom.bandIrradianceRGB[c] * ringTrans;
      if (mu0Eff <= 0.0) {
        energyBudgetRGB[c] = { R: 0.0, T: 0.0, A: 1.0, residual: 0.0 };
        continue;
      }

      var dTau = new Array(NZ);
      var w0Layer = new Array(NZ);
      var pmLayer = new Array(NZ);
      var solarSingleVec = new Array(NZ);
      var tauCumTop = new Array(NZ + 1);
      tauCumTop[NZ] = 0.0;

      for (var j2 = NZ - 1; j2 >= 0; j2--) {
        var dz = zEdges[j2 + 1] - zEdges[j2];
        var p = propsZ[j2];
        var dtc = p.betaExt[c] * dz;
        dTau[j2] = dtc;
        tauCumTop[j2] = tauCumTop[j2 + 1] + dtc;
        var bScaTot = p.betaScaR[c] + p.betaScaM[c];
        w0Layer[j2] = p.betaExt[c] > 1e-12 ? Math.min(1.0, bScaTot / p.betaExt[c]) : 0.0;
        var pm = buildPhaseMatrix6(p.betaScaR[c], p.betaScaM[c], p.g1[c], p.g2, p.alpha);
        pmLayer[j2] = pm;

        var sVec = new Array(12);
        var sSum = 0.0;
        for (var inod = 0; inod < 12; inod++) {
          var sv = pm.azimAvgPhase(pm.nodes[inod], -mu0Eff);
          sVec[inod] = sv;
          sSum += sv * pm.weights[inod];
        }
        var invS = sSum > 0.0 ? 1.0 / sSum : 0.5;
        for (var inod2 = 0; inod2 < 12; inod2++) sVec[inod2] *= invS;
        solarSingleVec[j2] = sVec;
      }

      var tDirObs = sinEl > 0.0 ? Math.exp(-tauCumTop[obsIdx] / mu0Eff) : 0.0;
      var tDirGround = Math.exp(-tauCumTop[0] / mu0Eff);
      directTransRGB[c] = tDirObs;
      obsDirectIrrRGB[c] = Ftop * mu0Eff * tDirObs;

      var I1 = makeGrid(NZ + 1, 12);
      var cellMean1 = makeGrid(NZ, 12);
      var absEnergy = 0.0; // energía física absorbida acumulada por unidad de área (W/m²)

      // Absorción física directa del haz solar en todas las capas: ∫ (1 - ω_0) F_top e^{-τ/μ_0} dτ
      for (var ja = 0; ja < NZ; ja++) {
        var fDirectAbsInLayer = Ftop * mu0Eff * (Math.exp(-tauCumTop[ja + 1] / mu0Eff) - Math.exp(-tauCumTop[ja] / mu0Eff));
        absEnergy += (1.0 - w0Layer[ja]) * fDirectAbsInLayer;
      }

      // Orden 1 exacto integrando analíticamente exp(-τ/μ_0) dentro de cada celda [τ_top, τ_top + Δτ]
      sweepSolarFirstOrder(I1, cellMean1);
      absEnergy += accumulateDiffuseAbsorption(cellMean1);

      // Rebote lambertiano en base z = baseKm del haz solar directo (sin dispersión atmosférica aún)
      var albedoG = world.groundAlbedo[c];
      var Ig0 = makeGrid(NZ + 1, 12);
      var cellMeanG0 = makeGrid(NZ, 12);
      var iBounce0 = (albedoG * Ftop * mu0Eff * tDirGround) / Math.PI;
      for (var uDir = 6; uDir < 12; uDir++) {
        var muU = MU6_X[uDir - 6];
        Ig0[0][uDir] = iBounce0;
        for (var jz = 0; jz < NZ; jz++) {
          var xG = dTau[jz] / muU;
          var attG = Math.exp(-xG);
          Ig0[jz + 1][uDir] = Ig0[jz][uDir] * attG;
          cellMeanG0[jz][uDir] = Ig0[jz][uDir] * (xG < 1e-5 ? (1.0 - 0.5 * xG) : (1.0 - attG) / xG);
        }
      }
      absEnergy += accumulateDiffuseAbsorption(cellMeanG0);

      // ImsAtm acumula EXCLUSIVAMENTE dispersión atmosférica de órdenes ≥ 2 (sin el término directo de frontera Ig0
      // cuando el observador mira hacia el suelo cercano, evitando contar el suelo dos veces!)
      var ImsAtm = makeGrid(NZ + 1, 12);
      // ImsFull incluye también Ig0 (para cielo cuando existiera y para observador en altura como Venus 55 km)
      var Iprev = makeGrid(NZ + 1, 12);
      var prevCellMean = makeGrid(NZ, 12);
      addGridInPlace(Iprev, I1, 1.0);
      addGridInPlace(Iprev, Ig0, 1.0);
      addGridInPlace(prevCellMean, cellMean1, 1.0);
      addGridInPlace(prevCellMean, cellMeanG0, 1.0);

      var Inext = makeGrid(NZ + 1, 12);
      var nextCellMean = makeGrid(NZ, 12);
      var MAX_ORDERS = tauCumTop[0] > 15.0 ? 520 : (tauCumTop[0] > 4.0 ? 96 : 36);
      var prevNorm = gridFluxNorm(Iprev);

      for (var ord = 2; ord <= MAX_ORDERS; ord++) {
        sweepDiffuseOrder(Iprev, prevCellMean, Inext, nextCellMean, albedoG);
        var curNorm = gridFluxNorm(Inext);
        var ordAbs = accumulateDiffuseAbsorption(nextCellMean);

        if (ord === MAX_ORDERS && curNorm > 1e-11 * Ftop && prevNorm > curNorm * 1.00005) {
          var ratio = Math.min(0.9995, curNorm / prevNorm);
          var tailMul = 1.0 / (1.0 - ratio);
          addGridInPlace(ImsAtm, Inext, tailMul);
          absEnergy += ordAbs * tailMul;
        } else {
          addGridInPlace(ImsAtm, Inext, 1.0);
          absEnergy += ordAbs;
        }
        if (curNorm < 1e-8 * Ftop) break;
        var tG = Iprev; Iprev = Inext; Inext = tG;
        var tM = prevCellMean; prevCellMean = nextCellMean; nextCellMean = tM;
        prevNorm = curNorm;
      }

      // En obsIdx:
      // - Mirando arriba (0..5): Ig0 es 0 de todos modos, así que ImsAtm[obsIdx][5-m] es exacto.
      // - Mirando abajo (6..11): si el rayo NO toca suelo (ej. Venus 55 km mirando a -2°), o si obsIdx > 0,
      //   la radiancia ascendente completa en hObs es I1[obsIdx][6+m] + Ig0[obsIdx][6+m] + ImsAtm[obsIdx][6+m].
      //   Guardamos por separado la radiancia atmosférica pura ascendente (sin rebote directo del suelo cuando obsIdx == 0)
      //   y el flujo total en la base z = baseKm para que el sombreador de suelo aplique Tview * L_base UNA SOLA VEZ.
      for (var m = 0; m < 6; m++) {
        msSkyNodesRGB[m][c] = Math.max(0.0, ImsAtm[obsIdx][5 - m]);
        msGroundNodesRGB[m][c] = Math.max(0.0, ImsAtm[obsIdx][6 + m]);
      }

      directTransRGB[c] = tDirObs * ringTrans;

      var fDifObs = 0.0;
      for (var m2 = 0; m2 < 6; m2++) {
        var muD = MU6_X[5 - m2], wD = MU6_W[5 - m2];
        fDifObs += 2.0 * Math.PI * (I1[obsIdx][m2] + ImsAtm[obsIdx][m2]) * muD * wD;
      }
      obsDiffuseIrrRGB[c] = fDifObs;

      var FupTop = 0.0;
      var FdownBase = Ftop * mu0Eff * tDirGround;
      for (var m3 = 0; m3 < 6; m3++) {
        var muN = MU6_X[m3], wN = MU6_W[m3];
        FupTop += 2.0 * Math.PI * (I1[NZ][6 + m3] + Ig0[NZ][6 + m3] + ImsAtm[NZ][6 + m3]) * muN * wN;
        var muB = MU6_X[5 - m3], wB = MU6_W[5 - m3];
        FdownBase += 2.0 * Math.PI * (I1[0][m3] + ImsAtm[0][m3]) * muB * wB;
      }
      baseTotalIrrRGB[c] = FdownBase;

      var Fin = Ftop * mu0Eff;
      var Rcol = FupTop / Fin;
      var TnetGround = (FdownBase * (1.0 - albedoG)) / Fin;
      var AatmIndep = absEnergy / Fin;
      var residual = 1.0 - (Rcol + TnetGround + AatmIndep);
      energyBudgetRGB[c] = {
        R: Rcol,
        T: TnetGround,
        A: AatmIndep,
        sum: Rcol + TnetGround + AatmIndep,
        residual: residual
      };
    }

    function sweepSolarFirstOrder(outG, outCellMean) {
      zeroGrid(outG);
      zeroGrid(outCellMean);
      // Descendente (0..5): I(τ_bot) = I(τ_top) e^{-Δτ/μ} + J_0 ∫_0^{Δτ} e^{-t/μ_0} e^{-(Δτ - t)/μ} dt / μ
      for (var jz = NZ - 1; jz >= 0; jz--) {
        var dtc = dTau[jz];
        var w0 = w0Layer[jz];
        var sVec = solarSingleVec[jz];
        var expTop0 = Math.exp(-tauCumTop[jz + 1] / mu0Eff);
        var qBase = w0 * (Ftop / (2.0 * Math.PI)) * expTop0;

        for (var idir = 0; idir < 6; idir++) {
          var mu = MU6_X[5 - idir];
          var x = dtc / mu, x0 = dtc / mu0Eff;
          var att = Math.exp(-x);
          var srcExit, srcMean;
          if (dtc < 1e-12) {
            srcExit = 0.0; srcMean = 0.0;
          } else if (Math.abs(mu - mu0Eff) < 1e-6 * mu0Eff) {
            srcExit = qBase * sVec[idir] * x * att;
            var intSame = x < 1e-4 ? (0.5 * x * x) : (1.0 - att * (1.0 + x));
            srcMean = qBase * sVec[idir] * (intSame / x);
          } else {
            var exp0 = Math.exp(-x0);
            var fac = mu0Eff / (mu0Eff - mu);
            srcExit = qBase * sVec[idir] * fac * (exp0 - att);
            // Media exacta de I_part(t) en t ∈ [0, Δτ]:
            var term0 = x0 < 1e-5 ? (1.0 - 0.5 * x0) : (1.0 - exp0) / x0;
            var termM = x < 1e-5 ? (1.0 - 0.5 * x) : (1.0 - att) / x;
            srcMean = qBase * sVec[idir] * fac * (term0 - termM);
          }
          var iIn = outG[jz + 1][idir];
          outG[jz][idir] = iIn * att + srcExit;
          var homMean = iIn * (x < 1e-5 ? (1.0 - 0.5 * x) : (1.0 - att) / x);
          outCellMean[jz][idir] = homMean + srcMean;
        }
      }

      // Ascendente (6..11): I(τ_top) = I(τ_bot) e^{-Δτ/μ} + J_0 ∫_0^{Δτ} e^{-t/μ_0} e^{-t/μ} dt / μ
      for (var jz2 = 0; jz2 < NZ; jz2++) {
        var dtc2 = dTau[jz2];
        var w02 = w0Layer[jz2];
        var sVec2 = solarSingleVec[jz2];
        var expTop2 = Math.exp(-tauCumTop[jz2 + 1] / mu0Eff);
        var qBase2 = w02 * (Ftop / (2.0 * Math.PI)) * expTop2;

        for (var udir = 6; udir < 12; udir++) {
          var mu2 = MU6_X[udir - 6];
          var x2 = dtc2 / mu2, x02 = dtc2 / mu0Eff;
          var att2 = Math.exp(-x2);
          var sumRate = x2 + x02;
          var oneMinusSum = sumRate < 1e-5 ? sumRate * (1.0 - 0.5 * sumRate) : (1.0 - Math.exp(-sumRate));
          var facU = mu0Eff / (mu0Eff + mu2);
          var srcExit2 = dtc2 < 1e-12 ? 0.0 : qBase2 * sVec2[udir] * facU * oneMinusSum;

          var iIn2 = outG[jz2][udir];
          outG[jz2 + 1][udir] = iIn2 * att2 + srcExit2;
          // Media exacta sobre t ∈ [0, Δτ] para I(t) ascendente:
          var term0U = x02 < 1e-5 ? (1.0 - 0.5 * x02) : (1.0 - Math.exp(-x02)) / x02;
          var termMU = x2 < 1e-5 ? (1.0 - 0.5 * x2) : (1.0 - att2) / x2;
          var srcMean2 = dtc2 < 1e-12 ? 0.0 : qBase2 * sVec2[udir] * facU * (term0U - Math.exp(-x02) * termMU);
          var homMean2 = iIn2 * termMU;
          outCellMean[jz2][udir] = homMean2 + srcMean2;
        }
      }
    }

    function sweepDiffuseOrder(prevG, prevMean, nextG, nextMean, albG) {
      zeroGrid(nextG);
      zeroGrid(nextMean);
      var Jlayer = new Array(NZ);
      for (var jz = 0; jz < NZ; jz++) {
        var pm = pmLayer[jz];
        var w0 = w0Layer[jz];
        var jArr = new Array(12);
        if (w0 <= 1e-12) {
          for (var d0 = 0; d0 < 12; d0++) jArr[d0] = 0.0;
        } else {
          for (var dOut = 0; dOut < 12; dOut++) {
            var acc = 0.0;
            var row = pm.mat[dOut];
            for (var dIn = 0; dIn < 12; dIn++) {
              acc += row[dIn] * pm.weights[dIn] * prevMean[jz][dIn];
            }
            jArr[dOut] = w0 * acc;
          }
        }
        Jlayer[jz] = jArr;
      }

      for (var jzD = NZ - 1; jzD >= 0; jzD--) {
        var dtD = dTau[jzD];
        for (var idir = 0; idir < 6; idir++) {
          var mu = MU6_X[5 - idir];
          var x = dtD / mu;
          var att = Math.exp(-x);
          var oneMinusAtt = x < 1e-5 ? x * (1.0 - 0.5 * x) : (1.0 - att);
          var avgFac = x < 1e-5 ? (1.0 - 0.5 * x) : oneMinusAtt / x;
          var S = Jlayer[jzD][idir];
          var iIn = nextG[jzD + 1][idir];
          nextG[jzD][idir] = iIn * att + S * oneMinusAtt;
          nextMean[jzD][idir] = S + (iIn - S) * avgFac;
        }
      }

      var downFluxPrev = 0.0;
      for (var id2 = 0; id2 < 6; id2++) {
        downFluxPrev += 2.0 * Math.PI * prevG[0][id2] * MU6_X[5 - id2] * MU6_W[5 - id2];
      }
      var iBounce = (albG * downFluxPrev) / Math.PI;
      for (var u0 = 6; u0 < 12; u0++) nextG[0][u0] = iBounce;

      for (var jzU = 0; jzU < NZ; jzU++) {
        var dtU = dTau[jzU];
        for (var udir = 6; udir < 12; udir++) {
          var mu2 = MU6_X[udir - 6];
          var x2 = dtU / mu2;
          var att2 = Math.exp(-x2);
          var oneMinusAtt2 = x2 < 1e-5 ? x2 * (1.0 - 0.5 * x2) : (1.0 - att2);
          var avgFac2 = x2 < 1e-5 ? (1.0 - 0.5 * x2) : oneMinusAtt2 / x2;
          var S2 = Jlayer[jzU][udir];
          var iIn2 = nextG[jzU][udir];
          nextG[jzU + 1][udir] = iIn2 * att2 + S2 * oneMinusAtt2;
          nextMean[jzU][udir] = S2 + (iIn2 - S2) * avgFac2;
        }
      }
    }

    function accumulateDiffuseAbsorption(cellMeanGrid) {
      // Absorción difusa integrada en todas las capas: ∑_j (1 - ω_0,j) Δτ_j ∫_{4π} I_mean,j dΩ
      var tot = 0.0;
      for (var jz = 0; jz < NZ; jz++) {
        var oneMinusW = 1.0 - w0Layer[jz];
        if (oneMinusW <= 0.0 || dTau[jz] <= 0.0) continue;
        var pm = pmLayer[jz];
        var j4pi = 0.0;
        for (var d = 0; d < 12; d++) j4pi += 2.0 * Math.PI * cellMeanGrid[jz][d] * pm.weights[d];
        tot += oneMinusW * dTau[jz] * j4pi;
      }
      return tot;
    }

    return {
      muNodes: MU6_X,
      directTransRGB: directTransRGB,
      msSkyNodesRGB: msSkyNodesRGB,
      msGroundNodesRGB: msGroundNodesRGB,
      baseTotalIrrRGB: baseTotalIrrRGB,
      obsDirectIrrRGB: obsDirectIrrRGB,
      obsDiffuseIrrRGB: obsDiffuseIrrRGB,
      energyBudgetRGB: energyBudgetRGB
    };
  }

  function makeGrid(rows, cols) {
    var g = new Array(rows);
    for (var r = 0; r < rows; r++) {
      var a = new Array(cols);
      for (var k = 0; k < cols; k++) a[k] = 0.0;
      g[r] = a;
    }
    return g;
  }

  function zeroGrid(g) {
    for (var r = 0; r < g.length; r++) {
      var row = g[r];
      for (var k = 0; k < row.length; k++) row[k] = 0.0;
    }
  }

  function addGridInPlace(dst, src, scale) {
    for (var r = 0; r < dst.length; r++) {
      var dr = dst[r], sr = src[r];
      for (var k = 0; k < dr.length; k++) dr[k] += sr[k] * scale;
    }
  }

  function gridFluxNorm(g) {
    var acc = 0.0;
    for (var r = 0; r < g.length; r++) {
      var row = g[r];
      for (var k = 0; k < 12; k++) acc += Math.abs(row[k]);
    }
    return acc;
  }

  function interpMu6RGB(nodesRGB, absMu) {
    var m = Math.max(0.0, Math.min(1.0, absMu));
    if (m <= MU6_X[0]) return nodesRGB[0].slice();
    if (m >= MU6_X[5]) return nodesRGB[5].slice();
    for (var k = 0; k < 5; k++) {
      if (m <= MU6_X[k + 1]) {
        var u = (m - MU6_X[k]) / (MU6_X[k + 1] - MU6_X[k]);
        return [
          nodesRGB[k][0] * (1.0 - u) + nodesRGB[k + 1][0] * u,
          nodesRGB[k][1] * (1.0 - u) + nodesRGB[k + 1][1] * u,
          nodesRGB[k][2] * (1.0 - u) + nodesRGB[k + 1][2] * u
        ];
      }
    }
    return nodesRGB[5].slice();
  }

  /** Ray-marcher físico de referencia en CPU unificado con WebGL2 */
  function traceSkyRayRGB(world, state, viewDir, pixelFootprint) {
    var geom = state.geom || Astro.solarGeometry(state.rAU);
    var sunElDeg = state.sunElevDeg !== undefined ? state.sunElevDeg : 22.0;
    var sunAzDeg = state.sunAzDeg || 0.0;
    var ms = state.ms || solveMultipleScattering(world, state.rAU, sunElDeg, sunAzDeg);
    var sunDir = state.sunDir;
    if (!sunDir) {
      var er = sunElDeg * (Math.PI / 180.0), ar = sunAzDeg * (Math.PI / 180.0);
      sunDir = [Math.cos(er) * Math.sin(ar), Math.sin(er), Math.cos(er) * Math.cos(ar)];
    }

    var baseKm = world.lowerDeckKm !== undefined ? world.lowerDeckKm : 0.0;
    var h0 = Math.max(baseKm + 0.0015, world.obsAltKm || 0.0017);
    var R = world.radiusKm;

    var muV = viewDir[1];
    var azView = Math.atan2(viewDir[0], viewDir[2]);
    var elevView = Math.asin(Math.max(-1.0, Math.min(1.0, muV)));
    var ridge = horizonRidgeElevRad(world, azView);
    var hitRidge = elevView <= ridge;

    var seg = atmosphereSegmentKm(world, h0, muV);
    var hitGround = seg.hitGround || hitRidge;
    var tStart = seg.tStart;
    var tEnd = (!seg.hitGround && hitRidge) ? Math.min(seg.tEnd, 18.0) : seg.tEnd;

    var cosGamma = Math.max(-1.0, Math.min(1.0,
      viewDir[0] * sunDir[0] + viewDir[1] * sunDir[1] + viewDir[2] * sunDir[2]
    ));
    var psi = Astro.angularSeparation(viewDir, sunDir);

    var L1 = [0.0, 0.0, 0.0];
    var Tview = [1.0, 1.0, 1.0];

    if (world.layers && world.layers.length > 0 && tEnd > tStart) {
      var NSTEPS = Math.abs(muV) < 0.16 ? 28 : 20;
      var totalLen = tEnd - tStart;
      var pR = phaseRayleigh(cosGamma);

      for (var i = 0; i < NSTEPS; i++) {
        var s0 = i / NSTEPS, s1 = (i + 1) / NSTEPS;
        var t0 = tStart + totalLen * (0.35 * s0 + 0.65 * s0 * s0);
        var t1 = tStart + totalLen * (0.35 * s1 + 0.65 * s1 * s1);
        var dt = t1 - t0;
        var tm = 0.5 * (t0 + t1);

        var hm = stableAltitudeKm(tm, R, h0, muV);
        var props = localOpticalPropsAtKm(world, hm);

        var px = tm * viewDir[0], py = (R + h0) + tm * viewDir[1], pz = tm * viewDir[2];
        var pNorm = Math.sqrt(px * px + py * py + pz * pz);
        var muSunLocal = (px * sunDir[0] + py * sunDir[1] + pz * sunDir[2]) / pNorm;

        var tauSun = opticalDepthAlongRay(world, hm, muSunLocal, 12);
        var ringCheck = world.hasRings
          ? evaluateSaturnRingRay(world, [px, py - R, pz], sunDir, sunDir, [1, 1, 1])
          : null;
        var tRingSun = (ringCheck && ringCheck.hit) ? ringCheck.transmittance : 1.0;

        for (var c = 0; c < 3; c++) {
          var bExt = props.betaExt[c];
          var dTauSeg = bExt * dt;
          var segTrans = Math.exp(-dTauSeg);
          if (tauSun[c] < 80.0 && bExt > 1e-12) {
            var pM = phaseDoubleHG(cosGamma, props.g1[c], props.g2, props.alpha);
            var jSca = (props.betaScaR[c] * pR + props.betaScaM[c] * pM) *
                       geom.bandIrradianceRGB[c] * tRingSun * Math.exp(-tauSun[c]);
            var integFactor = dTauSeg < 1e-5 ? dt * (1.0 - 0.5 * dTauSeg) : (1.0 - segTrans) / bExt;
            L1[c] += Tview[c] * jSca * integFactor;
          }
          Tview[c] *= segTrans;
        }
      }
    }

    var Lms = (muV < 0.0)
      ? interpMu6RGB(ms.msGroundNodesRGB, Math.abs(muV))
      : interpMu6RGB(ms.msSkyNodesRGB, Math.abs(muV));

    if (hitGround) {
      // Si el observador está cerca del suelo, atenuar el tramo atmosférico corto por (1 - Tview) y sumar Tview * L_base UNA sola vez
      var nearSurf = (h0 - baseKm) < 0.5;
      var gAlb = world.groundAlbedo;
      var baseIrr = nearSurf
        ? [ms.obsDirectIrrRGB[0] + ms.obsDiffuseIrrRGB[0], ms.obsDirectIrrRGB[1] + ms.obsDiffuseIrrRGB[1], ms.obsDirectIrrRGB[2] + ms.obsDiffuseIrrRGB[2]]
        : ms.baseTotalIrrRGB;
      var outG = [0.0, 0.0, 0.0];
      for (var cg = 0; cg < 3; cg++) {
        var msContrib = nearSurf ? Lms[cg] * (1.0 - Tview[cg]) : Lms[cg];
        var lSurf = (gAlb[cg] * baseIrr[cg]) / Math.PI;
        outG[cg] = L1[cg] + msContrib + Tview[cg] * lSurf;
      }
      return outG;
    }

    var Ltot = [L1[0] + Lms[0], L1[1] + Lms[1], L1[2] + Lms[2]];

    if (world.hasStarsDaytime) {
      var st = starfieldRadianceCPU(viewDir, psi);
      Ltot[0] += Tview[0] * st[0];
      Ltot[1] += Tview[1] * st[1];
      Ltot[2] += Tview[2] * st[2];
    }

    var ringViewTrans = 1.0;
    if (world.hasRings) {
      var rEval = evaluateSaturnRingRay(world, [0.0, h0, 0.0], viewDir, sunDir, geom.bandIrradianceRGB);
      if (rEval.hit) {
        ringViewTrans = rEval.transmittance;
        Ltot[0] += Tview[0] * rEval.radianceRGB[0];
        Ltot[1] += Tview[1] * rEval.radianceRGB[1];
        Ltot[2] += Tview[2] * rEval.radianceRGB[2];
      }
    }

    var sunRidge = horizonRidgeElevRad(world, Math.atan2(sunDir[0], sunDir[2]));
    var sunCenterEl = Math.asin(Math.max(-1.0, Math.min(1.0, sunDir[1])));
    var sunVisFrac = Math.max(0.0, Math.min(1.0, 0.5 + (sunCenterEl - sunRidge) / Math.max(1e-5, 2.0 * geom.alphaRad)));
    var effSunMu = sunVisFrac > 0.0
      ? Math.sin(Math.max(sunCenterEl, Math.max(0.0005, sunRidge + 0.25 * geom.alphaRad)))
      : sunDir[1];

    var tauDirectSun = opticalDepthAlongRay(world, h0, effSunMu, 16);
    var ringSunDirect = world.hasRings
      ? evaluateSaturnRingRay(world, [0.0, h0, 0.0], sunDir, sunDir, [1, 1, 1])
      : null;
    var ringTransSun = (ringSunDirect && ringSunDirect.hit) ? ringSunDirect.transmittance : 1.0;

    var tSunHalo = [
      (tauDirectSun[0] > 80.0 ? 0.0 : Math.exp(-tauDirectSun[0])) * ringTransSun * sunVisFrac,
      (tauDirectSun[1] > 80.0 ? 0.0 : Math.exp(-tauDirectSun[1])) * ringTransSun * sunVisFrac,
      (tauDirectSun[2] > 80.0 ? 0.0 : Math.exp(-tauDirectSun[2])) * ringTransSun * sunVisFrac
    ];
    var tSunDisk = [
      (tauDirectSun[0] > 80.0 ? 0.0 : Math.exp(-tauDirectSun[0])) * ringViewTrans,
      (tauDirectSun[1] > 80.0 ? 0.0 : Math.exp(-tauDirectSun[1])) * ringViewTrans,
      (tauDirectSun[2] > 80.0 ? 0.0 : Math.exp(-tauDirectSun[2])) * ringViewTrans
    ];

    if (world.hasCorona && psi > geom.alphaRad && psi < geom.alphaRad * 16.0 && sunVisFrac > 0.05) {
      var rhoC = psi / geom.alphaRad;
      var streamer = 1.0 + 0.38 * Math.cos(2.0 * Math.atan2(viewDir[0] - sunDir[0], viewDir[1] - sunDir[1]));
      var kCorona = 2.2e-6 * Math.pow(rhoC, -2.35) * streamer * geom.centralRadianceRGB[1] * sunVisFrac;
      Ltot[0] += Tview[0] * kCorona * 1.03;
      Ltot[1] += Tview[1] * kCorona * 1.00;
      Ltot[2] += Tview[2] * kCorona * 0.95;
    }

    var eta = Astro.OCULAR_HALO_FRAC;
    var Ldir = [0.0, 0.0, 0.0];
    if (pixelFootprint) {
      if (sunVisFrac > 0.0) {
        Ldir = Astro.integrateSolarPixelTangentRGB(
          pixelFootprint.u0, pixelFootprint.u1,
          pixelFootprint.v0, pixelFootprint.v1,
          pixelFootprint.su, pixelFootprint.sv,
          geom,
          true
        );
        Ldir[0] *= sunVisFrac; Ldir[1] *= sunVisFrac; Ldir[2] *= sunVisFrac;
      }
    } else if (psi < geom.alphaRad && !hitRidge) {
      var lf = Astro.limbFactorRGB(Math.sin(psi) / geom.sinAlpha);
      Ldir = [
        geom.centralRadianceRGB[0] * lf[0],
        geom.centralRadianceRGB[1] * lf[1],
        geom.centralRadianceRGB[2] * lf[2]
      ];
    }

    var psf = Astro.ocularHaloPSF(psi);
    for (var cs = 0; cs < 3; cs++) {
      Ltot[cs] += (1.0 - eta) * Ldir[cs] * tSunDisk[cs] + eta * geom.bandIrradianceRGB[cs] * tSunHalo[cs] * psf;
    }

    return Ltot;
  }

  var api = {
    MU6_X: MU6_X,
    MU6_W: MU6_W,
    phaseRayleigh: phaseRayleigh,
    phaseHG: phaseHG,
    phaseDoubleHG: phaseDoubleHG,
    stableAltitudeKm: stableAltitudeKm,
    raySphereDistancesKm: raySphereDistancesKm,
    atmosphereSegmentKm: atmosphereSegmentKm,
    layerDensityWeightPerKm: layerDensityWeightPerKm,
    localOpticalPropsAtKm: localOpticalPropsAtKm,
    opticalDepthAlongRay: opticalDepthAlongRay,
    saturnRingProfile: saturnRingProfile,
    evaluateSaturnRingRay: evaluateSaturnRingRay,
    horizonRidgeElevRad: horizonRidgeElevRad,
    solveMultipleScattering: solveMultipleScattering,
    interpMu6RGB: interpMu6RGB,
    traceSkyRayRGB: traceSkyRayRGB
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Atmosphere = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
