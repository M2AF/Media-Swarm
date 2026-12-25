// Serves torrent files to the player on this PC and, while casting, to one TV. Every address holds a random token that
// opens exactly one file, and the home-network listener answers only the TV that is being cast to.
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';

const dlnaFeatures = 'DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000', liveFeatures = 'DLNA.ORG_OP=00;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=01700000000000000000000000000000';
/** What only TVs ask for. A Chromecast reads subtitles only with leave to; Samsung TVs ask where they are. */
const tvHeaders = ({client, captions}, live = false) => client ? {'transfermode.dlna.org': 'Streaming', 'contentfeatures.dlna.org': live ? liveFeatures : dlnaFeatures, 'access-control-allow-origin': '*', ...(captions && {'captioninfo.sec': captions})} : {};
const plainAddress = address => String(address ?? '').replace(/^::ffff:/, '');

/** {start, end} for a single bytes range, null for no usable Range header, or 'invalid' when it is past the end. */
export function parseRange(header, length) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, length - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), length - 1) : length - 1;
  return start > end || start >= length ? 'invalid' : {start, end};
}

export class StreamServer {
  constructor() { this.streams = new Map(); this.listeners = new Map(); }

  /**
   * A web address for `file` ({name, length, read({start, end}) -> async iterator}); length null means "until it ends".
   * With `client` and `address` it is reachable by that TV on that network address; otherwise only from this PC.
   * `captions` is the address of its subtitles. A stream that was asked for at least once has `asked`.
   */
  async share(file, {mime = 'application/octet-stream', client = null, address = '127.0.0.1', captions = null} = {}) {
    if (client ? address === '127.0.0.1' : address !== '127.0.0.1') throw Error('Sharing outside this PC needs a TV address.');
    const port = await this.listen(address), token = randomBytes(24).toString('hex');
    this.streams.set(token, {file, mime, client, address, captions});
    return {token, url: `http://${address}:${port}/${token}/${encodeURIComponent(file.name)}`};
  }

  async revoke(token) {
    const stream = this.streams.get(token);
    this.streams.delete(token);
    if (stream?.client && ![...this.streams.values()].some(other => other.address === stream.address)) await this.unlisten(stream.address);
  }

  async listen(address) {
    let server = this.listeners.get(address);
    if (!server) {
      server = createServer((req, res) => this.serve(address, req, res).catch(() => res.destroy()));
      this.listeners.set(address, server);
      server.listening_ = once(server.listen(0, address), 'listening');
    }
    try { await server.listening_; } catch (error) { this.listeners.delete(address); throw error; }
    return server.address().port;
  }
  async unlisten(address) {
    const server = this.listeners.get(address);
    if (!server) return;
    this.listeners.delete(address);
    const closed = new Promise(done => server.close(done));
    server.closeAllConnections();
    await closed;
  }

  async serve(address, req, res) {
    const stream = this.streams.get(req.url.split('/')[1]);
    if (!stream || stream.address !== address || (stream.client && plainAddress(req.socket.remoteAddress) !== stream.client)) return void res.writeHead(404).end();
    stream.asked = true;
    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405, {allow: 'GET, HEAD'}).end();
    if (stream.file.length === null) return this.serveLive(stream, req, res);
    const {file, mime} = stream, range = parseRange(req.headers.range, file.length);
    if (range === 'invalid') return void res.writeHead(416, {'content-range': `bytes */${file.length}`}).end();
    const {start, end} = range ?? {start: 0, end: file.length - 1};
    res.writeHead(range ? 206 : 200, {
      'content-type': mime, 'content-length': end - start + 1, 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*',
      ...(range && {'content-range': `bytes ${start}-${end}/${file.length}`}),
      ...tvHeaders(stream)
    });
    if (req.method === 'HEAD' || !file.length) return void res.end();
    await this.send(file.read({start, end}), res, end - start + 1);
  }

  async serveLive(stream, req, res) {
    const {file, mime} = stream;
    res.writeHead(200, {'content-type': mime, 'accept-ranges': 'none', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*', ...tvHeaders(stream, true)});
    if (req.method === 'HEAD') return void res.end();
    await this.send(file.read({}), res);
  }

  /** Copies `source` to the response. `expected` is the promised size; sending less is reported as a broken download. */
  async send(source, res, expected = null) {
    // A skipped-away request must stop at once: its iterator keeps its pieces at top priority until it is returned.
    const iterator = source[Symbol.asyncIterator]();
    const closed = new Promise(done => res.once('close', () => done({done: true, closed: true})));
    try {
      let sent = 0;
      for (;;) {
        const next = await Promise.race([iterator.next(), closed]);
        if (next.done) break;
        sent += next.value.length;
        if (!res.write(next.value)) await Promise.race([once(res, 'drain').catch(() => {}), closed]);
      }
      if (expected === null || sent === expected) res.end(); else res.destroy();
    } finally { await iterator.return?.(); }
  }

  async close() { this.streams.clear(); await Promise.all([...this.listeners.keys()].map(address => this.unlisten(address))); }
}
