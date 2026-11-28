// tests/check.js — Verificación exhaustiva de astrofísica, geometría sin cancelación,
// paridad GPU float32 vs CPU float64 dentro y fuera de eje, cierre energético
// independiente R + T + A + residuo = 1, activos KU HPC y regresiones de Rondas 1–3.
"use strict";

var fs = require("fs");
var path = require("path");
var Astro = require("../js/astro.js");
var Atm = require("../js/atmosphere.js");
var RT = require("../js/raytracer.js");

var fail = 0, pass = 0;
function ok(cond, msg) {
  console.log((cond ? "✓ " : "✗ ") + msg);
  if (cond) pass++; else fail++;
}
function near(a, b, tol) { return Math.abs(a - b) <= tol; }
function rel(a, b) { return Math.abs(a - b) / Math.max(1e-30, Math.abs(b)); }

console.log("\n── 1. Fotometría solar, ley 1/r² e invariancia de radiancia superficial (Liouville) ──");
{
  var g1 = Astro.solarGeometry(1.0);
  var g2 = Astro.solarGeometry(2.0);
  var gMerc = Astro.solarGeometry(Astro.orbitalDistanceAU(0.387098, 0.205630, 0.0));
  var gNep = Astro.solarGeometry(30.069);
  var gPlu = Astro.solarGeometry(39.482);

  ok(Astro.WORLDS.length === 13, "Catálogo completo: " + Astro.WORLDS.length + " escenarios planetarios (incluidos Venus 0/55/72 km, Europa y Titán)");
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

  // Regresión Ronda 2 #1 + Ronda 3 (Devin): Plutón y Neptuno en precisión float32 (GPU) con cosPsi activo
  var gPluto = Astro.solarGeometry(39.482);
  var gNeptune = Astro.solarGeometry(30.069);
  var pxHalf = 0.0006; // píxel de ~4.1' que contiene el Sol entero de Plutón (0.81') y Neptuno (1.06')
  var cpuPlu = Astro.integrateSolarPixelTangentRGB(-pxHalf, pxHalf, -pxHalf, pxHalf, 0.0, 0.0, gPluto, true);
  var gpuPlu = RT.integrateSolarPixelFloat32Sim(-pxHalf, pxHalf, -pxHalf, pxHalf, [0.0, 0.0, 1.0], gPluto.sinAlpha, gPluto.centralRadianceRGB, Astro.LIMB_U_RGB);
  var cpuNep = Astro.integrateSolarPixelTangentRGB(-pxHalf, pxHalf, -pxHalf, pxHalf, 0.0, 0.0, gNeptune, true);
  var gpuNep = RT.integrateSolarPixelFloat32Sim(-pxHalf, pxHalf, -pxHalf, pxHalf, [0.0, 0.0, 1.0], gNeptune.sinAlpha, gNeptune.centralRadianceRGB, Astro.LIMB_U_RGB);

  ok(gpuPlu[0] > 0.0 && rel(gpuPlu[0], cpuPlu[0]) < 0.005,
     "Regresión float32 GPU en Plutón: fotosfera viva (" + gpuPlu[0].toFixed(0) + " vs CPU " + cpuPlu[0].toFixed(0) + ", desvío " + (rel(gpuPlu[0], cpuPlu[0]) * 100).toFixed(3) + " %)");
  ok(gpuNep[0] > 0.0 && rel(gpuNep[0], cpuNep[0]) < 0.005,
     "Regresión float32 GPU en Neptuno: fotosfera viva (" + gpuNep[0].toFixed(0) + " vs CPU " + cpuNep[0].toFixed(0) + ", desvío " + (rel(gpuNep[0], cpuNep[0]) * 100).toFixed(3) + " %)");

  // Regresión Ronda 2 #5 + Ronda 3: Sol fuera del eje óptico (su = 0.65, sv = 0.80) en Plutón conserva flujo en float64 y float32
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

  // Regresión borde exterior de Mercurio en su = 1, sv = 0 (u ≈ 1.030483 dentro del disco proyectado)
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
  var msAbs = Atm.solveMultipleScattering(pureAbsWorld, 1.0, 30.0, 0.0); // sin(30°) = 0.5 => exp(-2.5 / 0.5) = exp(-5)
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
     "Venus perfil vertical coherente: 0 km (difuso) < 55 km (intranube) < 72 km (cima despejada)");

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

console.log("\n── 7. Activos volumétricos de KU HPC (Blender 4.2.7 Cycles) y manifiesto ──");
{
  var rendersDir = path.join(__dirname, "..", "assets", "renders");
  var manifestPath = path.join(rendersDir, "manifest.json");
  var expectedScenes = ["mercury", "venus_clouds", "earth", "mars", "saturn", "neptune", "pluto"];
  var hasManifest = fs.existsSync(manifestPath);
  ok(hasManifest, "Manifiesto HPC presente en assets/renders/manifest.json");
  if (hasManifest) {
    var manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    var sceneIds = manifest.map(function (m) { return m.scene; });
    var allListed = expectedScenes.every(function (s) { return sceneIds.indexOf(s) !== -1; });
    ok(manifest.length === 7 && allListed, "Manifiesto registra las 7 escenas de Blender Cycles (" + sceneIds.join(", ") + ")");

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
    ok(allAssetsValid, "Los 21 archivos de render (7 × PNG/MP4/WebM) existen y superan validación binaria");
  }
}

console.log("\nResumen: " + pass + " pruebas superadas, " + fail + " fallos.");
if (fail > 0) process.exit(1);
