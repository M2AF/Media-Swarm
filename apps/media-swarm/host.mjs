// Main-process side of Media Swarm: runs the engine process and answers the window. Shared by the standalone app and
// the Nebula add-on. The window never sees a file path it can use; it only names torrents and file numbers.
import {fileURLToPath} from 'node:url';
import {cleanDebridKeys, debridService, isDebridKey} from './engine/debrid.mjs';

const windowMethods = new Set(['inspect', 'more', 'contents', 'discard', 'add', 'pause', 'resume', 'remove', 'play', 'stop', 'watched', 'list',
  'library', 'refresh', 'details', 'playFile', 'setWatched', 'hideNext', 'findArt', 'setArt',
  'discover', 'discover-feed', 'discover-more', 'discover-music', 'discover-search', 'discover-title', 'discover-episode', 'discover-picture', 'discover-get', 'discover-choose', 'discover-play', 'soulseek-get', 'soulseek-play', 'soulseek-status',
  'sources-get', 'sources-torrentio', 'sources-add', 'sources-update', 'sources-remove', 'sources-test',
  'watchlist-get', 'watchlist-toggle', 'watchlist-record', 'watchlist-hide',
  'addons-list', 'addons-look', 'addons-import', 'addons-install', 'addons-remove', 'addons-turn', 'addons-move', 'addons-directory', 'addons-catalogues', 'addons-searches', 'addons-catalogue', 'addons-title', 'addons-sources', 'addons-streams',
  'addons-get', 'addons-choose', 'addons-play', 'addons-subtitles', 'addons-cues',
  'tv-find', 'tv-control', 'subtitles-own', 'subtitles-add', 'subtitles-cues']);
const settingKeys = ['downloadLimit', 'uploadLimit', 'seedRatio', 'onlineArtwork', 'saveTorrentFiles', 'deleteAfterStream', 'toneMap']; // folders are only ever set through the folder dialog

export class MediaSwarmHost {
  /** fork(path, env): starts the engine process. chooseFolder(current, title): a folder dialog. openFolder(path): shows it.
   *  keys: {read(), write(keys)}, which keeps debrid keys encrypted. */
  constructor({fork, data, chooseFolder, openFolder, openWhereToWatch, openPage, onUpdate, onLibrary = () => {}, onTv = () => {}, onStopped, keys = null, options = {}, tools = {}}) {
    Object.assign(this, {keys, fork, chooseFolder, openFolder, openWhereToWatch, openPage, onUpdate, onLibrary, onTv, onStopped});
    this.service = JSON.stringify({data, options, tools});
    this.waiting = new Map(); this.next = 0; this.latest = null; this.closing = false;
  }

  start() {
    const child = this.child = this.fork(fileURLToPath(new URL('./engine/service.mjs', import.meta.url)), {MEDIA_SWARM_SERVICE: this.service});
    child.on('message', message => {
      if (message.update) { this.latest = message.update; this.onUpdate(message.update); return; }
      if (message.tv) { this.onTv(message.tv); return; }
      if (message.library) { this.onLibrary(message.library); return; }
      const waiting = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      if ('error' in message) waiting?.fail(Error(message.error)); else waiting?.done(message.result);
    });
    child.once('exit', code => {
      this.child = null;
      for (const {fail} of this.waiting.values()) fail(Error('The download engine stopped. Try again.'));
      this.waiting.clear();
      this.exited?.();
      this.onTv({token: null, state: 'off'});
      if (this.closing) return;
      // One crash is recovered quietly, because downloads continue from what is on disk. Repeated ones are shown.
      const now = Date.now(), again = now - (this.crashed ?? 0) < 60000;
      this.crashed = now;
      if (again) this.onStopped(code); else this.start();
    });
    // Requests wait until the keys are on their way, so that the first search already uses them.
    this.ready = (async () => {
      const saved = await this.keys?.read();
      if (!saved) return;
      const debridOnly = cleanDebridKeys(saved);
      if (Object.keys(debridOnly).length) this.call('debrid-keys', debridOnly).catch(() => {});
      if (saved._soulseek?.username && saved._soulseek?.password) this.call('soulseek-creds', saved._soulseek).catch(() => {});
    })().catch(() => {});
  }

  /** Saves, replaces or (with null) removes Soulseek credentials encrypted on this PC. */
  async setSoulseekCreds(creds) {
    if (!this.keys) throw Error('Credentials cannot be kept safely here.');
    const existing = await this.keys.read();
    if (!creds || (!creds.username && !creds.password)) {
      const next = {...existing}; delete next._soulseek;
      await this.keys.write(next);
      return this.call('soulseek-creds', null);
    }
    const username = String(creds.username ?? '').trim(), password = String(creds.password ?? '');
    if (!username || !password) throw Error('Enter both a Soulseek username and password.');
    const status = await this.call('soulseek-creds', {username, password});
    await this.keys.write({...existing, _soulseek: {username, password}});
    return status;
  }

  /** Saves, replaces or (with null) removes the key of a debrid service. The window can give a key, and never gets one back. */
  async setDebridKey(id, key) {
    const {label} = debridService(id), text = typeof key === 'string' ? key.trim() : null;
    if (!this.keys) throw Error('Keys cannot be kept safely here.');
    if (key !== null && !isDebridKey(text)) throw Error(`That does not look like a ${label} key. Copy it again from your account page.`);
    const existing = await this.keys.read();
    const keys = cleanDebridKeys({...existing, [id]: text});
    await this.keys.write({...keys, ...(existing._soulseek ? {_soulseek: existing._soulseek} : {})});
    return this.call('debrid-keys', keys);
  }

  call(method, ...args) {
    if (!this.child) return Promise.reject(Error('The download engine is not running. Restart Media Swarm.'));
    const id = ++this.next;
    return new Promise((done, fail) => { this.waiting.set(id, {done, fail}); this.child.postMessage({id, method, args}); });
  }

  /** Everything the window may ask for. */
  async request(method, args) {
    if (!Array.isArray(args)) throw Error('Unknown request.');
    await this.ready;
    if (windowMethods.has(method)) return this.call(method, ...args);
    if (method === 'settings') return this.call('setSettings', Object.fromEntries(settingKeys.filter(key => key in (args[0] ?? {})).map(key => [key, args[0][key]])));
    if (method === 'choose-folder') {
      const root = await this.chooseFolder(this.latest?.settings.root ?? null);
      if (root) await this.call('setSettings', {root});
      return root;
    }
    if (method === 'choose-torrent-folder') {
      const current = this.latest?.settings.torrentFolder ?? this.latest?.settings.root ?? null;
      const torrentFolder = await this.chooseFolder(current, 'Choose where to save .torrent files');
      if (torrentFolder) await this.call('setSettings', {torrentFolder});
      return torrentFolder;
    }
    if (method === 'show-folder' || method === 'show-title') {
      const place = await this.call(method === 'show-title' ? 'titlePlace' : 'place', args[0]);
      return this.openFolder(place.root, place.folder);
    }
    if (method === 'sources-debrid') return this.setDebridKey(args[0], args[1] ?? null);
    if (method === 'sources-debrid-page') return this.openPage(debridService(args[0]).page);
    if (method === 'sources-soulseek') return this.setSoulseekCreds(args[0] ?? null);
    if (method === 'where-to-watch') return this.openWhereToWatch(await this.call('discover-name', args[0]));
    // The path comes from the dialog, so the window cannot have other folders read.
    if (method === 'addons-folder') { const folder = await this.chooseFolder(null, 'Choose the folder of an add-on'); return folder && this.call('addons-look-folder', folder); }
    // Pages open in the browser. The window names the stream or add-on, and the engine knows the address.
    if (method === 'addons-visit' || method === 'addons-setup') {
      const url = await this.call(method === 'addons-visit' ? 'addons-page' : 'addons-setup-page', args[0]);
      if (!/^https?:\/\//i.test(url)) throw Error('That is not a web page.');
      return this.openPage(url);
    }
    throw Error('Unknown request.');
  }

  async close(timeoutMs = 6000) {
    this.closing = true;
    if (!this.child) return;
    const child = this.child, exited = new Promise(done => { this.exited = done; });
    child.postMessage({method: 'close'});
    let timer;
    await Promise.race([exited, new Promise(done => { timer = setTimeout(done, timeoutMs); })]);
    clearTimeout(timer);
    if (this.child) child.kill();
  }
}
