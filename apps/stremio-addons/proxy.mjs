// Fetches add-on pictures and web streams for the window. It listens only on this PC, and every address holds a random
// token. The window and FFmpeg never open an outside address themselves, so what they may reach is decided in one place.
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {pipeline} from 'node:stream/promises';
import {agent, guardedFetch, readBody, webUrl} from './address.mjs';

const maxPicture = 15 * 1024 * 1024, maxList = 8 * 1024 * 1024, maxPictures = 6000, maxParts = 30000;
const known = /\.(3gp|aac|avi|ac3|eac3|flac|mkv|m3u8|m4a|m4s|m4v|mpg|mov|mp2|mp3|mp4|mpeg|ogg|ogv|oga|ts|vob|vtt|wav|webm|webvtt|cmfv|cmfa|ec3|fmp4)$/i;
const listTypes = /mpegurl/i;

function pictureType(bytes) {
  const text = bytes.subarray(0, 16).toString('latin1');
  return text.startsWith('\xff\xd8\xff') ? 'image/jpeg' : text.startsWith('\x89PNG\r\n\x1a\n') ? 'image/png' : text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP' ? 'image/webp' : /^GIF8[79]a/.test(text) ? 'image/gif' : /^ftyp(?:avif|avis)/.test(text.slice(4)) ? 'image/avif' : null;
}

/** An HLS playlist with every address in it replaced by `swap(address, extension)`. */
export function rewritePlaylist(text, base, swap) {
  const parts = /#EXT-X-MAP/.test(text) ? '.m4s' : '.ts';
  let nested = false;
  return text.split(/\r?\n/).map(line => {
    if (line.startsWith('#')) {
      nested = /^#EXT-X-STREAM-INF/.test(line);
      const inside = /^#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF|RENDITION-REPORT)/.test(line) ? '.m3u8' : /^#EXT-X-KEY|^#EXT-X-SESSION-KEY/.test(line) ? '.key' : parts;
      return line.replace(/URI="([^"]*)"/g, (_, address) => { const url = webUrl(address, base); return `URI="${url ? swap(url, inside) : ''}"`; });
    }
    if (!line.trim()) return line;
    const url = webUrl(line, base), ending = nested ? '.m3u8' : parts;
    nested = false;
    return url ? swap(url, ending) : '';
  }).join('\n');
}

/**
 * A playlist of qualities with only the best one, its sound in the main language, and nothing else: FFmpeg would open
 * every quality before the first picture. Other playlists stay as they are.
 */
export function bestQuality(text) {
  const lines = text.split(/\r?\n/), value = (line, name) => new RegExp(`[:,]${name}=(?:"([^"]*)"|([^,]*))`).exec(line)?.slice(1).find(Boolean) ?? '';
  const qualities = lines.flatMap((line, i) => line.startsWith('#EXT-X-STREAM-INF') ? [{line, address: lines.slice(i + 1).find(next => next.trim() && !next.startsWith('#')), height: Number(value(line, 'RESOLUTION').split('x')[1]) || 0, rate: Number(value(line, 'BANDWIDTH')) || 0}] : []).filter(item => item.address);
  if (!qualities.length) return text;
  const best = qualities.reduce((a, b) => b.height > a.height || (b.height === a.height && b.rate > a.rate) ? b : a), group = value(best.line, 'AUDIO');
  const sounds = lines.filter(line => line.startsWith('#EXT-X-MEDIA') && value(line, 'TYPE') === 'AUDIO' && value(line, 'GROUP-ID') === group), sound = sounds.find(line => value(line, 'DEFAULT') === 'YES') ?? sounds[0];
  return ['#EXTM3U', ...lines.filter(line => /^#EXT-X-(?:VERSION|INDEPENDENT-SEGMENTS|SESSION-KEY)/.test(line)), ...(sound ? [sound] : []), best.line.replace(/,(?:SUBTITLES|CLOSED-CAPTIONS)=(?:"[^"]*"|[^,]*)/g, ''), best.address].join('\n');
}

export class AddonProxy {
  /** `reach`: {fetcher, resolve} for guardedFetch. */
  constructor({reach = {}} = {}) { this.reach = reach; this.pictures = new Map(); this.streams = new Map(); }

  async start() {
    if (!this.server) {
      this.server = createServer((req, res) => this.serve(req, res).catch(() => { if (res.headersSent) res.destroy(); else res.writeHead(502).end(); }));
      this.ready = once(this.server.listen(0, '127.0.0.1'), 'listening');
    }
    await this.ready;
    this.origin = `http://127.0.0.1:${this.server.address().port}`;
    return this;
  }

  /** An address that shows this picture. It is fetched when it is first drawn. Call start() before. */
  picture(url, local = false) {
    if (!url) return null;
    const key = (local ? 'local ' : '') + url;
    this.tokens ??= new Map();
    let token = this.tokens.get(key);
    if (!token) {
      if (this.pictures.size >= maxPictures) { const [oldest, {key}] = this.pictures.entries().next().value; this.pictures.delete(oldest); this.tokens.delete(key); }
      token = randomBytes(18).toString('hex'); this.tokens.set(key, token); this.pictures.set(token, {url, local, key});
    }
    return `${this.origin}/picture/${token}`;
  }

  /** An address that plays this web stream: {token, url, list, finalUrl}. Fails when the server refuses it. `list` tells HLS. `finalUrl` is not for the window. */
  async stream({url, headers = {}, local = false}) {
    await this.start();
    const response = await this.open({url, headers, local}, {range: 'bytes=0-1023'});
    if (!response.ok) { await response.body?.cancel(); throw Error(response.status === 404 || response.status === 410 ? 'This stream is gone. Try another one.' : `The server refused this stream (${response.status}). Try another one.`); }
    const type = response.headers.get('content-type') ?? '';
    let list = listTypes.test(type) || /\.m3u8?$/i.test(new URL(response.finalUrl).pathname);
    if (!list) { const iterator = response.body?.[Symbol.asyncIterator](), first = await iterator?.next(); list = Buffer.from(first?.value ?? []).subarray(0, 64).toString('latin1').replace(/^\xef\xbb\xbf/, '').startsWith('#EXTM3U'); await iterator?.return?.(); }
    else await response.body?.cancel();
    if (!list && /^text\/html/i.test(type)) throw Error('This address leads to a web page, not a video.');
    const token = randomBytes(24).toString('hex'), stream = {headers, local, parts: new Map(), numbers: new Map(), next: 0, aborts: new Set()};
    this.streams.set(token, stream);
    return {token, list, finalUrl: response.finalUrl, url: this.part(token, stream, url, list ? '.m3u8' : known.exec(new URL(response.finalUrl).pathname)?.[0].toLowerCase() ?? '')};
  }
  revoke(token) { const stream = this.streams.get(token); this.streams.delete(token); for (const abort of stream?.aborts ?? []) abort.abort(); }

  part(token, stream, url, ending) {
    let number = stream.numbers.get(url);
    if (number === undefined) {
      // A live channel names new parts for as long as it runs. The first address is the stream itself.
      if (stream.parts.size >= maxParts) { const old = [...stream.parts.keys()][1]; stream.numbers.delete(stream.parts.get(old)); stream.parts.delete(old); }
      number = stream.next++; stream.numbers.set(url, number); stream.parts.set(number, url);
    }
    return `${this.origin}/stream/${token}/${number}${known.exec(new URL(url).pathname)?.[0].toLowerCase() ?? ending}`;
  }
  open({url, headers, local}, own = {}, signal) { return guardedFetch(url, {...this.reach, local, signal, timeoutMs: 30000, headers: {'user-agent': agent, ...headers, ...own}}); }

  async serve(req, res) {
    const [, kind, token, name = ''] = req.url.split('/');
    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405, {allow: 'GET, HEAD'}).end();
    if (kind === 'picture' && this.pictures.has(token)) return this.servePicture(this.pictures.get(token), req, res);
    const stream = kind === 'stream' && this.streams.get(token), url = stream && stream.parts.get(parseInt(name, 10));
    if (!url) return void res.writeHead(404).end();
    const abort = new AbortController();
    stream.aborts.add(abort); res.once('close', () => { stream.aborts.delete(abort); abort.abort(); });
    const response = await this.open({...stream, url}, {...(req.headers.range && {range: req.headers.range}), 'accept-encoding': 'identity'}, abort.signal), body = response.body?.[Symbol.asyncIterator]();
    const first = response.ok && body ? (await body.next()).value : null, start = Buffer.from(first ?? []);
    if (start.subarray(0, 10).toString('latin1').replace(/^\xef\xbb\xbf/, '').startsWith('#EXTM3U')) {
      const chunks = [start];
      let size = start.length;
      for (let next; !(next = await body.next()).done;) { size += next.value.length; if (size > maxList) throw Error('The playlist is too large.'); chunks.push(next.value); }
      const text = Buffer.from(rewritePlaylist(bestQuality(Buffer.concat(chunks).toString('utf8')), response.finalUrl, (address, ending) => this.part(token, stream, address, ending)));
      return void res.writeHead(200, {'content-type': 'application/vnd.apple.mpegurl', 'content-length': text.length, 'cache-control': 'no-store'}).end(req.method === 'HEAD' ? undefined : text);
    }
    const kept = {};
    // The length is only true for bytes that were not compressed on the way.
    for (const key of ['content-type', 'content-range', 'accept-ranges', ...(response.headers.get('content-encoding') ? [] : ['content-length'])]) { const value = response.headers.get(key); if (value) kept[key] = value; }
    res.writeHead(response.status, {...kept, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff'});
    if (req.method === 'HEAD' || !body) { res.end(); return void await body?.return?.(); }
    // A player that skips closes the connection; the outside one is closed with it.
    await pipeline(async function * () { if (first) yield first; yield * {[Symbol.asyncIterator]: () => body}; }, res).catch(() => {});
  }

  async servePicture(picture, req, res) {
    const response = await guardedFetch(picture.url, {...this.reach, local: picture.local, headers: {'user-agent': agent, accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif'}});
    const bytes = response.ok ? await readBody(response, maxPicture) : (await response.body?.cancel(), null), type = bytes && pictureType(bytes);
    if (!type) return void res.writeHead(404).end();
    res.writeHead(200, {'content-type': type, 'content-length': bytes.length, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff'}).end(req.method === 'HEAD' ? undefined : bytes);
  }

  async close() {
    for (const token of [...this.streams.keys()]) this.revoke(token);
    if (!this.server) return;
    const closed = new Promise(done => this.server.close(done));
    this.server.closeAllConnections();
    await closed;
  }
}
