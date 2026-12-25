import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  TORRENTIO_PROVIDERS,
  TorrentSources,
  base32ToHex,
  buildCustomSearchUrl,
  buildMagnet,
  buildTorrentioConfigPath,
  cleanMusicQuery,
  defaultTorrentioConfig,
  detectAudioQuality,
  detectLanguages,
  discoverSearchTemplate,
  extractInfoHash,
  isMusicMatch,
  languageBias,
  normalizeSourceUrl,
  parseHtmlPage,
  parseJsonApi,
  parseSizeBytes,
  parseStremioStream,
  parseTrackerList,
  parseXmlFeed
} from './sources.mjs';

const hashA = 'a'.repeat(40);
const hashB = 'b'.repeat(40);
const hashC = 'c'.repeat(40);

test('Torrentio includes all 28 providers from configure page and builds valid config path', () => {
  const expected = [
    'yts', 'eztv', 'rarbg', '1337x', 'ext', 'thepiratebay', 'kickasstorrents', 'torrentgalaxy',
    'uindex', 'knaben', 'magnetdl', 'horriblesubs', 'nyaasi', 'animetosho', 'tokyotosho',
    'anidex', 'nekobt', 'rutor', 'rutracker', 'comando', 'bludv', 'micoleaodublado',
    'torrent9', 'ilcorsaronero', 'mejortorrent', 'wolfmax4k', 'cinecalidad', 'besttorrents'
  ];
  assert.deepEqual(TORRENTIO_PROVIDERS.map(p => p.id), expected);
  const defaults = defaultTorrentioConfig();
  assert.equal(defaults.enabled, true);
  assert.equal(defaults.providers.length, 28);
  const path = buildTorrentioConfigPath({
    providers: ['yts', '1337x', 'uindex', 'knaben', 'nekobt'],
    sort: 'qualitysize',
    languages: ['japanese', 'spanish'],
    excludeQualities: ['cam', 'scr'],
    limit: 5,
    minSeeders: 10
  });
  assert.equal(path, 'providers=yts,1337x,uindex,knaben,nekobt|sort=qualitysize|language=japanese,spanish|qualityfilter=cam,scr|limit=5|minseeders=10');
});

test('infoHash, base32, magnet builder, and size parsing work accurately', () => {
  const hex = base32ToHex('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  assert.equal(hex, '0'.repeat(40));
  assert.equal(extractInfoHash(`magnet:?xt=urn:btih:${hashA}&dn=Test`), hashA);
  assert.equal(extractInfoHash('magnet:?xt=urn:btih:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'), '0'.repeat(40));
  const magnet = buildMagnet(hashA, 'My Movie', ['tracker:udp://example.com:80/announce']);
  assert.ok(magnet.startsWith(`magnet:?xt=urn:btih:${hashA}&dn=My%20Movie`));
  assert.ok(magnet.includes(encodeURIComponent('udp://example.com:80/announce')));
  assert.equal(parseSizeBytes('2.5 GB'), Math.round(2.5 * 1024 ** 3));
  assert.equal(parseSizeBytes('700 MiB'), 700 * 1024 ** 2);
});

test('parseStremioStream parses Torrentio metadata, fileIdx, seeders, size, and provider', () => {
  const parsed = parseStremioStream({
    name: 'Torrentio\n4k HDR',
    title: 'Inception.2010.2160p.UHD.BluRay.x265\n👤 245 💾 14.2 GB ⚙️ 1337x',
    infoHash: hashA,
    fileIdx: 2,
    sources: ['tracker:udp://tracker.example.org:1337/announce'],
    behaviorHints: {filename: 'Inception.2010.2160p.mkv'}
  });
  assert.equal(parsed.infoHash, hashA);
  assert.equal(parsed.fileIdx, 2);
  assert.equal(parsed.quality, '4K');
  assert.equal(parsed.seeders, 245);
  assert.equal(parsed.provider, '1337x');
  assert.equal(parsed.filename, 'Inception.2010.2160p.mkv');
  assert.ok(parsed.size > 14 * 1024 ** 3);
  assert.ok(parsed.magnet.includes(hashA));
});

test('parseXmlFeed parses Torznab and Nyaa RSS items', () => {
  const xml = `<?xml version="1.0"?><rss><channel>
    <item>
      <title>Show.S01E01.1080p.WEB-DL</title>
      <link>https://indexer.example/download/123.torrent</link>
      <torznab:attr name="infohash" value="${hashA}" />
      <torznab:attr name="seeders" value="88" />
      <torznab:attr name="size" value="1500000000" />
    </item>
    <item>
      <title>Anime.Episode.01.720p</title>
      <link>magnet:?xt=urn:btih:${hashB}&amp;dn=Anime</link>
      <nyaa:seeders>42</nyaa:seeders>
      <nyaa:size>500 MiB</nyaa:size>
    </item>
  </channel></rss>`;
  const items = parseXmlFeed(xml, 'https://indexer.example/api', 'MyIndexer');
  assert.equal(items.length, 2);
  assert.deepEqual([items[0].infoHash, items[0].seeders, items[0].quality, items[0].size], [hashA, 88, '1080p', 1500000000]);
  assert.deepEqual([items[1].infoHash, items[1].seeders, items[1].quality], [hashB, 42, '720p']);
});

test('parseJsonApi handles YTS and Apibay JSON formats', () => {
  const yts = parseJsonApi({
    data: {movies: [{title: 'The Matrix', year: 1999, torrents: [{hash: hashA, quality: '1080p', type: 'bluray', seeds: 320, size_bytes: 2100000000}]}]}
  }, 'https://yts.mx/api/v2/list_movies.json', 'YTS');
  assert.equal(yts.length, 1);
  assert.equal(yts[0].quality, '1080p');
  assert.equal(yts[0].seeders, 320);

  const apibay = parseJsonApi([
    {name: 'No results returned', info_hash: '0'.repeat(40), seeders: '0', size: '0'},
    {name: 'Matrix.1999.2160p.mkv', info_hash: hashB, seeders: '99', size: '5000000000'}
  ], 'https://apibay.org/q.php?q=matrix', 'TPB');
  assert.equal(apibay.length, 1);
  assert.equal(apibay[0].infoHash, hashB);
  assert.equal(apibay[0].quality, '4K');
});

test('parseHtmlPage extracts table rows, standalone magnets, detail links, and search forms', () => {
  const html = `<html><body>
    <form action="/find" method="get"><input type="text" name="q"></form>
    <table><tr>
      <td><a href="/view/1">Big.Buck.Bunny.1080p.mkv</a></td>
      <td><a href="magnet:?xt=urn:btih:${hashA}&amp;dn=Big.Buck.Bunny">Magnet</a></td>
      <td>1.4 GiB</td>
      <td class="seeds">150</td>
      <td>12</td>
    </tr></table>
  </body></html>`;
  assert.equal(discoverSearchTemplate(html, 'https://any-site.example/'), 'https://any-site.example/find?q={query}');
  const {results} = parseHtmlPage(html, 'https://any-site.example/find?q=bunny', 'AnySite');
  assert.equal(results.length, 1);
  assert.equal(results[0].title, 'Big.Buck.Bunny.1080p.mkv');
  assert.equal(results[0].quality, '1080p');
  assert.equal(results[0].seeders, 150);
  assert.ok(results[0].size > 1.3 * 1024 ** 3);

  const detailHtml = `<html><body><a href="/torrent/12345/My-Movie-1080p/">My Movie 1080p</a></body></html>`;
  const parsed2 = parseHtmlPage(detailHtml, 'https://1337x.to/search/movie/1/', '1337x');
  assert.equal(parsed2.results.length, 0);
  assert.deepEqual(parsed2.detailUrls, [{url: 'https://1337x.to/torrent/12345/My-Movie-1080p/', title: 'My Movie 1080p'}]);
});

test('normalizeSourceUrl and buildCustomSearchUrl support bare domains, stremio://, and {query}', () => {
  assert.equal(normalizeSourceUrl('nyaa.si'), 'https://nyaa.si/');
  assert.equal(normalizeSourceUrl('stremio://torrentio.strem.fun/manifest.json'), 'https://torrentio.strem.fun/manifest.json');
  assert.throws(() => normalizeSourceUrl('file:///etc/passwd'));
  assert.equal(buildCustomSearchUrl('https://nyaa.si/', 'one piece'), 'https://nyaa.si/?f=0&c=0_0&q=one%20piece&s=seeders&o=desc');
  assert.equal(buildCustomSearchUrl('https://my-site.org/s?k={query}', 'dune 2021'), 'https://my-site.org/s?k=dune%202021');
});

test('TorrentSources persists config and combines Torrentio + custom HTML + detail-page sources', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'media-swarm-sources-'));
  t.after(() => rm(dir, {recursive: true, force: true}));

  const fetcher = async url => {
    if (url.startsWith('https://torrentio.strem.fun/')) {
      return new Response(JSON.stringify({
        streams: [{name: 'Torrentio\n1080p', title: 'Movie.2024.1080p\n👤 90 💾 2.0 GB ⚙️ YTS', infoHash: hashA}]
      }), {headers: {'content-type': 'application/json'}});
    }
    if (url === 'https://custom-site.example/') {
      return new Response('<html><form action="/search"><input name="q"></form></html>', {headers: {'content-type': 'text/html'}});
    }
    if (url.startsWith('https://custom-site.example/search?q=')) {
      return new Response('<html><a href="/torrent/99/Movie-4K/">Movie 2024 4K</a></html>', {headers: {'content-type': 'text/html'}});
    }
    if (url === 'https://custom-site.example/torrent/99/Movie-4K/') {
      return new Response(`<html><a href="magnet:?xt=urn:btih:${hashC}&dn=Movie.2024.4K">Magnet</a></html>`, {headers: {'content-type': 'text/html'}});
    }
    return new Response('', {status: 404});
  };

  const sources = new TorrentSources({data: dir, fetcher});
  await sources.load();
  await sources.setTorrentio({providers: ['yts', '1337x', 'uindex']});
  const {source} = await sources.addCustom({name: 'My Custom Site', url: 'https://custom-site.example/'});
  assert.equal(source.name, 'My Custom Site');

  // Reload from disk to verify persistence
  const reloaded = new TorrentSources({data: dir, fetcher});
  await reloaded.load();
  assert.deepEqual(reloaded.torrentio.providers, ['yts', '1337x', 'uindex']);
  assert.equal(reloaded.custom.length, 1);

  const {streams, problems} = await reloaded.streamsFor({type: 'movie', imdb: 'tt1234567', title: 'Movie', year: 2024});
  assert.deepEqual(problems, []);
  assert.equal(streams.length, 2);
  assert.equal(streams[0].quality, '4K'); // 4K from custom detail page ranked above 1080p
  assert.equal(streams[1].quality, '1080p');

  const testRes = await reloaded.testCustom(source.id, 'Movie');
  assert.equal(testRes.ok, true);
  assert.equal(testRes.count, 1);
});

test('English and untagged releases rank ahead of foreign-only dubs by default', () => {
  assert.ok(languageBias({title: 'Movie.2024.1080p.ENG', provider: '1337x'}) > 0);
  assert.equal(languageBias({title: 'Movie.2024.1080p.WEB-DL', provider: 'YTS'}), 0);
  assert.ok(languageBias({title: 'Бивис и Баттхед 1080p', provider: 'Rutor'}) < 0);
  assert.ok(languageBias({title: 'Movie 2024 1080p VFF', provider: 'Torrent9'}) < 0);
  assert.ok(languageBias({title: 'Movie 2024 1080p Russian', provider: 'Rutor'}, ['russian']) > 0);
  assert.deepEqual(detectLanguages({title: 'Movie.2024.1080p', provider: 'YTS'}).map(l => l.code), ['EN']);
  assert.deepEqual(detectLanguages({title: 'Бивис и Баттхед 1080p', provider: 'Rutor'}).map(l => l.code), ['RU']);
  assert.deepEqual(detectLanguages({title: 'Anime 1080p Dual Audio Japanese', provider: 'NyaaSi'}).map(l => l.code), ['EN', 'JP']);
});

test('detectAudioQuality, cleanMusicQuery and TorrentSources.searchMusic rank lossless FLAC ahead of MP3', async () => {
  assert.equal(cleanMusicQuery('Eminem', 'The Death of Slim Shady (Coup De Grâce)'), 'Eminem The Death of Slim Shady');
  assert.equal(cleanMusicQuery('Oklou', 'choke enough (Deluxe)'), 'Oklou choke enough');
  assert.equal(detectAudioQuality('Daft Punk - Discovery (2001) [24-bit 96kHz FLAC]'), '24-bit FLAC');
  assert.equal(detectAudioQuality('Pink Floyd - Dark Side of the Moon FLAC'), 'FLAC');
  assert.equal(detectAudioQuality('Radiohead - OK Computer [MP3 320kbps]'), 'MP3 320');
  assert.equal(isMusicMatch({title: 'The Hungover Games (2014) 1080p BRRip x264 -YTS', provider: 'YTS', category: 'Movies'}, {artist: 'Ella Langley', album: 'hungover'}), false);
  assert.equal(isMusicMatch({title: 'Ella Langley - Dandelion (2026) [MP3 320]', provider: 'ThePirateBay', category: 'Audio / MP3'}, {artist: 'Ella Langley', album: 'hungover'}), false);
  assert.equal(isMusicMatch({title: 'Ella Langley - hungover (2024) [FLAC]', provider: 'ThePirateBay', category: 'Audio / FLAC'}, {artist: 'Ella Langley', album: 'hungover'}), true);
  assert.equal(isMusicMatch({title: 'Ella Langley Discography (2023-2026) [FLAC]', provider: 'ThePirateBay', category: 'Audio / FLAC'}, {artist: 'Ella Langley', album: 'hungover'}), true);
  assert.deepEqual(
    parseTrackerList('udp://tracker.opentrackr.org:1337/announce\n\nhttp://127.0.0.1:8080/announce\nhttps://tracker.tamersunion.org:443/announce\nnot-a-url'),
    ['udp://tracker.opentrackr.org:1337/announce', 'https://tracker.tamersunion.org:443/announce']
  );
  const dir = await mkdtemp(join(tmpdir(), 'ms-music-src-'));
  try {
    const fetcher = async url => {
      if (String(url).includes('apibay.org/q.php')) {
        return new Response(JSON.stringify([
          {info_hash: '1111111111111111111111111111111111111111', name: 'Daft Punk - Discovery [MP3 320kbps]', seeders: '40', size: '140000000', category: '101'},
          {info_hash: '2222222222222222222222222222222222222222', name: 'Daft Punk - Discovery (2001) [FLAC]', seeders: '35', size: '450000000', category: '104'}
        ]), {status: 200, headers: {'content-type': 'application/json'}});
      }
      return new Response('[]', {status: 200, headers: {'content-type': 'application/json'}});
    };
    const sources = new TorrentSources({data: dir, fetcher});
    await sources.load();
    const res = await sources.searchMusic('Daft Punk Discovery');
    assert.equal(res.streams.length, 2);
    assert.equal(res.streams[0].quality, 'FLAC');
    assert.equal(res.streams[1].quality, 'MP3 320');
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
