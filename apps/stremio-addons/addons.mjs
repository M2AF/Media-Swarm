// The add-ons the user has: installing, order, and asking them for catalogues, titles, streams and subtitles. An address
// may hold the user's own keys, so the window gets an add-on's number and server name, never its full address.
import {createHash} from 'node:crypto';
import {readJson, writeJson} from '../media-swarm/engine/watch.mjs';
import {isLocalHost} from '../media-swarm/engine/torrent-id.mjs';
import {agent, guardedFetch, manifestUrl, readBody, resourceUrl} from './address.mjs';
import {readMeta, readPreviews, readStreams, readSubtitles} from './content.mjs';
import {addressesIn, folderAnswer, folderManifest} from './import.mjs';
import {answers, browsable, readManifest, searchable} from './manifest.mjs';
import {AddonProxy} from './proxy.mjs';
import {readCues} from './subtitles.mjs';

// Stremio's own catalogue of films and shows. It describes every title with an IMDb number, also when it is not installed.
export const cinemeta = 'https://v3-cinemeta.strem.io/manifest.json';
const maxAnswer = 24 * 1024 * 1024, maxAddons = 100, minute = 60000;
const hashOf = text => createHash('sha256').update(text).digest('hex').slice(0, 16);

export class StremioAddons {
  constructor({path, fetcher = fetch, resolve, now = Date.now}) {
    Object.assign(this, {path, now});
    this.reach = {fetcher, ...(resolve && {resolve})};
    this.proxy = new AddonProxy({reach: this.reach});
    this.list = []; // [{id, url, manifest, on, added}], in the order they are asked
    this.answers = new Map(); this.streams = new Map(); this.subtitles = new Map(); this.offers = new Map();
  }
  async load() {
    await this.proxy.start();
    const saved = await readJson(this.path);
    for (const item of Array.isArray(saved?.addons) ? saved.addons : []) try { const url = manifestUrl(item.url); this.list.push({id: hashOf(url), url, source: item.source, manifest: readManifest(item.source, url), on: item.on !== false, checked: item.checked ?? 0, ...(typeof item.folder === 'string' && {folder: item.folder})}); } catch { /* no longer valid */ }
  }
  save() { this.saving = (this.saving ?? Promise.resolve()).catch(() => {}).then(() => writeJson(this.path, {version: 1, addons: this.list.map(({url, source, on, checked, folder}) => ({url, source, on, checked, folder}))})); return this.saving; }

  // ---- Asking ----
  async json(url, local, timeoutMs) {
    const response = await guardedFetch(url, {...this.reach, local, timeoutMs, headers: {accept: 'application/json', 'user-agent': agent}});
    if (!response.ok) { await response.body?.cancel(); throw Object.assign(Error(`It answered with an error (${response.status}).`), {status: response.status}); }
    try { return JSON.parse((await readBody(response, maxAnswer)).toString('utf8')); } catch (error) { if (error instanceof SyntaxError) throw Error('Its answer could not be read.', {cause: error}); throw error; }
  }
  /** One resource of an add-on. Answers are kept for `keep` ms, so going back does not ask again. */
  ask(addon, resource, type, id, extra, {keep = 0, timeoutMs = 25000} = {}) {
    const url = resourceUrl(addon.url, resource, type, id, extra), held = this.answers.get(url);
    if (held && held.until > this.now()) return held.answer;
    const answer = addon.folder ? folderAnswer(addon.folder, url) : this.json(url, isLocalHost(new URL(addon.url).hostname), timeoutMs);
    if (keep) {
      this.answers.set(url, {answer, until: this.now() + keep});
      answer.catch(() => this.answers.delete(url));
      if (this.answers.size > 200) this.answers.delete(this.answers.keys().next().value);
    }
    return answer;
  }
  addon(id) { const addon = this.list.find(item => item.id === id); if (!addon) throw Error('That add-on is not installed any more.'); return addon; }
  local(addon) { return isLocalHost(new URL(addon.url).hostname); }
  get active() { return this.list.filter(addon => addon.on); }
  builtIn() { return {id: 'cinemeta', url: cinemeta, on: true, manifest: {name: 'Cinemeta', resources: [{name: 'meta', types: ['movie', 'series'], prefixes: ['tt']}], catalogs: [], addonCatalogs: []}}; }

  // ---- Installing ----
  describe(url, manifest, folder) {
    const has = name => manifest.resources.some(item => item.name === name);
    return {name: manifest.name, version: manifest.version, description: manifest.description, server: folder ? 'From a folder on this PC' : new URL(url).host, logo: this.proxy.picture(manifest.logo, isLocalHost(new URL(url).hostname)), types: manifest.types,
      offers: {catalogues: manifest.catalogs.length, titles: has('meta'), streams: has('stream'), subtitles: has('subtitles')}, configurable: manifest.configurable, needsSetup: manifest.needsSetup, adult: manifest.adult, p2p: manifest.p2p, wantsHistory: manifest.wantsHistory};
  }
  installed() { return this.list.map(addon => ({id: addon.id, on: addon.on, ...this.describe(addon.url, addon.manifest, addon.folder)})); }

  /** Looks at an add-on without installing it. `offer` is what install() and setup() take. */
  async look(address) {
    const url = manifestUrl(address), source = await this.json(url, isLocalHost(new URL(url).hostname), 30000), manifest = readManifest(source, url);
    return this.offer(url, source, manifest);
  }
  offer(url, source, manifest, folder) {
    const offer = hashOf(url);
    this.offers.set(offer, {url, source, manifest, folder});
    return {offer, installed: this.list.some(addon => addon.id === offer), ...this.describe(url, manifest, folder)};
  }
  /** Looks at every add-on named in a text: {offers, failed: [{server, why}]}. Nothing is installed. */
  async import(text) {
    const addresses = addressesIn(String(text ?? '').slice(0, 8 * 1024 * 1024)).slice(0, maxAddons), found = [];
    if (!addresses.length) throw Error('There is no add-on address in that.');
    let next = 0;
    await Promise.all(Array.from({length: 8}, async () => {
      for (let i; (i = next++) < addresses.length;) try { found[i] = {offer: await this.look(addresses[i])}; } catch (error) { let server = 'An address'; try { server = new URL(manifestUrl(addresses[i])).host; } catch { /* not a web address */ } found[i] = {server, why: error.message}; }
    }));
    return {offers: found.filter(item => item.offer).map(item => item.offer), failed: found.filter(item => !item.offer)};
  }
  /** Looks at an add-on that is a folder of files. The path comes from the folder dialog, never from the window. */
  async lookFolder(folder) {
    const source = await folderManifest(folder), url = `https://${hashOf(folder.toLowerCase())}.folder.invalid/manifest.json`;
    return this.offer(url, source, readManifest(source, url), folder);
  }
  /** `beside`: keep another copy of the same add-on, as a list of add-ons may hold it with two setups. */
  async install(offer, beside = false) {
    const found = this.offers.get(offer);
    if (!found) throw Error('Look that add-on up again.');
    if (found.manifest.needsSetup) throw Error('This add-on has to be set up in your browser first. Its page then gives you a link to paste here.');
    const id = hashOf(found.url);
    if (!this.list.some(addon => addon.id === id)) {
      if (this.list.length >= maxAddons) throw Error(`There is room for ${maxAddons} add-ons. Remove one first.`);
      // The same add-on set up again gets a new address and takes the old one's place.
      const before = beside ? -1 : this.list.findIndex(addon => addon.manifest.id === found.manifest.id && new URL(addon.url).host === new URL(found.url).host), fresh = {id, url: found.url, source: found.source, manifest: found.manifest, on: true, checked: this.now(), ...(found.folder && {folder: found.folder})};
      if (before >= 0) this.list[before] = fresh; else this.list.push(fresh);
      await this.save();
    }
    return this.installed();
  }
  async remove(id) { this.list = this.list.filter(addon => addon.id !== id); await this.save(); return this.installed(); }
  async turn(id, on) { this.addon(id).on = on === true; await this.save(); return this.installed(); }
  async move(id, by) {
    const at = this.list.indexOf(this.addon(id)), to = Math.min(this.list.length - 1, Math.max(0, at + Math.sign(Number(by) || 0)));
    this.list.splice(to, 0, ...this.list.splice(at, 1)); await this.save();
    return this.installed();
  }
  /** The page in the browser where an add-on is set up; for the main process only. `id`: an installed one or an offer. */
  setupPage(id) {
    const found = this.list.find(addon => addon.id === id) ?? this.offers.get(id);
    if (!found?.manifest.configurable) throw Error('This add-on has no settings.');
    return found.url.replace(/\/manifest\.json(?=$|\?)/, '/configure');
  }
  /** Fetches manifests again once a day, because add-ons gain catalogues and languages. Failures change nothing. */
  async renew(maxAge = 24 * 60 * minute) {
    const old = this.list.filter(addon => this.now() - addon.checked > maxAge);
    await Promise.all(old.map(async addon => {
      try { const source = addon.folder ? await folderManifest(addon.folder) : await this.json(addon.url, this.local(addon), 20000); Object.assign(addon, {manifest: readManifest(source, addon.url), source, checked: this.now()}); } catch { /* the saved one stays in use */ }
    }));
    if (old.length) await this.save();
  }
  /** Add-ons listed by Stremio: the ones its makers wrote, then the community's. */
  async directory() {
    const from = {url: cinemeta}, lists = await Promise.all(['official', 'community'].map(async kind => (await this.ask(from, 'addon_catalog', 'all', kind, {}, {keep: 60 * minute})).addons));
    const seen = new Set();
    return lists.flatMap((list, i) => (Array.isArray(list) ? list : []).slice(0, 2000).map(item => {
      // What cannot run here, such as the parts of Stremio itself, is left out.
      try { const url = manifestUrl(item.transportUrl); if (isLocalHost(new URL(url).hostname) || seen.has(url)) return null; seen.add(url); const manifest = readManifest(item.manifest, url); return manifest.resources.length || manifest.needsSetup ? {...this.offer(url, item.manifest, manifest), official: i === 0} : null; } catch { return null; }
    })).filter(Boolean);
  }

  // ---- Catalogues ----
  catalogues() { return this.active.flatMap(addon => browsable(addon.manifest).map(item => ({...item, addon: addon.id, from: addon.manifest.name}))); }
  searches() { return this.active.flatMap(addon => searchable(addon.manifest).map(({type, id, name}) => ({type, id, name, addon: addon.id, from: addon.manifest.name}))); }
  card(addon, item) { const {id, type, name, shape, release} = item; return {id, type, name, shape, release, addon: addon.id, poster: this.proxy.picture(item.poster, this.local(addon))}; }
  async catalogue(addonId, type, id, {genre, search, skip} = {}) {
    const addon = this.addon(addonId), found = addon.manifest.catalogs.find(item => item.type === type && item.id === id);
    if (!found) throw Error('This add-on has no such catalogue any more.');
    const extra = {search: search && String(search).slice(0, 200), genre: genre && String(genre).slice(0, 200), skip: Number(skip) > 0 ? Math.floor(skip) : undefined}, offered = new Set(found.extra.map(item => item.name));
    for (const name of Object.keys(extra)) if (!offered.has(name)) delete extra[name];
    // A catalogue that needs a genre starts with its first one.
    for (const item of found.extra) if (item.required && item.name === 'genre' && !extra.genre) extra.genre = item.options[0];
    const answer = await this.ask(addon, 'catalog', type, id, extra, {keep: 10 * minute}), titles = readPreviews(answer?.metas, addon.url);
    for (const title of titles) this.remember(addon, title);
    return {titles: titles.map(title => this.card(addon, title)), count: Array.isArray(answer?.metas) ? answer.metas.length : 0};
  }

  // ---- One title ----
  remember(addon, title) {
    this.previews ??= new Map();
    const key = JSON.stringify([title.type, title.id]);
    if (!this.previews.has(key) && this.previews.size > 5000) this.previews.delete(this.previews.keys().next().value);
    this.previews.set(key, {addon, title});
  }
  /** What is known of a title: from the add-on it was found in, another one, or Stremio's own catalogue. */
  async title(type, id, addonId = null) {
    const known = this.previews?.get(JSON.stringify([type, id])), able = [...this.active, this.builtIn()].filter(addon => answers(addon.manifest, 'meta', type, id));
    able.sort((a, b) => (b.id === addonId) - (a.id === addonId));
    let meta = null, from = null, problem = null;
    for (const addon of able) {
      try { meta = readMeta((await this.ask(addon, 'meta', type, id, {}, {keep: 10 * minute}))?.meta, addon.url); if (meta) { from = addon; break; } } catch (error) { problem ??= error.message; }
    }
    // Some add-ons only have catalogues and streams; the card says enough for those.
    if (!meta && known) { meta = readMeta({...known.title, posterShape: known.title.shape, releaseInfo: known.title.release, imdbRating: known.title.rating}, known.addon.url); from = known.addon; }
    if (!meta) throw Error(problem ? `The details could not be loaded. ${problem}` : 'None of your add-ons knows this title.');
    this.titles ??= new Map();
    if (this.titles.size > 50) this.titles.delete(this.titles.keys().next().value);
    this.titles.set(JSON.stringify([type, id]), {meta, from});
    const local = this.local(from), picture = url => this.proxy.picture(url, local);
    return {...meta, poster: picture(meta.poster ?? known?.title.poster), background: picture(meta.background), from: from.manifest.name, problem: null,
      videos: meta.videos.map(({streams, ...video}) => ({...video, thumbnail: picture(video.thumbnail), own: !!streams}))};
  }
  /** Which add-ons to ask for streams of a video, in order. A video that brings its own streams is not asked about. */
  sources(type, id, videoId) {
    const held = this.held(type, id), own = held?.meta.videos.find(video => video.id === videoId)?.streams;
    return own ? [{addon: null, name: held.from.manifest.name}] : this.active.filter(addon => answers(addon.manifest, 'stream', type, videoId)).map(addon => ({addon: addon.id, name: addon.manifest.name}));
  }
  held(type, id) { return this.titles?.get(JSON.stringify([type, id])); }
  async streamsFrom(addonId, type, id, videoId) {
    const held = this.held(type, id), addon = addonId === null ? held?.from : this.addon(addonId);
    if (!addon) throw Error('Open that title again.');
    const list = addonId === null ? held.meta.videos.find(video => video.id === videoId)?.streams ?? [] : readStreams((await this.ask(addon, 'stream', type, videoId, {}, {timeoutMs: 45000}))?.streams, addon.url);
    return list.map(stream => {
      const key = hashOf(JSON.stringify([addon.id, type, videoId, stream]));
      this.streams.delete(key); this.streams.set(key, {stream, addon, type, id, videoId});
      if (this.streams.size > 5000) this.streams.delete(this.streams.keys().next().value);
      const {how, name, description, size, filename, site = null, link = null, why = null, group} = stream;
      return {id: key, how, name, description, size, filename, site, link, why, group};
    });
  }
  stream(key) { const found = this.streams.get(key); if (!found) throw Error('Open that title again.'); return found; }
  /** Opens a web stream for playing: {token, url, list}. */
  open(key) { const {stream, addon} = this.stream(key); if (stream.how !== 'web') throw Error('This stream is not a web address.'); return this.proxy.stream({url: stream.url, headers: stream.headers, local: this.local(addon)}); }
  /** The page a stream leads to, for the main process only. */
  page(key) { const {stream} = this.stream(key); if (stream.how !== 'page') throw Error('This stream has no web page.'); return stream.url; }

  // ---- Subtitles ----
  /** Every subtitle for a video, in the order of the add-ons: [{id, language, label, from}]. */
  async subtitlesFor(type, videoId, streamKey = null, file = {}) {
    const picked = streamKey ? this.streams.get(streamKey) : null, extra = {videoHash: picked?.stream.hash, videoSize: picked?.stream.size ?? file.videoSize, filename: picked?.stream.filename ?? file.filename};
    const lists = [{addon: picked?.addon, list: picked?.stream.subtitles ?? []}, ...await Promise.all(this.active.filter(addon => answers(addon.manifest, 'subtitles', type, videoId)).map(async addon => {
      try { return {addon, list: readSubtitles((await this.ask(addon, 'subtitles', type, videoId, extra, {keep: 10 * minute}))?.subtitles, addon.url)}; } catch { return {addon, list: []}; }
    }))];
    return lists.flatMap(({addon, list}) => list.map(item => {
      const id = hashOf(item.url);
      this.subtitles.delete(id); this.subtitles.set(id, {...item, addon});
      if (this.subtitles.size > 5000) this.subtitles.delete(this.subtitles.keys().next().value);
      return {id, language: item.language, label: item.label, from: addon.manifest.name};
    }));
  }
  async cues(id) {
    const item = this.subtitles.get(id);
    if (!item) throw Error('Those subtitles are not available any more.');
    const response = await guardedFetch(item.url, {...this.reach, local: this.local(item.addon), headers: {'user-agent': agent}});
    if (!response.ok) { await response.body?.cancel(); throw Error(`The subtitles could not be loaded (${response.status}).`); }
    return readCues(await readBody(response, 16 * 1024 * 1024), item.language);
  }

  async close() { await this.saving?.catch(() => {}); await this.proxy.close(); }
}
