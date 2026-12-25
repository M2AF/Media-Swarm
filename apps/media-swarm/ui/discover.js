// Discover: shelves to browse, one search over every source, and a page for each title with its versions, best first.
import {$, make, setText} from './dom.js';
import {moveLogo} from './logo.js';
import {swarmArt} from './swarm-art.js';
import {bytes, clock, listed, plural} from './words.js';

const kinds = {all: 'All', movie: 'Movies', tv: 'TV', music: 'Music', other: 'Sources'}, inRow = 18, atOnce = 6;
const MUSIC_GENRES = [
  ['', 'All genres'], ['132', 'Pop'], ['116', 'Rap / Hip-Hop'], ['152', 'Rock'], ['106', 'Electronic'],
  ['113', 'Dance'], ['165', 'R&B'], ['85', 'Alternative'], ['464', 'Metal'], ['129', 'Jazz'],
  ['98', 'Classical'], ['84', 'Country'], ['466', 'Folk'], ['144', 'Reggae'], ['173', 'Soundtracks']
];
const when = ({date, year}) => date ? new Date(date + 'T12:00').toLocaleDateString('en', {year: 'numeric', month: 'long', day: 'numeric'}) : year;
const isLink = text => /^(?:magnet:|https?:)/i.test(text) || /^[0-9a-f]{40}$/i.test(text);

export function createDiscover({request, act, show, look, showChooser, playDownload, openOwned, settings, downloads, addons, player, onWatchlist = () => {}}) {
  let kind = 'all', feedSort = 'top', feedGenre = '', musicSort = 'top', musicGenre = '', shelves = null, feed = null, music = null, results = null, search = 0, feedReq = 0, musicReq = 0, open = null, season = null, started = false, savedIds = new Set();
  const videoGenreOptions = $('discover-genre') ? [...$('discover-genre').options].map(o => [o.value, o.textContent]) : [];
  const taken = new Map(); // version -> the download it became
  const loadWatchlist = () => request('watchlist-get').then(res => { savedIds = new Set((res?.watchlist ?? []).map(w => w.id)); onWatchlist(res); if (open && !$('found').hidden) updateWatchlistBtn(); }).catch(() => {});
  function updateWatchlistBtn() {
    const btn = $('found-watchlist');
    if (!btn || !open) return;
    btn.hidden = !!open.loading;
    const saved = savedIds.has(open.id);
    setText(btn, saved ? 'In Watchlist' : '+ Watchlist');
    btn.classList.toggle('has', saved);
  }

  // ---- Pictures: asked for when a card comes into view, a few at a time ----
  const known = new Map(), waiting = [];
  let asking = 0;
  const place = (box, card, url) => {
    const drawn = () => box.replaceChildren(swarmArt(card.title, card.type === 'music'));
    if (!url) return drawn();
    const image = make('img', {src: url, alt: '', decoding: 'async'}); image.onerror = drawn; box.replaceChildren(image);
  };
  async function next() {
    if (asking >= atOnce || !waiting.length) return;
    const {box, card} = waiting.shift();
    if (!box.isConnected) return next();
    asking++;
    const url = known.get(card.id) ?? await request('discover-picture', card.id).catch(() => null);
    known.set(card.id, url); asking--; place(box, card, url); next();
  }
  const seen = new IntersectionObserver(entries => { for (const {target, isIntersecting} of entries) if (isIntersecting) { seen.unobserve(target); waiting.push({box: target, card: target.card}); next(); } }, {rootMargin: '250px'});
  function art(card) { const box = make('span', {className: 'art'}); box.card = card; if (known.has(card.id)) place(box, card, known.get(card.id)); else seen.observe(box); return box; }

  // ---- Browsing and searching ----
  function cardNode(card) {
    const node = make('button', {className: 'card' + (card.type === 'music' ? ' square' : '')}, art(card), make('span', {className: 'card-name', textContent: card.title}), make('span', {className: 'card-line', textContent: [card.artist, when(card)].filter(Boolean).join(', ') || ' '}));
    node.dataset.focus = 'found-' + card.id;
    node.onclick = () => openTitle(card);
    return node;
  }
  function shelf(data) {
    const {title, about, cards, hasMore, catalog, genre, type} = data;
    const grid = make('div', {className: 'grid'}, ...cards.map(cardNode));
    let footer = null;
    if (hasMore && catalog) {
      const moreBtn = make('button', {type: 'button', className: 'load-more', textContent: 'Load more'});
      moreBtn.onclick = () => act(moreBtn, async () => {
        const res = await request('discover-more', {type, sort: catalog, genre: genre ?? '', skip: data.nextSkip ?? cards.length});
        const existing = new Set(data.cards.map(c => c.id));
        const fresh = (res.cards ?? []).filter(c => !existing.has(c.id));
        data.cards.push(...fresh);
        data.nextSkip = res.nextSkip;
        data.hasMore = res.hasMore && fresh.length > 0;
        grid.append(...fresh.map(cardNode));
        if (!data.hasMore) moreBtn.remove();
      });
      footer = make('div', {className: 'shelf-more'}, moreBtn);
    }
    return make('section', {}, make('div', {className: 'shelf-head'}, make('h2', {textContent: title}), about ? make('p', {className: 'muted', textContent: about}) : null), grid, footer);
  }
  function draw() {
    addons.filter(results ? kind : null);
    $('discover-kinds').replaceChildren(...Object.entries(kinds).map(([name, text]) => {
      const button = make('button', {textContent: text, className: 'quiet'});
      button.setAttribute('aria-pressed', name === kind);
      button.onclick = () => { kind = name; draw(); $('discover-kinds').children[Object.keys(kinds).indexOf(name)].focus(); };
      return button;
    }));
    const filters = $('discover-filters');
    if (filters) {
      filters.hidden = !!results || kind === 'other';
      const isMusic = kind === 'music';
      const sortEl = $('discover-sort'), genreEl = $('discover-genre');
      if (sortEl) {
        const featuredOpt = sortEl.querySelector('option[value="imdbRating"]');
        if (featuredOpt) featuredOpt.hidden = isMusic;
        sortEl.value = isMusic ? musicSort : feedSort;
      }
      if (genreEl) {
        const wantMode = isMusic ? 'music' : 'video';
        if (genreEl.dataset.mode !== wantMode) {
          genreEl.dataset.mode = wantMode;
          const opts = isMusic ? MUSIC_GENRES : videoGenreOptions;
          genreEl.replaceChildren(...opts.map(([val, label]) => new Option(label, val)));
        }
        genreEl.value = isMusic ? musicGenre : feedGenre;
      }
    }
    const fits = type => kind === 'all' || type === kind;
    if (results) {
      const sections = results.sections.map(section => ({...section, cards: section.cards.filter(card => fits(card.type))})).filter(section => section.cards.length);
      const failed = results.problems.length ? `Could not look for ${results.problems.join(' or ')} just now. Search again in a moment.` : '';
      $('discover-status').hidden = !failed && sections.length > 0;
      setText($('discover-status'), failed || `Nothing found for "${results.query}"${kind === 'all' ? '' : ' in ' + kinds[kind]}. Check the spelling, or paste a magnet link.`);
      $('discover-shelves').replaceChildren(...sections.map(section => shelf(section)));
      return;
    }
    const live = feed ?? [], base = shelves ?? [], tunes = music ?? [];
    let all;
    if (kind === 'other') {
      const custom = live.filter(s => s.customSite), catalog = live.filter(s => !s.customSite);
      all = [...custom, ...catalog];
    } else if (kind === 'all') {
      all = [...live, ...tunes, ...base];
    } else if (kind === 'movie' || kind === 'tv') {
      const liveForKind = live.filter(s => (s.type ?? s.cards[0]?.type) === kind);
      // When a genre filter or New/Featured sort is chosen, focus on the live grid; otherwise include classics below.
      all = (feedGenre || feedSort !== 'top') && liveForKind.length ? liveForKind : [...liveForKind, ...base.filter(s => fits(s.type ?? s.cards[0]?.type))];
    } else {
      all = [...live, ...base, ...tunes].filter(section => fits(section.type ?? section.cards[0]?.type));
    }
    const missing = ((music === null && fits('music')) || (feed === null && kind !== 'music')) && started;
    const emptySources = kind === 'other' && feed !== null && !all.length;
    $('discover-status').hidden = !missing && !emptySources;
    setText($('discover-status'), missing ? 'Loading feed...' : emptySources ? 'Enable Torrentio or add a custom torrent website in Sources to see items here.' : '');
    $('discover-shelves').replaceChildren(...all.map(section => shelf(section)));
  }
  async function refreshMusic() {
    const mine = ++musicReq;
    const genreName = MUSIC_GENRES.find(([id]) => id === musicGenre)?.[1] ?? '';
    try {
      const nextMusic = await request('discover-music', {sort: musicSort, genre: musicGenre, genreName});
      if (mine !== musicReq) return;
      music = nextMusic;
      draw();
    } catch (error) {
      if (mine === musicReq) {
        music = [];
        draw();
        if (!results && kind === 'music') { $('discover-status').hidden = false; setText($('discover-status'), `Music feed unavailable: ${error.message}`); }
      }
    }
  }
  async function refreshFeed() {
    const mine = ++feedReq;
    try {
      const nextFeed = await request('discover-feed', {sort: feedSort, genre: feedGenre});
      if (mine !== feedReq) return;
      feed = nextFeed;
      draw();
    } catch {
      if (mine === feedReq) { feed = []; draw(); }
    }
  }
  if ($('discover-sort')) {
    $('discover-sort').onchange = () => {
      if (kind === 'music') { musicSort = $('discover-sort').value; music = null; draw(); refreshMusic(); }
      else { feedSort = $('discover-sort').value; feed = null; draw(); refreshFeed(); }
    };
  }
  if ($('discover-genre')) {
    $('discover-genre').onchange = () => {
      if (kind === 'music') { musicGenre = $('discover-genre').value; music = null; draw(); refreshMusic(); }
      else { feedGenre = $('discover-genre').value; feed = null; draw(); refreshFeed(); }
    };
  }
  async function start() {
    if (started) {
      if (Array.isArray(feed) && !feed.length) refreshFeed();
      if (Array.isArray(music) && !music.length) refreshMusic();
      return;
    }
    started = true;
    try { shelves = await request('discover'); draw(); } catch (error) { started = false; $('discover-status').hidden = false; setText($('discover-status'), error.message); return; }
    refreshFeed();
    refreshMusic();
  }
  function clear() { search++; addons.search(null); results = null; $('discover-looking').hidden = true; $('discover-clear').hidden = true; $('discover-text').value = ''; draw(); }
  $('discover-form').onsubmit = async event => {
    event.preventDefault();
    const query = $('discover-text').value.trim(), mine = ++search;
    if (!query) return results ? clear() : $('discover-text').focus();
    if (isLink(query)) { $('discover-text').value = ''; return look(query, 'Finding out what is inside. This can take up to a minute.'); }
    $('discover-status').hidden = true;
    $('discover-looking').hidden = false; moveLogo($('discover-looking').firstElementChild, true); setText($('discover-looking').lastElementChild, `Looking for ${query}`);
    addons.search(query);
    try { const found = await request('discover-search', query); if (mine !== search) return; results = {...found, query}; $('discover-clear').hidden = false; draw(); $('discover').scrollTop = 0; }
    catch (error) { if (mine === search) { $('discover-status').hidden = false; setText($('discover-status'), error.message); } }
    finally { if (mine === search) $('discover-looking').hidden = true; }
  };
  $('discover-clear').onclick = () => { clear(); $('discover-text').focus(); };

  // ---- One title ----
  async function openTitle(card) {
    open = {...card, loading: true}; season = null;
    drawTitle(); show('found'); $('found').scrollTop = 0; $('found-back').focus({preventScroll: true});
    let found;
    try { found = await request('discover-title', card.id, card); } catch (error) { found = {...card, versions: [], genres: [], problem: error.message}; }
    if (open?.id === card.id) { open = found; drawTitle(); }
  }
  /** Picks the closest matching version for the next/previous episode, preferring the same source and quality. */
  const pickSameSource = (versions, {from, quality, debrid}) =>
    (debrid ? versions.find(v => v.debrid === debrid && v.quality === quality) : null)
    ?? versions.find(v => from && quality && v.from === from && v.quality === quality)
    ?? versions.find(v => from && v.from === from)
    ?? versions.find(v => quality && v.quality === quality)
    ?? versions[0] ?? null;

  const epLabel = (showTitle, row) => [showTitle, row.season != null && row.number != null ? `S${row.season} E${row.number}` : row.number != null ? `Episode ${row.number}` : null, row.name].filter(Boolean).join(' - ');

  /** What the player opens for a version: the user's debrid service when it has the file, or else a download that is removed after watching. */
  async function opening(version) {
    if (version.debrid) return {call: ['discover-play', version.id], infoHash: null};
    const got = await request('discover-get', version.id, {temporary: true});
    taken.set(version.id, got); progress();
    return {call: ['play', got.infoHash, got.index], infoHash: got.infoHash};
  }

  const altListOf = versions => (versions ?? []).slice(0, 15).map(v => ({
    id: v.id,
    label: [tierOf(v), v.range === 'dv-only' ? 'Dolby Vision only' : null, v.debrid, v.seeders != null ? `${v.seeders} seeders` : null, v.size ? bytes(v.size) : null].filter(Boolean).join(' · '),
    sublabel: [v.upload, v.from].filter(Boolean).join(' — '),
    resolve: () => opening(v)
  }));

  const recordStream = (mine, ep, pos = 0, dur = 0) => {
    if (!mine?.id || !mine?.title || mine.type === 'music') return;
    request('watchlist-record', {id: mine.id, imdb: mine.imdb ?? mine.id, type: mine.type, title: mine.title, year: mine.year, season: ep?.season ?? null, episode: ep?.number ?? null, episodeName: ep?.name ?? null, position: pos, duration: dur})
      .then(res => onWatchlist(res)).catch(() => {});
  };

  /** Builds a full season queue so Previous, Next, and auto-play next episode all use the same source. */
  function seasonQueue(mine, rows, currentRow, current, preferred, currentVersion = null, episodeVersions = []) {
    const playable = rows.filter(r => r.lookup || (!r.several && r.id));
    const at = playable.indexOf(currentRow);
    if (at < 0 || playable.length <= 1) return null;
    const queue = playable.map((r, i) => {
      const name = epLabel(mine.title, r);
      const onProgress = (pos, dur) => recordStream(mine, r, pos, dur);
      if (i === at) return {...current, name, kind: 'video', sourceId: currentVersion?.id, alternatives: altListOf(episodeVersions), onProgress};
      if (r.lookup) {
        return {
          name,
          kind: 'video',
          onProgress,
          resolve: async () => {
            const res = await request('discover-episode', mine.id, r.season, r.number, r.name);
            const picked = pickSameSource(res.versions ?? [], preferred);
            if (!picked) throw Error(`No torrent found for ${name}.`);
            return {...await opening(picked), sourceId: picked.id, alternatives: altListOf(res.versions)};
          }
        };
      }
      return {
        name,
        kind: 'video',
        onProgress,
        resolve: () => opening(r)
      };
    });
    return {queue, at};
  }

  /** Adds a version to the downloads, and plays it when asked. */
  const take = (button, version, play, episodeCtx = null) => act(button, async () => {
    if (version.p2p === 'soulseek') {
      if (!play && !settings().root && !await request('choose-folder')) return;
      const mine = open;
      setText($('found-wait').lastElementChild, play ? `Connecting to Soulseek for ${mine.title}` : `Downloading ${mine.title} from Soulseek`);
      $('found-wait').hidden = false; moveLogo($('found-wait').firstElementChild, true);
      try {
        const res = await request('soulseek-get', version.id, {temporary: !!play});
        if (play && res?.tracks?.length && player) {
          const cover = known.get(mine.id) || null;
          await player.open(res.tracks.map(t => ({call: ['soulseek-play', t.id], name: t.name, kind: 'audio', cover})), 0);
        }
      } finally { $('found-wait').hidden = true; }
      return;
    }
    const direct = play && version.debrid; // nothing is saved, so no folder is needed
    if (!direct && !settings().root && !await request('choose-folder')) return;
    const mine = open;
    setText($('found-wait').lastElementChild, `Getting ${mine.title} ready`); $('found-wait').hidden = false; moveLogo($('found-wait').firstElementChild, true);
    try {
      let index = null, ready;
      if (direct) ready = await opening(version);
      else {
        const got = await request('discover-get', version.id, {temporary: !!play});
        taken.set(version.id, got); progress();
        index = got.index; ready = {call: ['play', got.infoHash, index], infoHash: got.infoHash};
      }
      if (play && open === mine) {
        recordStream(mine, episodeCtx?.row ?? null, 0, 0);
        const queued = episodeCtx && player ? seasonQueue(mine, episodeCtx.rows, episodeCtx.row, ready, {from: version.from, quality: version.quality, debrid: version.debrid}, version, episodeCtx.versions ?? []) : null;
        if (queued) await player.open(queued.queue, queued.at);
        else if (player && mine.type !== 'music') {
          const alts = altListOf(episodeCtx ? episodeCtx.versions : mine.versions);
          await player.open([{...ready, name: episodeCtx ? epLabel(mine.title, episodeCtx.row) : mine.title, kind: 'video', sourceId: version.id, alternatives: alts, onProgress: (pos, dur) => recordStream(mine, episodeCtx?.row ?? null, pos, dur)}], 0);
        } else await playDownload(ready.infoHash, index);
      }
    } finally { $('found-wait').hidden = true; }
  });
  const choose = (button, version) => act(button, async () => {
    $('found-wait').hidden = false; setText($('found-wait').lastElementChild, 'Looking inside'); moveLogo($('found-wait').firstElementChild, true);
    try { showChooser(await request('discover-choose', version.id)); } finally { $('found-wait').hidden = true; }
  });
  function actions(version, name, {files = true, episodeCtx = null} = {}) {
    const button = (text, task, className = '') => { const node = make('button', {textContent: text, className}); node.setAttribute('aria-label', `${text} ${name}`); node.onclick = () => task(node); return node; };
    const only = version.parts || version.several, download = only ? null : button('Download', node => take(node, version, false, episodeCtx));
    if (download) download.dataset.version = version.id;
    return make('div', {className: 'version-actions'}, only ? null : button('Play', node => take(node, version, true, episodeCtx)), download, only || files ? button('Choose files', node => choose(node, version), only ? '' : 'quiet') : null);
  }
  function rights() {
    if (open.loading || open.elsewhere) return '';
    if (open.date) return 'Recorded at the concert and shared with the artist’s permission.';
    if (open.by) return `Shared by ${open.by} under ${open.licence}.`;
    return open.licence === 'Public domain' ? 'In the public domain in the United States.' : open.licence ? `Shared by its makers under ${open.licence}.` : '';
  }
  function versionRow(version, episodeCtx = null) {
    const facts = [version.seeders != null ? plural(version.seeders, 'seeder') : null, version.tracks ? plural(version.tracks, 'track') : null, version.size ? bytes(version.size) : null, version.type].filter(Boolean).join(', ');
    const only = version.range === 'dv-only';
    const notes = [version.parts ? 'In several parts, so pick the files yourself.' : null, version.sharpest && version.smooth !== false ? 'The sharpest picture.' : null, version.smooth === false ? 'Sharper, but too large to stream smoothly. Better to download.' : null, version.direct === false ? 'Converted while it plays.' : null, version.debrid ? `Plays straight from ${version.debrid}.` : null,
      only ? settings().toneMap ? 'Converted for your monitor while it plays.' : 'Colours look wrong on an ordinary monitor. Choose an HDR or SDR version.' : null].filter(Boolean).join(' ');
    const name = version.quality ?? 'Torrent';
    const flags = (version.languages ?? []).length ? make('span', {className: 'version-langs'}, ...version.languages.map(lang => make('span', {className: 'lang-pill', title: lang.label, textContent: lang.code}))) : null;
    return make('li', {className: version.best ? 'best' : ''}, make('div', {className: 'version-quality'}, make('strong', {textContent: name}), version.best ? make('span', {textContent: 'Best match'}) : null),
      make('div', {className: 'version-about'}, only ? make('span', {className: 'range-warning', textContent: 'Dolby Vision only', title: 'Made for Dolby Vision screens. An ordinary (SDR) monitor shows it green and purple, unless “Convert HDR for this monitor” is on in Settings.'}) : null, make('span', {className: 'version-facts'}, make('span', {textContent: [facts, notes].filter(Boolean).join('. ') || version.from}), flags), make('span', {className: 'muted', textContent: version.upload ? `${version.upload} — ${version.from}` : version.from})), actions(version, `${name} version`, {episodeCtx}));
  }
  const tierOrder = ['4K DV', '4K HDR', '4K', '1080p DV', '1080p HDR', '1080p', '720p', '480p', '24-bit FLAC', 'FLAC', 'ALAC', 'WAV', 'MP3 320', 'MP3', 'AAC', 'Opus', 'Ogg'];
  function tierOf(version) {
    // The engine reads the range from the whole release name.
    const q = version.quality ?? 'Other', hasDv = version.range === 'dv' || version.range === 'dv-only', hasHdr = version.range === 'hdr';
    if (q === '4K') return hasDv ? '4K DV' : hasHdr ? '4K HDR' : '4K';
    if (q === '1080p') return hasDv ? '1080p DV' : hasHdr ? '1080p HDR' : '1080p';
    return q;
  }
  function renderVersionBrowser(versions, episodeCtx = null) {
    if (!versions?.length) return null;
    const byTier = new Map();
    for (const v of versions) {
      const tier = tierOf(v);
      if (!byTier.has(tier)) byTier.set(tier, []);
      byTier.get(tier).push(v);
    }
    const tiers = [...byTier.entries()].sort((a, b) => {
      const ia = tierOrder.indexOf(a[0]), ib = tierOrder.indexOf(b[0]);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a[0].localeCompare(b[0]);
    });
    if (tiers.length <= 1) {
      return make('section', {}, make('h3', {textContent: versions.length === 1 ? 'Version' : `${tiers[0][0]} (${versions.length})`}), make('ul', {className: 'versions' + (episodeCtx ? ' episode-versions' : '')}, ...versions.map(v => versionRow(v, episodeCtx))));
    }
    const section = make('section', {className: 'version-browser'});
    function showTiles() {
      const grid = make('div', {className: 'version-tiles'}, ...tiers.map(([tier, items]) => {
        const hasBest = items.some(v => v.best);
        const seeds = items.map(v => v.seeders).filter(n => n != null);
        const sizes = items.map(v => v.size).filter(n => n > 0).sort((a, b) => a - b);
        const sizeRange = sizes.length > 1 && bytes(sizes[0]) !== bytes(sizes.at(-1)) ? `${bytes(sizes[0])} – ${bytes(sizes.at(-1))}` : sizes[0] ? bytes(sizes[0]) : null;
        const meta = [seeds.length ? `Up to ${Math.max(...seeds)} seeders` : null, sizeRange].filter(Boolean).join(' · ');
        const tile = make('button', {type: 'button', className: 'version-tile' + (hasBest ? ' best' : '')},
          make('div', {className: 'version-tile-head'}, make('strong', {textContent: tier}), hasBest ? make('span', {className: 'tile-badge', textContent: 'Best'}) : null),
          make('span', {className: 'version-tile-count', textContent: plural(items.length, 'torrent')}),
          meta ? make('span', {className: 'version-tile-meta muted', textContent: meta}) : null,
          items.every(v => v.range === 'dv-only') ? make('span', {className: 'range-warning', textContent: 'Dolby Vision only'}) : null
        );
        tile.onclick = () => showTier(tier, items);
        return tile;
      }));
      section.replaceChildren(make('h3', {textContent: 'Choose a version'}), grid);
    }
    function showTier(tier, items) {
      const backBtn = make('button', {type: 'button', className: 'quiet back version-back', textContent: 'Back to versions'});
      backBtn.onclick = () => { showTiles(); section.querySelector('.version-tile')?.focus({preventScroll: true}); };
      section.replaceChildren(
        make('div', {className: 'version-tier-bar'}, backBtn, make('h3', {textContent: `${tier} · ${plural(items.length, 'torrent')}`})),
        make('ul', {className: 'versions' + (episodeCtx ? ' episode-versions' : '')}, ...items.map(v => versionRow(v, episodeCtx)))
      );
      progress();
      backBtn.focus({preventScroll: true});
    }
    showTiles();
    return section;
  }
  async function loadEpisodeVersions(row, rows, container, button) {
    if (container.dataset.loaded === '1') {
      const opening = container.hidden;
      container.hidden = !opening;
      button.setAttribute('aria-expanded', opening);
      const count = Number(container.dataset.count || 0);
      setText(button, opening ? 'Hide torrents' : count ? `Show torrents (${count})` : 'Show torrents');
      return;
    }
    await act(button, async () => {
      container.hidden = false;
      container.replaceChildren(make('p', {className: 'muted', textContent: 'Searching torrent sources...'}));
      const res = await request('discover-episode', open.id, row.season, row.number, row.name);
      container.dataset.loaded = '1';
      container.dataset.count = String(res.versions.length);
      button.className = 'quiet';
      button.setAttribute('aria-expanded', true);
      setText(button, 'Hide torrents');
      if (!res.versions.length) {
        container.replaceChildren(make('p', {className: 'muted', textContent: res.problems?.[0] || 'No torrents found for this episode.'}));
        return;
      }
      container.replaceChildren(...[res.notice ? make('p', {className: 'problem', textContent: res.notice}) : null, renderVersionBrowser(res.versions, {row, rows, versions: res.versions})].filter(Boolean));
      progress();
    });
  }
  function episodeRow(row, rows) {
    if (row.lookup) {
      const box = make('div', {className: 'episode-stream-box', hidden: true});
      const findBtn = make('button', {textContent: 'Find torrents', className: 'primary'});
      findBtn.setAttribute('aria-expanded', false);
      findBtn.onclick = () => loadEpisodeVersions(row, rows, box, findBtn);
      return make('li', {className: 'episode episode-lookup'},
        make('div', {className: 'episode-head'}, make('span', {className: 'file-number', textContent: row.number ?? ''}), make('span', {className: 'file-name', textContent: row.name}), make('div', {className: 'version-actions'}, findBtn)),
        box
      );
    }
    return make('li', {className: 'episode'}, make('span', {className: 'file-number', textContent: row.number ?? ''}), make('span', {className: 'file-name', textContent: row.name}), actions(row, row.name, {files: false, episodeCtx: {row, rows}}));
  }
  function drawTitle() {
    const square = open.type === 'music', best = open.versions?.find(version => version.best), first = open.groups?.flatMap(group => group.rows).find(row => !row.several && !row.lookup), main = best ?? first;
    $('found-art').className = 'art' + (square ? ' square' : '');
    if ($('found-art').dataset.id !== open.id) { $('found-art').dataset.id = open.id; const box = art(open); $('found-art').replaceChildren(box); }
    setText($('found-name'), open.title);
    setText($('found-about'), [open.artist, when(open), open.place, open.runtime, listed(open.genres?.slice(0, 3) ?? [])].filter(Boolean).join(', '));
    setText($('found-overview'), open.overview ?? ''); setText($('found-rights'), rights());
    $('found-looking').hidden = !open.loading; if (open.loading) moveLogo($('found-looking').firstElementChild, true);
    $('found-problem').hidden = open.loading || open.elsewhere || (!open.problem && !!(open.versions.length || open.groups?.length));
    setText($('found-problem'), open.problem ?? 'No version of this can be had at the moment.');
    $('found-elsewhere').hidden = !open.elsewhere || !!open.loading;
    $('found-play').hidden = $('found-download').hidden = !main;
    if (main) {
      setText($('found-play'), best ? 'Play' : first.number ? `Play episode ${first.number}` : 'Play'); $('found-play').onclick = () => take($('found-play'), main, true);
      $('found-download').dataset.version = main.id; $('found-download').onclick = () => take($('found-download'), main, false);
      $('found-download').setAttribute('aria-label', 'Download ' + open.title);
    }
    // The user's add-ons know films and shows by their IMDb number.
    updateWatchlistBtn();
    $('found-watchlist').onclick = () => act($('found-watchlist'), async () => {
      const res = await request('watchlist-toggle', {id: open.id, imdb: open.imdb ?? open.id, type: open.type, title: open.title, year: open.year, artist: open.artist});
      savedIds = new Set((res.watchlist ?? []).map(w => w.id));
      updateWatchlistBtn();
      onWatchlist(res);
    });
    $('found-addons').hidden = !/^tt\d+$/.test(open.id) || !addons.streams(open.type); $('found-addons').onclick = () => addons.openTitle({type: open.type === 'tv' ? 'series' : 'movie', id: open.id, name: open.title}, 'found');
    $('found-owned').hidden = !open.owned; $('found-owned').onclick = () => act($('found-owned'), () => openOwned(open.owned));
    const groups = open.groups ?? [], chosen = groups.find(group => group.title === season) ?? groups[0];
    $('found-seasons').replaceChildren(...(groups.length > 1 ? groups : []).map(group => {
      const button = make('button', {className: 'quiet', textContent: group.title}); button.setAttribute('aria-pressed', group === chosen);
      button.onclick = () => { season = group.title; drawTitle(); $('found-seasons').children[groups.indexOf(group)].focus(); };
      return button;
    }));
    const list = (title, className, rows) => rows.length ? make('section', {}, title ? make('h3', {textContent: title}) : null, make('ul', {className}, ...rows)) : null;
    $('found-lists').replaceChildren(...[chosen && list(groups.length > 1 ? null : chosen.title, 'versions', chosen.rows.map(r => episodeRow(r, chosen.rows))), renderVersionBrowser(open.versions),
      list('Tracks', 'tracks', (open.tracks ?? []).map(track => make('li', {}, make('span', {textContent: track.title}), make('span', {className: 'muted', textContent: track.seconds ? clock(track.seconds) : ''}))))].filter(Boolean));
    progress();
  }
  /** The Download buttons of versions already added show how far they are. */
  function progress() {
    if ($('found').hidden) return;
    for (const button of $('found').querySelectorAll('[data-version]')) {
      const got = taken.get(button.dataset.version), item = got && downloads().find(entry => entry.infoHash === got.infoHash), file = item?.files.find(entry => entry.index === got.index);
      const part = !item ? null : open.type === 'music' ? item.downloaded / (item.length || 1) : file?.progress ?? null;
      setText(button, part === null ? 'Download' : part >= 1 ? 'Downloaded' : `${Math.floor(part * 100)}% here`); button.classList.toggle('has', part !== null);
    }
  }
  $('found-back').onclick = () => { const id = open?.id; open = null; show('discover'); if (id) document.querySelector(`#discover [data-focus="${CSS.escape('found-' + id)}"]`)?.focus({preventScroll: true}); };
  $('found-where').onclick = () => act($('found-where'), () => request('where-to-watch', open.id));

  loadWatchlist();
  return {start, refreshFeed, openTitle, progress, browse: nextKind => { show('discover'); if (nextKind && nextKind in kinds) kind = nextKind; start(); draw(); }, find: text => { show('discover'); $('discover-text').value = text; $('discover-form').requestSubmit(); }, focus: () => $('discover-text').focus()};
}
