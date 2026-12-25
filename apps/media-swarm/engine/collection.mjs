// The library the window shows: titles from the library folders joined with downloads, watch history and artwork.
import {createReadStream} from 'node:fs';
import {mkdir, open, readFile, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {ArtworkSources, imageType} from './artwork.mjs';
import {mimeOf} from './engine.mjs';
import {insideRoot} from './store.mjs';
import {buildTitles, idOf, mainFiles, scanRoot} from './shelves.mjs';
import {readJson, writeJson} from './watch.mjs';

const mimes = {jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp'};
const redraw = 1500; // while pictures arrive, the window hears about them this often
const tryAgain = 10 * 60 * 1000, day = 24 * 60 * 60 * 1000;
const coverName = /^(?:cover|folder|front|poster|album ?art.*)$/i;
const joined = (root, path) => (root + '/' + path).toLowerCase();

export class Collection {
  constructor({data, downloads, onChange = () => {}, sources = new ArtworkSources()}) {
    Object.assign(this, {data, downloads, onChange, sources, watch: downloads.watch});
    this.titles = new Map(); this.files = new Map(); this.art = {}; this.shared = new Map(); this.retry = new Map(); this.problem = null;
    this.folder = join(data, 'artwork');
    this.told = 0;
  }
  async load() {
    await mkdir(this.folder, {recursive: true});
    this.art = (await readJson(join(this.data, 'artwork.json')))?.titles ?? {};
    this.downloads.onLibrary = () => this.rescan();
    this.downloads.onStopped = play => { this.still(play).catch(() => {}).then(() => this.changed()); };
    this.rescan();
  }
  saveArt() { this.unsaved = false; return this.saving = (this.saving ?? Promise.resolve()).then(() => writeJson(join(this.data, 'artwork.json'), {version: 1, titles: this.art})).catch(() => {}); }

  // ---- Titles ----
  /** Reads the folders again soon. Several requests in a row become one. */
  rescan() { this.again = true; this.scannedAt = Date.now(); return this.scanning ??= this.scan().finally(() => { this.scanning = null; }); }
  /** The window came to the front: files may have been added or moved by hand meanwhile. */
  refresh() { if (Date.now() - (this.scannedAt ?? 0) > 30 * 1000) this.rescan(); }
  async scan() {
    while (this.again) {
      this.again = false;
      const {root} = this.downloads.settings, items = [...this.downloads.items.values()], roots = new Set([root, ...items.map(item => item.root)].filter(Boolean)), files = new Map();
      this.problem = root && !await stat(root).catch(() => null) ? 'The library folder is not available: ' + root : null;
      for (const folder of roots) for (const file of await scanRoot(folder)) files.set(joined(folder, file.path), file);
      for (const item of items) for (const file of item.files) {
        const key = joined(item.root, file.path), found = files.get(key), torrent = {infoHash: item.infoHash, index: file.index};
        if (found) Object.assign(found, {length: file.length, added: item.added, torrent});
        // A file whose download has only just begun is not on the drive yet.
        else if (['downloading', 'checking', 'paused'].includes(item.state) && file.progress < 1) files.set(key, {root: item.root, path: file.path, kind: this.downloads.kindOf(file.path), length: file.length, added: item.added, torrent});
      }
      if (this.closed) return;
      const titles = buildTitles([...files.values()]);
      this.titles = new Map(titles.map(title => [title.id, title]));
      this.files = new Map(titles.flatMap(title => title.groups.flatMap(group => group.files.map(file => [file.id, {...file, title: title.id}]))));
      this.scanned = true;
      await this.changed();
    }
    this.fillArt();
  }
  /** What Discover knows about a title it adds: {id, name, year} of the film or show, or {file} with a picture for music. */
  hint(path, hint) {
    const key = path.split('/').slice(0, path.startsWith('Music/') ? 3 : 2).join('/').toLowerCase();
    if (hint && !this.art[key]) { this.art[key] = {hint}; this.unsaved = true; }
  }
  title(id) { const title = this.titles.get(id); if (!title) throw Error('That is not in the library any more.'); return title; }
  ready({torrent}) { return !torrent || (this.downloads.items.get(torrent.infoHash)?.files.find(file => file.index === torrent.index)?.progress ?? 1) === 1; }

  /** Sends the library to the window. Changes that arrive meanwhile are sent together afterwards. */
  changed() {
    this.newer = true;
    return this.telling ??= (async () => { while (this.newer && !this.closed) { this.newer = false; this.onChange(await this.library()); this.told = Date.now(); } })().finally(() => { this.telling = null; });
  }
  /** Everything the library screen shows. */
  async library() {
    const titles = await Promise.all([...this.titles.values()].map(async title => {
      const art = this.art[title.key], main = title.type === 'music' ? [] : mainFiles(title), seen = main.filter(file => this.watch.get(file.path)?.done).length;
      return {id: title.id, type: title.type, title: title.title, year: title.year ?? art?.year ?? null, artist: title.artist, added: title.added, poster: await this.poster(title), frame: !art?.poster && !!art?.frame,
        count: title.groups.filter(group => !group.extra).reduce((sum, group) => sum + group.files.length, 0), seasons: title.groups.filter(group => group.season > 0).length, left: main.length - seen, seen: main.length > 0 && seen === main.length,
        torrents: [...new Set(title.groups.flatMap(group => group.files).filter(file => !this.ready(file)).map(file => file.torrent.infoHash))]};
    }));
    return {titles, next: await this.next(), problem: this.problem, scanned: this.scanned === true};
  }
  /** What to continue: a film stopped part-way, or the episode after the last one watched. Most recent first. */
  async next() {
    const found = [];
    for (const title of this.titles.values()) {
      if (title.type === 'music') continue;
      const spot = this.spot(title);
      if (spot && spot.at > (this.watch.hidden.get(title.key) ?? 0)) found.push({title, ...spot});
    }
    return Promise.all(found.sort((a, b) => b.at - a.at).slice(0, 20).map(async ({title, file, position, duration}) => ({title: title.id, file: file.id, type: title.type, name: title.title, episode: this.episodeOf(title, file), position, duration,
      picture: await this.picture(join(this.folder, `still-${idOf(file.path)}.jpg`)) ?? await this.picture(this.artFile(title, 'backdrop')) ?? await this.poster(title)})));
  }
  spot(title) {
    const files = mainFiles(title);
    let last = -1, at = 0;
    files.forEach((file, i) => { const entry = this.watch.get(file.path); if (entry && entry.at >= at) { last = i; at = entry.at; } });
    if (last < 0) return null;
    const entry = this.watch.get(files[last].path);
    if (!entry.done) return {file: files[last], position: entry.position, duration: entry.duration, at};
    const file = files.slice(last + 1).find(file => !this.watch.get(file.path)?.done);
    return file ? {file, position: this.watch.resumeAt(file.path), duration: this.watch.get(file.path)?.duration ?? 0, at} : null;
  }
  episodeName(title, file) { return file.episodeTitle ?? this.art[title.key]?.episodes?.[`${file.season}:${file.number}`] ?? file.name; }
  episodeOf(title, file) {
    if (title.type !== 'tv') return title.groups[0].files.length > 1 ? file.name : null;
    return {season: file.season ?? null, number: file.number ?? null, name: this.episodeName(title, file)};
  }

  /** Everything a title's own page shows. */
  async details(id) {
    const title = this.title(id), art = this.art[title.key], spot = title.type === 'music' ? null : this.spot(title), first = title.type === 'music' ? title.groups[0].files[0] : mainFiles(title)[0] ?? title.groups[0].files[0];
    return {id, type: title.type, title: title.title, year: title.year ?? art?.year ?? null, artist: title.artist, overview: art?.overview ?? null, genres: art?.genres ?? [], runtime: art?.runtime ?? null, poster: await this.poster(title), frame: !art?.poster && !!art?.frame,
      backdrop: await this.picture(this.artFile(title, 'backdrop')), next: spot ? {file: spot.file.id, position: spot.position, episode: this.episodeOf(title, spot.file)} : {file: first.id, position: 0, episode: null}, matched: art?.match ?? null,
      groups: title.groups.map(group => ({title: group.title, extra: !!group.extra, files: group.files.map(file => {
        const seen = this.watch.get(file.path);
        return {id: file.id, name: title.type === 'tv' && !group.extra ? this.episodeName(title, file) : file.name, number: file.number ?? null, season: file.season ?? null, kind: file.kind, length: file.length, torrent: file.torrent ?? null, ready: this.ready(file),
          done: !!seen?.done, part: seen && !seen.done && seen.duration ? seen.position / seen.duration : 0};
      })}))};
  }
  /** Where a title is saved, for the host only. */
  titlePlace(id) { const {root, folder} = this.title(id); return {root, folder}; }

  // ---- Watching ----
  async playFile(id, options) {
    const file = this.files.get(id);
    if (!file) throw Error('That is not in the library any more.');
    if (file.torrent && this.downloads.items.has(file.torrent.infoHash)) return this.downloads.play(file.torrent.infoHash, file.torrent.index, options);
    return this.downloads.playSaved(file, options);
  }
  async setWatched(ids, done) {
    const paths = (Array.isArray(ids) ? ids : []).map(id => this.files.get(id)?.path).filter(Boolean);
    await this.watch.mark(paths, done === true); await this.changed();
  }
  async hideNext(id) { await this.watch.hide(this.title(id).key); await this.changed(); }

  // ---- Pictures ----
  artFile(title, kind) { const name = this.art[title.key]?.[kind]; return name ? join(this.folder, name) : null; }
  /** The address of a picture on the drive for the window, or null. */
  async picture(path) {
    if (!path) return null;
    const info = await stat(path).catch(() => null), old = this.shared.get(path);
    if (old && old.version === info?.mtimeMs) return old.url;
    if (old) { this.shared.delete(path); await this.downloads.engine.server.revoke(old.token); }
    if (!info?.size) return null;
    const handle = await open(path, 'r'), head = Buffer.alloc(16);
    try { await handle.read(head, 0, 16, 0); } finally { await handle.close(); }
    const type = imageType(head);
    if (!type) return null;
    const {token, url} = await this.downloads.engine.server.share({name: 'picture.' + type, length: info.size, read: range => createReadStream(path, range)}, {mime: mimes[type]});
    this.shared.set(path, {token, url, version: info.mtimeMs});
    return url;
  }
  async poster(title) { return await this.picture(this.artFile(title, 'poster')) ?? await this.picture(this.ownCover(title)) ?? await this.picture(this.artFile(title, 'frame')); }
  /** A cover that came with the files. */
  ownCover(title) {
    if (this.art[title.key]?.picked === 'frame') return null;
    const cover = title.pictures.filter(file => this.ready(file) && coverName.test(file.path.split('/').at(-1).replace(/\.[^.]*$/, ''))).sort((a, b) => a.path.length - b.path.length)[0];
    return cover ? insideRoot(cover.root, cover.path) : null;
  }
  async keep(title, kind, bytes) {
    const name = `${title.id}-${kind}.${imageType(bytes)}`;
    await writeFile(join(this.folder, name), bytes);
    return name;
  }

  /** Works through titles without artwork, one at a time, in the background. */
  fillArt() { return this.filling ??= this.fill().finally(() => { this.filling = null; }); }
  async fill() {
    // Music goes last, because its service is slow and often busy.
    const online = () => this.downloads.settings.onlineArtwork;
    for (;;) {
      const title = !this.closed && [...this.titles.values()].sort((a, b) => (a.type === 'music') - (b.type === 'music') || b.added - a.added).find(title => {
        const art = this.art[title.key], now = Date.now();
        if ((this.retry.get(title.key) ?? 0) > now) return false;
        // Asked online once a month at most when there was no answer; a frame is taken as soon as a file is complete.
        return (online() && title.type !== 'other' && !art?.match && !art?.picked && now - (art?.asked ?? 0) > 30 * day) || (!art?.poster && !art?.frame && !art?.frameless && this.ownCover(title) === null && this.frameSource(title));
      });
      if (!title) { if (this.unsaved) { await this.saveArt(); await this.changed(); } return; }
      const art = {...this.art[title.key]};
      try {
        if (online() && title.type !== 'other' && !art.match && !art.picked && Date.now() - (art.asked ?? 0) > 30 * day) {
          const {hint} = art, cover = title.type === 'music' && this.ownCover(title), match = hint ? hint.id && hint : cover || (title.type === 'music' && /^unknown artist$/i.test(title.artist)) ? null : await this.sources.match(title.type, title);
          if (match) Object.assign(art, await this.fetchArt(title, match));
          if (hint?.file) { const bytes = await readFile(hint.file).catch(() => null); if (bytes?.length) art.poster = await this.keep(title, 'poster', bytes); }
          delete art.hint; art.asked = Date.now();
        }
        if (!art.poster && !art.frame && !art.frameless && this.ownCover(title) === null && this.frameSource(title)) await this.takeFrame(title, art);
      } catch { // offline or busy: later
        this.retry.set(title.key, Date.now() + tryAgain);
        this.retryTimer ??= setTimeout(() => { this.retryTimer = null; this.fillArt(); }, tryAgain + 1000).unref();
        continue;
      }
      if (this.closed) return;
      this.art[title.key] = art;
      this.unsaved = true;
      if (Date.now() - this.told > redraw) { await this.saveArt(); await this.changed(); }
    }
  }
  async fetchArt(title, match) {
    const [details, poster, backdrop] = await Promise.all([this.sources.describe(title.type, match.id), this.sources.image(this.sources.posterUrl(title.type, match.id)), title.type === 'music' ? null : this.sources.image(this.sources.backdropUrl(match.id)).catch(() => null)]);
    return {match, ...details, year: details.year ?? match.year, poster: poster && await this.keep(title, 'poster', poster), backdrop: backdrop && await this.keep(title, 'backdrop', backdrop)};
  }
  frameSource(title) { return title.groups.flatMap(group => group.files).find(file => file.kind === (title.type === 'music' ? 'audio' : 'video') && this.ready(file)); }
  async takeFrame(title, art) {
    const file = this.frameSource(title), audio = file.kind === 'audio';
    const bytes = await this.withFile(file, async url => this.sources.frame(url, audio ? {} : {seconds: Math.round((await this.downloads.probe(file, url))?.duration * 0.2) || 0})).catch(error => error.code === 'ENOENT' ? undefined : null);
    if (bytes) art.frame = await this.keep(title, 'frame', bytes);
    else if (bytes === null) art.frameless = true;
    else this.retry.set(title.key, Date.now() + tryAgain); // FFmpeg is not installed, or the file is gone
  }
  async withFile(file, task) {
    const path = insideRoot(file.root, file.path), {token, url} = await this.downloads.engine.server.share({name: 'media', length: (await stat(path)).size, read: range => createReadStream(path, range)}, {mime: mimeOf(path)});
    try { return await task(url); } finally { await this.downloads.engine.server.revoke(token); }
  }
  /** The picture where watching stopped, for "continue watching". */
  async still({root, path, kind}) {
    const entry = this.watch.get(path), file = [...this.files.values()].find(file => file.root === root && file.path === path);
    if (kind !== 'video' || !entry || entry.done || !file || !this.ready(file)) return;
    const bytes = await this.withFile(file, url => this.sources.frame(url, {seconds: entry.position}));
    if (bytes) await writeFile(join(this.folder, `still-${idOf(path)}.jpg`), bytes);
  }

  // ---- Correcting artwork ----
  async findArt(id, query) {
    const title = this.title(id), text = String(query ?? '').trim().slice(0, 200);
    if (!text) throw Error('Type a name to look for.');
    if (title.type === 'other') return [];
    const found = (await this.sources.search(title.type, {title: text})).slice(0, 8);
    return Promise.all(found.map(async item => {
      const path = join(this.folder, `choice-${idOf(item.id)}.img`);
      if (!await stat(path).catch(() => null)) { const bytes = await this.sources.image(this.sources.posterUrl(title.type, item.id, true)).catch(() => null); if (bytes) await writeFile(path, bytes); }
      return {...item, poster: await this.picture(path)};
    }));
  }
  /** `choice`: an entry's id from findArt, or 'frame' for a picture from the file itself. */
  async setArt(id, choice, query) {
    const title = this.title(id);
    let art;
    if (choice === 'frame') {
      if (!this.frameSource(title)) throw Error('Finish downloading first, so there is a picture to take.');
      art = {picked: 'frame'};
      await this.takeFrame(title, art);
      if (!art.frame) throw Error(title.type === 'music' ? 'These songs have no picture inside.' : 'No picture could be taken from the video.');
    } else {
      const match = (await this.sources.search(title.type, {title: String(query)})).find(item => item.id === choice);
      if (!match) throw Error('Search again and choose one from the list.');
      art = {picked: 'match', asked: Date.now(), ...await this.fetchArt(title, match)};
    }
    this.art[title.key] = art;
    await this.saveArt(); await this.changed();
  }

  async close() { this.closed = true; clearTimeout(this.retryTimer); await this.scanning; await this.filling; if (this.unsaved) await this.saveArt(); await this.saving; await this.watch.save(); }
}
