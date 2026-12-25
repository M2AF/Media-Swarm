// The Internet Archive's search and item records, and what can be said about the quality of a file from them.
import {extname} from 'node:path';
import {isArchiveUrl, isPadding} from './archive-seed.mjs';

const maxAnswer = 12 * 1024 * 1024, atOnce = 3, remembered = 200;
const identifier = /^[\w][\w.@-]{1,120}$/;
const list = value => value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
const text = value => list(value).filter(part => typeof part === 'string' || typeof part === 'number').join(', ').replace(/\s+/g, ' ').trim();
/** Words of a name, made safe for the Archive's query language. */
export const words = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter(word => word && !/^(?:and|or|not|to)$/i.test(word)).slice(0, 12);

export class Archive {
  constructor({fetcher = fetch, wait = ms => new Promise(done => setTimeout(done, ms))} = {}) { Object.assign(this, {fetcher, wait}); this.busy = 0; this.queue = []; this.items = new Map(); }
  async turn(task) {
    if (this.busy >= atOnce) await new Promise(done => this.queue.push(done)); else this.busy++;
    try { return await task(); } finally { const next = this.queue.shift(); if (next) next(); else this.busy--; }
  }
  /** Its search now and then answers without results when it is busy, so an unusable answer is asked for again. */
  json(url, usable) {
    return this.turn(async () => {
      for (let attempt = 1; ; attempt++) {
        try {
          const response = await this.fetcher(url, {signal: AbortSignal.timeout(20000), headers: {accept: 'application/json', 'user-agent': 'MediaSwarm/0.1'}});
          if (!response.ok || (response.url && !isArchiveUrl(response.url))) { await response.body?.cancel(); throw Error(String(response.status)); }
          const chunks = [];
          let size = 0;
          for await (const chunk of response.body) { size += chunk.length; if (size > maxAnswer) throw Error('too large'); chunks.push(chunk); }
          const answer = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!usable(answer)) throw Error('unusable');
          return answer;
        } catch (error) { if (attempt === 3) throw Error('The Internet Archive did not answer. Try again in a moment.', {cause: error}); await this.wait(900 * attempt); }
      }
    });
  }
  /** Items with a torrent that match a query, most downloaded first. */
  async find(query, rows = 50) {
    const url = new URL('https://archive.org/advancedsearch.php');
    for (const [key, value] of [['q', `(${query}) AND format:"Archive BitTorrent" AND NOT collection:stream_only`], ['rows', String(rows)], ['output', 'json'], ['sort[]', 'downloads desc'],
      ...['identifier', 'title', 'creator', 'date', 'year', 'downloads', 'avg_rating', 'licenseurl'].map(name => ['fl[]', name])]) url.searchParams.append(key, value);
    const {response} = await this.json(url.href, answer => Array.isArray(answer?.response?.docs));
    return response.docs.filter(item => identifier.test(item.identifier)).map(item => ({id: item.identifier, title: text(item.title).slice(0, 300), creator: text(item.creator).slice(0, 200), date: /^\d{4}-\d\d-\d\d/.exec(text(item.date))?.[0] ?? null,
      year: Number(/^\d{4}/.exec(text(item.year) || text(item.date))?.[0]) || null, downloads: Number(item.downloads) || 0, rating: Number(item.avg_rating) || 0}));
  }
  /** One item with the files that can be had through its torrent. */
  async item(id) {
    if (!identifier.test(id)) throw Error('Unknown item.');
    if (this.items.has(id)) return this.items.get(id);
    const {metadata, files} = await this.json('https://archive.org/metadata/' + id, answer => answer && typeof answer === 'object');
    if (!metadata || !Array.isArray(files)) throw Error('That is no longer on the Internet Archive.');
    const item = {id, title: text(metadata.title).slice(0, 300), creator: text(metadata.creator).slice(0, 200), venue: text(metadata.venue).slice(0, 200), place: text(metadata.coverage).slice(0, 200), source: text(metadata.source).slice(0, 300),
      about: text(metadata.description).replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|#160);/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim().slice(0, 1200), licence: licenceName(text(metadata.licenseurl)),
      torrent: files.find(file => /_archive\.torrent$/.test(file?.name ?? ''))?.name ?? null,
      files: files.filter(file => typeof file?.name === 'string' && file.private !== 'true' && Number(file.size) > 0 && !isPadding(file.name)).slice(0, 20000)
        .map(file => ({name: file.name, format: text(file.format), size: Number(file.size), seconds: seconds(file.length), width: Number(file.width) || null, height: Number(file.height) || null, title: text(file.title).slice(0, 200), track: Number(/^\d+/.exec(text(file.track))?.[0]) || null}))};
    if (!item.torrent) throw Error('The Internet Archive has no torrent for that.');
    if (this.items.size >= remembered) this.items.delete(this.items.keys().next().value);
    this.items.set(id, item);
    return item;
  }
  torrentUrl(item) { return `https://archive.org/download/${item.id}/${encodeURIComponent(item.torrent)}`; }
  pictureUrl(id) { return `https://archive.org/services/img/${id}`; }
}

/** Recordings without a photo get a drawing of their sound waves: a grey picture of 180 by 45 dots. */
export function isWave(bytes) {
  for (let at = 2; bytes[0] === 0xff && bytes[1] === 0xd8 && at + 9 < bytes.length && bytes[at] === 0xff; at += 2 + bytes.readUInt16BE(at + 2)) {
    if (bytes[at + 1] >= 0xc0 && bytes[at + 1] <= 0xc2) return bytes[at + 9] === 1 && bytes.readUInt16BE(at + 7) >= 3 * bytes.readUInt16BE(at + 5);
  }
  return false;
}

/** '91:44', '1:31:44' or '5504.57' */
function seconds(value) { const parts = text(value).split(':').map(Number); return parts.length && parts.every(Number.isFinite) ? parts.reduce((sum, part) => sum * 60 + part, 0) || null : null; }
export function licenceName(url) {
  if (/publicdomain\/zero/.test(url)) return 'CC0';
  if (/publicdomain/.test(url)) return 'Public domain';
  const match = /creativecommons\.org\/licenses\/([a-z-]+)\/([\d.]+)/.exec(url);
  return match ? `CC ${match[1].toUpperCase()} ${match[2]}` : null;
}

// ---- Films ----
const video = {'.mp4': 10, '.m4v': 10, '.mkv': 10, '.webm': 8, '.mov': 6, '.avi': 0, '.mpg': 0, '.mpeg': 0, '.ts': 0, '.m2ts': 0, '.ogv': -15, '.wmv': -5, '.divx': 0};
const tooMuch = 40; // and above this a file is only a waste of space
const streamable = 6; // Mbit/s the Archive's servers can usually keep up with
const label = height => height ? (height >= 1000 ? '1080p' : height >= 700 ? '720p' : height >= 460 ? '480p' : height >= 340 ? '360p' : height + 'p') : null;
const dubbed = /\b(?:espa[nñ]ol|castellano|latino|vose?|subtitulos|subtitulad[ao]|doblad[ao]|fran[cç]ais|vf|vostfr|deutsch|italiano|ita|portugu[eê]s|legendado|dublado|russian|hindi)\b/i;

/** The useful video files of an item, best to watch first: [{name, size, height, quality, smooth, direct, score}]. */
export function filmFiles(item, {minutes = null, downloads = 0} = {}) {
  const files = item.files.filter(file => extname(file.name).toLowerCase() in video).map(file => {
    const mbps = file.seconds ? file.size * 8 / file.seconds / 1e6 : null, height = file.height, from = extname(file.name).toLowerCase();
    // A widescreen film has fewer lines than its name says, so the width counts too.
    const lines = height ? Math.max(height, Math.round((file.width ?? 0) * 9 / 16)) : null;
    let score = lines ? 20 * Math.log2(Math.min(lines, 1080) / 240) : 5;
    score += video[from] + 2 * Math.log10(1 + downloads);
    if (mbps > streamable) score -= Math.min(50, 3 * (mbps - streamable));
    if (/^512kb/i.test(file.format)) score -= 10;
    if (/colou?ri[sz]ed/i.test(item.title + file.title + file.name)) score -= 15;
    if (dubbed.test(item.title + ' ' + file.name.replace(/[_.]/g, ' '))) score -= 25;
    return {name: file.name, size: file.size, seconds: file.seconds, lines, quality: label(lines), smooth: mbps === null ? null : mbps <= streamable * 1.5, direct: ['.mp4', '.m4v', '.mkv', '.webm'].includes(from), type: from.slice(1).toUpperCase(), score};
  });
  const sane = files.filter(file => !file.seconds || file.size * 8 / file.seconds / 1e6 <= tooMuch);
  // Trailers, samples and films cut in parts are left out when the length of the film is known.
  const whole = minutes && sane.filter(file => !file.seconds || (file.seconds > minutes * 60 * 0.6 && file.seconds < minutes * 60 * 1.6));
  return (whole || sane).sort((a, b) => b.score - a.score);
}

// ---- Music ----
const audio = [[/^24bit flac/i, 'FLAC, 24 bit', 34], [/flac$/i, 'FLAC', 40], [/^(?:vbr|320kbps) mp3/i, 'MP3', 30], [/^(?:256|192|160|128)kbps mp3|^mp3$/i, 'MP3', 22], [/ogg vorbis/i, 'Ogg', 14], [/^64kbps mp3/i, 'MP3, low quality', 0]];
export function recording(item) {
  const all = `${item.id} ${item.source}`.toLowerCase();
  return /\bmtx\b|matrix/.test(all) ? ['Soundboard and audience mix', 6] : /\bsbd\b|soundboard/.test(all) ? ['Soundboard', 6] : /\baud\b|audience|akg|schoeps|neumann|nak\d|sennheiser/.test(all) ? ['Audience recording', 0] : [null, 0];
}
const natural = new Intl.Collator('en', {numeric: true});
/** The formats an album or concert can be had in, best first: [{name, files: [{name, disc, track, title}], size, score}]. */
export function musicFormats(item, {downloads = 0, rating = 0} = {}) {
  const found = new Map();
  for (const file of item.files) {
    const kind = audio.find(([pattern]) => pattern.test(file.format));
    if (!kind) continue;
    if (!found.has(kind[1])) found.set(kind[1], {name: kind[1], score: kind[2] + recording(item)[1] + 2 * rating + 2 * Math.log10(1 + downloads), files: []});
    found.get(kind[1]).files.push(file);
  }
  const most = Math.max(0, ...[...found.values()].map(format => format.files.length));
  const titles = new Map(item.files.filter(file => file.title).map(file => [file.name.replace(/\.[^.]*$/, ''), file]));
  return [...found.values()].filter(format => format.files.length >= most * 0.7).map(format => ({...format, size: format.files.reduce((sum, file) => sum + file.size, 0), files: format.files.sort((a, b) => natural.compare(a.name, b.name)).map((file, i) => {
    const base = file.name.replace(/\.[^.]*$/, ''), named = file.title ? file : titles.get(base), disc = /(?:^|[^a-z])d(?:isc|isk)?[ _-]?(\d{1,2})[ _-]?t(?:rack)?[ _-]?\d/i.exec(base);
    return {name: file.name, size: file.size, seconds: file.seconds, disc: disc ? Number(disc[1]) : null, track: i + 1, title: named?.title || base.split('/').at(-1).replace(/^\d{1,3}[ ._-]+/, '').replace(/_/g, ' ')};
  })})).sort((a, b) => b.score - a.score);
}
