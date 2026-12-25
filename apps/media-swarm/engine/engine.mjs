// The torrent engine: look inside a torrent, download chosen files into the library, and stream any of them.
import {createHash} from 'node:crypto';
import {open, rm, stat} from 'node:fs/promises';
import WebTorrent from 'webtorrent';
import {addArchiveSeeds, isArchiveUrl} from './archive-seed.mjs';
import {insideRoot, LibraryStore, partsPathFor} from './store.mjs';
import {StreamServer} from './stream-server.mjs';
import {maxTorrentFiles, parseSource} from './torrent-id.mjs';

const types = {mkv: 'video/x-matroska', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', avi: 'video/x-msvideo', ts: 'video/mp2t',
  mp3: 'audio/mpeg', flac: 'audio/flac', m4a: 'audio/mp4', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', srt: 'application/x-subrip', vtt: 'text/vtt'};
const endBytes = 4 * 1024 * 1024;
export const mimeOf = name => types[/\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase()] ?? 'application/octet-stream';

export class MediaSwarmEngine {
  constructor({fetcher, ...options} = {}) {
    this.fetcher = fetcher; // for the Internet Archive's web servers
    this.client = new WebTorrent({maxConns: 55, ...options});
    this.items = new Map(); // info hash -> {torrent, store, root, selected}
    this.server = new StreamServer();
    this.lastError = null;
    // Errors of one torrent also arrive on the client; without a listener they would end the process.
    this.client.on('error', error => { this.lastError = error.message; });
  }

  item(infoHash) {
    const item = this.items.get(infoHash);
    if (!item) throw Error('That torrent is not open.');
    return item;
  }

  /**
   * Reads a torrent's name and file list. Nothing is downloaded or written until start().
   * `known` continues an earlier download: {root, placements, bits}. With `bits` (from bits()) only a sample is checked.
   */
  async inspect(source, {timeoutMs = 60000, known = null} = {}) {
    const parsed = await parseSource(source);
    let item = this.items.get(parsed.infoHash);
    if (!item) {
      item = {store: null, root: known?.root ?? null, selected: new Set()};
      const prepare = known && {placements: this.targets(known.root, known.placements), partsPath: partsPathFor(known.root, parsed.infoHash)};
      const archive = parsed.urlList.some(isArchiveUrl);
      if (archive) parsed.urlList = parsed.urlList.filter(url => !isArchiveUrl(url));
      this.items.set(parsed.infoHash, item);
      item.torrent = this.client.add(parsed, {deselect: true, store: LibraryStore, storeCacheSlots: 8, bitfield: known?.bits ?? undefined,
        storeOpts: {prepare, onStore: store => { item.store = store; }}});
      item.ready = new Promise((done, fail) => { item.torrent.once('ready', done); item.torrent.once('error', fail); item.torrent.once('close', () => fail(Error('The torrent was closed.'))); });
      item.ready.catch(() => {});
      if (archive) item.torrent.once('ready', () => addArchiveSeeds(item.torrent, this.fetcher));
      item.known = new Promise(done => item.torrent.once('metadata', done));
      item.torrent.on('error', error => { item.error = error.message; if (this.items.get(parsed.infoHash) === item) this.items.delete(parsed.infoHash); });
    }
    let timer;
    try {
      // Only finding the file list has a time limit; checking a large download that is already here may take minutes.
      await Promise.race([item.known, item.ready, new Promise((_, fail) => { timer = setTimeout(fail, timeoutMs, Error('Nobody sharing this torrent answered in time. It may have no active peers.')); })]);
      clearTimeout(timer);
      await item.ready;
      await item.store.prepared;
      if (item.torrent.files.length > maxTorrentFiles) throw Error('That torrent has too many files.');
    } catch (error) { await this.remove(parsed.infoHash).catch(() => {}); throw error; }
    finally { clearTimeout(timer); }
    return this.describe(parsed.infoHash);
  }

  describe(infoHash) {
    const {torrent} = this.item(infoHash);
    return {infoHash, name: torrent.name, length: torrent.length, pieceLength: torrent.pieceLength,
      files: torrent.files.map((file, index) => ({index, path: file.path.replaceAll('\\', '/'), length: file.length}))};
  }

  targets(root, placements) {
    const targets = placements.map(({fileIndex, relativePath}) => ({fileIndex, path: insideRoot(root, relativePath)}));
    if (new Set(targets.map(target => target.path.toLowerCase())).size !== targets.length) throw Error('Two files would be saved under the same name.');
    return targets;
  }

  /** The .torrent file, and which pieces are on disk: what is needed to continue this torrent later. */
  torrentFile(infoHash) { return this.item(infoHash).torrent.torrentFile; }
  bits(infoHash) { return Uint8Array.from(this.item(infoHash).torrent.bitfield?.buffer ?? []); }
  /** How complete each of `buckets` equal stretches of the chosen files is, as digits 0 to 9, in file order. */
  map(infoHash, buckets = 120) {
    const {torrent, selected} = this.item(infoHash), pieces = [];
    for (const index of [...selected].sort((a, b) => a - b)) { const file = torrent.files[index]; if (file.length) for (let i = file._startPiece; i <= file._endPiece; i++) if (pieces.at(-1) !== i) pieces.push(i); }
    return Array.from({length: buckets}, (_, bucket) => {
      const from = Math.floor(bucket * pieces.length / buckets), to = Math.max(from + 1, Math.floor((bucket + 1) * pieces.length / buckets));
      let have = 0;
      for (let i = from; i < to && i < pieces.length; i++) if (torrent.bitfield.get(pieces[i])) have++;
      return Math.floor(9 * have / (to - from));
    }).join('');
  }
  /** Checks every piece against what is on disk, and says whether all of `indexes` are complete. */
  async recheck(infoHash, indexes) {
    const {torrent} = this.item(infoHash), complete = () => indexes.every(index => torrent.files[index].done || !torrent.files[index].length);
    if (!complete()) await new Promise((done, fail) => torrent.rescanFiles(error => error ? fail(error) : done()));
    return complete();
  }
  /** Bytes per second; null means no limit. */
  setLimits({download = null, upload = null}) { this.client.throttleDownload(download ?? -1); this.client.throttleUpload(upload ?? -1); }

  /** True when the file at `path` holds this torrent's data, judged by pieces near its start, middle and end. */
  async holds(infoHash, fileIndex, path) {
    const {torrent} = this.item(infoHash), file = torrent.files[fileIndex], size = torrent.pieceLength;
    const first = Math.ceil(file.offset / size), last = Math.floor((file.offset + file.length) / size) - 1;
    if (last < first || (await stat(path).catch(() => null))?.size !== file.length) return false;
    const handle = await open(path, 'r');
    try {
      for (const index of new Set([first, (first + last) >> 1, last])) {
        const buffer = Buffer.alloc(size);
        await handle.read(buffer, 0, size, index * size - file.offset);
        if (createHash('sha1').update(buffer).digest('hex') !== torrent._hashes[index]) return false;
      }
      return true;
    } finally { await handle.close(); }
  }

  /**
   * Saves files into the library. `placements`: [{fileIndex, relativePath}].
   * `download: false` only fetches what a player asks for. `resume` continues files from an earlier run.
   */
  async start(infoHash, {root, placements, resume = false, download = true}) {
    const item = this.item(infoHash);
    if (item.root && item.root !== root) throw Error('This torrent is already saved in another folder.');
    const targets = this.targets(root, placements);
    await item.store.place(targets, {partsPath: partsPathFor(root, infoHash), resume});
    item.root = root;
    if (resume && !item.store.prepared) await new Promise((done, fail) => item.torrent.rescanFiles(error => error ? fail(error) : done()));
    if (download && targets.length === 1) this.endsFirst(item.torrent, item.torrent.files[targets[0].fileIndex]);
    for (const {fileIndex} of targets) {
      item.selected.add(fileIndex);
      if (download) item.torrent.files[fileIndex].select();
    }
  }
  /** Players read the end of a film before its beginning, so both are fetched ahead of the rest. */
  endsFirst(torrent, file) {
    if (file.done || !file.length) return;
    // The kind of selection its own streams use: an ordinary one is merged with the rest of the file and changes nothing.
    torrent._select(file._startPiece, file._startPiece, 2, null, true);
    torrent._select(Math.max(file._startPiece, file._endPiece - Math.floor(endBytes / torrent.pieceLength)), file._endPiece, 2, null, true);
  }

  /** @param {{client?: string, address?: string}} [target] the TV and this PC's address on its network */
  async stream(infoHash, fileIndex, target = {}) {
    const item = this.item(infoHash), file = item.torrent.files[fileIndex];
    if (!file) throw Error('Unknown file in this torrent.');
    if (!item.selected.has(fileIndex)) throw Error('Start this file before playing it.');
    this.endsFirst(item.torrent, file);
    return this.server.share({name: file.name, length: file.length, read: range => file[Symbol.asyncIterator](range)}, {mime: mimeOf(file.name), ...target});
  }
  stopStream(token) { return this.server.revoke(token); }

  status(infoHash) {
    const {torrent, selected, store} = this.item(infoHash);
    return {infoHash, peers: torrent.numPeers, downloadSpeed: torrent.downloadSpeed, uploadSpeed: torrent.uploadSpeed, uploaded: torrent.uploaded, received: torrent.received,
      parked: store?.slots.size ?? 0, files: [...selected].map(index => ({index, progress: torrent.files[index].progress, done: torrent.files[index].done}))};
  }

  /** Closes a torrent. Library files stay unless `deleteFiles`, which removes only files this torrent wrote. */
  async remove(infoHash, {deleteFiles = false} = {}) {
    const item = this.items.get(infoHash);
    if (!item) return;
    this.items.delete(infoHash);
    const paths = item.store?.files.map(file => file.path).filter(Boolean) ?? [];
    await new Promise(done => item.torrent.destroyed ? done() : item.torrent.destroy({destroyStore: false}, done));
    await item.store?.shut({discard: deleteFiles});
    if (deleteFiles) for (const path of paths) await rm(path, {force: true});
  }

  async close() {
    await this.server.close();
    for (const infoHash of [...this.items.keys()]) await this.remove(infoHash);
    await new Promise(done => this.client.destroy(done));
  }
}
