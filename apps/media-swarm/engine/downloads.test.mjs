import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp, readFile, readdir, rename, rm, writeFile, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import WebTorrent from 'webtorrent';
import {describeContents, planLibrary} from './contents.mjs';
import {cleanSettings, Downloads} from './downloads.mjs';
import {fetchTorrent} from './torrent-id.mjs';

const offline = {dht: false, tracker: false, lsd: false, natUpnp: false, natPmp: false, utPex: false, utp: false};
const file = (path, length = 700e6) => ({path, length});
const until = async (check, ms = 8000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw Error('Timed out waiting: ' + check); await new Promise(done => setTimeout(done, 15)); } };
const tree = async dir => (await readdir(dir, {recursive: true, withFileTypes: true})).filter(entry => entry.isFile() && !entry.name.endsWith('.parts') && !entry.name.endsWith('.torrent')).map(entry => entry.name).sort();

test('a multi-season show is grouped by season, with extras and programs left unticked', () => {
  const files = [2, 1].flatMap(s => [2, 1].map(e => file(`The Lantern Road/S0${s}/The.Lantern.Road.S0${s}E0${e}.1080p.mkv`))).concat(file('The Lantern Road/codec.exe', 9e5), file('The Lantern Road/poster.jpg', 5e4));
  const contents = describeContents({name: 'The Lantern Road S01-S02', files}, 'tv');
  assert.deepEqual(contents.groups.map(group => group.title), ['Season 1', 'Season 2', 'Other files']);
  assert.deepEqual(contents.groups[0].files.map(entry => entry.name), ['The Lantern Road - S01E01.mkv', 'The Lantern Road - S01E02.mkv']);
  assert.ok(contents.groups.slice(0, 2).every(group => group.files.every(entry => entry.chosen)));
  assert.ok(contents.groups[2].files.every(entry => !entry.chosen));
  assert.equal(contents.groups.flatMap(group => group.files).length, files.length);
});
test('one film in several formats offers the largest, and its name can be corrected', () => {
  const torrent = {name: 'NightHarbor1954rip', files: [file('NightHarbor1954rip/x.avi', 7e8), file('NightHarbor1954rip/x.ogv', 4e8), file('NightHarbor1954rip/x_512kb.mp4', 3e8)]};
  const contents = describeContents(torrent, 'movie', {title: 'Night Harbor', year: '1954'});
  assert.deepEqual(contents.groups[0].files.map(entry => entry.chosen), [true, false, false]);
  assert.equal(contents.folder, 'Movies');
  assert.equal(planLibrary(torrent, 'movie', {title: 'Night Harbor', year: 1954}, new Set([0])).paths.get(0), 'Movies/Night Harbor (1954).avi');
});
test('every type gives every file a path of its own', () => {
  const files = ['a.mkv', 'A.mkv', 'b/a.mkv', 'c.flac', 'readme', 'x.nfo', 'CON.mkv'].map(path => file('Mix/' + path, 1000));
  for (const type of ['movie', 'tv', 'music', 'other']) { const {paths} = planLibrary({name: 'Mix', files}, type); assert.equal(new Set([...paths.values()].map(path => path.toLowerCase())).size, files.length, type); }
  assert.throws(() => planLibrary({name: 'Mix', files}, 'games'));
});
test('settings are checked', () => {
  assert.equal(cleanSettings({downloadLimit: 5e6}).downloadLimit, 5e6);
  assert.equal(cleanSettings({seedRatio: null}).seedRatio, null);
  for (const bad of [{downloadLimit: 5}, {uploadLimit: '1'}, {seedRatio: -1}, {root: 'relative'}, {root: 7}]) assert.throws(() => cleanSettings(bad));
});
test('a torrent link may not lead to the home network, directly, by redirect or by name', async () => {
  const resolve = async host => [{address: host === 'sneaky.example.org' ? '192.168.2.1' : '93.184.216.34'}];
  const redirect = async () => new Response(null, {status: 302, headers: {location: 'http://192.168.2.1/a.torrent'}});
  await assert.rejects(fetchTorrent('http://127.0.0.1/a.torrent', {resolve}), /public/);
  await assert.rejects(fetchTorrent('https://sneaky.example.org/a.torrent', {resolve}), /public/);
  await assert.rejects(fetchTorrent('https://example.org/a.torrent', {resolve, fetcher: redirect}), /public/);
  assert.deepEqual(await fetchTorrent('https://example.org/a.torrent', {resolve, fetcher: async () => new Response('abc')}), new Uint8Array([97, 98, 99]));
});

async function setup(t, names = ['Show.S01E01.mkv', 'Show.S01E02.mkv'], size = 3e6) {
  const base = await mkdtemp(join(tmpdir(), 'media-swarm-dl-'));
  t.after(() => rm(base, {recursive: true, force: true}));
  const seeder = new WebTorrent(offline), files = names.map(name => Object.assign(randomBytes(size), {name}));
  const torrent = await new Promise(done => seeder.seed(files, {name: 'Show S01', pieceLength: 65536, announceList: [], path: join(base, 'seed')}, done));
  const open = [];
  t.after(async () => { for (const downloads of open) await downloads.close().catch(() => {}); await new Promise(done => seeder.destroy(done)); });
  const start = async () => { const downloads = new Downloads({data: join(base, 'data'), options: offline, tickMs: 25}); open.push(downloads); await downloads.load(); return downloads; };
  const connect = downloads => downloads.engine.item(torrent.infoHash).torrent.addPeer('127.0.0.1:' + seeder.torrentPort);
  return {base, root: join(base, 'library'), files, torrent, start, connect, hash: torrent.infoHash};
}
const state = (downloads, hash) => downloads.list().items.find(item => item.infoHash === hash)?.state;

test('download, pause, restart, resume, finish, stop sharing and play from disk', async t => {
  const {base, root, files, torrent, start, connect, hash} = await setup(t);
  const first = await start();
  const info = await first.inspect(torrent.torrentFile);
  assert.equal(info.contents.type, 'tv');
  await assert.rejects(first.add({infoHash: hash, type: 'tv', files: [0, 1]}), /library folder/);
  await first.setSettings({root, downloadLimit: 1.5e6, seedRatio: null});
  await assert.rejects(first.add({infoHash: hash, type: 'tv', files: []}), /at least one/);
  await first.add({infoHash: hash, type: 'tv', files: [0, 1]});
  connect(first);
  const began = Date.now();
  await until(() => first.list().items[0].downloaded > 1.5e6);
  assert.ok(Date.now() - began > 300, 'the speed limit slows the download');
  await first.pause(hash);
  assert.equal(state(first, hash), 'paused');
  const kept = first.list().items[0].downloaded;
  await first.resume(hash);
  assert.equal(state(first, hash), 'downloading');
  assert.ok(first.list().items[0].downloaded >= kept - 65536 * 40 && first.list().items[0].downloaded > 1e6, 'finished pieces are kept');
  await first.close();

  const second = await start();
  await until(() => state(second, hash) === 'downloading');
  assert.equal(second.settings.downloadLimit, 1.5e6);
  const resumed = second.engine.item(hash).torrent;
  assert.ok(second.list().items[0].downloaded > 1e6);
  await second.setSettings({downloadLimit: null});
  connect(second);
  await until(() => state(second, hash) === 'seeding');
  assert.ok(resumed.received < 6e6, 'only the missing part is fetched');
  assert.deepEqual(await tree(root), ['Show - S01E01.mkv', 'Show - S01E02.mkv']);
  assert.ok((await readFile(join(root, 'TV/Show/Season 01/Show - S01E02.mkv'))).equals(files[1]));

  // A sharing limit of zero ends sharing, but not while something is still playing.
  const play = await second.play(hash, 0);
  await second.setSettings({seedRatio: 0});
  await new Promise(done => setTimeout(done, 120));
  assert.equal(state(second, hash), 'seeding');
  assert.ok(Buffer.from(await (await fetch(play.url)).arrayBuffer()).equals(files[0]));
  await second.stop(play.token);
  await until(() => state(second, hash) === 'done');
  assert.equal(second.engine.items.size, 0);
  const offlinePlay = await second.play(hash, 1);
  assert.ok(Buffer.from(await (await fetch(offlinePlay.url)).arrayBuffer()).equals(files[1]));
  await second.close();
  assert.equal(JSON.parse(await readFile(join(base, 'data', 'downloads.json'), 'utf8')).items[0].state, 'done');
});

test('progress is saved without a clash when saves overlap', async t => {
  const {root, torrent, start, hash} = await setup(t);
  const downloads = await start();
  await downloads.inspect(torrent.torrentFile); await downloads.setSettings({root}); await downloads.add({infoHash: hash, type: 'tv', files: [0, 1]});
  await Promise.all(Array.from({length: 20}, () => downloads.saveBits(hash)));
  await Promise.all([downloads.saveBits(hash), downloads.pause(hash)]);
  assert.equal(state(downloads, hash), 'paused');
});

test('removing keeps the files unless asked, and adding again reuses them without downloading them', async t => {
  const {root, torrent, start, hash, connect} = await setup(t);
  const downloads = await start();
  await downloads.setSettings({root, seedRatio: null});
  const path = join(root, 'TV/Show/Season 01/Show - S01E01.mkv');
  await mkdir(dirname(path), {recursive: true});
  await writeFile(path, Buffer.alloc(3e6, 1)); // someone else's file of the same name and size
  await downloads.inspect(torrent.torrentFile);
  await downloads.add({infoHash: hash, type: 'tv', files: [0]});
  connect(downloads);
  await until(() => state(downloads, hash) === 'seeding');
  assert.deepEqual(await tree(root), ['Show - S01E01 (2).mkv', 'Show - S01E01.mkv']);
  assert.ok((await readFile(path)).equals(Buffer.alloc(3e6, 1)));
  await downloads.remove(hash);
  assert.equal(downloads.list().items.length, 0);
  await downloads.inspect(torrent.torrentFile);
  await downloads.add({infoHash: hash, type: 'tv', files: [0]});
  assert.ok(downloads.list().items[0].downloaded > 2.9e6);
  // Only the edge piece it shares with the unchosen episode is fetched again.
  connect(downloads);
  await until(() => state(downloads, hash) === 'seeding');
  assert.ok(downloads.engine.item(hash).torrent.received < 150000);
  await downloads.remove(hash, {deleteFiles: true});
  assert.deepEqual(await tree(root), ['Show - S01E01.mkv']);
});

test('more files can be added to a finished torrent', async t => {
  const {root, files, torrent, start, hash, connect} = await setup(t), downloads = await start();
  await downloads.setSettings({root, seedRatio: 0});
  await downloads.inspect(torrent.torrentFile);
  await downloads.add({infoHash: hash, type: 'tv', files: [0]});
  connect(downloads);
  await until(() => state(downloads, hash) === 'done');
  assert.match(downloads.list().items[0].map, /^9{120}$/);
  const again = await downloads.inspect(torrent.torrentFile);
  assert.deepEqual([again.listed, again.have], [true, [0]]);
  assert.equal(downloads.engine.items.size, 0, 'looking does not start anything');
  await writeFile(join(root, 'TV/Show/Season 01/Show - S01E02.mkv'), 'mine');
  await downloads.add({infoHash: hash, files: [0, 1]});
  connect(downloads);
  await until(() => state(downloads, hash) === 'done');
  assert.ok((await readFile(join(root, 'TV/Show/Season 01/Show - S01E02 (2).mkv'))).equals(files[1]));
  assert.equal(await readFile(join(root, 'TV/Show/Season 01/Show - S01E02.mkv'), 'utf8'), 'mine');
  assert.equal(downloads.list().items[0].files.length, 2);
});

test('removing a download never deletes a file that took the place of a finished one', async t => {
  const {root, files, torrent, start, hash, connect} = await setup(t), one = join(root, 'TV/Show/Season 01/Show - S01E01.mkv'), better = randomBytes(files[0].length);
  const first = await start();
  await first.setSettings({root, seedRatio: null});
  await first.inspect(torrent.torrentFile);
  await first.add({infoHash: hash, type: 'tv', files: [0, 1]});
  connect(first);
  await until(() => state(first, hash) === 'seeding');
  await first.close();
  await writeFile(one, better); // a better copy of the same size
  const second = await start();
  await until(() => state(second, hash) === 'missing');
  await second.remove(hash);
  assert.ok((await readFile(one)).equals(better));
  assert.equal((await tree(root)).length, 2);
});

test('removing an unfinished download removes the partial file, but never one that was there before', async t => {
  const {root, files, torrent, start, hash, connect} = await setup(t), downloads = await start(), mine = join(root, 'TV/Show/Season 01/Show - S01E01.mkv');
  await downloads.setSettings({root, seedRatio: null, downloadLimit: 5e5});
  await mkdir(dirname(mine), {recursive: true});
  await writeFile(mine, files[0]); // the same episode, already in the library
  await downloads.inspect(torrent.torrentFile);
  await downloads.add({infoHash: hash, type: 'tv', files: [0, 1]});
  connect(downloads);
  await until(() => downloads.list().items[0].files[1].progress > 0.05);
  await downloads.remove(hash);
  assert.deepEqual(await tree(root), ['Show - S01E01.mkv']);
  assert.ok((await readFile(mine)).subarray(0, 2.9e6).equals(files[0].subarray(0, 2.9e6)));
});

test('finished files that were moved are reported, not downloaded again by themselves', async t => {
  const {root, base, torrent, start, hash, connect} = await setup(t);
  const first = await start();
  await first.setSettings({root, seedRatio: null});
  await first.inspect(torrent.torrentFile);
  await first.add({infoHash: hash, type: 'tv', files: [0, 1]});
  connect(first);
  await until(() => state(first, hash) === 'seeding');
  await first.close();
  await rename(join(root, 'TV/Show/Season 01/Show - S01E01.mkv'), join(base, 'moved.mkv'));
  const second = await start();
  await until(() => state(second, hash) === 'missing');
  await second.resume(hash);
  assert.equal(state(second, hash), 'downloading');
  const [moved, kept] = second.list().items[0].files.map(entry => entry.progress);
  assert.ok(moved < 0.1 && kept > 0.9);
  await second.pause(hash);
  await rename(root, root + '-unplugged');
  await second.resume(hash);
  assert.equal(state(second, hash), 'error');
  assert.match(second.list().items[0].error, /not available/);
});

test('a finished file that was edited is not overwritten after a restart, and deleting tidies empty folders', async t => {
  const {root, torrent, start, hash, connect} = await setup(t), first = await start(), path = join(root, 'TV/Show/Season 01/Show - S01E01.mkv');
  await first.setSettings({root, seedRatio: null});
  await first.inspect(torrent.torrentFile);
  await first.add({infoHash: hash, type: 'tv', files: [0, 1]});
  connect(first);
  await until(() => state(first, hash) === 'seeding');
  await first.close();
  const edited = await readFile(path); edited.write('new tags'); await writeFile(path, edited);
  const second = await start();
  await until(() => state(second, hash) === 'missing');
  assert.ok((await readFile(path)).equals(edited));
  assert.equal(second.engine.items.size, 0);
  await second.remove(hash, {deleteFiles: true});
  assert.deepEqual((await readdir(root)).filter(name => name !== 'Torrent Files'), []);
});

test('named .torrent copies are saved to Torrent Files by default, kept on removal, and optional in settings', async t => {
  const {root, base, torrent, start, hash} = await setup(t);
  const downloads = await start();
  await downloads.setSettings({root, seedRatio: null});
  assert.equal(downloads.settings.saveTorrentFiles, true);
  await downloads.inspect(torrent.torrentFile);
  await downloads.add({infoHash: hash, type: 'tv', names: {title: 'Show', year: 2024}, files: [0]});
  const savedCopy = join(root, 'Torrent Files', 'Show (2024).torrent');
  assert.ok((await readFile(savedCopy)).equals(torrent.torrentFile));
  await downloads.remove(hash, {deleteFiles: true});
  assert.ok((await readFile(savedCopy)).equals(torrent.torrentFile), 'tracked .torrent copy is kept for seeding');

  const customDir = join(base, 'custom-torrents');
  await downloads.setSettings({torrentFolder: customDir});
  await downloads.inspect(torrent.torrentFile);
  await downloads.add({infoHash: hash, type: 'tv', names: {title: 'Custom Copy'}, files: [0]});
  assert.ok((await readFile(join(customDir, 'Custom Copy.torrent'))).equals(torrent.torrentFile));
  await downloads.remove(hash, {deleteFiles: true});

  const disabledDir = join(base, 'disabled-torrents');
  await downloads.setSettings({saveTorrentFiles: false, torrentFolder: disabledDir});
  await downloads.inspect(torrent.torrentFile);
  await downloads.add({infoHash: hash, type: 'tv', names: {title: 'Should Skip'}, files: [0]});
  assert.deepEqual(await readdir(disabledDir).catch(() => []), []);
});

test('temporary Play streams auto-delete when stopped, while Download keeps files', async t => {
  const {root, torrent, start, hash, connect} = await setup(t);
  const downloads = await start();
  await downloads.setSettings({root, seedRatio: null, deleteAfterStream: true});
  await downloads.inspect(torrent.torrentFile);
  await downloads.add({infoHash: hash, type: 'tv', files: [0], temporary: true});
  connect(downloads);
  const played = await downloads.play(hash, 0);
  await until(() => downloads.list().items[0]?.files[0]?.progress > 0.1);
  assert.equal(downloads.items.get(hash)?.temporary, true);
  await downloads.stop(played.token);
  assert.equal(downloads.items.has(hash), false);
  assert.deepEqual(await tree(root), []);
});

test('a damaged download list is set aside', async t => {
  const {base, start} = await setup(t);
  await mkdir(join(base, 'data'), {recursive: true});
  await writeFile(join(base, 'data', 'downloads.json'), '{"items": [');
  const downloads = await start();
  assert.equal(downloads.list().items.length, 0);
  assert.ok((await readdir(join(base, 'data'))).some(name => name.includes('damaged')));
});
