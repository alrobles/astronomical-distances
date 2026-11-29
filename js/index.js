/* js/index.js — Control interactivo de portada (cielo en vivo sobre Cráter Gale y diferido bajo el pliegue) */
(function () {
  "use strict";
  var Astro = window.Astro, RT = window.Raytracer, ADL = window.ADLLoader;

  var HERO_PRESETS = {
    mars:    { r: 1.5237, sunAz: 265, yaw: 260, pitch: 8.5, q: "¿Qué parte del atardecer se vuelve azul frente al Monte Sharp?", tag: "NASA MRO/HRSC + MOLA · DEM 200 m", note: "1,52 au · Sol de 21,0' · polvo de hematita con difracción frontal azul sobre Cráter Gale" },
    earth:   { r: 1.0000, sunAz: 88,  yaw: 88,  pitch: 9.0, q: "¿Cómo cambia el destello del Pacífico al bajar el Sol hacia el horizonte?", tag: "USGS 3DEP Costero · DEM 36 m + Cox–Munk", note: "1,00 au · Sol de 32,0' · dispersión Rayleigh N₂/O₂ + absorción de ozono Chappuis" },
    mercury: { r: 0.3075, sunAz: 90,  yaw: 90,  pitch: 8.0, q: "¿Cuánto tarda en ocultarse un Sol casi tres veces más ancho que en la Tierra?", tag: "NASA MESSENGER MLA+MDIS · 90,85° O", note: "perihelio 0,31 au · Sol de 1,73° (10,6× flujo terrestre) · penumbra de 30,2 m a 1 km" },
    saturn:  { r: 9.5826, sunAz: 0,   yaw: 0,   pitch: 20.0, q: "¿Dónde proyecta Saturno su propia sombra sobre el arco de los anillos A, B y C?", tag: "Cassini UVIS/VIMS · Estación 1 bar (28° N)", note: "9,58 au · Sol de 3,34' · 91,8 veces menos energía por m² bajo el sistema anular" },
    pluto:   { r: 39.482, sunAz: 255, yaw: 255, pitch: 9.5, q: "¿Por qué en Plutón las sombras de las montañas casi no tienen borde difuso?", tag: "New Horizons LORRI/MVIC · DEM 300 m", note: "39,5 au · Sol de 0,81' (−18,8 mag) · penumbra de apenas 24 cm a 1 km frente a Al-Idrisi Montes" }
  };

  var curId = "mars";
  var curElev = 3.2;
  var heroCv = document.getElementById("heroSkyPreview");
  var slEl = document.getElementById("heroSlElev");
  var valEl = document.getElementById("heroValElev");
  var labelEl = document.getElementById("heroLabel");
  var qEl = document.getElementById("heroQuestion");
  var tagEl = document.getElementById("heroStationTag");
  var ctaEl = document.getElementById("heroPrimaryCta");
  var miniCv = document.getElementById("miniSkyCard");

  var hRenderer = (heroCv && RT) ? RT.createSkyRenderer(heroCv) : null;
  var mRenderer = null;
  var miniReady = false;

  function initMiniCardIfNeeded() {
    if (miniReady || !miniCv || !RT) return;
    miniReady = true;
    mRenderer = RT.createSkyRenderer(miniCv);
    drawMini();
    loadWorldAssetsInto("mars", mRenderer, drawMini);
    loadWorldAssetsInto("earth", mRenderer, drawMini);
  }

  function loadWorldAssetsInto(wid, rend, onDone) {
    if (!ADL || !rend) return;
    var w = Astro.getWorld(wid);
    var st = w.station || {};
    var tasks = [];
    if (st.profileId) {
      tasks.push(ADL.loadADL2Profile(st.profileId).then(function (a) { rend.registerADL2Profile(st.profileId, a); }).catch(function () {}));
    }
    if (st.demId) {
      tasks.push(ADL.loadStationDEMPackage(st.demId).then(function (d) { rend.registerDEMPackage(st.demId, d); }).catch(function () {}));
    }
    if (tasks.length) Promise.all(tasks).then(onDone);
  }

  function paintHero() {
    if (!hRenderer) return;
    var p = HERO_PRESETS[curId] || HERO_PRESETS.mars;
    var w = Astro.getWorld(curId);
    hRenderer.render({
      worldId: curId,
      rAU: p.r,
      sunElevDeg: curElev,
      sunAzDeg: p.sunAz,
      exposureMode: "adapted",
      camYawDeg: p.yaw,
      camPitchDeg: p.pitch,
      fovYDeg: 50
    });
    if (valEl) valEl.textContent = curElev.toFixed(1).replace(".", ",") + "°";
    if (qEl) qEl.textContent = p.q;
    if (tagEl) tagEl.textContent = p.tag;
    if (labelEl) labelEl.innerHTML = "<b>" + w.name + "</b> — " + p.note;
    if (ctaEl) ctaEl.href = "cielo.html#" + curId + "&el=" + curElev.toFixed(1);
  }

  function drawMini() {
    if (!mRenderer) return;
    mRenderer.render({
      worldId: "mars",
      sunElevDeg: 2.8,
      sunAzDeg: 265,
      exposureMode: "adapted",
      splitEarth: true,
      camYawDeg: 260,
      camPitchDeg: 9.0,
      fovYDeg: 48
    });
  }

  if (slEl) {
    slEl.addEventListener("input", function (e) {
      var v = parseFloat(e.target.value);
      if (Number.isFinite(v)) {
        curElev = Math.max(-2.0, Math.min(28.0, v));
        paintHero();
      }
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll(".hook-pill"), function (btn) {
    btn.addEventListener("click", function () {
      var wid = btn.dataset.wid;
      if (!HERO_PRESETS[wid]) return;
      curId = wid;
      var el = parseFloat(btn.dataset.el);
      curElev = Number.isFinite(el) ? el : 3.2;
      if (slEl) slEl.value = String(curElev);
      Array.prototype.forEach.call(document.querySelectorAll(".hook-pill"), function (b) {
        b.classList.toggle("on", b === btn);
      });
      paintHero();
      loadWorldAssetsInto(curId, hRenderer, paintHero);
    });
  });

  paintHero();
  loadWorldAssetsInto("mars", hRenderer, paintHero);
  if (miniCv && typeof IntersectionObserver !== "undefined") {
    var io = new IntersectionObserver(function (entries) {
      for (var i = 0; i < entries.length; i++) {
        if (entries[i].isIntersecting) {
          io.disconnect();
          initMiniCardIfNeeded();
          break;
        }
      }
    }, { rootMargin: "220px" });
    io.observe(miniCv);
  } else {
    initMiniCardIfNeeded();
  }
  window.addEventListener("resize", function () { paintHero(); if (miniReady) drawMini(); });
})();
