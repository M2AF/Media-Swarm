// Torrent sources: Torrentio (with all 28 configurable providers) and any user-added website
// (Stremio add-on, Torznab/Jackett/Prowlarr, RSS/Atom feed, JSON API, or any HTML torrent page).
import {createHash} from 'node:crypto';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {cleanDebridKeys, debridLink, debridProblem, DEBRID_SERVICES} from './debrid.mjs';

export const TORRENTIO_ORIGIN = 'https://torrentio.strem.fun';

export const TORRENTIO_PROVIDERS = [
  {id: 'yts', label: 'YTS'},
  {id: 'eztv', label: 'EZTV'},
  {id: 'rarbg', label: 'RARBG'},
  {id: '1337x', label: '1337x'},
  {id: 'ext', label: 'EXT'},
  {id: 'thepiratebay', label: 'ThePirateBay'},
  {id: 'kickasstorrents', label: 'KickassTorrents'},
  {id: 'torrentgalaxy', label: 'TorrentGalaxy'},
  {id: 'uindex', label: 'UIndex'},
  {id: 'knaben', label: 'Knaben'},
  {id: 'magnetdl', label: 'MagnetDL'},
  {id: 'horriblesubs', label: 'HorribleSubs'},
  {id: 'nyaasi', label: 'NyaaSi'},
  {id: 'animetosho', label: 'AnimeTosho'},
  {id: 'tokyotosho', label: 'TokyoTosho'},
  {id: 'anidex', label: 'AniDex'},
  {id: 'nekobt', label: 'nekoBT'},
  {id: 'rutor', label: 'Rutor', region: 'RU'},
  {id: 'rutracker', label: 'Rutracker', region: 'RU'},
  {id: 'comando', label: 'Comando', region: 'PT'},
  {id: 'bludv', label: 'BluDV', region: 'PT'},
  {id: 'micoleaodublado', label: 'MicoLeaoDublado', region: 'PT'},
  {id: 'torrent9', label: 'Torrent9', region: 'FR'},
  {id: 'ilcorsaronero', label: 'ilCorSaRoNeRo', region: 'IT'},
  {id: 'mejortorrent', label: 'MejorTorrent', region: 'ES'},
  {id: 'wolfmax4k', label: 'Wolfmax4k', region: 'ES'},
  {id: 'cinecalidad', label: 'Cinecalidad', region: 'MX'},
  {id: 'besttorrents', label: 'BestTorrents', region: 'PL'}
];

export const TORRENTIO_SORTS = [
  {id: 'quality', label: 'By quality then seeders'},
  {id: 'qualitysize', label: 'By quality then size'},
  {id: 'seeders', label: 'By seeders'},
  {id: 'size', label: 'By size'}
];

export const TORRENTIO_LANGUAGES = [
  {id: 'japanese', label: 'Japanese', region: 'JP'},
  {id: 'russian', label: 'Russian', region: 'RU'},
  {id: 'italian', label: 'Italian', region: 'IT'},
  {id: 'portuguese', label: 'Portuguese', region: 'PT'},
  {id: 'spanish', label: 'Spanish', region: 'ES'},
  {id: 'latino', label: 'Latino', region: 'MX'},
  {id: 'korean', label: 'Korean', region: 'KR'},
  {id: 'chinese', label: 'Chinese', region: 'CN'},
  {id: 'french', label: 'French', region: 'FR'},
  {id: 'german', label: 'German', region: 'DE'},
  {id: 'hindi', label: 'Hindi', region: 'IN'},
  {id: 'polish', label: 'Polish', region: 'PL'}
];

export const TORRENTIO_QUALITIES = [
  {id: 'brremux', label: 'BluRay REMUX'},
  {id: 'hdrall', label: 'HDR/HDR10+/Dolby Vision'},
  {id: 'dolbyvision', label: 'Dolby Vision'},
  {id: 'dolbyvisionwithhdr', label: 'Dolby Vision + HDR'},
  {id: 'threed', label: '3D'},
  {id: 'nonthreed', label: 'Non 3D'},
  {id: '4k', label: '4k'},
  {id: '1080p', label: '1080p'},
  {id: '720p', label: '720p'},
  {id: '480p', label: '480p'},
  {id: 'other', label: 'Other (DVDRip/HDRip/BDRip...)'},
  {id: 'scr', label: 'Screener'},
  {id: 'cam', label: 'Cam'},
  {id: 'unknown', label: 'Unknown'}
];

export const SOURCE_KINDS = ['auto', 'stremio', 'html', 'rss', 'torznab', 'json'];

export const TRACKERS_LIST_URL = 'https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_best.txt';
const TRACKERS_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_EXTRA_TRACKERS = 20;

const DEFAULT_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.openbittorrent.com:6969/announce',
  'http://tracker.openbittorrent.com:80/announce'
];

let liveTrackers = [];

/** Strictly parses plain-text tracker URLs (udp/http/https only, no local/private hosts, capped). */
export function parseTrackerList(text, max = MAX_EXTRA_TRACKERS) {
  const out = [], seen = new Set();
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !/^(?:udp|https?):\/\/[^\s]+$/i.test(line)) continue;
    try {
      const {hostname} = new URL(line);
      if (!hostname || /^(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[::1?\])/i.test(hostname)) continue;
      if (!seen.has(line)) { seen.add(line); out.push(line); if (out.length >= max) break; }
    } catch { /* skip malformed line */ }
  }
  return out;
}

// Built-in search URL patterns when a user enters only a bare domain/homepage.
const KNOWN_SITE_SEARCH = [
  [/^(?:www\.)?nyaa\.si$/i, 'https://nyaa.si/?f=0&c=0_0&q={query}&s=seeders&o=desc'],
  [/^(?:www\.)?sukebei\.nyaa\.si$/i, 'https://sukebei.nyaa.si/?f=0&c=0_0&q={query}&s=seeders&o=desc'],
  [/^(?:www\.)?1337x\.(?:to|st|ws|eu|se|is|gd|so)$/i, 'https://{host}/search/{query}/1/'],
  [/^(?:www\.)?(?:thepiratebay\.org|apibay\.org)$/i, 'https://apibay.org/q.php?q={query}'],
  [/^(?:www\.)?yts\.(?:mx|lt|am|ag)$/i, 'https://{host}/api/v2/list_movies.json?query_term={query}&sort_by=seeds'],
  [/^(?:www\.)?eztvx?\.(?:to|re|wf|tf|yt)$/i, 'https://{host}/search/{query}'],
  [/^(?:www\.)?uindex\.org$/i, 'https://uindex.org/search.php?search={query}&c=0'],
  [/^(?:www\.)?knaben\.(?:org|eu)$/i, 'https://{host}/search/{query}/0/1/seeders'],
  [/^(?:www\.)?ext\.to$/i, 'https://ext.to/search/?q={query}'],
  [/^(?:www\.)?torrentgalaxy\.(?:to|mx|one)$/i, 'https://{host}/torrents.php?search={query}'],
  [/^(?:www\.)?animetosho\.org$/i, 'https://animetosho.org/search?q={query}'],
  [/^(?:www\.)?tokyotosho\.info$/i, 'https://www.tokyotosho.info/search.php?terms={query}'],
  [/^(?:www\.)?magnetdl\.(?:com|eu)$/i, 'https://{host}/search/?q={query}'],
  [/^(?:www\.)?rutor\.(?:info|is)$/i, 'https://{host}/search/0/0/100/2/{query}'],
  [/^(?:www\.)?solidtorrents\.to$/i, 'https://solidtorrents.to/api/v1/search?q={query}&sort=seeders'],
  [/^(?:www\.)?bitsearch\.to$/i, 'https://bitsearch.to/search?q={query}&sort=seeders'],
  [/^(?:www\.)?limetorrents\.(?:lol|to|cc|pro)$/i, 'https://{host}/search/all/{query}/seeds/1/']
];

const validProviderIds = new Set(TORRENTIO_PROVIDERS.map(p => p.id));
const validSortIds = new Set(TORRENTIO_SORTS.map(s => s.id));
const validLanguageIds = new Set(TORRENTIO_LANGUAGES.map(l => l.id));
const validQualityIds = new Set(TORRENTIO_QUALITIES.map(q => q.id));

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 18000;

const pad2 = n => String(n).padStart(2, '0');
const shortId = text => createHash('sha256').update(text).digest('hex').slice(0, 12);

const htmlEntities = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ', mdash: '—', ndash: '–', acirc: 'â', eacute: 'é', egrave: 'è', aacute: 'á', agrave: 'à', oacute: 'ó', uacute: 'ú', iacute: 'í', ntilde: 'ñ', ccedil: 'ç', uuml: 'ü', ouml: 'ö', auml: 'ä'};
export function decodeEntities(text) {
  return String(text ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&(amp|lt|gt|quot|apos|#39|nbsp|mdash|ndash|acirc|eacute|egrave|aacute|agrave|oacute|uacute|iacute|ntilde|ccedil|uuml|ouml|auml);/gi, (_, name) => htmlEntities[name.toLowerCase()] ?? '');
}
const stripTags = html => decodeEntities(String(html ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

/** Convert a 32-char base32 BTIH info hash into 40-char lowercase hex. */
export function base32ToHex(input) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = String(input ?? '').toUpperCase().replace(/=+$/, '');
  if (!/^[A-Z2-7]{32}$/.test(clean)) return null;
  let bits = 0, value = 0, hex = '';
  for (const ch of clean) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      hex += ((value >> bits) & 0xff).toString(16).padStart(2, '0');
    }
  }
  return /^[0-9a-f]{40}$/.test(hex) ? hex : null;
}

/** Extract a 40-char lowercase hex infoHash from a magnet URI or raw hash string. */
export function extractInfoHash(value) {
  const text = String(value ?? '').trim();
  if (/^[0-9a-f]{40}$/i.test(text)) return text.toLowerCase();
  if (/^[a-z2-7]{32}$/i.test(text)) return base32ToHex(text);
  const match = /xt=urn:btih:([0-9a-f]{40}|[a-z2-7]{32})/i.exec(text);
  if (!match) return null;
  return match[1].length === 40 ? match[1].toLowerCase() : base32ToHex(match[1]);
}

/** Build a clean magnet URI from an infoHash, display name, and trackers. */
export function buildMagnet(infoHash, name = '', trackers = []) {
  const hash = extractInfoHash(infoHash);
  if (!hash) return null;
  const params = [`xt=urn:btih:${hash}`];
  if (name) params.push(`dn=${encodeURIComponent(String(name).slice(0, 200))}`);
  const seen = new Set();
  for (const raw of [...trackers, ...liveTrackers, ...DEFAULT_TRACKERS]) {
    const tr = String(raw ?? '').replace(/^tracker:/i, '').trim();
    if (!/^(?:udp|https?|wss?):\/\//i.test(tr) || seen.has(tr)) continue;
    seen.add(tr);
    params.push(`tr=${encodeURIComponent(tr)}`);
  }
  return 'magnet:?' + params.join('&');
}

/** Parse a human-readable size like "2.15 GB" or "720 MiB" into bytes. */
export function parseSizeBytes(text) {
  if (typeof text === 'number' && Number.isFinite(text) && text > 0) return Math.round(text);
  const match = /(\d+(?:[.,]\d+)?)\s*(TiB|GiB|MiB|KiB|TB|GB|MB|KB|B)\b/i.exec(String(text ?? ''));
  if (!match) return null;
  const num = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(num) || num <= 0) return null;
  const unit = match[2].toUpperCase();
  const mult = unit.startsWith('T') ? 1024 ** 4 : unit.startsWith('G') ? 1024 ** 3 : unit.startsWith('M') ? 1024 ** 2 : unit.startsWith('K') ? 1024 : 1;
  return Math.round(num * mult);
}

/** Detect video quality badge from a stream name or release title. */
export function detectQuality(text) {
  const value = String(text ?? '');
  if (/\b(?:2160p|4k|uhd)\b/i.test(value)) return '4K';
  if (/\b1080[pi]\b/i.test(value)) return '1080p';
  if (/\b720p\b/i.test(value)) return '720p';
  if (/\b(?:480p|576p|dvdrip)\b/i.test(value)) return '480p';
  if (/\b(?:cam|hdcam|ts|telesync|telecine)\b/i.test(value)) return 'CAM';
  if (/\b(?:scr|screener|dvdscr)\b/i.test(value)) return 'SCR';
  return null;
}

/** Normalize an artist + album query for torrent indexers (strip accents, parentheticals, edition suffixes). */
export function cleanMusicQuery(artist, title = '') {
  const strip = s => String(s ?? '')
    .normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(?:deluxe|expanded|remastered|anniversary|special|collector'?s|bonus track|explicit|clean|edition|version|vol\.?\s*\d+)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}\s'-]+/gu, ' ')
    .replace(/\s+/g, ' ').trim();
  const a = strip(artist), t = strip(title);
  return [a, t].filter(Boolean).join(' ').trim() || String([artist, title].filter(Boolean).join(' ')).normalize('NFKD').replace(/\p{M}/gu, '').trim();
}

const VIDEO_RELEASE_RE = /\b(?:2160p|1080[pi]|720p|480p|brrip|bdrip|bluray|blu-ray|dvdrip|hdrip|webrip|web[- .]?dl|hdtv|x264|x265|h\.?264|h\.?265|hevc|xvid|divx|remux|camrip|hdcam|telesync|s\d{1,2}e\d{1,3})\b/i;
const AUDIO_FORMAT_RE = /\b(?:flac|mp3|320\s*kbps|alac|wav|aac|m4a|ogg|opus|lossless|24[- ]?bit|vinyl|cdrip|discography)\b/i;

const DISCOGRAPHY_RE = /\b(?:discography|complete\s+collection|all\s+albums|anthology)\b/i;
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'feat', 'various', 'artists', 'deluxe', 'edition', 'version', 'remastered', 'album', 'explicit', 'clean']);

/** Returns true only when a torrent result is genuinely an audio/music release matching the requested artist and album. */
export function isMusicMatch({title = '', provider = '', category = ''}, {artist = '', album = ''} = {}) {
  const name = String(title ?? '');
  if (/^(?:yts|eztv)$/i.test(String(provider ?? '').trim())) return false;
  if (category && !/audio|music|flac|mp3|lossless|^10[0-9]$/i.test(String(category))) return false;
  if (VIDEO_RELEASE_RE.test(name) && !AUDIO_FORMAT_RE.test(name)) return false;
  const cleanName = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const tokensOf = text => String(text).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 3 && !STOP_WORDS.has(w));
  if (artist) {
    const artistTokens = tokensOf(artist);
    if (artistTokens.length && !artistTokens.some(tok => cleanName.includes(tok))) return false;
  }
  if (album && !DISCOGRAPHY_RE.test(cleanName)) {
    const albumTokens = tokensOf(cleanMusicQuery('', album));
    if (albumTokens.length && !albumTokens.some(tok => cleanName.includes(tok))) return false;
  }
  return true;
}

/** Detect audio format/quality badge from a music torrent title. */
export function detectAudioQuality(text) {
  const value = String(text ?? '');
  if (/\b(?:24[- ]?bit|hi[- ]?res|24[-/]96|24[-/]192)\b/i.test(value) && /\bflac\b/i.test(value)) return '24-bit FLAC';
  if (/\bflac\b/i.test(value)) return 'FLAC';
  if (/\balac\b/i.test(value)) return 'ALAC';
  if (/\b(?:wav|pcm|dsd|dsf|sacd)\b/i.test(value)) return 'WAV';
  if (/\b(?:320\s*kbps|mp3\s*320|320\b.*\bmp3|\bmp3\b.*320)\b/i.test(value)) return 'MP3 320';
  if (/\bmp3\b/i.test(value)) return 'MP3';
  if (/\b(?:aac|m4a)\b/i.test(value)) return 'AAC';
  if (/\bopus\b/i.test(value)) return 'Opus';
  if (/\bogg\b/i.test(value)) return 'Ogg';
  if (/\blossless\b/i.test(value)) return 'FLAC';
  return null;
}

const audioQualityRank = q => q === '24-bit FLAC' ? 45 : q === 'FLAC' ? 40 : q === 'ALAC' || q === 'WAV' ? 35 : q === 'MP3 320' ? 28 : q === 'AAC' || q === 'Opus' ? 22 : q === 'MP3' || q === 'Ogg' ? 18 : 5;

const qualityRank = q => q === '4K' ? 40 : q === '1080p' ? 30 : q === '720p' ? 20 : q === '480p' ? 10 : q === 'CAM' || q === 'SCR' ? -15 : audioQualityRank(q);

const nonEnglishProviders = /\b(?:rutor|rutracker|comando|bludv|micoleaodublado|torrent9|ilcorsaronero|mejortorrent|wolfmax4k|cinecalidad|besttorrents)\b/i;
const nonEnglishTags = /\b(?:russian|rus|ukrainian|ukr|italiano?|ita|french|fran[cç]ais|truefrench|vff|vfq|spanish|espa[nñ]ol|castellano|latino|german|deutsch|portuguese|dublado|pt[- ]?br|hindi|tamil|telugu|malayalam|kannada|bengali|punjabi|polish|pl|turkish|korean|japanese|chinese|mandarin|cantonese|thai|vietnamese|arabic|persian|dutch|swedish|danish|norwegian|finnish|czech|hungarian|greek|hebrew|indonesian|filipino)\b/i;
const nonLatinScript = /[\u0400-\u04ff\u0600-\u06ff\u0900-\u097f\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/;

const LANGUAGE_PATTERNS = [
  {code: 'EN', flag: '🇺🇸', label: 'English', re: /🇺🇸|🇬🇧|🇦🇺|🇨🇦|\b(?:english|eng)\b/iu},
  {code: 'JP', flag: '🇯🇵', label: 'Japanese', re: /🇯🇵|\b(?:japanese|jpn|jap)\b|[\u3040-\u30ff]/iu},
  {code: 'RU', flag: '🇷🇺', label: 'Russian', re: /🇷🇺|\b(?:russian|rus|rutor|rutracker)\b|[\u0400-\u04ff]/iu},
  {code: 'FR', flag: '🇫🇷', label: 'French', re: /🇫🇷|\b(?:french|fran[cç]ais|truefrench|vff|vfq|torrent9)\b/iu},
  {code: 'ES', flag: '🇪🇸', label: 'Spanish', re: /🇪🇸|\b(?:spanish|espa[nñ]ol|castellano|mejortorrent|wolfmax4k)\b/iu},
  {code: 'MX', flag: '🇲🇽', label: 'Latino', re: /🇲🇽|\b(?:latino|cinecalidad)\b/iu},
  {code: 'IT', flag: '🇮🇹', label: 'Italian', re: /🇮🇹|\b(?:italiano?|ita|ilcorsaronero)\b/iu},
  {code: 'PT', flag: '🇵🇹', label: 'Portuguese', re: /🇵🇹|🇧🇷|\b(?:portuguese|dublado|pt[- ]?br|comando|bludv|micoleaodublado)\b/iu},
  {code: 'DE', flag: '🇩🇪', label: 'German', re: /🇩🇪|\b(?:german|deutsch|ger)\b/iu},
  {code: 'KR', flag: '🇰🇷', label: 'Korean', re: /🇰🇷|\b(?:korean|kor)\b|[\uac00-\ud7af]/iu},
  {code: 'ZH', flag: '🇨🇳', label: 'Chinese', re: /🇨🇳|🇹🇼|\b(?:chinese|mandarin|cantonese|chi)\b|[\u4e00-\u9fff]/iu},
  {code: 'PL', flag: '🇵🇱', label: 'Polish', re: /🇵🇱|\b(?:polish|pol|pl|besttorrents)\b/iu},
  {code: 'HI', flag: '🇮🇳', label: 'Hindi', re: /🇮🇳|\b(?:hindi|tamil|telugu|malayalam|kannada|bengali|punjabi)\b/iu},
  {code: 'TR', flag: '🇹🇷', label: 'Turkish', re: /🇹🇷|\b(?:turkish|tur)\b/iu},
  {code: 'UA', flag: '🇺🇦', label: 'Ukrainian', re: /🇺🇦|\b(?:ukrainian|ukr)\b/iu},
  {code: 'NL', flag: '🇳🇱', label: 'Dutch', re: /🇳🇱|\b(?:dutch|nld)\b/iu},
  {code: 'AR', flag: '🇸🇦', label: 'Arabic', re: /🇸🇦|\b(?:arabic|ara)\b|[\u0600-\u06ff]/iu},
  {code: 'SE', flag: '🇸🇪', label: 'Swedish', re: /🇸🇪|\b(?:swedish|swe)\b/iu},
  {code: 'CZ', flag: '🇨🇿', label: 'Czech', re: /🇨🇿|\b(?:czech|cze)\b/iu}
];

/** Detect audio language flags/codes for a torrent result (defaults to EN when no foreign tags appear). */
export function detectLanguages({title = '', provider = '', rawText = ''}) {
  const combined = `${title} ${rawText} ${provider}`.replace(/\b(?:english|eng)[ ._-]+(?:subs?|subtitles)\b/gi, '');
  const found = [];
  for (const lang of LANGUAGE_PATTERNS) {
    if (lang.re.test(combined)) found.push({code: lang.code, flag: lang.flag, label: lang.label});
  }
  if (/\b(?:multi|dual[ ._-]?audio)\b/i.test(combined) && !found.some(l => l.code === 'EN')) {
    found.unshift({code: 'EN', flag: '🇺🇸', label: 'English'});
  }
  if (!found.length) found.push({code: 'EN', flag: '🇺🇸', label: 'English'});
  return found.slice(0, 3);
}

/** Prefer English and untagged (standard English) releases over foreign-only dubs unless those languages were requested. */
export function languageBias({title = '', provider = '', rawText = ''}, preferredLanguages = []) {
  const combined = `${title} ${rawText} ${provider}`.replace(/\b(?:english|eng)[ ._-]+(?:subs?|subtitles)\b/gi, '');
  const hasEnglish = /🇬🇧|🇺🇸|🇦🇺|🇨🇦|\b(?:english|eng|dual[ ._-]?audio|multi)\b/iu.test(combined);
  if (hasEnglish) return 250;
  // Strip any flags/keywords if user explicitly requested priority non-English languages
  if (preferredLanguages.length) {
    for (const lang of preferredLanguages) {
      if (new RegExp(`\\b${lang}\\b`, 'i').test(combined)) return 250;
    }
  }
  const hasForeignFlag = /\p{Regional_Indicator}{2}/u.test(combined.replace(/🇬🇧|🇺🇸|🇦🇺|🇨🇦/gu, ''));
  const hasForeign = hasForeignFlag || nonLatinScript.test(title) || nonEnglishTags.test(combined) || nonEnglishProviders.test(provider);
  return hasForeign ? -1500 : 0;
}

export function scoreTorrent({quality, seeders = 0, size = 0, title = '', provider = '', rawText = ''}, sort = 'quality', preferredLanguages = []) {
  const q = qualityRank(quality);
  const s = Number.isFinite(seeders) ? Math.max(0, seeders) : 0;
  const gb = (Number.isFinite(size) && size > 0 ? size : 0) / (1024 ** 3);
  const bad = /\b(?:sample|trailer)\b/i.test(title) ? -100 : 0;
  const lang = languageBias({title, provider, rawText}, preferredLanguages);
  if (sort === 'seeders') return lang * 10 + s * 10 + q + bad;
  if (sort === 'size') return lang * 10 + gb * 10 + q + bad;
  if (sort === 'qualitysize') return lang * 10 + q * 1000 + gb * 10 + Math.min(s, 500) * 0.01 + bad;
  return lang * 10 + q * 1000 + Math.log10(s + 1) * 100 + Math.min(s, 10000) * 0.01 + bad;
}

/** Normalize a user-supplied URL (supports bare domains, http/https, stremio://). */
export function normalizeSourceUrl(raw) {
  let value = String(raw ?? '').trim();
  if (!value) throw Error('Enter a website address.');
  if (/^stremio:\/\//i.test(value)) value = 'https://' + value.slice('stremio://'.length);
  else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = 'https://' + value;
  let parsed;
  try { parsed = new URL(value); } catch { throw Error('That does not look like a valid web address.'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw Error('Only http and https website addresses are supported.');
  if (!parsed.hostname) throw Error('Enter a website address with a host name.');
  return parsed.href;
}

export function defaultTorrentioConfig() {
  return {
    enabled: true,
    providers: TORRENTIO_PROVIDERS.map(p => p.id),
    sort: 'quality',
    languages: [],
    excludeQualities: [],
    limit: null,
    minSeeders: 0
  };
}

export function cleanTorrentioConfig(input, base = defaultTorrentioConfig()) {
  const next = {...base};
  if ('enabled' in input) next.enabled = input.enabled === true;
  if (Array.isArray(input.providers)) next.providers = [...new Set(input.providers.filter(id => validProviderIds.has(id)))];
  if ('sort' in input && validSortIds.has(input.sort)) next.sort = input.sort;
  if (Array.isArray(input.languages)) next.languages = [...new Set(input.languages.filter(id => validLanguageIds.has(id)))];
  if (Array.isArray(input.excludeQualities)) next.excludeQualities = [...new Set(input.excludeQualities.filter(id => validQualityIds.has(id)))];
  if ('limit' in input) {
    const v = input.limit === '' || input.limit === null || input.limit === undefined ? null : Number(input.limit);
    next.limit = v !== null && Number.isInteger(v) && v >= 1 && v <= 50 ? v : null;
  }
  if ('minSeeders' in input) {
    const v = input.minSeeders === '' || input.minSeeders === null || input.minSeeders === undefined ? 0 : Number(input.minSeeders);
    next.minSeeders = Number.isInteger(v) && v >= 0 && v <= 10000 ? v : 0;
  }
  return next;
}

/** Build the Torrentio config path segment, matching https://torrentio.strem.fun/configure. */
export function buildTorrentioConfigPath(cfg, debrid = {}) {
  const parts = [];
  if (cfg.providers?.length && cfg.providers.length < TORRENTIO_PROVIDERS.length) parts.push('providers=' + cfg.providers.join(','));
  else if (cfg.providers?.length) parts.push('providers=' + cfg.providers.join(','));
  if (cfg.sort && cfg.sort !== 'quality') parts.push('sort=' + cfg.sort);
  if (cfg.languages?.length) parts.push('language=' + cfg.languages.join(','));
  if (cfg.excludeQualities?.length) parts.push('qualityfilter=' + cfg.excludeQualities.join(','));
  if (cfg.limit) parts.push('limit=' + cfg.limit);
  if (cfg.minSeeders > 0) parts.push('minseeders=' + cfg.minSeeders);
  for (const [service, key] of Object.entries(debrid)) parts.push(`${service}=${key}`);
  return parts.join('|');
}

/** Parse a Stremio stream object (from Torrentio or any Stremio stream add-on). */
export function parseStremioStream(stream, sourceName = 'Torrentio') {
  if (!stream || typeof stream !== 'object') return null;
  const debrid = debridLink(stream, TORRENTIO_ORIGIN);
  const rawHash = stream.infoHash ?? debrid?.infoHash ?? extractInfoHash(stream.url ?? '');
  const infoHash = extractInfoHash(rawHash);
  const torrentUrl = !infoHash && typeof stream.url === 'string' && /\.torrent(?:$|\?)/i.test(stream.url) ? stream.url : null;
  if (!infoHash && !torrentUrl) return null;

  const nameText = String(stream.name ?? '').trim();
  const titleText = String(stream.title ?? stream.description ?? '').trim();
  const lines = titleText.split('\n').map(l => l.trim()).filter(Boolean);
  const releaseTitle = decodeEntities(lines[0] || stream.behaviorHints?.filename || nameText || 'Torrent');
  const combined = `${nameText}\n${titleText}\n${stream.behaviorHints?.filename ?? ''}`;

  const seedMatch = /👤\s*([\d,]+)/u.exec(combined);
  const seeders = seedMatch ? Number(seedMatch[1].replaceAll(',', '')) : null;
  const sizeMatch = /💾\s*([\d.,]+\s*(?:TiB|GiB|MiB|KiB|TB|GB|MB|KB))/iu.exec(combined);
  const size = parseSizeBytes(sizeMatch?.[1] ?? stream.behaviorHints?.videoSize);
  const provMatch = /⚙️\s*([^\n]+)$/mu.exec(combined);
  const provider = provMatch ? provMatch[1].trim() : sourceName;
  const quality = detectQuality(nameText) ?? detectQuality(releaseTitle) ?? detectQuality(combined);
  const fileIdx = Number.isInteger(stream.fileIdx) && stream.fileIdx >= 0 && stream.fileIdx <= 65535 ? stream.fileIdx : debrid?.fileIdx ?? null;
  const trackers = Array.isArray(stream.sources) ? stream.sources.filter(s => typeof s === 'string') : [];
  const magnet = infoHash ? buildMagnet(infoHash, releaseTitle, trackers) : null;

  return {
    infoHash: infoHash ?? null,
    magnet,
    torrentUrl,
    fileIdx,
    filename: typeof stream.behaviorHints?.filename === 'string' ? stream.behaviorHints.filename : null,
    title: releaseTitle.slice(0, 240),
    quality,
    seeders: Number.isFinite(seeders) ? seeders : null,
    size,
    provider,
    source: sourceName,
    rawText: combined.slice(0, 400),
    ...(debrid?.ready && {debrid}),
    languages: detectLanguages({title: releaseTitle, provider, rawText: combined})
  };
}

/** Parse RSS / Atom / Torznab XML into torrent results. */
export function parseXmlFeed(xml, baseUrl, sourceName) {
  const results = [];
  const blocks = String(xml ?? '').match(/<(?:item|entry)\b[\s\S]*?<\/(?:item|entry)>/gi) ?? [];
  for (const block of blocks) {
    const tag = name => {
      const m = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i').exec(block);
      return m ? decodeEntities(m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '').trim()) : '';
    };
    const attr = name => {
      const m = new RegExp(`<torznab:attr\\b[^>]*name=["']${name}["'][^>]*value=["']([^"']+)["']`, 'i').exec(block)
        ?? new RegExp(`<torznab:attr\\b[^>]*value=["']([^"']+)["'][^>]*name=["']${name}["']`, 'i').exec(block);
      return m ? decodeEntities(m[1]) : '';
    };
    const title = tag('title');
    const link = tag('link') || (/href=["']([^"']+)["']/i.exec(/<link\b[^>]*>/i.exec(block)?.[0] ?? '')?.[1] ?? '');
    const encMatch = /<enclosure\b([^>]+)>/i.exec(block);
    const encUrl = encMatch ? (/url=["']([^"']+)["']/i.exec(encMatch[1])?.[1] ?? '') : '';
    const encLen = encMatch ? (/length=["'](\d+)["']/i.exec(encMatch[1])?.[1] ?? '') : '';
    const inlineMagnet = /magnet:\?xt=urn:btih:[a-z0-9]{32,40}[^"'<\s]*/i.exec(block)?.[0] ?? '';

    const rawMagnet = decodeEntities(attr('magneturl') || (link.startsWith('magnet:') ? link : '') || (encUrl.startsWith('magnet:') ? encUrl : '') || inlineMagnet);
    const infoHash = extractInfoHash(attr('infohash') || tag('torrent:infoHash') || tag('nyaa:infoHash') || rawMagnet);
    let torrentUrl = null;
    for (const candidate of [encUrl, link]) {
      if (!candidate || candidate.startsWith('magnet:')) continue;
      if (/\.torrent(?:$|\?)|\/download\/|type=["']application\/x-bittorrent["']/i.test(candidate + (encMatch?.[1] ?? ''))) {
        try { torrentUrl = new URL(decodeEntities(candidate), baseUrl).href; break; } catch { /* ignore */ }
      }
    }
    if (!infoHash && !torrentUrl) continue;
    const seedRaw = attr('seeders') || tag('nyaa:seeders') || tag('seeders');
    const seeders = seedRaw !== '' && Number.isFinite(Number(seedRaw)) ? Number(seedRaw) : null;
    const size = parseSizeBytes(Number(attr('size') || encLen) || tag('nyaa:size') || tag('size'));
    results.push({
      infoHash,
      magnet: rawMagnet || (infoHash ? buildMagnet(infoHash, title) : null),
      torrentUrl,
      fileIdx: null,
      filename: null,
      title: (title || 'Torrent').slice(0, 240),
      quality: detectQuality(title),
      seeders,
      size,
      provider: sourceName,
      source: sourceName
    });
  }
  return results;
}

/** Parse JSON API responses (YTS, Apibay, EZTV, Stremio, SolidTorrents, generic arrays). */
export function parseJsonApi(data, baseUrl, sourceName) {
  if (!data || typeof data !== 'object') return [];
  if (Array.isArray(data.streams)) return data.streams.map(s => parseStremioStream(s, sourceName)).filter(Boolean);

  const results = [];
  // YTS format: { data: { movies: [{ title, year, torrents: [{ hash, quality, seeds, size_bytes, url }] }] } }
  if (Array.isArray(data.data?.movies)) {
    for (const movie of data.data.movies) {
      const baseTitle = [movie.title, movie.year ? `(${movie.year})` : ''].filter(Boolean).join(' ');
      for (const t of Array.isArray(movie.torrents) ? movie.torrents : []) {
        const infoHash = extractInfoHash(t.hash);
        const torrentUrl = typeof t.url === 'string' && /^https?:\/\//i.test(t.url) ? t.url : null;
        if (!infoHash && !torrentUrl) continue;
        const title = `${baseTitle} [${t.quality ?? ''} ${t.type ?? ''}]`.replace(/\s+/g, ' ').trim();
        results.push({
          infoHash,
          magnet: infoHash ? buildMagnet(infoHash, title) : null,
          torrentUrl,
          fileIdx: null,
          filename: null,
          title,
          quality: detectQuality(t.quality) ?? detectQuality(title),
          seeders: Number.isFinite(Number(t.seeds)) ? Number(t.seeds) : null,
          size: parseSizeBytes(t.size_bytes ?? t.size),
          provider: sourceName,
          source: sourceName
        });
      }
    }
    return results;
  }

  // Generic arrays: Apibay, EZTV, SolidTorrents, Knaben, etc.
  const list = Array.isArray(data) ? data : data.torrents ?? data.results ?? data.hits ?? data.items ?? data.data?.torrents ?? data.data?.results ?? [];
  if (!Array.isArray(list)) return [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rawMagnet = item.magnet ?? item.magnet_url ?? item.magnetUrl ?? item.magnetLink ?? '';
    const infoHash = extractInfoHash(item.info_hash ?? item.infoHash ?? item.hash ?? rawMagnet);
    if (infoHash === '0000000000000000000000000000000000000000') continue; // Apibay "No results returned"
    let torrentUrl = null;
    const rawUrl = item.torrent_url ?? item.torrentUrl ?? item.download_url ?? item.downloadUrl ?? '';
    if (typeof rawUrl === 'string' && /^https?:\/\//i.test(rawUrl)) torrentUrl = rawUrl;
    if (!infoHash && !torrentUrl) continue;
    const title = String(item.title ?? item.name ?? item.filename ?? 'Torrent').trim();
    const seedVal = item.seeders ?? item.seeds ?? item.swarm?.seeders;
    const sizeVal = item.size_bytes ?? item.sizeBytes ?? item.size;
    results.push({
      infoHash,
      magnet: rawMagnet && String(rawMagnet).startsWith('magnet:') ? String(rawMagnet) : (infoHash ? buildMagnet(infoHash, title) : null),
      torrentUrl,
      fileIdx: null,
      filename: null,
      title: title.slice(0, 240),
      quality: detectQuality(item.quality ?? title),
      seeders: seedVal !== undefined && Number.isFinite(Number(seedVal)) ? Number(seedVal) : null,
      size: parseSizeBytes(sizeVal),
      provider: sourceName,
      source: sourceName
    });
  }
  return results;
}

/**
 * Parse ANY HTML page for torrent magnet links and .torrent download links.
 * Returns { results, detailUrls } where detailUrls can be followed if the search page has no direct magnets (like 1337x).
 */
export function parseHtmlPage(html, baseUrl, sourceName) {
  const text = String(html ?? '');
  const results = [];
  const seen = new Set();

  const addResult = ({magnet = null, torrentUrl = null, title = '', size = null, seeders = null}) => {
    const infoHash = extractInfoHash(magnet ?? '');
    const key = infoHash || torrentUrl;
    if (!key || seen.has(key)) return;
    seen.add(key);
    let cleanTitle = title.trim();
    if (!cleanTitle && magnet) {
      const dn = /[?&]dn=([^&]+)/i.exec(magnet);
      if (dn) try { cleanTitle = decodeURIComponent(dn[1].replaceAll('+', ' ')); } catch { cleanTitle = dn[1]; }
    }
    cleanTitle = cleanTitle || 'Torrent';
    results.push({
      infoHash,
      magnet: magnet ? decodeEntities(magnet) : (infoHash ? buildMagnet(infoHash, cleanTitle) : null),
      torrentUrl,
      fileIdx: null,
      filename: null,
      title: cleanTitle.slice(0, 240),
      quality: detectQuality(cleanTitle),
      seeders: Number.isFinite(seeders) ? seeders : null,
      size,
      provider: sourceName,
      source: sourceName
    });
  };

  // 1. Table rows (Nyaa, UIndex, Knaben, EXT, TorrentGalaxy, Rutracker, Rutor, MagnetDL, etc.)
  const rows = text.match(/<tr\b[\s\S]*?<\/tr>/gi) ?? [];
  for (const row of rows) {
    const magnetMatch = /href=["'](magnet:\?[^"']+)["']/i.exec(row) ?? /(magnet:\?xt=urn:btih:[a-z0-9]{32,40}[^"'<\s]*)/i.exec(row);
    const torrentMatch = /href=["']([^"']+\.torrent(?:\?[^"']*)?)["']/i.exec(row);
    if (!magnetMatch && !torrentMatch) continue;
    const magnet = magnetMatch ? decodeEntities(magnetMatch[1]) : null;
    let torrentUrl = null;
    if (torrentMatch) try { torrentUrl = new URL(decodeEntities(torrentMatch[1]), baseUrl).href; } catch { /* ignore */ }

    // Title: longest meaningful anchor text that isn't a magnet/download link.
    let title = '';
    const anchors = [...row.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
    for (const [, attrs, inner] of anchors) {
      if (/href=["'](?:magnet:|javascript:)/i.test(attrs)) continue;
      const candidate = stripTags(inner);
      if (candidate.length > title.length && !/^(?:download|magnet|torrent|comments?|\d+)$/i.test(candidate)) title = candidate;
    }
    const plainRow = stripTags(row);
    const size = parseSizeBytes(plainRow);
    // Extract seeders from dedicated class or trailing numeric cells.
    let seeders = null;
    const seedClass = /class=["'][^"']*seed[^"']*["'][^>]*>\s*([\d,]+)/i.exec(row);
    if (seedClass) seeders = Number(seedClass[1].replaceAll(',', ''));
    else {
      const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(m => stripTags(m[1]));
      const nums = cells.filter(c => /^\d{1,7}$/.test(c)).map(Number);
      if (nums.length >= 2) seeders = nums[nums.length - 2]; // typically [..., seeders, leechers] or [..., seeders, leechers, completed]
      else if (nums.length === 1) seeders = nums[0];
    }
    addResult({magnet, torrentUrl, title, size, seeders});
  }

  // 2. Any remaining standalone magnet or .torrent links on the page (cards, blogs, forums, etc.)
  for (const match of text.matchAll(/(magnet:\?xt=urn:btih:[a-z0-9]{32,40}[^"'<\s]*)/gi)) {
    addResult({magnet: decodeEntities(match[1])});
  }
  for (const match of text.matchAll(/href=["']([^"']+\.torrent(?:\?[^"']*)?)["']/gi)) {
    try {
      const torrentUrl = new URL(decodeEntities(match[1]), baseUrl).href;
      const fallbackName = decodeURIComponent(new URL(torrentUrl).pathname.split('/').pop() ?? '').replace(/\.torrent$/i, '');
      addResult({torrentUrl, title: fallbackName});
    } catch { /* ignore */ }
  }

  // 3. Detail-page links when no direct magnets were on the search page (e.g. 1337x).
  const detailUrls = [];
  if (!results.length) {
    let origin = '';
    try { origin = new URL(baseUrl).origin; } catch { /* ignore */ }
    const seenDetails = new Set();
    for (const match of text.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const href = decodeEntities(match[1]), label = stripTags(match[2]);
      if (!label || label.length < 4) continue;
      if (!/\/(?:torrent|torrents|view|detail|details|release|download)\//i.test(href)) continue;
      try {
        const resolved = new URL(href, baseUrl);
        if (origin && resolved.origin !== origin) continue;
        if (!seenDetails.has(resolved.href)) {
          seenDetails.add(resolved.href);
          detailUrls.push({url: resolved.href, title: label});
          if (detailUrls.length >= 6) break;
        }
      } catch { /* ignore */ }
    }
  }
  return {results, detailUrls};
}

/** Try to discover a search URL template from a website's homepage HTML <form>. */
export function discoverSearchTemplate(html, baseUrl) {
  const forms = String(html ?? '').match(/<form\b[\s\S]*?<\/form>/gi) ?? [];
  for (const form of forms) {
    if (/method=["']post["']/i.test(form)) continue;
    const input = /<input\b[^>]*name=["'](q|search|s|query|keyword|keywords|term|terms|find|text)["'][^>]*>/i.exec(form);
    if (!input) continue;
    const actionMatch = /action=["']([^"']*)["']/i.exec(form);
    try {
      const target = new URL(decodeEntities(actionMatch?.[1] ?? ''), baseUrl);
      target.searchParams.set(input[1], '__QUERY__');
      return target.href.replace('__QUERY__', '{query}');
    } catch { /* ignore */ }
  }
  return null;
}

/** Resolve the search URL for a custom source given a query. */
export function buildCustomSearchUrl(sourceUrl, query, kind = 'auto') {
  const encoded = encodeURIComponent(query);
  if (sourceUrl.includes('{query}')) return sourceUrl.replaceAll('{query}', encoded);
  if (sourceUrl.includes('%s')) return sourceUrl.replaceAll('%s', encoded);
  const parsed = new URL(sourceUrl);
  if (kind === 'torznab' || /torznab/i.test(sourceUrl)) {
    if (!parsed.searchParams.has('t')) parsed.searchParams.set('t', 'search');
    parsed.searchParams.set('q', query);
    return parsed.href;
  }
  // Known site bare-domain shortcut
  if (parsed.pathname === '/' && !parsed.search) {
    for (const [pattern, template] of KNOWN_SITE_SEARCH) {
      if (pattern.test(parsed.hostname)) return template.replaceAll('{host}', parsed.hostname).replaceAll('{query}', encoded);
    }
  }
  return sourceUrl;
}

async function readResponseText(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Error('The website response was too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export class TorrentSources {
  constructor({data, fetcher = fetch}) {
    this.file = join(data, 'sources.json');
    this.trackersFile = join(data, 'trackers.json');
    this.fetcher = fetcher;
    this.torrentio = defaultTorrentioConfig();
    this.custom = [];
    this.debrid = {}; // service -> key. The host keeps them encrypted and hands them over; they are never saved here.
    this.discoveredTemplates = new Map(); // source.url -> discovered search template
  }

  /** Refreshes ngosang/trackerslist (trackers_best.txt) at most once a day in the background. */
  async refreshTrackers() {
    try {
      const saved = JSON.parse(await readFile(this.trackersFile, 'utf8'));
      if (Array.isArray(saved?.trackers) && saved.trackers.length) liveTrackers = saved.trackers.slice(0, MAX_EXTRA_TRACKERS);
      if (Date.now() - (saved?.at ?? 0) < TRACKERS_TTL_MS && liveTrackers.length) return liveTrackers;
    } catch { /* no cache yet */ }
    try {
      const res = await this.fetcher(TRACKERS_LIST_URL, {signal: AbortSignal.timeout(10000), headers: {'user-agent': USER_AGENT}});
      if (!res.ok) return liveTrackers;
      const parsed = parseTrackerList(await res.text());
      if (parsed.length) {
        liveTrackers = parsed;
        await mkdir(dirname(this.trackersFile), {recursive: true});
        await writeFile(this.trackersFile, JSON.stringify({at: Date.now(), trackers: parsed}), 'utf8').catch(() => {});
      }
    } catch { /* keep fallback trackers */ }
    return liveTrackers;
  }

  async load() {
    let saved = null;
    try { saved = JSON.parse(await readFile(this.file, 'utf8')); } catch { /* defaults */ }
    if (saved && typeof saved === 'object') {
      if (saved.torrentio) this.torrentio = cleanTorrentioConfig(saved.torrentio);
      if (Array.isArray(saved.custom)) {
        this.custom = saved.custom.filter(s => s && typeof s.id === 'string' && typeof s.url === 'string').map(s => ({
          id: s.id,
          name: String(s.name || '').trim().slice(0, 80) || new URL(s.url).hostname,
          url: s.url,
          kind: SOURCE_KINDS.includes(s.kind) ? s.kind : 'auto',
          enabled: s.enabled !== false
        }));
      }
    }
    void this.refreshTrackers();
  }

  async save() {
    await mkdir(dirname(this.file), {recursive: true});
    const temp = this.file + '.tmp';
    await writeFile(temp, JSON.stringify({version: 1, torrentio: this.torrentio, custom: this.custom}, null, 1));
    await rename(temp, this.file);
  }

  getConfig() {
    return {
      torrentio: {...this.torrentio},
      custom: this.custom.map(s => ({...s})),
      debrid: DEBRID_SERVICES.map(({id, label}) => ({id, label, set: Object.hasOwn(this.debrid, id)})),
      catalog: {
        providers: TORRENTIO_PROVIDERS,
        sorts: TORRENTIO_SORTS,
        languages: TORRENTIO_LANGUAGES,
        qualities: TORRENTIO_QUALITIES
      }
    };
  }

  hasActiveSources() {
    return (this.torrentio.enabled && this.torrentio.providers.length > 0) || this.custom.some(s => s.enabled);
  }

  async setTorrentio(patch) {
    this.torrentio = cleanTorrentioConfig(patch ?? {}, this.torrentio);
    await this.save();
    return this.getConfig();
  }

  /** For the host only: the keys as they are now. */
  setDebrid(keys) { this.debrid = cleanDebridKeys(keys); return this.getConfig(); }
  /** Takes the keys out of a text that is about to be shown. */
  hide(text) { return Object.values(this.debrid).reduce((shown, key) => shown.replaceAll(key, '…'), String(text)); }

  async addCustom({name = '', url, kind = 'auto'}) {
    const normalized = normalizeSourceUrl(url);
    const cleanKind = SOURCE_KINDS.includes(kind) ? kind : 'auto';
    const isStremioUrl = /^stremio:\/\//i.test(String(url ?? '').trim()) || /\/manifest\.json$/i.test(new URL(normalized).pathname);
    let finalKind = cleanKind === 'auto' && isStremioUrl ? 'stremio' : cleanKind;
    let finalName = String(name ?? '').trim().slice(0, 80);
    if (!finalName) {
      const host = new URL(normalized).hostname.replace(/^www\./i, '');
      finalName = host;
    }
    const id = 'src-' + shortId(normalized + '|' + Date.now() + '|' + Math.random());
    const entry = {id, name: finalName, url: normalized, kind: finalKind, enabled: true};
    this.custom.push(entry);
    await this.save();
    return {source: entry, config: this.getConfig()};
  }

  async updateCustom(id, patch = {}) {
    const entry = this.custom.find(s => s.id === id);
    if (!entry) throw Error('That source is no longer in the list.');
    if ('enabled' in patch) entry.enabled = patch.enabled === true;
    if ('name' in patch && String(patch.name).trim()) entry.name = String(patch.name).trim().slice(0, 80);
    if ('url' in patch) { entry.url = normalizeSourceUrl(patch.url); this.discoveredTemplates.delete(entry.url); }
    if ('kind' in patch && SOURCE_KINDS.includes(patch.kind)) entry.kind = patch.kind;
    await this.save();
    return this.getConfig();
  }

  async removeCustom(id) {
    const before = this.custom.length;
    this.custom = this.custom.filter(s => s.id !== id);
    if (this.custom.length !== before) await this.save();
    return this.getConfig();
  }

  async fetchText(url, accept = '*/*') {
    const response = await this.fetcher(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {'user-agent': USER_AGENT, accept}
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error(`HTTP ${response.status}`);
    }
    const contentType = response.headers?.get?.('content-type') ?? '';
    return {text: await readResponseText(response), contentType, finalUrl: response.url || url};
  }

  /** Query Torrentio for a movie or TV episode by IMDb ID. `notices` receives what the user should know about their debrid service. */
  async queryTorrentio({type, imdb, season, episode}, notices = [], debrid = this.debrid) {
    if (!this.torrentio.enabled || !this.torrentio.providers.length || !/^tt\d+$/.test(imdb ?? '')) return [];
    const stremioType = type === 'tv' ? 'series' : 'movie';
    const mediaId = type === 'tv' && season != null && episode != null ? `${imdb}:${season}:${episode}` : imdb;
    const cfgPath = buildTorrentioConfigPath(this.torrentio, debrid);
    const url = `${TORRENTIO_ORIGIN}${cfgPath ? '/' + cfgPath : ''}/stream/${stremioType}/${mediaId}.json`;
    const {text} = await this.fetchText(url, 'application/json');
    const data = JSON.parse(text);
    const streams = Array.isArray(data?.streams) ? data.streams : [];
    const found = streams.map(s => parseStremioStream(s, 'Torrentio')).filter(Boolean), refused = streams.map(debridProblem).filter(Boolean);
    notices.push(...refused);
    // With a key, Torrentio leaves out every plain torrent, so a refused key would hide them all.
    return !found.length && refused.length ? this.queryTorrentio({type, imdb, season, episode}, [], {}) : found;
  }

  /** Query a custom Stremio stream add-on. */
  async queryStremioAddon(source, {type, imdb, season, episode}) {
    if (!/^tt\d+$/.test(imdb ?? '')) return [];
    const base = source.url.replace(/\/manifest\.json$/i, '').replace(/\/+$/, '');
    const stremioType = type === 'tv' ? 'series' : 'movie';
    const mediaId = type === 'tv' && season != null && episode != null ? `${imdb}:${season}:${episode}` : imdb;
    const url = `${base}/stream/${stremioType}/${mediaId}.json`;
    const {text} = await this.fetchText(url, 'application/json');
    const data = JSON.parse(text);
    const streams = Array.isArray(data?.streams) ? data.streams : [];
    return streams.map(s => parseStremioStream(s, source.name)).filter(Boolean);
  }

  /** Query ANY custom website source (HTML, RSS, Torznab, JSON) by text query. */
  async queryCustomSite(source, query) {
    const cleanQuery = String(query ?? '').trim();
    if (!cleanQuery) return [];
    let effectiveUrl = this.discoveredTemplates.get(source.url) ?? source.url;
    let targetUrl = buildCustomSearchUrl(effectiveUrl, cleanQuery, source.kind);

    let {text, contentType, finalUrl} = await this.fetchText(targetUrl);
    const trimmed = text.trimStart();

    // If user entered a bare unknown website without {query}, try discovering its search <form>.
    if (effectiveUrl === source.url && targetUrl === source.url && !source.url.includes('{query}') && /^<!doctype|<html/i.test(trimmed)) {
      const discovered = discoverSearchTemplate(text, finalUrl);
      if (discovered) {
        this.discoveredTemplates.set(source.url, discovered);
        targetUrl = discovered.replaceAll('{query}', encodeURIComponent(cleanQuery));
        ({text, contentType, finalUrl} = await this.fetchText(targetUrl));
      }
    }

    const body = text.trimStart();
    if (source.kind === 'json' || /json/i.test(contentType) || body.startsWith('{') || body.startsWith('[')) {
      try { return parseJsonApi(JSON.parse(body), finalUrl, source.name); } catch { /* fall through to HTML */ }
    }
    if (source.kind === 'rss' || source.kind === 'torznab' || /xml|rss|atom/i.test(contentType) || /^<\?xml|^<rss\b|^<feed\b/i.test(body)) {
      return parseXmlFeed(body, finalUrl, source.name);
    }

    // Generic HTML scraping (with detail-page fallback for sites like 1337x)
    const {results, detailUrls} = parseHtmlPage(text, finalUrl, source.name);
    if (results.length) {
      // If we scraped a non-search static page, filter loosely by query words if there are many links.
      if (targetUrl === source.url && results.length > 15) {
        const terms = cleanQuery.toLowerCase().split(/\s+/).filter(w => w.length > 1);
        const filtered = results.filter(r => terms.every(w => r.title.toLowerCase().includes(w)));
        if (filtered.length) return filtered;
      }
      return results;
    }
    if (detailUrls.length) {
      const fetched = await Promise.all(detailUrls.slice(0, 5).map(async detail => {
        try {
          const page = await this.fetchText(detail.url);
          const inner = parseHtmlPage(page.text, page.finalUrl, source.name).results;
          return inner.map(item => ({...item, title: item.title === 'Torrent' ? detail.title : item.title}));
        } catch { return []; }
      }));
      return fetched.flat();
    }
    return [];
  }

  /** Test a custom source right from the UI. */
  async testCustom(idOrSpec, sampleQuery = 'Night of the Living Dead') {
    const source = typeof idOrSpec === 'string' ? this.custom.find(s => s.id === idOrSpec) : {
      id: 'test',
      name: idOrSpec.name || 'Test source',
      url: normalizeSourceUrl(idOrSpec.url),
      kind: SOURCE_KINDS.includes(idOrSpec.kind) ? idOrSpec.kind : 'auto',
      enabled: true
    };
    if (!source) throw Error('Source not found.');
    try {
      const isStremio = source.kind === 'stremio' || /\/manifest\.json$/i.test(new URL(source.url).pathname);
      if (isStremio) {
        const streams = await this.queryStremioAddon(source, {type: 'movie', imdb: 'tt0063350'});
        return {ok: true, kind: 'stremio', count: streams.length, sample: streams.slice(0, 3).map(s => s.title)};
      }
      const items = await this.queryCustomSite(source, sampleQuery);
      return {ok: true, kind: source.kind, count: items.length, sample: items.slice(0, 3).map(s => s.title)};
    } catch (error) {
      return {ok: false, kind: source.kind, count: 0, sample: [], error: error.message};
    }
  }

  /** Query all enabled sources (Torrentio + custom Stremio + custom websites) for a movie or episode. */
  async streamsFor({type, imdb = null, season = null, episode = null, title = '', year = null}) {
    const problems = [];
    const notices = [];
    const tasks = [];
    const ask = (label, fn) => tasks.push(fn().catch(error => { problems.push(`${label}: ${error.message}`); return []; }));

    if (this.torrentio.enabled && this.torrentio.providers.length && imdb) {
      ask('Torrentio', () => this.queryTorrentio({type, imdb, season, episode}, notices));
    }

    const searchQuery = type === 'tv' && season != null && episode != null
      ? `${title} S${pad2(season)}E${pad2(episode)}`.trim()
      : [title, type === 'movie' ? year : null].filter(Boolean).join(' ').trim();

    for (const source of this.custom) {
      if (!source.enabled) continue;
      const isStremio = source.kind === 'stremio' || /\/manifest\.json$/i.test(new URL(source.url).pathname);
      if (isStremio) {
        if (imdb) ask(source.name, () => this.queryStremioAddon(source, {type, imdb, season, episode}));
      } else if (searchQuery) {
        ask(source.name, () => this.queryCustomSite(source, searchQuery));
      }
    }

    const all = (await Promise.all(tasks)).flat();
    return {streams: this.dedupeAndRank(all), problems: problems.map(text => this.hide(text)), notice: notices[0] ?? null};
  }

  /** Parse apibay.org music JSON entries into normalized torrent items. */
  parseApibayMusic(rows, sourceLabel = 'ThePirateBay Music') {
    if (!Array.isArray(rows)) return [];
    const results = [];
    for (const row of rows) {
      const hash = extractInfoHash(row?.info_hash);
      const name = decodeEntities(String(row?.name ?? '').trim());
      if (!hash || !name || /^0+$/.test(hash) || /no results returned/i.test(name)) continue;
      const seeders = Number.isFinite(Number(row.seeders)) ? Number(row.seeders) : null;
      const size = Number.isFinite(Number(row.size)) && Number(row.size) > 0 ? Number(row.size) : null;
      const quality = detectAudioQuality(name) ?? (String(row.category) === '104' ? 'FLAC' : 'MP3');
      results.push({
        infoHash: hash,
        magnet: buildMagnet(hash, name),
        torrentUrl: null,
        fileIdx: null,
        filename: null,
        title: name,
        quality,
        size,
        seeders,
        provider: 'ThePirateBay',
        source: sourceLabel,
        languages: detectLanguages({title: name, provider: 'ThePirateBay'})
      });
    }
    return results;
  }

  /** Parse Knaben API v1 JSON hits (aggregates 1337x, TPB, RuTracker, RuTor, LimeTorrents, Nyaa, etc.). */
  parseKnabenMusic(hits) {
    if (!Array.isArray(hits)) return [];
    const results = [];
    for (const hit of hits) {
      const hash = extractInfoHash(hit?.hash ?? hit?.magnetUrl);
      const name = decodeEntities(String(hit?.title ?? '').trim());
      const tracker = String(hit?.tracker ?? 'Knaben').trim() || 'Knaben';
      const category = String(hit?.category ?? '');
      if (!hash || !name || !isMusicMatch({title: name, provider: tracker, category})) continue;
      const liveS = Number(hit.liveSeeders), cachedS = Number(hit.seeders);
      const seeders = Number.isFinite(liveS) && liveS > 0 ? liveS : Number.isFinite(cachedS) ? cachedS : null;
      const size = Number.isFinite(Number(hit.bytes)) && Number(hit.bytes) > 0 ? Number(hit.bytes) : null;
      const quality = detectAudioQuality(name) ?? (/flac|lossless/i.test(category) ? 'FLAC' : 'MP3');
      const magnet = typeof hit.magnetUrl === 'string' && hit.magnetUrl.startsWith('magnet:?') ? hit.magnetUrl : buildMagnet(hash, name);
      results.push({
        infoHash: hash,
        magnet,
        torrentUrl: null,
        fileIdx: null,
        filename: null,
        title: name,
        quality,
        size,
        seeders,
        provider: tracker,
        source: 'Knaben Music',
        languages: detectLanguages({title: name, provider: tracker})
      });
    }
    return results;
  }

  /** Query Knaben API v1 for Audio torrents (categories: [1000000] = Audio). */
  async queryKnabenMusic(query, size = 35) {
    const res = await this.fetcher('https://api.knaben.org/v1', {
      method: 'POST',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {'content-type': 'application/json', 'user-agent': USER_AGENT, accept: 'application/json'},
      body: JSON.stringify({query: String(query ?? ''), categories: [1000000], order_by: 'seeders', order_direction: 'desc', size})
    });
    if (!res.ok) throw Error(`Knaben returned HTTP ${res.status}.`);
    const data = await res.json();
    return this.parseKnabenMusic(data?.hits ?? []);
  }

  /** Fetch popular/top FLAC & Audio torrents for the Discover Music tab. */
  async browseMusic() {
    const urls = [
      'https://apibay.org/precompiled/data_top100_104.json',
      'https://apibay.org/precompiled/data_top100_100.json'
    ];
    const batches = await Promise.all([
      ...urls.map(async url => {
        try {
          const {text} = await this.fetchText(url);
          return this.parseApibayMusic(JSON.parse(text), 'ThePirateBay Music');
        } catch {
          return [];
        }
      }),
      this.queryKnabenMusic('FLAC', 30).catch(() => [])
    ]);
    return this.dedupeAndRank(batches.flat()).slice(0, 40);
  }

  /** Search music torrents across Knaben (multi-tracker), ThePirateBay Audio, and enabled custom torrent websites. */
  async searchMusic(query, {artist = '', album = ''} = {}) {
    const clean = String(query ?? '').trim();
    if (!clean) return {streams: [], problems: []};
    const problems = [];
    const knabenTask = this.queryKnabenMusic(clean, 35).catch(() => { problems.push('Knaben Music'); return []; });
    const tpbTask = (async () => {
      try {
        const {text} = await this.fetchText(`https://apibay.org/q.php?q=${encodeURIComponent(clean)}&cat=100`);
        return this.parseApibayMusic(JSON.parse(text), 'ThePirateBay Music');
      } catch {
        problems.push('ThePirateBay Music');
        return [];
      }
    })();
    const customTask = this.searchCustom(clean).then(res => {
      for (const p of res.problems) problems.push(p);
      return res.results.map(item => ({...item, quality: detectAudioQuality(item.title) ?? item.quality}));
    }).catch(() => []);
    const all = (await Promise.all([knabenTask, tpbTask, customTask])).flat().filter(item => isMusicMatch(item, {artist, album}));
    return {streams: this.dedupeAndRank(all).slice(0, 40), problems};
  }

  /** Free-text search across all enabled non-Stremio custom websites. */
  async searchCustom(query) {
    const problems = [];
    const targets = this.custom.filter(s => s.enabled && s.kind !== 'stremio' && !/\/manifest\.json$/i.test(new URL(s.url).pathname));
    if (!targets.length) return {results: [], problems};
    const batches = await Promise.all(targets.map(source =>
      this.queryCustomSite(source, query).catch(error => { problems.push(source.name); return []; })
    ));
    return {results: this.dedupeAndRank(batches.flat()).slice(0, 40), problems};
  }

  /** Fetch latest/popular items from each enabled custom website for the Discover feed. */
  async browseCustom() {
    const targets = this.custom.filter(s => s.enabled && s.kind !== 'stremio' && !/\/manifest\.json$/i.test(new URL(s.url).pathname));
    if (!targets.length) return [];
    const shelves = await Promise.all(targets.map(async source => {
      try {
        let browseUrl = source.url;
        if (browseUrl.includes('{query}') || browseUrl.includes('%s')) {
          const parsed = new URL(browseUrl.replaceAll('{query}', '').replaceAll('%s', ''));
          browseUrl = parsed.search ? parsed.href : parsed.origin + '/';
        }
        const {text, contentType, finalUrl} = await this.fetchText(browseUrl);
        const body = text.trimStart();
        let items = [];
        if (source.kind === 'json' || /json/i.test(contentType) || body.startsWith('{') || body.startsWith('[')) {
          try { items = parseJsonApi(JSON.parse(body), finalUrl, source.name); } catch { /* fall through */ }
        }
        if (!items.length && (source.kind === 'rss' || source.kind === 'torznab' || /xml|rss|atom/i.test(contentType) || /^<\?xml|^<rss\b|^<feed\b/i.test(body))) {
          items = parseXmlFeed(body, finalUrl, source.name);
        }
        if (!items.length) {
          items = parseHtmlPage(text, finalUrl, source.name).results;
        }
        return {source: source.name, items: this.dedupeAndRank(items).slice(0, 24)};
      } catch {
        return {source: source.name, items: []};
      }
    }));
    return shelves.filter(s => s.items.length > 0);
  }

  dedupeAndRank(items) {
    const byKey = new Map();
    for (const item of items) {
      const key = item.infoHash ? `${item.infoHash}:${item.fileIdx ?? ''}` : item.torrentUrl;
      if (!key) continue;
      const prev = byKey.get(key);
      if (!prev || (!prev.debrid && !!item.debrid) || (!!prev.debrid === !!item.debrid && (item.seeders ?? -1) > (prev.seeders ?? -1))) byKey.set(key, item);
    }
    const minSeeders = this.torrentio.minSeeders ?? 0;
    const sort = this.torrentio.sort ?? 'quality';
    const langs = this.torrentio.languages ?? [];
    return [...byKey.values()]
      .filter(item => minSeeders <= 0 || item.seeders === null || item.seeders >= minSeeders)
      .map(item => item.languages ? item : {...item, languages: detectLanguages(item)})
      .sort((a, b) => scoreTorrent(b, sort, langs) - scoreTorrent(a, sort, langs));
  }
}
