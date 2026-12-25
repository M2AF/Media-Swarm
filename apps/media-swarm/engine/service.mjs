// Process entry for the engine: an Electron utility process, or a plain child process with an IPC channel.
// Requests are {id, method, args}; replies are {id, result} or {id, error}; {update} carries the download list, {library} the library and
// {tv} what a TV is doing.
import {createHash} from 'node:crypto';
import {setDefaultResultOrder} from 'node:dns';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
// Avoid IPv6 fallback stalls on Windows while BitTorrent sockets are active.
try { setDefaultResultOrder('ipv4first'); } catch { /* ignore */ }
import {AddonDesk} from './addon-desk.mjs';
import {Collection} from './collection.mjs';
import {Discover} from './discover.mjs';
import {Downloads} from './downloads.mjs';
import {ArtworkSources} from './artwork.mjs';
import {fetchTorrent} from './torrent-id.mjs';
import {Caster} from './cast.mjs';
import {OwnSubtitles} from './subtitles.mjs';
import {SoulseekService} from './soulseek.mjs';
import {Watchlist} from './watchlist.mjs';

const methods = new Set(['inspect', 'more', 'place', 'contents', 'discard', 'add', 'pause', 'resume', 'remove', 'setSettings', 'play', 'playExternal', 'stop', 'watched', 'list']);
const libraryMethods = new Set(['library', 'refresh', 'details', 'titlePlace', 'playFile', 'setWatched', 'hideNext', 'findArt', 'setArt']);
const discoverMethods = {'discover': 'home', 'discover-feed': 'homeFeed', 'discover-more': 'feedMore', 'discover-music': 'homeMusic', 'discover-search': 'search', 'discover-title': 'found', 'discover-episode': 'episodeVersions', 'discover-picture': 'picture', 'discover-get': 'get', 'discover-choose': 'choose', 'discover-name': 'whereName', 'soulseek-get': 'soulseekGet', 'soulseek-play': 'soulseekPlay'};
const sourceMethods = {'sources-get': 'getConfig', 'sources-torrentio': 'setTorrentio', 'sources-add': 'addCustom', 'sources-update': 'updateCustom', 'sources-remove': 'removeCustom', 'sources-test': 'testCustom', 'debrid-keys': 'setDebrid'};
const soulseekMethods = {'soulseek-status': 'status', 'soulseek-creds': 'setCredentials'};
const watchlistMethods = {'watchlist-get': 'get', 'watchlist-toggle': 'toggle', 'watchlist-record': 'record', 'watchlist-hide': 'hideRecent'};
const addonMethods = {'addons-list': 'installed', 'addons-look': 'look', 'addons-import': 'import', 'addons-look-folder': 'lookFolder', 'addons-install': 'install', 'addons-remove': 'remove', 'addons-turn': 'turn', 'addons-move': 'move', 'addons-directory': 'directory', 'addons-setup-page': 'setupPage',
  'addons-catalogues': 'catalogues', 'addons-searches': 'searches', 'addons-catalogue': 'catalogue', 'addons-title': 'title', 'addons-sources': 'sources', 'addons-streams': 'streamsFrom', 'addons-page': 'page', 'addons-get': 'get', 'addons-choose': 'choose', 'addons-play': 'play', 'discover-play': 'playVersion',
  'addons-subtitles': 'subtitlesOf', 'addons-cues': 'cues'};
const tvMethods = {'tv-find': 'find', 'tv-control': 'control'}, subtitleMethods = {'subtitles-own': 'of', 'subtitles-add': 'add', 'subtitles-cues': 'cues'};
const port = process.parentPort;
const send = message => port ? port.postMessage(message) : process.connected && process.send(message);
const {data, options: {standIn, tvs, ...options}, tools} = JSON.parse(process.env.MEDIA_SWARM_SERVICE);
// Checks name a server on this PC that answers for every outside address, so they never leave it.
const fetcher = standIn ? async (url, init) => { const {body, status, headers} = await fetch(standIn + encodeURIComponent(url), init); return new Response(body, {status, headers}); } : fetch;
const downloads = new Downloads({data, options: {...options, fetcher}, tools, onChange: update => send({update})});
const sources = new ArtworkSources({fetcher, ffmpeg: tools?.ffmpeg});
const collection = new Collection({data, downloads, sources, onChange: library => send({library})});
const soulseek = new SoulseekService();
const discover = new Discover({data, downloads, collection, sources, fetcher, soulseek, ...(standIn && {torrent: url => fetchTorrent(url, {fetcher, resolve: async () => []})})});
const watchlist = new Watchlist({data});
const addons = new AddonDesk({data, downloads, discover, collection, fetcher, ...(standIn && {resolve: async () => []})});
const subtitles = new OwnSubtitles({downloads, tools});
// Checks name pretend TVs on this PC, so they never search the home network.
const caster = downloads.tv = new Caster({downloads, tools, onState: tv => send({tv}), cuesOf: id => String(id).startsWith('own-') ? subtitles.cues(id) : addons.cues(id), ...(tvs && {search: async () => tvs})});
// The app and the Nebula add-on share one library, and two engines must not write to the same files. A named pipe can have only
// one owner and is given up when its process ends, however it ends. A second engine waits until the first one is closed.
let taken = false;
async function claim() {
  if (process.platform !== 'win32') return;
  const lock = createServer(socket => socket.destroy()), name = '\\\\.\\pipe\\media-swarm-' + createHash('sha256').update(resolve(data).toLowerCase()).digest('hex').slice(0, 24);
  for (;;) {
    const error = await new Promise(done => { lock.once('error', done); lock.listen(name, () => { lock.off('error', done); done(null); }); });
    if (error && error.code !== 'EADDRINUSE') throw error;
    taken = !!error;
    if (!error) return;
    await delay(1000);
  }
}
const loaded = claim().then(() => downloads.load()).then(() => Promise.all([collection.load(), discover.load(), watchlist.load(), addons.load()]));
loaded.then(() => addons.renew()).catch(() => {});
let closing;

async function receive({id, method, args = []}) {
  if (method === 'close' && taken) process.exit(0);
  if (method === 'close') return closing ??= loaded.then(() => soulseek.disconnect()).then(() => caster.close()).then(() => addons.close()).then(() => collection.close()).then(() => downloads.close()).catch(() => {}).finally(() => process.exit(0));
  try {
    const target = methods.has(method) ? downloads : libraryMethods.has(method) ? collection : null, named = [[tvMethods, caster], [subtitleMethods, subtitles], [watchlistMethods, watchlist], [soulseekMethods, soulseek]].find(([names]) => Object.hasOwn(names, method));
    if (!target && !named && !Object.hasOwn(discoverMethods, method) && !Object.hasOwn(sourceMethods, method) && !Object.hasOwn(addonMethods, method)) throw Error('Unknown request.');
    // The host hands over the keys once, right after the start; they are for later when another engine is still open.
    if (taken && method !== 'debrid-keys' && method !== 'soulseek-creds') throw Error('Media Swarm is already open, in its own window or in Nebula. Close it there to use it here.');
    await loaded;
    const result = target ? await target[method](...args)
      : named ? await named[1][named[0][method]](...args)
      : Object.hasOwn(discoverMethods, method) ? await discover[discoverMethods[method]](...args)
      : Object.hasOwn(addonMethods, method) ? await addons[addonMethods[method]](...args)
      : await discover.torrentSources[sourceMethods[method]](...args);
    send({id, result: result ?? null});
  } catch (error) { send({id, error: discover.torrentSources.hide(error.message)}); }
}
if (port) port.on('message', event => receive(event.data));
else { process.on('message', receive); process.on('disconnect', () => receive({method: 'close'})); }
