// The player. Files Electron cannot play are converted while they stream; those have no fixed length, so skipping asks
// the engine for a new stream that begins at the chosen time, and `offset` is where the current one started.
// While a TV plays (tv.js), the same controls work as its remote, and closing the player leaves the TV playing.
import {moveLogo} from './logo.js';
import {createSubtitles} from './subtitles.js';
import {createTvPicker} from './tv.js';
import {createVisualizer} from './visualizer.js';
import {clock, plural, speed} from './words.js';
import {$, make, setText} from './dom.js';

const noteEvery = 10000;

/** A queue entry: {call: [method, ...args], name, kind, infoHash: the download it may be waiting for, cover, about: the add-on title it is}. */
export function createPlayer({request, notify, find, onSaveQueue = null}) {
  const video = $('video'), root = $('player');
  const visualizer = createVisualizer({canvas: $('visualizer'), video});
  const subtitles = createSubtitles({request, notify, video, toTv: () => now?.tv ? now.token : null});
  const picker = createTvPicker({request});
  let tv = null, remote = null; // the TV that is used, and what it said last
  let now = null, session = 0, seeking = false, noted = 0, idleTimer, focusBack, controlsShown = true, upNextDismissed = false, prebuffering = null;
  const setWindowControls = visible => { if (controlsShown === visible) return; controlsShown = visible; request('window-controls', visible).catch(() => {}); };
  const onTv = () => !!now?.tv, paused = () => onTv() ? remote?.state === 'paused' : video.paused;
  const length = () => (onTv() && remote?.duration) || now?.duration || (now?.direct && Number.isFinite(video.duration) ? video.duration : 0);
  const position = () => onTv() ? (remote?.position ?? now.start) + (remote?.state === 'playing' ? (performance.now() - remote.at) / 1000 : 0) : (now?.offset ?? 0) + (video.currentTime || 0);
  const following = () => now.queue.slice(now.at + 1).find(entry => entry.kind === now.queue[now.at].kind && !entry.extra) ?? null;
  const preceding = () => { for (let i = now.at - 1; i >= 0; i--) { const entry = now.queue[i]; if (entry.kind === now.queue[now.at].kind && !entry.extra) return entry; } return null; };

  /** Tells the engine how far this is, so it can be continued later. */
  function note() {
    if (now?.token && !now.tv && length()) {
      noted = Date.now();
      const pos = position(), dur = length();
      request('watched', now.token, pos, dur).catch(() => {});
      now.queue[now.at]?.onProgress?.(pos, dur);
    }
  }
  function release() { video.removeAttribute('src'); video.load(); }
  /** Without `start` it continues where it was left. */
  async function load(at, start, audioTrack) {
    const mine = ++session, old = now.token, {queue} = now, entry = queue[at], same = !!old && at === now.at;
    const chosenTrack = audioTrack !== undefined ? audioTrack : same ? now.audioTrack : undefined;
    upNextDismissed = false; prebuffering = null;
    $('up-next').hidden = true; $('source-picker').hidden = true;
    now = {...now, queue, at};
    $('player-title').textContent = entry.name;
    $('play-prev').hidden = !preceding(); $('play-next').hidden = !following();
    if (!entry.call && entry.resolve) {
      wait(`Finding ${entry.name}`);
      try {
        const resolved = await (entry._resolving ??= entry.resolve());
        if (mine !== session) return;
        Object.assign(entry, resolved);
      } catch (error) {
        delete entry._resolving;
        if (mine === session) { end(); throw error; }
        return;
      }
    }
    wait(tv ? `Getting it ready for ${tv.name}` : 'Getting it ready');
    let result;
    try { result = await request(...entry.call, {...(start !== undefined && {start}), ...(chosenTrack !== undefined && {audioTrack: chosenTrack}), ...(tv && {tv: tv.id})}); }
    catch (error) { if (mine === session) { end(); throw error; } return; }
    if (old) request('stop', old).catch(() => {});
    // Closed, or skipped again, while this one was being prepared.
    if (mine !== session) { request('stop', result.token).catch(() => {}); return; }
    const moved = same && (now.tv || result.tv);
    now = {queue, at, ...result, offset: result.direct ? 0 : result.start}; noted = Date.now();
    $('player-title').textContent = entry.name;
    const music = result.kind === 'audio';
    showTv(entry);
    $('player-music').hidden = !music; $('player-music').lastElementChild.textContent = entry.name;
    $('music-cover').hidden = !entry.cover; $('music-logo').hidden = !!entry.cover;
    if (entry.cover && $('music-cover').getAttribute('src') !== entry.cover) $('music-cover').src = entry.cover;
    $('viz-toggle').hidden = !music || !!result.tv;
    $('viz-toggle').title = `Visualizer: ${visualizer.label()} (V)`;
    $('viz-toggle').setAttribute('aria-label', `Visualizer: ${visualizer.label()}`);
    $('viz-sens').value = String(visualizer.sensitivity);
    $('viz-glow').value = String(visualizer.glow);
    if (music && !result.tv) { visualizer.start(); root.classList.toggle('viz-on', visualizer.active); $('viz-toggle').classList.toggle('active', visualizer.active); $('viz-sliders').hidden = !visualizer.active; }
    else { visualizer.stop(); root.classList.remove('viz-on'); $('viz-toggle').classList.remove('active'); $('viz-sliders').hidden = true; }
    // Skipping in a converted file starts a new stream of the same video; its subtitles only have to move along.
    if (!same) subtitles.look(music ? null : result.token, entry.about); else if (moved && !music) subtitles.again();
    subtitles.shift(now.offset);
    $('play-prev').hidden = !preceding(); $('play-next').hidden = !following(); $('start-over').hidden = !result.resumed;
    const alts = Array.isArray(entry.alternatives) && entry.alternatives.length > 1 ? entry.alternatives : [];
    $('switch-source').hidden = !alts.length;
    $('speed-box').hidden = !!result.tv;
    const tracks = !music && !result.tv && Array.isArray(result.audioTracks) && result.audioTracks.length > 1 ? result.audioTracks : [];
    $('audio-box').hidden = !tracks.length;
    if (tracks.length) {
      $('audio-tracks').replaceChildren(...tracks.map(t => Object.assign(document.createElement('option'), {value: String(t.index), textContent: t.label})));
      $('audio-tracks').value = String(result.audioTrack ?? 0);
    }
    if (result.note && !same) notify(result.note);
    if (result.tv) { release(); wait(null); if (remote?.token === result.token) heard(remote); else remote = null; update(); return; }
    video.src = result.url;
    video.playbackRate = Number($('playback-speed')?.value || 1) || 1;
    if (result.direct && result.start > 0) video.currentTime = result.start;
    video.play().catch(() => {});
    update();
  }
  /** `screen` is a TV or null for this window; without it the current one is kept. `background: true` keeps music in the mini-player. */
  async function open(queue, at, screen, {background = false} = {}) {
    if (now) end(true);
    if (screen !== undefined) tv = screen;
    now = {queue, at, token: null};
    focusBack = document.activeElement;
    const stayMini = background && !tv && queue[at]?.kind === 'audio';
    root.hidden = stayMini;
    setWindowControls(stayMini || !document.fullscreenElement);
    $('player-title').textContent = queue[at].name; $('player-music').hidden = true; $('start-over').hidden = true; $('tv-bar').hidden = true; $('mini-bar').hidden = !stayMini; root.classList.remove('on-tv'); $('player-tv').hidden = true;
    if (!stayMini) { awake(); $('toggle').focus(); }
    await load(at);
  }
  /** Appends tracks to the active Now Playing queue, or starts playing them in the background mini-player if idle. */
  async function enqueue(items) {
    const list = (Array.isArray(items) ? items : [items]).filter(Boolean);
    if (!list.length) return;
    if (!now || onTv()) {
      notify(`Playing ${plural(list.length, 'track')} in background.`);
      await open(list, 0, undefined, {background: true});
      return;
    }
    now.queue.push(...list);
    $('play-next').hidden = !following();
    update();
    if ($('queue-drawer').open) renderQueueDrawer();
    notify(`Added ${plural(list.length, 'track')} to Now Playing.`);
  }
  /** Inserts tracks immediately after the currently playing track, or starts playing in background if idle. */
  async function playNext(items) {
    const list = (Array.isArray(items) ? items : [items]).filter(Boolean);
    if (!list.length) return;
    if (!now || onTv()) {
      notify(`Playing ${plural(list.length, 'track')} in background.`);
      await open(list, 0, undefined, {background: true});
      return;
    }
    now.queue.splice(now.at + 1, 0, ...list);
    $('play-next').hidden = !following();
    update();
    if ($('queue-drawer').open) renderQueueDrawer();
    notify(`${plural(list.length, 'track')} will play next.`);
  }
  /** Leaves the full player. Music keeps playing in the background mini-player; a TV keeps playing with its remote bar. */
  function close() {
    if (onTv()) { root.hidden = true; setWindowControls(true); update(); focusBack?.focus?.(); return; }
    if (now?.kind === 'audio') {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      root.hidden = true;
      setWindowControls(true);
      visualizer.stop();
      root.classList.remove('viz-on', 'idle');
      $('mini-bar').hidden = false;
      update();
      focusBack?.focus?.();
      return;
    }
    return end();
  }
  function restoreFromMini() {
    if (!now) return;
    root.hidden = false;
    $('mini-bar').hidden = true;
    setWindowControls(!document.fullscreenElement);
    if (now.kind === 'audio' && !onTv()) {
      visualizer.start();
      root.classList.toggle('viz-on', visualizer.active);
      $('viz-toggle').classList.toggle('active', visualizer.active);
      $('viz-sliders').hidden = !visualizer.active;
    }
    update();
    awake();
    $('toggle').focus();
  }
  function end(keepTv = false) {
    const shown = !root.hidden;
    session++; note();
    if (!keepTv) tv = null;
    if (now?.token) request('stop', now.token).catch(() => {});
    now = null; visualizer.stop(); root.classList.remove('viz-on'); subtitles.clear(); release(); root.hidden = true; $('mini-bar').hidden = true; setWindowControls(true); $('player-wait').hidden = true; $('tv-bar').hidden = true; $('up-next').hidden = true; $('source-picker').hidden = true; $('player-stats').hidden = true; clearTimeout(idleTimer);
    if ($('queue-drawer').open) $('queue-drawer').close();
    if (document.fullscreenElement) document.exitFullscreen();
    // A TV that finishes while the user is elsewhere in the app must not move them.
    if (shown) focusBack?.focus?.();
  }
  // ---- On a TV ----
  const tell = (action, value) => request('tv-control', now.token, action, value).catch(error => notify(error.message));
  function showTv(entry) {
    const on = onTv();
    root.classList.toggle('on-tv', on); $('player-tv').hidden = !on; $('tv-stop').hidden = !on;
    $('to-tv').setAttribute('aria-label', on ? 'Change screen' : 'Play on TV');
    $('to-tv').title = on ? 'Change screen' : 'Play on TV';
    $('to-tv').classList.toggle('active', on);
    if (!on) { $('volume-box').hidden = false; $('volume').value = video.volume; return; }
    $('tv-title').textContent = entry.name; $('volume-box').hidden = true; // until the TV has said how loud it is
    $('tv-cover').hidden = !entry.cover; $('tv-logo').hidden = !!entry.cover;
    if (entry.cover && $('tv-cover').getAttribute('src') !== entry.cover) $('tv-cover').src = entry.cover;
  }
  const tvLine = () => ({playing: `Playing on ${tv?.name}`, paused: `Paused on ${tv?.name}`, waiting: `${tv?.name} is loading it`})[remote?.state] ?? `Getting it ready for ${tv?.name}`;
  /** What the engine says about the TV. It can come before the answer to the request that started it. */
  function heard(state) {
    if (state.state === 'off') { if (state.token === null && onTv()) { notify('The connection to the TV was lost. Start it again.'); end(); } return; }
    remote = {...state, at: performance.now()};
    if (!onTv() || state.token !== now.token) return;
    if (state.state === 'failed') { notify(state.message); return end(); }
    if (state.state === 'stopped') return end();
    if (state.state === 'ended') return following() ? next() : end();
    if (state.volume !== null && Date.now() - loudness.at > 2000) { $('volume-box').hidden = false; $('volume').value = state.volume; }
    update();
  }
  const loudness = {at: 0, timer: null};
  function setVolume(level) {
    if (!onTv()) { video.volume = level; return; }
    loudness.at = Date.now(); clearTimeout(loudness.timer); loudness.timer = setTimeout(() => { if (onTv()) tell('volume', level); }, 150);
  }
  /** Goes on where it is, on another screen. */
  async function chooseScreen() {
    const chosen = await picker.choose(tv);
    if (chosen === undefined || !now?.token || chosen?.id === tv?.id) return;
    const from = position();
    video.pause(); note(); tv = chosen;
    try { await load(now.at, from); } catch (error) { notify(error.message); }
  }

  function seekTo(seconds) {
    if (!now?.token) return;
    const target = Math.max(0, length() ? Math.min(seconds, length() - 1) : seconds);
    if (onTv()) { if (remote?.canSkip && length()) { remote = {...remote, position: target, at: performance.now()}; tell('seek', target); update(); } return; }
    if (now.direct) video.currentTime = target;
    else { video.pause(); load(now.at, target).catch(error => notify(error.message)); now.offset = target; }
    update();
  }
  function toggle() {
    if (onTv()) { if (!['playing', 'paused'].includes(remote?.state)) return; const pause = !paused(); remote = {...remote, position: position(), at: performance.now(), state: pause ? 'paused' : 'playing'}; tell(pause ? 'pause' : 'play'); update(); return; }
    if (video.paused) video.play().catch(() => {}); else video.pause();
  }
  function prev() { const entry = preceding(); if (entry) { note(); load(now.queue.indexOf(entry)).catch(error => notify(error.message)); } }
  function next() { const entry = following(); if (entry) { note(); load(now.queue.indexOf(entry)).catch(error => notify(error.message)); } }
  function waitText(text) { $('player-wait').lastElementChild.textContent = text; }
  function wait(text) { $('player-wait').hidden = !text; waitText(text ?? ''); if (text) moveLogo($('player-wait').firstElementChild, true); awake(); }
  function sleepNow() {
    clearTimeout(idleTimer);
    if (!onTv() && !video.paused && (now?.kind === 'video' || visualizer.active) && $('player-wait').hidden) {
      const active = document.activeElement;
      if (active instanceof HTMLButtonElement && root.contains(active)) active.blur();
      root.classList.add('idle'); subtitles.raise(false); setWindowControls(false);
    }
  }
  function awake() {
    root.classList.remove('idle'); subtitles.raise(true); clearTimeout(idleTimer);
    if (!root.hidden) setWindowControls(!document.fullscreenElement);
    idleTimer = setTimeout(sleepNow, document.fullscreenElement ? 1800 : 1200);
  }
  function syncMuteIcon() {
    const muted = video.muted || video.volume === 0;
    const waves = $('volume-mute')?.querySelector('.vol-waves'), x = $('volume-mute')?.querySelector('.vol-x');
    if (waves) waves.hidden = muted;
    if (x) x.hidden = !muted;
    $('volume-mute')?.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
  }
  function update() {
    if (!now) return;
    const total = length();
    if (!seeking) $('seek').value = total ? 1000 * position() / total : 0;
    $('seek').disabled = !total || (onTv() && !remote?.canSkip);
    $('seek').setAttribute('aria-valuetext', clock(position()));
    $('clock').textContent = clock(seeking && total ? $('seek').value / 1000 * total : position()) + (total ? ' / ' + clock(total) : '');
    const isPaused = paused();
    $('toggle').setAttribute('aria-label', isPaused ? 'Play' : 'Pause');
    $('toggle').title = isPaused ? 'Play (Space)' : 'Pause (Space)';
    const playIcon = $('toggle').querySelector('.icon-play'), pauseIcon = $('toggle').querySelector('.icon-pause');
    if (playIcon) playIcon.hidden = !isPaused;
    if (pauseIcon) pauseIcon.hidden = isPaused;
    syncMuteIcon();
    if (onTv()) {
      const going = ['playing', 'paused'].includes(remote?.state);
      setText($('tv-line'), tvLine()); $('toggle').disabled = $('tv-bar-toggle').disabled = !going; moveLogo($('tv-logo'), remote?.state !== 'paused');
      $('tv-bar').hidden = !root.hidden; setText($('tv-bar-open').firstElementChild, now.queue[now.at].name); setText($('tv-bar-open').lastElementChild, tvLine());
      setText($('tv-bar-clock'), $('clock').textContent); setText($('tv-bar-toggle'), isPaused ? 'Play' : 'Pause'); moveLogo($('tv-bar-logo'), remote?.state !== 'paused');
      return;
    }
    $('toggle').disabled = false; $('tv-bar').hidden = true;
    const isAudioBg = now.kind === 'audio' && root.hidden;
    $('mini-bar').hidden = !isAudioBg;
    $('player-queue').hidden = now.queue.length <= 1 && now.kind !== 'audio';
    const qCount = now.queue.length;
    $('player-queue').title = `Now Playing Queue (${qCount})`;
    $('player-queue').setAttribute('aria-label', `Now Playing Queue, ${plural(qCount, 'track')}`);
    $('player-queue-count').hidden = qCount <= 1;
    setText($('player-queue-count'), qCount > 99 ? '99+' : String(qCount));
    if (isAudioBg) {
      const cur = now.queue[now.at];
      setText($('mini-title'), cur?.name ?? '');
      setText($('mini-sub'), [cur?.artist, isPaused ? 'Paused' : 'Playing in background'].filter(Boolean).join(' · '));
      const coverSrc = cur?.cover || (isPaused ? 'logo-still.svg' : 'logo-moving.svg');
      if ($('mini-cover').getAttribute('src') !== coverSrc) $('mini-cover').src = coverSrc;
      if (!seeking) $('mini-seek').value = total ? 1000 * position() / total : 0;
      $('mini-seek').disabled = !total;
      setText($('mini-clock'), $('clock').textContent);
      $('mini-volume').value = video.volume;
      $('mini-prev').disabled = !preceding();
      $('mini-next').disabled = !following();
      $('mini-queue').title = `Now Playing Queue (${qCount})`;
      $('mini-queue').setAttribute('aria-label', `Now Playing Queue, ${plural(qCount, 'track')}`);
      $('mini-queue-count').hidden = qCount <= 1;
      setText($('mini-queue-count'), qCount > 99 ? '99+' : String(qCount));
      const mPlay = $('mini-toggle').querySelector('.icon-play'), mPause = $('mini-toggle').querySelector('.icon-pause');
      if (mPlay) mPlay.hidden = !isPaused;
      if (mPause) mPause.hidden = isPaused;
    }
    moveLogo($('music-logo'), now.kind === 'audio' && !video.paused);
    const item = find(now.queue[now.at].infoHash);
    if (!$('player-wait').hidden && now.token) waitText(item?.downloadSpeed > 1000 ? `Waiting for this part, arriving at ${speed(item.downloadSpeed)}` : 'Waiting for this part to arrive');
    const showStats = item && item.state === 'downloading' && (item.downloadSpeed > 0 || item.peers > 0);
    $('player-stats').hidden = !showStats;
    if (showStats) setText($('player-stats'), [item.downloadSpeed > 1000 ? speed(item.downloadSpeed) : null, item.peers ? plural(item.peers, 'peer') : null].filter(Boolean).join(' · '));
    // Pre-buffer next episode ~45s before the end and show the Up Next card ~15s before the end.
    const nextEntry = following(), rem = total > 60 ? total - position() : Infinity;
    if (nextEntry && !nextEntry.call && nextEntry.resolve && rem <= 45 && prebuffering !== nextEntry) {
      prebuffering = nextEntry;
      (nextEntry._resolving ??= nextEntry.resolve()).then(res => Object.assign(nextEntry, res)).catch(() => { delete nextEntry._resolving; });
    }
    const showUpNext = !!nextEntry && !upNextDismissed && rem <= 15 && rem > 0.5 && now.kind === 'video' && !video.paused;
    $('up-next').hidden = !showUpNext;
    if (showUpNext) setText($('up-next-title'), nextEntry.name);
  }
  const fullscreen = () => document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen();

  for (const name of ['timeupdate', 'play', 'pause', 'durationchange', 'seeked']) video.addEventListener(name, update);
  video.addEventListener('timeupdate', () => { if (Date.now() - noted > noteEvery) note(); });
  video.addEventListener('pause', note);
  video.addEventListener('waiting', () => { wait('Waiting for this part to arrive'); update(); });
  for (const name of ['playing', 'canplay']) video.addEventListener(name, () => wait(null));
  video.addEventListener('ended', () => { if (now && (now.kind === 'audio' || length() - position() < 5)) { if (following()) next(); else note(); } });
  video.addEventListener('error', () => { if (now?.token && video.getAttribute('src')) { notify('This file could not be played. It may be damaged or in a format Media Swarm does not know.'); close(); } });
  video.addEventListener('click', toggle); video.addEventListener('dblclick', fullscreen);
  $('seek').addEventListener('input', () => { seeking = true; update(); });
  $('seek').addEventListener('change', () => { seeking = false; seekTo($('seek').value / 1000 * length()); });
  $('volume').addEventListener('input', () => setVolume(Number($('volume').value)));
  $('audio-tracks').addEventListener('change', () => {
    if (!now?.token) return;
    const from = position(), track = Number($('audio-tracks').value);
    video.pause(); note();
    load(now.at, from, track).catch(error => notify(error.message));
  });
  $('playback-speed').addEventListener('change', () => { video.playbackRate = Number($('playback-speed').value) || 1; });
  $('up-next-play').onclick = () => { $('up-next').hidden = true; next(); };
  $('up-next-dismiss').onclick = () => { upNextDismissed = true; $('up-next').hidden = true; };
  $('source-picker-close').onclick = () => { $('source-picker').hidden = true; };
  $('switch-source').onclick = () => {
    const entry = now?.queue?.[now.at], alts = entry?.alternatives ?? [];
    if (!alts.length) return;
    const open = $('source-picker').hidden;
    $('source-picker').hidden = !open;
    if (!open) return;
    $('source-picker-list').replaceChildren(...alts.map(alt => {
      const btn = make('button', {type: 'button', className: 'source-pick-btn' + (alt.id === entry.sourceId ? ' active' : '')},
        make('strong', {textContent: alt.label}),
        make('span', {className: 'muted', textContent: alt.sublabel})
      );
      btn.onclick = async () => {
        $('source-picker').hidden = true;
        if (alt.id === entry.sourceId) return;
        const from = position();
        video.pause(); note();
        wait(`Switching to ${alt.label}`);
        try {
          const resolved = await alt.resolve();
          Object.assign(entry, resolved, {sourceId: alt.id});
          await load(now.at, from);
        } catch (error) { wait(null); notify(error.message); }
      };
      return make('li', {}, btn);
    }));
  };
  video.addEventListener('wheel', event => {
    if (onTv()) return;
    event.preventDefault();
    const nextVol = Math.max(0, Math.min(1, Math.round((video.volume + (event.deltaY < 0 ? 0.05 : -0.05)) * 20) / 20));
    setVolume(nextVol); $('volume').value = nextVol;
  }, {passive: false});
  function reorderQueue(from, dest) {
    if (!now || from === dest || from < 0 || dest < 0 || from >= now.queue.length || dest >= now.queue.length) return;
    const [moved] = now.queue.splice(from, 1);
    now.queue.splice(dest, 0, moved);
    if (now.at === from) now.at = dest;
    else if (from < now.at && dest >= now.at) now.at--;
    else if (from > now.at && dest <= now.at) now.at++;
    $('play-prev').hidden = !preceding();
    $('play-next').hidden = !following();
    update();
    renderQueueDrawer();
  }
  function renderQueueDrawer() {
    if (!now) { $('queue-drawer').close(); return; }
    setText($('queue-drawer-sub'), `${plural(now.queue.length, 'track')} · Drag to reorder`);
    $('queue-save-playlist').hidden = !onSaveQueue || !now.queue.length;
    let dragFrom = -1;
    const list = $('queue-drawer-list');
    const clearDrops = () => list.querySelectorAll('.drag-over-top, .drag-over-bottom').forEach(el => el.classList.remove('drag-over-top', 'drag-over-bottom'));
    list.replaceChildren(...now.queue.map((entry, idx) => {
      const grip = make('span', {className: 'drag-handle', textContent: '⋮⋮', title: 'Drag to reorder'});
      grip.setAttribute('aria-hidden', 'true');
      const play = make('button', {type: 'button', className: 'playlist-track-play' + (idx === now.at ? ' current' : '')},
        make('span', {className: 'file-number', textContent: idx === now.at ? '▶' : String(idx + 1)}),
        make('span', {className: 'file-name', textContent: entry.name})
      );
      play.onclick = () => { if (idx !== now.at) { note(); load(idx).catch(error => notify(error.message)); } $('queue-drawer').close(); };
      const rm = make('button', {type: 'button', className: 'quiet', textContent: '✕', title: 'Remove from queue', disabled: idx === now.at});
      rm.onclick = () => {
        if (idx === now.at) return;
        now.queue.splice(idx, 1);
        if (idx < now.at) now.at--;
        $('play-prev').hidden = !preceding(); $('play-next').hidden = !following();
        update(); renderQueueDrawer();
      };
      const li = make('li', {className: 'queue-row', draggable: true}, grip, play, rm);
      li.addEventListener('dragstart', event => {
        dragFrom = idx;
        li.classList.add('dragging');
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(idx));
      });
      li.addEventListener('dragend', () => {
        dragFrom = -1;
        li.classList.remove('dragging');
        clearDrops();
      });
      li.addEventListener('dragover', event => {
        if (dragFrom < 0 || dragFrom === idx) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        clearDrops();
        const rect = li.getBoundingClientRect();
        li.classList.add(event.clientY > rect.top + rect.height / 2 ? 'drag-over-bottom' : 'drag-over-top');
      });
      li.addEventListener('drop', event => {
        event.preventDefault();
        if (dragFrom < 0) return;
        const rect = li.getBoundingClientRect();
        const after = event.clientY > rect.top + rect.height / 2;
        const dropIndex = after ? idx + 1 : idx;
        const dest = Math.max(0, Math.min(now.queue.length - 1, dragFrom < dropIndex ? dropIndex - 1 : dropIndex));
        const from = dragFrom;
        dragFrom = -1;
        clearDrops();
        reorderQueue(from, dest);
      });
      return li;
    }));
  }
  const openQueue = () => { if (!now) return; renderQueueDrawer(); $('queue-drawer').showModal(); };
  $('player-queue').onclick = $('mini-queue').onclick = openQueue;
  $('queue-drawer-close').onclick = () => $('queue-drawer').close();
  $('queue-save-playlist').onclick = () => {
    if (!now?.queue?.length || !onSaveQueue) return;
    $('queue-drawer').close();
    onSaveQueue(now.queue.map(t => ({...t})), 'Now Playing Queue');
  };
  $('mini-open').onclick = restoreFromMini;
  $('mini-prev').onclick = prev;
  $('mini-toggle').onclick = toggle;
  $('mini-next').onclick = next;
  $('mini-stop').onclick = () => end();
  $('mini-seek').addEventListener('input', () => { seeking = true; update(); });
  $('mini-seek').addEventListener('change', () => { seeking = false; seekTo($('mini-seek').value / 1000 * length()); });
  $('mini-volume').addEventListener('input', () => { const v = Number($('mini-volume').value); setVolume(v); $('volume').value = v; syncMuteIcon(); });

  $('toggle').onclick = toggle; $('play-prev').onclick = prev; $('play-stop').onclick = () => end(); $('play-next').onclick = next; $('start-over').onclick = () => { $('start-over').hidden = true; seekTo(0); }; $('full').onclick = fullscreen; $('player-close').onclick = close;
  $('volume-mute').onclick = () => { if (onTv()) return; video.muted = !video.muted; syncMuteIcon(); };
  $('viz-toggle').onclick = () => {
    visualizer.cycle();
    $('viz-toggle').title = `Visualizer: ${visualizer.label()} (V)`;
    $('viz-toggle').setAttribute('aria-label', `Visualizer: ${visualizer.label()}`);
    $('viz-toggle').classList.toggle('active', visualizer.active);
    root.classList.toggle('viz-on', visualizer.active);
    $('viz-sliders').hidden = !visualizer.active;
    awake();
  };
  $('viz-sens').addEventListener('input', () => { visualizer.setSensitivity($('viz-sens').value); awake(); });
  $('viz-glow').addEventListener('input', () => { visualizer.setGlow($('viz-glow').value); awake(); });
  $('visualizer').addEventListener('click', toggle);
  $('visualizer').addEventListener('dblclick', fullscreen);
  $('to-tv').onclick = chooseScreen; $('tv-stop').onclick = $('tv-bar-stop').onclick = () => end(); $('tv-bar-toggle').onclick = toggle;
  $('tv-bar-open').onclick = () => { root.hidden = false; update(); $('toggle').focus(); };
  // A TV reports once a second; the clock moves on in between.
  setInterval(() => { if (onTv() && remote?.state === 'playing') update(); }, 500);
  const onMove = event => {
    if (root.hidden) return;
    const overBar = event.clientY <= 64 || (event.target instanceof Element && event.target.closest('.player-top, .player-bottom, .source-picker, .up-next'));
    root.classList.remove('idle'); subtitles.raise(true); clearTimeout(idleTimer);
    setWindowControls(!document.fullscreenElement);
    if (!overBar) idleTimer = setTimeout(sleepNow, document.fullscreenElement ? 1800 : 1200);
  };
  for (const target of [window, document, root]) {
    target.addEventListener('mousemove', onMove, {capture: true});
    target.addEventListener('pointermove', onMove, {capture: true});
  }
  root.addEventListener('pointerdown', onMove, {capture: true});
  document.documentElement.addEventListener('mouseleave', event => {
    if (root.hidden || document.fullscreenElement) return;
    if (event.clientY > 0 && event.clientY <= 64) {
      clearTimeout(idleTimer);
      root.classList.remove('idle');
      setWindowControls(true);
      return;
    }
    sleepNow();
  });
  root.addEventListener('focusin', awake);
  document.addEventListener('fullscreenchange', () => {
    const isFull = !!document.fullscreenElement;
    $('full').setAttribute('aria-label', isFull ? 'Exit full screen' : 'Full screen');
    $('full').title = isFull ? 'Exit full screen (F)' : 'Full screen (F)';
    const enter = $('full').querySelector('.icon-full-enter'), exit = $('full').querySelector('.icon-full-exit');
    if (enter) enter.hidden = isFull;
    if (exit) exit.hidden = !isFull;
    if (isFull) setWindowControls(false);
    awake();
  });
  addEventListener('keydown', event => {
    if (root.hidden || document.querySelector('dialog[open]') || event.ctrlKey || event.altKey || event.metaKey) return;
    awake();
    const slider = event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement, button = event.target instanceof HTMLButtonElement;
    const cycleAudio = () => {
      const sel = $('audio-tracks');
      if ($('audio-box').hidden || sel.options.length <= 1) return;
      sel.selectedIndex = (sel.selectedIndex + 1) % sel.options.length;
      sel.dispatchEvent(new Event('change'));
    };
    const actions = {
      Escape: () => { if (!$('source-picker').hidden) $('source-picker').hidden = true; else if (!document.fullscreenElement) close(); },
      f: () => { if (!onTv()) fullscreen(); },
      m: () => { if (!onTv()) { video.muted = !video.muted; syncMuteIcon(); } },
      v: () => { if (now?.kind === 'audio' && !onTv()) $('viz-toggle').click(); },
      c: () => subtitles.cycle(),
      a: cycleAudio,
      n: () => { if (following()) next(); },
      p: () => { if (preceding()) prev(); },
      '[': () => subtitles.adjustSync(-0.5),
      ']': () => subtitles.adjustSync(0.5)
    };
    if (!slider) Object.assign(actions, {ArrowLeft: () => seekTo(position() - 10), ArrowRight: () => seekTo(position() + 10), j: () => seekTo(position() - 10), l: () => seekTo(position() + 10)});
    if (!button && !(event.target instanceof HTMLSelectElement)) actions[' '] = toggle;
    const action = actions[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (action) { event.preventDefault(); action(); }
  });
  /** For Nebula's assistant: what is playing, and the same remote in words. */
  const describe = () => !now?.token ? null : {title: now.queue[now.at].name, state: onTv() ? remote?.state ?? 'preparing' : paused() ? 'paused' : 'playing', position: Math.round(position()), length: Math.round(length()), screen: onTv() ? tv.name : 'This PC', previous: preceding()?.name ?? null, next: following()?.name ?? null};
  function control(action, value) {
    if (!now?.token) throw Error('Nothing is playing.');
    if (action === 'stop') { end(); return null; }
    if (onTv() && !['playing', 'paused'].includes(remote?.state)) throw Error(`${tv.name} is still loading it. Try again in a moment.`);
    if (action === 'previous' || action === 'prev') { const entry = preceding(); if (!entry) throw Error('There is nothing before this.'); prev(); return {title: entry.name, state: 'preparing'}; }
    if (action === 'next') { const entry = following(); if (!entry) throw Error('There is nothing after this.'); next(); return {title: entry.name, state: 'preparing'}; }
    if (action === 'skip_to') { if (!length() || (onTv() && !remote.canSkip)) throw Error('This cannot be skipped.'); seekTo(value); }
    if (action === 'volume') { setVolume(value / 100); $('volume').value = value / 100; }
    if (action === 'pause' ? !paused() : action === 'play' && paused()) toggle();
    return describe();
  }
  /** Makes room for another page: a TV or background music plays on, and video stops. */
  const away = () => { if (now && !root.hidden) close(); };
  return {open, enqueue, playNext, close: end, update, heard, describe, control, away};
}
