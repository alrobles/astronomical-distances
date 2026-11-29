/* js/renders.js — Archivo completo Cycles v2.0 (13 Panoramas 360° HDR Dual-WebP + 7 Vídeos Cycles
 * sincronizados en orientación y Sol horneado con WebGL2 + ADL2 + DEM R16UI en vivo, sin falsos fallbacks) */
(function () {
  "use strict";

  var Astro = window.Astro;
  var RT = window.Raytracer;
  var ADL = window.ADLLoader;
  var $ = function (id) { return document.getElementById(id); };
  var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var CYCLES_STATIONS = [
    { scene: "mercury",       rAU: 0.3075, theta: "104,0' (1,73°)", ev: "−2,4 EV", bounces: 2,  elev: 1.6,  az: 90,  yaw: 90,  hasVideo: true,  badge: "360° HDR + Vídeo", title: "Mercurio · Cuenca 90,85° O (Doble amanecer 3:2)", desc: "DEM MESSENGER MLA+MDIS (665 m) con micro-cráteres desplazados y disco solar gigante en perihelio." },
    { scene: "venus_surface", rAU: 0.7233, theta: "44,2'",          ev: "−0,2 EV", bounces: 20, elev: 38.0, az: 20,  yaw: 20,  hasVideo: false, badge: "360° HDR + DEM",   title: "Venus · Pie de Maxwell Montes (0 km, 92 bar)", desc: "Escarpe de 9,4 km medido por el radar de Magellan con lajas basálticas tipo Venera bajo bóveda difusa naranja." },
    { scene: "venus_clouds",  rAU: 0.7233, theta: "44,2'",          ev: "−0,7 EV", bounces: 22, elev: 24.0, az: 0,   yaw: 0,   hasVideo: true,  badge: "360° HDR + Vídeo", title: "Venus · Interior del banco de H₂SO₄ (55 km)", desc: "22 rebotes volumétricos múltiples dentro de la capa templada (~0,5 bar) con absorción azul de azufre." },
    { scene: "venus_top",     rAU: 0.7233, theta: "44,2'",          ev: "−1,6 EV", bounces: 8,  elev: 18.0, az: 0,   yaw: 0,   hasVideo: false, badge: "360° HDR",         title: "Venus · Cima del manto nuboso (72 km)", desc: "Sobre el techo reflectante de ácido sulfúrico: Sol directo deslumbrante de 44,2' y cielo Rayleigh de CO₂." },
    { scene: "earth",         rAU: 1.0000, theta: "32,0'",          ev: "−0,5 EV", bounces: 8,  elev: 6.5,  az: 88,  yaw: 88,  hasVideo: true,  badge: "360° HDR + Vídeo", title: "Tierra · Costa volcánica de Hawái y Pacífico", desc: "Topografía costera USGS 3DEP (36 m) con destello solar sobre oleaje dieléctrico Cox–Munk y cielo Rayleigh + O₃." },
    { scene: "mars",          rAU: 1.5237, theta: "21,0'",          ev: "−0,6 EV", bounces: 10, elev: 4.6,  az: 265, yaw: 260, hasVideo: true,  badge: "360° HDR + Vídeo", title: "Marte · Cráter Gale frente al Monte Sharp", desc: "5 148 m de relieve HRSC+MOLA (200 m) con polvo de hematita cromático y aureola azul del ocaso." },
    { scene: "jupiter",       rAU: 5.2044, theta: "6,15'",          ev: "+3,8 EV", bounces: 8,  elev: 15.0, az: 0,   yaw: 0,   hasVideo: false, badge: "360° HDR",         title: "Júpiter · Nivel isobárico 1 bar (Borde SEB)", desc: "Ondulaciones de amoníaco (NH₃) bajo atmósfera profunda de H₂/He iluminada por un Sol de 6,15'." },
    { scene: "europa",        rAU: 5.2044, theta: "6,15'",          ev: "+3,6 EV", bounces: 4,  elev: 9.5,  az: 90,  yaw: 90,  hasVideo: false, badge: "360° HDR + SSS",   title: "Europa · Caos y crestas en Rhadamanthys Linea", desc: "Crestas de hielo con dispersión subsuperficial Random-Walk sobre mosaico Galileo SSI bajo cielo estrellado." },
    { scene: "saturn",        rAU: 9.5826, theta: "3,34'",          ev: "+5,5 EV", bounces: 8,  elev: 14.0, az: 0,   yaw: 0,   hasVideo: true,  badge: "360° HDR + Vídeo", title: "Saturno · 1 bar a 28° N y anillos A, B y C", desc: "Arco ecuatorial completo con divisiones de Cassini y Encke frente a la neblina dorada de Saturno." },
    { scene: "titan",         rAU: 9.5826, theta: "3,34'",          ev: "+6,8 EV", bounces: 16, elev: 26.0, az: 35,  yaw: 35,  hasVideo: false, badge: "360° HDR + DISR",  title: "Titán · Sitio de aterrizaje Huygens DISR", desc: "Colinas de hielo de Adiri y lecho de guijarros bajo 16 rebotes en bruma de tolinas y bandas de metano." },
    { scene: "uranus",        rAU: 19.191, theta: "1,67'",          ev: "+7,6 EV", bounces: 8,  elev: 14.0, az: 0,   yaw: 0,   hasVideo: false, badge: "360° HDR",         title: "Urano · 1 bar y absorción cian de CH₄", desc: "Sol en el umbral de agudeza del ojo humano (1,67') con bandas rojas absorbidas por metano gaseoso." },
    { scene: "neptune",       rAU: 30.069, theta: "1,06'",          ev: "+8,8 EV", bounces: 8,  elev: 13.0, az: 0,   yaw: 0,   hasVideo: true,  badge: "360° HDR + Vídeo", title: "Neptuno · 1 bar y azul cobalto profundo", desc: "A 30,1 au (900× menos irradiancia que en la Tierra), el metano tiñe la bóveda de cobalto intenso." },
    { scene: "pluto",         rAU: 39.482, theta: "0,81'",          ev: "+9,3 EV", bounces: 6,  elev: 8.5,  az: 255, yaw: 255, hasVideo: true,  badge: "360° HDR + Vídeo", title: "Plutón · Sputnik Planitia y Al-Idrisi Montes", desc: "DEM New Horizons (300 m) con celdas de N₂, bloques de H₂O con SSS, penumbra de 24 cm/km y estratos de bruma." }
  ];

  var curItem = CYCLES_STATIONS[5];
  var refMode = "pano"; // "pano" | "video"
  var camYaw = curItem.yaw;
  var camPitch = 9.5;
  var liveElev = curItem.elev;
  var curAz = curItem.az;
  var curRAU = curItem.rAU;

  var panoCv = $("panoCmpCanvas");
  var liveCv = $("liveCmpCanvas");
  var videoEl = $("cyclesVideo");
  var statusBox = $("panoStatusOverlay");
  var statusMsg = $("panoStatusMsg");
  var retryBtn = $("btnRetryPano");

  var panoRenderer = RT.createSkyRenderer(panoCv);
  var liveRenderer = RT.createSkyRenderer(liveCv);

  var panoManifest = null;
  var loadedPano = {}; // wid -> "loading" | "error" | infoObject
  var loadedLive = {};
  var activeAbort = null;

  function getPanoManifest() {
    if (panoManifest) return Promise.resolve(panoManifest);
    if (typeof fetch !== "function") return Promise.resolve({});
    return fetch("assets/panos/manifest.json")
      .then(function (r) { if (!r.ok) throw new Error("manifest"); return r.json(); })
      .then(function (j) {
        var m = {};
        ((j && j.panoramas) || []).forEach(function (p) { m[p.world_id || p.scene] = p; });
        panoManifest = m;
        return m;
      })
      .catch(function () { return {}; });
  }

  function syncPanoOverlay() {
    if (refMode !== "pano") {
      statusBox.hidden = true;
      return;
    }
    var st = loadedPano[curItem.scene];
    if (panoRenderer.mode !== "webgl2") {
      statusBox.hidden = false;
      statusMsg.textContent = "El visor 360° HDR requiere WebGL2. Usa «Animación Cine» para ver el render Cycles.";
      retryBtn.hidden = true;
      return;
    }
    if (st && typeof st === "object" && panoRenderer.hasPanorama(curItem.scene)) {
      statusBox.hidden = true;
      retryBtn.hidden = true;
    } else if (st === "error") {
      statusBox.hidden = false;
      statusMsg.textContent = "Referencia Cycles 360° no disponible en este momento.";
      retryBtn.hidden = false;
    } else {
      statusBox.hidden = false;
      statusMsg.textContent = "Cargando referencia 360° Blender Cycles HDR…";
      retryBtn.hidden = true;
    }
  }

  function ensureAssetsFor(item) {
    var wid = item.scene;
    var w = Astro.getWorld(wid);
    var st = w.station || {};

    if (activeAbort && typeof AbortController !== "undefined") activeAbort.abort();
    var ctrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
    activeAbort = ctrl;
    var sig = ctrl ? ctrl.signal : undefined;

    if (ADL && !loadedLive[wid]) {
      loadedLive[wid] = true;
      var p1 = st.profileId
        ? ADL.loadADL2Profile(st.profileId, "assets/adl2/", sig).then(function (a) {
            liveRenderer.registerADL2Profile(st.profileId, a);
            panoRenderer.registerADL2Profile(st.profileId, a);
          })
        : Promise.resolve();
      var p2 = st.demId
        ? ADL.loadStationDEMPackage(st.demId, "assets/dem/", sig).then(function (d) {
            liveRenderer.registerDEMPackage(st.demId, d);
            panoRenderer.registerDEMPackage(st.demId, d);
          })
        : Promise.resolve();
      Promise.all([p1, p2]).then(function () {
        if (curItem.scene === wid) drawBoth();
      }).catch(function () {
        delete loadedLive[wid];
      });
    }

    if (loadedPano[wid] && typeof loadedPano[wid] === "object") {
      var inf = loadedPano[wid];
      liveElev = inf.sun_elev_deg;
      curAz = inf.sun_az_deg;
      curRAU = inf.r_au || item.rAU;
      $("slCmpElev").value = String(liveElev);
      syncPanoOverlay();
      return;
    }

    if (typeof createImageBitmap !== "function" || panoRenderer.mode !== "webgl2") {
      loadedPano[wid] = "error";
      syncPanoOverlay();
      return;
    }

    loadedPano[wid] = "loading";
    syncPanoOverlay();

    getPanoManifest().then(function (m) {
      var info = m[wid];
      if (!info) throw new Error("missing_scene");
      return Promise.all([
        fetch("assets/panos/" + info.sdr_file, { signal: sig }).then(function (r) { if (!r.ok) throw new Error("sdr"); return r.blob(); }).then(function (b) { return createImageBitmap(b, { premultiplyAlpha: "none", colorSpaceConversion: "none" }); }),
        fetch("assets/panos/" + info.gain_file, { signal: sig }).then(function (r) { if (!r.ok) throw new Error("gain"); return r.blob(); }).then(function (b) { return createImageBitmap(b, { premultiplyAlpha: "none", colorSpaceConversion: "none" }); })
      ]).then(function (imgs) {
        panoRenderer.registerPanoramaPackage(wid, info, imgs[0], imgs[1]);
        loadedPano[wid] = info;
        if (curItem.scene === wid) {
          liveElev = info.sun_elev_deg;
          curAz = info.sun_az_deg;
          curRAU = info.r_au || item.rAU;
          $("slCmpElev").value = String(liveElev);
          syncPanoOverlay();
          drawBoth();
        }
      });
    }).catch(function (err) {
      if (err && err.name === "AbortError") {
        delete loadedPano[wid];
        return;
      }
      loadedPano[wid] = "error";
      if (curItem.scene === wid) syncPanoOverlay();
    });
  }

  function drawBoth() {
    $("valCmpElev").textContent = liveElev.toFixed(1).replace(".", ",") + "°";
    // Nunca dibujar "live" bajo la etiqueta de Blender Cycles: solo renderizar cuando el panorama real está en GPU
    if (refMode === "pano" && panoRenderer.hasPanorama(curItem.scene)) {
      panoRenderer.render({
        worldId: curItem.scene,
        rAU: curRAU,
        sunElevDeg: curItem.elev,
        sunAzDeg: curAz,
        viewMode: "pano360",
        exposureMode: "adapted",
        camYawDeg: camYaw,
        camPitchDeg: camPitch,
        fovYDeg: 46.0
      });
    }
    liveRenderer.render({
      worldId: curItem.scene,
      rAU: curRAU,
      sunElevDeg: liveElev,
      sunAzDeg: curAz,
      viewMode: "live",
      exposureMode: "adapted",
      camYawDeg: camYaw,
      camPitchDeg: camPitch,
      fovYDeg: 46.0
    });
  }

  function setRefMode(m) {
    if (m === "video" && !curItem.hasVideo) m = "pano";
    refMode = m;
    $("btnRefPano").classList.toggle("on", m === "pano");
    $("btnRefPano").setAttribute("aria-pressed", String(m === "pano"));
    $("btnRefVideo").classList.toggle("on", m === "video");
    $("btnRefVideo").setAttribute("aria-pressed", String(m === "video"));
    panoCv.hidden = (m !== "pano");
    videoEl.hidden = (m !== "video");
    $("btnToggleVideo").hidden = (m !== "video");
    $("leftMediaTag").textContent = m === "pano"
      ? "Blender 4.2.7 Cycles · Panorama 360° HDR Dual-WebP"
      : "Blender 4.2.7 Cycles · Secuencia Volumétrica";
    syncPanoOverlay();

    if (m === "video") {
      videoEl.poster = "assets/renders/" + curItem.scene + ".png";
      $("srcWebm").src = "assets/renders/" + curItem.scene + ".webm";
      $("srcMp4").src = "assets/renders/" + curItem.scene + ".mp4";
      videoEl.load();
      if (!reduceMotion) {
        var pr = videoEl.play();
        if (pr && pr.then) pr.then(function () { $("btnToggleVideo").textContent = "⏸ Pausar"; }).catch(function () {});
      }
    } else {
      videoEl.pause();
      drawBoth();
    }
  }

  function selectStation(item, fromGallery) {
    curItem = item;
    camYaw = item.yaw;
    camPitch = item.scene === "saturn" ? 20.0 : 9.5;
    liveElev = item.elev;
    curAz = item.az;
    curRAU = item.rAU;
    $("slCmpElev").value = String(liveElev);
    $("cmpTitle").textContent = item.title;
    $("lnkOpenPano").href = "cielo.html#" + item.scene + "&mode=pano360";
    $("cyclesTechMeta").innerHTML =
      "<b>Cycles 4.2.7:</b> θ☉ = " + item.theta + " · exposición " + item.ev +
      " · rumbo solar " + Math.round(curAz) + "° · <code>volume_bounces = " + item.bounces + "</code>";

    $("btnRefVideo").disabled = !item.hasVideo;
    if (refMode === "video" && !item.hasVideo) setRefMode("pano");
    else if (refMode === "video") setRefMode("video");

    Array.prototype.forEach.call($("cyclesGallery").children, function (card) {
      card.classList.toggle("active", card.dataset.scene === item.scene);
    });

    ensureAssetsFor(item);
    drawBoth();
    if (fromGallery) {
      $("cmpTitle").focus({ preventScroll: true });
    }
  }

  function bindSyncControls(cv) {
    var drag = null;
    cv.addEventListener("pointerdown", function (e) {
      drag = { x: e.clientX, y: e.clientY, yaw: camYaw, pitch: camPitch };
      try { cv.setPointerCapture(e.pointerId); } catch (err) {}
    });
    cv.addEventListener("pointermove", function (e) {
      if (!drag) return;
      camYaw = drag.yaw - (e.clientX - drag.x) * 0.18;
      camPitch = Math.max(-28.0, Math.min(80.0, drag.pitch + (e.clientY - drag.y) * 0.15));
      drawBoth();
    });
    cv.addEventListener("pointerup", function () { drag = null; });
    cv.addEventListener("pointercancel", function () { drag = null; });
    cv.addEventListener("lostpointercapture", function () { drag = null; });
    cv.addEventListener("keydown", function (e) {
      var step = e.shiftKey ? 8.0 : 3.0;
      if (e.key === "ArrowLeft")  { camYaw -= step; e.preventDefault(); drawBoth(); }
      else if (e.key === "ArrowRight") { camYaw += step; e.preventDefault(); drawBoth(); }
      else if (e.key === "ArrowUp")    { camPitch = Math.min(80.0, camPitch + step); e.preventDefault(); drawBoth(); }
      else if (e.key === "ArrowDown")  { camPitch = Math.max(-28.0, camPitch - step); e.preventDefault(); drawBoth(); }
    });
  }
  bindSyncControls(panoCv);
  bindSyncControls(liveCv);

  retryBtn.addEventListener("click", function () {
    delete loadedPano[curItem.scene];
    ensureAssetsFor(curItem);
  });

  var gal = $("cyclesGallery");
  CYCLES_STATIONS.forEach(function (it) {
    var card = document.createElement("article");
    card.className = "gcard" + (it.scene === curItem.scene ? " active" : "");
    card.dataset.scene = it.scene;
    var heroSrc = "assets/panos/" + it.scene + "_hero.webp";
    var fallSrc = it.hasVideo ? ("assets/renders/" + it.scene + ".png") : heroSrc;
    card.innerHTML =
      '<div class="gcard-media">' +
        '<img src="' + heroSrc + '" loading="lazy" alt="Fotograma hero renderizado en Blender Cycles de ' + it.title + '">' +
        '<span class="gcard-badge">' + it.badge + '</span>' +
      '</div>' +
      '<div class="gcard-body">' +
        '<div class="gcard-meta">θ☉ = ' + it.theta + ' · ' + it.ev + ' · ' + it.bounces + ' rebotes vol.</div>' +
        '<h3>' + it.title + '</h3>' +
        '<p>' + it.desc + '</p>' +
        '<div class="gcard-actions">' +
          '<button type="button" class="primary btn-pick">Comparar 360° arriba</button>' +
          '<a href="cielo.html#' + it.scene + '&amp;mode=pano360" style="font-size:12.5px;margin-left:auto">Observatorio 360° →</a>' +
        '</div>' +
      '</div>';
    var cardImg = card.querySelector("img");
    if (cardImg && fallSrc !== heroSrc) {
      cardImg.addEventListener("error", function onHeroErr() {
        cardImg.removeEventListener("error", onHeroErr);
        cardImg.src = fallSrc;
      });
    }
    card.querySelector(".btn-pick").addEventListener("click", function () {
      selectStation(it, true);
      window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
    });
    gal.appendChild(card);
  });

  $("btnRefPano").addEventListener("click", function () { setRefMode("pano"); });
  $("btnRefVideo").addEventListener("click", function () { setRefMode("video"); });
  $("btnToggleVideo").addEventListener("click", function () {
    if (videoEl.paused) {
      var pr = videoEl.play();
      if (pr && pr.then) pr.then(function () { $("btnToggleVideo").textContent = "⏸ Pausar"; }).catch(function () {});
    } else {
      videoEl.pause();
      $("btnToggleVideo").textContent = "▶ Reproducir";
    }
  });
  $("slCmpElev").addEventListener("input", function (e) {
    liveElev = parseFloat(e.target.value);
    drawBoth();
  });
  window.addEventListener("resize", drawBoth);

  selectStation(curItem, false);
})();
