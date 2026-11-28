/* js/renders.js — Galería y comparador interactivo KU HPC Cycles vs WebGL2 en vivo */
(function () {
  "use strict";

  var RT = window.Raytracer;
  var $ = function (id) { return document.getElementById(id); };
  var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Metadatos embebidos (funciona también en file:// sin fetch CORS)
  var HPC_SCENES = [
    {
      scene: "mercury",
      worldId: "mercury",
      rAU: 0.3075,
      title: "Mercurio · Doble amanecer en resonancia 3:2",
      theta: "104,0' (1,73°)",
      ev: "−2,4 EV",
      bounces: 4,
      loopDesc: "Secuencia cronológica [−8,2 d, +8,2 d] en λ = 90,85° O",
      elevDefault: 0.4,
      desc: "En torno al perihelio (0,3075 au), la velocidad orbital angular supera la rotación 3:2: el limbo superior del Sol asoma por la brecha del cráter, se detiene, vuelve a esconderse y amanece por segunda vez."
    },
    {
      scene: "venus_clouds",
      worldId: "venus_clouds",
      title: "Venus · Interior del banco de H₂SO₄ (55 km)",
      theta: "44,2'",
      ev: "−0,6 EV",
      bounces: 24,
      loopDesc: "24 rebotes volumétricos múltiples sobre mar de nubes",
      elevDefault: 24.0,
      desc: "Dentro de la capa templada de Venus (~0,5 bar, 27 °C), la dispersión múltiple en gotas de ácido sulfúrico con absorción en 450 nm difumina el disco solar en un resplandor ámbar envolvente."
    },
    {
      scene: "earth",
      worldId: "earth",
      title: "Tierra · Dispersión de Rayleigh y hora dorada",
      theta: "32,0'",
      ev: "−0,4 EV",
      bounces: 8,
      loopDesc: "Transición desde 15° hasta 2° sobre colinas costeras",
      elevDefault: 6.5,
      desc: "Nuestra referencia física: la sección eficaz λ⁻⁴ de N₂/O₂ desvía el azul por toda la bóveda mientras el camino rasante del atardecer enrojece el haz solar directo."
    },
    {
      scene: "mars",
      worldId: "mars",
      title: "Marte · Polvo de hematita y atardecer azul",
      theta: "21,0'",
      ev: "−1,4 EV",
      bounces: 10,
      loopDesc: "Tres nodos Volume Scatter RGB con g = (0,64, 0,75, 0,88)",
      elevDefault: 2.2,
      desc: "El polvo rico en óxido de hierro absorbe el azul y tiñe de ocre el cielo diurno, pero su pico de difracción frontal estrecho en 450 nm genera el halo azulado del ocaso marciano."
    },
    {
      scene: "saturn",
      worldId: "saturn",
      title: "Saturno · 1 bar y arco de los anillos A, B y C",
      theta: "3,34'",
      ev: "+5,5 EV",
      bounces: 8,
      loopDesc: "Anillos concéntricos con divisiones reales de Cassini y Encke",
      elevDefault: 14.0,
      desc: "Desde 28°N mirando hacia el ecuador, los anillos C, B y A cruzan el cielo sobre las ondas de amoníaco mientras el diminuto Sol de 3,3' brilla a través de la neblina."
    },
    {
      scene: "neptune",
      worldId: "neptune",
      title: "Neptuno · Absorción roja de CH₄ y Sol de 1,06'",
      theta: "1,06'",
      ev: "+8,8 EV",
      bounces: 8,
      loopDesc: "Volume Absorption calibrado con 1 − Color para metano",
      elevDefault: 12.0,
      desc: "A 30,1 au (900 veces menos irradiancia que en la Tierra), el metano absorbe intensamente los fotones rojos y deja una bóveda azul cobalto bajo un Sol casi puntual."
    },
    {
      scene: "pluto",
      worldId: "pluto",
      title: "Plutón · Montes de hielo de N₂ y bruma azul tenue",
      theta: "0,81'",
      ev: "+9,3 EV",
      bounces: 6,
      loopDesc: "Cielo estrellado diurno + neblina fotoquímica de New Horizons",
      elevDefault: 7.0,
      desc: "Sobre picos de hielo de nitrógeno inspirados en los Montes al-Idrisi, el Sol es una estrella deslumbrante de magnitud −18,8 rodeada de una sutil bruma azulada junto al horizonte."
    }
  ];

  var curItem = HPC_SCENES[3]; // arranca en Marte
  var videoEl = $("hpcVideo");
  var liveCv = $("liveCmpCanvas");
  var liveRenderer = RT.createSkyRenderer(liveCv);

  function selectScene(item, autoPlay) {
    curItem = item;
    $("cmpTitle").textContent = item.title;
    $("lnkOpenLive").href = "cielo.html#" + item.worldId;
    $("hpcTechMeta").innerHTML =
      "<b>Parámetros Cycles:</b> θ☉ = " + item.theta + " · cámara " + item.ev +
      " · <code>volume_bounces = " + item.bounces + "</code> · " + item.loopDesc;

    videoEl.pause();
    videoEl.poster = "assets/renders/" + item.scene + ".png";
    $("srcWebm").src = "assets/renders/" + item.scene + ".webm";
    $("srcMp4").src = "assets/renders/" + item.scene + ".mp4";
    videoEl.load();
    $("btnToggleVideo").textContent = "▶ Reproducir animación HPC";

    if (autoPlay && !reduceMotion) {
      var p = videoEl.play();
      if (p && p.then) {
        p.then(function () { $("btnToggleVideo").textContent = "⏸ Pausar animación HPC"; }).catch(function () {});
      }
    }

    $("slCmpElev").value = String(item.elevDefault);
    renderLiveComparison(item.elevDefault);

    Array.prototype.forEach.call($("hpcGallery").children, function (card) {
      card.classList.toggle("active", card.dataset.scene === item.scene);
    });
  }

  function renderLiveComparison(elevDeg) {
    $("valCmpElev").textContent = elevDeg.toFixed(1).replace(".", ",") + "°";
    var renderOpts = {
      worldId: curItem.worldId,
      sunElevDeg: elevDeg,
      sunAzDeg: 0.0,
      exposureMode: "adapted",
      exposureEV: 0.0,
      camPitchDeg: curItem.worldId === "saturn" ? 20.0 : 9.5,
      camYawDeg: 0.0,
      fovYDeg: 39.8
    };
    if (curItem.rAU) renderOpts.rAU = curItem.rAU;
    liveRenderer.render(renderOpts);
  }

  var gal = $("hpcGallery");
  HPC_SCENES.forEach(function (it) {
    var card = document.createElement("article");
    card.className = "gcard" + (it.scene === curItem.scene ? " active" : "");
    card.dataset.scene = it.scene;
    card.innerHTML =
      '<div class="gcard-media">' +
        '<img src="assets/renders/' + it.scene + '.png" loading="lazy" alt="Fotograma renderizado en Blender Cycles de ' + it.title + '">' +
      '</div>' +
      '<div class="gcard-body">' +
        '<div class="gcard-meta">θ☉ = ' + it.theta + ' · ' + it.ev + ' · ' + it.bounces + ' rebotes vol.</div>' +
        '<h3>' + it.title + '</h3>' +
        '<p>' + it.desc + '</p>' +
        '<div class="gcard-actions">' +
          '<button type="button" class="primary btn-pick">Comparar arriba</button>' +
          '<a href="cielo.html#' + it.worldId + '" style="align-self:center;font-size:12.5px;margin-left:auto">Simular en vivo →</a>' +
        '</div>' +
      '</div>';
    card.querySelector(".btn-pick").addEventListener("click", function () {
      selectScene(it, true);
      window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
    });
    gal.appendChild(card);
  });

  $("btnToggleVideo").addEventListener("click", function () {
    if (videoEl.paused) {
      var pr = videoEl.play();
      if (pr && pr.then) {
        pr.then(function () { $("btnToggleVideo").textContent = "⏸ Pausar animación HPC"; }).catch(function () {});
      }
    } else {
      videoEl.pause();
      $("btnToggleVideo").textContent = "▶ Reproducir animación HPC";
    }
  });

  $("slCmpElev").addEventListener("input", function (e) {
    renderLiveComparison(parseFloat(e.target.value));
  });

  window.addEventListener("resize", function () {
    renderLiveComparison(parseFloat($("slCmpElev").value));
  });

  selectScene(curItem, false);
})();
