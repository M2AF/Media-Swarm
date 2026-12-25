// Titles, videos and streams as add-ons describe them, checked and brought into one form. Everything here is a stranger's
// text: lengths are limited, and addresses are kept only when they are web addresses.
import {webUrl} from './address.mjs';

const marks = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '};
// Some catalogues write text as in a web page. It is only ever shown as plain text.
const plain = text => text.replace(/&(?:#(\d{1,6})|(amp|lt|gt|quot|apos|nbsp));/g, (_, code, name) => name ? marks[name] : Number(code) <= 0x10ffff ? String.fromCodePoint(Number(code)) : '');
const line = (value, max = 300) => typeof value === 'string' || typeof value === 'number' ? plain(String(value)).replace(/\s+/g, ' ').trim().slice(0, max) || null : null;
const lines = (value, max = 1200) => typeof value === 'string' ? plain(value).replace(/\r/g, '').split('\n').map(part => part.replace(/[^\S\n]+/g, ' ').trim()).filter(Boolean).join('\n').slice(0, max) || null : null;
const names = value => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []).map(item => line(item, 80)).filter(Boolean);
const whole = value => Number.isInteger(Number(value)) && value !== null && value !== '' && Number(value) >= 0 ? Number(value) : null;
const date = value => { const at = typeof value === 'string' ? Date.parse(value) : NaN; return Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : null; };
const linked = (item, category) => (Array.isArray(item.links) ? item.links : []).filter(link => String(link?.category).toLowerCase() === category).map(link => link.name);

/** A title as it stands in a catalogue. */
export function readPreview(item, base) {
  if (typeof item?.id !== 'string' || !item.id || item.id.length > 1000 || typeof item.type !== 'string' || !item.type || !line(item.name)) return null;
  const genres = names(item.genres ?? item.genre);
  return {id: item.id, type: item.type, name: line(item.name), poster: webUrl(item.poster, base), shape: ['square', 'landscape'].includes(item.posterShape) ? item.posterShape : 'poster',
    background: webUrl(item.background, base), description: lines(item.description), release: line(item.releaseInfo ?? item.year, 40), runtime: line(item.runtime, 40), rating: line(item.imdbRating, 10), genres: (genres.length ? genres : names(linked(item, 'genres'))).slice(0, 6)};
}
export const readPreviews = (list, base) => { const seen = new Set(); return (Array.isArray(list) ? list : []).slice(0, 1000).map(item => readPreview(item, base)).filter(item => item && !seen.has(item.type + item.id) && seen.add(item.type + item.id)); };

/** Stremio plays a YouTube channel's videos by their number alone: yt_id:<channel>:<video>. No add-on is asked. */
const youtube = id => { const video = /^yt_id:[^:]+:([\w-]{6,20})$/.exec(id)?.[1]; return video ? readStreams([{ytId: video, name: 'YouTube'}]) : null; };

/** A title with its videos. A film, or a live channel, has one video with the title's own id. */
export function readMeta(item, base) {
  const preview = readPreview(item, base);
  if (!preview) return null;
  const live = item.type === 'tv' || item.behaviorHints?.isLive === true, seen = new Set();
  const videos = live ? [] : (Array.isArray(item.videos) ? item.videos : []).slice(0, 10000).filter(video => typeof video?.id === 'string' && video.id && !seen.has(video.id) && seen.add(video.id)).map(video => ({
    id: video.id, title: line(video.title ?? video.name) ?? 'Untitled', season: whole(video.season), episode: whole(video.episode ?? video.number), released: date(video.released ?? video.firstAired),
    thumbnail: webUrl(video.thumbnail, base), overview: lines(video.overview ?? video.description, 600), streams: Array.isArray(video.streams) && video.streams.length ? readStreams(video.streams, base) : youtube(video.id)
  }));
  // Episodes in order; a channel's uploads newest first.
  if (videos.some(video => video.season !== null)) videos.sort((a, b) => (a.season || Infinity) - (b.season || Infinity) || (a.episode ?? 0) - (b.episode ?? 0));
  else videos.sort((a, b) => (b.released ?? '').localeCompare(a.released ?? ''));
  const only = line(item.behaviorHints?.defaultVideoId, 1000);
  return {...preview, live, director: names(item.director).slice(0, 4), cast: names(item.cast).slice(0, 8), videos, videoId: videos.length ? videos.length === 1 || only ? videos.find(video => video.id === only)?.id ?? (videos.length === 1 ? videos[0].id : null) : null : only ?? item.id};
}

const archives = {nzbUrl: 'Usenet downloads', rarUrls: 'RAR archives', zipUrls: 'ZIP archives', '7zipUrls': '7-Zip archives', tgzUrls: 'TGZ archives', tarUrls: 'TAR archives'};
const kept = /^(?:host|connection|content-length|transfer-encoding|upgrade|te|trailer|keep-alive|expect|range|accept-encoding|proxy-.*)$/i;
function headersOf(value) {
  const found = {};
  for (const [name, text] of Object.entries(value && typeof value === 'object' ? value : {}).slice(0, 30)) if (/^[\w-]{1,60}$/.test(name) && !kept.test(name) && typeof text === 'string' && text.length < 8192 && !/[\r\n\0]/.test(text)) found[name.toLowerCase()] = text;
  return found;
}
/** A link to somewhere inside Stremio: {to: 'title', type, id} or {to: 'search', text}; null for anything else. */
export function stremioLink(value) {
  const match = /^stremio:\/{2,3}(detail|search)(.*)$/i.exec(String(value ?? ''));
  if (!match) return null;
  try {
    if (match[1].toLowerCase() === 'search') { const text = new URLSearchParams(match[2].replace(/^\/?\??/, '')).get('search'); return text ? {to: 'search', text: text.slice(0, 200)} : null; }
    const [type, id, video] = match[2].split('/').filter(Boolean).map(decodeURIComponent);
    return type && id ? {to: 'title', type, id, video: video ?? null} : null;
  } catch { return null; }
}

/**
 * How a stream is had: {how: 'torrent', infoHash, fileIndex, trackers}, {how: 'web', url, headers}, {how: 'page', url} for the
 * browser, {how: 'inside', link} for a page in the app, or {how: 'none', why}. The name and description stay as written.
 */
export function readStream(item, base) {
  if (!item || typeof item !== 'object') return null;
  const hints = item.behaviorHints ?? {}, size = Number(hints.videoSize);
  const about = {name: lines(item.name, 200), description: lines(item.description ?? item.title), group: line(hints.bingeGroup, 200), filename: line(hints.filename, 400), size: Number.isFinite(size) && size > 0 ? size : null, hash: /^[0-9a-f]{16}$/i.test(hints.videoHash) ? hints.videoHash.toLowerCase() : null,
    subtitles: readSubtitles(item.subtitles, base)};
  if (typeof item.infoHash === 'string' && /^(?:[0-9a-f]{40}|[a-z2-7]{32})$/i.test(item.infoHash.trim())) {
    const trackers = (Array.isArray(item.sources) ? item.sources : []).filter(source => typeof source === 'string' && /^tracker:/i.test(source)).map(source => source.slice(8)).filter(url => /^(?:udp|https?|wss?):\/\//i.test(url) && url.length < 500).slice(0, 60);
    return {...about, how: 'torrent', infoHash: item.infoHash.trim().toLowerCase(), fileIndex: whole(item.fileIdx), trackers};
  }
  if (typeof item.ytId === 'string' && /^[\w-]{6,20}$/.test(item.ytId)) return {...about, how: 'page', url: 'https://www.youtube.com/watch?v=' + item.ytId, site: 'YouTube'};
  if (typeof item.url === 'string' && item.url) {
    if (/^magnet:/i.test(item.url)) { const hash = /xt=urn:btih:([0-9a-f]{40}|[a-z2-7]{32})(?:&|$)/i.exec(item.url)?.[1]; return hash ? readStream({...item, url: undefined, infoHash: hash, sources: new URL(item.url).searchParams.getAll('tr').map(url => 'tracker:' + url)}, base) : null; }
    const url = webUrl(item.url, base);
    return url ? {...about, how: 'web', url, headers: headersOf(hints.proxyHeaders?.request)} : {...about, how: 'none', why: `${/^[a-z]+/i.exec(item.url)?.[0].toUpperCase() ?? 'These'} links cannot be played here.`};
  }
  for (const [key, what] of Object.entries(archives)) if (item[key]) return {...about, how: 'none', why: `${what} cannot be played here.`};
  if (typeof item.externalUrl === 'string' && item.externalUrl) {
    const link = stremioLink(item.externalUrl), url = link ? null : webUrl(item.externalUrl);
    if (link) return {...about, how: 'inside', link};
    if (url) return {...about, how: 'page', url, site: new URL(url).hostname.replace(/^www\./, '')};
  }
  // Some add-ons send notes as streams that lead nowhere, such as a film's ratings.
  return about.name || about.description ? {...about, how: 'none', why: null} : null;
}
export const readStreams = (list, base) => (Array.isArray(list) ? list : []).slice(0, 500).map(item => readStream(item, base)).filter(Boolean);

export function readSubtitles(list, base) {
  return (Array.isArray(list) ? list : []).slice(0, 500).map((item, index) => {
    let url = webUrl(item?.url, base);
    // Stremio's own server on this PC changes the encoding; here that is done after downloading the original.
    if (url && /^http:\/\/(?:127\.0\.0\.1|localhost):11470\/subtitles\.\w+$/.test(url.split('?')[0])) url = webUrl(new URL(url).searchParams.get('from'));
    return url && {id: line(item.id, 300) ?? String(index), url, language: line(item.lang, 60) ?? 'und', label: line(item.label ?? item.title, 200)};
  }).filter(Boolean);
}
