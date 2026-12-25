// Mobile CORS-free HTTP bridge + catalog & multi-source torrent search engine.
// Mirrors desktop Media Swarm: Cinemeta (Movies/TV), Deezer + Apple Music (Music),
// Torrentio (28 providers + Debrid), Knaben API v1 + Apibay (Music torrents), Stremio add-ons, and custom websites.

export const TORRENTIO_PROVIDERS = [
  'yts', 'eztv', 'rarbg', '1337x', 'ext', 'thepiratebay', 'kickasstorrents', 'torrentgalaxy',
  'uindex', 'knaben', 'magnetdl', 'horriblesubs', 'nyaasi', 'animetosho', 'tokyotosho', 'anidex',
  'nekobt', 'rutor', 'rutracker', 'comando', 'bludv', 'micoleaodublado', 'torrent9',
  'ilcorsaronero', 'mejortorrent', 'wolfmax4k', 'cinecalidad', 'besttorrents'
];

export const VIDEO_GENRES = [
  ['', 'All genres'], ['Action', 'Action'], ['Adventure', 'Adventure'], ['Animation', 'Animation'],
  ['Comedy', 'Comedy'], ['Crime', 'Crime'], ['Documentary', 'Documentary'], ['Drama', 'Drama'],
  ['Family', 'Family'], ['Fantasy', 'Fantasy'], ['History', 'History'], ['Horror', 'Horror'],
  ['Mystery', 'Mystery'], ['Romance', 'Romance'], ['Sci-Fi', 'Sci-Fi'], ['Thriller', 'Thriller'],
  ['War', 'War'], ['Western', 'Western']
];

export const MUSIC_GENRES = [
  ['', 'All genres'], ['132', 'Pop'], ['116', 'Rap / Hip-Hop'], ['152', 'Rock'], ['106', 'Electronic'],
  ['113', 'Dance'], ['165', 'R&B'], ['85', 'Alternative'], ['464', 'Metal'], ['129', 'Jazz'],
  ['98', 'Classical'], ['84', 'Country'], ['466', 'Folk'], ['144', 'Reggae'], ['173', 'Soundtracks']
];

const TRACKERS_URL = 'https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_best.txt';
const DEFAULT_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.openbittorrent.com:6969/announce'
];
let liveTrackers = [];

function parseTrackers(text) {
  const out = [], seen = new Set();
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || !/^(?:udp|https?):\/\/[^\s]+$/i.test(line)) continue;
    try {
      const {hostname} = new URL(line);
      if (!hostname || /^(?:localhost|127\.|10\.|192\.168\.|0\.0\.0\.0)/i.test(hostname)) continue;
      if (!seen.has(line)) { seen.add(line); out.push(line); if (out.length >= 20) break; }
    } catch {}
  }
  return out;
}

export async function refreshBestTrackers() {
  try {
    const cached = JSON.parse(localStorage.getItem('ms-best-trackers') || 'null');
    if (Array.isArray(cached?.trackers) && cached.trackers.length) liveTrackers = cached.trackers;
    if (cached?.at && Date.now() - cached.at < 86400000 && liveTrackers.length) return;
  } catch {}
  try {
    const res = await nativeFetch(TRACKERS_URL, {timeout: 10000});
    if (res.ok) {
      const parsed = parseTrackers(res.text);
      if (parsed.length) {
        liveTrackers = parsed;
        localStorage.setItem('ms-best-trackers', JSON.stringify({at: Date.now(), trackers: parsed}));
      }
    }
  } catch {}
}

const pendingHttp = new Map();
let reqSeq = 0;
window.__httpCallback = (id, jsonStr) => {
  const entry = pendingHttp.get(id);
  if (!entry) return;
  pendingHttp.delete(id);
  try { entry.resolve(JSON.parse(jsonStr)); } catch { entry.resolve({ok: false, status: 0, text: ''}); }
};

export async function nativeFetch(url, {method = 'GET', headers = null, body = null, timeout = 18000} = {}) {
  if (window.AndroidSwarm?.httpFetch) {
    const id = 'r' + (++reqSeq);
    return new Promise(resolve => {
      pendingHttp.set(id, {resolve});
      window.AndroidSwarm.httpFetch(id, JSON.stringify({url, method, headers, body, timeout}));
    });
  }
  // Browser preview fallback
  const res = await fetch(url, {method, ...(headers && {headers}), ...(body && {body})});
  return {ok: res.ok, status: res.status, text: await res.text(), contentType: res.headers.get('content-type') || ''};
}

export async function fetchJson(url, opts) {
  const res = await nativeFetch(url, opts);
  if (!res.ok) throw Error(`HTTP ${res.status}`);
  return JSON.parse(res.text);
}

export function cleanMusicQuery(artist, title = '') {
  const strip = s => String(s ?? '')
    .normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(?:deluxe|expanded|remastered|anniversary|special|bonus track|explicit|clean|edition|version)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}\s'-]+/gu, ' ')
    .replace(/\s+/g, ' ').trim();
  return [strip(artist), strip(title)].filter(Boolean).join(' ').trim();
}

export function buildMagnet(hash, name = '') {
  const clean = String(hash || '').trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(clean)) return null;
  const params = [`xt=urn:btih:${clean}`];
  if (name) params.push(`dn=${encodeURIComponent(name.slice(0, 180))}`);
  const seen = new Set();
  for (const tr of [...liveTrackers, ...DEFAULT_TRACKERS]) {
    if (seen.has(tr)) continue;
    seen.add(tr);
    params.push(`tr=${encodeURIComponent(tr)}`);
  }
  return 'magnet:?' + params.join('&');
}

export function detectQuality(text, isMusic = false) {
  const v = String(text ?? '');
  if (isMusic) {
    if (/\b(?:24[- ]?bit|hi[- ]?res|24[-/]96|24[-/]192)\b/i.test(v) && /\bflac\b/i.test(v)) return '24-bit FLAC';
    if (/\bflac\b/i.test(v)) return 'FLAC';
    if (/\balac\b/i.test(v)) return 'ALAC';
    if (/\b(?:wav|dsd|dsf)\b/i.test(v)) return 'WAV';
    if (/\b320\b/i.test(v) && /\bmp3\b/i.test(v)) return 'MP3 320';
    if (/\bmp3\b/i.test(v)) return 'MP3';
    if (/\b(?:aac|m4a)\b/i.test(v)) return 'AAC';
    return 'Audio';
  }
  const hasDv = /\b(?:dv|dovi|dolby[ ._-]?vision)\b/i.test(v);
  const hasHdr = /\b(?:hdr10\+?|hdr|hlg)\b/i.test(v);
  if (/\b(?:2160p|4k|uhd)\b/i.test(v)) return hasDv ? '4K DV' : hasHdr ? '4K HDR' : '4K';
  if (/\b1080[pi]\b/i.test(v)) return hasDv ? '1080p DV' : hasHdr ? '1080p HDR' : '1080p';
  if (/\b720p\b/i.test(v)) return '720p';
  if (/\b(?:480p|576p|dvdrip)\b/i.test(v)) return '480p';
  return 'Other';
}

export function parseSize(text) {
  if (typeof text === 'number' && text > 0) return text;
  const m = /(\d+(?:[.,]\d+)?)\s*(TiB|GiB|MiB|KiB|TB|GB|MB|KB)\b/i.exec(String(text ?? ''));
  if (!m) return null;
  const n = Number(m[1].replace(',', '.'));
  const u = m[2].toUpperCase();
  return Math.round(n * (u.startsWith('T') ? 1024 ** 4 : u.startsWith('G') ? 1024 ** 3 : u.startsWith('M') ? 1024 ** 2 : 1024));
}

export function formatBytes(b) {
  if (!b || b <= 0) return '';
  if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(2) + ' GB';
  if (b >= 1024 ** 2) return Math.round(b / 1024 ** 2) + ' MB';
  return Math.round(b / 1024) + ' KB';
}

export function decodeHtml(s) {
  return String(s ?? '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&mdash;/g, '—').replace(/&acirc;/g, 'â').replace(/&eacute;/g, 'é');
}

// ---- Catalogs ----
export async function fetchCinemetaCatalog(type, sort = 'top', genre = '', skip = 0) {
  const cType = type === 'tv' ? 'series' : 'movie';
  const extras = [];
  if (genre) extras.push(`genre=${encodeURIComponent(genre)}`);
  if (skip > 0) extras.push(`skip=${skip}`);
  const suffix = extras.length ? `/${extras.join('&')}` : '';
  const data = await fetchJson(`https://v3-cinemeta.strem.io/catalog/${cType}/${sort}${suffix}.json`);
  return (data.metas ?? []).filter(m => /^tt\d+$/.test(m?.id)).slice(0, 48).map(m => ({
    id: m.id, imdb: m.id, type, title: m.name,
    year: Number(/^\d{4}/.exec(String(m.releaseInfo ?? ''))?.[0]) || null,
    poster: `https://images.metahub.space/poster/medium/${m.id}/img`
  }));
}

export async function searchCinemeta(query) {
  const [movies, shows] = await Promise.all([
    fetchJson(`https://v3-cinemeta.strem.io/catalog/movie/top/search=${encodeURIComponent(query)}.json`).then(d => d.metas ?? []).catch(() => []),
    fetchJson(`https://v3-cinemeta.strem.io/catalog/series/top/search=${encodeURIComponent(query)}.json`).then(d => d.metas ?? []).catch(() => [])
  ]);
  const map = (list, type) => list.filter(m => /^tt\d+$/.test(m?.id)).slice(0, 18).map(m => ({
    id: m.id, imdb: m.id, type, title: m.name,
    year: Number(/^\d{4}/.exec(String(m.releaseInfo ?? ''))?.[0]) || null,
    poster: `https://images.metahub.space/poster/medium/${m.id}/img`
  }));
  return {movies: map(movies, 'movie'), shows: map(shows, 'tv')};
}

export async function fetchCinemetaMeta(type, imdb) {
  const cType = type === 'tv' ? 'series' : 'movie';
  const data = await fetchJson(`https://v3-cinemeta.strem.io/meta/${cType}/${imdb}.json`);
  const m = data.meta ?? {};
  const episodes = (m.videos ?? []).filter(v => v.season > 0 && v.episode > 0).map(v => ({
    season: Number(v.season), number: Number(v.episode), name: v.title || v.name || `Episode ${v.episode}`
  })).sort((a, b) => a.season - b.season || a.number - b.number);
  return {overview: m.description || '', genres: m.genres || [], runtime: m.runtime || '', episodes};
}

export async function fetchMusicCatalog(sort = 'top', genreId = '') {
  const g = /^\d+$/.test(String(genreId)) ? Number(genreId) : 0;
  const url = sort === 'year'
    ? `https://api.deezer.com/editorial/${g}/releases?limit=48`
    : `https://api.deezer.com/chart/${g}/albums?limit=48`;
  const data = await fetchJson(url);
  return (data.data ?? []).filter(a => a?.title && a?.artist?.name).map(a => ({
    id: 'dz-' + a.id, deezerId: a.id, type: 'music', title: a.title, artist: a.artist.name,
    year: /^\d{4}/.test(String(a.release_date ?? '')) ? Number(String(a.release_date).slice(0, 4)) : null,
    poster: a.cover_big || a.cover_xl || ''
  }));
}

export async function searchMusicCatalog(query) {
  const data = await fetchJson(`https://api.deezer.com/search/album?q=${encodeURIComponent(query)}&limit=24`).catch(() => ({data: []}));
  return (data.data ?? []).filter(a => a?.title && a?.artist?.name).map(a => ({
    id: 'dz-' + a.id, deezerId: a.id, type: 'music', title: a.title, artist: a.artist.name,
    year: null, poster: a.cover_big || a.cover_xl || ''
  }));
}

export async function fetchDeezerAlbum(deezerId) {
  const a = await fetchJson(`https://api.deezer.com/album/${deezerId}`);
  const tracks = (a.tracks?.data ?? []).map(t => ({title: t.title, seconds: Number(t.duration) || 0}));
  const genres = (a.genres?.data ?? []).map(g => g.name).filter(Boolean);
  const year = /^\d{4}/.test(String(a.release_date ?? '')) ? Number(String(a.release_date).slice(0, 4)) : null;
  const overview = [a.label ? `Label: ${a.label}` : null, a.nb_tracks ? `${a.nb_tracks} tracks` : null].filter(Boolean).join(' · ');
  return {tracks, genres, year, overview};
}

// ---- Streams (Torrentio + Stremio Add-ons + Knaben + Apibay + Custom Sites) ----
export async function fetchVideoStreams({type, imdb, season = null, episode = null, title = '', config}) {
  const results = [];
  const tio = config.torrentio;
  const tasks = [];

  if (tio.enabled && tio.providers.length && imdb) {
    const parts = [`providers=${tio.providers.join(',')}`, `sort=${tio.sort || 'quality'}`];
    if (config.debrid?.service && config.debrid?.key) parts.push(`${config.debrid.service}=${config.debrid.key}`);
    const stremType = type === 'tv' ? 'series' : 'movie';
    const stremId = type === 'tv' ? `${imdb}:${season}:${episode}` : imdb;
    const url = `https://torrentio.strem.fun/${parts.join('|')}/stream/${stremType}/${encodeURIComponent(stremId)}.json`;
    tasks.push(fetchJson(url).then(data => {
      for (const s of (data.streams ?? [])) {
        const raw = `${s.name ?? ''}\n${s.title ?? ''}`;
        const seedMatch = /👤\s*(\d+)/.exec(raw);
        const sizeMatch = /💾\s*([\d.,]+\s*[KMGT]i?B)/i.exec(raw);
        const provMatch = /⚙️\s*([^\n]+)/.exec(raw);
        const magnet = s.infoHash ? buildMagnet(s.infoHash, (s.title ?? '').split('\n')[0]) : null;
        if (!magnet && !s.url) continue;
        results.push({
          id: (s.infoHash || s.url) + ':' + (s.fileIdx ?? ''),
          infoHash: s.infoHash?.toLowerCase() || null,
          magnet,
          directUrl: s.url || null,
          title: (s.title ?? s.name ?? 'Stream').split('\n')[0].trim(),
          quality: detectQuality(raw, false),
          seeders: seedMatch ? Number(seedMatch[1]) : null,
          size: sizeMatch ? parseSize(sizeMatch[1]) : null,
          source: provMatch ? `${provMatch[1].trim()} via Torrentio` : 'Torrentio',
          lang: 'EN'
        });
      }
    }).catch(() => {}));
  }

  for (const addon of (config.addons ?? [])) {
    if (!addon.enabled || !addon.baseUrl || !imdb) continue;
    const stremType = type === 'tv' ? 'series' : 'movie';
    const stremId = type === 'tv' ? `${imdb}:${season}:${episode}` : imdb;
    tasks.push(fetchJson(`${addon.baseUrl}/stream/${stremType}/${encodeURIComponent(stremId)}.json`).then(data => {
      for (const s of (data.streams ?? [])) {
        const magnet = s.infoHash ? buildMagnet(s.infoHash, s.title || s.name || title) : null;
        if (!magnet && !s.url) continue;
        results.push({
          id: (s.infoHash || s.url) + ':' + addon.name,
          infoHash: s.infoHash?.toLowerCase() || null,
          magnet,
          directUrl: s.url || null,
          title: (s.title || s.name || title).split('\n')[0].trim(),
          quality: detectQuality(`${s.name ?? ''} ${s.title ?? ''}`, false),
          seeders: null, size: null, source: addon.name, lang: 'EN'
        });
      }
    }).catch(() => {}));
  }

  const q = type === 'tv' ? `${title} S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : title;
  for (const site of (config.custom ?? [])) {
    if (!site.enabled || !q) continue;
    tasks.push(searchCustomSite(site, q, false).then(items => results.push(...items)).catch(() => {}));
  }

  await Promise.all(tasks);
  return dedupeAndSort(results, tio.minSeeders || 0);
}

const VIDEO_RELEASE_RE = /\b(?:2160p|1080[pi]|720p|480p|brrip|bdrip|bluray|blu-ray|dvdrip|hdrip|webrip|web[- .]?dl|hdtv|x264|x265|h\.?264|h\.?265|hevc|xvid|divx|remux|camrip|hdcam|s\d{1,2}e\d{1,3})\b/i;
const AUDIO_FORMAT_RE = /\b(?:flac|mp3|320\s*kbps|alac|wav|aac|m4a|ogg|opus|lossless|24[- ]?bit|vinyl|cdrip|discography)\b/i;

const DISCOGRAPHY_RE = /\b(?:discography|complete\s+collection|all\s+albums|anthology)\b/i;
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'feat', 'various', 'artists', 'deluxe', 'edition', 'version', 'remastered', 'album', 'explicit', 'clean']);

function isMusicMatch({title = '', provider = '', category = ''}, artist = '', album = '') {
  if (/^(?:yts|eztv)$/i.test(String(provider).trim())) return false;
  if (category && !/audio|music|flac|mp3|lossless|^10[0-9]$/i.test(String(category))) return false;
  if (VIDEO_RELEASE_RE.test(title) && !AUDIO_FORMAT_RE.test(title)) return false;
  const cleanName = String(title).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const tokensOf = s => String(s).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 3 && !STOP_WORDS.has(w));
  if (artist) {
    const tokens = tokensOf(artist);
    if (tokens.length && !tokens.some(t => cleanName.includes(t))) return false;
  }
  if (album && !DISCOGRAPHY_RE.test(cleanName)) {
    const albumTokens = tokensOf(cleanMusicQuery('', album));
    if (albumTokens.length && !albumTokens.some(t => cleanName.includes(t))) return false;
  }
  return true;
}

export async function fetchMusicStreams(artist, title, config) {
  const q = cleanMusicQuery(artist, title);
  if (!q) return [];
  const results = [];
  const tasks = [
    fetchJson('https://api.knaben.org/v1', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({query: q, categories: [1000000], order_by: 'seeders', order_direction: 'desc', size: 30})
    }).then(data => {
      for (const h of (data.hits ?? [])) {
        const hash = String(h.hash || '').toLowerCase();
        const magnet = h.magnetUrl?.startsWith('magnet:?') ? h.magnetUrl : buildMagnet(hash, h.title);
        const name = decodeHtml(h.title || '');
        if (!magnet || !isMusicMatch({title: name, provider: h.tracker, category: h.category}, artist, title)) continue;
        results.push({
          id: hash || magnet, infoHash: hash, magnet, directUrl: null, title: name,
          quality: detectQuality(name, true),
          seeders: Number(h.liveSeeders) > 0 ? Number(h.liveSeeders) : Number(h.seeders) || 0,
          size: Number(h.bytes) || null,
          source: `${h.tracker || 'Knaben'} via Knaben`, lang: 'EN'
        });
      }
    }).catch(() => {}),
    fetchJson(`https://apibay.org/q.php?q=${encodeURIComponent(q)}&cat=100`).then(rows => {
      if (!Array.isArray(rows)) return;
      for (const r of rows) {
        const hash = String(r.info_hash || '').toLowerCase();
        if (!/^[0-9a-f]{40}$/.test(hash) || /^0+$/.test(hash)) continue;
        const name = decodeHtml(r.name || '');
        if (!isMusicMatch({title: name, provider: 'ThePirateBay', category: r.category}, artist, title)) continue;
        results.push({
          id: hash, infoHash: hash, magnet: buildMagnet(hash, name), directUrl: null, title: name,
          quality: detectQuality(name, true),
          seeders: Number(r.seeders) || 0, size: Number(r.size) || null,
          source: 'ThePirateBay Music', lang: 'EN'
        });
      }
    }).catch(() => {}),
    ...(config.custom ?? []).filter(s => s.enabled).map(site => searchCustomSite(site, q, true).then(items => results.push(...items.filter(it => isMusicMatch(it, artist, title)))).catch(() => {}))
  ];
  await Promise.all(tasks);
  return dedupeAndSort(results, 0);
}

async function searchCustomSite(site, query, isMusic) {
  const url = site.url.includes('{query}') ? site.url.replaceAll('{query}', encodeURIComponent(query)) : `${site.url.replace(/\/$/, '')}/search?q=${encodeURIComponent(query)}`;
  const res = await nativeFetch(url);
  if (!res.ok || !res.text) return [];
  const items = [];
  const re = /magnet:\?xt=urn:btih:([0-9a-fA-F]{40})[^"'<\s]*/g;
  let m;
  while ((m = re.exec(res.text)) && items.length < 25) {
    const magnet = decodeHtml(m[0]);
    const dn = /[?&]dn=([^&]+)/.exec(magnet);
    const title = dn ? decodeURIComponent(dn[1].replace(/\+/g, ' ')) : `${query} (${site.name})`;
    items.push({
      id: m[1].toLowerCase(), infoHash: m[1].toLowerCase(), magnet, directUrl: null,
      title, quality: detectQuality(title, isMusic), seeders: null, size: null, source: site.name, lang: 'EN'
    });
  }
  return items;
}

function dedupeAndSort(items, minSeeders) {
  const map = new Map();
  for (const it of items) {
    const key = it.infoHash || it.directUrl || it.magnet;
    if (!key) continue;
    const prev = map.get(key);
    if (!prev || (it.seeders ?? -1) > (prev.seeders ?? -1)) map.set(key, it);
  }
  const rank = q => ({'4K DV': 90, '4K HDR': 85, '4K': 80, '1080p DV': 75, '1080p HDR': 72, '1080p': 70, '720p': 50, '480p': 30, '24-bit FLAC': 90, 'FLAC': 80, 'ALAC': 75, 'WAV': 70, 'MP3 320': 60, 'MP3': 45}[q] ?? 20);
  return [...map.values()]
    .filter(it => minSeeders <= 0 || it.seeders === null || it.seeders >= minSeeders)
    .sort((a, b) => rank(b.quality) - rank(a.quality) || (b.seeders ?? 0) - (a.seeders ?? 0));
}
