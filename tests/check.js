// tests/check.js — Verificación exhaustiva v2.0 (incluidas puertas de regresión Ronda V2-3):
// astrofísica IAU, geometría sin cancelación, paridad GPU float32 vs CPU float64, cierre
// energético, base espectral ADL2 (escala radiométrica, nh*ns <= 256, teselas de Venus por
// altitud), DEMs reales NASA PDS / USGS (cotas conservadoras de penumbra en Plutón, ocultación
// en probePixel e idempotencia), panoramas 360° HDR Dual-WebP e higiene del repositorio.
"use strict";

var fs = require("fs");
var path = require("path");
var zlib = require("zlib");
var Astro = require("../js/astro.js");
var Atm = require("../js/atmosphere.js");
var ADL = require("../js/adl_loader.js");
var RT = require("../js/raytracer.js");

var fail = 0, pass = 0;
function ok(cond, msg) {
  console.log((cond ? "✓ " : "✗ ") + msg);
  if (cond) pass++; else fail++;
}
function near(a, b, tol) { return Math.abs(a - b) <= tol; }
function rel(a, b) { return Math.abs(a - b) / Math.max(1e-30, Math.abs(b)); }

function readGunzipArrayBuffer(filePath) {
  var raw = zlib.gunzipSync(fs.readFileSync(filePath));
  return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
}

console.log("\n── 1. Fotometría solar, ley 1/r² e invariancia de radiancia superficial (Liouville) ──");
{
  var g1 = Astro.solarGeometry(1.0);
  var g2 = Astro.solarGeometry(2.0);
  var gMerc = Astro.solarGeometry(Astro.orbitalDistanceAU(0.387098, 0.205630, 0.0));
  var gNep = Astro.solarGeometry(30.069);
  var gPlu = Astro.solarGeometry(39.482);

  ok(Astro.WORLDS.length === 13, "Catálogo completo: " + Astro.WORLDS.length + " escenarios planetarios (incluidos Venus 0/55/72 km, Europa y Titán)");
  ok(Astro.WORLDS.every(function (w) { return w.station && w.station.profileId && w.station.pdsId; }),
     "Los 13 escenarios incluyen metadatos de estación científica y procedencia abierta");
  ok(near(g1.thetaArcmin, 31.99, 0.15), "Tierra 1 au: θ_☉ = " + g1.thetaArcmin.toFixed(2) + "' (~32,0')");
  ok(near(gMerc.thetaDeg, 1.729, 0.015), "Mercurio perihelio (0,3075 au): θ_☉ = " + gMerc.thetaDeg.toFixed(3) + "° (~1,729°)");
  ok(near(gNep.thetaArcmin, 1.063, 0.02), "Neptuno (30,07 au): θ_☉ = " + gNep.thetaArcmin.toFixed(3) + "' (~1,06')");
  ok(near(gPlu.thetaArcmin, 0.810, 0.02), "Plutón media (39,48 au): θ_☉ = " + gPlu.thetaArcmin.toFixed(3) + "' (~0,81')");
  ok(rel(g2.irradianceWm2, g1.irradianceWm2 * 0.25) < 1e-12, "Ley 1/r² exacta: F(2 au) = F(1 au) / 4 = " + g2.irradianceWm2.toFixed(2) + " W/m²");
  ok(rel(g2.centralRadianceRGB[0], g1.centralRadianceRGB[0]) < 1e-12 &&
     rel(gPlu.centralRadianceRGB[1], gMerc.centralRadianceRGB[1]) < 1e-12,
     "Teorema de Liouville: I_☉,centro en Plutón y en Mercurio son idénticas en vacío");

  for (var c = 0; c < 3; c++) {
    var fCheck = Math.PI * g2.sinAlpha * g2.sinAlpha * g2.centralRadianceRGB[c] * (1.0 - Astro.LIMB_U_RGB[c] / 3.0);
    ok(rel(fCheck, g2.bandIrradianceRGB[c]) < 1e-12,
       "Normalización Neckel & Labs canal " + Astro.WAVELENGTHS_NM[c] + " nm: π x² I_c (1 − u/3) = F_⊥");
  }

  var gFar = Astro.solarGeometry(10000.0);
  ok(rel(gFar.solidAngleSr, Math.PI * gFar.sinAlpha * gFar.sinAlpha) < 1e-9, "Ángulo sólido racionalizado sin cancelación a 10 000 au");
}

console.log("\n── 2. Integrador sub-píxel y fuera de eje: paridad float64 (CPU) y float32 (GPU GLSL) ──");
{
  var tiny = 4.848136811e-8;
  var sep = Astro.angularSeparation([0.0, 0.0, 1.0], [Math.sin(tiny), 0.0, Math.cos(tiny)]);
  ok(rel(sep, tiny) < 1e-7, "angularSeparation recupera 0,01\" con error relativo " + rel(sep, tiny).toExponential(2));

  var gPluto = Astro.solarGeometry(39.482);
  var gNeptune = Astro.solarGeometry(30.069);
  var pxHalf = 0.0006;
  var cpuPlu = Astro.integrateSolarPixelTangentRGB(-pxHalf, pxHalf, -pxHalf, pxHalf, 0.0, 0.0, gPluto, true);
  var gpuPlu = RT.integrateSolarPixelFloat32Sim(-pxHalf, pxHalf, -pxHalf, pxHalf, [0.0, 0.0, 1.0], gPluto.sinAlpha, gPluto.centralRadianceRGB, Astro.LIMB_U_RGB);
  var cpuNep = Astro.integrateSolarPixelTangentRGB(-pxHalf, pxHalf, -pxHalf, pxHalf, 0.0, 0.0, gNeptune, true);
  var gpuNep = RT.integrateSolarPixelFloat32Sim(-pxHalf, pxHalf, -pxHalf, pxHalf, [0.0, 0.0, 1.0], gNeptune.sinAlpha, gNeptune.centralRadianceRGB, Astro.LIMB_U_RGB);

  ok(gpuPlu[0] > 0.0 && rel(gpuPlu[0], cpuPlu[0]) < 0.005,
     "Regresión float32 GPU en Plutón: fotosfera viva (" + gpuPlu[0].toFixed(0) + " vs CPU " + cpuPlu[0].toFixed(0) + ", desvío " + (rel(gpuPlu[0], cpuPlu[0]) * 100).toFixed(3) + " %)");
  ok(gpuNep[0] > 0.0 && rel(gpuNep[0], cpuNep[0]) < 0.005,
     "Regresión float32 GPU en Neptuno: fotosfera viva (" + gpuNep[0].toFixed(0) + " vs CPU " + cpuNep[0].toFixed(0) + ", desvío " + (rel(gpuNep[0], cpuNep[0]) * 100).toFixed(3) + " %)");

  var offSu = 0.65, offSv = 0.80;
  var fovRad = 52.0 * Math.PI / 180.0;
  var stepU = 2.0 * Math.tan(0.5 * fovRad) / 960.0;
  var fluxesOffAxis = [], fluxesOffAxisF32 = [];
  for (var shift = 0; shift <= 8; shift++) {
    var su = offSu + (shift * 0.17) * stepU;
    var sv = offSv + (shift * 0.11) * stepU;
    var sNorm = Math.hypot(su, sv, 1.0);
    var sunCam = [su / sNorm, sv / sNorm, 1.0 / sNorm];
    var ix0 = Math.floor(su / stepU), iy0 = Math.floor(sv / stepU);
    var sumFluxR = 0.0, sumFluxRF32 = 0.0;
    for (var ix = ix0 - 3; ix <= ix0 + 3; ix++) {
      for (var iy = iy0 - 3; iy <= iy0 + 3; iy++) {
        var u0 = ix * stepU, u1 = (ix + 1) * stepU;
        var v0 = iy * stepU, v1 = (iy + 1) * stepU;
        var omExact = Astro.rectPixelSolidAngleSr(u0, u1, v0, v1);
        var Lpix = Astro.integrateSolarPixelTangentRGB(u0, u1, v0, v1, su, sv, gPluto, true);
        var Lpix32 = RT.integrateSolarPixelFloat32Sim(u0, u1, v0, v1, sunCam, gPluto.sinAlpha, gPluto.centralRadianceRGB, Astro.LIMB_U_RGB);
        sumFluxR += Lpix[0] * omExact;
        sumFluxRF32 += Lpix32[0] * omExact;
      }
    }
    fluxesOffAxis.push(sumFluxR);
    fluxesOffAxisF32.push(sumFluxRF32);
  }
  var minFO = Math.min.apply(null, fluxesOffAxis), maxFO = Math.max.apply(null, fluxesOffAxis);
  var spreadOff = (maxFO - minFO) / gPluto.bandIrradianceRGB[0];
  ok(spreadOff < 0.002 && rel(0.5 * (minFO + maxFO), gPluto.bandIrradianceRGB[0]) < 0.002,
     "Plutón sub-píxel FUERA DE EJE float64 (su=0,65, sv=0,80): variación = " + (spreadOff * 100).toFixed(4) + " %, flujo = " + (0.5 * (minFO + maxFO)).toFixed(4) + " W/m²");

  var minF32 = Math.min.apply(null, fluxesOffAxisF32), maxF32 = Math.max.apply(null, fluxesOffAxisF32);
  var spreadF32 = (maxF32 - minF32) / gPluto.bandIrradianceRGB[0];
  ok(spreadF32 < 0.004 && rel(0.5 * (minF32 + maxF32), gPluto.bandIrradianceRGB[0]) < 0.004,
     "Plutón sub-píxel FUERA DE EJE float32 GPU (su=0,65, sv=0,80): variación = " + (spreadF32 * 100).toFixed(4) + " %, flujo = " + (0.5 * (minF32 + maxF32)).toFixed(4) + " W/m²");

  var gMercEdge = Astro.solarGeometry(0.3075);
  var edgeHit = Astro.integrateSolarPixelTangentRGB(1.0303, 1.0306, -0.0002, 0.0002, 1.0, 0.0, gMercEdge, false);
  ok(edgeHit[0] > 1e5, "Borde cónico proyectado en su=1 (Mercurio perihelio u=1,0305): detectado sin recorte prematuro");

  var psfInt = 0.0, nPsi = 4000, dPsi = Math.PI / nPsi;
  for (var k = 0; k < nPsi; k++) {
    var p = (k + 0.5) * dPsi;
    psfInt += 2.0 * Math.PI * Math.sin(p) * Astro.ocularHaloPSF(p) * dPsi;
  }
  ok(rel(psfInt, 1.0) < 0.005, "PSF ocular normalizada: ∫_4π P_halo(ψ) dΩ = " + psfInt.toFixed(4));
}

console.log("\n── 3. Ecuación de Kepler, topología de bandas y ventana [-8,2, +8,2] d de Mercurio ──");
{
  var worstKepler = 0.0;
  for (var mTest = -3.0; mTest <= 3.0; mTest += 0.17) {
    var E = Astro.solveKeplerE(mTest, 0.2488);
    worstKepler = Math.max(worstKepler, Math.abs((E - 0.2488 * Math.sin(E)) - mTest));
  }
  ok(worstKepler < 1e-13, "Kepler Halley solver exacto (peor residuo = " + worstKepler.toExponential(2) + " rad)");

  var noonMerc = Astro.mercuryStateAtDay(0.0, 0.0);
  ok(near(noonMerc.elevCenterDeg, 90.0, 1e-9), "Punto subsolar de Mercurio: elevación topocéntrica exacta = " + noonMerc.elevCenterDeg.toFixed(6) + "°");

  var bands = Astro.mercuryDoubleSunriseBands();
  ok(near(bands.nuStationaryDeg, 25.44, 0.08), "Puntos estacionarios de Mercurio: ν_c = ±" + bands.nuStationaryDeg.toFixed(2) + "°");
  ok(near(bands.retrogradeDurationDays, 8.11, 0.08), "Duración retrógrada en Mercurio: Δt = " + bands.retrogradeDurationDays.toFixed(2) + " d");
  ok(bands.lowerLimbLonW[1] < bands.upperLimbLonW[0] &&
     bands.centerLonW[0] < bands.lowerLimbLonW[1] &&
     bands.centerLonW[1] > bands.upperLimbLonW[0],
     "Topología exacta de bandas en Mercurio: limbos inferior [" + bands.lowerLimbLonW[0].toFixed(2) + "°, " + bands.lowerLimbLonW[1].toFixed(2) + "°] y superior [" + bands.upperLimbLonW[0].toFixed(2) + "°, " + bands.upperLimbLonW[1].toFixed(2) + "°] disjuntos; centro solapa ambos");

  var ridgeAtZeroDeg = Atm.horizonRidgeElevRad(Astro.getWorld("mercury"), 0.0) * (180.0 / Math.PI);
  var crossingsHoriz = 0, crossingsRidge = 0;
  var prevH = Astro.mercuryStateAtDay(-8.2, 90.85).elevUpperLimbDeg;
  var prevR = prevH - ridgeAtZeroDeg;
  for (var t = -8.15; t <= 8.2001; t += 0.05) {
    var curH = Astro.mercuryStateAtDay(t, 90.85).elevUpperLimbDeg;
    var curR = curH - ridgeAtZeroDeg;
    if ((prevH < 0 && curH >= 0) || (prevH >= 0 && curH < 0)) crossingsHoriz++;
    if ((prevR < 0 && curR >= 0) || (prevR >= 0 && curR < 0)) crossingsRidge++;
    prevH = curH; prevR = curR;
  }
  ok(crossingsHoriz === 3 && crossingsRidge === 3,
     "Ventana HPC [-8,2, +8,2] d en 90,85°O captura los 3 contactos sobre horizonte (" + crossingsHoriz + ") y sobre silueta (" + crossingsRidge + ", cresta=" + ridgeAtZeroDeg.toFixed(2) + "°)");
}

console.log("\n── 4. Geometría esférica sin cancelación y ocultación solar bajo el horizonte ──");
{
  var jup = Astro.getWorld("jupiter");
  var hObsKm = 0.0017;
  var alt0 = Atm.stableAltitudeKm(0.0, jup.radiusKm, hObsKm, 0.0);
  ok(rel(alt0, hObsKm) < 1e-12, "Altitud en t=0 sobre Júpiter conserva 1,7 m exactos: " + (alt0 * 1000).toFixed(4) + " m");

  var muHoriz = -Math.sqrt(hObsKm * (2.0 * jup.radiusKm + hObsKm)) / (jup.radiusKm + hObsKm);
  var segAbove = Atm.atmosphereSegmentKm(jup, hObsKm, muHoriz * 0.98);
  var segBelow = Atm.atmosphereSegmentKm(jup, hObsKm, muHoriz * 1.02);
  ok(!segAbove.hitGround && segAbove.tEnd > 1000.0, "Rayo 2 % sobre el horizonte geométrico de Júpiter escapa al espacio");
  ok(segBelow.hitGround && segBelow.tEnd < 30.0, "Rayo 2 % bajo el horizonte geométrico de Júpiter impacta cubierta a " + segBelow.tEnd.toFixed(2) + " km");

  var mercW = Astro.getWorld("mercury");
  var packMercNight = RT.buildRenderPack(mercW, { rAU: 0.387, sunElevDeg: -3.0 });
  var skyMercNight = Atm.traceSkyRayRGB(mercW, packMercNight, [0.0, 0.05, Math.sqrt(1.0 - 0.0025)], null);
  ok(skyMercNight[0] < 0.5, "Mercurio con Sol a −3° bajo el cuerpo planetario: cero fuga de halo solar (L_R = " + skyMercNight[0].toFixed(4) + ")");
}

console.log("\n── 5. Conservación física NO tautológica (τ = 32 conservativo y absorbente puro analítico) ──");
{
  var conservativeWorld = {
    id: "test_cons_tau32",
    name: "Test Conservativo",
    aAU: 1.0, ecc: 0.0, radiusKm: 6051.8, obsAltKm: 0.002, topAltKm: 80.0,
    terrainType: "basalt", groundAlbedo: [0.0, 0.0, 0.0],
    layers: [{ kind: "exp", mode: "rayleigh", tau: [32.0, 32.0, 32.0], w0: [1.0, 1.0, 1.0], scaleKm: 15.0 }]
  };
  var msCons = Atm.solveMultipleScattering(conservativeWorld, 1.0, 35.0, 0.0);
  var eb0 = msCons.energyBudgetRGB[0];
  ok(eb0.A === 0.0 && Math.abs(eb0.residual) < 0.0005,
     "Columna conservativa τ=32, ω=1: A_indep = " + eb0.A.toFixed(5) + ", R+T = " + (eb0.R + eb0.T).toFixed(5) + " (residuo = " + (eb0.residual * 100).toFixed(3) + " % < 0,05 %)");

  var pureAbsWorld = {
    id: "test_pure_abs",
    name: "Test Absorbente Puro",
    aAU: 1.0, ecc: 0.0, radiusKm: 6371.0, obsAltKm: 0.0, topAltKm: 60.0,
    terrainType: "basalt", groundAlbedo: [0.0, 0.0, 0.0],
    layers: [{ kind: "slab", mode: "rayleigh", tau: [2.5, 2.5, 2.5], w0: [0.0, 0.0, 0.0], minKm: 0.0, maxKm: 60.0 }]
  };
  var msAbs = Atm.solveMultipleScattering(pureAbsWorld, 1.0, 30.0, 0.0);
  var ebAbs = msAbs.energyBudgetRGB[0];
  var exactT = Math.exp(-5.0);
  ok(ebAbs.R === 0.0 && rel(ebAbs.T, exactT) < 1e-12 && rel(ebAbs.A, 1.0 - exactT) < 1e-12 && Math.abs(ebAbs.residual) < 1e-12,
     "Absorbente puro analítico (τ=2,5, ω_0=0, μ_0=0,5): R=0, T=" + ebAbs.T.toFixed(6) + " vs e⁻⁵=" + exactT.toFixed(6) + ", A=" + ebAbs.A.toFixed(6));

  var allNonNeg = true, worstRes = 0.0;
  Astro.WORLDS.forEach(function (w) {
    var ms = Atm.solveMultipleScattering(w, w.aAU, 35.0, 0.0);
    for (var m = 0; m < 6; m++) {
      for (var c = 0; c < 3; c++) {
        if (ms.msSkyNodesRGB[m][c] < 0 || ms.msGroundNodesRGB[m][c] < 0) allNonNeg = false;
      }
    }
    for (var c2 = 0; c2 < 3; c2++) {
      worstRes = Math.max(worstRes, Math.abs(ms.energyBudgetRGB[c2].residual));
    }
  });
  ok(allNonNeg, "Órdenes múltiples L_{≥2} ≥ 0 en los 13 escenarios planetarios");
  ok(worstRes < 0.025, "Cierre energético independiente R + T + A ≈ 1 en los 13 escenarios (peor residuo = " + (worstRes * 100).toFixed(2) + " %)");
}

console.log("\n── 6. Fenomenología planetaria real (Tierra, Marte atardecer azul, Venus, Titán, Neptuno, Saturno) ──");
{
  var earth = Astro.getWorld("earth");
  var pEarth = RT.buildRenderPack(earth, { rAU: 1.0, sunElevDeg: 45.0 });
  var skyEarthZenith = Atm.traceSkyRayRGB(earth, pEarth, [0.0, 1.0, 0.0], null);
  ok(skyEarthZenith[2] > skyEarthZenith[1] && skyEarthZenith[1] > skyEarthZenith[0],
     "Tierra despejada: cenit azul Rayleigh (B=" + skyEarthZenith[2].toFixed(2) + " > G=" + skyEarthZenith[1].toFixed(2) + " > R=" + skyEarthZenith[0].toFixed(2) + ")");

  var mars = Astro.getWorld("mars");
  var pMarsSet = RT.buildRenderPack(mars, { rAU: mars.aAU, sunElevDeg: 1.5 });
  var nearEl = 5.0 * Math.PI / 180.0;
  var marsNearSun = Atm.traceSkyRayRGB(mars, pMarsSet, [0.0, Math.sin(nearEl), Math.cos(nearEl)], null);
  var fn = Math.hypot(Math.sin(1.05), Math.sin(0.25), Math.cos(1.05) * Math.cos(0.25));
  var marsFarSky = Atm.traceSkyRayRGB(mars, pMarsSet, [Math.sin(1.05) / fn, Math.sin(0.25) / fn, (Math.cos(1.05) * Math.cos(0.25)) / fn], null);

  ok(marsNearSun[2] > marsNearSun[0],
     "Atardecer azul en Marte (a 3,5° del Sol): B=" + marsNearSun[2].toFixed(3) + " > R=" + marsNearSun[0].toFixed(3));
  ok(marsFarSky[0] > marsFarSky[2] * 1.35,
     "Cielo marciano lejos del Sol (60°): ocre rojizo R=" + marsFarSky[0].toFixed(3) + " > B=" + marsFarSky[2].toFixed(3));

  var venus = Astro.getWorld("venus_surface");
  var pVenus = RT.buildRenderPack(venus, { rAU: venus.aAU, sunElevDeg: 55.0 });
  var venusSky = Atm.traceSkyRayRGB(venus, pVenus, [0.0, 0.8, 0.6], null);
  ok(pVenus.ms.directTransRGB[0] < 1e-10 && pVenus.ms.obsDiffuseIrrRGB[0] > 40.0,
     "Venus superficie: haz directo T_sol ≈ 0 e irradiancia difusa naranja = " + pVenus.ms.obsDiffuseIrrRGB[0].toFixed(1) + " W/m²");
  ok(venusSky[0] > venusSky[1] && venusSky[1] > venusSky[2] * 1.8,
     "Venus superficie: bóveda ámbar-naranja (R=" + venusSky[0].toFixed(2) + " > G=" + venusSky[1].toFixed(2) + " >> B=" + venusSky[2].toFixed(2) + ")");

  var v55 = Astro.getWorld("venus_clouds");
  var pV55 = RT.buildRenderPack(v55, { sunElevDeg: 55.0 });
  var pV72 = RT.buildRenderPack(Astro.getWorld("venus_top"), { sunElevDeg: 55.0 });
  ok(Atm.horizonRidgeElevRad(v55, 0.0) < -1.0, "Venus 55 km: sin cresta opaca artificial en el interior de la nube");
  ok(pV72.ms.obsDirectIrrRGB[1] > pV55.ms.obsDirectIrrRGB[1] * 20.0 && pV55.ms.obsDiffuseIrrRGB[1] > pVenus.ms.obsDiffuseIrrRGB[1],
     "Venus columna vertical única coherente: 0 km (difuso) < 55 km (intranube) < 72 km (cima despejada)");

  var titan = Astro.getWorld("titan");
  var pTitan = RT.buildRenderPack(titan, { rAU: titan.aAU, sunElevDeg: 50.0 });
  var titanZenith = Atm.traceSkyRayRGB(titan, pTitan, [0.0, 1.0, 0.0], null);
  ok(titanZenith[0] > titanZenith[1] && titanZenith[1] > titanZenith[2] * 2.0 && pTitan.ms.obsDiffuseIrrRGB[0] > 0.5,
     "Titán superficie (DISR): bruma cobriza R=" + titanZenith[0].toFixed(3) + " > G=" + titanZenith[1].toFixed(3) + " >> B=" + titanZenith[2].toFixed(3));

  var neptune = Astro.getWorld("neptune");
  var pNep = RT.buildRenderPack(neptune, { rAU: neptune.aAU, sunElevDeg: 45.0 });
  var nepZenith = Atm.traceSkyRayRGB(neptune, pNep, [0.0, 1.0, 0.0], null);
  ok(nepZenith[2] > nepZenith[0] * 8.0,
     "Neptuno 1 bar (CH₄): azul cobalto profundo B/R = " + (nepZenith[2] / Math.max(1e-9, nepZenith[0])).toFixed(1) + "×");

  var saturn = Astro.getWorld("saturn");
  var ringHitsFront = 0;
  for (var deg = 10; deg <= 75; deg += 5) {
    var radAng = deg * Math.PI / 180.0;
    var rCheck = Atm.evaluateSaturnRingRay(saturn, [0, 0.002, 0], [0, Math.sin(radAng), Math.cos(radAng)], [0, 0.4, 0.9165], [15, 15, 15]);
    if (rCheck.hit) ringHitsFront++;
  }
  ok(ringHitsFront >= 3, "Saturno (28°N mirando al sur +Z): anillos visibles de frente (" + ringHitsFront + " elevaciones impactan A/Cassini/B/C)");
}

console.log("\n── 7. Codificación HDR RGB9_E5, curvas AgX/PBR y penumbra solar finita f_u(q) (v2.0) ──");
{
  // Medio paso exacto del exponente compartido RGB9_E5 por canal (Ronda V2-3 Devin)
  var samples = [[124.5, 62.1, 8.4], [0.00042, 0.0019, 0.0088], [14200.0, 9100.0, 3200.0]];
  var allHalfStep = samples.every(function (v) {
    var u32 = ADL.encodeRGB9E5(v[0], v[1], v[2]);
    var expS = (u32 >>> 27) & 0x1f;
    var halfStep = 0.500001 * Math.pow(2.0, expS - 24);
    var dec = ADL.decodeRGB9E5(u32);
    return Math.abs(dec[0] - v[0]) <= halfStep && Math.abs(dec[1] - v[1]) <= halfStep && Math.abs(dec[2] - v[2]) <= halfStep;
  });
  ok(allHalfStep, "RGB9_E5 respeta medio paso exacto de cuantización del exponente compartido en 8 décadas");

  var agxLo = ADL.agxTonemapLinearRGB(0.05, 0.05, 0.05);
  var agxHi = ADL.agxTonemapLinearRGB(5.0, 5.0, 5.0);
  var pbrZero = ADL.pbrNeutralTonemapLinearRGB(0.0, 0.0, 0.0);
  var pbrHi = ADL.pbrNeutralTonemapLinearRGB(8.0, 8.0, 8.0);
  ok(agxHi[1] > agxLo[1] && agxHi[1] <= 1.0 && pbrZero[0] === 0.0 && pbrHi[0] <= 1.0,
     "Curvas AgX y Khronos PBR Neutral monótonas, PBR(0)=0 y acotadas en [0, 1]");

  var symOk = [-0.85, -0.4, 0.0, 0.37, 0.92].every(function (q) {
    return near(ADL.solarLimbClippedFraction(q, 0.63) + ADL.solarLimbClippedFraction(-q, 0.63), 1.0, 1e-12);
  });
  ok(ADL.solarLimbClippedFraction(-1.0, 0.6) === 0.0 &&
     near(ADL.solarLimbClippedFraction(0.0, 0.6), 0.5, 1e-12) &&
     ADL.solarLimbClippedFraction(1.0, 0.6) === 1.0 && symOk,
     "Integral exacta de penumbra f_u(q): f_u(−1)=0, f_u(0)=0,5, f_u(+1)=1 y antisimetría f_u(q)+f_u(−q)=1");

  var gMPeri = Astro.solarGeometry(0.3075);
  var gPluMean = Astro.solarGeometry(39.482);
  var wMerc1km = ADL.penumbraWidthMeters(1000.0, gMPeri.thetaRad);
  var wPlu1km = ADL.penumbraWidthMeters(1000.0, gPluMean.thetaRad);
  var penRatio = wMerc1km / wPlu1km;
  ok(near(penRatio, 128.4, 0.6),
     "Contraste real de penumbra a 1 km: Mercurio (" + wMerc1km.toFixed(2) + " m) / Plutón (" + (wPlu1km * 100).toFixed(1) + " cm) = " + penRatio.toFixed(2) + "×");
}

console.log("\n── 8. Base espectral ADL2: escala radiométrica común, límite WebGL2 <= 256 y Venus 0/55/72 km ──");
{
  var adlDir = path.join(__dirname, "..", "assets", "adl2");
  var adlManifestPath = path.join(adlDir, "manifest.json");
  var hasAdlMan = fs.existsSync(adlManifestPath);
  ok(hasAdlMan, "Manifiesto espectral presente en assets/adl2/manifest.json");
  if (hasAdlMan) {
    var adlMan = JSON.parse(fs.readFileSync(adlManifestPath, "utf8"));
    ok(adlMan.profiles && adlMan.profiles.length === 11,
       "Los 11 perfiles espectrales ADL2 cubren los 13 mundos");

    var allT1Ok = true, allT2Ok = true, allDepthOk = true, allHGridExact = true;
    adlMan.profiles.forEach(function (p) {
      var t1 = ADL.parseADL2Type1(readGunzipArrayBuffer(path.join(adlDir, p.type1_file)));
      var t2 = ADL.parseADL2Type2(readGunzipArrayBuffer(path.join(adlDir, p.type2_file)));
      if (t1.profileId !== p.profile_id || t1.nspec !== 8) allT1Ok = false;
      if (t2.profileId !== p.profile_id || t2.nspec !== 32) allT2Ok = false;
      if (t1.nh * t1.ns > 256) allDepthOk = false;
      for (var ih = 0; ih < t1.nh; ih++) {
        var u = ih / (t1.nh - 1);
        var hExp = t1.baseKm + (t1.topKm - t1.baseKm) * (u * u);
        if (Math.abs(t1.hNodes[ih] - hExp) > 1e-3) allHGridExact = false;
      }
    });
    ok(allT1Ok && allT2Ok, "Todas las teselas comprimidas (.bin.gz Tipo 1 y Tipo 2) superan decodificación binaria");
    ok(allDepthOk && allHGridExact, "Profundidad 3D nh×ns <= 256 (WebGL2) y coincidencia exacta de nodos verticales hNodes con el mapeo GPU");

    var earthT1 = ADL.parseADL2Type1(readGunzipArrayBuffer(path.join(adlDir, "earth_adl2.bin.gz")));
    var topIrr = ADL.sampleADL2IrradianceXYZ(earthT1, earthT1.topKm, 1.0, 1.0);
    var topRec709 = ADL.xyzToLinearRec709(topIrr.directXYZ[0], topIrr.directXYZ[1], topIrr.directXYZ[2]);
    ok(near(topRec709[0], 1361.0, 2.5) && near(topRec709[1], 1361.0, 2.5) && near(topRec709[2], 1361.0, 2.5),
       "Escala radiométrica ADL2 calibrada con L1: haz solar en techo 1 au = [" +
       topRec709[0].toFixed(1) + ", " + topRec709[1].toFixed(1) + ", " + topRec709[2].toFixed(1) + "] W/m² eq.");

    var skyAbove = ADL.sampleADL2SkyXYZ(earthT1, 0.002, 0.02, 0.5, 1.0, 1.0);
    var gndBelow = ADL.sampleADL2SkyXYZ(earthT1, 0.002, -0.25, 0.5, 1.0, 1.0);
    ok(skyAbove[2] > skyAbove[1] && gndBelow[1] >= 0.0,
       "Ramas ADL2 separadas en μ_g sobre Tierra: cielo azul CIE Z=" + skyAbove[2].toFixed(2) + " > Y=" + skyAbove[1].toFixed(2) + " sin sangrado");

    // Regresión Ronda V2-3: teselas de espectrómetro distintas en Venus 0 km, 55 km y 72 km
    var v0T2 = ADL.parseADL2Type2(readGunzipArrayBuffer(path.join(adlDir, "venus_column_spec32.bin.gz")));
    var v55T2 = ADL.parseADL2Type2(readGunzipArrayBuffer(path.join(adlDir, "venus_clouds_spec32.bin.gz")));
    var v72T2 = ADL.parseADL2Type2(readGunzipArrayBuffer(path.join(adlDir, "venus_top_spec32.bin.gz")));
    var sV0 = ADL.querySpectrum32(v0T2, 0.002, 0.95, 0.35, 2.6, 0.7233).radiancePerNm;
    var sV55 = ADL.querySpectrum32(v55T2, 55.0, 0.95, 0.35, 2.6, 0.7233).radiancePerNm;
    var sV72 = ADL.querySpectrum32(v72T2, 72.0, 0.95, 0.35, 2.6, 0.7233).radiancePerNm;
    var tZ0 = v0T2.tZen32[(v0T2.ns - 1) * 32 + 16];
    var tZ72 = v72T2.tZen32[(v72T2.ns - 1) * 32 + 16];
    ok(Math.abs(sV55[16] - sV0[16]) > 0.02 && Math.abs(sV72[16] - sV55[16]) > 0.02 && tZ72 > 0.65 && tZ0 < 1e-4,
       "Espectrómetro Tipo 2 diferencia altitud en Venus: 0 km (" + sV0[16].toFixed(3) + "), 55 km (" + sV55[16].toFixed(3) + "), 72 km (" + sV72[16].toFixed(3) + "; T_zen=" + tZ72.toFixed(2) + ")");

    var nepT2 = ADL.parseADL2Type2(readGunzipArrayBuffer(path.join(adlDir, "neptune_spec32.bin.gz")));
    var nepSpec = ADL.querySpectrum32(nepT2, 0.002, 0.7, 0.7, 0.5, 30.069);
    ok(nepSpec.radiancePerNm[5] > nepSpec.radiancePerNm[27] * 12.0,
       "Espectrómetro 32λ en Neptuno captura absorción vibracional de CH₄ (450 nm / 727 nm = " +
       (nepSpec.radiancePerNm[5] / Math.max(1e-12, nepSpec.radiancePerNm[27])).toFixed(1) + "×)");
  }
}

console.log("\n── 9. DEMs reales NASA PDS / USGS, contraejemplo de sombra en Plutón y sonda oculta ──");
{
  var demDir = path.join(__dirname, "..", "assets", "dem");
  var demManPath = path.join(demDir, "manifest.json");
  var hasDemMan = fs.existsSync(demManPath);
  ok(hasDemMan, "Manifiesto topográfico presente en assets/dem/manifest.json");
  if (hasDemMan) {
    var demMan = JSON.parse(fs.readFileSync(demManPath, "utf8"));
    ok(demMan.solid_stations && demMan.solid_stations.length === 7,
       "Las 7 estaciones sólidas con DEM real están registradas en assets/dem/manifest.json");

    var riffSig = Buffer.from("RIFF"), webpSig = Buffer.from("WEBP");
    var allDemsValid = true;
    var galeReliefM = 0.0, maxwellReliefM = 0.0;
    var plutoDem = null, titanDem = null;
    demMan.solid_stations.forEach(function (st) {
      var d = ADL.parseADDMDem(readGunzipArrayBuffer(path.join(demDir, st.dem_file)));
      var albBuf = fs.readFileSync(path.join(demDir, st.albedo_file));
      var albOk = albBuf.length > 128 && albBuf.subarray(0, 4).equals(riffSig) && albBuf.subarray(8, 12).equals(webpSig);
      if (d.width !== 256 || d.height !== 256 || d.nSectors !== 24 || !albOk) allDemsValid = false;
      var minZ = Infinity, maxZ = -Infinity;
      for (var i = 0; i < d.elevM.length; i++) {
        if (d.elevM[i] < minZ) minZ = d.elevM[i];
        if (d.elevM[i] > maxZ) maxZ = d.elevM[i];
      }
      if (st.station_id === "mars_gale") galeReliefM = maxZ - minZ;
      if (st.station_id === "venus_maxwell_foot") maxwellReliefM = maxZ - minZ;
      if (st.station_id === "pluto_sputnik") plutoDem = d;
      if (st.station_id === "titan_huygens") titanDem = d;
    });
    ok(allDemsValid, "Los 7 paquetes R16UI delta-row, horizontes de 24 sectores y albedos RIFF/WEBP son válidos");
    ok(galeReliefM > 5000.0 && maxwellReliefM > 9000.0,
       "Desniveles planetarios medidos intactos: Cráter Gale/Monte Sharp = " + galeReliefM.toFixed(0) + " m, Maxwell Montes = " + maxwellReliefM.toFixed(0) + " m");

    // Regresión Ronda V2-3 (Devin): Titán etiqueta relieve paramétrico como síntesis informada (clase 2, no 1)
    var titanNoFakeDerived = true;
    for (var ti = 0; ti < titanDem.metaU8.length; ti++) {
      if ((titanDem.metaU8[ti] & 3) === 1) titanNoFakeDerived = false;
    }
    ok(titanNoFakeDerived, "Honestidad en Titán: cero celdas de elevación paramétrica etiquetadas falsamente como estéreo medido/derivado");

    // Regresión Ronda V2-3 (Devin): contraejemplo de Plutón en receptor (151, 101), azimut 218°, Sol a 7°
    var mockCv = { clientWidth: 640, clientHeight: 360, width: 640, height: 360, getContext: function () { return null; } };
    var rend = RT.createSkyRenderer(mockCv, { forceCanvas2D: true });
    rend.registerDEMPackage("pluto_sputnik", plutoDem);
    rend.registerDEMPackage("pluto_sputnik", plutoDem); // doble registro idempotente!
    ok(rend.hasDEM("pluto_sputnik") && rend.getDEM("pluto_sputnik") === plutoDem,
       "registerDEMPackage es idempotente ante registros repetidos");

    var az218 = 218.0 * Math.PI / 180.0, el7 = 7.0 * Math.PI / 180.0;
    var sunDir218 = [Math.cos(el7) * Math.sin(az218), Math.sin(el7), Math.cos(el7) * Math.cos(az218)];
    var zRec = plutoDem.elevM[101 * 256 + 151];
    var penPlu = rend.evalCPUPenumbra(plutoDem, 1188.3, 151.0, 101.0, zRec, sunDir218, Astro.solarGeometry(39.482).alphaRad);
    ok(penPlu === 0.0,
       "Contraejemplo de penumbra en Plutón (151, 101), az=218°, Sol=7°: cota conservadora detecta cresta de ~8,85° (sombra total = " + penPlu + ")");

    // Regresión Ronda V2-3 (Devin + Muse): probePixel detrás de Al-Idrisi Montes (Plutón az=255°, elev=3,1°) NO filtra Sol oculto
    rend.render({ worldId: "pluto", rAU: 39.482, sunElevDeg: 3.1, sunAzDeg: 255.0, camYawDeg: 255.0, camPitchDeg: 3.1, fovYDeg: 50.0 });
    var prOcc = rend.probePixel(0.5, 0.5);
    ok(prOcc.hitGround && !prOcc.inSolarDisk && prOcc.radianceMean < 5.0,
       "probePixel coherente con DEM en Plutón (az=255°, 3,1°): hitGround=true, inSolarDisk=false, cero fuga solar (L=" + prOcc.radianceMean.toFixed(4) + ")");
  }
}

console.log("\n── 10. Activos de KU HPC (7 vídeos + 13 panoramas 360° HDR Dual-WebP) e higiene Factory ──");
{
  var rendersDir = path.join(__dirname, "..", "assets", "renders");
  var manifestPath = path.join(rendersDir, "manifest.json");
  var expectedScenes = ["mercury", "venus_clouds", "earth", "mars", "saturn", "neptune", "pluto"];
  var hasManifest = fs.existsSync(manifestPath);
  ok(hasManifest, "Manifiesto de cine HPC presente en assets/renders/manifest.json");
  if (hasManifest) {
    var manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    var sceneIds = manifest.map(function (m) { return m.scene; });
    var allListed = expectedScenes.every(function (s) { return sceneIds.indexOf(s) !== -1; });
    ok(manifest.length === 7 && allListed, "Manifiesto registra las 7 animaciones de Blender Cycles (" + sceneIds.join(", ") + ")");

    var pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    var allAssetsValid = expectedScenes.every(function (s) {
      var pPng = path.join(rendersDir, s + ".png");
      var pMp4 = path.join(rendersDir, s + ".mp4");
      var pWebm = path.join(rendersDir, s + ".webm");
      if (!fs.existsSync(pPng) || !fs.existsSync(pMp4) || !fs.existsSync(pWebm)) return false;
      var buf = fs.readFileSync(pPng);
      var pngOk = buf.length > 1024 && buf.subarray(0, 8).equals(pngSig) && buf.subarray(buf.length - 32).includes(Buffer.from("IEND"));
      return pngOk && fs.statSync(pMp4).size > 1024 && fs.statSync(pWebm).size > 1024;
    });
    ok(allAssetsValid, "Los 21 archivos de animación (7 × PNG/MP4/WebM) existen y superan validación binaria");
  }

  var panosDir = path.join(__dirname, "..", "assets", "panos");
  var panosManPath = path.join(panosDir, "manifest.json");
  var hasPanosMan = fs.existsSync(panosManPath);
  ok(hasPanosMan, "Manifiesto de panoramas 360° HDR presente en assets/panos/manifest.json");
  if (hasPanosMan) {
    var pMan = JSON.parse(fs.readFileSync(panosManPath, "utf8"));
    var panos = pMan.panoramas || [];
    ok(panos.length === 13, "Manifiesto 360° HDR registra las 13 estaciones completas (" + panos.length + "/13)");
    var riffSig2 = Buffer.from("RIFF"), webpSig2 = Buffer.from("WEBP");
    var allPanosOk = panos.length === 13 && panos.every(function (rec) {
      var fSdr = path.join(panosDir, rec.sdr_file);
      var fGain = path.join(panosDir, rec.gain_file);
      var fHero = path.join(panosDir, rec.hero_webp);
      if (!fs.existsSync(fSdr) || !fs.existsSync(fGain) || !fs.existsSync(fHero)) return false;
      var bSdr = fs.readFileSync(fSdr), bGain = fs.readFileSync(fGain), bHero = fs.readFileSync(fHero);
      var sLen = Math.hypot(rec.sun_dir_webgl[0], rec.sun_dir_webgl[1], rec.sun_dir_webgl[2]);
      return bSdr.length > 2048 && bSdr.subarray(0, 4).equals(riffSig2) && bSdr.subarray(8, 12).equals(webpSig2) &&
             bGain.length > 1024 && bGain.subarray(0, 4).equals(riffSig2) && bGain.subarray(8, 12).equals(webpSig2) &&
             bHero.length > 1024 && bHero.subarray(0, 4).equals(riffSig2) && bHero.subarray(8, 12).equals(webpSig2) &&
             near(sLen, 1.0, 1e-3) && rec.gain_min_log2 < rec.gain_max_log2 && rec.median_rel_err < 0.08;
    });
    ok(allPanosOk, "Los 39 archivos WebP (13 × Base SDR 4K + GainMap RGB log₂ + Hero 1080p) y vectores solares superan validación estricta");
  }

  // Higiene del repositorio (cero *_v[0-9]*.py y cero rutas locales cableadas)
  var rootDir = path.join(__dirname, "..");
  var codeDirs = ["js", "hpc", "css"];
  var cleanHygiene = true;
  var badPat = new RegExp("/home/" + "a474r867|/beegfs/|/mnt/" + "lenovo");
  codeDirs.forEach(function (d) {
    fs.readdirSync(path.join(rootDir, d)).forEach(function (fn) {
      var fullP = path.join(rootDir, d, fn);
      if (!fs.statSync(fullP).isFile()) return;
      if (/_v[0-9]+\.py$/.test(fn)) cleanHygiene = false;
      var txt = fs.readFileSync(fullP, "utf8");
      if (badPat.test(txt)) cleanHygiene = false;
    });
  });
  ok(cleanHygiene, "Higiene alrobles Factory: cero nombres versionados (*_vN.py) y cero rutas locales cableadas");
}

console.log("\n── 11. Mejoras v2.1: extinción 8 bandas correlated-k, refracción atmosférica, SHA-256 y cero HPC público ──");
{
  var cryptoNode = require("crypto");
  var adlDir21 = path.join(__dirname, "..", "assets", "adl2");
  var earthT1_21 = ADL.parseADL2Type1(readGunzipArrayBuffer(path.join(adlDir21, "earth_adl2.bin.gz")));
  var nepT1_21 = ADL.parseADL2Type1(readGunzipArrayBuffer(path.join(adlDir21, "neptune_adl2.bin.gz")));
  var nepT2_21 = ADL.parseADL2Type2(readGunzipArrayBuffer(path.join(adlDir21, "neptune_spec32.bin.gz")));

  var tTopEarth = ADL.sampleADL2SunTransRGB(earthT1_21, earthT1_21.topKm, 1.0);
  ok(near(tTopEarth[0], 1.0, 2e-3) && near(tTopEarth[1], 1.0, 2e-3) && near(tTopEarth[2], 1.0, 2e-3),
     "Punto blanco 8 bandas correlated-k en techo atmosférico (1 au): T_RGB = [" +
     tTopEarth[0].toFixed(4) + ", " + tTopEarth[1].toFixed(4) + ", " + tTopEarth[2].toFixed(4) + "]");

  var tLowEarth = ADL.sampleADL2SunTransRGB(earthT1_21, 0.002, 0.08);
  ok(tLowEarth[0] > tLowEarth[1] && tLowEarth[1] > tLowEarth[2] && tLowEarth[0] > tLowEarth[2] * 3.0,
     "Enrojecimiento Rayleigh + Chappuis O₃ en Tierra (μ₀=0,08): T_R=" + tLowEarth[0].toFixed(3) +
     " > T_G=" + tLowEarth[1].toFixed(3) + " > T_B=" + tLowEarth[2].toFixed(3));

  var t8Nep = ADL.sampleADL2SunTrans8(nepT1_21, 0.002, 0.25);
  var tNepHigh = ADL.sampleADL2SunTransRGB(nepT1_21, 0.002, 0.80);
  var tNepLow = ADL.sampleADL2SunTransRGB(nepT1_21, 0.002, 0.25);
  ok(t8Nep[2] > t8Nep[7] * 10.0 && tNepHigh[1] > tNepHigh[0] && tNepHigh[2] > tNepHigh[0] && tNepLow[1] > tNepLow[0] * 1.35,
     "Ventana cian-verde y corte CH₄ 727 nm en Neptuno (8 bandas): T₈(500 nm)/T₈(740 nm)=" +
     (t8Nep[2] / Math.max(1e-6, t8Nep[7])).toFixed(1) + "×; T_RGB(μ₀=0,8)=[" +
     tNepHigh[0].toFixed(3) + ", " + tNepHigh[1].toFixed(3) + ", " + tNepHigh[2].toFixed(3) + "]");

  var nepW21 = Astro.getWorld("neptune");
  var pNepNoAdl1 = RT.buildRenderPack(nepW21, { rAU: nepW21.aAU, sunElevDeg: 53.0 });
  var origTransR = pNepNoAdl1.ms.directTransRGB[0];
  var pNepAdl = RT.buildRenderPack(nepW21, { rAU: nepW21.aAU, sunElevDeg: 53.0, adlProfile: nepT1_21 });
  var pNepNoAdl2 = RT.buildRenderPack(nepW21, { rAU: nepW21.aAU, sunElevDeg: 53.0 });
  ok(pNepAdl.ms.directTransRGB[1] > pNepAdl.ms.directTransRGB[0] &&
     pNepAdl.ms.directTransRGB[2] > pNepAdl.ms.directTransRGB[0] &&
     pNepNoAdl2.ms.directTransRGB[0] === origTransR,
     "buildRenderPack integra ADL2 8 bandas sin mutar sosCache compartido");

  var nepSpec21 = ADL.querySpectrum32(nepT2_21, 0.002, 0.25, 0.25, 0.0, nepW21.aAU);
  ok(nepSpec21.directSunTrans32 && nepSpec21.directSunTrans32.length === 32 &&
     nepSpec21.directSunTrans32[5] > nepSpec21.directSunTrans32[27] * 4.0,
     "querySpectrum32 exporta directSunTrans32 (32λ) con absorción CH₄ sobre el disco solar");

  var earthW21 = Astro.getWorld("earth");
  var ref0 = Astro.refractionOffsetRad(earthW21, 0.0) * (180.0 / Math.PI);
  var ref5 = Astro.refractionOffsetRad(earthW21, 5.0 * Math.PI / 180.0) * (180.0 / Math.PI);
  var ref45 = Astro.refractionOffsetRad(earthW21, 45.0 * Math.PI / 180.0) * (180.0 / Math.PI);
  var refZen = Astro.refractionOffsetRad(earthW21, 89.99 * Math.PI / 180.0);
  ok(near(ref0, 0.575, 0.02) && ref0 > ref5 && ref5 > ref45 && refZen === 0.0,
     "Refracción atmosférica Saemundsson/Bennett en Tierra: R(0°)=" + (ref0 * 60).toFixed(1) + "', R(5°)=" +
     (ref5 * 60).toFixed(1) + "', R(45°)=" + (ref45 * 60).toFixed(2) + "', R(90°)=0");

  var geomSpan = (0.533 * Math.PI / 180.0 - Astro.refractionOffsetRad(earthW21, 0.533 * Math.PI / 180.0)) -
                 (0.0 - Astro.refractionOffsetRad(earthW21, 0.0));
  var flattenPct = (1.0 - (0.533 * Math.PI / 180.0) / geomSpan) * 100.0;
  ok(flattenPct > 12.0 && flattenPct < 22.0,
     "Achatamiento diferencial del Sol poniente en Tierra: compresión vertical aparente = " + flattenPct.toFixed(1) + " %");

  ok(Astro.refractionOffsetRad(Astro.getWorld("mercury"), 0.0) === 0.0 &&
     Astro.refractionOffsetRad(Astro.getWorld("europa"), 0.0) === 0.0 &&
     Astro.refractionOffsetRad(Astro.getWorld("pluto"), 0.0) === 0.0,
     "Mundos sin refracción apreciable (Mercurio, Europa, Plutón): R(0°) = 0 exacto");

  var venW21 = Astro.getWorld("venus_surface");
  var mockCv21 = { clientWidth: 640, clientHeight: 360, width: 640, height: 360, getContext: function () { return null; } };
  var rend21 = RT.createSkyRenderer(mockCv21, { forceCanvas2D: true });
  rend21.render({ worldId: "venus_surface", rAU: venW21.aAU, sunElevDeg: 25.0, sunAzDeg: 0.0, camYawDeg: 0.0, camPitchDeg: 1.0, fovYDeg: 40.0 });
  var prVenCrit = rend21.probePixel(0.5, 0.5);
  ok(venW21.superRefractCritDeg === 1.68 && prVenCrit.hitGround,
     "Super-refracción crítica a 92 bar en Venus (0 km): ángulo crítico = " + venW21.superRefractCritDeg + "° atrapa rayos rasantes (+1,0° → hitGround)");

  var adlMan21 = JSON.parse(fs.readFileSync(path.join(adlDir21, "manifest.json"), "utf8"));
  var allShaOk = adlMan21.profiles.every(function (p) {
    var h1 = cryptoNode.createHash("sha256").update(fs.readFileSync(path.join(adlDir21, p.type1_file))).digest("hex");
    var h2 = cryptoNode.createHash("sha256").update(fs.readFileSync(path.join(adlDir21, p.type2_file))).digest("hex");
    return h1.startsWith(p.type1_sha256) && h2.startsWith(p.type2_sha256);
  });
  ok(allShaOk, "Integridad criptográfica SHA-256 verificada en las 22 teselas .bin.gz de assets/adl2/manifest.json");

  var glslOk = RT.FRAG_SRC.indexOf("uAdlTSunTex") !== -1 &&
               RT.FRAG_SRC.indexOf("uAdlOptics8Tex") !== -1 &&
               RT.FRAG_SRC.indexOf("refractOffsetRad") !== -1 &&
               RT.FRAG_SRC.indexOf("rPanoT") !== -1;
  ok(glslOk, "Shader GLSL 300 es v2.1 integra uAdlTSunTex, uAdlOptics8Tex, refractOffsetRad y rPanoT (anillos en 360°)");

  var root21 = path.join(__dirname, "..");
  var pubFiles = fs.readdirSync(root21).filter(function (f) { return f.endsWith(".html"); }).map(function (f) { return path.join(root21, f); });
  ["js", "css"].forEach(function (d) {
    fs.readdirSync(path.join(root21, d)).forEach(function (f) {
      if (f.endsWith(".js") || f.endsWith(".css")) pubFiles.push(path.join(root21, d, f));
    });
  });
  var hpcRe = /kuhpc|sixhour|\bhpc\b/i;
  var zeroPublicHpc = pubFiles.every(function (fp) { return !hpcRe.test(fs.readFileSync(fp, "utf8")); });
  ok(zeroPublicHpc, "Política web pública: 0 menciones a kuhpc/sixhour/HPC en HTML, JS y CSS públicos");
}

console.log("\nResumen: " + pass + " pruebas superadas, " + fail + " fallos.");
if (fail > 0) process.exit(1);
