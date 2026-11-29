/* js/escala.js — Comparador angular exacto, cono de fotones 1/r² y pulso de luz */
(function () {
  "use strict";

  var Astro = window.Astro;
  var $ = function (id) { return document.getElementById(id); };
  var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var REF_BODIES = [
    { name: "Mercurio (peri.)", r: 0.3075, col: "#ffd43b" },
    { name: "Mercurio (afel.)", r: 0.4667, col: "#fab005" },
    { name: "Venus",            r: 0.7233, col: "#ff922b" },
    { name: "Tierra",           r: 1.0000, col: "#4dabf7" },
    { name: "Marte",            r: 1.5237, col: "#ff6b6b" },
    { name: "Júpiter",          r: 5.2044, col: "#e599f7" },
    { name: "Saturno",          r: 9.5826, col: "#fcc419" },
    { name: "Urano",            r: 19.191, col: "#3bc9db" },
    { name: "Neptuno",          r: 30.069, col: "#5c7cfa" },
    { name: "Plutón (media)",   r: 39.482, col: "#ced4da" }
  ];

  var curR = 1.0;
  var zoomMul = 1.0;
  var pulseActive = false, pulseStartMs = 0;

  var disksCv = $("disksCanvas"), disksCtx = disksCv.getContext("2d");
  var coneCv = $("coneCanvas"), coneCtx = coneCv.getContext("2d");

  function fmtTheta(g) {
    if (g.thetaDeg >= 1.0) return g.thetaDeg.toFixed(2).replace(".", ",") + "°";
    return g.thetaArcmin.toFixed(2).replace(".", ",") + "'";
  }
  function fmtLight(sec) {
    if (sec < 600) {
      var m = Math.floor(sec / 60), s = Math.round(sec - m * 60);
      return m + "m " + (s < 10 ? "0" : "") + s + "s";
    }
    var h = Math.floor(sec / 3600), m2 = Math.round((sec - h * 3600) / 60);
    return h + "h " + m2 + "m";
  }

  var MAX_AU = 51.0;
  var rafId = 0;

  // Poblar tabla accesible en HTML con botones de teclado
  var tbody = $("scaleTableBody");
  REF_BODIES.forEach(function (b, idx) {
    var g = Astro.solarGeometry(b.r);
    var tr = document.createElement("tr");
    tr.dataset.idx = String(idx);
    tr.style.cursor = "pointer";
    tr.innerHTML =
      "<td><button type='button' class='tbl-world-btn'>" + b.name + "</button></td>" +
      "<td>" + b.r.toFixed(2).replace(".", ",") + "</td>" +
      "<td>" + fmtTheta(g) + "</td>" +
      "<td>" + (g.irradianceWm2 >= 100 ? Math.round(g.irradianceWm2) : g.irradianceWm2.toFixed(2).replace(".", ",")) + "</td>" +
      "<td>" + fmtLight(g.lightTimeSec) + "</td>";
    tr.addEventListener("click", function () {
      curR = b.r;
      $("slDistLog").value = Math.log10(curR).toFixed(3);
      syncReadouts();
      requestDraw();
    });
    tbody.appendChild(tr);
  });

  function fitCanvas(cv, ctx) {
    var dpr = Math.min(2.0, window.devicePixelRatio || 1.0);
    var w = Math.max(10, cv.clientWidth), h = Math.max(10, cv.clientHeight);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w: w, h: h };
  }

  function syncReadouts() {
    var g = Astro.solarGeometry(curR);
    var nearName = "";
    var bestRel = 1e9, bestIdx = -1;
    REF_BODIES.forEach(function (b, idx) {
      var rl = Math.abs(curR - b.r) / b.r;
      if (rl < bestRel) { bestRel = rl; bestIdx = idx; nearName = b.name; }
    });
    $("lblDistAU").textContent = curR.toFixed(2).replace(".", ",") + " au" + (bestRel < 0.04 ? " (" + nearName + ")" : "");
    $("kvR").textContent = curR.toFixed(3).replace(".", ",") + " au";
    $("kvTh").textContent = fmtTheta(g) + " (" + g.thetaArcsec.toFixed(1).replace(".", ",") + "\")";
    $("kvIc").textContent = (g.centralRadianceRGB[1] / 1e6).toFixed(2).replace(".", ",") + "×10⁶ W·m⁻²·sr⁻¹";
    $("kvFp").textContent = (g.irradianceWm2 >= 100 ? g.irradianceWm2.toFixed(0) : g.irradianceWm2.toFixed(2).replace(".", ",")) + " W/m²";
    $("kvLt").textContent = fmtLight(g.lightTimeSec);

    Array.prototype.forEach.call(tbody.children, function (tr, i) {
      tr.classList.toggle("active-row", i === bestIdx && bestRel < 0.06);
    });
  }

  function drawDisks() {
    var s = fitCanvas(disksCv, disksCtx);
    var W = s.w, H = s.h;
    disksCtx.fillStyle = "#05070b";
    disksCtx.fillRect(0, 0, W, H);

    // Campo vertical base = 2,2° dividido por zoomMul
    var fovDeg = 2.2 / zoomMul;
    $("lblZoomInfo").textContent = "campo vertical " + (fovDeg >= 1 ? fovDeg.toFixed(2).replace(".", ",") + "°" : (fovDeg * 60).toFixed(1).replace(".", ",") + "'");
    var pxPerDeg = (H * 0.68) / fovDeg;

    var cols = REF_BODIES.length + 1;
    var stepX = W / (cols + 0.4);
    var compact = stepX < 58;
    var cy = compact ? H * 0.44 : H * 0.48;
    var topBox = compact ? 48 : 28;

    function drawPhysicalSunDisk(colIdx, cx, rAU, labelTop, labelSub, highlight) {
      var g = Astro.solarGeometry(rAU);
      var radPx = 0.5 * g.thetaDeg * pxPerDeg;

      if (highlight) {
        disksCtx.strokeStyle = "rgba(240, 192, 0, 0.45)";
        disksCtx.lineWidth = 1;
        disksCtx.strokeRect(cx - stepX * 0.46, topBox, stepX * 0.92, H - topBox - (compact ? 46 : 10));
      }

      if (radPx >= 1.2) {
        var rClip = Math.min(H * 0.40, radPx);
        var grad = disksCtx.createRadialGradient(cx, cy, rClip * 0.05, cx, cy, rClip);
        // Mismo brillo central físico con oscurecimiento de limbo rojizo Neckel & Labs!
        grad.addColorStop(0.0, "rgb(255, 252, 242)");
        grad.addColorStop(0.68, "rgb(252, 226, 182)");
        grad.addColorStop(0.92, "rgb(232, 168, 102)");
        grad.addColorStop(1.0, "rgb(178, 96, 46)");
        disksCtx.save();
        disksCtx.beginPath();
        disksCtx.arc(cx, cy, radPx, 0, 2 * Math.PI);
        disksCtx.fillStyle = grad;
        disksCtx.fill();
        disksCtx.restore();
      } else {
        // Sub-píxel: brillo del marcador proporcional al área aparente π radPx² (conserva flujo!)
        var fluxFrac = Math.min(1.0, Math.PI * radPx * radPx);
        var b = Math.round(255 * Math.pow(fluxFrac, 1.0 / 2.2));
        disksCtx.fillStyle = "rgb(" + b + "," + Math.round(b * 0.98) + "," + Math.round(b * 0.93) + ")";
        disksCtx.fillRect(Math.round(cx) - 1, Math.round(cy) - 1, 2, 2);
        // Cruz tenue indicadora de posición
        disksCtx.strokeStyle = "rgba(154,164,176,0.35)";
        disksCtx.beginPath();
        disksCtx.moveTo(cx - 5, cy); disksCtx.lineTo(cx - 2, cy);
        disksCtx.moveTo(cx + 2, cy); disksCtx.lineTo(cx + 5, cy);
        disksCtx.stroke();
      }

      var yName = H - 24, yVal = H - 10;
      if (compact) {
        var odd = (colIdx % 2) === 1;
        yName = odd ? (H - 16) : (H - 38);
        yVal = odd ? (H - 5) : (H - 27);
        disksCtx.strokeStyle = "rgba(154, 164, 176, 0.16)";
        disksCtx.beginPath();
        disksCtx.moveTo(cx, H - 48);
        disksCtx.lineTo(cx, yName - 9);
        disksCtx.stroke();
      }

      disksCtx.fillStyle = highlight ? "#f0c000" : "#dbe3ea";
      disksCtx.font = (highlight ? "bold " : "") + (compact ? "9.5px" : "11px") + " system-ui, sans-serif";
      disksCtx.textAlign = "center";
      disksCtx.fillText(labelTop, cx, yName);
      disksCtx.fillStyle = "#8b949e";
      disksCtx.font = (compact ? "9px" : "10.5px") + " ui-monospace, Menlo, monospace";
      disksCtx.fillText(labelSub, cx, yVal);
    }

    // Columna 0: distancia actual del deslizador
    var gCur = Astro.solarGeometry(curR);
    drawPhysicalSunDisk(0, stepX * 0.75, curR, compact ? "Nave" : "Tu nave", fmtTheta(gCur), true);

    for (var i = 0; i < REF_BODIES.length; i++) {
      var b = REF_BODIES[i];
      var gb = Astro.solarGeometry(b.r);
      var shortN = compact
        ? b.name.replace("Mercurio (peri.)", "Merc. p.").replace("Mercurio (afel.)", "Merc. a.").replace(" (media)", "")
        : b.name.replace(" (peri.)", " p.").replace(" (afel.)", " a.").replace(" (media)", "");
      drawPhysicalSunDisk(i + 1, stepX * (i + 1.75), b.r, shortN, fmtTheta(gb), false);
    }
  }

  function drawConeAndPulse(nowMs) {
    var s = fitCanvas(coneCv, coneCtx);
    var W = s.w, H = s.h;
    var narrow = W < 560;
    coneCtx.fillStyle = "#06090f";
    coneCtx.fillRect(0, 0, W, H);

    var xSun = narrow ? 30 : 44, yMid = narrow ? H * 0.58 : H * 0.54;
    var xMax = W - (narrow ? 22 : 36);
    function xOfAU(r) {
      return xSun + (Math.sqrt(r) / Math.sqrt(MAX_AU)) * (xMax - xSun);
    }

    // Dibujar cono divergente de haces de fotones
    var spreadMax = H * (narrow ? 0.30 : 0.34);
    coneCtx.save();
    var coneGrad = coneCtx.createLinearGradient(xSun, yMid, xMax, yMid);
    coneGrad.addColorStop(0.0, "rgba(240, 192, 0, 0.34)");
    coneGrad.addColorStop(0.25, "rgba(240, 192, 0, 0.09)");
    coneGrad.addColorStop(1.0, "rgba(77, 171, 247, 0.02)");
    coneCtx.fillStyle = coneGrad;
    coneCtx.beginPath();
    coneCtx.moveTo(xSun, yMid);
    coneCtx.lineTo(xMax, yMid - spreadMax);
    coneCtx.lineTo(xMax, yMid + spreadMax);
    coneCtx.closePath();
    coneCtx.fill();

    // Ventanas cuadradas ilustrativas en 1 au, 2 au y 3 au (1, 4 y 9 celdas para la misma energía!)
    [1, 2, 3].forEach(function (nAU) {
      var xw = xOfAU(nAU);
      var halfH = (nAU / 12.0) * spreadMax + 8;
      coneCtx.strokeStyle = "rgba(77, 171, 247, 0.42)";
      coneCtx.lineWidth = 1;
      coneCtx.strokeRect(xw - 3, yMid - halfH, 6, 2 * halfH);
      coneCtx.fillStyle = "#7f8896";
      coneCtx.font = (narrow ? "9px" : "10px") + " ui-monospace, Menlo, monospace";
      coneCtx.textAlign = "center";
      if (!narrow) {
        coneCtx.fillText(nAU + " au (1/" + (nAU * nAU) + ")", xw, yMid - halfH - 5);
      } else if (nAU === 1 || nAU === 3) {
        coneCtx.fillText(nAU + "au(1/" + (nAU * nAU) + ")", xw, yMid - halfH - (nAU === 1 ? 4 : 13));
      }
    });

    // Planetas en el eje
    REF_BODIES.forEach(function (b, idx) {
      if (idx === 1) return; // omitir afelio de Mercurio para no solapar etiquetas
      if (narrow && (idx === 2 || idx === 4)) return; // evitar solape en el Sistema Solar interior en móvil
      var xp = xOfAU(b.r);
      coneCtx.fillStyle = b.col;
      coneCtx.beginPath();
      coneCtx.arc(xp, yMid, 3.3, 0, 2 * Math.PI);
      coneCtx.fill();
      if (idx % 2 === 0 || b.r > 4) {
        coneCtx.fillStyle = "#9aa4b0";
        coneCtx.font = (narrow ? "9.2px" : "10px") + " system-ui, sans-serif";
        coneCtx.textAlign = "center";
        var pName = b.name.split(" ")[0];
        if (narrow && pName === "Mercurio") pName = "Merc.";
        coneCtx.fillText(pName, xp, yMid + (idx % 2 === 0 ? 15 : -10));
      }
    });

    // Posición de la nave del usuario + su tarjeta gris
    var xShip = xOfAU(curR);
    var gCur = Astro.solarGeometry(curR);
    var cardLum = Math.min(255, Math.round(255 * Math.pow(Math.min(1.0, 1.0 / (curR * curR)), 0.42)));
    coneCtx.fillStyle = "rgb(" + cardLum + "," + cardLum + "," + cardLum + ")";
    coneCtx.strokeStyle = "#f0c000";
    coneCtx.lineWidth = 1.6;
    coneCtx.fillRect(xShip - 4, yMid - 18, 8, 36);
    coneCtx.strokeRect(xShip - 4, yMid - 18, 8, 36);
    coneCtx.fillStyle = "#f0c000";
    coneCtx.font = "bold " + (narrow ? "10px" : "11px") + " ui-monospace, Menlo, monospace";
    coneCtx.textAlign = "center";
    var lblCardX = Math.max(62, Math.min(W - 62, xShip));
    coneCtx.fillText("tarjeta: " + (gCur.irradianceWm2 >= 100 ? Math.round(gCur.irradianceWm2) : gCur.irradianceWm2.toFixed(1)) + " W/m²", lblCardX, H - 8);

    // Sol en el origen
    coneCtx.fillStyle = "#ffd43b";
    coneCtx.shadowColor = "#f0c000";
    coneCtx.shadowBlur = 14;
    coneCtx.beginPath();
    coneCtx.arc(xSun, yMid, 9, 0, 2 * Math.PI);
    coneCtx.fill();
    coneCtx.shadowBlur = 0;

    if (pulseActive) {
      var simSec = ((nowMs - pulseStartMs) * 0.001) * 600.0;
      var distAU = (simSec * Astro.C_LIGHT) / Astro.AU_M;
      if (distAU > MAX_AU) {
        pulseActive = false;
      } else {
        var xPulse = xOfAU(distAU);
        coneCtx.strokeStyle = "#ffffff";
        coneCtx.lineWidth = 2.4;
        coneCtx.beginPath();
        coneCtx.arc(xSun, yMid, Math.max(2, xPulse - xSun), -0.32, 0.32);
        coneCtx.stroke();
        coneCtx.fillStyle = "#ffffff";
        coneCtx.font = "bold 11px ui-monospace, Menlo, monospace";
        coneCtx.textAlign = "left";
        coneCtx.fillText("frente de luz (×600): " + distAU.toFixed(2).replace(".", ",") + " au · t = " + fmtLight(simSec), Math.min(W - 225, xPulse + 8), 24);
      }
    }
    coneCtx.restore();
  }

  function requestDraw() {
    if (rafId) return;
    rafId = requestAnimationFrame(tick);
  }

  function tick(nowMs) {
    rafId = 0;
    drawDisks();
    drawConeAndPulse(nowMs);
    if (pulseActive && !reduceMotion) {
      requestDraw();
    }
  }

  $("slDistLog").addEventListener("input", function (e) {
    curR = Math.pow(10.0, parseFloat(e.target.value));
    syncReadouts();
    requestDraw();
  });

  Array.prototype.forEach.call(document.querySelectorAll(".zoom-btn"), function (btn) {
    btn.addEventListener("click", function () {
      Array.prototype.forEach.call(document.querySelectorAll(".zoom-btn"), function (x) { x.classList.remove("on"); });
      btn.classList.add("on");
      zoomMul = parseFloat(btn.dataset.z);
      requestDraw();
    });
  });

  $("btnPulse").addEventListener("click", function () {
    pulseActive = true;
    pulseStartMs = performance.now();
    if (reduceMotion) {
      pulseStartMs = performance.now() - ((curR * Astro.AU_M / Astro.C_LIGHT) / 600.0) * 1000.0;
      tick(performance.now());
      pulseActive = false;
    } else {
      requestDraw();
    }
  });

  Array.prototype.forEach.call($("quizOpts").querySelectorAll("button"), function (btn) {
    btn.addEventListener("click", function () {
      var ans = btn.dataset.ans;
      Array.prototype.forEach.call($("quizOpts").querySelectorAll("button"), function (x) {
        x.classList.remove("correct", "wrong");
      });
      if (ans === "b") {
        btn.classList.add("correct");
        $("quizFeedback").textContent = "✓ ¡Exacto! El diámetro angular cae a la mitad (ángulo sólido a 1/4 → la tarjeta recibe 340 W/m²), pero cada píxel que aún resuelve el disco mide la misma radiancia superficial.";
        curR = 2.0;
        $("slDistLog").value = Math.log10(2.0).toFixed(3);
        syncReadouts();
        requestDraw();
      } else {
        btn.classList.add("wrong");
        $("quizFeedback").textContent = "Pista: al alejarte al doble, cada píxel del telescopio recoge 4 veces menos luz de cada m² solar, pero abarca 4 veces más m² de fotosfera.";
      }
    });
  });

  window.addEventListener("resize", requestDraw);
  syncReadouts();
  requestDraw();
})();
