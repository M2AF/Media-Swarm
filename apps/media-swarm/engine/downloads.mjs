// The download list: adds torrents to the library, remembers them between runs, and applies speed and seeding limits.
import {createReadStream} from 'node:fs';
import {mkdir, readFile, rename, rm, rmdir, stat, statfs, writeFile} from 'node:fs/promises';
import {basename, dirname, extname, isAbsolute, join, resolve} from 'node:path';
import {classifyTorrent} from '../library/index.mjs';
import {sanitizeSegment} from '../library/path-safety.mjs';
import {describeContents, kindOf, planLibrary} from './contents.mjs';
import {MediaSwarmEngine, mimeOf} from './engine.mjs';
import {convertedFile, defaultAudioTrack, pickEncoder, pickToneMapper, pictureStart, playbackPlan, probe} from './playback.mjs';
import {insideRoot, partsPathFor} from './store.mjs';
import {fetchTorrent, parseSource} from './torrent-id.mjs';
import {WatchHistory} from './watch.mjs';

const defaults = {root: null, downloadLimit: null, uploadLimit: null, seedRatio: 1, onlineArtwork: true, saveTorrentFiles: true, torrentFolder: null, deleteAfterStream: true, toneMap: false};
const spareBytes = 512 * 1024 * 1024; // left free on the drive

async function writeAtomic(path, data) {
  const temp = path + '.tmp';
  await writeFile(temp, data);
  await rename(temp, path);
}

export function cleanSettings(input, before = defaults) {
  const settings = {...before}, limit = value => value === null || (Number.isFinite(value) && value >= 1024) ? value : undefined;
  if ('root' in input) { if (input.root !== null && !(typeof input.root === 'string' && isAbsolute(input.root))) throw Error('Choose a library folder.'); settings.root = input.root; }
  for (const key of ['downloadLimit', 'uploadLimit']) if (key in input) { const value = limit(input[key]); if (value === undefined) throw Error('Speed limits must be at least 1 KB/s, or off.'); settings[key] = value; }
  if ('seedRatio' in input) { const ratio = input.seedRatio; if (ratio !== null && !(Number.isFinite(ratio) && ratio >= 0 && ratio <= 100)) throw Error('Choose a sharing limit from 0 to 100, or no limit.'); settings.seedRatio = ratio; }
  if ('onlineArtwork' in input) settings.onlineArtwork = input.onlineArtwork === true;
  if ('saveTorrentFiles' in input) settings.saveTorrentFiles = input.saveTorrentFiles === true;
  if ('deleteAfterStream' in input) settings.deleteAfterStream = input.deleteAfterStream === true;
  if ('toneMap' in input) settings.toneMap = input.toneMap === true;
  if ('torrentFolder' in input) { if (input.torrentFolder !== null && !(typeof input.torrentFolder === 'string' && isAbsolute(input.torrentFolder))) throw Error('Choose a torrent files folder.'); settings.torrentFolder = input.torrentFolder; }
  return settings;
}

export class Downloads {
  constructor({data, options = {}, onChange = () => {}, tickMs = 1000, tools = {}}) {
    Object.assign(this, {data, onChange, tickMs, tools});
    this.engine = new MediaSwarmEngine(options);
    this.settings = {...defaults};
    this.items = new Map(); // info hash -> saved item, plus the live-only fields listed in saved()
    this.previews = new Map(); // info hash -> torrent description, for torrents on the add screen
    this.playing = new Map(); // player token -> {infoHash, root, path, kind, tokens}
    this.watch = new WatchHistory(join(data, 'watched.json'));
    this.media = new Map(); // file -> what FFmpeg says is in it
    this.kindOf = kindOf;
    this.onLibrary = () => {}; // files came, went or finished
    this.onStopped = () => {}; // a player closed
    this.tv = null; // the Caster, which plays on a TV instead of in the window
    this.queues = new Map();
    this.savingBits = new Map(); // info hash -> its latest save
  }

  // ---- Saved state ----
  file(infoHash, ext) { return join(this.data, 'torrents', infoHash + ext); }
  async load() {
    await mkdir(join(this.data, 'torrents'), {recursive: true});
    await this.watch.load();
    let state = null;
    const path = join(this.data, 'downloads.json');
    try { state = JSON.parse(await readFile(path, 'utf8')); } catch (error) {
      // Keep an unreadable list for recovery instead of overwriting it on the next save.
      if (error.code !== 'ENOENT') await rename(path, path + '.damaged-' + Date.now()).catch(() => {});
    }
    try { this.settings = cleanSettings(state?.settings ?? {}); } catch { /* defaults */ }
    this.engine.setLimits({download: this.settings.downloadLimit, upload: this.settings.uploadLimit});
    for (const item of Array.isArray(state?.items) ? state.items : []) {
      if (!/^[0-9a-f]{40}$/.test(item?.infoHash ?? '') || typeof item.root !== 'string' || !Array.isArray(item.files)) continue;
      this.items.set(item.infoHash, {...item, live: null});
      if (item.temporary) { this.remove(item.infoHash, {deleteFiles: true}).catch(() => {}); continue; }
      if (item.state !== 'paused' && item.state !== 'done') { this.items.get(item.infoHash).state = 'checking'; this.run(item.infoHash, () => this.open(item.infoHash)).catch(() => {}); }
      if (this.settings.saveTorrentFiles) this.syncTorrentCopy(item).catch(() => {});
    }
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.changed();
  }
  torrentSaveDir(root) { return this.settings.torrentFolder ?? (root ? join(root, 'Torrent Files') : null); }
  torrentCopyName(name, names, infoHash) {
    const base = names?.title?.trim() || name || infoHash;
    const withYear = names?.year && !String(base).includes(`(${names.year})`) ? `${base} (${names.year})` : base;
    return sanitizeSegment(withYear, infoHash) + '.torrent';
  }
  async saveTorrentCopy(infoHash, name, names, bytes, root) {
    if (!this.settings.saveTorrentFiles || !bytes?.length) return;
    const dir = this.torrentSaveDir(root);
    if (!dir) return;
    try {
      await mkdir(dir, {recursive: true});
      await writeAtomic(join(dir, this.torrentCopyName(name, names, infoHash)), bytes);
    } catch { /* keep download working even if the copy folder is unavailable */ }
  }
  async syncTorrentCopy(item) {
    const dir = this.torrentSaveDir(item.root);
    if (!dir) return;
    const target = join(dir, this.torrentCopyName(item.name, item.names, item.infoHash));
    if (await stat(target).catch(() => null)) return;
    const bytes = await readFile(this.file(item.infoHash, '.torrent')).catch(() => null);
    if (bytes) await this.saveTorrentCopy(item.infoHash, item.name, item.names, bytes, item.root);
  }
  saved({live, adding, ...item}) { return item; }
  save() {
    this.saving = (this.saving ?? Promise.resolve()).then(() => writeAtomic(join(this.data, 'downloads.json'),
      JSON.stringify({version: 1, settings: this.settings, items: [...this.items.values()].map(this.saved)}, null, 1))).catch(error => { this.saveError = error.message; });
    return this.saving;
  }
  /** One save at a time per torrent: the regular one may still be writing when a pause saves too. */
  saveBits(infoHash) {
    const next = (this.savingBits.get(infoHash) ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (this.engine.items.get(infoHash)?.torrent.ready) await writeAtomic(this.file(infoHash, '.bits'), this.engine.bits(infoHash));
    });
    this.savingBits.set(infoHash, next);
    return next;
  }
  changed() { this.onChange(this.list()); }

  /** One task at a time per torrent, so a quick pause and resume cannot overlap. */
  run(infoHash, task) {
    const result = (this.queues.get(infoHash) ?? Promise.resolve()).then(task);
    const settled = result.catch(() => {}).then(() => { if (this.queues.get(infoHash) === settled) this.queues.delete(infoHash); });
    this.queues.set(infoHash, settled);
    return result;
  }
  item(infoHash) { const item = this.items.get(infoHash); if (!item) throw Error('That download is not in the list any more.'); return item; }

  list() {
    return {settings: this.settings, error: this.saveError ?? null, items: [...this.items.values()].map(item => ({
      infoHash: item.infoHash, name: item.name, type: item.type, added: item.added, state: item.state, error: item.error ?? null, folder: item.folder, map: item.map ?? '',
      length: item.files.reduce((sum, file) => sum + file.length, 0), downloaded: item.files.reduce((sum, file) => sum + file.length * file.progress, 0),
      uploaded: item.uploaded + (item.live?.uploaded ?? 0), peers: item.live?.peers ?? 0, downloadSpeed: item.live?.downloadSpeed ?? 0, uploadSpeed: item.live?.uploadSpeed ?? 0,
      files: item.files.map(({index, path, length, progress}) => ({index, name: path.split('/').at(-1), length, progress, kind: kindOf(path), done: !!this.watch.get(path)?.done}))}))};
  }

  /** Where a download is saved, for the host only. */
  place(infoHash) { const {root, folder} = this.item(infoHash); return {root, folder}; }

  // ---- Add screen ----
  async inspect(source) {
    const input = typeof source === 'string' && /^https?:\/\//i.test(source.trim()) ? await fetchTorrent(source.trim()) : source;
    const {infoHash} = await parseSource(input);
    if (this.items.has(infoHash)) return this.more(infoHash);
    const info = await this.engine.inspect(input);
    this.previews.set(infoHash, info);
    return {infoHash, name: info.name, listed: false, have: [], contents: describeContents(info, classifyTorrent(info).type)};
  }
  /** The add screen for a torrent that is already in the list, to choose more of its files. */
  async more(infoHash) {
    const item = this.item(infoHash), parsed = await parseSource(new Uint8Array(await readFile(this.file(infoHash, '.torrent'))));
    const info = {infoHash, name: parsed.name, files: parsed.files.map(({path, length}, index) => ({index, path: path.replaceAll('\\', '/'), length}))};
    this.previews.set(infoHash, info);
    return {infoHash, name: info.name, listed: true, have: item.files.map(file => file.index), contents: describeContents(info, item.type, item.names)};
  }
  preview(infoHash) { const info = this.previews.get(infoHash); if (!info) throw Error('Add that torrent again.'); return info; }
  contents(infoHash, type, names) { return describeContents(this.preview(infoHash), type, names); }
  async discard(infoHash) { if (this.previews.delete(infoHash) && !this.items.has(infoHash)) await this.engine.remove(infoHash); }

  add(request) { return this.addAs(request); }
  /** `paths`: library paths by file index, when they are known better than from the torrent's own names. */
  async addAs(request, paths = null) {
    const listed = this.items.get(request.infoHash);
    // A finished torrent opened to receive more files must not be closed for having shared enough meanwhile.
    if (listed) listed.adding = true;
    try { return await this.addFiles(request, paths); } finally { if (listed) listed.adding = false; }
  }
  async addFiles({infoHash, type, names, files, temporary = false}, known) {
    const info = this.preview(infoHash), listed = this.items.get(infoHash), chosen = new Set(files);
    const temp = temporary === true && this.settings.deleteAfterStream !== false;
    if (listed) {
      ({type, names} = listed);
      if (!temp && listed.temporary) {
        listed.temporary = false;
        if (this.settings.saveTorrentFiles) this.syncTorrentCopy(listed).catch(() => {});
      }
      for (const file of listed.files) chosen.delete(file.index);
      if (!chosen.size) { await this.save(); this.changed(); return; }
    }
    const root = listed ? listed.root : this.settings.root;
    if (!root) throw Error('Choose a library folder first.');
    if (!chosen.size || [...chosen].some(index => !info.files[index])) throw Error('Choose at least one file.');
    const {paths} = known ? {paths: known} : planLibrary(info, type, names, chosen);
    if (listed) {
      if (!this.engine.items.has(infoHash)) await this.run(infoHash, () => this.engine.items.has(infoHash) ? null : this.open(infoHash));
      if (!this.engine.items.has(infoHash)) throw Error(listed.error ?? 'The files already in your library were moved, changed or deleted.');
    }
    await mkdir(root, {recursive: true}).catch(error => { throw Error('The library folder is not available: ' + root, {cause: error}); });
    const space = await statfs(root), free = space.bavail * space.bsize, need = [...chosen].reduce((sum, index) => sum + info.files[index].length, 0);
    let present = 0;
    const placements = [], reused = new Set();
    for (const fileIndex of chosen) {
      const wanted = paths.get(fileIndex); // the same name for every file kept from an earlier choice
      const ext = extname(wanted);
      let relativePath = wanted;
      // A file of that name is reused when it is this torrent's own data, and otherwise left alone.
      for (let n = 2; ; n++) {
        const path = insideRoot(root, relativePath);
        if (!placements.some(item => item.relativePath.toLowerCase() === relativePath.toLowerCase())) {
          if (!await stat(path).catch(() => null)) break;
          if (await this.engine.holds(infoHash, fileIndex, path)) { present += info.files[fileIndex].length; reused.add(fileIndex); break; }
        }
        relativePath = wanted.slice(0, wanted.length - ext.length) + ` (${n})` + ext;
      }
      placements.push({fileIndex, relativePath});
    }
    if (need - present + spareBytes > free) throw Object.assign(Error('Not enough free space in the library folder.'), {need: need - present, free});
    return this.run(infoHash, async () => {
      const added = placements.map(({fileIndex, relativePath}) => ({index: fileIndex, path: relativePath, length: info.files[fileIndex].length, progress: 0, ...(reused.has(fileIndex) && {reused: true})}));
      if (listed) {
        if (!this.items.has(infoHash)) throw Error('That download is not in the list any more.');
        await this.engine.start(infoHash, {root, placements, resume: present > 0});
        this.previews.delete(infoHash);
        listed.files.push(...added); listed.state = 'downloading'; listed.completed = null;
        await this.save(); this.tick(); this.onLibrary();
        return;
      }
      if (this.items.has(infoHash)) throw Error('That torrent is already in your downloads.');
      const torrentBytes = this.engine.torrentFile(infoHash);
      await writeAtomic(this.file(infoHash, '.torrent'), torrentBytes);
      const displayName = names?.title?.trim() || info.name;
      if (!temp) await this.saveTorrentCopy(infoHash, displayName, names, torrentBytes, root);
      await this.engine.start(infoHash, {root, placements, resume: present > 0});
      this.previews.delete(infoHash);
      this.items.set(infoHash, {infoHash, name: displayName, type, names: names ?? null, root, folder: placements[0].relativePath.split('/').slice(0, -1).slice(0, 2).join('/'), added: Date.now(), state: 'downloading', uploaded: 0,
        ...(temp && {temporary: true}), files: added, live: null});
      await this.save();
      this.tick(); this.onLibrary();
    });
  }

  // ---- Running, pausing, finishing ----
  async open(infoHash) {
    const item = this.item(infoHash);
    item.state = 'checking'; item.error = null; this.changed();
    try {
      if (!await stat(item.root).catch(() => null)) throw Error('The library folder is not available: ' + item.root);
      const found = await Promise.all(item.files.map(file => stat(insideRoot(item.root, file.path)).catch(() => null)));
      if (item.completed && !item.again && item.files.some((file, i) => found[i]?.size !== file.length)) { item.state = 'missing'; return; }
      const again = item.again;
      item.again = false;
      // The record of finished pieces means nothing without the files, or once a finished one was written to again.
      // Then everything is checked instead.
      const trusted = item.files.every((file, i) => found[i] && (file.progress < 1 || found[i].size === file.length) && !(item.completed && found[i].mtimeMs > item.completed));
      if (again) item.completed = null;
      const bits = trusted ? await readFile(this.file(infoHash, '.bits')).catch(() => null) : null;
      const placements = item.files.map(file => ({fileIndex: file.index, relativePath: file.path}));
      await this.engine.inspect(new Uint8Array(await readFile(this.file(infoHash, '.torrent'))), {known: {root: item.root, placements, bits: bits && new Uint8Array(bits)}});
      // Finished files that no longer match were changed by someone, such as new tags on a song. They are not overwritten.
      if (item.completed && !again && !await this.engine.recheck(infoHash, item.files.map(file => file.index))) { item.state = 'missing'; await this.engine.remove(infoHash); return; }
      await this.engine.start(infoHash, {root: item.root, placements, resume: true});
      item.state = 'downloading';
    } catch (error) { item.state = 'error'; item.error = error.message; await this.engine.remove(infoHash).catch(() => {}); }
    finally { await this.save(); this.tick(); this.changed(); this.onLibrary(); }
  }
  async shut(infoHash, state) {
    const item = this.item(infoHash);
    if (this.engine.items.has(infoHash)) { this.measure(item); await this.saveBits(infoHash); await this.engine.remove(infoHash); }
    item.uploaded += item.live?.uploaded ?? 0; item.live = null; item.state = state;
    if (state !== 'error') item.error = null;
    await this.save(); this.changed();
  }
  /** A check of files already on disk can take minutes; closing the torrent ends it at once. */
  async interrupt(infoHash) { if (this.item(infoHash).state === 'checking') await this.engine.remove(infoHash); }
  async pause(infoHash) { await this.interrupt(infoHash); await this.run(infoHash, () => this.item(infoHash).state === 'done' ? null : this.shut(infoHash, 'paused')); }
  async resume(infoHash) {
    await this.run(infoHash, () => { const item = this.item(infoHash); if (item.state === 'missing') item.again = true; return this.engine.items.has(infoHash) ? null : this.open(infoHash); });
  }
  async remove(infoHash, {deleteFiles = false} = {}) {
    await this.interrupt(infoHash);
    await this.run(infoHash, async () => {
      const item = this.item(infoHash);
      for (const [token, play] of this.playing) if (play.infoHash === infoHash) await this.stop(token);
      await this.engine.remove(infoHash);
      // An unfinished file would pass for a whole one in the library. A file that was there before, or that took the place
      // of a finished one, is never removed for that.
      const gone = item.files.filter(file => deleteFiles || (!item.completed && file.progress < 1 && !file.reused));
      for (const file of gone) await rm(insideRoot(item.root, file.path), {force: true});
      await this.tidy({root: item.root, files: gone});
      await rm(partsPathFor(item.root, infoHash), {force: true});
      for (const ext of ['.torrent', '.bits']) await rm(this.file(infoHash, ext), {force: true});
      this.items.delete(infoHash);
      await this.save(); this.changed(); this.onLibrary();
    });
  }

  /** Removes the folders a deleted download leaves empty. rmdir refuses folders that still hold anything. */
  async tidy({root, files}) {
    for (const folder of new Set(files.map(file => dirname(file.path)))) {
      for (let path = folder; path !== '.'; path = dirname(path)) if (!await rmdir(insideRoot(root, path)).then(() => true, () => false)) break;
    }
  }

  measure(item) {
    const status = this.engine.status(item.infoHash), byIndex = new Map(status.files.map(file => [file.index, file]));
    for (const file of item.files) { const now = byIndex.get(file.index); if (now) file.progress = now.done ? 1 : Math.min(now.progress, 0.9999); }
    item.map = this.engine.map(item.infoHash);
    item.live = {peers: status.peers, downloadSpeed: status.downloadSpeed, uploadSpeed: status.uploadSpeed, uploaded: status.uploaded};
  }
  tick() {
    let busy = false;
    this.ticks = (this.ticks ?? 0) + 1;
    for (const item of this.items.values()) {
      if (item.state !== 'downloading' && item.state !== 'seeding') continue;
      busy = true;
      const live = this.engine.items.get(item.infoHash);
      // WebTorrent closes a torrent by itself when a write fails, for example on a full drive.
      if (!live) { if (!this.queues.has(item.infoHash)) { item.error = this.engine.lastError?.includes('ENOSPC') ? 'The drive is full.' : this.engine.lastError ?? 'The torrent stopped unexpectedly.'; this.run(item.infoHash, () => this.shut(item.infoHash, 'error')).catch(() => {}); } continue; }
      this.measure(item);
      if (item.state === 'downloading' && item.files.every(file => file.progress === 1)) { item.state = 'seeding'; item.completed = Date.now(); this.saveBits(item.infoHash).catch(() => {}); this.save(); this.onLibrary(); }
      const size = item.files.reduce((sum, file) => sum + file.length, 0), limit = this.settings.seedRatio;
      const watched = [...this.playing.values()].some(play => play.infoHash === item.infoHash);
      if (item.state === 'seeding' && !watched && !item.adding && limit !== null && item.uploaded + item.live.uploaded >= size * limit && !this.queues.has(item.infoHash)) this.run(item.infoHash, () => this.shut(item.infoHash, 'done')).catch(() => {});
      if (this.ticks % 15 === 0) this.saveBits(item.infoHash).catch(() => {});
    }
    if (busy) { if (this.ticks % 15 === 0) this.save(); this.changed(); }
  }
  async setSettings(input) {
    this.settings = cleanSettings(input, this.settings);
    this.engine.setLimits({download: this.settings.downloadLimit, upload: this.settings.uploadLimit});
    await this.save(); this.changed();
    if ('root' in input || 'onlineArtwork' in input) this.onLibrary();
  }

  // ---- Playing ----
  /** What is in a file, asked once. Null when FFmpeg cannot tell. */
  async probe({root, path, length}, url, list = false) {
    const key = `${root}/${path}/${length}`;
    if (!this.media.has(key)) this.media.set(key, await probe(url, {ffprobe: this.tools.ffprobe, list}));
    return this.media.get(key);
  }
  async play(infoHash, index, options) {
    const item = this.item(infoHash), file = item.files.find(entry => entry.index === index);
    if (!file) throw Error('That file is not in your library.');
    const saved = {root: item.root, path: file.path, length: file.length, infoHash};
    if (file.progress === 1 && (await stat(insideRoot(item.root, file.path)).catch(() => null))?.size === file.length) return this.playSaved(saved, options);
    this.checkPlayable(file.path);
    if (!this.engine.items.has(infoHash)) await this.resume(infoHash);
    if (item.state === 'error' || item.state === 'missing') throw Error(item.error ?? 'The file was moved, changed or deleted.');
    return this.present(await this.engine.stream(infoHash, index), saved, options);
  }
  /** Plays a finished file of the library, whether or not it is still in the download list. */
  async playSaved(file, options) {
    this.checkPlayable(file.path);
    const path = insideRoot(file.root, file.path), info = await stat(path).catch(() => null);
    if (!info) throw Error('The file was moved, changed or deleted.');
    return this.present(await this.engine.server.share({name: file.path.split('/').at(-1), length: info.size, read: range => createReadStream(path, range)}, {mime: mimeOf(path)}), {...file, length: info.size}, options);
  }
  /** Plays a local video or music file opened from the operating system (outside the library). */
  async playExternal(filePath, options) {
    if (typeof filePath !== 'string' || !isAbsolute(filePath)) throw Error('That file could not be opened.');
    const full = resolve(filePath);
    this.checkPlayable(full);
    const info = await stat(full).catch(() => null);
    if (!info?.isFile()) throw Error('The file was moved, changed or deleted.');
    const name = basename(full);
    return this.present(await this.engine.server.share({name, length: info.size, read: range => createReadStream(full, range)}, {mime: mimeOf(full)}), {root: dirname(full), path: full, length: info.size, name}, options);
  }
  checkPlayable(path) { if (!['video', 'audio'].includes(kindOf(path))) throw Error('Only video and music can be played.'); }
  /** How an HDR picture is shown in the window: {use} names what converts it, and {note} says what the user will see instead. */
  async toneMapFor(range) {
    const only = range === 'dolby-vision', wrong = 'This copy is made for Dolby Vision screens only, so its colours look wrong here.';
    if (!this.settings.toneMap) return only ? {note: wrong + ' Choose another version, or turn on “Convert HDR for this monitor” in Settings.'} : {};
    const found = await (this.toneMapper ??= pickToneMapper({ffmpeg: this.tools.ffmpeg}));
    if (found && !(only && found !== 'libplacebo')) return {use: found};
    return {note: only ? wrong + ' Your graphics card or FFmpeg cannot convert it. Choose another version.' : 'HDR could not be converted, because this FFmpeg cannot do it. Install the full build of FFmpeg.'};
  }
  /** An address the player can open, converted on the way if needed. Without `start` it continues where it was left. */
  async present(source, {root, path, length, infoHash = null, name = path.split('/').at(-1), live = false}, {start, tv = null, audioTrack = null} = {}) {
    // A web stream has no file name to tell by, a `list` when it comes in parts (HLS), and its own way of closing.
    const web = root === 'web', {list = false, release = null} = source;
    let kind = web ? 'video' : kindOf(path);
    const play = {infoHash, root, path, length, kind, tokens: web ? [] : [source.token], release, url: source.url};
    this.playing.set(source.token, play);
    try {
      let media = null, note = null;
      try { media = await this.probe({root, path, length}, source.url, list); } catch (error) { if (web && error.code !== 'ENOENT') throw Error('This stream did not start. Try another one.', {cause: error}); note = error.code === 'ENOENT' ? 'FFmpeg is not installed, so some files may play without sound or not at all.' : null; }
      if (web && media && !media.video) { if (!media.audio) throw Error('There is nothing to play in this stream.'); play.kind = kind = 'audio'; }
      const audioTracks = media?.audioTracks ?? [];
      const chosenAudio = Number.isInteger(audioTrack) && audioTrack >= 0 && audioTrack < audioTracks.length ? audioTrack : defaultAudioTrack(audioTracks);
      const selectedMedia = media ? {...media, audio: audioTracks[chosenAudio] ?? media.audio} : null;
      const toneMap = tv === null && media?.video?.range ? await this.toneMapFor(media.video.range) : {};
      note ??= toneMap.note ?? null;
      const plan = selectedMedia ? playbackPlan(selectedMedia, {audioTrack: chosenAudio, toneMap: toneMap.use}) : {direct: true}, from = Number.isFinite(start) && start >= 0 ? start : live ? 0 : this.watch.resumeAt(path);
      const result = {token: source.token, name, kind, duration: media?.duration ?? null, note, start: from, resumed: start === undefined && from > 0, audioTracks: audioTracks.map(({index, label}) => ({index, label})), audioTrack: chosenAudio};
      if (tv !== null) {
        if (!selectedMedia) throw Error(note ?? 'This file cannot be read, so the TV cannot play it.');
        this.tv.play(source.token, {tv, source, media: selectedMedia, name, start: from, live, web, encoder: async () => this.encoder ??= await pickEncoder({ffmpeg: this.tools.ffmpeg})});
        return {...result, url: null, direct: true, tv: true};
      }
      if (plan.direct) return {...result, url: source.url, direct: true};
      if (plan.video === 'convert') this.encoder ??= await pickEncoder({ffmpeg: this.tools.ffmpeg});
      if (from > 0 && plan.video === 'copy') result.start = await pictureStart(source.url, from, {ffprobe: this.tools.ffprobe, list}).catch(() => from);
      const converted = await this.engine.server.share(convertedFile(name, source.url, plan, {ffmpeg: this.tools.ffmpeg, codec: selectedMedia.video?.codec, encoder: this.encoder, start: from, list, audioTrack: chosenAudio}), {mime: selectedMedia.video ? 'video/mp4' : 'audio/mp4'});
      play.tokens.push(converted.token);
      return {...result, url: converted.url, direct: false};
    } catch (error) { await this.stop(source.token); throw error; }
  }
  /** The player reports where it is every few seconds, and once more when it closes. */
  watched(token, position, duration) { const play = this.playing.get(token); if (play && this.watch.record(play.path, position, duration, play.kind)) play.noted = true; }
  async promote(infoHash) {
    const item = this.items.get(infoHash);
    if (!item || !item.temporary) return;
    item.temporary = false;
    if (this.settings.saveTorrentFiles) await this.syncTorrentCopy(item).catch(() => {});
    await this.save(); this.changed();
  }
  async stop(token) {
    const play = this.playing.get(token);
    if (!play) return;
    const tv = this.tv?.stop(token); // notes where it was, so it goes first
    this.playing.delete(token);
    await tv;
    for (const part of play.tokens) await this.engine.stopStream(part);
    play.release?.();
    if (play.noted && play.root !== 'web') this.onStopped(play);
    const item = play.infoHash ? this.items.get(play.infoHash) : null;
    if (item?.temporary && ![...this.playing.values()].some(other => other.infoHash === play.infoHash)) {
      await this.remove(play.infoHash, {deleteFiles: true}).catch(() => {});
    }
  }

  async close() {
    clearInterval(this.timer);
    for (const item of this.items.values()) if (this.engine.items.has(item.infoHash) && item.live) {
      this.measure(item); await this.saveBits(item.infoHash).catch(() => {});
      item.uploaded += item.live.uploaded; item.live = null;
    }
    await this.save();
    await this.engine.close();
  }
}
