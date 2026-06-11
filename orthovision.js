(() => {
  "use strict";

  const video = document.getElementById("video");
  const canvas = document.getElementById("view");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  const hudLines = document.getElementById("hud-lines");
  const startBtn = document.getElementById("startBtn");
  const modeBtn = document.getElementById("modeBtn");
  const resetBtn = document.getElementById("resetBtn");
  const cameraBtn = document.getElementById("cameraBtn");
  const audioBtn = document.getElementById("audioBtn");

  const W = 640;
  const H = 480;
  const N = W * H;

  const ZONE_COLS = 64;
  const ZONE_ROWS = 48;
  const ZONE_COUNT = ZONE_COLS * ZONE_ROWS;

  const MODES = [
    "IMAGE",
    "IMAGE+TRACE",
    "TRACE SEULE",
    "ZONES DELTA",
    "MEMBRANE FINE",
    "SPECTRE DELTA",
    "MULTI ECHELLE",
    "AUDIOPULSE"
  ];

  let modeIndex = 0;
  let facingMode = "environment";
  let stream = null;
  let running = false;
  let frameId = 0;

  let prevLuma = new Uint8Array(N);
  let currLuma = new Uint8Array(N);
  let diffPixels = new Uint8Array(N);
  let temporalFast = new Float32Array(N);
  let temporalSlow = new Float32Array(N);
  let zonesDelta = new Float32Array(ZONE_COUNT);

  let first = true;
  let hist = [];
  const HIST_LEN = 32;
  const INIT_FRAMES = 32;

  let lastFpsTime = performance.now();
  let fpsFrames = 0;
  let fps = 0;

  // AudioPulseΔ : micro comme couche sonore, sans émission de son.
  let audioCtx = null;
  let analyser = null;
  let audioData = null;
  let audioEnabled = false;
  let audioLevel = 0;
  let audioLow = 0;
  let audioMid = 0;
  let audioHigh = 0;

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function rankFromVariation(v) {
    if (v < 1) return "O";
    if (v < 3) return "U";
    if (v < 6) return "B";
    if (v < 10) return "T";
    if (v < 16) return "Q";
    if (v < 24) return "P";
    if (v < 36) return "S";
    return "H";
  }

  function stateDelta(frame, instant, mean, stability) {
    if (frame < INIT_FRAMES) return "InitialisationΔ";
    if (instant >= 36) return "RuptureΔ";
    if (mean < 2.5 && instant < 3.5 && stability < 1.5) return "CalmeΔ";
    if (instant > mean * 2.2 && instant > 8.0) return "ApparitionΔ";
    if (stability < 3.0 && mean >= 6.0 && mean < 24.0) return "TenueNouvelleΔ";
    if (mean < 5.0 && instant < mean + 1.5) return "RetourΔ";
    return "TransitionΔ";
  }

  function pushHist(v) {
    if (v >= 36) {
      hist = [Math.min(v, 24)];
      return;
    }
    hist.push(v);
    if (hist.length > HIST_LEN) hist.shift();
  }

  function meanHist() {
    if (!hist.length) return 0;
    let s = 0;
    for (const v of hist) s += v;
    return s / hist.length;
  }

  function stabilityHist(mean) {
    if (hist.length < 2) return 0;
    let s = 0;
    for (const v of hist) {
      const d = v - mean;
      s += d * d;
    }
    return Math.sqrt(s / hist.length);
  }

  function resetMemory() {
    first = true;
    frameId = 0;
    hist = [];
    temporalFast.fill(0);
    temporalSlow.fill(0);
  }

  function rgb(r, g, b) {
    return [r | 0, g | 0, b | 0, 255];
  }

  function lerp(a, b, t) {
    return a + (b - a) * clamp(t, 0, 1);
  }

  function lerpColor(c1, c2, t) {
    return rgb(
      lerp(c1[0], c2[0], t),
      lerp(c1[1], c2[1], t),
      lerp(c1[2], c2[2], t)
    );
  }

  function spectralColor(v) {
    if (v < 1) return rgb(0, 0, 0);
    if (v < 3) return lerpColor([0, 0, 20], [0, 40, 120], (v - 1) / 2);
    if (v < 6) return lerpColor([0, 40, 120], [0, 180, 255], (v - 3) / 3);
    if (v < 10) return lerpColor([0, 180, 255], [0, 255, 120], (v - 6) / 4);
    if (v < 16) return lerpColor([0, 255, 120], [255, 255, 0], (v - 10) / 6);
    if (v < 24) return lerpColor([255, 255, 0], [255, 140, 0], (v - 16) / 8);
    if (v < 36) return lerpColor([255, 140, 0], [255, 0, 0], (v - 24) / 12);
    return lerpColor([255, 0, 0], [255, 255, 255], (v - 36) / 24);
  }

  function smoothColor(v) {
    if (v < 2) return rgb(0, 0, 0);
    if (v < 6) {
      const k = (v - 2) / 4;
      return rgb(80 + 120 * k, 80 + 90 * k, 0);
    }
    if (v < 16) {
      const k = (v - 6) / 10;
      return rgb(200 + 55 * k, 170 - 100 * k, 0);
    }
    if (v < 36) {
      const k = (v - 16) / 20;
      return rgb(255, 70 - 70 * k, 0);
    }
    return rgb(255, 255, 255);
  }

  function zoneColor(v) {
    const r = rankFromVariation(v);
    switch (r) {
      case "O": return rgb(0, 0, 0);
      case "U": return rgb(16, 16, 16);
      case "B": return rgb(48, 48, 0);
      case "T": return rgb(112, 96, 0);
      case "Q": return rgb(176, 128, 0);
      case "P": return rgb(208, 64, 0);
      case "S": return rgb(255, 0, 0);
      case "H": return rgb(255, 255, 255);
      default: return rgb(0, 0, 0);
    }
  }

  function putPixel(out, p, c) {
    const i = p * 4;
    out[i] = c[0];
    out[i + 1] = c[1];
    out[i + 2] = c[2];
    out[i + 3] = 255;
  }

  function extractLuma(data) {
    for (let p = 0, i = 0; p < N; p++, i += 4) {
      currLuma[p] = ((data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8);
    }
  }

  function computeDiffAndInstant() {
    let total = 0;
    for (let i = 0; i < N; i++) {
      const d = Math.abs(currLuma[i] - prevLuma[i]);
      diffPixels[i] = d;
      total += d;
    }
    return total / N;
  }

  function updateTemporal() {
    let high = 0, mid = 0, low = 0;
    const fastAlpha = 0.30;
    const slowAlpha = 0.015;

    for (let i = 0; i < N; i++) {
      const c = currLuma[i];
      const p = prevLuma[i];
      const h = Math.abs(c - p);

      temporalFast[i] = temporalFast[i] * (1 - fastAlpha) + c * fastAlpha;
      temporalSlow[i] = temporalSlow[i] * (1 - slowAlpha) + c * slowAlpha;

      const m = Math.abs(c - temporalFast[i]);
      const l = Math.abs(temporalFast[i] - temporalSlow[i]);

      high += h;
      mid += m;
      low += l;
    }

    return [high / N, mid / N, low / N];
  }

  function initTemporal() {
    for (let i = 0; i < N; i++) {
      temporalFast[i] = currLuma[i];
      temporalSlow[i] = currLuma[i];
    }
  }

  function computeZones() {
    zonesDelta.fill(0);
    const counts = new Uint16Array(ZONE_COUNT);

    for (let y = 0; y < H; y++) {
      const zy = Math.floor(y * ZONE_ROWS / H);
      for (let x = 0; x < W; x++) {
        const zx = Math.floor(x * ZONE_COLS / W);
        const zi = zy * ZONE_COLS + zx;
        const p = y * W + x;
        zonesDelta[zi] += diffPixels[p];
        counts[zi]++;
      }
    }

    let bestI = 0, bestV = 0;
    for (let i = 0; i < ZONE_COUNT; i++) {
      zonesDelta[i] = counts[i] ? zonesDelta[i] / counts[i] : 0;
      if (zonesDelta[i] > bestV) {
        bestV = zonesDelta[i];
        bestI = i;
      }
    }
    return [bestI, bestV, rankFromVariation(bestV)];
  }

  function avgDiffAt(x, y, radius = 1) {
    let sum = 0, count = 0;
    for (let dy = -radius; dy <= radius; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= H) continue;
      for (let dx = -radius; dx <= radius; dx++) {
        const nx = x + dx;
        if (nx < 0 || nx >= W) continue;
        sum += diffPixels[ny * W + nx];
        count++;
      }
    }
    return count ? sum / count : 0;
  }

  function drawImageMode(img) {
    ctx.putImageData(img, 0, 0);
  }

  function drawImageTrace(img) {
    const out = img.data;
    for (let p = 0, i = 0; p < N; p++, i += 4) {
      const d = diffPixels[p];
      if (d > 24) {
        out[i] = 255; out[i + 1] = Math.floor(out[i + 1] / 4); out[i + 2] = Math.floor(out[i + 2] / 4);
      } else if (d > 10) {
        out[i] = 255; out[i + 1] = 190; out[i + 2] = Math.floor(out[i + 2] / 3);
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function drawTraceOnly(img) {
    const out = img.data;
    for (let p = 0; p < N; p++) {
      const d = diffPixels[p];
      let c = [0, 0, 0, 255];
      if (d > 24) c = [255, 0, 0, 255];
      else if (d > 10) c = [255, 190, 0, 255];
      putPixel(out, p, c);
    }
    ctx.putImageData(img, 0, 0);
  }

  function drawZones(img) {
    const out = img.data;
    out.fill(0);
    for (let zy = 0; zy < ZONE_ROWS; zy++) {
      for (let zx = 0; zx < ZONE_COLS; zx++) {
        const zi = zy * ZONE_COLS + zx;
        const c = zoneColor(zonesDelta[zi]);

        const x0 = Math.floor(zx * W / ZONE_COLS);
        const x1 = Math.floor((zx + 1) * W / ZONE_COLS);
        const y0 = Math.floor(zy * H / ZONE_ROWS);
        const y1 = Math.floor((zy + 1) * H / ZONE_ROWS);

        for (let y = y0 + 1; y < y1; y++) {
          for (let x = x0 + 1; x < x1; x++) {
            putPixel(out, y * W + x, c);
          }
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function drawMembraneFine(img, spectral = false) {
    const out = img.data;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const v = avgDiffAt(x, y, 1);
        const c = spectral ? spectralColor(v) : smoothColor(v);
        putPixel(out, y * W + x, c);
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function drawMultiEchelle(img) {
    const out = img.data;
    for (let p = 0; p < N; p++) {
      const c = currLuma[p];
      const pr = prevLuma[p];

      const high = Math.abs(c - pr);
      const mid = Math.abs(c - temporalFast[p]);
      const low = Math.abs(temporalFast[p] - temporalSlow[p]);

      let r = clamp(high / 28, 0, 1) * 255;
      let g = clamp(mid / 16, 0, 1) * 255;
      let b = clamp(low / 10, 0, 1) * 255;

      if (r < 12 && g < 12 && b < 12) r = g = b = 0;
      putPixel(out, p, [r, g, b, 255]);
    }
    ctx.putImageData(img, 0, 0);
  }

  function drawAudioPulse(img) {
    const out = img.data;
    out.fill(0);

    const centerX = W / 2;
    const centerY = H / 2;
    const base = 25 + audioLevel * 180;
    const ringCount = 8;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const dx = x - centerX;
        const dy = y - centerY;
        const d = Math.sqrt(dx * dx + dy * dy);

        let intensity = 0;
        for (let k = 0; k < ringCount; k++) {
          const ring = base + k * (22 + audioMid * 18);
          const dist = Math.abs(d - ring);
          intensity += Math.max(0, 1 - dist / (4 + audioHigh * 12));
        }

        const r = clamp(intensity * 80 + audioHigh * 180, 0, 255);
        const g = clamp(intensity * 160 + audioMid * 120, 0, 255);
        const b = clamp(intensity * 255 + audioLow * 120, 0, 255);

        putPixel(out, y * W + x, [r, g, b, 255]);
      }
    }

    ctx.putImageData(img, 0, 0);
  }

  function drawHud(info) {
    hudLines.innerHTML = [
      `Mode : ${MODES[modeIndex]}`,
      `Frame : ${frameId} | FPS : ${fps.toFixed(1)}`,
      `Instant : ${info.instant.toFixed(2)} RangΔ=${rankFromVariation(info.instant)}`,
      `Tenu : ${info.mean.toFixed(2)} RangTenuΔ=${rankFromVariation(info.mean)}`,
      `Stabilité : ${info.stability.toFixed(2)} | ${info.state}`,
      `Zone max : ${info.zoneI} ${info.zoneV.toFixed(2)} ${info.zoneRank}`,
      `Multi : H${info.multi[0].toFixed(2)} / M${info.multi[1].toFixed(2)} / L${info.multi[2].toFixed(2)}`,
      `AudioPulseΔ : ${audioEnabled ? "ON" : "OFF"} L${audioLevel.toFixed(2)}`
    ].join("<br>");
  }

  async function startCamera() {
    if (stream) {
      stream.getTracks().forEach(t => t.stop());
      stream = null;
    }

    const constraints = {
      audio: false,
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 }
      }
    };

    stream = await navigator.mediaDevices.getUserMedia(constraints);
    video.srcObject = stream;
    await video.play();

    resetMemory();

    if (!running) {
      running = true;
      requestAnimationFrame(loop);
    }
  }

  async function startAudio() {
    if (audioEnabled) {
      audioEnabled = false;
      audioBtn.textContent = "AudioPulseΔ OFF";
      if (audioCtx) {
        await audioCtx.close();
      }
      audioCtx = null;
      analyser = null;
      audioData = null;
      return;
    }

    const mic = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const source = audioCtx.createMediaStreamSource(mic);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.82;
    audioData = new Uint8Array(analyser.frequencyBinCount);
    source.connect(analyser);
    audioEnabled = true;
    audioBtn.textContent = "AudioPulseΔ ON";
  }

  function updateAudio() {
    if (!audioEnabled || !analyser || !audioData) {
      audioLevel = audioLow = audioMid = audioHigh = 0;
      return;
    }

    analyser.getByteFrequencyData(audioData);

    let total = 0, low = 0, mid = 0, high = 0;
    for (let i = 0; i < audioData.length; i++) {
      const v = audioData[i] / 255;
      total += v;
      if (i < audioData.length * 0.18) low += v;
      else if (i < audioData.length * 0.55) mid += v;
      else high += v;
    }

    audioLevel = total / audioData.length;
    audioLow = low / Math.max(1, Math.floor(audioData.length * 0.18));
    audioMid = mid / Math.max(1, Math.floor(audioData.length * 0.37));
    audioHigh = high / Math.max(1, Math.floor(audioData.length * 0.45));
  }

  function updateFps() {
    fpsFrames++;
    const now = performance.now();
    if (now - lastFpsTime >= 500) {
      fps = fpsFrames * 1000 / (now - lastFpsTime);
      fpsFrames = 0;
      lastFpsTime = now;
    }
  }

  function loop() {
    if (!running) return;

    if (video.readyState >= 2) {
      ctx.drawImage(video, 0, 0, W, H);
      const img = ctx.getImageData(0, 0, W, H);

      extractLuma(img.data);

      if (first) {
        prevLuma.set(currLuma);
        initTemporal();
        first = false;
      } else {
        const instant = computeDiffAndInstant();
        const multi = updateTemporal();
        const [zoneI, zoneV, zoneRank] = computeZones();

        pushHist(instant);
        const mean = meanHist();
        const stability = stabilityHist(mean);
        const state = stateDelta(frameId, instant, mean, stability);

        updateAudio();

        const mode = MODES[modeIndex];
        if (mode === "IMAGE") drawImageMode(img);
        else if (mode === "IMAGE+TRACE") drawImageTrace(img);
        else if (mode === "TRACE SEULE") drawTraceOnly(img);
        else if (mode === "ZONES DELTA") drawZones(img);
        else if (mode === "MEMBRANE FINE") drawMembraneFine(img, false);
        else if (mode === "SPECTRE DELTA") drawMembraneFine(img, true);
        else if (mode === "MULTI ECHELLE") drawMultiEchelle(img);
        else if (mode === "AUDIOPULSE") drawAudioPulse(img);

        drawHud({ instant, mean, stability, state, zoneI, zoneV, zoneRank, multi });
        prevLuma.set(currLuma);
        frameId++;
      }

      updateFps();
    }

    requestAnimationFrame(loop);
  }

  startBtn.addEventListener("click", async () => {
    try {
      await startCamera();
    } catch (err) {
      alert("Impossible d’ouvrir la caméra : " + err.message);
      console.error(err);
    }
  });

  modeBtn.addEventListener("click", () => {
    modeIndex = (modeIndex + 1) % MODES.length;
  });

  resetBtn.addEventListener("click", () => resetMemory());

  cameraBtn.addEventListener("click", async () => {
    facingMode = facingMode === "environment" ? "user" : "environment";
    try {
      await startCamera();
    } catch (err) {
      alert("Impossible de changer de caméra : " + err.message);
      console.error(err);
    }
  });

  audioBtn.addEventListener("click", async () => {
    try {
      await startAudio();
    } catch (err) {
      alert("Impossible d’ouvrir le micro : " + err.message);
      console.error(err);
    }
  });

  window.addEventListener("keydown", (e) => {
    if (e.code === "Space") {
      e.preventDefault();
      modeIndex = (modeIndex + 1) % MODES.length;
    }
    if (e.key.toLowerCase() === "r") resetMemory();
  });

  drawHud({
    instant: 0,
    mean: 0,
    stability: 0,
    state: "En attente caméra",
    zoneI: 0,
    zoneV: 0,
    zoneRank: "O",
    multi: [0, 0, 0]
  });
})();
