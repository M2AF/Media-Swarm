import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import WebTorrent from 'webtorrent';
import {MediaSwarmEngine} from './engine.mjs';
import {convertArgs, playbackPlan} from './playback.mjs';
import {insideRoot, LibraryStore, maxGap} from './store.mjs';
import {parseRange, StreamServer} from './stream-server.mjs';
import {isLocalHost, parseSource} from './torrent-id.mjs';
import {answerLocation} from './tv.mjs';

// uTP's native socket would keep the test process open for 30 seconds; the app ends the engine process itself.
const offline = {dht: false, tracker: false, lsd: false, natUpnp: false, natPmp: false, utPex: false, utp: false};
const MiB = 1024 * 1024;
const temp = async t => { const dir = await mkdtemp(join(tmpdir(), 'media-swarm-')); t.after(() => rm(dir, {recursive: true, force: true})); return dir; };
const tree = async dir => (await readdir(dir, {recursive: true, withFileTypes: true})).filter(entry => entry.isFile()).map(entry => entry.name).sort();
const put = (store, index, data) => new Promise((done, fail) => store.put(index, data, error => error ? fail(error) : done()));
const get = (store, index, options) => new Promise((done, fail) => store.get(index, options, (error, data) => error ? fail(error) : done(data)));

test('magnet links lose the addresses that point at this PC or the home network', async () => {
  const hash = 'a'.repeat(40);
  const parsed = await parseSource(`magnet:?xt=urn:btih:${hash}&dn=x&xs=http://192.168.2.1/&x.pe=127.0.0.1:80&ws=http://10.0.0.1/a&ws=https://archive.org/a&tr=udp://localhost:1&tr=udp://tracker.example.org:80`);
  assert.equal(parsed.infoHash, hash);
  assert.equal(parsed.xs, undefined); assert.equal(parsed.peerAddresses, undefined);
  assert.deepEqual(parsed.urlList, ['https://archive.org/a']);
  assert.deepEqual(parsed.announce, ['udp://tracker.example.org:80']);
});
test('file paths, web addresses and rubbish are refused', async () => {
  for (const source of ['C:\\Windows\\win.ini', 'http://192.168.2.1/a.torrent', '', 'magnet:?dn=no-hash', Buffer.from('not a torrent'), new Uint8Array(), null]) await assert.rejects(parseSource(source));
});
test('local addresses are recognised in every form', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]', '192.168.2.14', '172.20.0.1', '100.64.0.9', '169.254.1.1', 'router', 'tv.local', 'fd00::1', '::ffff:127.0.0.1']) assert.equal(isLocalHost(host), true, host);
  for (const host of ['archive.org', '8.8.8.8', '172.32.0.1', '2606:4700::1111']) assert.equal(isLocalHost(host), false, host);
});
test('library paths cannot leave the folder', () => {
  for (const path of ['../a', 'a/../../b', 'C:\\a', '/a', '', '.', 'a:stream', '\\\\server\\x']) assert.throws(() => insideRoot('C:\\Library', path), undefined, path);
  assert.equal(insideRoot('C:\\Library', 'Movies/A (1920)/A (1920).mkv'), 'C:\\Library\\Movies\\A (1920)\\A (1920).mkv');
});
test('range headers', () => {
  assert.deepEqual(parseRange('bytes=0-', 10), {start: 0, end: 9});
  assert.deepEqual(parseRange('bytes=-3', 10), {start: 7, end: 9});
  assert.deepEqual(parseRange('bytes=2-99', 10), {start: 2, end: 9});
  assert.equal(parseRange('bytes=10-', 10), 'invalid');
  assert.equal(parseRange(undefined, 10), null);
});

test('a piece far ahead is parked, readable, and moved into place later', async t => {
  const dir = await temp(t), total = maxGap + 6 * MiB, data = randomBytes(total), path = join(dir, 'film.mkv');
  const store = new LibraryStore(MiB, {files: [{offset: 0, length: total}], length: total});
  await store.place([{fileIndex: 0, path}], {partsPath: join(dir, '.media-swarm', 'x.parts')});
  const count = total / MiB, piece = index => data.subarray(index * MiB, (index + 1) * MiB);
  await put(store, count - 1, piece(count - 1));
  assert.equal(store.slots.size, 1);
  assert.equal((await stat(path)).size, 0);
  assert.deepEqual(await get(store, count - 1, {offset: 5, length: 100}), piece(count - 1).subarray(5, 105));
  await assert.rejects(get(store, 0));
  for (let i = 0; i < count - 1; i++) await put(store, i, piece(i));
  await new Promise(done => store.close(done));
  assert.equal(store.slots.size, 0);
  assert.ok((await readFile(path)).equals(data));
  assert.deepEqual(await tree(dir), ['film.mkv']);
});
test('parked pieces survive a restart', async t => {
  const dir = await temp(t), total = maxGap + 4 * MiB, data = randomBytes(total), partsPath = join(dir, 'x.parts'), path = join(dir, 'a.mkv');
  const options = {files: [{offset: 0, length: total}], length: total}, last = total / MiB - 1;
  const first = new LibraryStore(MiB, options);
  await first.place([{fileIndex: 0, path}], {partsPath});
  await put(first, last, data.subarray(last * MiB));
  await new Promise(done => first.close(done));
  const second = new LibraryStore(MiB, options);
  await second.place([{fileIndex: 0, path}], {partsPath, resume: true});
  assert.ok((await get(second, last)).equals(data.subarray(last * MiB)));
  await new Promise(done => second.destroy(done));
});
test('an existing file in the library is never replaced', async t => {
  const dir = await temp(t), path = join(dir, 'mine.mkv');
  await writeFile(path, 'keep me');
  const store = new LibraryStore(MiB, {files: [{offset: 0, length: MiB}, {offset: MiB, length: MiB}], length: 2 * MiB});
  await assert.rejects(store.place([{fileIndex: 1, path: join(dir, 'new.mkv')}, {fileIndex: 0, path}], {partsPath: join(dir, 'x.parts')}), {code: 'EEXIST'});
  assert.equal(await readFile(path, 'utf8'), 'keep me');
  assert.deepEqual(await tree(dir), ['mine.mkv']);
  await new Promise(done => store.close(done));
});

test('stream addresses open one file, for one client, until revoked', async t => {
  const server = new StreamServer(), data = randomBytes(300000);
  t.after(() => server.close());
  let returned = 0;
  const file = {name: 'a b.mkv', length: data.length, read: async function * ({start, end}) { try { for (let at = start; at <= end; at += 65536) yield data.subarray(at, Math.min(at + 65536, end + 1)); } finally { returned++; } }};
  const {url, token} = await server.share(file, {mime: 'video/x-matroska'});
  const part = await fetch(url, {headers: {range: 'bytes=1000-200999'}});
  assert.equal(part.status, 206); assert.equal(part.headers.get('content-range'), 'bytes 1000-200999/300000');
  assert.ok(Buffer.from(await part.arrayBuffer()).equals(data.subarray(1000, 201000)));
  assert.equal((await fetch(url, {headers: {range: 'bytes=300000-'}})).status, 416);
  assert.equal((await fetch(url, {method: 'HEAD'})).headers.get('content-length'), '300000');
  assert.equal((await fetch(url, {method: 'POST'})).status, 405);
  assert.equal((await fetch(new URL('/', url))).status, 404);
  await server.revoke(token);
  assert.equal((await fetch(url)).status, 404);
  assert.equal(returned, 1);
  await assert.rejects(server.share(file, {address: '192.168.1.2'}));
  // 127.0.0.2 stands in for this PC's network address, and requests then come from an address that is not the TV's.
  const cast = await server.share(file, {client: '192.168.1.50', address: '127.0.0.2'});
  assert.equal((await fetch(cast.url)).status, 404);
  await server.revoke(cast.token);
  await assert.rejects(fetch(cast.url));
});

async function swarm(t, files) {
  const seeder = new WebTorrent(offline);
  t.after(() => new Promise(done => seeder.destroy(done)));
  const torrent = await new Promise(done => seeder.seed(files, {name: 'Pack', pieceLength: 65536, announceList: [], path: join(tmpdir(), 'media-swarm-seed-' + randomBytes(6).toString('hex'))}, done));
  t.after(() => rm(torrent.path, {recursive: true, force: true}));
  return {torrent, address: '127.0.0.1:' + seeder.torrentPort};
}
const named = (name, size) => Object.assign(randomBytes(size), {name});

test('only the chosen files reach the library, under their library names, and match the original', async t => {
  const root = await temp(t), files = [named('one.mkv', 700001), named('two.mkv', 1500003), named('three.mkv', 400007)];
  const {torrent, address} = await swarm(t, files);
  const engine = new MediaSwarmEngine(offline);
  t.after(() => engine.close());
  const info = await engine.inspect(torrent.torrentFile);
  assert.deepEqual(info.files.map(file => file.path), ['Pack/one.mkv', 'Pack/two.mkv', 'Pack/three.mkv']);
  assert.deepEqual(await tree(root), []);
  await assert.rejects(engine.stream(info.infoHash, 1));
  await assert.rejects(engine.start(info.infoHash, {root, placements: [{fileIndex: 1, relativePath: '../x.mkv'}]}));
  await engine.start(info.infoHash, {root, placements: [{fileIndex: 1, relativePath: 'TV/Show/Season 01/Show - S01E02.mkv'}]});
  const {url} = await engine.stream(info.infoHash, 1);
  engine.item(info.infoHash).torrent.addPeer(address);
  const tail = await fetch(url, {headers: {range: 'bytes=-1000'}});
  assert.ok(Buffer.from(await tail.arrayBuffer()).equals(files[1].subarray(-1000)));
  assert.ok(Buffer.from(await (await fetch(url)).arrayBuffer()).equals(files[1]));
  while (!engine.status(info.infoHash).files[0].done) await new Promise(done => setTimeout(done, 20));
  assert.deepEqual((await tree(root)).filter(name => !name.endsWith('.parts')), ['Show - S01E02.mkv']);
  // Adding a neighbour later reuses the shared edge pieces already parked.
  await engine.start(info.infoHash, {root, placements: [{fileIndex: 2, relativePath: 'TV/Show/Season 01/Show - S01E03.mkv'}]});
  while (!engine.status(info.infoHash).files.every(file => file.done)) await new Promise(done => setTimeout(done, 20));
  await engine.remove(info.infoHash);
  assert.ok((await readFile(join(root, 'TV/Show/Season 01/Show - S01E03.mkv'))).equals(files[2]));

  // A later run finds the finished files on disk without any peers.
  const again = new MediaSwarmEngine(offline);
  t.after(() => again.close());
  await again.inspect(torrent.torrentFile);
  await again.start(info.infoHash, {root, resume: true, placements: [{fileIndex: 1, relativePath: 'TV/Show/Season 01/Show - S01E02.mkv'}, {fileIndex: 2, relativePath: 'TV/Show/Season 01/Show - S01E03.mkv'}]});
  assert.deepEqual(again.status(info.infoHash).files.map(file => file.done), [true, true]);
  await again.remove(info.infoHash, {deleteFiles: true});
  assert.deepEqual(await tree(root), []);
});
test('a torrent nobody shares gives a clear error', async t => {
  const engine = new MediaSwarmEngine(offline);
  t.after(() => engine.close());
  await assert.rejects(engine.inspect('magnet:?xt=urn:btih:' + 'b'.repeat(40), {timeoutMs: 200}), /Nobody sharing/);
  assert.equal(engine.items.size, 0);
});

test('only what Electron cannot play is converted', () => {
  const mkv = 'matroska,webm', h264 = {codec: 'h264', pixFmt: 'yuv420p'}, hevc = {codec: 'hevc', pixFmt: 'yuv420p10le'};
  assert.deepEqual(playbackPlan({container: mkv, video: hevc, audio: {codec: 'aac'}}), {direct: true});
  assert.deepEqual(playbackPlan({container: 'flac', audio: {codec: 'flac'}}), {direct: true});
  assert.deepEqual(playbackPlan({container: mkv, video: hevc, audio: {codec: 'eac3'}}), {direct: false, video: 'copy', audio: 'convert'});
  assert.deepEqual(playbackPlan({container: 'avi', video: {codec: 'mpeg4'}, audio: {codec: 'mp3'}}), {direct: false, video: 'convert', audio: 'convert'});
  assert.deepEqual(playbackPlan({container: 'avi', video: h264, audio: {codec: 'aac'}}), {direct: false, video: 'copy', audio: 'copy'});
  const args = convertArgs('http://127.0.0.1:1/x', {video: 'copy', audio: 'convert'}, {codec: 'hevc', start: 90});
  assert.ok(args.indexOf('-protocol_whitelist') < args.indexOf('-i') && args.indexOf('-ss') < args.indexOf('-i') && args.includes('hvc1'));
});
test('a live stream has no length and stops its source when the player leaves', async t => {
  const server = new StreamServer(); let stopped;
  const ended = new Promise(done => { stopped = done; });
  t.after(() => server.close());
  const {url} = await server.share({name: 'live.mp4', length: null, read: async function * () { try { for (;;) { yield Buffer.alloc(1000); await new Promise(done => setTimeout(done, 2)); } } finally { stopped(); } }}, {mime: 'video/mp4'});
  const response = await fetch(url);
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-length'), null);
  const reader = response.body.getReader(); await reader.read(); await reader.cancel();
  await ended;
});
test('TV answers count only from the TV itself', () => {
  const answer = location => `HTTP/1.1 200 OK\r\nST: urn:schemas-upnp-org:device:MediaRenderer:1\r\nLOCATION: ${location}\r\n\r\n`;
  assert.equal(answerLocation(answer('http://192.168.2.14:9197/dmr'), '192.168.2.14'), 'http://192.168.2.14:9197/dmr');
  assert.equal(answerLocation(answer('http://192.168.2.99:9197/dmr'), '192.168.2.14'), null);
  assert.equal(answerLocation(answer('http://example.com/dmr'), 'example.com'), null);
});
