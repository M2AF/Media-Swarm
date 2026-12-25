// Internet Archive torrents always have the Archive's own web servers as a source, often the only one. WebTorrent's
// web-server support is slow with them: its first request is for the end of the file, every request goes through a
// redirect again, and retired servers named in older torrents are waited for. This connection avoids all three.
import WebConn from 'webtorrent/lib/webconn.js';

const connections = 6, quietMs = 4000, slowRate = 500; // bytes per ms
const deadMs = 20000;
const ours = /^(?:[\w-]+\.)*archive\.org$/;
export const isArchiveUrl = url => { try { return ours.test(new URL(url).hostname); } catch { return false; } };
/** Empty space between files, which torrents made since 2020 name like this. It is all zeros. */
export const isPadding = path => /(?:^|[\\/])\.(?:____padding_file|pad)[\\/]/.test(path);

class ArchiveSeed extends WebConn {
  constructor(torrent, number, places, fetcher) {
    super(`https://archive.org/download/#${number}`, torrent);
    this.places = places; this.fetcher = fetcher;
  }
  async httpRequest(pieceIndex, offset, length, callback) {
    const from = pieceIndex * this._torrent.pieceLength + offset, to = from + length;
    const parts = this._torrent.files.filter(file => file.length && file.offset < to && file.offset + file.length > from)
      .map(file => ({path: file.path.replaceAll('\\', '/'), start: Math.max(from - file.offset, 0), end: Math.min(to - file.offset, file.length)}));
    try {
      const buffers = await Promise.all(parts.map(part => isPadding(part.path) ? Buffer.alloc(part.end - part.start) : this.part(part)));
      callback(null, new Uint8Array(Buffer.concat(buffers)));
    } catch (error) { callback(error); }
  }
  /** One stretch of a file. The servers sometimes stall or trickle, so a request that goes quiet or takes too long gets a second one to race against. */
  async part(part) {
    const stop = new AbortController();
    let timer, late;
    const slow = setTimeout(() => late(), quietMs + (part.end - part.start) / slowRate);
    const second = new Promise((done, fail) => { late = () => { clearTimeout(timer); late = () => {}; this.request(part, undefined, stop.signal).then(done, fail); }; });
    const heard = () => { clearTimeout(timer); timer = setTimeout(() => late(), quietMs); };
    heard();
    const first = this.request(part, this.places.get(part.path), stop.signal, heard);
    first.catch(() => { this.places.delete(part.path); late(); });
    second.catch(() => {});
    try { return await Promise.any([first, second]); } catch (error) { throw error.errors[0]; }
    finally { late = () => {}; clearTimeout(timer); clearTimeout(slow); stop.abort(); }
  }
  async request({path, start, end}, place, stopped, heard = () => {}) {
    const giveUp = new AbortController(), signal = AbortSignal.any([stopped, giveUp.signal]), chunks = [];
    let size = 0, timer = setTimeout(() => giveUp.abort(), deadMs);
    try {
      const response = await this.fetcher(place ?? 'https://archive.org/download/' + path.split('/').map(encodeURIComponent).join('/'), {signal, headers: {range: `bytes=${start}-${end - 1}`, 'user-agent': 'MediaSwarm/0.1'}});
      if (response.status !== 206 || (response.url && !isArchiveUrl(response.url))) { await response.body?.cancel(); throw Error('The Internet Archive answered with ' + response.status); }
      if (response.url) this.places.set(path, response.url);
      for await (const chunk of response.body) {
        size += chunk.length; chunks.push(chunk); heard();
        clearTimeout(timer); timer = setTimeout(() => giveUp.abort(), deadMs);
      }
    } finally { clearTimeout(timer); }
    if (size !== end - start) throw Error('The Internet Archive sent an incomplete part.');
    return Buffer.concat(chunks);
  }
}

export function addArchiveSeeds(torrent, fetcher = fetch) {
  const places = new Map(); // file -> the server that has it
  // Anything but 0 skips WebTorrent's trial request for the last piece.
  torrent.on('wire', wire => { if (wire.type === 'webSeed') wire.downloaded ||= 1; });
  for (let i = 0; i < connections; i++) torrent.addWebSeed(new ArchiveSeed(torrent, i, places, fetcher));
}
