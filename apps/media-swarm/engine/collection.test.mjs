import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {ArtworkSources, imageType, normal} from './artwork.mjs';
import {Collection} from './collection.mjs';
import {describeContents, planLibrary} from './contents.mjs';
import {Downloads} from './downloads.mjs';
import {buildTitles, mainFiles, scanRoot} from './shelves.mjs';
import {WatchHistory} from './watch.mjs';

const offline = {dht: false, tracker: false, lsd: false, natUpnp: false, natPmp: false, utPex: false, utp: false};
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60)]);
const closing = new WeakMap(); // what a test has open; it is closed before its folder is removed
const folder = async t => { const base = await mkdtemp(join(tmpdir(), 'media-swarm-lib-')); t.after(async () => { for (const close of closing.get(t) ?? []) await close(); await rm(base, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}); }); return base; };
const put = async (root, paths) => { for (const path of paths) { await mkdir(dirname(join(root, path)), {recursive: true}); await writeFile(join(root, path), /\.(jpg|png)$/.test(path) ? jpeg : 'data ' + path); } };
const until = async (check, ms = 5000) => { const end = Date.now() + ms; for (;;) { const value = await check(); if (value) return value; if (Date.now() > end) throw Error('Timed out waiting: ' + check); await new Promise(done => setTimeout(done, 10)); } };
const media = (path, extra) => ({root: 'L:', path, kind: /\.(flac|mp3)$/.test(path) ? 'audio' : 'video', length: 1000, added: 1, ...extra});

test('films, shows and albums are read back from the library folders', () => {
  const titles = buildTitles([
    'Movies/Night Harbor (1954)/Night Harbor (1954).mkv', 'Movies/Night Harbor (1954)/Extras/Trailer.mkv', 'Movies/Old.Mill.1948.1080p.mkv',
    'TV/The Lantern Road/Season 02/The Lantern Road - S02E01.mkv', 'TV/The Lantern Road/Season 01/The Lantern Road - S01E10 - Fog.mkv', 'TV/The Lantern Road/Season 01/The Lantern Road - S01E02 - The Harbor.mkv', 'TV/The Lantern Road/Season 00/The Lantern Road - S00E01 - Pilot.mkv', 'TV/The Lantern Road/Extras/Making of.mkv',
    'Music/Mira Vale/River Songs (2019)/Disc 01/01 - The Ford.flac', 'Music/Mira Vale/River Songs (2019)/Disc 02/01 - Stones.flac', 'Music/Mira Vale/Loose.mp3', 'Other/Talks/Day one.mp4', 'Elsewhere/x.mkv'].map(path => media(path)));
  const by = name => titles.find(title => title.title === name);
  assert.equal(titles.length, 6);
  assert.deepEqual([by('Night Harbor').year, by('Night Harbor').groups.map(group => group.title)], [1954, ['Film', 'Extras']]);
  assert.equal(by('Old Mill').year, 1948);
  const show = by('The Lantern Road');
  assert.deepEqual(show.groups.map(group => group.title), ['Season 1', 'Season 2', 'Specials', 'Extras']);
  assert.deepEqual(mainFiles(show).map(file => [file.season, file.number, file.name]), [[1, 2, 'The Harbor'], [1, 10, 'Fog'], [2, 1, 'Episode 1']]);
  assert.deepEqual([by('River Songs').artist, by('River Songs').year, by('River Songs').groups.map(group => [group.title, group.files[0].name])], ['Mira Vale', 2019, [['Disc 1', 'The Ford'], ['Disc 2', 'Stones']]]);
  assert.equal(by('Other songs').artist, 'Mira Vale');
  assert.equal(new Set(titles.map(title => title.id)).size, 6);
});

test('album covers are saved beside the songs and ticked, other pictures are not', () => {
  const torrent = {name: 'Mira Vale - River Songs (2019)', files: ['01 - The Ford.flac', 'cover.jpg', 'scans/page 3.jpg'].map(name => ({path: 'Mira Vale - River Songs (2019)/' + name, length: 5e6}))};
  assert.equal(planLibrary(torrent, 'music').paths.get(1), 'Music/Mira Vale/River Songs (2019)/cover.jpg');
  assert.deepEqual(describeContents(torrent, 'music').groups.flatMap(group => group.files).filter(file => file.chosen).map(file => file.index).sort(), [0, 1]);
  assert.ok(describeContents({name: 'Film 1999', files: [{path: 'f/Film.1999.mkv', length: 7e8}, {path: 'f/cover.jpg', length: 5}]}, 'movie').groups.flatMap(group => group.files).every(file => file.kind !== 'picture' || !file.chosen));
});

test('watch history keeps useful positions only and survives a restart', async t => {
  const path = join(await folder(t), 'watched.json'), watch = new WatchHistory(path);
  await watch.load();
  assert.equal(watch.record('TV/A/a.mkv', 5, 3000), false);
  assert.equal(watch.record('TV/A/a.mkv', NaN, 3000), false);
  assert.equal(watch.record('Music/A/a.flac', 100, 240, 'audio'), false);
  assert.equal(watch.record('Music/A/concert.flac', 900, 5400, 'audio'), true);
  assert.equal(watch.record('TV/A/a.mkv', 1200, 3000), true);
  assert.equal(watch.record('TV/A/b.mkv', 2900, 3000), true);
  await watch.save();
  const again = new WatchHistory(path); await again.load();
  assert.equal(again.resumeAt('tv/a/A.mp4'), 1200, 'the ending and the case do not matter');
  assert.deepEqual([again.get('TV/A/b.mkv').done, again.resumeAt('TV/A/b.mkv')], [true, 0]);
  await writeFile(path, '{"files": {"x": {"position": "no"}, "__proto__": 3'); // cut off
  const broken = new WatchHistory(path); await broken.load();
  assert.equal(broken.files.size, 0);
  assert.ok((await readdir(dirname(path))).some(name => name.includes('damaged')));
});

function fakeWeb(log = []) {
  const json = value => new Response(JSON.stringify(value), {headers: {'content-type': 'application/json'}});
  let busy = 2;
  return async (address, options) => {
    const url = new URL(address); log.push(address);
    assert.equal(options.headers.cookie, undefined);
    if (url.pathname.startsWith('/catalog/movie')) return json({metas: [{id: 'tt1', name: 'Night Harbor', releaseInfo: '1999'}, {id: 'tt2', name: 'The Night Harbor', releaseInfo: '1954'}, {id: '../evil', name: 'Night Harbor', releaseInfo: '1954'}]});
    if (url.pathname.startsWith('/catalog/series')) return json({metas: [{id: 'tt9', name: 'Lantern Road Stories', releaseInfo: '2001'}, {id: 'tt3', name: 'The Lantern Road', releaseInfo: '2001–2004'}]});
    if (url.pathname === '/meta/movie/tt2.json') return json({meta: {description: 'A keeper&apos;s\n last night.', genres: ['Drama'], runtime: '96 min', releaseInfo: '1954'}});
    if (url.pathname === '/meta/series/tt3.json') return json({meta: {description: 'Two roads.', releaseInfo: '2001', videos: [{season: 1, episode: 1, name: 'The Harbor'}, {season: 1, episode: 2, name: 'Stones'}]}});
    if (url.hostname === 'musicbrainz.org') return busy-- > 0 ? new Response('{}', {status: 503}) : json({'release-groups': [{id: '550bf4b9-92ca-30ba-9ea2-8b45f9d081f1', title: 'River Songs', 'first-release-date': '2019-02-01', 'artist-credit': [{name: 'Mira Vale'}]}]});
    if (url.hostname === 'coverartarchive.org') return new Response(null, {status: 307, headers: {location: 'http://archive.org/download/x.jpg'}});
    if (url.hostname === 'archive.org' || url.hostname === 'images.metahub.space') return new Response(jpeg);
    throw Error('Unexpected address ' + address);
  };
}
const sources = (log, extra = {}) => Object.assign(new ArtworkSources({fetcher: fakeWeb(log), wait: async () => {}}), {frame: async () => jpeg}, extra);

test('artwork is matched by exact name and year, and pictures only come from the known services', async () => {
  const art = sources();
  assert.equal(normal('The Café & Bar!'), normal('cafe and bar'));
  assert.equal((await art.match('movie', {title: 'Night Harbor', year: 1954})).id, 'tt2');
  assert.equal((await art.match('movie', {title: 'Night Harbor', year: 1970})), null);
  assert.equal((await art.match('movie', {title: 'Night Harbour', year: 1954})), null);
  assert.equal((await art.match('tv', {title: 'Lantern Road'})).id, 'tt3');
  assert.equal((await art.match('music', {title: 'River Songs', artist: 'Mira Vale'})).year, 2019);
  assert.equal((await art.match('music', {title: 'River Songs', artist: 'Someone Else'})), null);
  assert.equal((await art.describe('movie', 'tt2')).overview, "A keeper's last night.");
  assert.ok((await art.image(art.posterUrl('music', '550bf4b9-92ca-30ba-9ea2-8b45f9d081f1'))).equals(jpeg));
  await assert.rejects(art.image('https://example.org/a.jpg'), /unexpected address/);
  art.fetcher = async () => new Response(null, {status: 302, headers: {location: 'http://192.168.2.1/a.jpg'}});
  await assert.rejects(art.image(art.posterUrl('movie', 'tt2')), /unexpected address/);
  art.fetcher = async () => new Response('<svg onload="x"/>');
  assert.equal(await art.image(art.posterUrl('movie', 'tt2')), null);
  assert.equal(imageType(Buffer.from('GIF89a')), null);
});

async function open(t, {paths, extra, log = [], root: given} = {}) {
  const base = given ?? await folder(t), root = join(base, 'library'), data = join(base, 'data');
  if (paths) await put(root, paths);
  const downloads = new Downloads({data, options: offline, tickMs: 25}), views = [];
  downloads.probe = async () => ({container: 'matroska,webm', video: {codec: 'h264'}, audio: {codec: 'aac'}, duration: 1500}); // the test files hold no real video
  await downloads.load();
  await downloads.setSettings({root});
  const collection = new Collection({data, downloads, sources: sources(log, extra), onChange: view => views.push(view)});
  let closed = false;
  const close = async () => { if (closed) return; closed = true; await collection.close(); await downloads.close(); };
  closing.set(t, [...closing.get(t) ?? [], close]);
  await collection.load();
  await collection.scanning; await collection.filling;
  return {base, root, data, downloads, collection, views, log, close, title: async name => (await collection.library()).titles.find(title => title.title === name)};
}
const show = [1, 2, 3].map(n => `TV/The Lantern Road/Season 01/The Lantern Road - S01E0${n}.mkv`);

test('the library shows files with artwork, and continues with the next episode', async t => {
  const app = await open(t, {paths: [...show, 'Movies/Night Harbor (1954)/Night Harbor (1954).mkv', 'Music/Mira Vale/River Songs (2019)/01 - The Ford.flac', 'Other/Talks/Day one.mp4']});
  const road = await app.title('The Lantern Road'), film = await app.title('Night Harbor');
  for (const name of ['The Lantern Road', 'Night Harbor', 'River Songs', 'Talks']) assert.ok(Buffer.from(await (await fetch((await app.title(name)).poster)).arrayBuffer()).equals(jpeg), name);
  assert.equal((await app.title('Talks')).frame, true);
  const page = await app.collection.details(road.id), [one, two, three] = page.groups[0].files;
  assert.deepEqual([one.name, two.name, three.name, page.overview], ['The Harbor', 'Stones', 'Episode 3', 'Two roads.']);
  assert.deepEqual((await app.collection.library()).next, []);

  // Stop in the middle of episode 1, then finish it.
  const play = await app.collection.playFile(one.id);
  assert.deepEqual([play.start, play.resumed], [0, false]);
  app.downloads.watched(play.token, 700, 1500);
  await app.downloads.stop(play.token);
  let next = await until(async () => { const [entry] = (await app.collection.library()).next; return entry?.picture && entry; });
  assert.deepEqual([next.file, next.position, next.episode], [one.id, 700, {season: 1, number: 1, name: 'The Harbor'}]);
  const resumed = await app.collection.playFile(one.id), over = await app.collection.playFile(one.id, {start: 0});
  assert.deepEqual([resumed.start, resumed.resumed, over.start, over.resumed], [700, true, 0, false]);
  app.downloads.watched(resumed.token, 1480, 1500);
  for (const {token} of [resumed, over]) await app.downloads.stop(token);
  [next] = (await app.collection.library()).next;
  assert.deepEqual([next.file, next.position], [two.id, 0]);

  await app.collection.setWatched([two.id, three.id], true);
  assert.deepEqual((await app.collection.library()).next, [], 'nothing left to continue');
  assert.equal((await app.title('The Lantern Road')).seen, true);
  await app.collection.setWatched([three.id], false);
  assert.equal((await app.collection.library()).next[0].file, three.id);
  await app.collection.hideNext(road.id);
  assert.deepEqual((await app.collection.library()).next, []);
  await assert.rejects(app.collection.playFile('nope'), /not in the library/);

  // Nothing is asked twice, and a restart keeps artwork and history.
  const asked = app.log.length;
  await app.close();
  const again = await open(t, {root: app.base});
  assert.equal(again.log.length, 0);
  assert.ok(asked > 0 && (await again.title('Night Harbor')).poster && film.year === 1954);
  assert.equal((await again.title('The Lantern Road')).left, 1);
});

test('without online artwork nothing is sent, and covers and frames from the files are used', async t => {
  const base = await folder(t), app = await open(t, {root: base});
  await app.downloads.setSettings({onlineArtwork: false});
  await put(app.root, ['Movies/Night Harbor (1954)/Night Harbor (1954).mkv', 'Music/Mira Vale/River Songs (2019)/01 - The Ford.flac', 'Music/Mira Vale/River Songs (2019)/cover.jpg']);
  await app.collection.rescan(); await app.collection.filling;
  assert.deepEqual(app.log, []);
  assert.equal((await app.title('Night Harbor')).frame, true);
  assert.ok((await app.title('River Songs')).poster);
  assert.equal(app.collection.art['music/mira vale/river songs (2019)'], undefined);
});

test('a wrong match can be corrected, and being offline is not remembered as "no artwork"', async t => {
  const app = await open(t, {paths: ['Movies/Night Harbor (1970)/Night Harbor (1970).mkv']}), {id} = await app.title('Night Harbor');
  assert.equal((await app.title('Night Harbor')).frame, true, 'no film of that year is known');
  const choices = await app.collection.findArt(id, 'Night Harbor');
  assert.deepEqual(choices.map(item => item.id), ['tt1', 'tt2']);
  assert.ok(choices[1].poster);
  await assert.rejects(app.collection.setArt(id, 'tt777', 'Night Harbor'), /choose one/);
  await app.collection.setArt(id, 'tt2', 'Night Harbor');
  assert.equal((await app.collection.details(id)).overview, "A keeper's last night.");
  await app.collection.setArt(id, 'frame');
  assert.deepEqual([(await app.title('Night Harbor')).frame, (await app.collection.details(id)).overview], [true, null]);

  const away = await open(t, {paths: ['Movies/Night Harbor (1954)/Night Harbor (1954).mkv'], extra: {fetcher: async () => { throw TypeError('fetch failed'); }}});
  assert.deepEqual(away.collection.art, {});
  assert.equal((await away.collection.library()).titles.length, 1);
});

test('a missing FFmpeg is not remembered as "no picture", and hand-added files are found', async t => {
  const app = await open(t, {paths: ['Other/Talks/Day one.mp4'], extra: {frame: async () => { throw Object.assign(Error('spawn'), {code: 'ENOENT'}); }}});
  assert.equal(app.collection.art['other/talks']?.frameless, undefined);
  await put(app.root, ['Other/More/Day two.mp4']);
  app.collection.refresh(); assert.equal(app.collection.scanning, null, 'just looked');
  app.collection.scannedAt = 0; app.collection.refresh(); await app.collection.scanning;
  assert.equal((await app.collection.library()).titles.length, 2);
});

test('a missing folder, links and stray files do not break the library', async t => {
  const app = await open(t, {paths: ['Movies/.hidden/x.mkv', 'Movies/empty/readme.txt', 'Movies/A (2001)/A (2001).mkv']});
  assert.deepEqual((await app.collection.library()).titles.map(title => title.title), ['A']);
  await rm(app.root, {recursive: true});
  await app.collection.rescan();
  const view = await app.collection.library();
  assert.deepEqual([view.titles.length, /not available/.test(view.problem)], [0, true]);
  assert.deepEqual(await scanRoot(join(app.base, 'nowhere')), []);
  assert.ok(await readFile(join(app.data, 'artwork.json')));
});
