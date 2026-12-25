import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import createTorrent from 'create-torrent';
import {addArchiveSeeds, isArchiveUrl, isPadding} from './archive-seed.mjs';
import {Archive, filmFiles, isWave, licenceName, musicFormats} from './archive.mjs';
import {ArtworkSources} from './artwork.mjs';
import {Collection} from './collection.mjs';
import {describeContents} from './contents.mjs';
import {Discover, episodeFrom, venueOf} from './discover.mjs';
import {Downloads} from './downloads.mjs';

const offline = {dht: false, tracker: false, lsd: false, natUpnp: false, natPmp: false, utPex: false, utp: false};
const until = async (check, ms = 8000) => { const end = Date.now() + ms; for (;;) { const value = await check(); if (value) return value; if (Date.now() > end) throw Error('Timed out waiting: ' + check); await new Promise(done => setTimeout(done, 10)); } };
const json = value => new Response(JSON.stringify(value));
const file = (name, format, extra = {}) => ({name, format, size: '600000000', ...extra});
const noise = (size, seed) => Buffer.from(Array.from({length: size}, (_, i) => (i * seed + (i >> 7)) & 255));

/** A made-up Internet Archive and Cinemeta. `items`: id -> {metadata, files, data: {name: bytes}}. */
async function madeUp({items = {}, found = () => [], metas = [], customFetch = null}) {
  const asked = [], torrents = {};
  for (const [id, {data}] of Object.entries(items)) if (data) {
    const files = Object.entries(data).map(([name, bytes]) => Object.assign(Buffer.from(bytes), {name}));
    torrents[id] = Buffer.from(await promisify(createTorrent)(files, {name: id, pieceLength: 16384, announceList: [], urlList: ['https://archive.org/download/', 'http://ia600000.us.archive.org/1/items/']}));
  }
  const fetcher = async (address, init) => {
    const url = new URL(address), [, kind, id, ...rest] = url.pathname.split('/').map(decodeURIComponent), name = rest.join('/');
    asked.push(url.href);
    if (customFetch) { const res = await customFetch(url, init); if (res) return res; }
    if (url.hostname === 'v3-cinemeta.strem.io') return json(url.pathname.startsWith('/meta/') ? {meta: {description: 'A made-up plot.', genres: ['Sci-Fi']}} : {metas: url.pathname.includes('/movie/') ? metas : []});
    if (url.pathname === '/advancedsearch.php') return json({response: {docs: found(url.searchParams.get('q'))}});
    if (kind === 'metadata') return json(items[id] ? {metadata: {title: id, ...items[id].metadata}, files: [...items[id].files, {name: id + '_archive.torrent', size: '9', format: 'Archive BitTorrent'}]} : {});
    if (kind === 'download' && name.endsWith('.torrent') && torrents[id]) return new Response(torrents[id]);
    const bytes = items[id]?.data?.[name], range = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.range ?? '');
    if (bytes && range) return new Response(bytes.subarray(Number(range[1]), Number(range[2]) + 1), {status: 206});
    return new Response('', {status: 404});
  };
  return {fetcher, asked, torrent: async url => new Uint8Array(await (await fetcher(url)).arrayBuffer())};
}
async function open(t, world, {online = true, torrentio = false} = {}) {
  const base = await mkdtemp(join(tmpdir(), 'media-swarm-discover-')), data = join(base, 'data'), root = join(base, 'library'), made = await madeUp(world);
  await mkdir(root);
  const downloads = new Downloads({data, options: {...offline, fetcher: made.fetcher}, tools: {ffmpeg: 'none', ffprobe: 'none'}, tickMs: 50});
  await downloads.load(); await downloads.setSettings({root, onlineArtwork: online});
  const sources = new ArtworkSources({fetcher: made.fetcher, wait: async () => {}}), collection = new Collection({data, downloads, sources, onChange: () => {}});
  await collection.load();
  const discover = new Discover({data, downloads, collection, sources, fetcher: made.fetcher, torrent: made.torrent, archive: new Archive({fetcher: made.fetcher, wait: async () => {}})});
  await discover.load();
  if (!torrentio) await discover.torrentSources.setTorrentio({enabled: false});
  t.after(async () => { await collection.close(); await downloads.close(); await rm(base, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}); });
  return {...made, root, downloads, collection, discover};
}

test('the film catalogue holds only films old enough, with usable ids', async () => {
  const read = async name => JSON.parse(await readFile(new URL('../discover/' + name, import.meta.url), 'utf8')), [films, picked] = await Promise.all([read('catalogue.json'), read('hand-picked.json')]);
  assert.ok(films.length > 1000);
  for (const film of [...films, ...picked.classics]) {
    assert.ok(/^tt\d+$/.test(film.imdb) && film.title && film.year >= 1870 && film.year <= 1977 && film.archive.length, JSON.stringify(film));
    assert.ok(film.archive.every(id => /^[\w.-]+$/.test(id)));
  }
  assert.equal(new Set(films.map(film => film.imdb)).size, films.length);
  for (const {imdb} of picked.doubtful) assert.ok(!films.some(film => film.imdb === imdb));
  const names = new Set(films.filter(film => film.year > 1930).map(film => film.title.toLowerCase())); // older ones may share a name
  for (const name of ['Casablanca', 'Psycho', 'Citizen Kane', 'The Wizard of Oz', 'Gone with the Wind', 'Vertigo', 'Snow White and the Seven Dwarfs', "It's a Wonderful Life"]) assert.ok(!names.has(name.toLowerCase()), name);
  assert.ok(picked.films.every(film => film.by && /^CC/.test(film.licence)));
});

test('film versions are ranked by picture, streaming and format, and parts or trailers are left out', () => {
  const item = {title: 'A Film', files: [
    file('film.mpeg', 'MPEG2', {height: 480, width: 720, seconds: 5400, size: 4e9}), file('film_512kb.mp4', '512Kb MPEG4', {height: 240, width: 320, seconds: 5400, size: 3e8}),
    file('film.mp4', 'h.264', {height: 1080, width: 1440, seconds: 5400, size: 2e9}), file('film_4k.mp4', 'h.264', {height: 2160, width: 2880, seconds: 5400, size: 6e10}), file('big.mp4', 'h.264', {height: 1080, width: 1920, seconds: 5400, size: 1.5e10}),
    file('trailer.mp4', 'h.264', {height: 1080, width: 1440, seconds: 90, size: 5e7}), file('poster.jpg', 'JPEG')].map(entry => ({title: '', track: null, ...entry}))};
  const files = filmFiles(item, {minutes: 90});
  assert.deepEqual(files.map(entry => entry.name), ['film.mp4', 'film.mpeg', 'big.mp4', 'film_512kb.mp4']);
  assert.deepEqual([files[0].quality, files[0].smooth, files[0].direct, files[1].direct, files[2].smooth], ['1080p', true, true, false, false]);
  assert.ok(filmFiles({...item, title: 'A Film (colorized)'}, {minutes: 90})[0].score < files[0].score);
});

test('music formats are complete sets of tracks with their names, best first', () => {
  const songs = ['t01', 't02', 't10'], item = {id: 'band2001-01-01.sbd', source: 'SBD > DAT', files: [
    ...songs.flatMap(name => [{name: `band d1${name}.flac`, format: 'Flac', size: 9, seconds: 60, title: 'Song ' + name, track: null}, {name: `band d1${name}.mp3`, format: 'VBR MP3', size: 2, seconds: 60, title: '', track: null}]),
    {name: 'band d1t01.ogg', format: 'Ogg Vorbis', size: 1, seconds: 60, title: '', track: null}]};
  const formats = musicFormats(item);
  assert.deepEqual(formats.map(format => [format.name, format.files.length, format.size]), [['FLAC', 3, 27], ['MP3', 3, 6]]);
  assert.deepEqual(formats[1].files.map(entry => [entry.track, entry.disc, entry.title]), [[1, 1, 'Song t01'], [2, 1, 'Song t02'], [3, 1, 'Song t10']]);
});

test('names of concerts, episodes and licences are understood', () => {
  assert.equal(venueOf({title: 'Grateful Dead Live at Barton Hall, Cornell University on 1977-05-08', creator: 'Grateful Dead'}), 'Barton Hall, Cornell University');
  const show = {title: 'The Beverly Hillbillies', find: 'Beverly Hillbillies'}, names = {'1:1': 'The Clampetts Strike Oil', '1:13': 'Home for Christmas'};
  assert.deepEqual(episodeFrom('Beverly Hillbillies : Home For Christmas', show, names), {season: 1, number: 13, name: 'Home for Christmas'});
  assert.deepEqual(episodeFrom('Bonanza - The Abduction Ep 2x08', {title: 'Bonanza'}), {season: 2, number: 8, name: null});
  assert.deepEqual(episodeFrom('Racket Squad: Kite High', {title: 'Racket Squad'}), {season: null, number: null, name: 'Kite High'});
  assert.deepEqual(['http://creativecommons.org/licenses/by-nc/3.0/us/', 'https://creativecommons.org/publicdomain/mark/1.0/', 'https://example.org/'].map(licenceName), ['CC BY-NC 3.0', 'Public domain', null]);
  const jpeg = (width, height, parts) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, height, 0, width, parts, 0, 0, 0, 0]);
  assert.deepEqual([isWave(jpeg(180, 45, 1)), isWave(jpeg(180, 121, 3)), isWave(Buffer.from('GIF89a'))], [true, false, false]);
});

test('a busy search is asked again, and items without a torrent are refused', async () => {
  let calls = 0;
  const archive = new Archive({wait: async () => {}, fetcher: async url => url.includes('advancedsearch') ? ++calls < 3 ? json({error: 'busy'}) : json({response: {docs: [{identifier: 'good-one', title: ['A', 'B'], date: '1950-01-02T00:00:00Z'}, {identifier: '../bad'}]}}) : json({metadata: {}, files: [file('a.mp4', 'h.264')]})});
  const items = await archive.find('title:(x)');
  assert.deepEqual([calls, items.length, items[0].title, items[0].year], [3, 1, 'A, B', 1950]);
  await assert.rejects(archive.item('good-one'), /no torrent/);
  await assert.rejects(archive.item('../../x'), /Unknown item/);
  await assert.rejects(new Archive({wait: async () => {}, fetcher: async () => { throw Error('offline'); }}).find('x'), /did not answer/);
});

test('archive web servers: padding is not fetched, a failed request is raced, the found server is kept', async () => {
  assert.deepEqual(['https://archive.org/x', 'http://ia600000.us.archive.org/1', 'https://archive.org.example.com/', 'nonsense'].map(isArchiveUrl), [true, true, false, false]);
  assert.deepEqual(['item/.____padding_file/12', 'item\\.pad\\3', 'item/pad/3'].map(isPadding), [true, true, false]);
  const data = noise(100, 7), asked = [], seeds = [];
  const torrent = {pieceLength: 60, files: [{path: 'item/a b.mp4', offset: 0, length: 100}, {path: 'item/.____padding_file/0', offset: 100, length: 20}], on: () => {}, addWebSeed: seed => seeds.push(seed)};
  addArchiveSeeds(torrent, async (url, {headers}) => {
    asked.push(url);
    if (asked.length === 1) return new Response('', {status: 503});
    const [, from, to] = /(\d+)-(\d+)/.exec(headers.range), answer = new Response(data.subarray(Number(from), Number(to) + 1), {status: 206});
    Object.defineProperty(answer, 'url', {value: 'https://ia800.us.archive.org/9/item/a%20b.mp4'});
    return answer;
  });
  const get = (piece, offset, length) => new Promise((done, fail) => seeds[0].httpRequest(piece, offset, length, (error, bytes) => error ? fail(error) : done(Buffer.from(bytes))));
  assert.deepEqual(await get(0, 0, 60), data.subarray(0, 60));
  assert.deepEqual(await get(1, 0, 60), Buffer.concat([data.subarray(60), Buffer.alloc(20)]));
  assert.deepEqual(asked, ['https://archive.org/download/item/a%20b.mp4', 'https://archive.org/download/item/a%20b.mp4', 'https://ia800.us.archive.org/9/item/a%20b.mp4']);
  for (const seed of seeds) seed.destroy();
});

test('padding files are not shown on the add screen', () => {
  const files = describeContents({name: 'x', files: [{path: 'x/Film.mp4', length: 9}, {path: 'x/.____padding_file/0', length: 3}]}, 'movie').groups.flatMap(group => group.files);
  assert.deepEqual(files.map(entry => entry.index), [0]);
});

test('one search covers every source, and one that fails does not hide the others', async t => {
  const concert = {identifier: 'band1', title: 'The Band Live at Hall on 1970-01-02', creator: 'The Band', date: '1970-01-02T00:00:00Z', downloads: 5};
  const {discover, asked, downloads} = await open(t, {found: query => { if (query.includes('netlabels')) throw Error('down'); return [concert, {...concert, identifier: 'band2'}]; }, metas: [{id: 'tt0063350', name: 'Night of the Living Dead', releaseInfo: '1968'}, {id: 'tt9999999', name: 'Night of the Living Dead', releaseInfo: '1990'}]});
  const {sections, problems} = await discover.search('Night of the living dead');
  assert.deepEqual(sections.map(section => [section.type, section.cards.map(card => [card.title, card.year])]), [['movie', [['Night of the Living Dead', 1968]]], ['music', [['Hall', 1970]]], ['elsewhere', [['Night of the Living Dead', 1990]]]]);
  assert.deepEqual(problems, ['albums']);
  const paid = await discover.found('tt9999999');
  assert.deepEqual([paid.elsewhere, paid.versions, paid.overview], [true, [], 'A made-up plot.']);
  assert.deepEqual(discover.whereName('tt9999999'), {title: 'Night of the Living Dead', year: 1990});
  await downloads.setSettings({onlineArtwork: false});
  const before = asked.filter(url => url.includes('strem.io')).length;
  assert.deepEqual((await discover.search('night of the living dead')).sections.map(section => section.type), ['movie', 'music']);
  assert.equal(asked.filter(url => url.includes('strem.io')).length, before, 'the setting also covers searching');
  assert.deepEqual(await discover.search('  !! '), {sections: [], problems: []});
});

test('a film found in Discover is downloaded from the Archive under its proper name', async t => {
  const film = noise(200000, 31), id = 'Sita_Sings_the_Blues';
  const {discover, downloads, root, collection} = await open(t, {items: {[id]: {metadata: {licenseurl: 'https://creativecommons.org/publicdomain/zero/1.0/'},
    files: [file('SITA_final.mp4', 'h.264', {length: '4909.93', width: '1920', height: '1080'}), file('SITA_small.mp4', '512Kb MPEG4', {length: '81:49', width: '320', height: '240'})], data: {'SITA_final.mp4': film, 'SITA_small.mp4': noise(30000, 5), 'info.xml': noise(100, 3)}}}});
  const found = await discover.found('tt1172203');
  assert.deepEqual([found.by, found.licence, found.overview, found.versions.map(version => [version.quality, version.best])], ['Nina Paley', 'CC0', 'A made-up plot.', [['1080p', true], ['240p', false]].slice(0, found.versions.length)]);
  assert.ok(!JSON.stringify(found).includes('http'), 'the window gets no addresses');
  const got = await discover.get(found.versions[0].id);
  await until(() => downloads.items.get(got.infoHash).files[0].progress === 1);
  const path = join(root, 'Movies/Sita Sings the Blues (2008).mp4');
  await until(async () => (await readFile(path).catch(() => null))?.equals(film));
  assert.equal((await readdir(root, {recursive: true})).filter(name => name.endsWith('.mp4')).length, 1);
  assert.deepEqual(await discover.get(found.versions[0].id), got, 'asking again only opens it');
  assert.equal(downloads.items.size, 1);
  await collection.rescan();
  assert.ok((await discover.found('tt1172203')).owned);
  await assert.rejects(discover.get('made-up'), /Open that title again/);
});

test('a concert is one entry, and its tracks are saved as an album', async t => {
  const id = 'band1970', data = {'b d1t01.flac': noise(20000, 3), 'b d1t02.flac': noise(20000, 9), 'b d1t01.mp3': noise(5000, 3), 'b d1t02.mp3': noise(5000, 9)};
  const {discover, downloads} = await open(t, {found: query => query.includes('netlabels') ? [] : [{identifier: id, title: 'The Band Live at Hall on 1970-01-02', creator: 'The Band', date: '1970-01-02', downloads: 5}],
    items: {[id]: {metadata: {source: 'SBD'}, data, files: Object.keys(data).map((name, i) => file(name, name.endsWith('flac') ? 'Flac' : 'VBR MP3', {title: ['One', 'Two'][i % 2], length: '60'}))}}});
  const {cards: [card]} = (await discover.search('the band')).sections.find(section => section.title === 'Concerts'), found = await discover.found(card.id);
  assert.equal(found.problem, null);
  assert.deepEqual(found.versions.map(version => [version.quality, version.tracks, version.upload]), [['FLAC', 2, 'Soundboard'], ['MP3', 2, 'Soundboard']]);
  assert.deepEqual(found.tracks.map(track => track.title), ['One', 'Two']);
  const got = await discover.get(found.versions[0].id);
  assert.deepEqual(downloads.items.get(got.infoHash).files.map(entry => entry.path), ['Music/The Band/1970-01-02 Hall/01 - One.flac', 'Music/The Band/1970-01-02 Hall/02 - Two.flac']);
  const chosen = await discover.choose(found.versions[1].id);
  assert.equal(chosen.listed, true);
});

test('episodes of a show are grouped by season, one upload each', async t => {
  const upload = (identifier, title, downloads = 1) => ({identifier, title, downloads});
  const {discover} = await open(t, {found: () => [upload('one', 'Bonanza S01E02'), upload('two', 'Bonanza 1x02', 9), upload('three', 'Bonanza public domain episodes'), upload('four', 'Bonanza - Lost Mine'), upload('five', 'Bonanza theme')]});
  const {groups} = await discover.found('tt0052451');
  assert.deepEqual(groups.map(group => [group.title, group.rows.map(row => [row.number, row.name, row.several])]), [['Season 1', [[2, 'Episode 2', false]]], ['More episodes and collections', [[null, 'Bonanza public domain episodes', true], [null, 'Lost Mine', false]]]]);
  assert.equal(discover.versions.get(groups[0].rows[0].id).item, 'two');
});

test('Discover integrates Torrentio streams and custom website torrent sources', async t => {
  const hash1 = '1'.repeat(40), hash2 = '2'.repeat(40);
  const {discover} = await open(t, {
    metas: [{id: 'tt1375666', name: 'Inception', releaseInfo: '2010'}],
    customFetch: async url => {
      if (url.hostname === 'torrentio.strem.fun') {
        return json({streams: [{name: 'Torrentio\n4k', title: 'Inception.2010.2160p\n👤 400 💾 12 GB ⚙️ 1337x', infoHash: hash1, fileIdx: 0}]});
      }
      if (url.hostname === 'my-tracker.example') {
        return new Response(`<html><table><tr><td><a href="/t/1">Inception 1080p Custom</a></td><td><a href="magnet:?xt=urn:btih:${hash2}&dn=Inception">M</a></td><td>2.1 GB</td><td class="seeds">55</td><td>3</td></tr></table></html>`, {headers: {'content-type': 'text/html'}});
      }
      return null;
    }
  }, {torrentio: true});

  await discover.torrentSources.addCustom({name: 'My Tracker', url: 'https://my-tracker.example/search?q={query}'});
  const searched = await discover.search('Inception');
  assert.ok(searched.sections.some(s => s.type === 'movie' && s.cards.some(c => c.id === 'tt1375666')));
  assert.ok(searched.sections.some(s => s.title === 'From your sources' && s.cards.length === 1));

  const found = await discover.found('tt1375666');
  assert.equal(found.versions.length, 2);
  assert.equal(found.versions[0].quality, '4K');
  assert.equal(found.versions[0].seeders, 400);
  assert.equal(found.versions[0].from, '1337x via Torrentio');
  assert.equal(found.versions[1].quality, '1080p');
  assert.equal(found.versions[1].from, 'My Tracker');
});

test('Discover homeFeed populates Movies, TV, and custom website shelves with posters', async t => {
  const hash1 = '3'.repeat(40);
  const {discover} = await open(t, {
    customFetch: async url => {
      if (url.hostname === 'v3-cinemeta.strem.io' && url.pathname === '/catalog/movie/top.json') {
        return json({metas: [{id: 'tt1375666', name: 'Inception', releaseInfo: '2010'}]});
      }
      if (url.hostname === 'v3-cinemeta.strem.io' && url.pathname === '/catalog/series/top.json') {
        return json({metas: [{id: 'tt0903747', name: 'Breaking Bad', releaseInfo: '2008'}]});
      }
      if (url.hostname === 'v3-cinemeta.strem.io' && url.pathname.startsWith('/catalog/')) {
        return json({metas: []});
      }
      if (url.hostname === 'feed-site.example') {
        return new Response(`<html><table><tr><td><a href="/t/1">Dune 2021 1080p</a></td><td><a href="magnet:?xt=urn:btih:${hash1}&dn=Dune">M</a></td><td>3.2 GB</td><td class="seeds">210</td><td>4</td></tr></table></html>`, {headers: {'content-type': 'text/html'}});
      }
      return null;
    }
  }, {torrentio: true});

  await discover.torrentSources.addCustom({name: 'Feed Site', url: 'https://feed-site.example/search?q={query}'});
  const shelves = await discover.homeFeed();
  assert.deepEqual(shelves.map(s => [s.title, s.type, s.cards.length]), [
    ['Popular movies', 'movie', 1],
    ['Popular TV shows', 'tv', 1],
    ['Latest from Feed Site', 'other', 1]
  ]);
  await discover.torrentSources.setTorrentio({enabled: false});
  for (const s of [...discover.torrentSources.custom]) await discover.torrentSources.removeCustom(s.id);
  assert.deepEqual(await discover.homeFeed(), []);
});
