/* js/cielo.js — Controlador interactivo de cielo.html (cero dependencias externas) */
(function () {
  "use strict";

  var Astro = window.Astro;
  var RT = window.Raytracer;
  var $ = function (id) { return document.getElementById(id); };
  var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var state = {
    worldId: "earth",
    nuDeg: 90.0,
    rAU: 1.0,
    sunElevDeg: 22.0,
    sunAzDeg: 0.0,
    exposureMode: "adapted",
    exposureEV: 0.0,
    splitEarth: false,
    camPitchDeg: 15.0,
    camYawDeg: 0.0,
    fovYDeg: 52.0,
    loupeZoom12x: false
  };

  var initialHash = location.hash ? location.hash.slice(1) : "";
  if (initialHash && Astro.WORLD_BY_ID[initialHash]) {
    state.worldId = initialHash;
  }

  var skyCv = $("skyCanvas");
  var loupeCv = $("loupeCanvas");
  var renderer = RT.createSkyRenderer(skyCv);
  $("engineBadge").textContent = renderer.mode === "webgl2"
    ? "Motor: WebGL2 GLSL (tiempo real)"
    : "Motor: Canvas 2D CPU (fallback)";

  // Construir pestañas de mundos
  var tabsBox = $("worldTabs");
  Astro.WORLDS.forEach(function (w) {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "wtab" + (w.id === state.worldId ? " on" : "");
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(w.id === state.worldId));
    btn.dataset.wid = w.id;
    btn.innerHTML = "<b>" + w.name + "</b><small>" + w.shortLabel + "</small>";
    btn.addEventListener("click", function () {
      selectWorld(w.id);
    });
    tabsBox.appendChild(btn);
  });

  var dirty = true;
  var lastPack = null;

  function computeCurrentRAU() {
    var w = Astro.getWorld(state.worldId);
    return Astro.orbitalDistanceAU(w.aAU, w.ecc, state.nuDeg * (Math.PI / 180.0));
  }

  function selectWorld(id) {
    state.worldId = id;
    if (history.replaceState) history.replaceState(null, "", "#" + id);
    // Ajustes didácticos iniciales suaves si el usuario viene de otro mundo extremo
    if (id === "mercury") {
      state.nuDeg = 0.0;
      $("slAnom").value = "0";
    } else if (id === "mars" && state.sunElevDeg > 20) {
      state.sunElevDeg = 2.2;
      $("slElev").value = "2.2";
    } else if (id === "saturn") {
      state.sunElevDeg = 18.0;
      $("slElev").value = "18";
      state.camPitchDeg = 22.0;
      state.camYawDeg = 0.0;
    } else if (id === "venus_surface" && state.sunElevDeg < 5) {
      state.sunElevDeg = 42.0;
      $("slElev").value = "42";
    }
    // Auto-activar zoom 12× en la lupa para mundos exteriores (> 8 au)
    var w = Astro.getWorld(id);
    state.loupeZoom12x = w.aAU > 8.0;
    syncLoupeButtons();
    Array.prototype.forEach.call(tabsBox.children, function (b) {
      var on = b.dataset.wid === id;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
    });
    requestRender();
  }

  function syncLoupeButtons() {
    var fov = state.loupeZoom12x ? 0.18 : 2.1;
    $("loupeFovLabel").textContent = state.loupeZoom12x ? "campo 10,8'" : "campo 2,1°";
    $("btnLoupeZoom").classList.toggle("primary", state.loupeZoom12x);
    $("loupeScaleHint").textContent = fov < 0.5 ? "zoom alto (ext.)" : "filtro ND solar";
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

  function updateSidebarAndHUD(pack) {
    var w = pack.world;
    var g = pack.geom;
    $("hudWorldName").textContent = w.name;
    $("hudWorldSub").textContent = w.subtitle;
    $("pillTheta").textContent = "θ☉ = " + (g.thetaDeg >= 1 ? g.thetaDeg.toFixed(2).replace(".", ",") + "°" : g.thetaArcmin.toFixed(2).replace(".", ",") + "'");
    $("pillFlux").textContent = "F = " + (g.irradianceWm2 >= 100 ? Math.round(g.irradianceWm2) : g.irradianceWm2.toFixed(2).replace(".", ",")) + " W/m²";
    $("pillLux").textContent = "E ≈ " + fmtLux(pack.ambientLux);

    $("valElev").textContent = state.sunElevDeg.toFixed(1).replace(".", ",") + "°";
    var anomLabel = state.nuDeg <= 5 ? "perihelio" : (state.nuDeg >= 175 ? "afelio" : ("ν=" + Math.round(state.nuDeg) + "°"));
    $("valAnom").textContent = anomLabel;
    $("valEV").textContent = (state.exposureEV >= 0 ? "+" : "") + state.exposureEV.toFixed(1).replace(".", ",") + " EV";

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

    // Actualizar Tarjeta Gris Lambertiana al 18 %: L_card = 0.18 * (F_dir + F_dif) / π
    var dirW = 0.22 * pack.ms.obsDirectIrrRGB[0] + 0.70 * pack.ms.obsDirectIrrRGB[1] + 0.08 * pack.ms.obsDirectIrrRGB[2];
    var difW = 0.22 * pack.ms.obsDiffuseIrrRGB[0] + 0.70 * pack.ms.obsDiffuseIrrRGB[1] + 0.08 * pack.ms.obsDiffuseIrrRGB[2];
    var cardRad = [
      (0.18 * (pack.ms.obsDirectIrrRGB[0] + pack.ms.obsDiffuseIrrRGB[0])) / Math.PI,
      (0.18 * (pack.ms.obsDirectIrrRGB[1] + pack.ms.obsDiffuseIrrRGB[1])) / Math.PI,
      (0.18 * (pack.ms.obsDirectIrrRGB[2] + pack.ms.obsDiffuseIrrRGB[2])) / Math.PI
    ];
    var cardSRGB = Astro.tonemapRadianceToSRGB(cardRad, pack.exposureGain, pack.ambientLux, pack.enableMesopic);
    $("graySwatch").style.backgroundColor = "rgb(" + cardSRGB[0] + "," + cardSRGB[1] + "," + cardSRGB[2] + ")";
    var fmtW = function (v) { return v >= 100 ? v.toFixed(0) : (v >= 1 ? v.toFixed(1).replace(".", ",") : v.toFixed(3).replace(".", ",")); };
    $("grayCardVals").textContent = "Directo: " + fmtW(dirW) + " W/m² · Difuso: " + fmtW(difW) + " W/m²";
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
    RT.drawTelescopeLoupe(loupeCv, pack, state.loupeZoom12x ? 0.18 : 2.1, (nowMs || 0) * 0.001);
    updateSidebarAndHUD(pack);
  }

  // Controles de interfaz
  $("slElev").addEventListener("input", function (e) {
    state.sunElevDeg = parseFloat(e.target.value);
    requestRender();
  });
  Array.prototype.forEach.call(document.querySelectorAll(".preset-el"), function (b) {
    b.addEventListener("click", function () {
      state.sunElevDeg = parseFloat(b.dataset.el);
      $("slElev").value = String(state.sunElevDeg);
      state.camPitchDeg = Math.max(6.0, Math.min(45.0, state.sunElevDeg + 4.0));
      state.camYawDeg = 0.0;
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

  function setExposureMode(mode) {
    state.exposureMode = mode;
    $("expFixed").classList.toggle("on", mode === "fixed");
    $("expAdapted").classList.toggle("on", mode === "adapted");
    requestRender();
  }
  $("expFixed").addEventListener("click", function () { setExposureMode("fixed"); });
  $("expAdapted").addEventListener("click", function () { setExposureMode("adapted"); });

  $("btnSplit").addEventListener("click", function () {
    state.splitEarth = !state.splitEarth;
    $("btnSplit").setAttribute("aria-pressed", String(state.splitEarth));
    $("btnSplit").classList.toggle("primary", state.splitEarth);
    $("splitBanner").hidden = !state.splitEarth;
    if (state.splitEarth) {
      // Honestidad fotométrica por defecto al comparar con la Tierra: misma exposición fija
      setExposureMode("fixed");
    }
    requestRender();
  });

  $("btnCenterSun").addEventListener("click", function () {
    state.camYawDeg = state.sunAzDeg;
    state.camPitchDeg = Math.max(4.0, Math.min(75.0, state.sunElevDeg + 2.0));
    requestRender();
  });

  $("btnLoupeZoom").addEventListener("click", function () {
    state.loupeZoom12x = !state.loupeZoom12x;
    syncLoupeButtons();
    requestRender();
  });

  // Arrastrar cámara y clic de fotómetro en #skyCanvas
  var dragStart = null, moved = false;
  skyCv.addEventListener("pointerdown", function (e) {
    dragStart = { x: e.clientX, y: e.clientY, yaw: state.camYawDeg, pitch: state.camPitchDeg };
    moved = false;
    skyCv.setPointerCapture(e.pointerId);
  });
  skyCv.addEventListener("pointermove", function (e) {
    if (!dragStart) return;
    var dx = e.clientX - dragStart.x;
    var dy = e.clientY - dragStart.y;
    if (Math.hypot(dx, dy) > 4) moved = true;
    if (moved) {
      state.camYawDeg = dragStart.yaw - dx * 0.16;
      state.camPitchDeg = Math.max(-25.0, Math.min(82.0, dragStart.pitch + dy * 0.14));
      requestRender();
    }
  });
  function showProbeAt(nx, ny) {
    var info = renderer.probePixel(nx, ny);
    if (!info) return;
    var tag = info.inSolarDisk
      ? "Disco solar resuelto"
      : (info.hitGround ? "Superficie / cubierta" : ("Cielo (a " + info.psiDeg.toFixed(1).replace(".", ",") + "° del Sol)"));
    var valStr = info.radianceMean >= 1000
      ? info.radianceMean.toExponential(2).replace(".", ",")
      : info.radianceMean.toFixed(2).replace(".", ",");
    $("probeReadout").innerHTML =
      "<b>" + info.worldName + "</b> · " + tag + " · L = <b>" + valStr + " W·m⁻²·sr⁻¹ eq.</b> " +
      "<span class='mono'>[R:" + info.radianceRGB[0].toFixed(1) + " G:" + info.radianceRGB[1].toFixed(1) + " B:" + info.radianceRGB[2].toFixed(1) + "]</span>";
  }

  skyCv.addEventListener("pointerup", function (e) {
    if (dragStart && !moved) {
      var rect = skyCv.getBoundingClientRect();
      var nx = (e.clientX - rect.left) / Math.max(1, rect.width);
      var ny = (e.clientY - rect.top) / Math.max(1, rect.height);
      showProbeAt(nx, ny);
    }
    dragStart = null;
  });

  // Navegación accesible por teclado + lectura de sonda central con Enter/Espacio
  skyCv.addEventListener("keydown", function (e) {
    var step = e.shiftKey ? 8.0 : 3.0;
    if (e.key === "ArrowLeft")  { state.camYawDeg -= step; e.preventDefault(); requestRender(); }
    else if (e.key === "ArrowRight") { state.camYawDeg += step; e.preventDefault(); requestRender(); }
    else if (e.key === "ArrowUp")    { state.camPitchDeg = Math.min(82, state.camPitchDeg + step); e.preventDefault(); requestRender(); }
    else if (e.key === "ArrowDown")  { state.camPitchDeg = Math.max(-25, state.camPitchDeg - step); e.preventDefault(); requestRender(); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); showProbeAt(0.5, 0.5); }
  });

  window.addEventListener("resize", requestRender);
  selectWorld(state.worldId);
  if (!reduceMotion) {
    // Actualizar sutilmente la granulación fotosférica del telescopio cada ~250 ms solo si la pestaña es visible
    setInterval(function () {
      if (!document.hidden && lastPack) {
        RT.drawTelescopeLoupe(loupeCv, lastPack, state.loupeZoom12x ? 0.18 : 2.1, performance.now() * 0.001);
      }
    }, 260);
  }
  drawFrame(0);
})();
