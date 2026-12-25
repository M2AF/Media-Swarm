import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';
import {gzipSync} from 'node:zlib';
import {guardedFetch, manifestUrl, resourceUrl} from './address.mjs';
import {StremioAddons} from './addons.mjs';
import {readMeta, readStream, readSubtitles, stremioLink} from './content.mjs';
import {addressesIn} from './import.mjs';
import {answers, browsable, readManifest, searchable} from './manifest.mjs';
import {bestQuality, rewritePlaylist} from './proxy.mjs';
import {decodeText, readCues} from './subtitles.mjs';

const base = await mkdtemp(join(tmpdir(), 'stremio-addons-')), png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), hash = 'ab'.repeat(20);
after(() => rm(base, {recursive: true, force: true, maxRetries: 5}));
const manifest = {id: 'org.example', version: '1.0.0', name: 'Example', description: 'For tests', types: ['movie', 'series'], idPrefixes: ['tt', 'ex:'], resources: ['catalog', 'meta', 'stream', {name: 'subtitles', types: ['movie']}],
  catalogs: [{type: 'movie', id: 'top', name: 'Top', extra: [{name: 'genre', options: ['Drama', 'Sci-Fi & more']}, {name: 'skip'}, {name: 'search'}]}, {type: 'movie', id: 'find', name: 'Find', extra: [{name: 'search', isRequired: true}]}]};

/** An add-on on this PC. `routes`: path -> JSON, bytes, or function(request, response). */
async function serve(routes) {
  const asked = [], server = createServer((req, res) => {
    const path = decodeURIComponent(req.url), found = routes[req.url] ?? routes[path]; asked.push(req.url);
    if (typeof found === 'function') return found(req, res);
    if (!found) return void res.writeHead(404).end();
    res.writeHead(200, {'content-type': found instanceof Uint8Array ? 'application/octet-stream' : 'application/json'}).end(found instanceof Uint8Array ? found : JSON.stringify(found));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  after(() => { server.closeAllConnections(); server.close(); });
  return {asked, origin: `http://127.0.0.1:${server.address().port}`, routes};
}
let count = 0;
async function addons(options = {}) { const list = new StremioAddons({path: options.path ?? join(base, ++count + '.json'), ...options}); await list.load(); after(() => list.close()); return list; }

test('every kind of address people copy leads to the manifest', () => {
  for (const [given, wanted] of [
    ['stremio://a.example/manifest.json', 'https://a.example/manifest.json'], ['a.example', 'https://a.example/manifest.json'], [' https://a.example/key=1|x/configure ', 'https://a.example/key=1|x/manifest.json'], ['https://a.example/configure/', 'https://a.example/manifest.json'],
    ['https://a.example/v1/manifest.json?key=2', 'https://a.example/v1/manifest.json?key=2'], ['stremio://127.0.0.1:7000/manifest.json', 'http://127.0.0.1:7000/manifest.json'],
    ['https://web.stremio.com/#/addons?addon=https%3A%2F%2Fa.example%2Fmanifest.json', 'https://a.example/manifest.json']
  ]) assert.equal(manifestUrl(given), wanted);
  for (const bad of ['', 'ftp://a.example/manifest.json', 'ipfs://abc/manifest.json', 'https://a.example/stremio/v1', 'https://me:pw@a.example/manifest.json', 'javascript:alert(1)']) assert.throws(() => manifestUrl(bad));
});
test('resource addresses are written as Stremio writes them', () => {
  assert.equal(resourceUrl('https://a.example/k/manifest.json?x=1', 'stream', 'series', 'tt1:1:2'), 'https://a.example/k/stream/series/tt1%3A1%3A2.json?x=1');
  assert.equal(resourceUrl('https://a.example/manifest.json', 'catalog', 'movie', 'top', {genre: 'Sci-Fi & more', skip: 100, search: undefined}), 'https://a.example/catalog/movie/top/genre=Sci-Fi%20%26%20more&skip=100.json');
});
test('public add-ons cannot lead into the home network, by name, address or redirect', async () => {
  const reach = {resolve: async host => [{address: host === 'inside.example' ? '192.168.1.5' : '93.184.216.34'}], fetcher: async url => url.includes('hop') ? new Response(null, {status: 302, headers: {location: 'http://192.168.1.1/admin'}}) : new Response('ok')};
  assert.equal(await (await guardedFetch('https://a.example/x', reach)).text(), 'ok');
  for (const url of ['http://127.0.0.1/x', 'http://192.168.0.2/x', 'http://[::1]/x', 'https://inside.example/x', 'https://a.example/hop']) await assert.rejects(guardedFetch(url, reach), /home network/);
  assert.equal(await (await guardedFetch('http://192.168.0.2/x', {...reach, local: true})).text(), 'ok');
});
test('sign-in headers are not passed on to another server', async () => {
  const seen = [], reach = {resolve: async () => [{address: '93.184.216.34'}], fetcher: async (url, {headers}) => { seen.push(headers); return url.includes('a.example') ? new Response(null, {status: 302, headers: {location: 'https://b.example/'}}) : new Response('ok'); }};
  await guardedFetch('https://a.example/', {...reach, headers: {authorization: 'secret', referer: 'https://a.example/'}});
  assert.deepEqual(seen, [{authorization: 'secret', referer: 'https://a.example/'}, {referer: 'https://a.example/'}]);
});

test('manifests in both notations say what may be asked', () => {
  const read = readManifest(manifest, 'https://a.example/manifest.json');
  assert.ok(answers(read, 'stream', 'series', 'tt1:1:1') && answers(read, 'meta', 'movie', 'ex:5') && answers(read, 'subtitles', 'movie', 'anything'));
  assert.ok(!answers(read, 'stream', 'movie', 'kitsu:1') && !answers(read, 'stream', 'tv', 'tt1') && !answers(read, 'subtitles', 'series', 'tt1'));
  assert.deepEqual(browsable(read).map(item => [item.id, item.genres.length, item.pages]), [['top', 2, true]]);
  assert.deepEqual(searchable(read).map(item => item.id), ['top', 'find']);
  const old = readManifest({...manifest, catalogs: [{type: 'movie', id: 'old', genres: ['Drama'], extraSupported: ['genre', 'search'], extraRequired: ['genre']}, {type: 'movie', id: 'date', extraRequired: ['date']}]}, 'https://a.example/manifest.json');
  assert.deepEqual(browsable(old).map(item => [item.id, item.needsGenre]), [['old', true]]); assert.equal(searchable(old).length, 0);
  for (const bad of [null, {}, {...manifest, resources: undefined}, {...manifest, name: ''}]) assert.throws(() => readManifest(bad, 'https://a.example/manifest.json'), /no Stremio add-on/);
});

test('each kind of stream says how it can be had', () => {
  const torrent = readStream({name: '1080p', title: 'A film\n👤 5', infoHash: hash.toUpperCase(), fileIdx: 2, sources: ['tracker:udp://t.example:80/announce', 'dht:' + hash, 'tracker:file:///c:/x']});
  assert.deepEqual([torrent.how, torrent.infoHash, torrent.fileIndex, torrent.trackers, torrent.description], ['torrent', hash, 2, ['udp://t.example:80/announce'], 'A film\n👤 5']);
  assert.deepEqual(readStream({url: `magnet:?xt=urn:btih:${hash}&tr=udp%3A%2F%2Fx.example%3A1`}).trackers, ['udp://x.example:1']);
  const web = readStream({url: 'https://v.example/a.mkv', behaviorHints: {proxyHeaders: {request: {Referer: 'https://r.example/', Host: 'evil', 'X-Bad': 'a\r\nb', Range: 'bytes=1-'}}}});
  assert.deepEqual([web.how, web.headers], ['web', {referer: 'https://r.example/'}]);
  assert.equal(readStream({ytId: '9bZkp7q19f0'}).url, 'https://www.youtube.com/watch?v=9bZkp7q19f0');
  assert.deepEqual(readStream({externalUrl: 'https://www.netflix.com/title/1'}).site, 'netflix.com');
  assert.deepEqual(readStream({externalUrl: 'stremio:///detail/series/tt1/tt1%3A1%3A2'}).link, {to: 'title', type: 'series', id: 'tt1', video: 'tt1:1:2'});
  assert.deepEqual(stremioLink('stremio:///search?search=Tom%20Hanks'), {to: 'search', text: 'Tom Hanks'});
  assert.match(readStream({nzbUrl: 'https://n.example/a.nzb', name: 'x'}).why, /Usenet/); assert.match(readStream({url: 'rtmp://r.example/live'}).why, /RTMP/);
  assert.equal(readStream({name: 'Rated 8.1'}).how, 'none'); assert.equal(readStream({}), null); assert.notEqual(readStream({name: 'x', externalUrl: 'file:///c:/windows'}).how, 'page');
});
test('titles: episodes in order, films and live channels as one video', () => {
  const show = readMeta({id: 'tt1', type: 'series', name: 'Show', videos: [{id: 'tt1:0:1', season: 0, episode: 1, title: 'Special'}, {id: 'tt1:1:2', season: 1, number: 2, name: 'Two'}, {id: 'tt1:1:1', season: 1, episode: 1}, {id: 'tt1:1:1', season: 1, episode: 1}]});
  assert.deepEqual(show.videos.map(video => [video.id, video.title]), [['tt1:1:1', 'Untitled'], ['tt1:1:2', 'Two'], ['tt1:0:1', 'Special']]); assert.equal(show.videoId, null);
  assert.equal(readMeta({id: 'tt2', type: 'movie', name: 'Film', videos: []}).videoId, 'tt2');
  const live = readMeta({id: 'ch:1', type: 'tv', name: 'News', videos: [{id: 'p1', title: 'At nine', startTime: '2026-01-01T09:00:00Z'}]}); assert.deepEqual([live.live, live.videoId, live.videos.length], [true, 'ch:1', 0]);
  const channel = readMeta({id: 'yt_id:UC1', type: 'channel', name: 'Tube', videos: [{id: 'yt_id:UC1:9bZkp7q19f0', title: 'Old', released: '2012-07-15'}, {id: 'yt_id:UC1:abcdefghijk', title: 'New', released: '2020-01-01'}]});
  assert.deepEqual(channel.videos.map(video => [video.title, video.streams[0].how]), [['New', 'page'], ['Old', 'page']]);
  assert.deepEqual(readMeta({id: 'x', type: 'movie', name: 'Tom &amp; Ann', cast: ['Judith O&apos;Dea', '&#233;']}).cast, ["Judith O'Dea", 'é']);
  assert.equal(readMeta({id: 'x', type: 'movie', name: 'Film', poster: 'javascript:alert(1)'}).poster, null);
});

test('subtitles of every format and encoding become plain cues', () => {
  const srt = '\uFEFF1\r\n00:00:01,500 --> 00:00:03,000\r\n<i>Hello</i> &amp; <b onclick="x">bye</b>\r\n{\\an8}second line\r\n\r\n2\r\n00:01:00,000 --> 00:01:02,250\r\nNext\r\n3\r\n00:02:00,000 --> 00:02:01,000\r\n1984';
  assert.deepEqual(readCues(Buffer.from(srt)), [{start: 1.5, end: 3, text: 'Hello & bye\nsecond line'}, {start: 60, end: 62.25, text: 'Next'}, {start: 120, end: 121, text: '1984'}]);
  assert.deepEqual(readCues(Buffer.from('WEBVTT\n\nNOTE x\n\n00:01.000 --> 00:02.500 align:start\n<v Ann>Hi')), [{start: 1, end: 2.5, text: 'Hi'}]);
  assert.deepEqual(readCues(Buffer.from('[Script Info]\nTitle: x\n[Events]\nFormat: Layer, Start, End, Style, Text\nDialogue: 0,0:00:01.50,0:00:02.00,Default,{\\b1}One, two\\Nthree\nDialogue: 0,0:00:01.50,0:00:02.00,Default,{\\p1}m 0 0 l 1 1')), [{start: 1.5, end: 2, text: 'One, two\nthree'}]);
  assert.deepEqual(readCues(Buffer.from('{1}{1}25\n{25}{50}One|{y:i}two')), [{start: 1, end: 2, text: 'One\ntwo'}]);
  assert.equal(decodeText(Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]), 'rus'), 'Привет'); assert.equal(decodeText(Buffer.from([0x63, 0x61, 0x66, 0xe9]), 'fre'), 'café');
  assert.equal(readCues(gzipSync(srt))[1].text, 'Next'); assert.throws(() => readCues(Buffer.from('<html>no</html>')), /empty or in a format/);
  assert.deepEqual(readSubtitles([{id: 1, lang: 'eng', url: 'http://127.0.0.1:11470/subtitles.vtt?from=https%3A%2F%2Fs.example%2Fa.srt'}, {id: 2, lang: 'eng', url: 'file:///c:/x'}]), [{id: '1', url: 'https://s.example/a.srt', language: 'eng', label: null}]);
});
test('playlists keep only the best quality, and every address in them is replaced', () => {
  const master = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="fr",URI="fr.m3u8"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",DEFAULT=YES,URI="en.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=9,RESOLUTION=640x360,AUDIO="a"\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=5,RESOLUTION=1920x1080,CODECS="avc1,mp4a",AUDIO="a",SUBTITLES="s"\nhttps://cdn.example/high';
  const swapped = [], swap = (url, ending) => (swapped.push(url + ' ' + ending), 'local' + ending);
  assert.equal(rewritePlaylist(bestQuality(master), 'https://v.example/x/master.m3u8', swap), '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",DEFAULT=YES,URI="local.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=5,RESOLUTION=1920x1080,CODECS="avc1,mp4a",AUDIO="a"\nlocal.m3u8');
  assert.deepEqual(swapped, ['https://v.example/x/en.m3u8 .m3u8', 'https://cdn.example/high .m3u8']);
  assert.equal(rewritePlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:4,\nfile:///c:/secret\nseg', 'https://v.example/', (url, ending) => url + ending), '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="https://v.example/k.key"\n#EXTINF:4,\n\nhttps://v.example/seg.ts');
});

test('installing, order, turning off and restarting; the window never sees an address with keys', async () => {
  const web = await serve({'/secretkey/manifest.json': manifest, '/other/manifest.json': {...manifest, id: 'org.other', name: 'Other'}, '/setup/manifest.json': {...manifest, id: 'org.setup', behaviorHints: {configurable: true, configurationRequired: true}}, '/page/manifest.json': {hello: 1}});
  const path = join(base, 'kept.json'), list = await addons({path});
  const first = await list.look(web.origin + '/secretkey/configure'); assert.equal(first.installed, false); await list.install(first.offer); await list.install(first.offer);
  const shown = await list.install((await list.look(web.origin + '/other')).offer);
  assert.deepEqual(shown.map(item => item.name), ['Example', 'Other']); assert.doesNotMatch(JSON.stringify([first, shown]), /secretkey/); assert.match(await readFile(path, 'utf8'), /secretkey/);
  const setup = await list.look(web.origin + '/setup'); await assert.rejects(list.install(setup.offer), /set up in your browser/); assert.equal(list.setupPage(setup.offer), web.origin + '/setup/configure');
  await assert.rejects(list.look(web.origin + '/page'), /no Stremio add-on/); await assert.rejects(list.look(web.origin + '/nothing'), /404/);
  assert.deepEqual((await list.move(shown[1].id, -1)).map(item => item.name), ['Other', 'Example']); await list.turn(shown[0].id, false);
  const again = await addons({path}); assert.deepEqual(again.installed().map(item => [item.name, item.on]), [['Other', true], ['Example', false]]); assert.equal(again.catalogues().every(item => item.from === 'Other'), true);
  assert.equal((await again.remove(shown[0].id)).length, 1);
});
test('a set-up again add-on takes the place of the old one', async () => {
  const web = await serve({'/one/manifest.json': manifest, '/two/manifest.json': {...manifest, name: 'Example 2'}}), list = await addons();
  await list.install((await list.look(web.origin + '/one')).offer); assert.deepEqual((await list.install((await list.look(web.origin + '/two')).offer)).map(item => item.name), ['Example 2']);
});

test('from a catalogue to a playing stream with subtitles', async () => {
  const video = Buffer.alloc(5000, 7), web = await serve({
    '/manifest.json': {...manifest, logo: '/logo.png'}, '/logo.png': png, '/a.png': Buffer.from('<svg onload="x"/>'), '/sub.srt': Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHi'),
    '/catalog/movie/top.json': {metas: [{id: 'tt5', type: 'movie', name: 'Film', poster: '/logo.png', releaseInfo: '1999'}, {id: 'tt5', type: 'movie', name: 'Twice'}, {name: 'No number'}]}, '/catalog/movie/top/genre=Drama&skip=100.json': {metas: []}, '/catalog/movie/find/search=a%20b.json': {metas: [{id: 'ex:9', type: 'movie', name: 'Only here', poster: '/a.png'}]},
    '/meta/movie/tt5.json': {meta: {id: 'tt5', type: 'movie', name: 'Film', description: 'About it'}},
    '/stream/movie/tt5.json': {streams: [{name: 'Direct', url: '/film.mp4', behaviorHints: {videoSize: 5000, filename: 'film.mp4', proxyHeaders: {request: {'X-Pass': 'yes'}}}, subtitles: [{id: 'own', lang: 'eng', url: '/sub.srt'}]}, {name: 'Torrent', infoHash: hash}]},
    '/film.mp4': (req, res) => { if (req.headers['x-pass'] !== 'yes') return void res.writeHead(403).end(); const [, from, to] = /(\d+)-(\d*)/.exec(req.headers.range) ?? [0, 0, '']; const part = video.subarray(+from, to ? +to + 1 : undefined); res.writeHead(206, {'content-type': 'video/mp4', 'content-length': part.length, 'content-range': `bytes ${from}-${+from + part.length - 1}/5000`}).end(part); },
    '/subtitles/movie/tt5/videoSize=5000&filename=film.mp4.json': {subtitles: [{id: 's', lang: 'fre', url: '/sub.srt?2'}]}
  }), list = await addons(), [{id}] = await list.install((await list.look(web.origin)).offer);
  const top = await list.catalogue(id, 'movie', 'top'); assert.deepEqual(top.titles.map(item => [item.name, item.release]), [['Film', '1999']]);
  await list.catalogue(id, 'movie', 'top'); assert.equal(web.asked.filter(path => path === '/catalog/movie/top.json').length, 1, 'kept');
  assert.equal((await list.catalogue(id, 'movie', 'top', {genre: 'Drama', skip: 100})).count, 0);
  const picture = await fetch(top.titles[0].poster); assert.equal(picture.headers.get('content-type'), 'image/png');
  const [found] = (await list.catalogue(id, 'movie', 'find', {search: 'a b', skip: 5})).titles; assert.equal((await fetch(found.poster)).status, 404, 'only real pictures are passed on');
  assert.equal((await list.title('movie', 'ex:9')).name, 'Only here', 'a title without details still opens');
  const title = await list.title('movie', 'tt5', id); assert.equal(title.overview ?? title.description, 'About it');
  const [source] = list.sources('movie', 'tt5', title.videoId), streams = await list.streamsFrom(source.addon, 'movie', 'tt5', title.videoId);
  assert.deepEqual(streams.map(stream => stream.how), ['web', 'torrent']); assert.doesNotMatch(JSON.stringify(streams), /film\.mp4"?,"headers|X-Pass|127\.0/i);
  const open = await list.open(streams[0].id), range = await fetch(open.url, {headers: {range: 'bytes=4990-'}});
  assert.deepEqual([open.list, range.status, range.headers.get('content-range'), (await range.arrayBuffer()).byteLength], [false, 206, 'bytes 4990-4999/5000', 10]);
  const subtitles = await list.subtitlesFor('movie', 'tt5', streams[0].id); assert.deepEqual(subtitles.map(item => item.language), ['eng', 'fre']); assert.equal((await list.cues(subtitles[0].id))[0].text, 'Hi');
  list.proxy.revoke(open.token); assert.equal((await fetch(open.url)).status, 404);
  assert.throws(() => list.page(streams[0].id), /no web page/);
});
test('an HLS stream only names addresses on this PC', async () => {
  const web = await serve({'/manifest.json': manifest, '/stream/movie/tt1.json': {streams: [{url: '/live'}]}, '/live': Buffer.from('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlist\n'), '/list': Buffer.from('#EXTM3U\n#EXTINF:1,\npart1\n'), '/part1': Buffer.from('bytes')}), list = await addons(), [{id}] = await list.install((await list.look(web.origin)).offer);
  const [stream] = await list.streamsFrom(id, 'movie', 'tt1', 'tt1'), open = await list.open(stream.id); assert.equal(open.list, true); assert.match(open.url, /\.m3u8$/);
  const last = async url => (await (await fetch(url)).text()).trim().split('\n').at(-1), inner = await last(open.url), part = await last(inner);
  assert.ok([inner, part].every(url => url.startsWith(list.proxy.origin))); assert.match(part, /\.ts$/); assert.equal(await last(part), 'bytes');
});
test('a broken add-on is explained and does not stop the others', async () => {
  const web = await serve({'/manifest.json': manifest, '/bad/manifest.json': {...manifest, id: 'bad', name: 'Bad'}, '/bad/meta/movie/tt1.json': Buffer.from('<html>'), '/meta/movie/tt1.json': {meta: {id: 'tt1', type: 'movie', name: 'Good'}}}), list = await addons();
  await list.install((await list.look(web.origin + '/bad')).offer); await list.install((await list.look(web.origin)).offer);
  assert.equal((await list.title('movie', 'tt1')).name, 'Good'); await assert.rejects(list.streamsFrom(list.installed()[0].id, 'movie', 'tt1', 'tt1'), /404/);
});

test('addresses are found in lists, shortcuts, pages and exports', () => {
  assert.deepEqual(addressesIn('My add-ons\nhttps://a.example/k/manifest.json\r\n- see stremio://b.example/manifest.json, https://news.example/story\nhttps://c.example'), ['https://a.example/k/manifest.json', 'stremio://b.example/manifest.json,', 'https://c.example'].map(url => url.replace(/,$/, '')));
  assert.deepEqual(addressesIn('[InternetShortcut]\r\nURL=https://a.example/x\r\n'), ['https://a.example/x']); assert.deepEqual(addressesIn('<a href="stremio://a.example/manifest.json?a=1&amp;b=2">Install</a>'), ['stremio://a.example/manifest.json?a=1&b=2']);
  const entry = {transportUrl: 'https://a.example/manifest.json', transportName: '', manifest: {...manifest, logo: 'https://a.example/logo.png', url: 'https://no.example/manifest.json'}};
  for (const kept of [[entry], {addons: [entry]}, {result: {addons: [entry]}}, ['https://a.example/manifest.json'], {addons: [{manifestUrl: 'https://a.example/manifest.json'}]}]) assert.deepEqual(addressesIn(JSON.stringify(kept)), ['https://a.example/manifest.json']);
  assert.throws(() => addressesIn(JSON.stringify(manifest)), /does not say where it runs/);
});
test('importing a list, with two setups of one add-on and one that is gone', async () => {
  const web = await serve({'/one/manifest.json': manifest, '/two/manifest.json': {...manifest, name: 'Second setup'}}), list = await addons();
  const {offers, failed} = await list.import(['/one', '/two', '/gone'].map(path => web.origin + path + '/manifest.json').join('\n'));
  assert.deepEqual([offers.map(item => item.name), failed.length, failed[0].why.includes('404')], [['Example', 'Second setup'], 1, true]);
  for (const {offer} of offers) await list.install(offer, true); assert.equal(list.installed().length, 2);
  await assert.rejects(list.import('nothing here'), /no add-on address/);
});
test('a folder of files is an add-on; a program is explained', async () => {
  const folder = join(base, 'static'), put = async (path, value) => { await mkdir(join(folder, path, '..'), {recursive: true}); await writeFile(join(folder, path), JSON.stringify(value)); }, path = join(base, 'folder.json');
  await put('manifest.json', manifest); await put('catalog/movie/top.json', {metas: [{id: 'tt1', type: 'movie', name: 'Mine'}]}); await put('stream/series/tt1%3A1%3A2.json', {streams: [{infoHash: hash}]}); await writeFile(join(base, 'secret.json'), '{"streams":[{"name":"leak"}]}');
  const list = await addons({path}); await list.install((await list.lookFolder(folder)).offer);
  const again = await addons({path}), [{id, server}] = again.installed(); assert.match(server, /folder on this PC/); assert.doesNotMatch(JSON.stringify(again.installed()), /static/);
  assert.equal((await again.catalogue(id, 'movie', 'top')).titles[0].name, 'Mine'); assert.equal((await again.streamsFrom(id, 'series', 'tt1', 'tt1:1:2'))[0].how, 'torrent');
  assert.deepEqual(await again.streamsFrom(id, 'movie', 'x', '../../../secret'), []); assert.deepEqual(await again.streamsFrom(id, 'movie', 'x', '..\\..\\..\\secret'), []);
  const code = join(base, 'code'); await mkdir(code); await writeFile(join(code, 'package.json'), '{}'); await assert.rejects(list.lookFolder(code), /Start it as its README/); await assert.rejects(list.lookFolder(base), /no manifest\.json/);
});
