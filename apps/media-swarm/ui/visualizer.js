// Real-time Web Audio visualizers inspired by Jeff Minter's Xbox 360 "Neon" light synthesizer
// and classic Windows Media Player (Alchemy & Battery). Uses AnalyserNode FFT + waveform data
// with offscreen zoom/rotation feedback buffers for authentic psychedelic light-synth trails.

export const VISUALIZER_MODES = [
  {id: 'neon', label: 'Neon Warp'},
  {id: 'kaleido', label: 'Llamasoft Kaleidoscope'},
  {id: 'alchemy', label: 'WMP Alchemy'},
  {id: 'battery', label: 'WMP Battery'},
  {id: 'off', label: 'Off'}
];

export function createVisualizer({canvas, video}) {
  const ctx = canvas.getContext('2d', {alpha: false});
  const feedback = document.createElement('canvas');
  const fctx = feedback.getContext('2d', {alpha: false});

  let audioCtx = null, analyser = null, freq = null, wave = null, sourceConnected = false;
  let raf = 0, active = false, mode = localStorage.getItem('ms-visualizer') || 'neon';
  if (!VISUALIZER_MODES.some(m => m.id === mode)) mode = 'neon';
  let sensitivity = Number(localStorage.getItem('ms-visualizer-sensitivity'));
  if (!Number.isFinite(sensitivity) || sensitivity < 0.2 || sensitivity > 2) sensitivity = 0.75;
  let glow = Number(localStorage.getItem('ms-visualizer-glow'));
  if (!Number.isFinite(glow) || glow < 0 || glow > 1) glow = 0.45;

  let t = 0, hue = 272, prevBass = 0, beat = 0;
  const particles = [];

  function ensureAudio() {
    if (sourceConnected) {
      if (audioCtx?.state === 'suspended') audioCtx.resume().catch(() => {});
      return true;
    }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      audioCtx = new AC();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.82;
      const src = audioCtx.createMediaElementSource(video);
      src.connect(analyser);
      analyser.connect(audioCtx.destination);
      freq = new Uint8Array(analyser.frequencyBinCount);
      wave = new Uint8Array(analyser.fftSize);
      sourceConnected = true;
      return true;
    } catch {
      return false;
    }
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(320, Math.floor((canvas.clientWidth || window.innerWidth) * dpr));
    const h = Math.max(200, Math.floor((canvas.clientHeight || window.innerHeight) * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w; canvas.height = h;
      feedback.width = w; feedback.height = h;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
    }
  }

  function sampleAudio() {
    if (analyser && !video.paused && audioCtx?.state === 'running') {
      analyser.getByteFrequencyData(freq);
      analyser.getByteTimeDomainData(wave);
    } else if (freq && wave) {
      freq.fill(0);
      wave.fill(128);
    }
    const len = freq ? freq.length : 1;
    let bass = 0, mid = 0, treble = 0;
    if (freq) {
      const bEnd = Math.max(1, Math.floor(len * 0.09));
      const mEnd = Math.max(bEnd + 1, Math.floor(len * 0.42));
      for (let i = 0; i < bEnd; i++) bass += freq[i];
      for (let i = bEnd; i < mEnd; i++) mid += freq[i];
      for (let i = mEnd; i < len; i++) treble += freq[i];
      bass /= bEnd * 255;
      mid /= (mEnd - bEnd) * 255;
      treble /= Math.max(1, len - mEnd) * 255;
    }
    // Soft-compress loud tracks and apply user sensitivity so peaks stay punchy without whiteout.
    const shape = v => Math.min(1, Math.pow(Math.max(0, v) * sensitivity, 1.15));
    bass = shape(bass);
    mid = shape(mid);
    treble = shape(treble);
    const jump = bass - prevBass;
    prevBass = prevBass * 0.76 + bass * 0.24;
    if (jump > 0.13 && bass > 0.28) beat = Math.min(1, beat + 0.55);
    beat *= 0.85;
    return {bass, mid, treble, beat};
  }

  function applyFeedback(w, h, {zoom = 1.018, rot = 0.008, fade = 0.16, trail = 0.86} = {}) {
    const gTrail = Math.min(0.94, Math.max(0.72, trail + (glow - 0.45) * 0.13));
    const gFade = Math.min(0.28, Math.max(0.05, fade - (glow - 0.45) * 0.14));
    fctx.clearRect(0, 0, w, h);
    fctx.drawImage(canvas, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(rot);
    ctx.scale(zoom, zoom);
    ctx.globalAlpha = gTrail;
    ctx.drawImage(feedback, -w / 2, -h / 2);
    ctx.restore();
    ctx.globalAlpha = 1;
    // Gentle dark veil keeps trails deeply saturated unless user turns Glow up.
    ctx.fillStyle = `rgba(5, 2, 14, ${gFade})`;
    ctx.fillRect(0, 0, w, h);
  }

  const blendMode = () => glow >= 0.75 ? 'lighter' : 'screen';
  const glowLight = base => Math.min(82, base + (glow - 0.45) * 22);
  const glowAlpha = base => Math.min(0.95, base * (0.78 + glow * 0.42));

  function drawNeonWarp(w, h, {bass, mid, treble, beat: b}) {
    const cx = w / 2, cy = h / 2, radius = Math.min(w, h) * 0.38;
    applyFeedback(w, h, {zoom: 1.014 + bass * 0.036 + b * 0.018, rot: 0.006 + (mid - 0.25) * 0.015, fade: 0.14, trail: 0.87});
    ctx.globalCompositeOperation = blendMode();

    // Spiraling Jeff Minter light-synth plasma ribbons
    const arms = 6;
    for (let arm = 0; arm < arms; arm++) {
      const baseAngle = (arm / arms) * Math.PI * 2 + t * 0.7;
      ctx.beginPath();
      const steps = 48;
      for (let i = 0; i < steps; i++) {
        const p = i / (steps - 1);
        const wSample = wave ? (wave[Math.floor(p * (wave.length - 1))] - 128) / 128 : 0;
        const fSample = freq ? Math.min(1, (freq[Math.floor(p * 80)] / 255) * sensitivity) : 0;
        const r = p * radius * (0.65 + bass * 0.65 + fSample * 0.3);
        const a = baseAngle + p * (2.6 + mid * 2.0) + Math.sin(t * 2.1 + p * 5) * 0.35 + wSample * 0.45 * sensitivity;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      const hArm = (hue + arm * 34 + mid * 85) % 360;
      ctx.strokeStyle = `hsla(${hArm}, 96%, ${glowLight(48 + treble * 14)}%, ${glowAlpha(0.28 + bass * 0.34)})`;
      ctx.lineWidth = 1.6 + bass * 3.6;
      ctx.stroke();
    }

    // Bass beat shockwave ring + orbiting spark clusters
    if (b > 0.28) {
      ctx.beginPath();
      ctx.arc(cx, cy, radius * (0.28 + (1 - b) * 0.72), 0, Math.PI * 2);
      ctx.strokeStyle = `hsla(${(hue + 65) % 360}, 100%, ${glowLight(60)}%, ${glowAlpha(b * 0.44)})`;
      ctx.lineWidth = 2 + b * 4;
      ctx.stroke();
    }
    const sparks = 14;
    for (let i = 0; i < sparks; i++) {
      const a = t * (1.2 + (i % 3) * 0.35) + (i / sparks) * Math.PI * 2;
      const f = freq ? Math.min(1, (freq[(i * 7) % 90] / 255) * sensitivity) : 0;
      const dist = radius * (0.25 + f * 0.8 + b * 0.16);
      const x = cx + Math.cos(a) * dist;
      const y = cy + Math.sin(a * 1.5) * dist * 0.78;
      ctx.fillStyle = `hsla(${(hue + i * 24) % 360}, 98%, ${glowLight(64)}%, ${glowAlpha(0.42 + f * 0.38)})`;
      ctx.beginPath();
      ctx.arc(x, y, 2 + f * 4.5 + b * 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function drawKaleido(w, h, {bass, mid, treble, beat: b}) {
    const cx = w / 2, cy = h / 2, radius = Math.min(w, h) * 0.4;
    applyFeedback(w, h, {zoom: 1.01 + bass * 0.028, rot: -0.009 - mid * 0.012, fade: 0.15, trail: 0.86});
    ctx.globalCompositeOperation = blendMode();
    const folds = 8;
    for (let k = 0; k < folds; k++) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((k / folds) * Math.PI * 2 + t * 0.35);
      if (k % 2) ctx.scale(1, -1);
      ctx.beginPath();
      const x1 = radius * (0.18 + bass * 0.32);
      const y1 = Math.sin(t * 2.4) * radius * (0.2 + mid * 0.32);
      const x2 = radius * (0.52 + mid * 0.4);
      const y2 = Math.cos(t * 1.9) * radius * (0.25 + treble * 0.4);
      const x3 = radius * (0.85 + b * 0.22);
      const y3 = Math.sin(t * 3.1) * radius * 0.28;
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(x1, y1, x2, y2, x3, y3);
      ctx.strokeStyle = `hsla(${(hue + k * 28) % 360}, 96%, ${glowLight(50 + treble * 14)}%, ${glowAlpha(0.3 + mid * 0.38)})`;
      ctx.lineWidth = 1.6 + bass * 3.6;
      ctx.stroke();

      // Glowing star node at tip
      ctx.fillStyle = `hsla(${(hue + 140 + k * 18) % 360}, 100%, ${glowLight(66)}%, ${glowAlpha(0.45 + b * 0.35)})`;
      ctx.beginPath();
      ctx.arc(x2, y2, 2.2 + bass * 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function drawAlchemy(w, h, {bass, mid, treble, beat: b}) {
    const cy = h / 2;
    applyFeedback(w, h, {zoom: 1.006 + bass * 0.013, rot: Math.sin(t * 0.3) * 0.004, fade: 0.13, trail: 0.88});
    ctx.globalCompositeOperation = blendMode();
    const ribbons = 5;
    for (let r = 0; r < ribbons; r++) {
      ctx.beginPath();
      const pts = 64;
      for (let i = 0; i <= pts; i++) {
        const p = i / pts;
        const x = p * w;
        const f = freq ? Math.min(1, (freq[Math.floor(p * 100)] / 255) * sensitivity) : 0;
        const wv = wave ? (wave[Math.floor(p * (wave.length - 1))] - 128) / 128 : 0;
        const amp = h * (0.14 + bass * 0.2 + f * 0.12);
        const y = cy + Math.sin(p * Math.PI * (2 + r * 0.65) + t * (1.1 + r * 0.25)) * amp + wv * h * 0.12 * sensitivity;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      const grad = ctx.createLinearGradient(0, 0, w, 0);
      const h0 = (hue + r * 42) % 360;
      grad.addColorStop(0, `hsla(${h0}, 95%, ${glowLight(52)}%, 0)`);
      grad.addColorStop(0.5, `hsla(${(h0 + 48) % 360}, 96%, ${glowLight(52 + treble * 14)}%, ${glowAlpha(0.28 + mid * 0.34 + b * 0.16)})`);
      grad.addColorStop(1, `hsla(${(h0 + 96) % 360}, 95%, ${glowLight(52)}%, 0)`);
      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.4 + bass * 4.8;
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function drawBattery(w, h, {bass, mid, treble, beat: b}) {
    const cx = w / 2, cy = h / 2, baseR = Math.min(w, h) * 0.2;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = `rgba(4, 2, 12, ${Math.min(0.36, Math.max(0.1, 0.26 - (glow - 0.45) * 0.18))})`;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = blendMode();

    // Spawn burst particles on beat
    if (b > 0.35 && particles.length < 140) {
      for (let i = 0; i < 10; i++) {
        const a = Math.random() * Math.PI * 2;
        const spd = 2.5 + Math.random() * 5.5 + bass * 7;
        particles.push({x: cx, y: cy, vx: Math.cos(a) * spd, vy: Math.sin(a) * spd, life: 1, hue: (hue + Math.random() * 110) % 360, size: 2 + Math.random() * 3.2});
      }
    }
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx; p.y += p.vy; p.vx *= 0.985; p.vy *= 0.985; p.life -= 0.024;
      if (p.life <= 0) { particles.splice(i, 1); continue; }
      ctx.fillStyle = `hsla(${p.hue}, 98%, ${glowLight(62)}%, ${glowAlpha(p.life * 0.85)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * p.life, 0, Math.PI * 2);
      ctx.fill();
    }

    // Radial frequency bars
    const bars = 72;
    for (let i = 0; i < bars; i++) {
      const a = (i / bars) * Math.PI * 2 - Math.PI / 2 + t * 0.25;
      const f = freq ? Math.min(1, (freq[Math.floor((i / bars) * 140)] / 255) * sensitivity) : 0;
      const r0 = baseR * (0.9 + bass * 0.22);
      const r1 = r0 + f * Math.min(w, h) * 0.25 + b * 12;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.strokeStyle = `hsla(${(hue + (i / bars) * 180) % 360}, 96%, ${glowLight(50 + f * 18)}%, ${glowAlpha(0.42 + f * 0.45)})`;
      ctx.lineWidth = Math.max(2, (Math.PI * 2 * baseR) / bars * 0.52);
      ctx.stroke();
    }

    // Glowing oscilloscope inner ring
    if (wave) {
      ctx.beginPath();
      const pts = 128;
      for (let i = 0; i <= pts; i++) {
        const p = i / pts;
        const a = p * Math.PI * 2;
        const wv = (wave[Math.floor(p * (wave.length - 1))] - 128) / 128;
        const r = baseR * (0.72 + bass * 0.18 + wv * 0.3 * sensitivity);
        const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = `hsla(${(hue + 200) % 360}, 100%, ${glowLight(60 + treble * 14)}%, ${glowAlpha(0.8)})`;
      ctx.lineWidth = 2.2;
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function frame() {
    if (!active || mode === 'off') { raf = 0; return; }
    resize();
    const w = canvas.width, h = canvas.height;
    const stats = sampleAudio();
    t += 0.016 + stats.bass * 0.02;
    hue = (hue + 0.35 + stats.mid * 1.4 + stats.beat * 4) % 360;
    if (mode === 'neon') drawNeonWarp(w, h, stats);
    else if (mode === 'kaleido') drawKaleido(w, h, stats);
    else if (mode === 'alchemy') drawAlchemy(w, h, stats);
    else if (mode === 'battery') drawBattery(w, h, stats);
    raf = requestAnimationFrame(frame);
  }

  function start() {
    active = true;
    const show = mode !== 'off';
    canvas.hidden = !show;
    if (!show) return stopLoop();
    ensureAudio();
    resize();
    if (!raf) raf = requestAnimationFrame(frame);
  }

  function stopLoop() {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
  }

  function stop() {
    active = false;
    stopLoop();
    canvas.hidden = true;
    particles.length = 0;
  }

  function setMode(nextMode) {
    if (!VISUALIZER_MODES.some(m => m.id === nextMode)) return mode;
    mode = nextMode;
    localStorage.setItem('ms-visualizer', mode);
    if (active) {
      if (mode === 'off') { stopLoop(); canvas.hidden = true; }
      else {
        canvas.hidden = false;
        ensureAudio();
        resize();
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        if (!raf) raf = requestAnimationFrame(frame);
      }
    }
    return mode;
  }

  function cycle() {
    const idx = VISUALIZER_MODES.findIndex(m => m.id === mode);
    return setMode(VISUALIZER_MODES[(idx + 1) % VISUALIZER_MODES.length].id);
  }

  function setSensitivity(value) {
    const next = Math.max(0.2, Math.min(2, Number(value) || 0.75));
    sensitivity = Math.round(next * 20) / 20;
    localStorage.setItem('ms-visualizer-sensitivity', String(sensitivity));
    return sensitivity;
  }

  function setGlow(value) {
    const next = Math.max(0, Math.min(1, Number(value)));
    glow = Number.isFinite(next) ? Math.round(next * 20) / 20 : 0.45;
    localStorage.setItem('ms-visualizer-glow', String(glow));
    return glow;
  }

  const label = () => VISUALIZER_MODES.find(m => m.id === mode)?.label ?? 'Off';
  window.addEventListener('resize', () => { if (active && mode !== 'off') resize(); });

  return {start, stop, cycle, setMode, setSensitivity, setGlow, label, get mode() { return mode; }, get sensitivity() { return sensitivity; }, get glow() { return glow; }, get active() { return active && mode !== 'off'; }};
}
