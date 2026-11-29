/* js/adl_loader.js — Decodificador binario y cargador progresivo sin librerías externas
 * para los contratos v2.0 de astronomical-distances:
 *  - ADL2 Tipo 1: dispersión múltiple 4D en CIE 1931 XYZ (RGB9_E5) con 2 ramas separadas
 *    en el horizonte geométrico μ_g + tablas de 8 bandas para perspectiva aérea finita (0→d).
 *  - ADL2 Tipo 2: espectrómetro perezoso de 32 bandas (386–774 nm, W·m⁻²·sr⁻¹·nm⁻¹).
 *  - ADDM v2: teselas DEM reales NASA PDS / USGS en uint16 (R16UI), máscara de procedencia
 *    de 4 clases, pirámide min/max conservadora y 24 sectores de penumbra solar (4,12").
 *  - ADPANO v2: panoramas equirectangulares 360° HDR Dual-WebP con ganancia RGB por canal.
 * Funciona tanto en navegador (fetch + DecompressionStream) como en Node (fs + zlib). */
(function (root) {
  "use strict";

  var HORIZ_OFFSET_RAD = -0.18;
  var HORIZ_STEP_RAD = 2.0e-5;

  // Matrices CIE 1931 XYZ (D65 lineal) -> Rec.709 / sRGB lineal y Display-P3 lineal
  var XYZ_TO_REC709 = [
     3.2404542, -1.5371385, -0.4985314,
    -0.9692660,  1.8760108,  0.0415560,
     0.0556434, -0.2040259,  1.0572252
  ]; // column-major para GLSL mat3; en CPU usar xyzToLinearRGB()

  function xyzToLinearRec709(x, y, z) {
    return [
       3.2404542 * x - 1.5371385 * y - 0.4985314 * z,
      -0.9692660 * x + 1.8760108 * y + 0.0415560 * z,
       0.0556434 * x - 0.2040259 * y + 1.0572252 * z
    ];
  }

  function xyzToLinearP3(x, y, z) {
    return [
       2.4934969 * x - 0.9313836 * y - 0.4027108 * z,
      -0.8294889 * x + 1.7626640 * y + 0.0236247 * z,
       0.0358458 * x - 0.0761724 * y + 0.9568845 * z
    ];
  }

  /** Curva fílmica AgX (inset -> log2 -> sigmoide de 6º orden -> outset) que preserva el matiz
   *  en aureolas naranjas (Venus/Titán) y azules cobalto (Neptuno/Marte) sin virar a amarillo/cian. */
  function agxTonemapLinearRGB(rLin, gLin, bLin) {
    var r = Math.max(0.0, rLin), g = Math.max(0.0, gLin), b = Math.max(0.0, bLin);
    // Matriz AgX Inset
    var ir = 0.84247906 * r + 0.07843360 * g + 0.07922375 * b;
    var ig = 0.04232824 * r + 0.87846864 * g + 0.07916613 * b;
    var ib = 0.04237565 * r + 0.07843360 * g + 0.87914297 * b;

    function curve(v) {
      var ev = (Math.log2(Math.max(1e-10, v)) + 12.47393) / 16.5;
      ev = ev < 0.0 ? 0.0 : (ev > 1.0 ? 1.0 : ev);
      var x2 = ev * ev, x4 = x2 * x2;
      var s = 15.5 * x4 * x2 - 40.14 * x4 * ev + 31.96 * x4 - 6.868 * x2 * ev + 0.4298 * x2 + 0.1191 * ev - 0.00232;
      s = s < 0.0 ? 0.0 : (s > 1.0 ? 1.0 : s);
      return Math.pow(s, 2.2);
    }

    var cr = curve(ir), cg = curve(ig), cb = curve(ib);
    // Matriz AgX Outset (inversa exacta de Inset)
    var or =  1.1968790 * cr - 0.09802088 * cg - 0.09902974 * cb;
    var og = -0.05289685 * cr + 1.1519031 * cg - 0.09896118 * cb;
    var ob = -0.05297163 * cr - 0.09804345 * cg + 1.1510737 * cb;
    return [
      Math.max(0.0, Math.min(1.0, or)),
      Math.max(0.0, Math.min(1.0, og)),
      Math.max(0.0, Math.min(1.0, ob))
    ];
  }

  /** Curva Khronos PBR Neutral para modo Laboratorio/Instrumento (fiel en bajos/medios tonos). */
  function pbrNeutralTonemapLinearRGB(rLin, gLin, bLin) {
    var r = Math.max(0.0, rLin), g = Math.max(0.0, gLin), b = Math.max(0.0, bLin);
    var startComp = 0.8 - 0.04;
    var desat = 0.15;
    var x = Math.min(r, Math.min(g, b));
    var offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
    r -= offset; g -= offset; b -= offset;
    var peak = Math.max(r, Math.max(g, b));
    if (peak < startComp) return [r, g, b];
    var d = 1.0 - startComp;
    var newPeak = 1.0 - (d * d) / (peak + d - startComp);
    var s = newPeak / Math.max(1e-12, peak);
    r *= s; g *= s; b *= s;
    var f = 1.0 - 1.0 / (desat * (peak - newPeak) + 1.0);
    return [
      r + f * (newPeak - r),
      g + f * (newPeak - g),
      b + f * (newPeak - b)
    ];
  }

  function srgbByteFromLinear(v) {
    var c = Math.max(0.0, Math.min(1.0, v));
    var s = c <= 0.0031308 ? 12.92 * c : (1.055 * Math.pow(c, 1.0 / 2.4) - 0.055);
    return Math.max(0, Math.min(255, Math.round(s * 255.0)));
  }

  /** Operador unificado de respuesta de cámara/ojo (mesópico + AgX o PBR Neutral + sRGB) compartido por CPU, GPU y tarjeta gris. */
  function tonemapRadianceToSRGB(radRGB, exposureGain, ambientLux, enableMesopic, toneMode) {
    var r = Math.max(0.0, radRGB[0]), g = Math.max(0.0, radRGB[1]), b = Math.max(0.0, radRGB[2]);
    if (enableMesopic && ambientLux < 50.0) {
      var rf = Math.max(0.0, Math.min(0.68, 1.0 - ambientLux / 50.0));
      var scot = 0.06 * r + 0.62 * g + 0.32 * b;
      r = r * (1.0 - rf) + 0.82 * scot * rf;
      g = g * (1.0 - rf) + 1.02 * scot * rf;
      b = b * (1.0 - rf) + 1.18 * scot * rf;
    }
    var mapped = (toneMode === "pbr" || toneMode === 1)
      ? pbrNeutralTonemapLinearRGB(r * exposureGain, g * exposureGain, b * exposureGain)
      : agxTonemapLinearRGB(r * exposureGain, g * exposureGain, b * exposureGain);
    return [srgbByteFromLinear(mapped[0]), srgbByteFromLinear(mapped[1]), srgbByteFromLinear(mapped[2])];
  }

  function encodeRGB9E5(x, y, z) {
    var rx = Math.max(0.0, Math.min(65408.0, x));
    var ry = Math.max(0.0, Math.min(65408.0, y));
    var rz = Math.max(0.0, Math.min(65408.0, z));
    var maxC = Math.max(rx, Math.max(ry, rz));
    if (maxC <= 1e-12) return 0 >>> 0;
    var expS = Math.max(0, Math.min(31, Math.floor(Math.log2(maxC)) + 16));
    var denom = Math.pow(2.0, expS - 24);
    if (Math.floor(maxC / denom + 0.5) === 512 && expS < 31) {
      expS += 1;
      denom *= 2.0;
    }
    var rm = Math.max(0, Math.min(511, Math.floor(rx / denom + 0.5)));
    var gm = Math.max(0, Math.min(511, Math.floor(ry / denom + 0.5)));
    var bm = Math.max(0, Math.min(511, Math.floor(rz / denom + 0.5)));
    return ((rm | (gm << 9) | (bm << 18) | (expS << 27)) >>> 0);
  }

  function decodeRGB9E5(u32) {
    var v = u32 >>> 0;
    var rm = v & 0x1ff;
    var gm = (v >>> 9) & 0x1ff;
    var bm = (v >>> 18) & 0x1ff;
    var expS = (v >>> 27) & 0x1f;
    var sc = Math.pow(2.0, expS - 24);
    return [rm * sc, gm * sc, bm * sc];
  }

  function float16ToFloat32(h) {
    var s = (h & 0x8000) >> 15;
    var e = (h & 0x7c00) >> 10;
    var f = h & 0x03ff;
    if (e === 0) return (s ? -1.0 : 1.0) * Math.pow(2.0, -14) * (f / 1024.0);
    if (e === 0x1f) return f ? NaN : (s ? -Infinity : Infinity);
    return (s ? -1.0 : 1.0) * Math.pow(2.0, e - 15) * (1.0 + f / 1024.0);
  }

  function decodeFloat16Array(buf, byteOffset, count) {
    var u16 = new Uint16Array(buf, byteOffset, count);
    var out = new Float32Array(count);
    for (var i = 0; i < count; i++) out[i] = float16ToFloat32(u16[i]);
    return out;
  }

  function readAscii(u8, off, len) {
    var s = "";
    for (var i = 0; i < len; i++) {
      var c = u8[off + i];
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s;
  }

  /** Fracción exacta del disco solar recortado por una arista recta a distancia firmada q (en radios α_☉,
   *  positiva cuando el centro solar está despejado) con oscurecimiento lineal de limbo u_λ:
   *  f_u(q) = [(1 − u)(arccos(−q) + q√(1 − q²)) + u(π/2)(2/3 + q − q³/3)] / [π(1 − u/3)]. */
  function solarLimbClippedFraction(q, uLimb) {
    if (q <= -1.0) return 0.0;
    if (q >= 1.0) return 1.0;
    var u = uLimb !== undefined ? uLimb : 0.63;
    var area = Math.acos(-q) + q * Math.sqrt(Math.max(0.0, 1.0 - q * q));
    var limbTerm = 0.5 * Math.PI * ((2.0 / 3.0) + q - (q * q * q) / 3.0);
    return ((1.0 - u) * area + u * limbTerm) / (Math.PI * (1.0 - u / 3.0));
  }

  function penumbraWidthMeters(distanceM, thetaSunRad) {
    return 2.0 * distanceM * Math.tan(0.5 * thetaSunRad);
  }

  function parseADL2Type1(arrayBuffer) {
    var dv = new DataView(arrayBuffer);
    var u8 = new Uint8Array(arrayBuffer);
    if (readAscii(u8, 0, 4) !== "ADL2") throw new Error("Invalid ADL2 magic");
    var ver = dv.getUint16(4, true);
    var kind = dv.getUint16(6, true);
    if (ver !== 2 || kind !== 1) throw new Error("Expected ADL2 v2 Type 1, got v" + ver + " k" + kind);

    var nh = dv.getUint16(8, true);
    var nvSky = dv.getUint16(10, true);
    var nvGnd = dv.getUint16(12, true);
    var ns = dv.getUint16(14, true);
    var nphi = dv.getUint16(16, true);
    var nspec = dv.getUint16(18, true);
    var radiusKm = dv.getFloat32(20, true);
    var baseKm = dv.getFloat32(24, true);
    var topKm = dv.getFloat32(28, true);
    var scaleMs = dv.getFloat32(32, true);
    var g2 = dv.getFloat32(36, true);
    var isVacuum = dv.getUint32(40, true) === 1;
    var alpha = dv.getUint32(44, true) / 1000000.0;
    var profileId = readAscii(u8, 48, 16);

    var off = 64;
    var hNodes = new Float32Array(arrayBuffer.slice(off, off + nh * 4)); off += nh * 4;
    var muSGrid = new Float32Array(arrayBuffer.slice(off, off + ns * 4)); off += ns * 4;
    var phiGrid = new Float32Array(arrayBuffer.slice(off, off + nphi * 4)); off += nphi * 4;
    var m8ToXYZ = new Float32Array(arrayBuffer.slice(off, off + 24 * 4)); off += 24 * 4;
    var alb8 = decodeFloat16Array(arrayBuffer, off, nspec); off += nspec * 2;

    var nSkyTex = nh * ns * nphi * nvSky;
    var nGndTex = nh * ns * nphi * nvGnd;
    var packedSky = new Uint32Array(arrayBuffer.slice(off, off + nSkyTex * 4)); off += nSkyTex * 4;
    var packedGnd = new Uint32Array(arrayBuffer.slice(off, off + nGndTex * 4)); off += nGndTex * 4;

    var tSun8 = decodeFloat16Array(arrayBuffer, off, nh * ns * nspec); off += nh * ns * nspec * 2;
    var eDiffXYZ = new Float32Array(arrayBuffer.slice(off, off + nh * ns * 3 * 4)); off += nh * ns * 3 * 4;
    var eDirXYZ = new Float32Array(arrayBuffer.slice(off, off + nh * ns * 3 * 4)); off += nh * ns * 3 * 4;
    var bExt8 = decodeFloat16Array(arrayBuffer, off, 36 * nspec); off += 36 * nspec * 2;
    var bSr8 = decodeFloat16Array(arrayBuffer, off, 36 * nspec); off += 36 * nspec * 2;
    var bSm8 = decodeFloat16Array(arrayBuffer, off, 36 * nspec); off += 36 * nspec * 2;
    var g18 = decodeFloat16Array(arrayBuffer, off, 36 * nspec);

    return {
      profileId: profileId,
      nh: nh, nvSky: nvSky, nvGnd: nvGnd, ns: ns, nphi: nphi, nspec: nspec,
      radiusKm: radiusKm, baseKm: baseKm, topKm: topKm, scaleMs: scaleMs,
      g2: g2, alpha: alpha, isVacuum: isVacuum,
      hNodes: hNodes, muSGrid: muSGrid, phiGrid: phiGrid,
      m8ToXYZ: m8ToXYZ, alb8: alb8,
      packedSky: packedSky, packedGnd: packedGnd,
      tSun8: tSun8, eDiffXYZ: eDiffXYZ, eDirXYZ: eDirXYZ,
      bExt8: bExt8, bSr8: bSr8, bSm8: bSm8, g18: g18
    };
  }

  function findBracket(arr, val) {
    var n = arr.length;
    if (val <= arr[0]) return { i0: 0, i1: 0, f: 0.0 };
    if (val >= arr[n - 1]) return { i0: n - 1, i1: n - 1, f: 0.0 };
    var lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      var mid = (lo + hi) >> 1;
      if (arr[mid] <= val) lo = mid; else hi = mid;
    }
    var span = arr[hi] - arr[lo];
    return { i0: lo, i1: hi, f: span > 1e-12 ? (val - arr[lo]) / span : 0.0 };
  }

  /** Muestreo en CPU de L_ms (CIE XYZ a 1 au, escalado por 1/r²) respetando las DOS ramas sin cruzar μ_g. */
  function sampleADL2SkyXYZ(adl, hKm, muV, muS, deltaPhiRad, rAU) {
    if (adl.isVacuum) return [0.0, 0.0, 0.0];
    var rScale = 1.0 / (rAU * rAU);
    var hp = Math.max(0.0, hKm - adl.baseKm);
    var rb = adl.radiusKm + adl.baseKm;
    var muG = -Math.sqrt(hp * (2.0 * rb + hp)) / (rb + hp);
    var isSky = muV >= muG;

    var tCoord;
    var nv, arr;
    if (isSky) {
      tCoord = Math.sqrt(Math.max(0.0, Math.min(1.0, (muV - muG) / Math.max(1e-6, 1.0 - muG))));
      nv = adl.nvSky;
      arr = adl.packedSky;
    } else {
      tCoord = Math.sqrt(Math.max(0.0, Math.min(1.0, (muG - muV) / Math.max(1e-6, 1.0 + muG))));
      nv = adl.nvGnd;
      arr = adl.packedGnd;
    }

    var fv = tCoord * (nv - 1);
    var iv0 = Math.min(nv - 1, Math.max(0, Math.floor(fv)));
    var iv1 = Math.min(nv - 1, iv0 + 1);
    var tv = fv - iv0;

    // Interpolar exactamente en las mismas coordenadas transformadas que el shader GLSL (paridad CPU/GPU):
    var uh = Math.sqrt(Math.max(0.0, Math.min(1.0, (hKm - adl.baseKm) / Math.max(1e-3, adl.topKm - adl.baseKm)))) * (adl.nh - 1);
    var ih0 = Math.min(adl.nh - 1, Math.max(0, Math.floor(uh)));
    var ih1 = Math.min(adl.nh - 1, ih0 + 1);
    var fh = uh - ih0;

    var sgnS = muS < 0.0 ? -1.0 : (muS > 0.0 ? 1.0 : 0.0);
    var us = Math.max(0.0, Math.min(adl.ns - 1, ((sgnS * Math.sqrt(Math.abs(muS)) + 0.42) / 1.42) * (adl.ns - 1)));
    var is0 = Math.min(adl.ns - 1, Math.max(0, Math.floor(us)));
    var is1 = Math.min(adl.ns - 1, is0 + 1);
    var fs = us - is0;

    var dPhi = Math.abs(deltaPhiRad) % (2.0 * Math.PI);
    if (dPhi > Math.PI) dPhi = 2.0 * Math.PI - dPhi;
    var qPhi = Math.acos(Math.max(-1.0, Math.min(1.0, 1.0 - (2.0 * dPhi / Math.PI)))) / Math.PI;
    var uphi = Math.max(0.0, Math.min(adl.nphi - 1, qPhi * (adl.nphi - 1)));
    var ip0 = Math.min(adl.nphi - 1, Math.max(0, Math.floor(uphi)));
    var ip1 = Math.min(adl.nphi - 1, ip0 + 1);
    var fp = uphi - ip0;

    var ns = adl.ns, nphi = adl.nphi;
    function fetchXYZ(ih, is, ip, iv) {
      var idx = (((ih * ns + is) * nphi + ip) * nv) + iv;
      return decodeRGB9E5(arr[idx]);
    }

    var acc = [0.0, 0.0, 0.0];
    var wh = [1.0 - fh, fh], ihs = [ih0, ih1];
    var ws = [1.0 - fs, fs], iss = [is0, is1];
    var wp = [1.0 - fp, fp], ips = [ip0, ip1];
    var wv = [1.0 - tv, tv], ivs = [iv0, iv1];

    for (var a = 0; a < 2; a++) {
      if (wh[a] <= 0.0) continue;
      for (var b = 0; b < 2; b++) {
        if (ws[b] <= 0.0) continue;
        for (var c = 0; c < 2; c++) {
          if (wp[c] <= 0.0) continue;
          for (var d = 0; d < 2; d++) {
            var w = wh[a] * ws[b] * wp[c] * wv[d];
            if (w <= 0.0) continue;
            var p = fetchXYZ(ihs[a], iss[b], ips[c], ivs[d]);
            acc[0] += w * p[0];
            acc[1] += w * p[1];
            acc[2] += w * p[2];
          }
        }
      }
    }
    var mul = adl.scaleMs * rScale;
    return [acc[0] * mul, acc[1] * mul, acc[2] * mul];
  }

  function sampleADL2IrradianceXYZ(adl, hKm, muS, rAU) {
    var rScale = 1.0 / (rAU * rAU);
    var bh = findBracket(adl.hNodes, hKm);
    var bs = findBracket(adl.muSGrid, muS);
    var ns = adl.ns;
    var dir = [0.0, 0.0, 0.0], dif = [0.0, 0.0, 0.0];
    var wh = [1.0 - bh.f, bh.f], ihs = [bh.i0, bh.i1];
    var ws = [1.0 - bs.f, bs.f], iss = [bs.i0, bs.i1];
    for (var a = 0; a < 2; a++) {
      for (var b = 0; b < 2; b++) {
        var w = wh[a] * ws[b];
        if (w <= 0.0) continue;
        var base = (ihs[a] * ns + iss[b]) * 3;
        for (var c = 0; c < 3; c++) {
          dif[c] += w * adl.eDiffXYZ[base + c] * rScale;
          dir[c] += w * adl.eDirXYZ[base + c] * rScale;
        }
      }
    }
    return { directXYZ: dir, diffuseXYZ: dif, ambientLux: Math.max(0.02, (127500.0 / 1361.0) * (dir[1] + dif[1])) };
  }

  /** Muestreo bilineal en (uh, us) de la transmitancia solar directa de 8 bandas correlated-k (paridad 1:1 con GPU). */
  function sampleADL2SunTrans8(adl, hKm, muS) {
    var out = new Float32Array(8);
    if (!adl || adl.isVacuum) {
      var v = muS > 0.0 ? 1.0 : 0.0;
      for (var k = 0; k < 8; k++) out[k] = v;
      return out;
    }
    var uh = Math.sqrt(Math.max(0.0, Math.min(1.0, (hKm - adl.baseKm) / Math.max(1e-3, adl.topKm - adl.baseKm)))) * (adl.nh - 1);
    var ih0 = Math.min(adl.nh - 1, Math.max(0, Math.floor(uh)));
    var ih1 = Math.min(adl.nh - 1, ih0 + 1);
    var fh = uh - ih0;

    var sgnS = muS < 0.0 ? -1.0 : (muS > 0.0 ? 1.0 : 0.0);
    var us = Math.max(0.0, Math.min(adl.ns - 1, ((sgnS * Math.sqrt(Math.abs(muS)) + 0.42) / 1.42) * (adl.ns - 1)));
    var is0 = Math.min(adl.ns - 1, Math.max(0, Math.floor(us)));
    var is1 = Math.min(adl.ns - 1, is0 + 1);
    var fs = us - is0;

    var ns = adl.ns;
    for (var b = 0; b < 8; b++) {
      var v00 = adl.tSun8[(ih0 * ns + is0) * 8 + b];
      var v01 = adl.tSun8[(ih0 * ns + is1) * 8 + b];
      var v10 = adl.tSun8[(ih1 * ns + is0) * 8 + b];
      var v11 = adl.tSun8[(ih1 * ns + is1) * 8 + b];
      out[b] = (1.0 - fh) * ((1.0 - fs) * v00 + fs * v01) + fh * ((1.0 - fs) * v10 + fs * v11);
    }
    return out;
  }

  /** Proyecta un vector de 8 bandas solares a Rec.709 lineal usando m8ToXYZ y CIE XYZ D65 (escala 1361 W/m²). */
  function projectADL2Bands8ToRGB(adl, vals8, scale) {
    var x = 0.0, y = 0.0, z = 0.0;
    var m = adl.m8ToXYZ;
    for (var b = 0; b < 8; b++) {
      var vb = vals8[b];
      x += m[b] * vb;
      y += m[8 + b] * vb;
      z += m[16 + b] * vb;
    }
    var rgb = xyzToLinearRec709(x * scale, y * scale, z * scale);
    return [Math.max(0.0, rgb[0]), Math.max(0.0, rgb[1]), Math.max(0.0, rgb[2])];
  }

  function sampleADL2SunTransRGB(adl, hKm, muS) {
    var t8 = sampleADL2SunTrans8(adl, hKm, muS);
    var rgb = projectADL2Bands8ToRGB(adl, t8, 1.0 / 1361.0);
    return [Math.min(1.0, rgb[0]), Math.min(1.0, rgb[1]), Math.min(1.0, rgb[2])];
  }

  function parseADL2Type2(arrayBuffer) {
    var dv = new DataView(arrayBuffer);
    var u8 = new Uint8Array(arrayBuffer);
    if (readAscii(u8, 0, 4) !== "ADL2" || dv.getUint16(6, true) !== 2) {
      throw new Error("Invalid ADL2 Type 2 spectrometer tile");
    }
    var nvSky = dv.getUint16(10, true);
    var nvGnd = dv.getUint16(12, true);
    var ns = dv.getUint16(14, true);
    var nphi = dv.getUint16(16, true);
    var nspec = dv.getUint16(18, true);
    var radiusKm = dv.getFloat32(20, true);
    var baseKm = dv.getFloat32(24, true);
    var profileId = readAscii(u8, 48, 16);

    var off = 64;
    var wl32 = new Float32Array(arrayBuffer.slice(off, off + nspec * 4)); off += nspec * 4;
    var muSGrid = new Float32Array(arrayBuffer.slice(off, off + ns * 4)); off += ns * 4;
    var phiGrid = new Float32Array(arrayBuffer.slice(off, off + nphi * 4)); off += nphi * 4;
    var nvTot = nvSky + nvGnd;
    var spec32 = decodeFloat16Array(arrayBuffer, off, ns * nphi * nvTot * nspec); off += ns * nphi * nvTot * nspec * 2;
    var tZen32 = decodeFloat16Array(arrayBuffer, off, ns * nspec); off += ns * nspec * 2;
    var eTot32 = decodeFloat16Array(arrayBuffer, off, ns * nspec);

    return {
      profileId: profileId, nvSky: nvSky, nvGnd: nvGnd, ns: ns, nphi: nphi, nspec: nspec,
      radiusKm: radiusKm, baseKm: baseKm, wl32: wl32, muSGrid: muSGrid, phiGrid: phiGrid,
      spec32: spec32, tZen32: tZen32, eTot32: eTot32
    };
  }

  function querySpectrum32(t2, hObsKm, muV, muS, deltaPhiRad, rAU) {
    var rScale = 1.0 / (rAU * rAU);
    var hp = Math.max(0.0, hObsKm - t2.baseKm);
    var rb = t2.radiusKm + t2.baseKm;
    var muG = -Math.sqrt(hp * (2.0 * rb + hp)) / (rb + hp);
    var iv0, iv1, tv;
    if (muV >= muG) {
      var ts = Math.sqrt(Math.max(0.0, Math.min(1.0, (muV - muG) / Math.max(1e-6, 1.0 - muG)))) * (t2.nvSky - 1);
      iv0 = Math.min(t2.nvSky - 1, Math.floor(ts));
      iv1 = Math.min(t2.nvSky - 1, iv0 + 1);
      tv = ts - iv0;
    } else {
      var tg = Math.sqrt(Math.max(0.0, Math.min(1.0, (muG - muV) / Math.max(1e-6, 1.0 + muG)))) * (t2.nvGnd - 1);
      var ig = Math.min(t2.nvGnd - 1, Math.floor(tg));
      iv0 = t2.nvSky + ig;
      iv1 = t2.nvSky + Math.min(t2.nvGnd - 1, ig + 1);
      tv = tg - ig;
    }
    var bs = findBracket(t2.muSGrid, muS);
    var dPhi = Math.abs(deltaPhiRad) % (2.0 * Math.PI);
    if (dPhi > Math.PI) dPhi = 2.0 * Math.PI - dPhi;
    var bp = findBracket(t2.phiGrid, dPhi);

    var out = new Float32Array(t2.nspec);
    var nvTot = t2.nvSky + t2.nvGnd;
    var ws = [1.0 - bs.f, bs.f], iss = [bs.i0, bs.i1];
    var wp = [1.0 - bp.f, bp.f], ips = [bp.i0, bp.i1];
    var wv = [1.0 - tv, tv], ivs = [iv0, iv1];

    for (var b = 0; b < 2; b++) {
      for (var c = 0; c < 2; c++) {
        for (var d = 0; d < 2; d++) {
          var w = ws[b] * wp[c] * wv[d] * rScale;
          if (w <= 0.0) continue;
          var base = (((iss[b] * t2.nphi + ips[c]) * nvTot + ivs[d]) * t2.nspec);
          for (var k = 0; k < t2.nspec; k++) out[k] += w * t2.spec32[base + k];
        }
      }
    }
    var tSunOut = new Float32Array(t2.nspec);
    for (var m = 0; m < t2.nspec; m++) {
      tSunOut[m] = ws[0] * t2.tZen32[iss[0] * t2.nspec + m] + ws[1] * t2.tZen32[iss[1] * t2.nspec + m];
    }
    return { wavelengthsNm: t2.wl32, radiancePerNm: out, directSunTrans32: tSunOut };
  }

  function decodeDeltaRowsU16(buf, byteOffset, rows, cols) {
    var src = new Uint16Array(buf, byteOffset, rows * cols);
    var dst = new Uint16Array(rows * cols);
    for (var r = 0; r < rows; r++) {
      var rowBase = r * cols;
      var acc = src[rowBase];
      dst[rowBase] = acc;
      for (var c = 1; c < cols; c++) {
        acc = (acc + src[rowBase + c]) & 0xffff;
        dst[rowBase + c] = acc;
      }
    }
    return dst;
  }

  function parseADDMDem(arrayBuffer) {
    var dv = new DataView(arrayBuffer);
    var u8 = new Uint8Array(arrayBuffer);
    if (readAscii(u8, 0, 4) !== "ADDM" || dv.getUint16(4, true) !== 2) {
      throw new Error("Invalid ADDM v2 DEM package");
    }
    var width = dv.getUint16(6, true);
    var height = dv.getUint16(8, true);
    var horGrid = dv.getUint16(10, true);
    var nSectors = dv.getUint16(12, true);
    var brdfId = dv.getUint16(14, true);
    var cellM = dv.getFloat32(16, true);
    var zMinM = dv.getFloat32(20, true);
    var zSpanM = dv.getFloat32(24, true);
    var obsIx = dv.getFloat32(28, true);
    var obsIy = dv.getFloat32(32, true);
    var obsGroundM = dv.getFloat32(36, true);
    var eyeM = dv.getFloat32(40, true);
    var defaultYawDeg = dv.getFloat32(44, true);
    var stationId = readAscii(u8, 48, 16);

    var off = 64;
    var gridU16 = decodeDeltaRowsU16(arrayBuffer, off, height, width);
    off += width * height * 2;
    var metaU8 = new Uint8Array(arrayBuffer.slice(off, off + width * height));
    off += width * height;
    var obsHoriz720 = new Float32Array(arrayBuffer.slice(off, off + 720 * 4));
    off += 720 * 4;
    var horInterleaved = decodeDeltaRowsU16(arrayBuffer, off, horGrid, horGrid * nSectors * 2);

    // Convertir alturas métricas para consultas rápidas en CPU y construir pirámide máx 64×64
    var elevM = new Float32Array(width * height);
    for (var i = 0; i < width * height; i++) {
      var q = gridU16[i];
      elevM[i] = q === 0 ? obsGroundM : (zMinM + ((q - 1.0) / 65533.0) * zSpanM);
    }

    return {
      stationId: stationId,
      width: width, height: height, horGrid: horGrid, nSectors: nSectors, brdfId: brdfId,
      cellM: cellM, zMinM: zMinM, zSpanM: zSpanM,
      obsIx: obsIx, obsIy: obsIy, obsGroundM: obsGroundM, eyeM: eyeM,
      defaultYawDeg: defaultYawDeg,
      gridU16: gridU16, metaU8: metaU8, obsHoriz720: obsHoriz720,
      horInterleaved: horInterleaved, elevM: elevM
    };
  }

  function sampleObserverHorizonRad(dem, azRad) {
    if (!dem || !dem.obsHoriz720) return -0.02;
    var twoPi = 2.0 * Math.PI;
    var a = ((azRad % twoPi) + twoPi) % twoPi;
    var fk = (a / twoPi) * 720.0;
    var k0 = Math.floor(fk) % 720;
    var k1 = (k0 + 1) % 720;
    var t = fk - Math.floor(fk);
    return dem.obsHoriz720[k0] * (1.0 - t) + dem.obsHoriz720[k1] * t;
  }

  /** Consulta las cotas [hMinRad, hMaxRad] del receptor (ix, iy en rejilla 0..255) hacia acimut solar azRad. */
  function sampleReceiverHorizonBounds(dem, fx256, fy256, sunAzRad) {
    var gx = Math.max(0, Math.min(dem.horGrid - 1, Math.floor(fx256 * 0.5)));
    var gy = Math.max(0, Math.min(dem.horGrid - 1, Math.floor(fy256 * 0.5)));
    var twoPi = 2.0 * Math.PI;
    var a = ((sunAzRad % twoPi) + twoPi) % twoPi;
    var sec = Math.floor((a / twoPi) * dem.nSectors + 0.5) % dem.nSectors;
    var base = ((gy * dem.horGrid + gx) * dem.nSectors + sec) * 2;
    var lo = HORIZ_OFFSET_RAD + dem.horInterleaved[base] * HORIZ_STEP_RAD;
    var hi = HORIZ_OFFSET_RAD + dem.horInterleaved[base + 1] * HORIZ_STEP_RAD;
    return [lo, hi];
  }

  // ===================== DESCOMPRESIÓN GZIP Y CACHÉ ASÍNCRONA =====================

  function gunzipArrayBufferAsync(rawBuf) {
    var u8 = new Uint8Array(rawBuf);
    // Si el servidor/CDN ya retiró Content-Encoding y empieza por "ADL2" o "ADDM", devolver tal cual!
    if (u8.length >= 4 && u8[0] === 0x41 && u8[1] === 0x44 && (u8[2] === 0x4c || u8[2] === 0x44)) {
      return Promise.resolve(rawBuf);
    }
    if (typeof DecompressionStream !== "undefined" && typeof Response !== "undefined") {
      var ds = new DecompressionStream("gzip");
      var writer = ds.writable.getWriter();
      writer.write(u8);
      writer.close();
      return new Response(ds.readable).arrayBuffer();
    }
    if (typeof require === "function") {
      var zlib = require("zlib");
      var out = zlib.gunzipSync(Buffer.from(u8));
      return Promise.resolve(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength));
    }
    return Promise.reject(new Error("DecompressionStream('gzip') not available"));
  }

  var cacheT1 = {};
  var cacheT2 = {};
  var cacheDEM = {};
  var adlManifestPromise = null;

  function ensureADL2ManifestHashes(prefix) {
    if (adlManifestPromise) return adlManifestPromise;
    if (typeof fetch !== "function") return Promise.resolve({});
    adlManifestPromise = fetch(prefix + "manifest.json")
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var map = {};
        var list = (j && j.profiles) || [];
        for (var i = 0; i < list.length; i++) {
          var p = list[i];
          if (p.type1_file && p.type1_sha256) map[p.type1_file] = p.type1_sha256;
          if (p.type2_file && p.type2_sha256) map[p.type2_file] = p.type2_sha256;
        }
        return map;
      })
      .catch(function () { return {}; });
    return adlManifestPromise;
  }

  function verifySha256PrefixIfPossible(rawBuf, expectedPrefix, url) {
    if (!expectedPrefix || typeof crypto === "undefined" || !crypto.subtle || typeof crypto.subtle.digest !== "function") {
      return Promise.resolve(rawBuf);
    }
    var u8 = new Uint8Array(rawBuf);
    // Si un proxy descomprimió el flujo en tránsito, omitir hash del comprimido:
    if (u8.length >= 2 && !(u8[0] === 0x1f && u8[1] === 0x8b)) return Promise.resolve(rawBuf);
    return crypto.subtle.digest("SHA-256", rawBuf).then(function (dig) {
      var b = new Uint8Array(dig);
      var hex = "";
      for (var i = 0; i < 8; i++) hex += (b[i] < 16 ? "0" : "") + b[i].toString(16);
      if (hex.slice(0, expectedPrefix.length) !== expectedPrefix) {
        throw new Error("SHA-256 mismatch on " + url + " (" + hex + " vs " + expectedPrefix + ")");
      }
      return rawBuf;
    });
  }

  function fetchGzipBinary(url, signal, expectedShaPrefix) {
    return fetch(url, { signal: signal }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status + " loading " + url);
      return r.arrayBuffer();
    }).then(function (rawBuf) {
      return verifySha256PrefixIfPossible(rawBuf, expectedShaPrefix, url);
    }).then(gunzipArrayBufferAsync);
  }

  function loadADL2Profile(profileId, baseUrl, signal) {
    if (cacheT1[profileId]) return Promise.resolve(cacheT1[profileId]);
    var prefix = baseUrl || "assets/adl2/";
    var fname = profileId + "_adl2.bin.gz";
    return ensureADL2ManifestHashes(prefix).then(function (hashes) {
      return fetchGzipBinary(prefix + fname, signal, hashes[fname]);
    }).then(function (buf) {
      var parsed = parseADL2Type1(buf);
      cacheT1[profileId] = parsed;
      return parsed;
    });
  }

  function loadADL2Spectrometer(profileId, baseUrl, signal) {
    if (cacheT2[profileId]) return Promise.resolve(cacheT2[profileId]);
    var prefix = baseUrl || "assets/adl2/";
    var fname = profileId + "_spec32.bin.gz";
    return ensureADL2ManifestHashes(prefix).then(function (hashes) {
      return fetchGzipBinary(prefix + fname, signal, hashes[fname]);
    }).then(function (buf) {
      var parsed = parseADL2Type2(buf);
      cacheT2[profileId] = parsed;
      return parsed;
    });
  }

  function loadStationDEMPackage(stationId, baseUrl, signal) {
    if (cacheDEM[stationId]) return Promise.resolve(cacheDEM[stationId]);
    var prefix = baseUrl || "assets/dem/";
    var pDem = fetchGzipBinary(prefix + stationId + "_dem.bin.gz", signal).then(parseADDMDem);
    var pImg = (typeof createImageBitmap === "function")
      ? fetch(prefix + stationId + "_albedo.webp", { signal: signal })
          .then(function (r) { return r.blob(); })
          .then(function (b) { return createImageBitmap(b, { premultiplyAlpha: "none", colorSpaceConversion: "none" }); })
          .catch(function () { return null; })
      : Promise.resolve(null);
    return Promise.all([pDem, pImg]).then(function (res) {
      res[0].albedoBitmap = res[1];
      cacheDEM[stationId] = res[0];
      return res[0];
    });
  }

  var api = {
    HORIZ_OFFSET_RAD: HORIZ_OFFSET_RAD,
    HORIZ_STEP_RAD: HORIZ_STEP_RAD,
    XYZ_TO_REC709: XYZ_TO_REC709,
    xyzToLinearRec709: xyzToLinearRec709,
    xyzToLinearP3: xyzToLinearP3,
    agxTonemapLinearRGB: agxTonemapLinearRGB,
    pbrNeutralTonemapLinearRGB: pbrNeutralTonemapLinearRGB,
    tonemapRadianceToSRGB: tonemapRadianceToSRGB,
    encodeRGB9E5: encodeRGB9E5,
    decodeRGB9E5: decodeRGB9E5,
    float16ToFloat32: float16ToFloat32,
    solarLimbClippedFraction: solarLimbClippedFraction,
    penumbraWidthMeters: penumbraWidthMeters,
    parseADL2Type1: parseADL2Type1,
    parseADL2Type2: parseADL2Type2,
    sampleADL2SkyXYZ: sampleADL2SkyXYZ,
    sampleADL2IrradianceXYZ: sampleADL2IrradianceXYZ,
    sampleADL2SunTrans8: sampleADL2SunTrans8,
    projectADL2Bands8ToRGB: projectADL2Bands8ToRGB,
    sampleADL2SunTransRGB: sampleADL2SunTransRGB,
    querySpectrum32: querySpectrum32,
    parseADDMDem: parseADDMDem,
    sampleObserverHorizonRad: sampleObserverHorizonRad,
    sampleReceiverHorizonBounds: sampleReceiverHorizonBounds,
    loadADL2Profile: loadADL2Profile,
    loadADL2Spectrometer: loadADL2Spectrometer,
    loadStationDEMPackage: loadStationDEMPackage
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.ADLLoader = api;
  }
})(typeof self !== "undefined" ? self : this);
