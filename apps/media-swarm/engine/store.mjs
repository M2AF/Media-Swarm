// Where a torrent's pieces live on disk (abstract-chunk-store API, as WebTorrent expects).
//
// Files are written under their final library names, so nothing is renamed and finished files keep seeding. Two things
// never reach the library: pieces of files the user did not select, and pieces far past what is written so far. Windows
// fills the gap with zeros first (about 16 s for 2 GB on NTFS and exFAT alike), and players read the end of a file
// before they start. Both kinds are appended to one side file ("parts") and copied over once the file has grown to them.
import {mkdir, open, rm, rmdir, stat} from 'node:fs/promises';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';

const headerBytes = 8;
const magic = 0x4d535731; // "MSW1"
export const maxGap = 16 * 1024 * 1024;

/** `relativePath` inside `root`, or an error. The library planner makes these names; this is the last check on them. */
export function insideRoot(root, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath || isAbsolute(relativePath) || /[\0:]/.test(relativePath)) throw Error('Invalid library path.');
  const base = resolve(root), path = resolve(base, relativePath), back = relative(base, path);
  if (!back || back === '..' || back.startsWith('..' + sep) || isAbsolute(back)) throw Error('A file would be saved outside the library folder.');
  return path;
}

async function readFull(handle, length, position) {
  const buffer = Buffer.allocUnsafe(length);
  let done = 0;
  while (done < length) {
    const {bytesRead} = await handle.read(buffer, done, length - done, position + done);
    if (!bytesRead) throw Error('That part of the file is not on disk yet.');
    done += bytesRead;
  }
  return buffer;
}
async function writeFull(handle, buffer, position) {
  let done = 0;
  while (done < buffer.length) done += (await handle.write(buffer, done, buffer.length - done, position + done)).bytesWritten;
}

export class LibraryStore {
  /** WebTorrent constructs this itself; `storeOpts.onStore` hands the instance back to the engine. */
  constructor(chunkLength, {files, length, onStore, prepare}) {
    this.chunkLength = chunkLength;
    this.length = length;
    this.files = files.map(file => ({offset: file.offset, length: file.length, path: null, handle: null, size: 0}));
    this.parts = null; this.partsPath = null;
    this.slots = new Map(); // piece index -> {slot, readers, freed}
    this.free = []; this.slotCount = 0;
    this.queue = Promise.resolve();
    this.closed = false;
    // Files of a torrent that is being continued are opened before WebTorrent checks what is already there.
    this.prepared = prepare ? this.place(prepare.placements, {partsPath: prepare.partsPath, resume: true}) : null;
    this.prepared?.catch(() => {}); // the engine reports it
    onStore?.(this);
  }

  pieceLength(index) { return Math.min(this.chunkLength, this.length - index * this.chunkLength); }

  /** The stretches of files that piece `index` covers. */
  segments(index) {
    const start = index * this.chunkLength, end = start + this.pieceLength(index), found = [];
    let low = 0, high = this.files.length - 1;
    while (low < high) { const mid = (low + high) >> 1; if (this.files[mid].offset + this.files[mid].length <= start) low = mid + 1; else high = mid; }
    for (let i = low; i < this.files.length && this.files[i].offset < end; i++) {
      const file = this.files[i], from = Math.max(start, file.offset), to = Math.min(end, file.offset + file.length);
      if (to > from) found.push({file, from: from - start, to: to - start, at: from - file.offset});
    }
    return found;
  }

  /** Runs disk changes one after another, so a file's size and the parts slots always match what is on disk. */
  serial(task) {
    const result = this.queue.then(task);
    this.queue = result.catch(() => {});
    return result;
  }

  /**
   * Chooses where files go: `placements` is [{fileIndex, path}] with absolute paths. Files left out stay in the parts
   * file. Without `resume`, a file that already exists is never opened, so nothing of the user's can be overwritten.
   */
  place(placements, {partsPath, resume = false}) {
    return this.serial(async () => {
      if (this.closed) throw Error('Storage is closed.');
      if (this.partsPath && this.partsPath !== partsPath) throw Error('This torrent already has a library folder.');
      const opened = [];
      try {
        for (const {fileIndex, path} of placements) {
          const file = this.files[fileIndex];
          if (!file) throw Error('Unknown file in this torrent.');
          if (file.path === path) continue;
          if (file.path) throw Error('That file already has a place in the library.');
          await mkdir(dirname(path), {recursive: true});
          let handle, created = true;
          try { handle = await open(path, 'wx+'); } catch (error) {
            if (error.code !== 'EEXIST') throw error;
            if (!resume) throw Object.assign(Error('A file with that name is already in the library: ' + path), {code: 'EEXIST'});
            handle = await open(path, 'r+'); created = false;
          }
          const item = {file, handle, path, created, size: (await handle.stat()).size};
          opened.push(item);
          if (item.size > file.length) throw Error('The file in the library is not from this torrent: ' + path);
        }
        if (!this.parts) await this.openParts(partsPath, resume);
      } catch (error) {
        for (const item of opened) { await item.handle.close(); if (item.created) await rm(item.path, {force: true}); }
        throw error;
      }
      for (const {file, handle, path, size} of opened) Object.assign(file, {handle, path, size});
      await this.drain();
    });
  }

  async openParts(path, resume) {
    await mkdir(dirname(path), {recursive: true});
    this.parts = await open(path, resume && await stat(path).catch(() => null) ? 'r+' : 'w+');
    this.partsPath = path;
    const stride = headerBytes + this.chunkLength;
    this.slotCount = Math.ceil((await this.parts.stat()).size / stride);
    for (let slot = 0; slot < this.slotCount; slot++) {
      const header = await readFull(this.parts, headerBytes, slot * stride).catch(() => null);
      const index = header?.readUInt32BE(0) === magic ? header.readUInt32BE(4) : -1;
      // WebTorrent checks every piece against its hash after a restart, so a torn slot is simply downloaded again.
      if (index >= 0 && index * this.chunkLength < this.length && !this.slots.has(index)) this.slots.set(index, {slot, readers: 0});
      else this.free.push(slot);
    }
  }

  writable({file, at}) { return Boolean(file.handle) && at <= file.size + maxGap; }
  async writeSegment({file, from, to, at}, buffer) {
    await writeFull(file.handle, buffer.subarray(from, to), at);
    file.size = Math.max(file.size, at + to - from);
  }

  async putPiece(index, buffer) {
    if (this.closed) throw Error('Storage is closed.');
    if (!this.parts) throw Error('Choose where to save this torrent first.');
    if (buffer.length !== this.pieceLength(index)) throw Error('Unexpected piece length.');
    const waiting = [];
    let grew = false;
    for (const segment of this.segments(index)) {
      if (!this.writable(segment)) { waiting.push(segment); continue; }
      await this.writeSegment(segment, buffer); grew = true;
    }
    if (waiting.length && !this.slots.has(index)) {
      const slot = this.free.pop() ?? this.slotCount++, header = Buffer.alloc(headerBytes);
      header.writeUInt32BE(magic, 0); header.writeUInt32BE(index, 4);
      const position = slot * (headerBytes + this.chunkLength);
      // The header goes last: a slot is only valid once its data is there.
      await writeFull(this.parts, buffer, position + headerBytes);
      await writeFull(this.parts, header, position);
      this.slots.set(index, {slot, readers: 0});
    }
    if (grew) this.scheduleDrain();
  }

  /** Copies parked pieces into place in small turns, so new pieces are not held up behind a large backlog. */
  scheduleDrain() {
    if (this.draining || !this.slots.size) return;
    this.draining = true;
    this.serial(() => this.closed ? false : this.drain(8)).then(more => { this.draining = false; if (more) this.scheduleDrain(); }, () => { this.draining = false; });
  }
  async drain(limit = Infinity) {
    let moved = 0;
    for (const index of [...this.slots.keys()].sort((a, b) => a - b)) {
      const segments = this.segments(index);
      if (!segments.every(segment => this.writable(segment))) continue;
      if (moved++ >= limit) return true;
      const entry = this.slots.get(index), position = entry.slot * (headerBytes + this.chunkLength);
      const buffer = await readFull(this.parts, this.pieceLength(index), position + headerBytes).catch(() => null);
      if (buffer) for (const segment of segments) await this.writeSegment(segment, buffer);
      this.slots.delete(index);
      await writeFull(this.parts, Buffer.alloc(headerBytes), position);
      if (entry.readers) entry.freed = true; else this.free.push(entry.slot);
    }
    // Every slot is free, and none is still being read.
    if (this.slotCount && this.free.length === this.slotCount) { await this.parts.truncate(0); this.slotCount = 0; this.free = []; }
    return false;
  }

  async getPiece(index, {offset = 0, length = this.pieceLength(index) - offset} = {}) {
    await this.prepared;
    if (this.closed) throw Error('Storage is closed.');
    if (offset < 0 || length < 0 || offset + length > this.pieceLength(index)) throw Error('Invalid offset and/or length.');
    const parked = this.slots.get(index);
    if (parked) {
      parked.readers++;
      try { return await readFull(this.parts, length, parked.slot * (headerBytes + this.chunkLength) + headerBytes + offset); }
      finally { if (!--parked.readers && parked.freed) this.free.push(parked.slot); }
    }
    const pieces = [];
    for (const {file, from, to, at} of this.segments(index)) {
      const start = Math.max(from, offset), end = Math.min(to, offset + length);
      if (end <= start) continue;
      if (!file.handle) throw Error('That part of the file is not on disk yet.');
      pieces.push(await readFull(file.handle, end - start, at + start - from));
    }
    return pieces.length === 1 ? pieces[0] : Buffer.concat(pieces);
  }

  /** Closes everything. The parts file is deleted when it holds nothing that is still needed, or with `discard`. */
  async shut({discard = false} = {}) {
    this.closed = true;
    this.shutting ??= (async () => {
      await this.queue;
      for (const file of this.files) await file.handle?.close().catch(() => {});
      await this.parts?.close().catch(() => {});
    })();
    await this.shutting;
    if (!this.partsPath || (!discard && this.slots.size)) return;
    await rm(this.partsPath, {force: true});
    await rmdir(dirname(this.partsPath)).catch(() => {}); // stays while other torrents use it
  }

  put(index, buffer, callback = () => {}) { this.serial(() => this.putPiece(index, buffer)).then(() => callback(null), callback); }
  get(index, options, callback) {
    if (typeof options === 'function') { callback = options; options = undefined; }
    this.getPiece(index, options ?? undefined).then(buffer => callback(null, buffer), callback);
  }
  close(callback = () => {}) { this.shut().then(() => callback(null), callback); }
  /** WebTorrent calls this only when asked to delete a torrent's data; library files are removed by the engine instead. */
  destroy(callback = () => {}) { this.shut({discard: true}).then(() => callback(null), callback); }
}

export const partsPathFor = (root, infoHash) => join(root, '.media-swarm', infoHash + '.parts');
