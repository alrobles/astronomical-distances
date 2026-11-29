/* js/cielo.js — Controlador v2.0 de cielo.html (Modo Contemplación + Cajón de Instrumentos,
 * arrastre directo del Sol, carga progresiva ADL2/ADDM/Panos 360° con guardas de generación
 * y espectrómetro de 32 bandas calibrado por altitud) */
(function () {
  "use strict";

  var Astro = window.Astro;
  var RT = window.Raytracer;
  var ADL = window.ADLLoader;
  var $ = function (id) { return document.getElementById(id); };
  var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var CINE_WORLDS = { mercury: 1, venus_clouds: 1, earth: 1, mars: 1, saturn: 1, neptune: 1, pluto: 1 };

  var STATION_DEFAULTS = {
    mercury:       { elev: 1.8,  az: 90.0,  yaw: 90.0,  pitch: 8.5,  nu: 0.0 },
    venus_surface: { elev: 38.0, az: 20.0,  yaw: 20.0,  pitch: 12.0, nu: 90.0 },
    venus_clouds:  { elev: 24.0, az: 0.0,   yaw: 0.0,   pitch: 12.0, nu: 90.0 },
    venus_top:     { elev: 18.0, az: 0.0,   yaw: 0.0,   pitch: 11.0, nu: 90.0 },
    earth:         { elev: 6.5,  az: 88.0,  yaw: 88.0,  pitch: 9.0,  nu: 90.0 },
    mars:          { elev: 3.2,  az: 265.0, yaw: 260.0, pitch: 8.5,  nu: 90.0 },
    jupiter:       { elev: 15.0, az: 0.0,   yaw: 0.0,   pitch: 12.0, nu: 90.0 },
    europa:        { elev: 9.5,  az: 90.0,  yaw: 90.0,  pitch: 9.0,  nu: 90.0 },
    saturn:        { elev: 14.0, az: 0.0,   yaw: 0.0,   pitch: 20.0, nu: 90.0 },
    titan:         { elev: 26.0, az: 35.0,  yaw: 35.0,  pitch: 11.0, nu: 90.0 },
    uranus:        { elev: 14.0, az: 0.0,   yaw: 0.0,   pitch: 12.0, nu: 90.0 },
    neptune:       { elev: 13.0, az: 0.0,   yaw: 0.0,   pitch: 12.0, nu: 90.0 },
    pluto:         { elev: 8.5,  az: 255.0, yaw: 255.0, pitch: 9.5,  nu: 90.0 }
  };

  var state = {
    worldId: "mars",
    nuDeg: 90.0,
    rAU: 1.5237,
    sunElevDeg: 3.2,
    sunAzDeg: 265.0,
    exposureMode: "adapted",
    exposureEV: 0.0,
    toneMode: "agx",
    viewMode: "live", // "live" | "pano360" | "cine"
    showProvenance: false,
    splitEarth: false,
    camPitchDeg: 8.5,
    camYawDeg: 260.0,
    fovYDeg: 50.0,
    loupeZoom12x: false,
    userSetLoupe: false,
    labOpen: false
  };

  var customInitElev = null;
  var customInitMode = null;
  if (location.hash && location.hash.length > 1) {
    var parts = location.hash.slice(1).split("&");
    if (parts[0] && Astro.WORLD_BY_ID[parts[0]]) state.worldId = parts[0];
    for (var hi = 1; hi < parts.length; hi++) {
      var kv = parts[hi].split("=");
      if (kv[0] === "el") {
        var elParsed = parseFloat(kv[1]);
        if (Number.isFinite(elParsed)) customInitElev = Math.max(-18.0, Math.min(90.0, elParsed));
      }
      if (kv[0] === "mode" && (kv[1] === "pano360" || kv[1] === "cine" || kv[1] === "live")) customInitMode = kv[1];
    }
  }

  var skyCv = $("skyCanvas");
  var loupeCv = $("loupeCanvas");
  var specCv = $("specCanvas");
  var renderer = RT.createSkyRenderer(skyCv);
  $("engineBadge").textContent = renderer.mode === "webgl2"
    ? ("Motor: WebGL2 GLSL 300 es" + (renderer.supportsP3 ? " · Display-P3" : " · sRGB"))
    : "Vista previa CPU Canvas 2D (sin DEM R16UI ni 360° GPU)";

  var panoManifestByWorld = null;
  var panoManifestPromise = null;
  var activeAbort = null;
  var worldGen = 0;
  var specReqSeq = 0;
  var loadedFlags = { adl: {}, dem: {}, pano: {} };
  var lastProbeCoords = { nx: 0.5, ny: 0.5 };
  var dirty = false;
  var lastPack = null;

  // Construir muelle horizontal de 13 estaciones con roving tabindex y navegación por flechas WAI-ARIA
  var tabsBox = $("worldTabs");
  Astro.WORLDS.forEach(function (w) {
    var btn = document.createElement("button");
    btn.type = "button";
    var isInit = w.id === state.worldId;
    btn.className = "wtab" + (isInit ? " on" : "");
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(isInit));
    btn.setAttribute("aria-controls", "skyCanvas");
    btn.tabIndex = isInit ? 0 : -1;
    btn.dataset.wid = w.id;
    var tag = (w.station && w.station.demId) ? (w.shortLabel + " · DEM") : w.shortLabel;
    btn.innerHTML = "<b>" + w.name + "</b><small>" + tag + "</small>";
    btn.addEventListener("click", function () {
      selectWorld(w.id, true);
    });
    tabsBox.appendChild(btn);
  });

  tabsBox.addEventListener("keydown", function (e) {
    var tabs = Array.prototype.slice.call(tabsBox.children);
    var curIdx = -1;
    for (var i = 0; i < tabs.length; i++) {
      if (tabs[i].dataset.wid === state.worldId) { curIdx = i; break; }
    }
    if (curIdx < 0) return;
    var nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (curIdx + 1) % tabs.length;
    else if (e.key === "ArrowLeft") nextIdx = (curIdx - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = tabs.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      selectWorld(tabs[nextIdx].dataset.wid, true);
      tabs[nextIdx].focus();
    }
  });

  function ensurePanoManifest() {
    if (panoManifestByWorld) return Promise.resolve(panoManifestByWorld);
    if (panoManifestPromise) return panoManifestPromise;
    if (typeof fetch !== "function") return Promise.resolve({});
    panoManifestPromise = fetch("assets/panos/manifest.json")
      .then(function (r) { return r.ok ? r.json() : { panoramas: [] }; })
      .then(function (j) {
        var map = {};
        var list = (j && j.panoramas) || [];
        for (var i = 0; i < list.length; i++) map[list[i].world_id || list[i].scene] = list[i];
        panoManifestByWorld = map;
        return map;
      })
      .catch(function () {
        panoManifestPromise = null;
        return {};
      });
    return panoManifestPromise;
  }

  function loadPanoramaIntoGPU(worldId, signal) {
    if (loadedFlags.pano[worldId] || typeof createImageBitmap !== "function") {
      return Promise.resolve(loadedFlags.pano[worldId] || null);
    }
    return ensurePanoManifest().then(function (map) {
      var info = map[worldId];
      if (!info) return null;
      var pSdr = fetch("assets/panos/" + info.sdr_file, { signal: signal })
        .then(function (r) { if (!r.ok) throw new Error("sdr"); return r.blob(); })
        .then(function (b) { return createImageBitmap(b, { premultiplyAlpha: "none", colorSpaceConversion: "none" }); });
      var pGain = fetch("assets/panos/" + info.gain_file, { signal: signal })
        .then(function (r) { if (!r.ok) throw new Error("gain"); return r.blob(); })
        .then(function (b) { return createImageBitmap(b, { premultiplyAlpha: "none", colorSpaceConversion: "none" }); });
      return Promise.all([pSdr, pGain]).then(function (imgs) {
        renderer.registerPanoramaPackage(worldId, info, imgs[0], imgs[1]);
        loadedFlags.pano[worldId] = info;
        return info;
      });
    }).catch(function () { return null; });
  }

  function applyBakedPanoramaMetaIfActive(info, expectedWorldId, expectedGen) {
    if (!info || expectedGen !== worldGen || state.worldId !== expectedWorldId || state.viewMode !== "pano360") return;
    state.sunElevDeg = info.sun_elev_deg;
    state.sunAzDeg = info.sun_az_deg;
    $("slElev").value = String(state.sunElevDeg);
    if ($("slAz")) $("slAz").value = String(Math.round(state.sunAzDeg));
    updateAssetPill();
    requestRender();
  }

  function progressiveLoadCurrentWorld() {
    if (!ADL) return;
    if (activeAbort && typeof AbortController !== "undefined") activeAbort.abort();
    var ctrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
    activeAbort = ctrl;
    var sig = ctrl ? ctrl.signal : undefined;
    var reqWorld = state.worldId;
    var reqGen = ++worldGen;
    var w = Astro.getWorld(reqWorld);
    var st = w.station || {};

    updateAssetPill();

    if (st.profileId && !loadedFlags.adl[st.profileId]) {
      ADL.loadADL2Profile(st.profileId, "assets/adl2/", sig).then(function (adl) {
        renderer.registerADL2Profile(st.profileId, adl);
        loadedFlags.adl[st.profileId] = adl;
        if (state.worldId === reqWorld) { updateAssetPill(); requestRender(); }
      }).catch(function () {});
    }

    if (st.demId && !loadedFlags.dem[st.demId]) {
      ADL.loadStationDEMPackage(st.demId, "assets/dem/", sig).then(function (dem) {
        renderer.registerDEMPackage(st.demId, dem);
        loadedFlags.dem[st.demId] = dem;
        if (state.worldId === reqWorld) { updateAssetPill(); requestRender(); }
      }).catch(function () {});
    }

    if (state.splitEarth) {
      if (!loadedFlags.adl.earth) {
        ADL.loadADL2Profile("earth").then(function (a) { renderer.registerADL2Profile("earth", a); loadedFlags.adl.earth = a; requestRender(); }).catch(function () {});
      }
      if (!loadedFlags.dem.earth_hawaii) {
        ADL.loadStationDEMPackage("earth_hawaii").then(function (d) { renderer.registerDEMPackage("earth_hawaii", d); loadedFlags.dem.earth_hawaii = d; requestRender(); }).catch(function () {});
      }
    }

    if (state.viewMode === "pano360") {
      loadPanoramaIntoGPU(reqWorld, sig).then(function (info) {
        if (info) applyBakedPanoramaMetaIfActive(info, reqWorld, reqGen);
      });
    }
  }

  function updateAssetPill() {
    var w = Astro.getWorld(state.worldId);
    var st = w.station || {};
    var parts = [];
    if (state.viewMode === "pano360") {
      parts.push(loadedFlags.pano[w.id] ? "360° Cycles HDR" : "Cargando 360°…");
    } else if (state.viewMode === "cine") {
      parts.push("Vídeo Cycles");
    } else {
      parts.push((st.profileId && loadedFlags.adl[st.profileId]) ? "ADL2 41λ+8λ" : "SOS 3λ");
      if (st.demId) parts.push(loadedFlags.dem[st.demId] ? "DEM 16-bit" : "DEM…");
    }
    $("pillAssetStatus").textContent = parts.join(" · ");
  }

  function computeCurrentRAU() {
    var w = Astro.getWorld(state.worldId);
    if (state.viewMode === "pano360" && loadedFlags.pano[w.id] && loadedFlags.pano[w.id].r_au) {
      return loadedFlags.pano[w.id].r_au;
    }
    return Astro.orbitalDistanceAU(w.aAU, w.ecc, state.nuDeg * (Math.PI / 180.0));
  }

  function syncUrlHash() {
    if (!history.replaceState) return;
    var h = "#" + state.worldId + "&el=" + state.sunElevDeg.toFixed(1);
    if (state.viewMode !== "live") h += "&mode=" + state.viewMode;
    history.replaceState(null, "", h);
  }

  function selectWorld(id, applyDefaults) {
    state.worldId = id;
    lastProbeCoords = { nx: 0.5, ny: 0.5 };
    var pt = $("probeToast");
    if (pt) {
      pt.classList.remove("has-probe");
      pt.innerHTML = "Arrastra el <b>Sol</b> para cambiar la hora, pellizca para hacer zoom o toca cualquier punto para medir <b>W·m⁻²·sr⁻¹</b> y su espectro.";
    }
    var def = STATION_DEFAULTS[id] || { elev: 15.0, az: 0.0, yaw: 0.0, pitch: 12.0, nu: 90.0 };
    if (applyDefaults) {
      state.sunElevDeg = def.elev;
      state.sunAzDeg = def.az;
      state.camYawDeg = def.yaw;
      state.camPitchDeg = def.pitch;
      state.nuDeg = def.nu;
      $("slElev").value = String(state.sunElevDeg);
      if ($("slAz")) $("slAz").value = String(Math.round(state.sunAzDeg));
      $("slAnom").value = String(state.nuDeg);
    }

    var hasCine = !!CINE_WORLDS[id];
    $("modeCine").hidden = !hasCine;
    if (state.viewMode === "cine" && !hasCine) {
      setViewMode("live");
    } else if (state.viewMode === "cine") {
      loadCineVideoFor(id);
    }

    var w = Astro.getWorld(id);
    if (!state.userSetLoupe) {
      state.loupeZoom12x = w.aAU > 8.0;
      syncLoupeButtons();
    }
    syncProvenanceCard();

    Array.prototype.forEach.call(tabsBox.children, function (b) {
      var on = b.dataset.wid === id;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && b.scrollIntoView) {
        try { b.scrollIntoView({ block: "nearest", inline: "center", behavior: reduceMotion ? "auto" : "smooth" }); } catch (e) {}
      }
    });

    syncUrlHash();
    progressiveLoadCurrentWorld();
    requestRender();
  }

  function setViewMode(mode) {
    var w = Astro.getWorld(state.worldId);
    if (mode === "cine" && !CINE_WORLDS[w.id]) mode = "live";
    state.viewMode = mode;
    document.body.dataset.viewMode = mode;

    var pairs = [["modeLive", "live"], ["modePano", "pano360"], ["modeCine", "cine"]];
    pairs.forEach(function (p) {
      var el = $(p[0]);
      var on = mode === p[1];
      el.classList.toggle("on", on);
      el.setAttribute("aria-pressed", String(on));
    });

    $("liveMomentRow").hidden = (mode !== "live");
    $("bakedPanoRow").hidden = (mode !== "pano360");
    $("cineWrap").hidden = (mode !== "cine");

    var vid = $("cineVideo");
    if (mode === "cine") {
      loadCineVideoFor(w.id);
    } else if (vid && !vid.paused) {
      vid.pause();
    }

    if (mode === "pano360") {
      if (state.splitEarth) {
        state.splitEarth = false;
        $("btnSplit").setAttribute("aria-pressed", "false");
        $("btnSplit").classList.remove("primary");
        $("splitBanner").hidden = true;
      }
      var reqWorld = w.id;
      var reqGen = worldGen;
      var sig = activeAbort ? activeAbort.signal : undefined;
      loadPanoramaIntoGPU(reqWorld, sig).then(function (info) {
        applyBakedPanoramaMetaIfActive(info, reqWorld, reqGen);
      });
    }

    updateAssetPill();
    syncUrlHash();
    requestRender();
  }

  function loadCineVideoFor(sceneId) {
    var vid = $("cineVideo");
    if (!vid) return;
    vid.poster = "assets/renders/" + sceneId + ".png";
    $("cineSrcWebm").src = "assets/renders/" + sceneId + ".webm";
    $("cineSrcMp4").src = "assets/renders/" + sceneId + ".mp4";
    vid.load();
    if (!reduceMotion) {
      var p = vid.play();
      if (p && p.catch) p.catch(function () {});
    }
  }

  function syncProvenanceCard() {
    var w = Astro.getWorld(state.worldId);
    var st = w.station || {};
    $("provCard").hidden = !state.showProvenance;
    $("btnProvenance").setAttribute("aria-pressed", String(state.showProvenance));
    $("btnProvenance").classList.toggle("active-prov", state.showProvenance);
    $("provStationTitle").textContent = st.stationName || w.name;
    $("provPdsId").textContent = st.pdsId || "Modelo atmosférico estratificado";
    $("provNote").textContent = st.provenanceNote || w.subtitle;
    $("provSwatches").style.display = st.demId ? "grid" : "none";
  }

  function syncLoupeButtons() {
    $("loupeFovLabel").textContent = state.loupeZoom12x ? "campo 10,8' (12×)" : "campo 2,1° (1×)";
    $("btnLoupeZoom").classList.toggle("primary", state.loupeZoom12x);
    $("btnLoupeZoom").setAttribute("aria-pressed", String(state.loupeZoom12x));
  }

  function fmtArc(geom) {
    if (geom.thetaDeg >= 1.0) return geom.thetaDeg.toFixed(2).replace(".", ",") + "° (" + geom.thetaArcmin.toFixed(1).replace(".", ",") + "')";
    if (geom.thetaArcmin >= 1.0) return geom.thetaArcmin.toFixed(2).replace(".", ",") + "' (" + geom.thetaArcsec.toFixed(0) + "\")";
    return geom.thetaArcmin.toFixed(2).replace(".", ",") + "' (" + geom.thetaArcsec.toFixed(1).replace(".", ",") + "\")";
  }

  function fmtLightTime(sec) {
    if (sec < 120) return sec.toFixed(1).replace(".", ",") + " s";
    if (sec < 5400) {
      var m = Math.floor(sec / 60), s = Math.round(sec - m * 60);
      return m + " min " + (s < 10 ? "0" : "") + s + " s";
    }
    var h = Math.floor(sec / 3600), m2 = Math.round((sec - h * 3600) / 60);
    return h + " h " + m2 + " min";
  }

  function fmtLux(lx) {
    if (lx >= 10000) return (lx / 1000).toFixed(1).replace(".", ",") + " klx";
    if (lx >= 100) return Math.round(lx) + " lx";
    if (lx >= 1) return lx.toFixed(1).replace(".", ",") + " lx";
    return lx.toFixed(3).replace(".", ",") + " lx";
  }

  function fmtMeters(m) {
    if (m >= 10.0) return m.toFixed(1).replace(".", ",") + " m";
    if (m >= 1.0) return m.toFixed(2).replace(".", ",") + " m";
    return (m * 100.0).toFixed(1).replace(".", ",") + " cm";
  }

  function wavelengthToCSS(nm) {
    var r = 0, g = 0, b = 0;
    if (nm >= 380 && nm < 440) { r = -(nm - 440) / 60; b = 1; }
    else if (nm >= 440 && nm < 490) { g = (nm - 440) / 50; b = 1; }
    else if (nm >= 490 && nm < 510) { g = 1; b = -(nm - 510) / 20; }
    else if (nm >= 510 && nm < 580) { r = (nm - 510) / 70; g = 1; }
    else if (nm >= 580 && nm < 645) { r = 1; g = -(nm - 645) / 65; }
    else if (nm >= 645 && nm <= 780) { r = 1; }
    var att = nm < 420 ? (0.35 + 0.65 * (nm - 380) / 40) : (nm > 700 ? (0.35 + 0.65 * (780 - nm) / 80) : 1.0);
    return "rgb(" + Math.round(255 * Math.pow(r * att, 0.8)) + "," + Math.round(255 * Math.pow(g * att, 0.8)) + "," + Math.round(255 * Math.pow(b * att, 0.8)) + ")";
  }

  function drawSpectrumCurve(specData, info) {
    if (!specCv) return;
    var ctx = specCv.getContext("2d");
    var dpr = Math.min(2.0, window.devicePixelRatio || 1.0);
    var W = Math.max(200, Math.round((specCv.clientWidth || 360) * dpr));
    var H = Math.max(96, Math.round((specCv.clientHeight || 128) * dpr));
    if (specCv.width !== W || specCv.height !== H) { specCv.width = W; specCv.height = H; }

    ctx.fillStyle = "#06090f";
    ctx.fillRect(0, 0, W, H);

    var padL = 10 * dpr, padR = 10 * dpr, padT = 16 * dpr, padB = 22 * dpr;
    var pw = W - padL - padR, ph = H - padT - padB;

    var wl = specData.wavelengthsNm;
    var vals = specData.radiancePerNm;
    var maxV = 0.0, peakIdx = 0;
    for (var i = 0; i < vals.length; i++) {
      if (vals[i] > maxV) { maxV = vals[i]; peakIdx = i; }
    }

    var widSpec = (info && info.worldId) || state.worldId;
    var bands;
    if (widSpec === "earth") {
      bands = [{ nm: 450, lbl: "Rayleigh" }, { nm: 590, lbl: "O₃" }, { nm: 760, lbl: "O₂" }];
    } else if (widSpec === "mars") {
      bands = [{ nm: 450, lbl: "Fe₂O₃" }, { nm: 600, lbl: "600" }, { nm: 740, lbl: "polvo" }];
    } else if (widSpec.indexOf("venus") === 0) {
      bands = [{ nm: 420, lbl: "H₂SO₄" }, { nm: 550, lbl: "550" }, { nm: 720, lbl: "CO₂" }];
    } else if (widSpec === "jupiter" || widSpec === "saturn" || widSpec === "titan" || widSpec === "uranus" || widSpec === "neptune") {
      bands = [{ nm: 450, lbl: "450" }, { nm: 619, lbl: "CH₄" }, { nm: 727, lbl: "CH₄" }];
    } else {
      bands = [{ nm: 430, lbl: "430" }, { nm: 550, lbl: "550" }, { nm: 700, lbl: "700" }];
    }
    ctx.font = Math.round(9.5 * dpr) + "px ui-monospace, SFMono-Regular, Menlo, monospace";
    for (var b = 0; b < bands.length; b++) {
      var bx = padL + ((bands[b].nm - 380) / 400) * pw;
      ctx.strokeStyle = "rgba(154, 164, 176, 0.16)";
      ctx.beginPath();
      ctx.moveTo(bx, padT);
      ctx.lineTo(bx, padT + ph);
      ctx.stroke();
      ctx.fillStyle = "rgba(154, 164, 176, 0.65)";
      ctx.fillText(bands[b].lbl, bx - 8 * dpr, padT - 4 * dpr);
    }

    for (var s = 0; s < 40; s++) {
      var nm0 = 380 + s * 10;
      ctx.fillStyle = wavelengthToCSS(nm0 + 5);
      ctx.fillRect(padL + (s / 40) * pw, padT + ph + 4 * dpr, (pw / 40) + 1, 4 * dpr);
    }
    ctx.fillStyle = "#8b949e";
    ctx.fillText("380 nm", padL, H - 3 * dpr);
    ctx.fillText("580 nm", padL + 0.46 * pw, H - 3 * dpr);
    ctx.fillText("780 nm", W - padR - 38 * dpr, H - 3 * dpr);

    function fmtSpecCell(v) {
      if (v <= 1e-12) return "0";
      return (v >= 10 ? v.toFixed(1) : (v >= 0.01 ? v.toFixed(3) : v.toExponential(1))).replace(".", ",");
    }
    function sampleAtNm(targetNm) {
      var best = 0, bestD = 1e9;
      for (var q = 0; q < wl.length; q++) {
        var d = Math.abs(wl[q] - targetNm);
        if (d < bestD) { bestD = d; best = q; }
      }
      return vals[best] || 0.0;
    }
    if ($("spV440")) {
      $("spV440").textContent = fmtSpecCell(sampleAtNm(440));
      $("spV550").textContent = fmtSpecCell(sampleAtNm(550));
      $("spV620").textContent = fmtSpecCell(sampleAtNm(620));
      $("spV730").textContent = fmtSpecCell(sampleAtNm(730));
    }

    if (maxV <= 1e-12) {
      ctx.fillStyle = "#9aa4b0";
      ctx.fillText("Vacío exosférico fuera del disco solar (L_λ ≈ 0)", padL + 12 * dpr, padT + 0.52 * ph);
      $("specPeakLabel").textContent = "L_λ ≈ 0 (vacío)";
      return;
    }

    for (var k = 0; k < vals.length - 1; k++) {
      var x0 = padL + ((wl[k] - 380) / 400) * pw;
      var x1 = padL + ((wl[k + 1] - 380) / 400) * pw;
      var y0 = padT + ph * (1.0 - vals[k] / maxV);
      var y1 = padT + ph * (1.0 - vals[k + 1] / maxV);
      ctx.fillStyle = wavelengthToCSS(0.5 * (wl[k] + wl[k + 1]));
      ctx.globalAlpha = 0.28;
      ctx.beginPath();
      ctx.moveTo(x0, padT + ph);
      ctx.lineTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x1, padT + ph);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1.0;

    ctx.strokeStyle = "#f0f6fc";
    ctx.lineWidth = 1.8 * dpr;
    ctx.beginPath();
    for (var j = 0; j < vals.length; j++) {
      var x = padL + ((wl[j] - 380) / 400) * pw;
      var y = padT + ph * (1.0 - vals[j] / maxV);
      if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    var pStr = maxV >= 10 ? maxV.toFixed(1) : (maxV >= 0.01 ? maxV.toFixed(4) : maxV.toExponential(2));
    $("specPeakLabel").textContent = "pico " + Math.round(wl[peakIdx]) + " nm · " + pStr.replace(".", ",") + " W/m²/sr/nm";
    if (info) {
      $("specBandHint").textContent = "Sonda en " + info.worldName + " (elev. " + info.elevDeg.toFixed(1).replace(".", ",") + "°, ψ☉ = " + info.psiDeg.toFixed(1).replace(".", ",") + "°).";
    }
  }

  function refreshSpectrometer() {
    if (!ADL || !state.labOpen) return;
    var probe = renderer.probePixel(lastProbeCoords.nx, lastProbeCoords.ny);
    if (!probe) return;
    var mySeq = ++specReqSeq;
    var tileId = probe.specId || probe.profileId;
    ADL.loadADL2Spectrometer(tileId).then(function (t2) {
      if (mySeq !== specReqSeq || !state.labOpen) return;
      var spec = ADL.querySpectrum32(t2, probe.obsAltKm, probe.muV, probe.muS, probe.deltaPhiRad, probe.rAU);
      // Si la sonda impacta el disco solar no ocultado, aplicar extinción espectral dependiente de λ (32 bandas) sobre Planck 5772 K
      if (probe.inSolarDisk) {
        var lamRef = 0.55;
        var pRef = (1.0 / Math.pow(lamRef, 5)) / (Math.exp(1.4388 / (lamRef * 0.5772)) - 1.0);
        var baseSpec550 = probe.diskCentralSurfaceRadG / 400.0;
        var t32 = spec.directSunTrans32;
        for (var k = 0; k < spec.radiancePerNm.length; k++) {
          var lamUm = spec.wavelengthsNm[k] * 1e-3;
          var pLam = (1.0 / Math.pow(lamUm, 5)) / (Math.exp(1.4388 / (lamUm * 0.5772)) - 1.0);
          var tLam = t32 ? t32[k] : (probe.diskTransmittanceRGB ? probe.diskTransmittanceRGB[1] : 1.0);
          spec.radiancePerNm[k] += baseSpec550 * tLam * (pLam / pRef);
        }
      }
      drawSpectrumCurve(spec, probe);
    }).catch(function () {});
  }

  function makeLoupeHorizonFn(world) {
    var st = world.station || {};
    var dem = st.demId ? (loadedFlags.dem[st.demId] || renderer.getDEM(st.demId)) : null;
    if (dem && ADL) {
      return function (azRad) { return ADL.sampleObserverHorizonRad(dem, azRad); };
    }
    return undefined;
  }

  function updateHUDAndDrawer(pack) {
    var w = pack.world;
    var g = pack.geom;
    var st = w.station || {};

    $("hudWorldName").textContent = w.name;
    $("hudWorldSub").textContent = st.stationName || w.subtitle;
    $("pillTheta").textContent = "θ☉ = " + (g.thetaDeg >= 1 ? g.thetaDeg.toFixed(2).replace(".", ",") + "°" : g.thetaArcmin.toFixed(2).replace(".", ",") + "'");
    $("pillFlux").textContent = "F = " + (g.irradianceWm2 >= 100 ? Math.round(g.irradianceWm2) : g.irradianceWm2.toFixed(2).replace(".", ",")) + " W/m²";
    $("pillLux").textContent = "E ≈ " + fmtLux(pack.ambientLux);
    $("valElev").textContent = state.sunElevDeg.toFixed(1).replace(".", ",") + "°";

    if (!state.labOpen) return;

    if ($("valAz")) $("valAz").textContent = Math.round(((state.sunAzDeg % 360) + 360) % 360) + "°";
    var anomLabel = state.nuDeg <= 5 ? "perihelio" : (state.nuDeg >= 175 ? "afelio" : ("ν=" + Math.round(state.nuDeg) + "°"));
    $("valAnom").textContent = anomLabel;
    $("valEV").textContent = (state.exposureEV >= 0 ? "+" : "") + state.exposureEV.toFixed(1).replace(".", ",") + " EV";
    $("valFov").textContent = Math.round(state.fovYDeg) + "°";

    $("kvDist").textContent = pack.rAU.toFixed(4).replace(".", ",") + " au (" + ((pack.rAU * Astro.AU_M) / 1e9).toFixed(1).replace(".", ",") + " Mkm)";
    $("kvLightTime").textContent = fmtLightTime(g.lightTimeSec);
    $("kvTheta").textContent = fmtArc(g);
    $("kvOmega").textContent = g.solidAngleSr.toExponential(2).replace(".", ",") + " sr";
    var pctEarth = (100.0 / (pack.rAU * pack.rAU));
    $("kvIrr").textContent = (g.irradianceWm2 >= 100 ? g.irradianceWm2.toFixed(0) : g.irradianceWm2.toFixed(2).replace(".", ",")) +
      " W/m² (" + (pctEarth >= 10 ? pctEarth.toFixed(0) : pctEarth.toFixed(2).replace(".", ",")) + " % ⊕)";
    $("kvMag").textContent = g.apparentMagV.toFixed(2).replace(".", ",");
    $("kvSurfRad").textContent = (g.centralRadianceRGB[1] / 1e6).toFixed(2).replace(".", ",") + "×10⁶ W·m⁻²·sr⁻¹ (constante)";
    $("kvTrans").textContent = (pack.ms.directTransRGB[1] * 100.0).toFixed(1).replace(".", ",") + " %";
    $("kvLux").textContent = fmtLux(pack.ambientLux);
    $("worldSummaryBox").innerHTML = "<b>Qué observar aquí:</b> " + w.summary;

    var dirW = 0.22 * pack.ms.obsDirectIrrRGB[0] + 0.70 * pack.ms.obsDirectIrrRGB[1] + 0.08 * pack.ms.obsDirectIrrRGB[2];
    var difW = 0.22 * pack.ms.obsDiffuseIrrRGB[0] + 0.70 * pack.ms.obsDiffuseIrrRGB[1] + 0.08 * pack.ms.obsDiffuseIrrRGB[2];
    var cardRad = [
      (0.18 * (pack.ms.obsDirectIrrRGB[0] + pack.ms.obsDiffuseIrrRGB[0])) / Math.PI,
      (0.18 * (pack.ms.obsDirectIrrRGB[1] + pack.ms.obsDiffuseIrrRGB[1])) / Math.PI,
      (0.18 * (pack.ms.obsDirectIrrRGB[2] + pack.ms.obsDiffuseIrrRGB[2])) / Math.PI
    ];
    var cardSRGB = ADL
      ? ADL.tonemapRadianceToSRGB(cardRad, pack.exposureGain, pack.ambientLux, pack.enableMesopic, state.toneMode)
      : Astro.tonemapRadianceToSRGB(cardRad, pack.exposureGain, pack.ambientLux, pack.enableMesopic);
    $("graySwatch").style.backgroundColor = "rgb(" + cardSRGB[0] + "," + cardSRGB[1] + "," + cardSRGB[2] + ")";
    var fmtW = function (v) { return v >= 100 ? v.toFixed(0) : (v >= 1 ? v.toFixed(1).replace(".", ",") : v.toFixed(3).replace(".", ",")); };
    $("grayCardVals").textContent = "Directo: " + fmtW(dirW) + " W/m² · Difuso: " + fmtW(difW) + " W/m²";

    var pen1km = ADL ? ADL.penumbraWidthMeters(1000.0, g.thetaRad) : (2000.0 * Math.tan(0.5 * g.thetaRad));
    $("penumbraReadout").textContent = "Penumbra solar a 1 km de una cresta: " + fmtMeters(pen1km) + " (Tierra: 9,30 m)";
  }

  function requestRender() {
    if (dirty) return;
    dirty = true;
    requestAnimationFrame(drawFrame);
  }

  function drawFrame(nowMs) {
    dirty = false;
    state.rAU = computeCurrentRAU();
    var pack = renderer.render(state);
    lastPack = pack;
    if (state.labOpen) {
      RT.drawTelescopeLoupe(loupeCv, pack, state.loupeZoom12x ? 0.18 : 2.1, (nowMs || 0) * 0.001, makeLoupeHorizonFn(pack.world));
      refreshSpectrometer();
    }
    updateHUDAndDrawer(pack);
  }

  function toggleLabDrawer(forceState, restoreFocus) {
    state.labOpen = forceState !== undefined ? forceState : !state.labOpen;
    var dr = $("labDrawer");
    dr.style.transform = "";
    dr.style.transition = "";
    dr.inert = !state.labOpen;
    dr.classList.toggle("open", state.labOpen);
    $("btnToggleLab").setAttribute("aria-expanded", String(state.labOpen));
    if (state.labOpen) {
      requestRender();
      var closeBtn = $("btnCloseLab");
      if (closeBtn && closeBtn.focus) closeBtn.focus({ preventScroll: true });
    } else if (restoreFocus) {
      var targetBtn = state.immersive ? $("btnImmersive") : $("btnToggleLab");
      if (targetBtn && targetBtn.focus) targetBtn.focus({ preventScroll: true });
    }
  }

  // Gesto swipe-down en el asa / cabecera de la hoja inferior móvil (#labDrawer)
  (function bindDrawerSwipeDown() {
    var dr = $("labDrawer");
    var grab = $("drawerGrabber");
    var head = $("drawerHead");
    if (!dr || !grab) return;
    var sw = null;
    function startSwipe(e) {
      if (!state.labOpen || window.innerWidth > 760 || dr.scrollTop > 4) return;
      if (e.target && e.target.closest && e.target.closest("button")) return;
      sw = { id: e.pointerId, y0: e.clientY, dy: 0 };
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) {}
    }
    function moveSwipe(e) {
      if (!sw || e.pointerId !== sw.id) return;
      sw.dy = Math.max(0, e.clientY - sw.y0);
      if (sw.dy > 2) {
        dr.style.transition = "none";
        dr.style.transform = "translateY(" + Math.round(sw.dy) + "px)";
      }
    }
    function endSwipe(e, cancel) {
      if (!sw || e.pointerId !== sw.id) return;
      var dy = sw.dy;
      sw = null;
      dr.style.transition = "";
      dr.style.transform = "";
      if (!cancel && dy > 56) {
        toggleLabDrawer(false, true);
      }
    }
    [grab, head].forEach(function (el) {
      if (!el) return;
      el.addEventListener("pointerdown", startSwipe);
      el.addEventListener("pointermove", moveSwipe);
      el.addEventListener("pointerup", function (e) { endSwipe(e, false); });
      el.addEventListener("pointercancel", function (e) { endSwipe(e, true); });
      el.addEventListener("lostpointercapture", function (e) { endSwipe(e, true); });
    });
  })();

  // ===================== INTERACCIÓN DIRECTA: SOL, CÁMARA Y PELLIZCO MULTITÁCTIL =====================
  var dragCtx = null;
  var pinchCtx = null;
  var activePointers = {};
  var pointerMoved = false;

  function pointerKeys() {
    return Object.keys(activePointers);
  }

  function pinchDistance() {
    var ks = pointerKeys();
    if (ks.length < 2) return 0;
    var a = activePointers[ks[0]], b = activePointers[ks[1]];
    return Math.max(12.0, Math.hypot(a.x - b.x, a.y - b.y));
  }

  function isPointerNearSun(clientX, clientY, pointerType) {
    if (state.viewMode !== "live" || !lastPack) return false;
    var proj = renderer.projectWorldToScreen(lastPack.sunDir);
    if (!proj || !proj.visible) return false;
    var rect = skyCv.getBoundingClientRect();
    var sx = rect.left + proj.nx * rect.width;
    var sy = rect.top + proj.ny * rect.height;
    var coarse = pointerType === "touch" || (window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
    return Math.hypot(clientX - sx, clientY - sy) <= (coarse ? 56.0 : 44.0);
  }

  skyCv.addEventListener("pointermove", function (e) {
    if (activePointers[e.pointerId]) {
      activePointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    }
    var ks = pointerKeys();
    if (ks.length >= 2) {
      pointerMoved = true;
      var pKey = ks[0] + ":" + ks[1];
      if (!pinchCtx || pinchCtx.pairKey !== pKey) {
        pinchCtx = { pairKey: pKey, dist0: pinchDistance(), fov0: state.fovYDeg };
        return;
      }
      var dist = pinchDistance();
      state.fovYDeg = Math.max(18.0, Math.min(75.0, pinchCtx.fov0 * (pinchCtx.dist0 / dist)));
      $("slFov").value = String(Math.round(state.fovYDeg));
      requestRender();
      return;
    }
    if (!dragCtx) {
      skyCv.classList.toggle("sun-hover", isPointerNearSun(e.clientX, e.clientY, e.pointerType));
      return;
    }
    var dx = e.clientX - dragCtx.x;
    var dy = e.clientY - dragCtx.y;
    if (Math.hypot(dx, dy) > 4) pointerMoved = true;
    if (!pointerMoved) return;

    if (dragCtx.grabSun) {
      var rect = skyCv.getBoundingClientRect();
      var nx = (e.clientX - rect.left) / Math.max(1, rect.width);
      var ny = (e.clientY - rect.top) / Math.max(1, rect.height);
      var ray = renderer.screenToWorldRay(nx, ny);
      var newEl = Math.asin(Math.max(-1.0, Math.min(1.0, ray[1]))) * (180.0 / Math.PI);
      var newAz = Math.atan2(ray[0], ray[2]) * (180.0 / Math.PI);
      if (newAz < 0) newAz += 360.0;
      state.sunElevDeg = Math.max(-4.0, Math.min(75.0, newEl));
      state.sunAzDeg = newAz;
      $("slElev").value = String(state.sunElevDeg.toFixed(1));
      if ($("slAz")) $("slAz").value = String(Math.round(state.sunAzDeg));
      syncUrlHash();
    } else {
      var scale = (state.fovYDeg / 50.0);
      state.camYawDeg = dragCtx.yaw - dx * 0.15 * scale;
      state.camPitchDeg = Math.max(-32.0, Math.min(84.0, dragCtx.pitch + dy * 0.14 * scale));
    }
    requestRender();
  });

  skyCv.addEventListener("pointerdown", function (e) {
    activePointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    try { skyCv.setPointerCapture(e.pointerId); } catch (err) {}
    var ks = pointerKeys();
    if (ks.length >= 2) {
      dragCtx = null;
      pointerMoved = true;
      pinchCtx = { pairKey: ks[0] + ":" + ks[1], dist0: pinchDistance(), fov0: state.fovYDeg };
      return;
    }
    var grabSun = isPointerNearSun(e.clientX, e.clientY, e.pointerType);
    dragCtx = {
      x: e.clientX, y: e.clientY,
      yaw: state.camYawDeg, pitch: state.camPitchDeg,
      grabSun: grabSun
    };
    pointerMoved = false;
  });

  function showProbeAt(nx, ny) {
    lastProbeCoords = { nx: nx, ny: ny };
    var info = renderer.probePixel(nx, ny);
    if (!info) return;
    var tag = info.inSolarDisk
      ? "Disco solar resuelto"
      : (info.hitGround ? "Relieve / cubierta" : ("Cielo (a " + info.psiDeg.toFixed(1).replace(".", ",") + "° del Sol)"));
    if (info.isPanoEstimate) tag += " · modelo físico eq.";
    var valStr = info.radianceMean >= 1000
      ? info.radianceMean.toExponential(2).replace(".", ",")
      : info.radianceMean.toFixed(2).replace(".", ",");
    var fmtC = function (v) { return v.toFixed(1).replace(".", ","); };
    var toastEl = $("probeToast");
    toastEl.classList.add("has-probe");
    toastEl.innerHTML =
      "<b>" + info.worldName + "</b> · " + tag + " · L = <b>" + valStr + " W·m⁻²·sr⁻¹</b> " +
      "<span class='mono'>[R:" + fmtC(info.radianceRGB[0]) + " G:" + fmtC(info.radianceRGB[1]) + " B:" + fmtC(info.radianceRGB[2]) + "]</span>";
    if (state.labOpen) refreshSpectrometer();
  }

  function releasePointer(e, allowTapProbe) {
    delete activePointers[e.pointerId];
    var ks = pointerKeys();
    if (ks.length === 1) {
      pinchCtx = null;
      var rem = activePointers[ks[0]];
      dragCtx = {
        x: rem.x, y: rem.y,
        yaw: state.camYawDeg, pitch: state.camPitchDeg,
        grabSun: false
      };
      pointerMoved = true;
      return;
    }
    if (ks.length === 0) {
      if (allowTapProbe && dragCtx && !pointerMoved) {
        var rect = skyCv.getBoundingClientRect();
        var nx = (e.clientX - rect.left) / Math.max(1, rect.width);
        var ny = (e.clientY - rect.top) / Math.max(1, rect.height);
        showProbeAt(nx, ny);
      }
      dragCtx = null;
      pinchCtx = null;
    }
  }

  skyCv.addEventListener("pointerup", function (e) { releasePointer(e, true); });
  skyCv.addEventListener("pointercancel", function (e) { releasePointer(e, false); });
  skyCv.addEventListener("lostpointercapture", function (e) {
    if (activePointers[e.pointerId]) releasePointer(e, false);
  });
  window.addEventListener("blur", function () { activePointers = {}; dragCtx = null; pinchCtx = null; });

  skyCv.addEventListener("wheel", function (e) {
    e.preventDefault();
    var delta = e.deltaY > 0 ? 2.5 : -2.5;
    state.fovYDeg = Math.max(18.0, Math.min(75.0, state.fovYDeg + delta));
    $("slFov").value = String(Math.round(state.fovYDeg));
    requestRender();
  }, { passive: false });

  // ===================== CONTROLES DE BARRA, MUELLE Y CAJÓN =====================
  $("modeLive").addEventListener("click", function () { setViewMode("live"); });
  $("modePano").addEventListener("click", function () { setViewMode("pano360"); });
  $("modeCine").addEventListener("click", function () { setViewMode("cine"); });
  $("btnResumeLive").addEventListener("click", function () { setViewMode("live"); });

  $("btnProvenance").addEventListener("click", function () {
    if (state.viewMode !== "live") setViewMode("live");
    state.showProvenance = !state.showProvenance;
    syncProvenanceCard();
    requestRender();
  });
  $("btnCloseProv").addEventListener("click", function () {
    state.showProvenance = false;
    syncProvenanceCard();
    requestRender();
  });

  function setImmersive(forceState) {
    state.immersive = forceState !== undefined ? forceState : !state.immersive;
    document.body.classList.toggle("obs-immersive", state.immersive);
    var btnImm = $("btnImmersive");
    if (btnImm) {
      btnImm.setAttribute("aria-pressed", String(state.immersive));
      btnImm.setAttribute("aria-label", "Solo cielo (ocultar o mostrar controles)");
      btnImm.classList.toggle("active-prov", state.immersive);
      btnImm.innerHTML = state.immersive ? "⛶ Mostrar HUD" : '⛶<span class="hide-sm"> Solo cielo</span>';
    }
    if (state.immersive) {
      if (state.labOpen) toggleLabDrawer(false, false);
      if (btnImm && btnImm.focus && document.activeElement && document.activeElement !== document.body && document.activeElement !== skyCv) {
        btnImm.focus({ preventScroll: true });
      }
    }
  }
  if ($("btnImmersive")) {
    $("btnImmersive").addEventListener("click", function () { setImmersive(); });
  }

  $("btnToggleLab").addEventListener("click", function () {
    if (state.immersive) setImmersive(false);
    toggleLabDrawer();
  });
  $("btnCloseLab").addEventListener("click", function () { toggleLabDrawer(false, true); });

  $("slElev").addEventListener("input", function (e) {
    state.sunElevDeg = parseFloat(e.target.value);
    syncUrlHash();
    requestRender();
  });
  if ($("slAz")) {
    $("slAz").addEventListener("input", function (e) {
      if (state.viewMode !== "live") setViewMode("live");
      state.sunAzDeg = parseFloat(e.target.value);
      requestRender();
    });
  }
  Array.prototype.forEach.call(document.querySelectorAll(".preset-el"), function (b) {
    b.addEventListener("click", function () {
      if (state.viewMode !== "live") setViewMode("live");
      state.sunElevDeg = parseFloat(b.dataset.el);
      $("slElev").value = String(state.sunElevDeg);
      state.camPitchDeg = Math.max(6.0, Math.min(48.0, state.sunElevDeg + 4.5));
      state.camYawDeg = state.sunAzDeg;
      syncUrlHash();
      requestRender();
    });
  });

  $("slAnom").addEventListener("input", function (e) {
    state.nuDeg = parseFloat(e.target.value);
    requestRender();
  });
  Array.prototype.forEach.call(document.querySelectorAll(".preset-nu"), function (b) {
    b.addEventListener("click", function () {
      state.nuDeg = parseFloat(b.dataset.nu);
      $("slAnom").value = String(state.nuDeg);
      requestRender();
    });
  });

  $("slEV").addEventListener("input", function (e) {
    state.exposureEV = parseFloat(e.target.value);
    requestRender();
  });
  $("slFov").addEventListener("input", function (e) {
    state.fovYDeg = parseFloat(e.target.value);
    requestRender();
  });

  function setExposureMode(mode) {
    state.exposureMode = mode;
    $("expFixed").classList.toggle("on", mode === "fixed");
    $("expFixed").setAttribute("aria-pressed", String(mode === "fixed"));
    $("expAdapted").classList.toggle("on", mode === "adapted");
    $("expAdapted").setAttribute("aria-pressed", String(mode === "adapted"));
    requestRender();
  }
  $("expFixed").addEventListener("click", function () { setExposureMode("fixed"); });
  $("expAdapted").addEventListener("click", function () { setExposureMode("adapted"); });

  function setToneMode(tm) {
    state.toneMode = tm;
    $("toneAgx").classList.toggle("on", tm === "agx");
    $("toneAgx").setAttribute("aria-pressed", String(tm === "agx"));
    $("tonePbr").classList.toggle("on", tm === "pbr");
    $("tonePbr").setAttribute("aria-pressed", String(tm === "pbr"));
    requestRender();
  }
  $("toneAgx").addEventListener("click", function () { setToneMode("agx"); });
  $("tonePbr").addEventListener("click", function () { setToneMode("pbr"); });

  $("btnSplit").addEventListener("click", function () {
    if (state.viewMode !== "live") setViewMode("live");
    state.splitEarth = !state.splitEarth;
    $("btnSplit").setAttribute("aria-pressed", String(state.splitEarth));
    $("btnSplit").classList.toggle("primary", state.splitEarth);
    $("splitBanner").hidden = !state.splitEarth;
    if (state.splitEarth) {
      setExposureMode("fixed");
      progressiveLoadCurrentWorld();
    }
    requestRender();
  });

  $("btnCenterSun").addEventListener("click", function () {
    state.camYawDeg = state.sunAzDeg;
    state.camPitchDeg = Math.max(4.0, Math.min(75.0, state.sunElevDeg + 2.5));
    requestRender();
  });

  $("btnLoupeZoom").addEventListener("click", function () {
    state.userSetLoupe = true;
    state.loupeZoom12x = !state.loupeZoom12x;
    syncLoupeButtons();
    requestRender();
  });

  // Escape funciona incluso desde inputs del cajón deslizante:
  window.addEventListener("keydown", function (e) {
    if (e.key === "Escape") {
      if (state.labOpen) { e.preventDefault(); toggleLabDrawer(false, true); return; }
      if (state.showProvenance) { e.preventDefault(); state.showProvenance = false; syncProvenanceCard(); requestRender(); return; }
      if (state.immersive) { e.preventDefault(); setImmersive(false); return; }
    }
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
    if (e.key === "i" || e.key === "I") {
      if (state.immersive) setImmersive(false);
      toggleLabDrawer(undefined, true);
    } else if (e.key === "h" || e.key === "H") {
      setImmersive();
    } else if (e.key === "m" || e.key === "M") {
      $("btnProvenance").click();
    } else if (e.key === "[" && state.viewMode === "live") {
      state.sunAzDeg = (state.sunAzDeg + 355.0) % 360.0;
      if ($("slAz")) $("slAz").value = String(Math.round(state.sunAzDeg));
      requestRender();
    } else if (e.key === "]" && state.viewMode === "live") {
      state.sunAzDeg = (state.sunAzDeg + 5.0) % 360.0;
      if ($("slAz")) $("slAz").value = String(Math.round(state.sunAzDeg));
      requestRender();
    }
  });

  skyCv.addEventListener("keydown", function (e) {
    var step = e.shiftKey ? 8.0 : 3.0;
    if (e.key === "ArrowLeft")  { state.camYawDeg -= step; e.preventDefault(); requestRender(); }
    else if (e.key === "ArrowRight") { state.camYawDeg += step; e.preventDefault(); requestRender(); }
    else if (e.key === "ArrowUp")    { state.camPitchDeg = Math.min(84, state.camPitchDeg + step); e.preventDefault(); requestRender(); }
    else if (e.key === "ArrowDown")  { state.camPitchDeg = Math.max(-32, state.camPitchDeg - step); e.preventDefault(); requestRender(); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); showProbeAt(0.5, 0.5); }
  });

  window.addEventListener("resize", requestRender);

  selectWorld(state.worldId, true);
  if (customInitElev !== null) {
    state.sunElevDeg = Math.max(-4.0, Math.min(75.0, customInitElev));
    $("slElev").value = String(state.sunElevDeg);
  }
  if (customInitMode) setViewMode(customInitMode);

  if (!reduceMotion) {
    setInterval(function () {
      if (!document.hidden && state.labOpen && lastPack) {
        RT.drawTelescopeLoupe(loupeCv, lastPack, state.loupeZoom12x ? 0.18 : 2.1, performance.now() * 0.001, makeLoupeHorizonFn(lastPack.world));
      }
    }, 280);
  }
  drawFrame(0);
})();
