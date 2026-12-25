import {createVisualizer} from './visualizer.js';
import {
  MUSIC_GENRES, TORRENTIO_PROVIDERS, VIDEO_GENRES,
  fetchCinemetaCatalog, fetchCinemetaMeta, fetchDeezerAlbum, fetchJson, fetchMusicCatalog,
  fetchMusicStreams, fetchVideoStreams, formatBytes, refreshBestTrackers, searchCinemeta, searchMusicCatalog
} from './sources-mobile.js';

const $ = id => document.getElementById(id);
const bridge = window.AndroidSwarm || null;

// ---- Persisted state ----
const loadJson = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const saveJson = (key, val) => localStorage.setItem(key, JSON.stringify(val));

const config = loadJson('ms-mobile-config', {
  torrentio: {enabled: true, providers: [...TORRENTIO_PROVIDERS], sort: 'quality', minSeeders: 0},
  debrid: {service: '', key: ''},
  custom: [],
  addons: []
});
const settings = loadJson('ms-mobile-settings', {deleteAfterStream: true, saveTorrentFiles: true, downloadLimit: 0, uploadLimit: 0});
let watchlist = loadJson('ms-mobile-watchlist', []);
let recent = loadJson('ms-mobile-recent', []);
if (bridge?.applySettings) bridge.applySettings(JSON.stringify(settings));

let toastTimer;
function toast(msg) {
  $('toast').firstElementChild.textContent = msg;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4500);
}
$('toast-close').onclick = () => { $('toast').hidden = true; };

// ---- Navigation ----
let activeTab = 'discover';
function switchTab(tab) {
  activeTab = tab;
  for (const name of ['discover', 'library', 'downloads', 'sources']) $('tab-' + name).hidden = name !== tab;
  for (const btn of document.querySelectorAll('.bottom-nav button')) btn.classList.toggle('active', btn.dataset.tab === tab);
  if (tab === 'library') renderLibrary();
  if (tab === 'downloads') refreshDownloads();
  if (tab === 'sources') renderSources();
}
for (const btn of document.querySelectorAll('.bottom-nav button')) btn.onclick = () => switchTab(btn.dataset.tab);

// ---- Discover ----
let discKind = 'all', discSort = 'top', discGenre = '', discMusicSort = 'top', discMusicGenre = '', searchResults = null;
const discCache = {movies: [], shows: [], music: [], skipMovie: 0, skipTv: 0};

function renderDiscoverChips() {
  const kinds = [['all', 'All'], ['movie', 'Movies'], ['tv', 'TV'], ['music', 'Music']];
  $('discover-chips').replaceChildren(...kinds.map(([id, label]) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label;
    if (id === discKind) b.className = 'active';
    b.onclick = () => { discKind = id; syncDiscoverFilters(); renderDiscover(); };
    return b;
  }));
}

function syncDiscoverFilters() {
  const isMusic = discKind === 'music';
  $('discover-filters').hidden = !!searchResults;
  const sortEl = $('filter-sort'), genreEl = $('filter-genre');
  const featOpt = sortEl.querySelector('option[value="imdbRating"]');
  if (featOpt) featOpt.hidden = isMusic;
  sortEl.value = isMusic ? discMusicSort : discSort;
  const opts = isMusic ? MUSIC_GENRES : VIDEO_GENRES;
  if (genreEl.dataset.mode !== (isMusic ? 'music' : 'video')) {
    genreEl.dataset.mode = isMusic ? 'music' : 'video';
    genreEl.replaceChildren(...opts.map(([v, l]) => new Option(l, v)));
  }
  genreEl.value = isMusic ? discMusicGenre : discGenre;
}

function makeCard(item) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'card' + (item.type === 'music' ? ' square' : '');
  const art = document.createElement('div');
  art.className = 'card-art';
  if (item.poster) {
    const img = document.createElement('img');
    img.src = item.poster; img.loading = 'lazy'; img.alt = '';
    img.onerror = () => { art.innerHTML = `<div class="card-art-fallback">${(item.title || '?')[0].toUpperCase()}</div>`; };
    art.append(img);
  } else {
    art.innerHTML = `<div class="card-art-fallback">${(item.title || '?')[0].toUpperCase()}</div>`;
  }
  const name = document.createElement('span'); name.className = 'card-name'; name.textContent = item.title;
  const meta = document.createElement('span'); meta.className = 'card-meta';
  meta.textContent = [item.artist, item.year].filter(Boolean).join(' · ') || ' ';
  btn.append(art, name, meta);
  btn.onclick = () => openDetail(item);
  return btn;
}

function makeShelf(title, items, {sub = '', loadMore = null} = {}) {
  if (!items.length) return null;
  const sec = document.createElement('section'); sec.className = 'shelf';
  const h = document.createElement('h3'); h.className = 'shelf-title'; h.textContent = title;
  sec.append(h);
  if (sub) { const p = document.createElement('p'); p.className = 'shelf-sub'; p.textContent = sub; sec.append(p); }
  const grid = document.createElement('div'); grid.className = 'poster-grid';
  for (const it of items) grid.append(makeCard(it));
  sec.append(grid);
  if (loadMore) {
    const more = document.createElement('button'); more.type = 'button'; more.className = 'load-more-btn'; more.textContent = 'Load more';
    more.onclick = async () => { more.disabled = true; more.textContent = 'Loading...'; await loadMore(); };
    sec.append(more);
  }
  return sec;
}

function renderDiscover() {
  renderDiscoverChips();
  syncDiscoverFilters();
  const box = $('discover-content');
  box.replaceChildren();
  if (searchResults) {
    const sections = [
      ['Movies', 'movie', searchResults.movies],
      ['TV Shows', 'tv', searchResults.shows],
      ['Music Albums', 'music', searchResults.music]
    ].filter(([, t, list]) => list.length && (discKind === 'all' || discKind === t));
    $('discover-status').hidden = sections.length > 0;
    $('discover-status').textContent = `No results for "${searchResults.query}".`;
    for (const [title, , list] of sections) box.append(makeShelf(title, list));
    return;
  }

  const shelves = [];
  if (discKind === 'all' || discKind === 'movie') {
    shelves.push(makeShelf('Popular movies', discCache.movies, {
      loadMore: async () => {
        const more = await fetchCinemetaCatalog('movie', discSort, discGenre, discCache.movies.length).catch(() => []);
        discCache.movies.push(...more); renderDiscover();
      }
    }));
  }
  if (discKind === 'all' || discKind === 'tv') {
    shelves.push(makeShelf('Popular TV shows', discCache.shows, {
      loadMore: async () => {
        const more = await fetchCinemetaCatalog('tv', discSort, discGenre, discCache.shows.length).catch(() => []);
        discCache.shows.push(...more); renderDiscover();
      }
    }));
  }
  if (discKind === 'all' || discKind === 'music') {
    shelves.push(makeShelf('Popular albums', discCache.music, {sub: 'Tap any album for tracklist & FLAC / MP3 torrents'}));
  }
  const valid = shelves.filter(Boolean);
  $('discover-status').hidden = valid.length > 0;
  $('discover-status').textContent = 'Loading catalog...';
  for (const s of valid) box.append(s);
}

async function loadDiscoverFeeds() {
  $('discover-status').hidden = false; $('discover-status').textContent = 'Loading catalog...';
  const [movies, shows, music] = await Promise.all([
    fetchCinemetaCatalog('movie', discSort, discGenre, 0).catch(() => []),
    fetchCinemetaCatalog('tv', discSort, discGenre, 0).catch(() => []),
    fetchMusicCatalog(discMusicSort, discMusicGenre).catch(() => [])
  ]);
  discCache.movies = movies; discCache.shows = shows; discCache.music = music;
  renderDiscover();
}

$('filter-sort').onchange = async () => {
  if (discKind === 'music') {
    discMusicSort = $('filter-sort').value;
    discCache.music = await fetchMusicCatalog(discMusicSort, discMusicGenre).catch(() => []);
  } else {
    discSort = $('filter-sort').value;
    const [m, s] = await Promise.all([fetchCinemetaCatalog('movie', discSort, discGenre).catch(() => []), fetchCinemetaCatalog('tv', discSort, discGenre).catch(() => [])]);
    discCache.movies = m; discCache.shows = s;
  }
  renderDiscover();
};

$('filter-genre').onchange = async () => {
  if (discKind === 'music') {
    discMusicGenre = $('filter-genre').value;
    discCache.music = await fetchMusicCatalog(discMusicSort, discMusicGenre).catch(() => []);
  } else {
    discGenre = $('filter-genre').value;
    const [m, s] = await Promise.all([fetchCinemetaCatalog('movie', discSort, discGenre).catch(() => []), fetchCinemetaCatalog('tv', discSort, discGenre).catch(() => [])]);
    discCache.movies = m; discCache.shows = s;
  }
  renderDiscover();
};

$('search-form').onsubmit = async e => {
  e.preventDefault();
  const q = $('search-input').value.trim();
  if (!q) return;
  if (/^magnet:\?/i.test(q)) {
    $('search-input').value = '';
    startMagnetAction(q, 'Magnet download', 'other', false);
    switchTab('downloads');
    return;
  }
  $('search-clear').hidden = false;
  $('discover-status').hidden = false; $('discover-status').textContent = `Searching for "${q}"...`;
  const [vid, mus] = await Promise.all([searchCinemeta(q), searchMusicCatalog(q)]);
  searchResults = {query: q, movies: vid.movies, shows: vid.shows, music: mus};
  renderDiscover();
};
$('search-clear').onclick = () => { searchResults = null; $('search-input').value = ''; $('search-clear').hidden = true; renderDiscover(); };

// ---- Detail Sheet (Movies, TV Seasons/Episodes, Music Tracklist + Version-Tier Grid) ----
let currentDetail = null, selectedSeason = 1;

function updateWatchlistBtn() {
  if (!currentDetail) return;
  const saved = watchlist.some(w => w.id === currentDetail.id);
  $('detail-watchlist').textContent = saved ? '✓ Saved' : '+ List';
}
$('detail-watchlist').onclick = () => {
  if (!currentDetail) return;
  const exists = watchlist.some(w => w.id === currentDetail.id);
  watchlist = exists ? watchlist.filter(w => w.id !== currentDetail.id) : [currentDetail, ...watchlist.slice(0, 60)];
  saveJson('ms-mobile-watchlist', watchlist);
  updateWatchlistBtn();
  toast(exists ? 'Removed from Watchlist' : 'Added to Watchlist');
};

function renderVersionBrowser(container, versions, contextItem) {
  container.replaceChildren();
  if (!versions.length) {
    container.innerHTML = '<p class="status-line">No torrents found. Check Sources or add custom websites.</p>';
    return;
  }
  const byTier = new Map();
  for (const v of versions) {
    const t = v.quality || 'Other';
    if (!byTier.has(t)) byTier.set(t, []);
    byTier.get(t).push(v);
  }
  const showList = (tier, list, showBack) => {
    container.replaceChildren();
    if (showBack) {
      const back = document.createElement('button');
      back.type = 'button'; back.className = 'ghost-btn'; back.textContent = `← Back to versions (${tier})`;
      back.onclick = showTiles;
      container.append(back);
    }
    const ul = document.createElement('ul'); ul.className = 'version-list';
    for (const v of list) {
      const li = document.createElement('li'); li.className = 'ver-row';
      const facts = [v.seeders != null ? `${v.seeders} seeders` : null, formatBytes(v.size)].filter(Boolean).join(' · ');
      li.innerHTML = `<div class="ver-head"><span class="ver-badge">${v.quality}</span><span class="small">${facts}<span class="lang-pill">${v.lang || 'EN'}</span></span></div>
        <div class="ver-title">${v.title} — ${v.source}</div>`;
      const acts = document.createElement('div'); acts.className = 'ver-actions';
      const playBtn = document.createElement('button'); playBtn.type = 'button'; playBtn.className = 'primary-btn'; playBtn.textContent = 'Play';
      playBtn.onclick = () => launchVersion(v, contextItem, true);
      const dlBtn = document.createElement('button'); dlBtn.type = 'button'; dlBtn.className = 'ghost-btn'; dlBtn.textContent = 'Download';
      dlBtn.onclick = () => launchVersion(v, contextItem, false);
      acts.append(playBtn, dlBtn);
      li.append(acts);
      ul.append(li);
    }
    container.append(ul);
  };
  const showTiles = () => {
    container.replaceChildren();
    if (byTier.size === 1) {
      const [[t, list]] = [...byTier.entries()];
      showList(t, list, false);
      return;
    }
    const grid = document.createElement('div'); grid.className = 'tier-grid';
    for (const [tier, list] of byTier.entries()) {
      const bestS = Math.max(...list.map(x => x.seeders ?? 0));
      const tile = document.createElement('button'); tile.type = 'button'; tile.className = 'tier-tile';
      tile.innerHTML = `<strong>${tier}</strong><span>${list.length} ${list.length === 1 ? 'torrent' : 'torrents'}${bestS > 0 ? ` · up to ${bestS} seeders` : ''}</span>`;
      tile.onclick = () => showList(tier, list, true);
      grid.append(tile);
    }
    container.append(grid);
  };
  showTiles();
}

async function openDetail(item) {
  currentDetail = item;
  $('detail-sheet').hidden = false;
  $('detail-bar-title').textContent = item.title;
  $('detail-title').textContent = item.title;
  $('detail-sub').textContent = [item.artist, item.year].filter(Boolean).join(' · ');
  $('detail-overview').textContent = '';
  $('detail-art').className = 'detail-art' + (item.type === 'music' ? ' square' : '');
  $('detail-art').innerHTML = item.poster ? `<img src="${item.poster}" alt="">` : `<div class="card-art-fallback">${item.title[0]}</div>`;
  $('detail-play').hidden = $('detail-download').hidden = true;
  $('detail-seasons').hidden = true;
  $('detail-versions').replaceChildren();
  $('detail-tracks').replaceChildren();
  $('detail-status').hidden = false; $('detail-status').textContent = 'Loading metadata & torrents...';
  updateWatchlistBtn();

  if (item.type === 'music') {
    const [meta, streams] = await Promise.all([
      item.deezerId ? fetchDeezerAlbum(item.deezerId).catch(() => null) : null,
      fetchMusicStreams(item.artist, item.title, config)
    ]);
    if (currentDetail?.id !== item.id) return;
    $('detail-status').hidden = true;
    if (meta) {
      $('detail-sub').textContent = [item.artist, meta.year || item.year, meta.genres?.slice(0, 2).join(', ')].filter(Boolean).join(' · ');
      $('detail-overview').textContent = meta.overview || '';
      if (meta.tracks?.length) {
        const h = document.createElement('h3'); h.className = 'shelf-title'; h.style.marginTop = '16px'; h.textContent = 'Tracks';
        const ul = document.createElement('ul'); ul.className = 'track-list';
        meta.tracks.forEach((tr, idx) => {
          const li = document.createElement('li'); li.className = 'track-row';
          const mm = Math.floor((tr.seconds || 0) / 60), ss = String((tr.seconds || 0) % 60).padStart(2, '0');
          li.innerHTML = `<span>${idx + 1}. ${tr.title}</span><span class="muted">${tr.seconds ? `${mm}:${ss}` : ''}</span>`;
          ul.append(li);
        });
        $('detail-tracks').replaceChildren(h, ul);
      }
    }
    if (streams.length) {
      $('detail-play').hidden = $('detail-download').hidden = false;
      $('detail-play').onclick = () => launchVersion(streams[0], item, true);
      $('detail-download').onclick = () => launchVersion(streams[0], item, false);
    }
    renderVersionBrowser($('detail-versions'), streams, item);
    return;
  }

  const meta = item.imdb ? await fetchCinemetaMeta(item.type, item.imdb).catch(() => null) : null;
  if (currentDetail?.id !== item.id) return;
  if (meta) {
    $('detail-sub').textContent = [item.year, meta.runtime, meta.genres?.slice(0, 3).join(', ')].filter(Boolean).join(' · ');
    $('detail-overview').textContent = meta.overview;
  }

  if (item.type === 'tv' && meta?.episodes?.length) {
    $('detail-status').hidden = true;
    const seasons = [...new Set(meta.episodes.map(e => e.season))];
    selectedSeason = seasons[0];
    const renderSeason = sNum => {
      selectedSeason = sNum;
      $('detail-seasons').hidden = false;
      $('detail-seasons').replaceChildren(...seasons.map(n => {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = `Season ${n}`;
        if (n === selectedSeason) b.className = 'active';
        b.onclick = () => renderSeason(n);
        return b;
      }));
      const eps = meta.episodes.filter(e => e.season === selectedSeason);
      const ul = document.createElement('ul'); ul.className = 'ep-list';
      for (const ep of eps) {
        const li = document.createElement('li'); li.className = 'ep-row';
        const head = document.createElement('div'); head.className = 'ver-head';
        head.innerHTML = `<strong>E${ep.number} · ${ep.name}</strong>`;
        const findBtn = document.createElement('button'); findBtn.type = 'button'; findBtn.className = 'primary-btn'; findBtn.style.height = '32px'; findBtn.textContent = 'Find torrents';
        const box = document.createElement('div'); box.hidden = true;
        findBtn.onclick = async () => {
          if (!box.hidden) { box.hidden = true; findBtn.textContent = 'Find torrents'; return; }
          box.hidden = false; findBtn.textContent = 'Hide';
          if (!box.dataset.loaded) {
            box.innerHTML = '<p class="status-line">Searching torrents...</p>';
            const streams = await fetchVideoStreams({type: 'tv', imdb: item.imdb, season: ep.season, episode: ep.number, title: item.title, config});
            box.dataset.loaded = '1';
            renderVersionBrowser(box, streams, {...item, title: `${item.title} S${ep.season}E${ep.number} - ${ep.name}`});
          }
        };
        head.append(findBtn);
        li.append(head, box);
        ul.append(li);
      }
      $('detail-versions').replaceChildren(ul);
    };
    renderSeason(selectedSeason);
    return;
  }

  const streams = await fetchVideoStreams({type: 'movie', imdb: item.imdb, title: item.title, config});
  if (currentDetail?.id !== item.id) return;
  $('detail-status').hidden = true;
  if (streams.length) {
    $('detail-play').hidden = $('detail-download').hidden = false;
    $('detail-play').onclick = () => launchVersion(streams[0], item, true);
    $('detail-download').onclick = () => launchVersion(streams[0], item, false);
  }
  renderVersionBrowser($('detail-versions'), streams, item);
}
$('detail-back').onclick = () => { $('detail-sheet').hidden = true; currentDetail = null; };

// ---- Launching Torrents & Direct Streams ----
function recordRecent(item) {
  if (!item?.id) return;
  recent = [item, ...recent.filter(r => r.id !== item.id)].slice(0, 20);
  saveJson('ms-mobile-recent', recent);
}

async function launchVersion(ver, item, play) {
  recordRecent(item);
  if (ver.directUrl && play) {
    openPlayer([{name: item.title, kind: item.type === 'music' ? 'audio' : 'video', url: ver.directUrl, cover: item.poster || ''}], 0);
    return;
  }
  if (!ver.magnet) { toast('No magnet link available for this source.'); return; }
  const started = startMagnetAction(ver.magnet, item.title, item.type || 'other', play);
  if (!started) return;
  if (!play) {
    toast(`Downloading ${item.title}`);
    switchTab('downloads');
    $('detail-sheet').hidden = true;
    return;
  }
  // Stream mode: wait for libtorrent4j metadata & start playing as soon as first media file appears!
  openPlayerWaiting(started.infoHash, item.title, item.type === 'music' ? 'audio' : 'video', item.poster || '');
}

function startMagnetAction(magnet, title, type, temporary) {
  if (!bridge?.addMagnet) { toast('Torrent engine requires the Android APK.'); return null; }
  const res = JSON.parse(bridge.addMagnet(magnet, title, type, !!temporary));
  if (res.error) { toast(res.error); return null; }
  refreshDownloads();
  return res;
}

// ---- Library ----
let libKind = 'all';
function renderLibrary() {
  const kinds = [['all', 'All'], ['movie', 'Movies'], ['tv', 'TV'], ['music', 'Music']];
  $('library-chips').replaceChildren(...kinds.map(([id, label]) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
    if (id === libKind) b.className = 'active';
    b.onclick = () => { libKind = id; renderLibrary(); };
    return b;
  }));

  $('library-recent').hidden = !recent.length;
  $('library-recent-list').replaceChildren(...recent.map(makeCard));
  const wl = watchlist.filter(w => libKind === 'all' || w.type === libKind);
  $('library-watchlist').hidden = !wl.length;
  $('library-watchlist-grid').replaceChildren(...wl.map(makeCard));

  const local = bridge?.scanLibrary ? JSON.parse(bridge.scanLibrary()) : [];
  const filtered = local.filter(f => libKind === 'all' || f.type === libKind);
  const box = $('library-files');
  if (!filtered.length) {
    box.innerHTML = `<p class="empty-box">No downloaded ${libKind === 'all' ? 'media' : libKind} on this device yet.</p>`;
    return;
  }
  const ul = document.createElement('ul'); ul.className = 'simple-list';
  filtered.forEach((f, idx) => {
    const li = document.createElement('li'); li.className = 'simple-item';
    li.innerHTML = `<div class="ver-head"><strong>${f.title}</strong><span class="muted small">${formatBytes(f.length)}</span></div>`;
    const playBtn = document.createElement('button'); playBtn.type = 'button'; playBtn.className = 'primary-btn'; playBtn.style.height = '34px'; playBtn.textContent = 'Play';
    playBtn.onclick = () => openPlayer(filtered.map(x => ({name: x.title, kind: x.kind, url: x.streamUrl})), idx);
    li.append(playBtn);
    ul.append(li);
  });
  box.replaceChildren(ul);
}

// ---- Downloads ----
function refreshDownloads() {
  const list = bridge?.listDownloads ? JSON.parse(bridge.listDownloads()) : [];
  const activeCount = list.filter(d => d.state === 'downloading' || d.state === 'metadata').length;
  $('nav-dl-label').textContent = activeCount ? `Downloads (${activeCount})` : 'Downloads';
  $('downloads-empty').hidden = list.length > 0;
  const ul = $('downloads-list');
  ul.replaceChildren(...list.sort((a, b) => (b.added || 0) - (a.added || 0)).map(d => {
    const pct = Math.round((d.progress || 0) * 100);
    const li = document.createElement('li'); li.className = 'dl-card';
    const spd = d.downloadSpeed > 1024 ? `${(d.downloadSpeed / 1048576).toFixed(1)} MB/s` : '';
    li.innerHTML = `<div class="dl-head"><strong>${d.name}</strong><span class="ver-badge">${pct}%</span></div>
      <div class="dl-bar"><div class="dl-bar-fill" style="width:${pct}%"></div></div>
      <div class="muted small">${d.state}${spd ? ` · ${spd}` : ''} · ${d.peers || 0} peers · ${formatBytes(d.downloaded)} / ${formatBytes(d.length)}</div>`;
    const acts = document.createElement('div'); acts.className = 'dl-actions';
    if (d.files?.length) {
      const play = document.createElement('button'); play.type = 'button'; play.className = 'primary-btn'; play.textContent = 'Play';
      play.onclick = () => {
        bridge.prioritizeFile(d.infoHash, d.files[0].index);
        openPlayer(d.files.map(f => ({name: f.name.replace(/\.[^.]+$/, ''), kind: f.kind, url: f.streamUrl, infoHash: d.infoHash})), 0);
      };
      acts.append(play);
    }
    const pr = document.createElement('button'); pr.type = 'button'; pr.className = 'ghost-btn'; pr.textContent = d.state === 'paused' ? 'Resume' : 'Pause';
    pr.onclick = () => { d.state === 'paused' ? bridge.resumeTorrent(d.infoHash) : bridge.pauseTorrent(d.infoHash); refreshDownloads(); };
    const rm = document.createElement('button'); rm.type = 'button'; rm.className = 'ghost-btn'; rm.textContent = 'Remove';
    rm.onclick = () => { bridge.removeTorrent(d.infoHash, true); refreshDownloads(); };
    acts.append(pr, rm);
    li.append(acts);
    return li;
  }));
}
setInterval(() => { if (activeTab === 'downloads' || !$('player').hidden) refreshDownloads(); }, 1500);

$('magnet-form').onsubmit = e => {
  e.preventDefault();
  const v = $('magnet-input').value.trim();
  if (!v) return;
  startMagnetAction(v, 'Magnet download', 'other', false);
  $('magnet-input').value = '';
};
$('pick-torrent').onclick = () => $('torrent-file-input').click();
$('torrent-file-input').onchange = async () => {
  const file = $('torrent-file-input').files[0];
  $('torrent-file-input').value = '';
  if (!file || !bridge?.addTorrentBase64) return;
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = ''; for (const b of buf) bin += String.fromCharCode(b);
  const res = JSON.parse(bridge.addTorrentBase64(btoa(bin), file.name.replace(/\.torrent$/i, ''), 'other', false));
  if (res.error) toast(res.error); else { toast(`Added ${file.name}`); refreshDownloads(); }
};

// ---- Sources & Add-ons ----
for (const btn of document.querySelectorAll('#sources-subtabs button')) {
  btn.onclick = () => {
    for (const b of document.querySelectorAll('#sources-subtabs button')) b.classList.toggle('active', b === btn);
    for (const id of ['torrentio', 'custom', 'addons']) $('sub-' + id).hidden = id !== btn.dataset.sub;
  };
}
function renderSources() {
  $('tio-enabled').checked = config.torrentio.enabled;
  $('tio-sort').value = config.torrentio.sort || 'quality';
  $('tio-min-seeders').value = config.torrentio.minSeeders || '';
  $('debrid-service').value = config.debrid?.service || '';
  $('debrid-key').value = config.debrid?.key || '';
  $('tio-providers').replaceChildren(...TORRENTIO_PROVIDERS.map(id => {
    const lbl = document.createElement('label'); lbl.className = 'provider-chip';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.value = id; cb.checked = config.torrentio.providers.includes(id);
    lbl.append(cb, document.createTextNode(id));
    return lbl;
  }));
  $('custom-list').replaceChildren(...config.custom.map((s, i) => {
    const li = document.createElement('li'); li.className = 'simple-item';
    li.innerHTML = `<div class="ver-head"><strong>${s.name}</strong><button type="button" class="link-btn">Remove</button></div><div class="muted small">${s.url}</div>`;
    li.querySelector('button').onclick = () => { config.custom.splice(i, 1); saveJson('ms-mobile-config', config); renderSources(); };
    return li;
  }));
  $('addon-list').replaceChildren(...config.addons.map((a, i) => {
    const li = document.createElement('li'); li.className = 'simple-item';
    li.innerHTML = `<div class="ver-head"><strong>${a.name}</strong><button type="button" class="link-btn">Remove</button></div><div class="muted small">${a.baseUrl}</div>`;
    li.querySelector('button').onclick = () => { config.addons.splice(i, 1); saveJson('ms-mobile-config', config); renderSources(); };
    return li;
  }));
}
$('tio-toggle-all').onclick = () => {
  const boxes = [...$('tio-providers').querySelectorAll('input')];
  const allOn = boxes.every(b => b.checked);
  for (const b of boxes) b.checked = !allOn;
};
$('save-tio').onclick = () => {
  config.torrentio.enabled = $('tio-enabled').checked;
  config.torrentio.sort = $('tio-sort').value;
  config.torrentio.minSeeders = Math.max(0, Number($('tio-min-seeders').value) || 0);
  config.torrentio.providers = [...$('tio-providers').querySelectorAll('input:checked')].map(b => b.value);
  config.debrid = {service: $('debrid-service').value, key: $('debrid-key').value.trim()};
  saveJson('ms-mobile-config', config);
  toast('Torrentio & Debrid settings saved');
};
$('custom-form').onsubmit = e => {
  e.preventDefault();
  const url = $('custom-url').value.trim();
  const name = $('custom-name').value.trim() || new URL(url).hostname;
  config.custom.push({name, url, enabled: true});
  saveJson('ms-mobile-config', config);
  $('custom-name').value = ''; $('custom-url').value = '';
  renderSources(); toast(`Added ${name}`);
};
$('addon-form').onsubmit = async e => {
  e.preventDefault();
  let url = $('addon-url').value.trim().replace(/^stremio:\/\//i, 'https://');
  if (!url.endsWith('/manifest.json')) url = url.replace(/\/$/, '') + '/manifest.json';
  try {
    const m = await fetchJson(url);
    config.addons.push({name: m.name || 'Stremio Add-on', baseUrl: url.replace(/\/manifest\.json$/i, ''), enabled: true});
    saveJson('ms-mobile-config', config);
    $('addon-url').value = '';
    renderSources(); toast(`Installed ${m.name || 'Add-on'}`);
  } catch (err) { toast(`Could not load add-on: ${err.message}`); }
};

// ---- Settings ----
$('open-settings').onclick = () => {
  $('set-delete-stream').checked = settings.deleteAfterStream !== false;
  $('set-save-torrent').checked = settings.saveTorrentFiles !== false;
  $('set-dl-limit').value = settings.downloadLimit ? (settings.downloadLimit / 1e6).toFixed(1) : '';
  $('set-ul-limit').value = settings.uploadLimit ? (settings.uploadLimit / 1e6).toFixed(1) : '';
  $('set-storage-path').textContent = bridge?.getStoragePath ? `Library folder: ${bridge.getStoragePath()}` : '';
  $('settings-sheet').hidden = false;
};
$('settings-close').onclick = () => { $('settings-sheet').hidden = true; };
$('save-settings').onclick = () => {
  settings.deleteAfterStream = $('set-delete-stream').checked;
  settings.saveTorrentFiles = $('set-save-torrent').checked;
  settings.downloadLimit = $('set-dl-limit').value ? Math.round(Number($('set-dl-limit').value) * 1e6) : 0;
  settings.uploadLimit = $('set-ul-limit').value ? Math.round(Number($('set-ul-limit').value) * 1e6) : 0;
  saveJson('ms-mobile-settings', settings);
  if (bridge?.applySettings) bridge.applySettings(JSON.stringify(settings));
  $('settings-sheet').hidden = true;
  toast('Settings saved');
};

// ---- Fullscreen Mobile Player + Visualizers ----
const video = $('video'), playerEl = $('player');
const visualizer = createVisualizer({canvas: $('visualizer'), video});
let queue = [], qIndex = 0, activeTempHash = null, pollTimer = null, idleTimer = null, isFull = false;

function fmtClock(s) {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}
function wakePlayer() {
  playerEl.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (!video.paused) playerEl.classList.add('idle'); }, 2600);
}
function syncPlayIcons() {
  const paused = video.paused;
  $('play-toggle').querySelector('.icon-play').hidden = !paused;
  $('play-toggle').querySelector('.icon-pause').hidden = paused;
}

function openPlayerWaiting(infoHash, title, kind, cover) {
  clearInterval(pollTimer);
  activeTempHash = infoHash;
  playerEl.hidden = false;
  $('player-title').textContent = title;
  $('player-wait').hidden = false;
  $('player-wait-text').textContent = 'Connecting to peers...';
  $('player-music').hidden = kind !== 'audio';
  $('music-name').textContent = title;
  $('music-cover').hidden = !cover; $('music-logo').hidden = !!cover;
  if (cover) $('music-cover').src = cover;
  wakePlayer();

  pollTimer = setInterval(() => {
    if (!bridge?.statusOf || playerEl.hidden) { clearInterval(pollTimer); return; }
    const st = JSON.parse(bridge.statusOf(infoHash));
    if (st.downloadSpeed > 1024 || st.peers > 0) {
      $('player-stats').textContent = `${(st.downloadSpeed / 1048576).toFixed(1)} MB/s · ${st.peers} peers`;
      $('player-wait-text').textContent = `Connecting (${st.peers} peers)...`;
    }
    if (st.files?.length) {
      clearInterval(pollTimer);
      const sorted = [...st.files].sort((a, b) => kind === 'audio' ? a.name.localeCompare(b.name, undefined, {numeric: true}) : b.length - a.length);
      bridge.prioritizeFile(infoHash, sorted[0].index);
      openPlayer(sorted.map(f => ({name: f.name.replace(/\.[^.]+$/, ''), kind: f.kind, url: f.streamUrl, cover, infoHash})), 0);
    }
  }, 800);
}

function openPlayer(items, index = 0) {
  queue = items; qIndex = Math.max(0, Math.min(index, items.length - 1));
  const cur = queue[qIndex];
  playerEl.hidden = false;
  $('player-wait').hidden = false; $('player-wait-text').textContent = 'Starting playback...';
  $('player-title').textContent = cur.name;
  $('play-prev').hidden = qIndex <= 0;
  $('play-next').hidden = qIndex >= queue.length - 1;
  const isAudio = cur.kind === 'audio';
  $('player-music').hidden = !isAudio;
  $('music-name').textContent = cur.name;
  $('music-cover').hidden = !cur.cover; $('music-logo').hidden = !!cur.cover;
  if (cur.cover) $('music-cover').src = cur.cover;
  $('viz-toggle').hidden = !isAudio;
  $('viz-label').textContent = visualizer.label();
  $('viz-sens').value = String(visualizer.sensitivity);
  $('viz-glow').value = String(visualizer.glow);
  if (isAudio) { visualizer.start(); playerEl.classList.toggle('viz-on', visualizer.active); $('viz-sliders').hidden = !visualizer.active; }
  else { visualizer.stop(); playerEl.classList.remove('viz-on'); $('viz-sliders').hidden = true; }

  video.src = cur.url;
  video.playbackRate = Number($('play-speed').value) || 1;
  video.play().catch(() => {});
  syncPlayIcons();
  wakePlayer();
}

function closePlayer() {
  clearInterval(pollTimer);
  video.pause(); video.removeAttribute('src'); video.load();
  visualizer.stop(); playerEl.classList.remove('viz-on', 'idle');
  playerEl.hidden = true;
  if (isFull) { isFull = false; bridge?.setFullscreen?.(false, false); }
  if (activeTempHash && bridge?.cleanupTempTorrent) {
    bridge.cleanupTempTorrent(activeTempHash);
    activeTempHash = null;
  }
}

$('player-back').onclick = $('play-stop').onclick = closePlayer;
$('play-toggle').onclick = () => { if (video.paused) video.play().catch(() => {}); else video.pause(); syncPlayIcons(); wakePlayer(); };
$('play-prev').onclick = () => { if (qIndex > 0) openPlayer(queue, qIndex - 1); };
$('play-next').onclick = () => { if (qIndex < queue.length - 1) openPlayer(queue, qIndex + 1); };
$('play-speed').onchange = () => { video.playbackRate = Number($('play-speed').value) || 1; };
$('play-full').onclick = () => {
  isFull = !isFull;
  const isVideo = queue[qIndex]?.kind !== 'audio';
  bridge?.setFullscreen?.(isFull, isVideo);
  wakePlayer();
};
$('viz-toggle').onclick = () => {
  visualizer.cycle();
  $('viz-label').textContent = visualizer.label();
  playerEl.classList.toggle('viz-on', visualizer.active);
  $('viz-sliders').hidden = !visualizer.active;
  wakePlayer();
};
$('viz-sens').oninput = () => { visualizer.setSensitivity($('viz-sens').value); wakePlayer(); };
$('viz-glow').oninput = () => { visualizer.setGlow($('viz-glow').value); wakePlayer(); };
$('seek').oninput = () => { if (Number.isFinite(video.duration)) video.currentTime = ($('seek').value / 1000) * video.duration; };
video.addEventListener('timeupdate', () => {
  const dur = Number.isFinite(video.duration) ? video.duration : 0;
  $('seek').value = dur ? Math.round((video.currentTime / dur) * 1000) : 0;
  $('clock').textContent = `${fmtClock(video.currentTime)}${dur ? ' / ' + fmtClock(dur) : ''}`;
});
video.addEventListener('playing', () => { $('player-wait').hidden = true; syncPlayIcons(); });
video.addEventListener('pause', syncPlayIcons);
video.addEventListener('ended', () => { if (qIndex < queue.length - 1) openPlayer(queue, qIndex + 1); });
playerEl.addEventListener('pointerdown', e => {
  if (e.target.closest('.player-top, .player-bottom')) { wakePlayer(); return; }
  if (playerEl.classList.contains('idle')) wakePlayer();
  else playerEl.classList.add('idle');
});

// ---- Android Back button & Incoming Intents ----
window.__onAndroidBack = () => {
  if (!playerEl.hidden) { closePlayer(); return true; }
  if (!$('settings-sheet').hidden) { $('settings-sheet').hidden = true; return true; }
  if (!$('detail-sheet').hidden) { $('detail-sheet').hidden = true; currentDetail = null; return true; }
  return false;
};
window.__onAndroidIntent = jsonStr => {
  if (!jsonStr) return;
  try {
    const p = JSON.parse(jsonStr);
    if (p.kind === 'magnet') { startMagnetAction(p.target, 'Magnet link', 'other', false); switchTab('downloads'); }
    else if (p.kind === 'torrent' && bridge?.addTorrentBase64) { bridge.addTorrentBase64(p.base64, p.name, 'other', false); switchTab('downloads'); }
    else if (p.kind === 'media') { openPlayer([{name: p.name, kind: p.mediaKind, url: p.streamUrl}], 0); }
  } catch {}
};

// Boot
refreshBestTrackers();
renderDiscover();
loadDiscoverFeeds();
const pending = bridge?.consumePendingIntent?.();
if (pending) window.__onAndroidIntent(pending);
