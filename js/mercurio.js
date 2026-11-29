/* js/mercurio.js — Simulador interactivo de la resonancia 3:2 y doble amanecer de Mercurio */
(function () {
  "use strict";

  var Astro = window.Astro;
  var $ = function (id) { return document.getElementById(id); };
  var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var tDays = -9.5;
  var lonW = 90.85;
  var playing = false;
  var lastMs = 0;

  var horCv = $("horizonCv"), horCtx = horCv.getContext("2d");
  var orbCv = $("orbitCv"), orbCtx = orbCv.getContext("2d");
  var curCv = $("curveCv"), curCtx = curCv.getContext("2d");

  var bands = Astro.mercuryDoubleSunriseBands();
  $("mercBandInfo").innerHTML =
    "<b>Bandas exactas (ecuador, plano horizontal):</b><br>" +
    "• Doble salida del <b>limbo superior</b>: " + bands.upperLimbLonW[0].toFixed(2).replace(".", ",") + "°–" + bands.upperLimbLonW[1].toFixed(2).replace(".", ",") + "° O<br>" +
    "• Triple cruce del <b>centro</b>: " + bands.centerLonW[0].toFixed(2).replace(".", ",") + "°–" + bands.centerLonW[1].toFixed(2).replace(".", ",") + "° O<br>" +
    "• Doble contacto del <b>limbo inferior</b>: " + bands.lowerLimbLonW[0].toFixed(2).replace(".", ",") + "°–" + bands.lowerLimbLonW[1].toFixed(2).replace(".", ",") + "° O";

  function fit(cv, ctx) {
    var dpr = Math.min(2.0, window.devicePixelRatio || 1.0);
    var w = Math.max(10, cv.clientWidth), h = Math.max(10, cv.clientHeight);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w: w, h: h };
  }

  function drawHorizon(st) {
    var s = fit(horCv, horCtx);
    var W = s.w, H = s.h;
    horCtx.fillStyle = "#04060a";
    horCtx.fillRect(0, 0, W, H);

    var yHor = H * 0.68;
    var pxPerDeg = (H * 0.56) / 4.2;
    var cx = W * 0.50;

    // Estrellas de fondo (visibles en Mercurio incluso con el Sol fuera)
    horCtx.fillStyle = "rgba(220, 232, 255, 0.55)";
    for (var k = 0; k < 42; k++) {
      var sx = ((k * 97 + 19) % 100) * 0.01 * W;
      var sy = ((k * 53 + 7) % 100) * 0.01 * (yHor - 8);
      horCtx.fillRect(sx, sy, 1.3, 1.3);
    }

    var ySunCenter = yHor - st.elevCenterDeg * pxPerDeg;
    var rSunPx = 0.5 * st.solarDiamDeg * pxPerDeg;

    // Corona solar tenue si el limbo superior asoma
    if (st.elevUpperLimbDeg > -0.4) {
      var cGrad = horCtx.createRadialGradient(cx, ySunCenter, rSunPx * 0.6, cx, ySunCenter, rSunPx * 3.4);
      cGrad.addColorStop(0.0, "rgba(255, 238, 190, 0.24)");
      cGrad.addColorStop(1.0, "rgba(4, 6, 10, 0)");
      horCtx.fillStyle = cGrad;
      horCtx.fillRect(0, 0, W, yHor);
    }

    // Recortar al cielo por encima del horizonte plano (y < yHor)
    horCtx.save();
    horCtx.beginPath();
    horCtx.rect(0, 0, W, yHor);
    horCtx.clip();

    var sGrad = horCtx.createRadialGradient(cx, ySunCenter, rSunPx * 0.08, cx, ySunCenter, rSunPx);
    sGrad.addColorStop(0.0, "#fffdf5");
    sGrad.addColorStop(0.7, "#ffe09c");
    sGrad.addColorStop(1.0, "#c86d32");
    horCtx.fillStyle = sGrad;
    horCtx.beginPath();
    horCtx.arc(cx, ySunCenter, rSunPx, 0, 2 * Math.PI);
    horCtx.fill();
    horCtx.restore();

    // Contorno punteado de la parte oculta bajo el horizonte para entender el contacto de ambos limbos
    horCtx.save();
    horCtx.strokeStyle = "rgba(240, 192, 0, 0.28)";
    horCtx.setLineDash([3, 3]);
    horCtx.beginPath();
    horCtx.arc(cx, ySunCenter, rSunPx, 0, 2 * Math.PI);
    horCtx.stroke();
    horCtx.restore();

    // Suelo regolítico de Mercurio iluminado proporcionalmente a la fracción visible del disco
    var visFrac = Math.max(0.0, Math.min(1.0, st.elevUpperLimbDeg / st.solarDiamDeg));
    var gLit = Math.round(14 + 54 * Math.sqrt(visFrac));
    var gGrad = horCtx.createLinearGradient(0, yHor, 0, H);
    gGrad.addColorStop(0.0, "rgb(" + gLit + "," + Math.round(gLit * 0.94) + "," + Math.round(gLit * 0.86) + ")");
    gGrad.addColorStop(1.0, "#090b10");
    horCtx.fillStyle = gGrad;
    horCtx.fillRect(0, yHor, W, H - yHor);

    // Línea exacta del horizonte (elev = 0°)
    horCtx.strokeStyle = "#58a6ff";
    horCtx.lineWidth = 1.2;
    horCtx.beginPath();
    horCtx.moveTo(0, yHor); horCtx.lineTo(W, yHor);
    horCtx.stroke();

    // Marcas de limbo superior, centro y limbo inferior
    var narrowH = W < 460;
    function markLevel(elevDeg, col, label, shortLabel, side) {
      var y = yHor - elevDeg * pxPerDeg;
      if (y < (narrowH ? 62 : 20) || y > H - 6) return;
      var tickIn = rSunPx + 5;
      var tickOut = rSunPx + (narrowH ? 15 : 24);
      horCtx.strokeStyle = col;
      horCtx.lineWidth = 1;
      horCtx.beginPath();
      horCtx.moveTo(cx + side * tickIn, y);
      horCtx.lineTo(cx + side * tickOut, y);
      horCtx.stroke();
      horCtx.fillStyle = col;
      horCtx.font = (narrowH ? "9.6px" : "10.5px") + " ui-monospace, Menlo, monospace";
      var txt = (narrowH ? shortLabel : label) + " (" + (elevDeg >= 0 ? "+" : "") + elevDeg.toFixed(2).replace(".", ",") + "°)";
      if (side > 0) {
        horCtx.textAlign = "left";
        var xL = Math.min(W - horCtx.measureText(txt).width - 6, cx + tickOut + 4);
        horCtx.fillText(txt, xL, y + 3.5);
      } else {
        horCtx.textAlign = "right";
        var xR = Math.max(horCtx.measureText(txt).width + 6, cx - tickOut - 4);
        horCtx.fillText(txt, xR, y + 3.5);
      }
    }
    markLevel(st.elevUpperLimbDeg, "#ffd43b", "limbo sup.", "sup.", 1);
    markLevel(st.elevCenterDeg, "#4dabf7", "centro", "cen.", -1);
    markLevel(st.elevLowerLimbDeg, "#ff6b6b", "limbo inf.", "inf.", 1);
  }

  function drawOrbit(st) {
    var s = fit(orbCv, orbCtx);
    var W = s.w, H = s.h;
    orbCtx.fillStyle = "#05070b";
    orbCtx.fillRect(0, 0, W, H);

    var a = 0.387098, e = 0.205630;
    var scale = Math.min(W, H) * 0.88; // 1 au = scale px
    // Colocar el centro de la elipse en el centro del panel; foco solar desplazado +a*e a la derecha
    var cxE = W * 0.46, cyE = H * 0.53;
    var xFocus = cxE + a * e * scale;
    var yFocus = cyE;

    // Elipse completa
    orbCtx.strokeStyle = "#30363d";
    orbCtx.lineWidth = 1.4;
    orbCtx.beginPath();
    for (var deg = 0; deg <= 360; deg += 3) {
      var nr = deg * Math.PI / 180.0;
      var rr = Astro.orbitalDistanceAU(a, e, nr) * scale;
      var px = xFocus + rr * Math.cos(nr);
      var py = yFocus - rr * Math.sin(nr);
      if (deg === 0) orbCtx.moveTo(px, py); else orbCtx.lineTo(px, py);
    }
    orbCtx.stroke();

    // Arco retrógrado dinámico ±bands.nuStationaryDeg alrededor del perihelio
    var nuLim = bands.nuStationaryDeg;
    orbCtx.strokeStyle = "#ff6b6b";
    orbCtx.lineWidth = 3.2;
    orbCtx.beginPath();
    for (var sIdx = 0; sIdx <= 50; sIdx++) {
      var d2 = -nuLim + (2.0 * nuLim * sIdx) / 50.0;
      var nr2 = d2 * Math.PI / 180.0;
      var rr2 = Astro.orbitalDistanceAU(a, e, nr2) * scale;
      var px2 = xFocus + rr2 * Math.cos(nr2);
      var py2 = yFocus - rr2 * Math.sin(nr2);
      if (sIdx === 0) orbCtx.moveTo(px2, py2); else orbCtx.lineTo(px2, py2);
    }
    orbCtx.stroke();

    // Sol en el foco
    orbCtx.fillStyle = "#ffd43b";
    orbCtx.beginPath();
    orbCtx.arc(xFocus, yFocus, 7, 0, 2 * Math.PI);
    orbCtx.fill();

    // Mercurio en su posición actual + marcador del observador (longitud lonW)
    var rCurPx = st.rAU * scale;
    var mx = xFocus + rCurPx * Math.cos(st.nuRad);
    var my = yFocus - rCurPx * Math.sin(st.nuRad);

    orbCtx.strokeStyle = "rgba(240, 192, 0, 0.25)";
    orbCtx.lineWidth = 1;
    orbCtx.beginPath();
    orbCtx.moveTo(xFocus, yFocus); orbCtx.lineTo(mx, my);
    orbCtx.stroke();

    orbCtx.fillStyle = "#adb5bd";
    orbCtx.beginPath();
    orbCtx.arc(mx, my, 8.5, 0, 2 * Math.PI);
    orbCtx.fill();

    // Flecha de la vertical del observador en lonW: ángulo inercial = π + (3/2) n t - lonW
    var n = (2.0 * Math.PI) / 87.9691;
    var obsInertial = Math.PI + 1.5 * n * tDays - (lonW * Math.PI / 180.0);
    orbCtx.strokeStyle = "#4dabf7";
    orbCtx.lineWidth = 2;
    orbCtx.beginPath();
    orbCtx.moveTo(mx, my);
    orbCtx.lineTo(mx + 15 * Math.cos(obsInertial), my - 15 * Math.sin(obsInertial));
    orbCtx.stroke();

    orbCtx.fillStyle = "#9aa4b0";
    orbCtx.font = "10.5px ui-monospace, Menlo, monospace";
    orbCtx.textAlign = "right";
    orbCtx.fillText("perihelio 0,308 au →", W - 10, H - 10);
  }

  function drawCurves(st) {
    var s = fit(curCv, curCtx);
    var W = s.w, H = s.h;
    curCtx.fillStyle = "#06090f";
    curCtx.fillRect(0, 0, W, H);

    var padL = W < 440 ? 38 : 48, padR = 14, padT = W < 560 ? 50 : 28, padB = 24;
    var tMin = -22.0, tMax = 22.0;
    var eMin = -3.2, eMax = 4.2;
    var X = function (t) { return padL + ((t - tMin) / (tMax - tMin)) * (W - padL - padR); };
    var Y = function (el) { return padT + ((eMax - el) / (eMax - eMin)) * (H - padT - padB); };

    // Banda sombreada retrógrada [-4.055, +4.055] d
    var xR0 = X(-bands.tStationaryDays), xR1 = X(bands.tStationaryDays);
    curCtx.fillStyle = "rgba(255, 107, 107, 0.09)";
    curCtx.fillRect(xR0, padT, xR1 - xR0, H - padT - padB);

    // Línea de horizonte elev = 0°
    var y0 = Y(0.0);
    curCtx.strokeStyle = "#58a6ff";
    curCtx.lineWidth = 1.1;
    curCtx.beginPath();
    curCtx.moveTo(padL, y0); curCtx.lineTo(W - padR, y0);
    curCtx.stroke();
    curCtx.fillStyle = "#58a6ff";
    curCtx.font = "10px ui-monospace, Menlo, monospace";
    curCtx.textAlign = "right";
    curCtx.fillText("0°", padL - 5, y0 + 3);

    // Eje de tiempo
    (W < 440 ? [-20, -10, 0, 10, 20] : [-20, -10, -4, 0, 4, 10, 20]).forEach(function (tv) {
      var xt = X(tv);
      curCtx.strokeStyle = "#161b22";
      curCtx.beginPath();
      curCtx.moveTo(xt, padT); curCtx.lineTo(xt, H - padB);
      curCtx.stroke();
      curCtx.fillStyle = "#7f8896";
      curCtx.textAlign = "center";
      curCtx.fillText((tv > 0 ? "+" : "") + tv + "d", xt, H - 7);
    });

    function plotCurve(getter, color) {
      curCtx.strokeStyle = color;
      curCtx.lineWidth = 1.7;
      curCtx.beginPath();
      var first = true;
      for (var t = tMin; t <= tMax; t += 0.2) {
        var mSt = Astro.mercuryStateAtDay(t, lonW);
        var px = X(t), py = Y(getter(mSt));
        if (first) { curCtx.moveTo(px, py); first = false; } else curCtx.lineTo(px, py);
      }
      curCtx.stroke();
    }

    plotCurve(function (m) { return m.elevUpperLimbDeg; }, "#ffd43b");
    plotCurve(function (m) { return m.elevCenterDeg; }, "#4dabf7");
    plotCurve(function (m) { return m.elevLowerLimbDeg; }, "#ff6b6b");

    // Cursor temporal actual
    var xNow = X(tDays);
    curCtx.strokeStyle = "#ffffff";
    curCtx.lineWidth = 1.2;
    curCtx.beginPath();
    curCtx.moveTo(xNow, padT); curCtx.lineTo(xNow, H - padB);
    curCtx.stroke();
  }

  function renderAll() {
    var st = Astro.mercuryStateAtDay(tDays, lonW);
    $("lblTime").textContent = (tDays >= 0 ? "+" : "") + tDays.toFixed(2).replace(".", ",") + " d";
    $("valLonW").textContent = lonW.toFixed(2).replace(".", ",") + "° O";
    $("lblLonBanner").textContent = "λ = " + lonW.toFixed(2).replace(".", ",") + "° O";
    $("retroBadge").hidden = !st.isRetrograde;

    $("kvMercR").textContent = st.rAU.toFixed(4).replace(".", ",") + " au";
    $("kvMercNu").textContent = (st.nuDeg >= 0 ? "+" : "") + st.nuDeg.toFixed(1).replace(".", ",") + "°";
    $("kvNuDot").textContent = st.nuDotDegPerDay.toFixed(4).replace(".", ",") + " °/d" + (st.isRetrograde ? " (> ω_rot)" : "");
    $("kvLimbs").textContent =
      (st.elevUpperLimbDeg >= 0 ? "+" : "") + st.elevUpperLimbDeg.toFixed(2).replace(".", ",") + "° / " +
      (st.elevLowerLimbDeg >= 0 ? "+" : "") + st.elevLowerLimbDeg.toFixed(2).replace(".", ",") + "°";
    $("kvMercDiam").textContent = st.solarDiamDeg.toFixed(3).replace(".", ",") + "°";

    drawHorizon(st);
    drawOrbit(st);
    drawCurves(st);
  }

  function loop(nowMs) {
    if (!playing) return;
    var dt = lastMs ? Math.min(64, nowMs - lastMs) : 16;
    lastMs = nowMs;
    tDays += dt * 0.0024; // ~2,4 días mercurianos simulados por segundo real
    if (tDays > 22.0) {
      tDays = 22.0;
      playing = false;
      $("btnPlay").textContent = "▶ Animar paso por el perihelio";
    }
    $("slTime").value = tDays.toFixed(2);
    renderAll();
    if (playing) requestAnimationFrame(loop);
  }

  $("btnPlay").addEventListener("click", function () {
    if (reduceMotion) {
      // Con movimiento reducido activo, avanzar discretamente por los hitos estacionarios (−4,06 d → 0 d → +4,06 d → +10 d)
      var stops = [-4.06, 0.0, 4.06, 10.0, -9.5];
      var nextT = stops[0];
      for (var s = 0; s < stops.length; s++) {
        if (stops[s] > tDays + 0.25) { nextT = stops[s]; break; }
      }
      tDays = nextT;
      $("slTime").value = tDays.toFixed(2);
      renderAll();
      return;
    }
    if (!playing && tDays >= 21.8) tDays = -10.0;
    playing = !playing;
    lastMs = 0;
    $("btnPlay").textContent = playing ? "⏸ Pausar" : "▶ Animar paso por el perihelio";
    if (playing) requestAnimationFrame(loop);
  });

  window.addEventListener("keydown", function (e) {
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "BUTTON" || e.target.tagName === "TEXTAREA")) return;
    if (e.key === " ") {
      e.preventDefault();
      $("btnPlay").click();
    }
  });

  $("btnReset").addEventListener("click", function () {
    playing = false;
    $("btnPlay").textContent = "▶ Animar paso por el perihelio";
    tDays = -10.0;
    $("slTime").value = "-10";
    renderAll();
  });

  $("slTime").addEventListener("input", function (e) {
    tDays = parseFloat(e.target.value);
    renderAll();
  });

  $("slLonW").addEventListener("input", function (e) {
    lonW = parseFloat(e.target.value);
    Array.prototype.forEach.call(document.querySelectorAll(".lon-preset"), function (b) {
      b.classList.toggle("on", Math.abs(parseFloat(b.dataset.lon) - lonW) < 0.03);
    });
    renderAll();
  });

  Array.prototype.forEach.call(document.querySelectorAll(".lon-preset"), function (btn) {
    btn.addEventListener("click", function () {
      lonW = parseFloat(btn.dataset.lon);
      $("slLonW").value = lonW.toFixed(2);
      Array.prototype.forEach.call(document.querySelectorAll(".lon-preset"), function (b) { b.classList.remove("on"); });
      btn.classList.add("on");
      renderAll();
    });
  });

  window.addEventListener("resize", renderAll);
  renderAll();
})();
