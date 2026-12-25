import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readdir, readFile, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {keyVault} from '../electron.mjs';
import {MediaSwarmHost} from '../host.mjs';
import {cleanDebridKeys, debridLink, debridProblem, debridRefusal} from './debrid.mjs';
import {buildTorrentioConfigPath, defaultTorrentioConfig, parseStremioStream, TORRENTIO_ORIGIN, TorrentSources} from './sources.mjs';

const key = 'TESTKEY0123456789ABCDEF', hash = 'c'.repeat(40);
const link = (service = 'realdebrid', index = 3) => `${TORRENTIO_ORIGIN}/resolve/${service}/${key}/${hash}/Film.mkv/${index}/Film.mkv`;

test('keys that could change the address are never used, and the others go into the Torrentio address', () => {
  assert.deepEqual(cleanDebridKeys({realdebrid: key, torbox: 'a/../b|providers=x', alldebrid: 'short', premiumize: null, other: key}), {realdebrid: key});
  const path = buildTorrentioConfigPath(defaultTorrentioConfig(), {realdebrid: key, torbox: key});
  assert.ok(path.startsWith('providers=') && path.endsWith(`|realdebrid=${key}|torbox=${key}`), path);
  assert.doesNotMatch(buildTorrentioConfigPath(defaultTorrentioConfig()), /debrid|torbox|premiumize/);
});

test('a stream the service has plays from it, and one it still has to fetch stays a torrent', () => {
  const has = parseStremioStream({name: '[RD+] Torrentio\n4k DV', title: 'Film.2020.2160p.DV.WEB-DL\n👤 9 💾 12 GB ⚙️ 1337x', url: link()});
  assert.deepEqual([has.infoHash, has.fileIdx, has.seeders, has.debrid.label, has.debrid.url], [hash, 3, 9, 'Real-Debrid', link()]);
  assert.match(has.magnet, new RegExp(hash)); assert.doesNotMatch(has.magnet, new RegExp(key));
  const not = parseStremioStream({name: '[TB download] Torrentio\n1080p', title: 'Film', url: link('torbox', 'undefined')});
  assert.deepEqual([not.infoHash, not.fileIdx, not.debrid], [hash, null, undefined]);
  assert.equal(debridLink({name: '[RD+] x', url: link().replace('torrentio.strem.fun', 'other.example')}, TORRENTIO_ORIGIN), null);
  assert.match(debridProblem({name: 'Torrentio\nRD error', title: 'Invalid RealDebrid ApiKey/Token!'}), /^Real-Debrid did not accept/);
  assert.match(debridProblem({name: 'Torrentio\nTB error', title: 'TorBox is currently unavailable!\nPlease try again later.'}), /^TorBox is not available/);
  assert.match(debridRefusal(TORRENTIO_ORIGIN + '/videos/downloading_v3.mp4', 'TorBox', TORRENTIO_ORIGIN), /^TorBox is still fetching/);
  assert.match(debridRefusal(TORRENTIO_ORIGIN + '/videos/something_new.mp4', 'TorBox', TORRENTIO_ORIGIN), /^TorBox could not play/);
  assert.equal(debridRefusal('https://cdn.example/videos/downloading_v3.mp4', 'TorBox', TORRENTIO_ORIGIN), null);
});

test('a refused key is explained and does not hide the plain torrents; the same file is listed once, from the service', async () => {
  const asked = [], refused = {streams: [{name: 'Torrentio\nRD error', title: 'Invalid RealDebrid ApiKey/Token!', url: TORRENTIO_ORIGIN + '/videos/failed_access_v3.mp4'}]}, plain = {streams: [{name: 'Torrentio\n1080p', title: 'Film 1080p\n👤 5', infoHash: hash, fileIdx: 3}]};
  const sources = new TorrentSources({data: '.', fetcher: async url => { asked.push(url); return Response.json(url.includes('realdebrid=') ? refused : plain); }});
  assert.deepEqual(sources.setDebrid({realdebrid: key}).debrid.map(({id, set}) => [id, set]), [['realdebrid', true], ['torbox', false], ['alldebrid', false], ['premiumize', false]]);
  assert.doesNotMatch(JSON.stringify(sources.getConfig()), new RegExp(key));
  const {streams, notice} = await sources.streamsFor({type: 'movie', imdb: 'tt1', title: 'Film'});
  assert.deepEqual([asked.length, streams.length, streams[0].debrid], [2, 1, undefined]); assert.match(notice, /did not accept/);
  const [only, ...more] = sources.dedupeAndRank([parseStremioStream({...plain.streams[0], title: 'Film 1080p\n👤 500'}), parseStremioStream({name: '[RD+] Torrentio\n1080p', title: 'Film 1080p\n👤 5', url: link()})]);
  assert.deepEqual([only.debrid.service, more.length], ['realdebrid', 0]);
  sources.fetcher = async url => { throw Error('failed: ' + url); };
  assert.doesNotMatch(JSON.stringify(await sources.streamsFor({type: 'movie', imdb: 'tt1', title: 'Film'})), new RegExp(key));
});

test('a saved key is encrypted on disk, reaches the engine after a restart, and never comes back to the window', async t => {
  const base = await mkdtemp(join(tmpdir(), 'media-swarm-debrid-')), data = join(base, 'data'), file = join(base, 'profile', 'keys.bin'), sent = [], opened = [];
  let clip = false;
  // Torrentio, and the server of the debrid service that it leads to.
  const standIn = createServer((req, res) => {
    const url = decodeURIComponent(req.url.slice(1)); sent.push(url);
    if (url.includes('/stream/movie/')) return void res.end(JSON.stringify({streams: url.includes('realdebrid=' + key) ? [{name: '[RD+] Torrentio\n1080p', title: 'Film 1080p\n👤 5', url: link()}] : []}));
    if (url.includes('/resolve/')) return void res.writeHead(302, {location: clip ? TORRENTIO_ORIGIN + '/videos/downloading_v3.mp4' : 'https://cdn.example/film.mp4'}).end();
    if (/film\.mp4|\/videos\//.test(url)) return void res.writeHead(206, {'content-type': 'video/mp4', 'content-range': 'bytes 0-3/4'}).end('film');
    res.writeHead(404).end('{}');
  }).listen(0, '127.0.0.1');
  await once(standIn, 'listening');
  const coded = {isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text).map(byte => byte ^ 90), decryptString: bytes => Buffer.from(bytes.map(byte => byte ^ 90)).toString()};
  const start = vault => {
    const host = new MediaSwarmHost({data, keys: vault, onUpdate: () => {}, onStopped: () => {}, openPage: url => opened.push(url), options: {natUpnp: false, natPmp: false, dht: false, tracker: false, lsd: false, standIn: `http://127.0.0.1:${standIn.address().port}/`},
      fork: (path, env) => { const child = fork(fileURLToPath(new URL('service.mjs', import.meta.url)), [], {env: {...process.env, ...env}}); child.postMessage = message => child.send(message); return child; }});
    host.start(); return host;
  };
  const answers = [], ask = async (host, method, ...args) => { const answer = await host.request(method, args).catch(error => ({error: error.message})); answers.push(answer); return answer; };
  let host = start(keyVault(file, coded));
  t.after(async () => { await host.close(); standIn.closeAllConnections(); standIn.close(); await rm(base, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}); });

  assert.match((await ask(host, 'debrid-keys', {})).error, /Unknown request/);
  assert.match((await ask(host, 'sources-debrid', 'realdebrid', 'nope')).error, /does not look like a Real-Debrid key/);
  assert.match((await ask(host, 'sources-debrid', 'nobody', key)).error, /Unknown debrid service/);
  assert.equal((await ask(host, 'sources-debrid', 'realdebrid', ` ${key} `)).debrid[0].set, true);
  await ask(host, 'sources-debrid-page', 'torbox'); assert.deepEqual(opened, ['https://torbox.app/settings']);
  assert.ok((await readFile(file)).length > key.length); assert.doesNotMatch(await readFile(file, 'latin1'), new RegExp(key));
  await host.close();

  host = start(keyVault(file, coded));
  assert.equal((await ask(host, 'sources-get')).debrid[0].set, true, 'handed over again after a restart');
  const found = await ask(host, 'discover-title', 'tt0000001', {id: 'tt0000001', type: 'movie', title: 'Film', year: 2020});
  assert.deepEqual([found.versions.length, found.versions[0].debrid], [1, 'Real-Debrid']);
  const playing = await ask(host, 'discover-play', found.versions[0].id, {});
  assert.match(playing.error ?? playing.url, /^This stream did not start|^http:\/\/127\.0\.0\.1/); assert.ok(sent.some(url => url === 'https://cdn.example/film.mp4'));
  clip = true;
  assert.match((await ask(host, 'discover-play', found.versions[0].id, {})).error, /^Real-Debrid is still fetching/);
  assert.equal((await ask(host, 'sources-debrid', 'realdebrid', null)).debrid[0].set, false);
  await assert.rejects(readFile(file), {code: 'ENOENT'});
  assert.doesNotMatch(JSON.stringify(answers), new RegExp(key));
  for (const name of await readdir(data, {recursive: true, withFileTypes: true})) if (name.isFile()) assert.doesNotMatch(await readFile(join(name.parentPath, name.name), 'latin1'), new RegExp(key), name.name);
  await assert.rejects(keyVault(file, {isEncryptionAvailable: () => false}).write({realdebrid: key}), /not saved/);
});
