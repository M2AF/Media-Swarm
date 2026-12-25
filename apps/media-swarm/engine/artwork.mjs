// Finds a picture and description for a title. Covers that came with the files are preferred for music; films and shows are
// looked up by name in Cinemeta, albums in MusicBrainz and its Cover Art Archive; a frame of the video is the last
// resort. None of these need an account. Only the title, artist and year are ever sent.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {untrusted} from './playback.mjs';

const run = promisify(execFile);
const maxImage = 12 * 1024 * 1024, maxJson = 8 * 1024 * 1024;
const imageHosts = /^(?:(?:[\w-]+\.)*metahub\.space|coverartarchive\.org|(?:[\w-]+\.)*archive\.org|(?:[\w-]+\.)*dzcdn\.net|(?:[\w-]+\.)*mzstatic\.com)$/;
const agent = 'MediaSwarm/0.1';

export const normal = text => String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' and ').replace(/^(?:the|a|an) /, '').replace(/[^\p{L}\p{N}]+/gu, '');
const entities = {amp: '&', apos: "'", quot: '"', lt: '<', gt: '>', '#39': "'"};
const plain = (text, max) => typeof text === 'string' && text.trim() ? text.replace(/&(amp|apos|quot|lt|gt|#39);/g, (_, name) => entities[name]).replace(/\s+/g, ' ').trim().slice(0, max) : null;
const yearOf = text => Number(/^\d{4}/.exec(String(text ?? ''))?.[0]) || null;

/** 'jpg', 'png' or 'webp' by the first bytes, whatever the server or file name claims. */
export function imageType(bytes) {
  const at = (offset, text) => Buffer.from(bytes.subarray(offset, offset + text.length)).toString('latin1') === text;
  return at(0, '\xff\xd8\xff') ? 'jpg' : at(0, '\x89PNG\r\n\x1a\n') ? 'png' : at(0, 'RIFF') && at(8, 'WEBP') ? 'webp' : null;
}
async function body(response, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) { size += chunk.length; if (size > max) throw Error('The answer is too large.'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}

export class ArtworkSources {
  constructor({fetcher = fetch, ffmpeg = 'ffmpeg', wait = ms => new Promise(done => setTimeout(done, ms))} = {}) { Object.assign(this, {fetcher, ffmpeg, wait}); this.musicTurn = Promise.resolve(); }

  async json(url) {
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        let target = url;
        for (let hop = 0; hop < 5; hop++) {
          const response = await this.fetcher(target, {redirect: 'manual', signal: AbortSignal.timeout(20000), headers: {accept: 'application/json', 'user-agent': agent}});
          if (response.status >= 300 && response.status < 400) {
            const next = response.headers?.get?.('location');
            await response.body?.cancel();
            if (!next) throw Error('The artwork service returned an empty redirect.');
            const resolved = new URL(next, target);
            if (resolved.protocol !== 'https:' || !/(?:^|\.)(?:strem\.io|musicbrainz\.org)$/i.test(resolved.hostname)) throw Error('The artwork service redirected to an unexpected address.');
            target = resolved.href;
            continue;
          }
          if (!response.ok) {
            await response.body?.cancel();
            const err = Object.assign(Error(`The artwork service answered with an error (${response.status}).`), {status: response.status});
            if ([429, 502, 503, 504].includes(response.status) && attempt < 2) throw Object.assign(err, {retryable: true});
            throw err;
          }
          return JSON.parse((await body(response, maxJson)).toString('utf8'));
        }
        throw Error('The artwork service redirected too many times.');
      } catch (error) {
        lastError = error;
        const transient = error.retryable || (!error.status && /fetch failed|timeout|abort|ECONNRESET|ETIMEDOUT/i.test(error.message ?? ''));
        if (!transient || attempt >= 2) throw error;
        await this.wait(600 * (attempt + 1));
      }
    }
    throw lastError;
  }
  /** Image bytes, or null when the service has none. */
  async image(url) {
    for (let hop = 0; hop < 5; hop++) {
      const {protocol, hostname} = new URL(url);
      // Cover Art Archive redirects to plain http addresses of the same archive.
      if (!/^https?:$/.test(protocol) || !imageHosts.test(hostname)) throw Error('The picture is on an unexpected address.');
      const response = await this.fetcher(url.replace(/^http:/, 'https:'), {redirect: 'manual', signal: AbortSignal.timeout(20000), headers: {'user-agent': agent}});
      if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); url = new URL(response.headers.get('location') ?? '', url).href; continue; }
      if (response.status === 404) { await response.body?.cancel(); return null; }
      if (!response.ok) { await response.body?.cancel(); throw Error(`The picture could not be loaded (${response.status}).`); }
      const bytes = await body(response, maxImage);
      return imageType(bytes) ? bytes : null;
    }
    return null;
  }

  /** MusicBrainz allows one request a second and is often busy, so requests wait their turn and are repeated. */
  music(path) {
    const result = this.musicTurn.then(async () => {
      for (let attempt = 1; ; attempt++) {
        try { return await this.json('https://musicbrainz.org/ws/2/' + path); } catch (error) { if (error.status !== 503 || attempt >= 5) throw error; await this.wait(1200 * attempt); }
      }
    });
    this.musicTurn = result.catch(() => {}).then(() => this.wait(1100));
    return result;
  }

  /** What the services know under this name: [{id, name, year, artist}], best known first. */
  async search(type, {title, artist}) {
    if (type === 'music') {
      const quoted = text => `"${text.replace(/[\\"]/g, ' ')}"`, query = `releasegroup:${quoted(title)}` + (artist ? ` AND artist:${quoted(artist)}` : '');
      const found = await this.music(`release-group/?query=${encodeURIComponent(query)}&fmt=json&limit=10`);
      return (found['release-groups'] ?? []).filter(item => /^[0-9a-f-]{36}$/.test(item.id)).map(item => ({id: item.id, name: plain(item.title, 200) ?? '', year: yearOf(item['first-release-date']),
        artist: plain((item['artist-credit'] ?? []).map(credit => credit.name + (credit.joinphrase ?? '')).join(''), 200)}));
    }
    const found = await this.json(`https://v3-cinemeta.strem.io/catalog/${type === 'tv' ? 'series' : 'movie'}/top/search=${encodeURIComponent(title)}.json`);
    return (Array.isArray(found.metas) ? found.metas : []).filter(item => /^tt\d+$/.test(item?.id)).slice(0, 20).map(item => ({id: item.id, name: plain(item.name, 200) ?? '', year: yearOf(item.releaseInfo), artist: null}));
  }
  /** Popular, New, or Featured Cinemeta catalog for the Discover feed, with optional genre and pagination. */
  async catalog(type, name = 'top', {genre = '', skip = 0} = {}) {
    if (type === 'music') return [];
    const extras = [];
    if (genre) extras.push(`genre=${encodeURIComponent(genre)}`);
    if (skip > 0) extras.push(`skip=${Math.floor(skip)}`);
    const suffix = extras.length ? `/${extras.join('&')}` : '';
    const found = await this.json(`https://v3-cinemeta.strem.io/catalog/${type === 'tv' ? 'series' : 'movie'}/${name}${suffix}.json`);
    return (Array.isArray(found.metas) ? found.metas : []).filter(item => /^tt\d+$/.test(item?.id)).slice(0, 60).map(item => ({id: item.id, name: plain(item.name, 200) ?? '', year: yearOf(item.releaseInfo), artist: null}));
  }
  /** The entry with this exact name, and this year or the ones next to it when it is known. Never a near miss. */
  async match(type, {title, year, artist}) {
    const found = (await this.search(type, {title, artist})).filter(item => normal(item.name) === normal(title) && normal(title) && (type !== 'music' || normal(item.artist) === normal(artist)));
    if (!year || type === 'music') return found.find(item => year && item.year === year) ?? found[0] ?? null;
    return found.find(item => item.year === year) ?? found.find(item => item.year && Math.abs(item.year - year) === 1) ?? null;
  }
  posterUrl(type, id, small = false) { return type === 'music' ? `https://coverartarchive.org/release-group/${id}/front-${small ? 250 : 500}` : `https://images.metahub.space/poster/${small ? 'small' : 'medium'}/${id}/img`; }
  backdropUrl(id) { return `https://images.metahub.space/background/medium/${id}/img`; }

  /** Description and episode names of a film or show. */
  async describe(type, id) {
    if (type === 'music') return {};
    const {meta = {}} = await this.json(`https://v3-cinemeta.strem.io/meta/${type === 'tv' ? 'series' : 'movie'}/${id}.json`), episodes = {};
    if (type === 'tv') for (const video of Array.isArray(meta.videos) ? meta.videos.slice(0, 5000) : []) { const name = plain(video?.name, 200); if (name && Number.isInteger(video.season) && Number.isInteger(video.episode)) episodes[`${video.season}:${video.episode}`] = name; }
    return {overview: plain(meta.description, 1500), genres: (Array.isArray(meta.genres) ? meta.genres : []).map(name => plain(name, 40)).filter(Boolean).slice(0, 4), runtime: type === 'movie' ? plain(meta.runtime, 20) : null, year: yearOf(meta.releaseInfo), episodes};
  }

  /** A JPEG of the picture at `seconds`, or of the cover stored inside a song. */
  async frame(url, {seconds = null, width = 640} = {}) {
    const {stdout} = await run(this.ffmpeg, ['-v', 'error', '-nostdin', ...(seconds === null ? [] : ['-ss', String(seconds)]), ...untrusted, '-i', url, '-map', seconds === null ? '0:v:0' : '0:V:0', '-frames:v', '1',
      '-vf', `scale='min(${width},iw)':-2`, '-c:v', 'mjpeg', '-q:v', '3', '-pix_fmt', 'yuvj420p', '-f', 'image2pipe', 'pipe:1'], {windowsHide: true, timeout: 30000, encoding: 'buffer', maxBuffer: maxImage});
    return imageType(stdout) ? stdout : null;
  }
}
