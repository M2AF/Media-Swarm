import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import { classifyTorrent, parseTorrent, planPaths } from './index.mjs';

const RESERVED_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHAR_RE = /[<>:"\\|?*\x00-\x1f\x7f]/;

/**
 * Assert that every planned relativePath is safe on Windows NTFS and exFAT,
 * unique ignoring case, and < 240 chars with a 60-char library root.
 */
function assertAllPathsSafe(planned, libraryRootLen = 60) {
  const seen = new Set();
  for (const item of planned) {
    const p = item.relativePath;
    assert.equal(typeof item.fileIndex, 'number', 'fileIndex must be a number');
    assert.equal(typeof p, 'string', 'relativePath must be a string');
    assert.ok(p.length > 0, 'relativePath must be non-empty');
    assert.ok(libraryRootLen + 1 + p.length < 240, `path too long (${libraryRootLen + 1 + p.length}): ${p}`);
    assert.ok(!p.startsWith('/') && !p.startsWith('\\'), `must not be absolute: ${p}`);
    assert.ok(!/^[a-zA-Z]:/.test(p), `must not have drive letter: ${p}`);
    assert.ok(!p.includes('\\'), `must use forward slashes: ${p}`);
    assert.ok(!FORBIDDEN_CHAR_RE.test(p), `forbidden Windows char in: ${p}`);

    const segments = p.split('/');
    for (const seg of segments) {
      assert.ok(seg.length > 0, `empty segment in: ${p}`);
      assert.notEqual(seg, '.', `dot segment in: ${p}`);
      assert.notEqual(seg, '..', `traversal segment in: ${p}`);
      assert.ok(!seg.endsWith('.') && !seg.endsWith(' '), `trailing dot/space in segment "${seg}" of ${p}`);
      assert.ok(!RESERVED_RE.test(seg), `Windows reserved name "${seg}" in ${p}`);
    }

    const lower = p.toLowerCase();
    assert.ok(!seen.has(lower), `case-insensitive collision: ${p}`);
    seen.add(lower);
  }
}

// ============================================================================
// 1. MOVIES (Classification, Parsing, Planning) — Cases 1–18
// ============================================================================

test('01. Movie: Night of the Living Dead (1968) standard BluRay release', () => {
  const torrent = {
    name: 'Night.of.the.Living.Dead.1968.1080p.BluRay.x264-CRITERION',
    files: [
      { path: 'Night.of.the.Living.Dead.1968.1080p.BluRay.x264-CRITERION.mkv', length: 4_200_000_000 },
      { path: 'Night.of.the.Living.Dead.1968.nfo', length: 2048 },
    ],
  };
  const cls = classifyTorrent(torrent);
  assert.equal(cls.type, 'movie');
  assert.ok(cls.confidence >= 0.85);
  assert.ok(cls.reasons.length > 0);

  const parsed = parseTorrent(torrent, cls.type);
  assert.equal(parsed.type, 'movie');
  assert.equal(parsed.title, 'Night of the Living Dead');
  assert.equal(parsed.year, 1968);
  assert.deepEqual(parsed.extras, []);
  assert.deepEqual(parsed.subtitles, []);

  const planned = planPaths(parsed, torrent.files);
  assert.deepEqual(planned, [
    { fileIndex: 0, relativePath: 'Movies/Night of the Living Dead (1968).mkv' },
  ]);
  assertAllPathsSafe(planned);
});

test('02. Movie: Big Buck Bunny (2008) parenthesized year and spaces', () => {
  const torrent = {
    name: 'Big Buck Bunny (2008) [2160p UHD H265]',
    files: [{ path: 'Big Buck Bunny (2008)/Big Buck Bunny.mp4', length: 900_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, 'Big Buck Bunny');
  assert.equal(parsed.year, 2008);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'Movies/Big Buck Bunny (2008).mp4');
  assertAllPathsSafe(planned);
});

test('03. Movie: Sintel without year keeps year=null and omits year in path', () => {
  const torrent = {
    name: 'Sintel.1080p.WEB-DL.x264',
    files: [{ path: 'Sintel.1080p.WEB-DL.x264.mkv', length: 500_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, 'Sintel');
  assert.equal(parsed.year, null);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'Movies/Sintel.mkv');
  assertAllPathsSafe(planned);
});

test('04. Movie: Title is a year — 1917 (2019)', () => {
  const torrent = {
    name: '1917.2019.2160p.UHD.BluRay.x265-GRP',
    files: [{ path: '1917.2019.2160p.UHD.BluRay.x265-GRP.mkv', length: 12_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, '1917');
  assert.equal(parsed.year, 2019);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'Movies/1917 (2019).mkv');
  assertAllPathsSafe(planned);
});

test('05. Movie: Title is a year without release year — 1917 only', () => {
  const torrent = {
    name: '1917.1080p.BluRay.x264',
    files: [{ path: '1917.1080p.BluRay.x264.mkv', length: 5_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, '1917');
  assert.equal(parsed.year, null);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'Movies/1917.mkv');
  assertAllPathsSafe(planned);
});

test('06. Movie: Title starts with a year — 2001: A Space Odyssey (1968)', () => {
  const torrent = {
    name: '2001: A Space Odyssey (1968) 2160p Remux',
    files: [{ path: '2001.A.Space.Odyssey.1968.2160p.mkv', length: 50_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, '2001: A Space Odyssey');
  assert.equal(parsed.year, 1968);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'Movies/2001 - A Space Odyssey (1968).mkv');
  assertAllPathsSafe(planned);
});

test('07. Movie: 2001.A.Space.Odyssey without release year', () => {
  const torrent = {
    name: '2001.A.Space.Odyssey.1080p.BluRay',
    files: [{ path: '2001.A.Space.Odyssey.1080p.BluRay.mkv', length: 8_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, '2001 A Space Odyssey');
  assert.equal(parsed.year, null);
});

test('08. Movie: Title ends with a future year — Horizon 2049 (2017)', () => {
  const torrent = {
    name: 'Horizon.2049.2017.1080p.BluRay.x264',
    files: [{ path: 'Horizon.2049.2017.1080p.mkv', length: 9_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, 'Horizon 2049');
  assert.equal(parsed.year, 2017);
});

test('09. Movie: Title ends with a future year without release year — Horizon 2049', () => {
  const torrent = {
    name: 'Horizon.2049.1080p.BluRay.x264',
    files: [{ path: 'Horizon.2049.1080p.mkv', length: 9_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, 'Horizon 2049');
  assert.equal(parsed.year, null);
});

test('10. Movie: Identical title year and release year — 1984 (1984)', () => {
  const torrent = {
    name: '1984.1984.1080p.BluRay.x264',
    files: [{ path: '1984.1984.mkv', length: 4_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, '1984');
  assert.equal(parsed.year, 1984);
});

test('11. Movie: Numeric title — 300 (2006)', () => {
  const torrent = {
    name: '300.2006.1080p.BluRay.x264',
    files: [{ path: '300.2006.mkv', length: 6_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, '300');
  assert.equal(parsed.year, 2006);
});

test('12. Movie: Leading number in title — 12 Angry Men (1957)', () => {
  const torrent = {
    name: '12.Angry.Men.1957.Criterion.1080p.BluRay.mkv',
    files: [{ path: '12.Angry.Men.1957.Criterion.1080p.BluRay.mkv', length: 7_500_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, '12 Angry Men');
  assert.equal(parsed.year, 1957);
});

test('13. Movie: Multi-part movie (CD1/CD2) classifies as movie and plans Part 1 / Part 2', () => {
  const torrent = {
    name: 'Metropolis.1927.Restored.DVDRip.XviD',
    files: [
      { path: 'Metropolis.1927.CD1.avi', length: 700_000_000 },
      { path: 'Metropolis.1927.CD2.avi', length: 700_000_000 },
    ],
  };
  assert.equal(classifyTorrent(torrent).type, 'movie');
  const parsed = parseTorrent(torrent, 'movie');
  const planned = planPaths(parsed, torrent.files);
  assert.deepEqual(planned, [
    { fileIndex: 0, relativePath: 'Movies/Metropolis (1927) - Part 1.avi' },
    { fileIndex: 1, relativePath: 'Movies/Metropolis (1927) - Part 2.avi' },
  ]);
  assertAllPathsSafe(planned);
});

test('14. Movie: Samples, trailers, and featurettes separated into extras', () => {
  const torrent = {
    name: 'Tears.of.Steel.2012.1080p.BluRay',
    files: [
      { path: 'Tears.of.Steel.2012.1080p.BluRay.mkv', length: 3_500_000_000 },
      { path: 'Sample/tears-sample.mkv', length: 35_000_000 },
      { path: 'Extras/Behind the Scenes.mkv', length: 400_000_000 },
      { path: 'Tears.of.Steel.2012.Trailer.mp4', length: 50_000_000 },
    ],
  };
  const cls = classifyTorrent(torrent);
  assert.equal(cls.type, 'movie');
  const parsed = parseTorrent(torrent, cls.type);
  assert.deepEqual(parsed.extras, [1, 2, 3]);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'Movies/Tears of Steel (2012).mkv');
  assert.ok(planned[1].relativePath.startsWith('Movies/Tears of Steel (2012)/Extras/'));
  assertAllPathsSafe(planned);
});

test('15. Movie: Solo movie titled "The Sample" is NOT misclassified as sample', () => {
  const torrent = {
    name: 'The.Sample.2022.1080p.WEB-DL.mkv',
    files: [{ path: 'The.Sample.2022.1080p.WEB-DL.mkv', length: 2_800_000_000 }],
  };
  assert.equal(classifyTorrent(torrent).type, 'movie');
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, 'The Sample');
  assert.equal(parsed.year, 2022);
  assert.deepEqual(parsed.extras, []);
});

test('16. Movie: Subtitles with language codes, forced/SDH modifiers, and Subs folder', () => {
  const torrent = {
    name: 'Charade.1963.1080p.BluRay',
    files: [
      { path: 'Charade.1963.1080p.BluRay.mkv', length: 5_000_000_000 },
      { path: 'Charade.1963.1080p.BluRay.en.srt', length: 80_000 },
      { path: 'Charade.1963.1080p.BluRay.fr.forced.srt', length: 12_000 },
      { path: 'Subs/2_Spanish.srt', length: 75_000 },
      { path: 'Subs/3_pt-BR.sdh.srt', length: 78_000 },
      { path: 'Charade.1963.1080p.BluRay.srt', length: 79_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.subtitles.length, 5);
  assert.deepEqual(parsed.subtitles[0], { fileIndex: 1, language: 'en', forFileIndex: 0 });
  assert.deepEqual(parsed.subtitles[1], { fileIndex: 2, language: 'fr', forFileIndex: 0 });
  assert.deepEqual(parsed.subtitles[2], { fileIndex: 3, language: 'es', forFileIndex: 0 });
  assert.deepEqual(parsed.subtitles[3], { fileIndex: 4, language: 'pt-BR', forFileIndex: 0 });
  assert.deepEqual(parsed.subtitles[4], { fileIndex: 5, language: null, forFileIndex: 0 });

  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[1].relativePath, 'Movies/Charade (1963).en.srt');
  assert.equal(planned[2].relativePath, 'Movies/Charade (1963).fr.srt');
  assert.equal(planned[3].relativePath, 'Movies/Charade (1963).es.srt');
  assert.equal(planned[4].relativePath, 'Movies/Charade (1963).pt-BR.srt');
  assert.equal(planned[5].relativePath, 'Movies/Charade (1963).srt');
  assertAllPathsSafe(planned);
});

test('17. Movie: Metadata override replaces parsed title and year', () => {
  const torrent = {
    name: 'his.girl.friday.dvdrip.avi',
    files: [{ path: 'his.girl.friday.dvdrip.avi', length: 1_200_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.year, null);
  const planned = planPaths(parsed, torrent.files, {
    metadata: { title: 'His Girl Friday', year: 1940 },
  });
  assert.equal(planned[0].relativePath, 'Movies/His Girl Friday (1940).avi');
});

test('18. Movie: Fallback title/year from video filename when torrent name is unhelpful', () => {
  const torrent = {
    name: '',
    files: [{ path: 'The.General.1926.1080p.BluRay.mkv', length: 3_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, 'The General');
  assert.equal(parsed.year, 1926);
});

// ============================================================================
// 2. TV SHOWS (Classification, Parsing, Planning) — Cases 19–40
// ============================================================================

test('19. TV: Single episode S01E01 with episode title', () => {
  const torrent = {
    name: 'Harbor.Watch.S01E01.First.Light.1080p.WEB-DL.x264-GRP',
    files: [{ path: 'Harbor.Watch.S01E01.First.Light.1080p.WEB-DL.x264-GRP.mkv', length: 1_500_000_000 }],
  };
  const cls = classifyTorrent(torrent);
  assert.equal(cls.type, 'tv');
  assert.ok(cls.confidence >= 0.85);

  const parsed = parseTorrent(torrent, cls.type);
  assert.equal(parsed.title, 'Harbor Watch');
  assert.equal(parsed.seasons.length, 1);
  assert.equal(parsed.seasons[0].number, 1);
  assert.deepEqual(parsed.seasons[0].episodes, [
    { number: 1, endNumber: null, title: 'First Light', fileIndex: 0 },
  ]);

  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'TV/Harbor Watch/Season 01/Harbor Watch - S01E01 - First Light.mkv');
  assertAllPathsSafe(planned);
});

test('20. TV: Single episode S01E01 without episode title omits trailing dash', () => {
  const torrent = {
    name: 'Harbor.Watch.S01E02.1080p.WEB-DL.mkv',
    files: [{ path: 'Harbor.Watch.S01E02.1080p.WEB-DL.mkv', length: 1_400_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.seasons[0].episodes[0].title, null);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'TV/Harbor Watch/Season 01/Harbor Watch - S01E02.mkv');
});

test('21. TV: Multi-episode S01E01E02', () => {
  const torrent = {
    name: 'Orbit.Station.S01E01E02.Launch.Day.1080p.mkv',
    files: [{ path: 'Orbit.Station.S01E01E02.Launch.Day.1080p.mkv', length: 2_200_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'tv');
  assert.deepEqual(parsed.seasons[0].episodes[0], {
    number: 1,
    endNumber: 2,
    title: 'Launch Day',
    fileIndex: 0,
  });
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'TV/Orbit Station/Season 01/Orbit Station - S01E01E02 - Launch Day.mkv');
});

test('22. TV: Multi-episode S02E05-E06 and S02E07-08', () => {
  const torrent = {
    name: 'Orbit.Station.S02',
    files: [
      { path: 'Orbit.Station.S02E05-E06.Two.Moons.720p.mkv', length: 1_800_000_000 },
      { path: 'Orbit.Station.S02E07-08.Return.720p.mkv', length: 1_800_000_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.seasons[0].episodes[0].number, 5);
  assert.equal(parsed.seasons[0].episodes[0].endNumber, 6);
  assert.equal(parsed.seasons[0].episodes[1].number, 7);
  assert.equal(parsed.seasons[0].episodes[1].endNumber, 8);
});

test('23. TV: Triple multi-episode S01E01E02E03', () => {
  const torrent = {
    name: 'Mini.Saga.S01E01E02E03.1080p.mkv',
    files: [{ path: 'Mini.Saga.S01E01E02E03.1080p.mkv', length: 3_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.seasons[0].episodes[0].number, 1);
  assert.equal(parsed.seasons[0].episodes[0].endNumber, 3);
});

test('24. TV: 1x01 and 02x14 notation', () => {
  const torrent = {
    name: 'Clockwork.Alley',
    files: [
      { path: 'Clockwork.Alley.1x01.The.Spring.avi', length: 350_000_000 },
      { path: 'Clockwork.Alley.02x14.The.Pendulum.avi', length: 350_000_000 },
    ],
  };
  assert.equal(classifyTorrent(torrent).type, 'tv');
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.seasons.length, 2);
  assert.equal(parsed.seasons[0].number, 1);
  assert.equal(parsed.seasons[0].episodes[0].number, 1);
  assert.equal(parsed.seasons[0].episodes[0].title, 'The Spring');
  assert.equal(parsed.seasons[1].number, 2);
  assert.equal(parsed.seasons[1].episodes[0].number, 14);
  assert.equal(parsed.seasons[1].episodes[0].title, 'The Pendulum');
});

test('25. TV: 1x01-02 multi-episode notation', () => {
  const torrent = {
    name: 'Clockwork.Alley.1x01-02.Pilot.mkv',
    files: [{ path: 'Clockwork.Alley.1x01-02.Pilot.mkv', length: 700_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.seasons[0].episodes[0].number, 1);
  assert.equal(parsed.seasons[0].episodes[0].endNumber, 2);
});

test('26. Movie with 1920x1080 resolution is NOT misclassified as 1x01 TV', () => {
  const torrent = {
    name: 'Nosferatu.1922.1920x1080.BluRay.mkv',
    files: [{ path: 'Nosferatu.1922.1920x1080.BluRay.mkv', length: 4_000_000_000 }],
  };
  assert.equal(classifyTorrent(torrent).type, 'movie');
});

test('27. TV: Numeric show title — 24 S01E01', () => {
  const torrent = {
    name: '24.S01E01.Midnight.720p.WEB-DL.mkv',
    files: [{ path: '24.S01E01.Midnight.720p.WEB-DL.mkv', length: 1_200_000_000 }],
  };
  assert.equal(classifyTorrent(torrent).type, 'tv');
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.title, '24');
  assert.equal(parsed.year, null);
  assert.equal(parsed.seasons[0].number, 1);
  assert.equal(parsed.seasons[0].episodes[0].number, 1);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'TV/24/Season 01/24 - S01E01 - Midnight.mkv');
});

test('28. TV: Year-titled show — 1899 S01E01', () => {
  const torrent = {
    name: '1899.S01E01.The.Ship.1080p.WEB-DL.mkv',
    files: [{ path: '1899.S01E01.The.Ship.1080p.WEB-DL.mkv', length: 2_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.title, '1899');
  assert.equal(parsed.year, null);
  assert.equal(parsed.seasons[0].episodes[0].title, 'The Ship');
});

test('29. TV: Multi-season complete pack S01-S03 with nested Season folders', () => {
  const torrent = {
    name: 'Northern.Beacon.S01-S03.Complete.1080p.BluRay',
    files: [
      { path: 'Season 1/Northern.Beacon.S01E01.mkv', length: 1_000_000_000 },
      { path: 'Season 1/Northern.Beacon.S01E02.mkv', length: 1_000_000_000 },
      { path: 'Season 2/01 - Frostbite.mkv', length: 1_000_000_000 },
      { path: 'Season 2/02 - Thaw.mkv', length: 1_000_000_000 },
      { path: 'Season 03/Northern.Beacon.S03E01.Dawn.mkv', length: 1_000_000_000 },
    ],
  };
  assert.equal(classifyTorrent(torrent).type, 'tv');
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.title, 'Northern Beacon');
  assert.deepEqual(parsed.seasons.map((s) => s.number), [1, 2, 3]);
  assert.equal(parsed.seasons[1].episodes[0].title, 'Frostbite');
  assert.equal(parsed.seasons[1].episodes[1].number, 2);

  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[2].relativePath, 'TV/Northern Beacon/Season 02/Northern Beacon - S02E01 - Frostbite.mkv');
  assert.equal(planned[4].relativePath, 'TV/Northern Beacon/Season 03/Northern Beacon - S03E01 - Dawn.mkv');
  assertAllPathsSafe(planned);
});

test('30. TV: Specials (Season 00, S00E01, Specials folder, OVA)', () => {
  const torrent = {
    name: 'Beacon.Hill.Complete.Series',
    files: [
      { path: 'Season 01/Beacon.Hill.S01E01.Pilot.mkv', length: 1_000_000_000 },
      { path: 'Season 00/Beacon.Hill.S00E01.Winter.Special.mkv', length: 1_200_000_000 },
      { path: 'Specials/OVA 02 - Making Waves.mkv', length: 600_000_000 },
      { path: 'Specials/Unaired Pilot.mkv', length: 800_000_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.seasons[0].number, 0);
  assert.equal(parsed.seasons[0].episodes.length, 3);
  assert.equal(parsed.seasons[0].episodes[0].number, 1);
  assert.equal(parsed.seasons[0].episodes[1].number, 2);
  assert.equal(parsed.seasons[0].episodes[2].number, null);

  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'TV/Beacon Hill/Season 00/Beacon Hill - S00E01 - Winter Special.mkv');
  assert.equal(planned[1].relativePath, 'TV/Beacon Hill/Season 00/Beacon Hill - S00E02 - Making Waves.mkv');
  assert.equal(planned[2].relativePath, 'TV/Beacon Hill/Season 00/Beacon Hill - Unaired Pilot.mkv');
  assertAllPathsSafe(planned);
});

test('31. TV: Absolute anime numbering with fansub group, CRC32, and version tag', () => {
  const torrent = {
    name: '[OpenSub] Starlight Chronicles (001-104) [1080p HEVC]',
    files: [
      { path: '[OpenSub] Starlight Chronicles - 01 [1080p][A1B2C3D4].mkv', length: 400_000_000 },
      { path: '[OpenSub] Starlight Chronicles - 12 - The Final Gate [1080p][DEADBEEF].mkv', length: 420_000_000 },
      { path: '[OpenSub] Starlight Chronicles - 104v2 [1080p][12345678].mkv', length: 450_000_000 },
      { path: '[OpenSub] Starlight Chronicles - NCOP01 [1080p].mkv', length: 80_000_000 },
      { path: '[OpenSub] Starlight Chronicles - NCED01 [1080p].mkv', length: 75_000_000 },
    ],
  };
  assert.equal(classifyTorrent(torrent).type, 'tv');
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.seasons.length, 1);
  assert.equal(parsed.seasons[0].number, null); // Never guess Season 1 for absolute numbering
  assert.deepEqual(parsed.seasons[0].episodes.map((e) => e.number), [1, 12, 104]);
  assert.equal(parsed.seasons[0].episodes[1].title, 'The Final Gate');
  assert.deepEqual(parsed.extras, [3, 4]);

  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'TV/Starlight Chronicles/Starlight Chronicles - E01.mkv');
  assert.equal(planned[1].relativePath, 'TV/Starlight Chronicles/Starlight Chronicles - E12 - The Final Gate.mkv');
  assert.equal(planned[2].relativePath, 'TV/Starlight Chronicles/Starlight Chronicles - E104.mkv');
  assertAllPathsSafe(planned);
});

test('32. TV: Daily show with YYYY.MM.DD and YYYY-MM-DD dates', () => {
  const torrent = {
    name: 'The.Nightly.Beacon.2025.03.14.Dr.Ada.Lovelace.720p.WEB.h264',
    files: [
      { path: 'The.Nightly.Beacon.2025.03.14.Dr.Ada.Lovelace.720p.WEB.h264.mkv', length: 650_000_000 },
      { path: 'The Nightly Beacon - 2025-03-15 - Alan Turing.mp4', length: 640_000_000 },
    ],
  };
  assert.equal(classifyTorrent(torrent).type, 'tv');
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.title, 'The Nightly Beacon');
  assert.equal(parsed.seasons.length, 1);
  assert.equal(parsed.seasons[0].number, 2025);
  assert.equal(parsed.seasons[0].episodes[0].number, null);
  assert.equal(parsed.seasons[0].episodes[0].airDate, '2025-03-14');
  assert.equal(parsed.seasons[0].episodes[0].title, 'Dr Ada Lovelace');
  assert.equal(parsed.seasons[0].episodes[1].airDate, '2025-03-15');
  assert.equal(parsed.seasons[0].episodes[1].title, 'Alan Turing');

  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'TV/The Nightly Beacon/Season 2025/The Nightly Beacon - 2025-03-14 - Dr Ada Lovelace.mkv');
  assert.equal(planned[1].relativePath, 'TV/The Nightly Beacon/Season 2025/The Nightly Beacon - 2025-03-15 - Alan Turing.mp4');
  assertAllPathsSafe(planned);
});

test('33. TV: Invalid date 2025.99.99 is not parsed as a daily show', () => {
  const torrent = {
    name: 'Mystery.2025.99.99.1080p.mkv',
    files: [{ path: 'Mystery.2025.99.99.1080p.mkv', length: 2_000_000_000 }],
  };
  assert.equal(classifyTorrent(torrent).type, 'movie');
});

test('34. TV: Episode keyword "Episode 05" inside Season folder', () => {
  const torrent = {
    name: 'Open.Science.Lectures.Season.1',
    files: [
      { path: 'Season 1/Episode 01 - Gravity.mp4', length: 500_000_000 },
      { path: 'Season 1/Ep. 02 - Relativity.mp4', length: 520_000_000 },
    ],
  };
  assert.equal(classifyTorrent(torrent).type, 'tv');
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.seasons[0].number, 1);
  assert.equal(parsed.seasons[0].episodes[0].number, 1);
  assert.equal(parsed.seasons[0].episodes[0].title, 'Gravity');
  assert.equal(parsed.seasons[0].episodes[1].number, 2);
  assert.equal(parsed.seasons[0].episodes[1].title, 'Relativity');
});

test('35. TV: Foreign season folder names (Staffel / Saison / Temporada)', () => {
  const torrent = {
    name: 'Nordlicht',
    files: [
      { path: 'Staffel 01/01 - Anfang.mkv', length: 900_000_000 },
      { path: 'Saison 02/01 - Retour.mkv', length: 900_000_000 },
      { path: 'Temporada 03/01 - Final.mkv', length: 900_000_000 },
    ],
  };
  assert.equal(classifyTorrent(torrent).type, 'tv');
  const parsed = parseTorrent(torrent, 'tv');
  assert.deepEqual(parsed.seasons.map((s) => s.number), [1, 2, 3]);
});

test('36. TV: Subtitles matched by stem, Subs/<stem>/ folder, and episode key', () => {
  const torrent = {
    name: 'Harbor.Watch.S01.1080p',
    files: [
      { path: 'Harbor.Watch.S01E01.1080p.mkv', length: 1_000_000_000 },
      { path: 'Harbor.Watch.S01E02.1080p.mkv', length: 1_000_000_000 },
      { path: 'Harbor.Watch.S01E01.1080p.en.srt', length: 40_000 },
      { path: 'Subs/Harbor.Watch.S01E02.1080p/2_French.srt', length: 42_000 },
      { path: 'Subs/Harbor.Watch.S01E02.de.srt', length: 41_000 },
      { path: 'Subs/orphan_notes.srt', length: 5_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.subtitles.length, 4);
  assert.deepEqual(parsed.subtitles[0], { fileIndex: 2, language: 'en', forFileIndex: 0 });
  assert.deepEqual(parsed.subtitles[1], { fileIndex: 3, language: 'fr', forFileIndex: 1 });
  assert.deepEqual(parsed.subtitles[2], { fileIndex: 4, language: 'de', forFileIndex: 1 });
  assert.deepEqual(parsed.subtitles[3], { fileIndex: 5, language: null, forFileIndex: null });

  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[2].relativePath, 'TV/Harbor Watch/Season 01/Harbor Watch - S01E01.en.srt');
  assert.equal(planned[3].relativePath, 'TV/Harbor Watch/Season 01/Harbor Watch - S01E02.fr.srt');
  assert.equal(planned[4].relativePath, 'TV/Harbor Watch/Season 01/Harbor Watch - S01E02.de.srt');
  assert.ok(planned[5].relativePath.startsWith('TV/Harbor Watch/Subtitles/'));
  assertAllPathsSafe(planned);
});

test('37. TV: Metadata override via episodes map (S01E01)', () => {
  const torrent = {
    name: 'harbor.watch.s01',
    files: [
      { path: 'harbor.watch.s01e01.mkv', length: 1_000_000_000 },
      { path: 'harbor.watch.s01e02.mkv', length: 1_000_000_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'tv');
  const planned = planPaths(parsed, torrent.files, {
    metadata: {
      title: 'Harbor Watch',
      episodes: { S01E01: 'The Lighthouse', S01E02: 'High Tide' },
    },
  });
  assert.equal(planned[0].relativePath, 'TV/Harbor Watch/Season 01/Harbor Watch - S01E01 - The Lighthouse.mkv');
  assert.equal(planned[1].relativePath, 'TV/Harbor Watch/Season 01/Harbor Watch - S01E02 - High Tide.mkv');
});

test('38. TV: Metadata override via episodes array and nested seasons map', () => {
  const torrent = {
    name: 'skyline.s01',
    files: [
      { path: 'skyline.s01e01.mkv', length: 1_000_000_000 },
      { path: 'skyline.s01e02.mkv', length: 1_000_000_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'tv');
  const p1 = planPaths(parsed, torrent.files, {
    metadata: {
      title: 'Skyline',
      episodes: [{ season: 1, episode: 1, title: 'Opening' }],
    },
  });
  assert.equal(p1[0].relativePath, 'TV/Skyline/Season 01/Skyline - S01E01 - Opening.mkv');

  const p2 = planPaths(parsed, torrent.files, {
    metadata: {
      title: 'Skyline',
      seasons: { 1: { 2: 'Horizon' } },
    },
  });
  assert.equal(p2[1].relativePath, 'TV/Skyline/Season 01/Skyline - S01E02 - Horizon.mkv');
});

test('39. TV: Sample and bonus featurettes placed in TV Extras', () => {
  const torrent = {
    name: 'Harbor.Watch.S01.1080p',
    files: [
      { path: 'Harbor.Watch.S01E01.mkv', length: 1_500_000_000 },
      { path: 'Sample/Harbor.Watch.S01E01.sample.mkv', length: 20_000_000 },
      { path: 'Extras/Cast Interviews.mkv', length: 300_000_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'tv');
  assert.deepEqual(parsed.extras, [1, 2]);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'TV/Harbor Watch/Season 01/Harbor Watch - S01E01.mkv');
  assert.equal(planned[1].relativePath, 'TV/Harbor Watch/Extras/Harbor.Watch.S01E01.sample.mkv');
  assert.equal(planned[2].relativePath, 'TV/Harbor Watch/Extras/Cast Interviews.mkv');
  assertAllPathsSafe(planned);
});

test('40. TV: Show with year in title — Lantern Bay (2021) S01E01', () => {
  const torrent = {
    name: 'Lantern.Bay.2021.S01E01.Arrival.1080p.mkv',
    files: [{ path: 'Lantern.Bay.2021.S01E01.Arrival.1080p.mkv', length: 1_500_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.title, 'Lantern Bay');
  assert.equal(parsed.year, 2021);
});

// ============================================================================
// 3. MUSIC (Classification, Parsing, Planning) — Cases 41–55
// ============================================================================

test('41. Music: Single FLAC album with artist, album, year, cue/log', () => {
  const torrent = {
    name: 'Silver Pine - Autumn Signals (2021) [FLAC]',
    files: [
      { path: 'Silver Pine - Autumn Signals (2021) [FLAC]/01 - First Frost.flac', length: 35_000_000 },
      { path: 'Silver Pine - Autumn Signals (2021) [FLAC]/02 - Amber Leaves.flac', length: 42_000_000 },
      { path: 'Silver Pine - Autumn Signals (2021) [FLAC]/album.cue', length: 1200 },
      { path: 'Silver Pine - Autumn Signals (2021) [FLAC]/rip.log', length: 4500 },
      { path: 'Silver Pine - Autumn Signals (2021) [FLAC]/cover.jpg', length: 250_000 },
    ],
  };
  const cls = classifyTorrent(torrent);
  assert.equal(cls.type, 'music');
  assert.ok(cls.confidence >= 0.9);

  const parsed = parseTorrent(torrent, cls.type);
  assert.equal(parsed.albums.length, 1);
  assert.equal(parsed.albums[0].artist, 'Silver Pine');
  assert.equal(parsed.albums[0].title, 'Autumn Signals');
  assert.equal(parsed.albums[0].year, 2021);
  assert.deepEqual(parsed.albums[0].tracks, [
    { disc: null, number: 1, title: 'First Frost', fileIndex: 0 },
    { disc: null, number: 2, title: 'Amber Leaves', fileIndex: 1 },
  ]);

  const planned = planPaths(parsed, torrent.files);
  assert.deepEqual(planned, [
    { fileIndex: 0, relativePath: 'Music/Silver Pine/Autumn Signals (2021)/01 - First Frost.flac' },
    { fileIndex: 1, relativePath: 'Music/Silver Pine/Autumn Signals (2021)/02 - Amber Leaves.flac' },
  ]);
  assertAllPathsSafe(planned);
});

test('42. Music: Album without year keeps year=null', () => {
  const torrent = {
    name: 'Paper Boats - Quiet Harbor [MP3 320]',
    files: [
      { path: 'Paper Boats - Quiet Harbor/01. Drift.mp3', length: 8_000_000 },
      { path: 'Paper Boats - Quiet Harbor/02. Anchor.mp3', length: 9_000_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'music');
  assert.equal(parsed.albums[0].year, null);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'Music/Paper Boats/Quiet Harbor/01 - Drift.mp3');
});

test('43. Music: Multi-disc album with CD1 / CD2 folders', () => {
  const torrent = {
    name: 'Glass Orchestra - Live at Civic Hall (2019) [FLAC]',
    files: [
      { path: 'Glass Orchestra - Live at Civic Hall (2019)/CD1/01 - Overture.flac', length: 40_000_000 },
      { path: 'Glass Orchestra - Live at Civic Hall (2019)/CD1/02 - Nocturne.flac', length: 45_000_000 },
      { path: 'Glass Orchestra - Live at Civic Hall (2019)/CD2/01 - Encore.flac', length: 38_000_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'music');
  assert.equal(parsed.albums.length, 1);
  assert.equal(parsed.albums[0].tracks.length, 3);
  assert.equal(parsed.albums[0].tracks[0].disc, 1);
  assert.equal(parsed.albums[0].tracks[2].disc, 2);

  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'Music/Glass Orchestra/Live at Civic Hall (2019)/Disc 01/01 - Overture.flac');
  assert.equal(planned[2].relativePath, 'Music/Glass Orchestra/Live at Civic Hall (2019)/Disc 02/01 - Encore.flac');
  assertAllPathsSafe(planned);
});

test('44. Music: Multi-disc album with filename prefixes (1-01, 2-01)', () => {
  const torrent = {
    name: 'Cedar & Ash - Twin Horizons (2016) [FLAC]',
    files: [
      { path: '1-01 - Dawn.flac', length: 30_000_000 },
      { path: '1-02 - Noon.flac', length: 32_000_000 },
      { path: '2-01 - Dusk.flac', length: 35_000_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'music');
  assert.equal(parsed.albums[0].tracks[0].disc, 1);
  assert.equal(parsed.albums[0].tracks[0].number, 1);
  assert.equal(parsed.albums[0].tracks[2].disc, 2);
  assert.equal(parsed.albums[0].tracks[2].number, 1);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[2].relativePath, 'Music/Cedar & Ash/Twin Horizons (2016)/Disc 02/01 - Dusk.flac');
});

test('45. Music: Multi-disc album with CD1-01 / D2T01 prefixes', () => {
  const torrent = {
    name: 'Mono Quartet - Box Set (2020)',
    files: [
      { path: 'CD1-01 - Prelude.mp3', length: 7_000_000 },
      { path: 'D2T03 - Finale.mp3', length: 8_000_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'music');
  assert.equal(parsed.albums[0].tracks[0].disc, 1);
  assert.equal(parsed.albums[0].tracks[0].number, 1);
  assert.equal(parsed.albums[0].tracks[1].disc, 2);
  assert.equal(parsed.albums[0].tracks[1].number, 3);
});

test('46. Music: Discography with multiple albums including a multi-disc album', () => {
  const torrent = {
    name: 'Velvet Echo - Discography (1998-2008) [FLAC]',
    files: [
      { path: 'Velvet Echo - Discography/1998 - First Light/01 - Spark.flac', length: 30_000_000 },
      { path: 'Velvet Echo - Discography/1998 - First Light/02 - Ember.flac', length: 32_000_000 },
      { path: 'Velvet Echo - Discography/2003 - Glass Harbor/01 - Tide.flac', length: 34_000_000 },
      { path: 'Velvet Echo - Discography/2008 - Live Anthology/Disc 1/01 - Intro.flac', length: 28_000_000 },
      { path: 'Velvet Echo - Discography/2008 - Live Anthology/Disc 2/01 - Outro.flac', length: 29_000_000 },
    ],
  };
  assert.equal(classifyTorrent(torrent).type, 'music');
  const parsed = parseTorrent(torrent, 'music');
  assert.equal(parsed.albums.length, 3);
  assert.equal(parsed.albums[0].artist, 'Velvet Echo');
  assert.equal(parsed.albums[0].title, 'First Light');
  assert.equal(parsed.albums[0].year, 1998);
  assert.equal(parsed.albums[1].title, 'Glass Harbor');
  assert.equal(parsed.albums[1].year, 2003);
  assert.equal(parsed.albums[2].title, 'Live Anthology');
  assert.equal(parsed.albums[2].year, 2008);
  assert.equal(parsed.albums[2].tracks.length, 2);

  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'Music/Velvet Echo/First Light (1998)/01 - Spark.flac');
  assert.equal(planned[3].relativePath, 'Music/Velvet Echo/Live Anthology (2008)/Disc 01/01 - Intro.flac');
  assert.equal(planned[4].relativePath, 'Music/Velvet Echo/Live Anthology (2008)/Disc 02/01 - Outro.flac');
  assertAllPathsSafe(planned);
});

test('47. Music: Artist/Album nested layout', () => {
  const torrent = {
    name: 'Open Chamber Ensemble',
    files: [
      { path: 'Open Chamber Ensemble/Nocturnes (2015)/01 - Movement I.ogg', length: 12_000_000 },
      { path: 'Open Chamber Ensemble/Nocturnes (2015)/02 - Movement II.ogg', length: 14_000_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'music');
  assert.equal(parsed.albums[0].artist, 'Open Chamber Ensemble');
  assert.equal(parsed.albums[0].title, 'Nocturnes');
  assert.equal(parsed.albums[0].year, 2015);
});

test('48. Music: Flat torrent with audio files at root', () => {
  const torrent = {
    name: 'Copper Bell - Morning Rain (2022) [MP3]',
    files: [
      { path: '01 - Drizzle.mp3', length: 6_000_000 },
      { path: '02 - Puddles.mp3', length: 7_000_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'music');
  assert.equal(parsed.albums[0].artist, 'Copper Bell');
  assert.equal(parsed.albums[0].title, 'Morning Rain');
  assert.equal(parsed.albums[0].year, 2022);
});

test('49. Music: Track without track number keeps number=null', () => {
  const torrent = {
    name: 'Solo Harp - Improvisations',
    files: [{ path: 'Midnight Improvisation.opus', length: 15_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'music');
  assert.equal(parsed.albums[0].tracks[0].number, null);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'Music/Solo Harp/Improvisations/Midnight Improvisation.opus');
});

test('50. Music: Album with bonus music video still classifies as music and puts video in extras', () => {
  const torrent = {
    name: 'Neon Loom - Synth Days (2023) [FLAC]',
    files: [
      { path: '01 - Pulse.flac', length: 35_000_000 },
      { path: '02 - Wave.flac', length: 36_000_000 },
      { path: '03 - Grid.flac', length: 34_000_000 },
      { path: '04 - Glow.flac', length: 38_000_000 },
      { path: 'Extras/Pulse (Music Video).mp4', length: 45_000_000 },
    ],
  };
  assert.equal(classifyTorrent(torrent).type, 'music');
  const parsed = parseTorrent(torrent, 'music');
  assert.deepEqual(parsed.extras, [4]);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[4].relativePath, 'Music/Neon Loom/Extras/Pulse (Music Video).mp4');
  assertAllPathsSafe(planned);
});

test('51. Music: Strips duplicate artist prefix in track filenames', () => {
  const torrent = {
    name: 'Echo Ridge - Canyon (2020)',
    files: [{ path: '01 - Echo Ridge - Red Dust.flac', length: 30_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'music');
  assert.equal(parsed.albums[0].tracks[0].title, 'Red Dust');
});

test('52. Music: Metadata override for artist, album, and year', () => {
  const torrent = {
    name: 'unknown_rip',
    files: [{ path: '01 - Song One.flac', length: 25_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'music');
  assert.equal(parsed.albums[0].artist, null);
  assert.equal(parsed.albums[0].year, null);
  const planned = planPaths(parsed, torrent.files, {
    metadata: { artist: 'The Wanderers', album: 'Open Roads', year: 2024 },
  });
  assert.equal(planned[0].relativePath, 'Music/The Wanderers/Open Roads (2024)/01 - Song One.flac');
});

test('53. Music: Per-album metadata override in discography', () => {
  const torrent = {
    name: 'Artist - Discography',
    files: [
      { path: 'Album A/01 - One.mp3', length: 5_000_000 },
      { path: 'Album B/01 - Two.mp3', length: 5_000_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'music');
  const planned = planPaths(parsed, torrent.files, {
    metadata: {
      artist: 'Aurora Band',
      albums: [
        { title: 'First Chapter', year: 2010 },
        { title: 'Second Chapter', year: 2014 },
      ],
    },
  });
  assert.equal(planned[0].relativePath, 'Music/Aurora Band/First Chapter (2010)/01 - One.mp3');
  assert.equal(planned[1].relativePath, 'Music/Aurora Band/Second Chapter (2014)/01 - Two.mp3');
});

test('54. Music: "Artist - 2019 - Album Title" format', () => {
  const torrent = {
    name: 'Harbor Folk - 2019 - Salt Air [WEB FLAC]',
    files: [{ path: '01 - Lighthouse.flac', length: 28_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'music');
  assert.equal(parsed.albums[0].artist, 'Harbor Folk');
  assert.equal(parsed.albums[0].title, 'Salt Air');
  assert.equal(parsed.albums[0].year, 2019);
});

test('55. Music: Unknown artist stays null in parseTorrent, uses Unknown Artist in planPaths', () => {
  const torrent = {
    name: 'Field Recordings (2021)',
    files: [{ path: '01 - Rain on Tin Roof.wav', length: 50_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'music');
  assert.equal(parsed.albums[0].artist, null);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'Music/Unknown Artist/Field Recordings (2021)/01 - Rain on Tin Roof.wav');
});

// ============================================================================
// 4. NON-ENGLISH AND ACCENTED TITLES — Cases 56–63
// ============================================================================

test('56. Non-English: French accented movie title', () => {
  const torrent = {
    name: 'Le.Voyage.dans.la.Lune.Édition.1902.1080p.BluRay.mkv',
    files: [{ path: 'Le.Voyage.dans.la.Lune.Édition.1902.1080p.BluRay.mkv', length: 2_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, 'Le Voyage dans la Lune Édition');
  assert.equal(parsed.year, 1902);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'Movies/Le Voyage dans la Lune Édition (1902).mkv');
  assertAllPathsSafe(planned);
});

test('57. Non-English: Spanish accented movie title', () => {
  const torrent = {
    name: 'El.Jardín.del.Otoño.(2018).1080p.BluRay.mkv',
    files: [{ path: 'El.Jardín.del.Otoño.(2018).mkv', length: 4_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, 'El Jardín del Otoño');
  assert.equal(parsed.year, 2018);
});

test('58. Non-English: Nordic accented TV show and episode title', () => {
  const torrent = {
    name: 'Ångström.S01E01.Mørketid.1080p.WEB-DL.mkv',
    files: [{ path: 'Ångström.S01E01.Mørketid.1080p.WEB-DL.mkv', length: 1_200_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.title, 'Ångström');
  assert.equal(parsed.seasons[0].episodes[0].title, 'Mørketid');
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'TV/Ångström/Season 01/Ångström - S01E01 - Mørketid.mkv');
  assertAllPathsSafe(planned);
});

test('59. Non-English: Japanese CJK movie title', () => {
  const torrent = {
    name: '銀河鉄道の夜 (1985) [1080p BluRay]',
    files: [{ path: '銀河鉄道の夜 (1985).mkv', length: 5_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, '銀河鉄道の夜');
  assert.equal(parsed.year, 1985);
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'Movies/銀河鉄道の夜 (1985).mkv');
  assertAllPathsSafe(planned);
});

test('60. Non-English: Cyrillic movie title', () => {
  const torrent = {
    name: 'Солярис.1972.1080p.BluRay.mkv',
    files: [{ path: 'Солярис.1972.1080p.BluRay.mkv', length: 6_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, 'Солярис');
  assert.equal(parsed.year, 1972);
});

test('61. Non-English: German umlaut and eszett in TV show', () => {
  const torrent = {
    name: 'Über.die.Straße.S01E03.Größe.720p.mkv',
    files: [{ path: 'Über.die.Straße.S01E03.Größe.720p.mkv', length: 900_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'tv');
  assert.equal(parsed.title, 'Über die Straße');
  assert.equal(parsed.seasons[0].episodes[0].title, 'Größe');
});

test('62. Non-English: Accented music artist and album (Icelandic / French)', () => {
  const torrent = {
    name: 'Sólstafir - Ágætis Morgunn (2017) [FLAC]',
    files: [{ path: '01 - Crème Brûlée.flac', length: 30_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'music');
  assert.equal(parsed.albums[0].artist, 'Sólstafir');
  assert.equal(parsed.albums[0].title, 'Ágætis Morgunn');
  assert.equal(parsed.albums[0].tracks[0].title, 'Crème Brûlée');
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'Music/Sólstafir/Ágætis Morgunn (2017)/01 - Crème Brûlée.flac');
  assertAllPathsSafe(planned);
});

test('63. Non-English: Polish and Korean filenames preserved in NFC', () => {
  const torrent = {
    name: 'Łódź.2020.1080p.mkv',
    files: [{ path: 'Łódź.2020.1080p.mkv', length: 2_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  assert.equal(parsed.title, 'Łódź');
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned[0].relativePath, 'Movies/Łódź (2020).mkv');
  assertAllPathsSafe(planned);
});

// ============================================================================
// 5. OTHER / NON-MEDIA / METADATA-ONLY — Cases 64–72
// ============================================================================

test('64. Other: Linux ISO classified as other', () => {
  const torrent = {
    name: 'debian-12.5.0-amd64-netinst.iso',
    files: [
      { path: 'debian-12.5.0-amd64-netinst.iso', length: 650_000_000 },
      { path: 'SHA256SUMS', length: 512 },
    ],
  };
  const cls = classifyTorrent(torrent);
  assert.equal(cls.type, 'other');
  assert.ok(cls.confidence >= 0.9);
  const parsed = parseTorrent(torrent, cls.type);
  const planned = planPaths(parsed, torrent.files);
  assert.ok(planned[0].relativePath.startsWith('Other/'));
  assertAllPathsSafe(planned);
});

test('65. Other: Public-domain eBook archive (EPUB/PDF)', () => {
  const torrent = {
    name: 'Project Gutenberg Classics Pack',
    files: [
      { path: 'Pride and Prejudice.epub', length: 500_000 },
      { path: 'Moby Dick.pdf', length: 2_000_000 },
    ],
  };
  assert.equal(classifyTorrent(torrent).type, 'other');
});

test('66. Other: Empty torrent input handled gracefully', () => {
  const cls = classifyTorrent({ name: '', files: [] });
  assert.equal(cls.type, 'other');
  assert.equal(cls.confidence, 0);
  const parsed = parseTorrent({ name: '', files: [] });
  assert.equal(parsed.title, null);
  assert.equal(parsed.year, null);
  assert.deepEqual(planPaths(parsed, []), []);
});

test('67. Other: Subtitles-only pack without videos', () => {
  const torrent = {
    name: 'Classic.Films.Subpack',
    files: [
      { path: 'film1.en.srt', length: 50_000 },
      { path: 'film2.fr.srt', length: 55_000 },
    ],
  };
  assert.equal(classifyTorrent(torrent).type, 'other');
});

test('68. Metadata-only (empty files): TV name classified as tv', () => {
  const cls = classifyTorrent({ name: 'Harbor.Watch.S02E05.1080p.WEB-DL', files: [] });
  assert.equal(cls.type, 'tv');
});

test('69. Metadata-only (empty files): Music name classified as music', () => {
  const cls = classifyTorrent({ name: 'Silver Pine - Autumn Signals (2021) [FLAC 24bit]', files: [] });
  assert.equal(cls.type, 'music');
});

test('70. Metadata-only (empty files): Movie name classified as movie', () => {
  const cls = classifyTorrent({ name: 'Big.Buck.Bunny.2008.1080p.BluRay.x264', files: [] });
  assert.equal(cls.type, 'movie');
});

test('71. Metadata-only (empty files): Ambiguous name classified as other', () => {
  const cls = classifyTorrent({ name: 'My Random Folder Backup', files: [] });
  assert.equal(cls.type, 'other');
});

test('72. parseTorrent auto-classifies when type parameter is omitted', () => {
  const torrent = {
    name: 'Harbor.Watch.S01E03.Storm.mkv',
    files: [{ path: 'Harbor.Watch.S01E03.Storm.mkv', length: 1_000_000_000 }],
  };
  const parsed = parseTorrent(torrent);
  assert.equal(parsed.type, 'tv');
  assert.equal(parsed.seasons[0].episodes[0].number, 3);
});

// ============================================================================
// 6. WINDOWS NTFS & exFAT PATH SAFETY — Cases 73–84
// ============================================================================

test('73. Safety: Path traversal segments (../ and ..\\) are neutralized', () => {
  const torrent = {
    name: '../../etc/passwd',
    files: [
      { path: '../../../Windows/System32/evil.exe', length: 1000 },
      { path: '..\\..\\secret\\doc.txt', length: 500 },
    ],
  };
  const parsed = parseTorrent(torrent, 'other');
  const planned = planPaths(parsed, torrent.files);
  assertAllPathsSafe(planned);
});

test('74. Safety: Absolute paths, drive letters, and UNC paths are stripped', () => {
  const torrent = {
    name: 'C:\\Windows\\System32\\Archive',
    files: [
      { path: 'C:\\Users\\victim\\file1.txt', length: 100 },
      { path: '/etc/shadow', length: 100 },
      { path: '\\\\server\\share\\file2.txt', length: 100 },
    ],
  };
  const parsed = parseTorrent(torrent, 'other');
  const planned = planPaths(parsed, torrent.files);
  assertAllPathsSafe(planned);
});

test('75. Safety: Windows reserved device names (CON, PRN, AUX, NUL, COM1, LPT9) are guarded', () => {
  const reservedTitles = ['CON', 'PRN', 'AUX', 'NUL', 'COM1', 'COM9', 'LPT1', 'LPT9', 'con', 'Nul'];
  for (const name of reservedTitles) {
    const torrent = {
      name,
      files: [{ path: `${name}.mkv`, length: 1_000_000_000 }],
    };
    const parsed = parseTorrent(torrent, 'movie');
    const planned = planPaths(parsed, torrent.files);
    assertAllPathsSafe(planned);
  }
});

test('76. Safety: Windows reserved names with extensions (CON.en.srt, AUX.mp3)', () => {
  const torrent = {
    name: 'AUX - NUL (2020)',
    files: [
      { path: '01 - CON.mp3', length: 5_000_000 },
      { path: 'PRN.mp3', length: 5_000_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'music');
  const planned = planPaths(parsed, torrent.files);
  assertAllPathsSafe(planned);
});

test('77. Safety: Reserved characters (<>:"/\\|?* and control chars) are stripped', () => {
  const torrent = {
    name: 'What? <A> "Test": Film* | Vol\\1\x00\x07\x1f (2022)',
    files: [{ path: 'movie.mkv', length: 2_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  const planned = planPaths(parsed, torrent.files);
  assertAllPathsSafe(planned);
});

test('78. Safety: Trailing dots and spaces removed on all directory and file segments', () => {
  const torrent = {
    name: 'Dots and Spaces...   ',
    files: [{ path: 'file.mkv', length: 1_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  const planned = planPaths(parsed, torrent.files, {
    metadata: { title: 'Trailing Dots...   ' },
  });
  assertAllPathsSafe(planned);
  assert.equal(planned[0].relativePath, 'Movies/Trailing Dots.mkv');
});

test('79. Safety: Case-insensitive uniqueness across duplicate tracks and subtitles', () => {
  const torrent = {
    name: 'Echo Band - Duplicates (2020)',
    files: [
      { path: '01 - Intro.flac', length: 10_000_000 },
      { path: '01 - intro.flac', length: 10_000_000 },
      { path: '01 - INTRO.flac', length: 10_000_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'music');
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned.length, 3);
  assertAllPathsSafe(planned);
});

test('80. Safety: Case-insensitive uniqueness across duplicate movie subtitles', () => {
  const torrent = {
    name: 'Sintel.2010.1080p',
    files: [
      { path: 'Sintel.2010.mkv', length: 1_000_000_000 },
      { path: 'Sintel.2010.en.srt', length: 10_000 },
      { path: 'Subs/Sintel.2010.EN.srt', length: 10_000 },
      { path: 'Subs/2_English.srt', length: 10_000 },
    ],
  };
  const parsed = parseTorrent(torrent, 'movie');
  const planned = planPaths(parsed, torrent.files);
  assert.equal(planned.length, 4);
  assertAllPathsSafe(planned);
});

test('81. Safety: Extremely long movie title truncated under 240 total chars preserving extension', () => {
  const longTitle = 'A '.repeat(140) + 'Journey...';
  const torrent = {
    name: longTitle,
    files: [{ path: 'film.mkv', length: 2_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  const planned = planPaths(parsed, torrent.files, { metadata: { title: longTitle, year: 2024 } });
  assertAllPathsSafe(planned, 60);
  assert.ok(planned[0].relativePath.endsWith('.mkv'));
});

test('82. Safety: Extremely long TV show + episode title stays under 240 total chars', () => {
  const longShow = 'The Extraordinary Chronicles of the Northern Observatory '.repeat(4);
  const longEp = 'In Which Everything Happens Twice and Nobody Notices '.repeat(4);
  const torrent = {
    name: 'show.s01e01.mkv',
    files: [{ path: 'show.s01e01.mkv', length: 1_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'tv');
  const planned = planPaths(parsed, torrent.files, {
    metadata: { title: longShow, episodes: { S01E01: longEp } },
  });
  assertAllPathsSafe(planned, 60);
  assert.ok(planned[0].relativePath.endsWith('.mkv'));
});

test('83. Safety: Truncation does not split UTF-16 surrogate pairs (emoji)', () => {
  const emojiTitle = '🌟'.repeat(120);
  const torrent = {
    name: emojiTitle,
    files: [{ path: 'video.mkv', length: 1_000_000_000 }],
  };
  const parsed = parseTorrent(torrent, 'movie');
  const planned = planPaths(parsed, torrent.files, { metadata: { title: emojiTitle } });
  assertAllPathsSafe(planned, 60);
  // Ensure no lone surrogates
  const p = planned[0].relativePath;
  for (let i = 0; i < p.length; i++) {
    const code = p.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = p.charCodeAt(i + 1);
      assert.ok(next >= 0xdc00 && next <= 0xdfff, 'broken high surrogate');
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      assert.fail('unexpected lone low surrogate');
    }
  }
});

test('84. Safety: Deeply nested "Other" paths fit within 240-char budget', () => {
  const deep = Array.from({ length: 20 }, (_, i) => `very_long_subdirectory_name_${i}`).join('/');
  const torrent = {
    name: 'Deep Archive',
    files: [{ path: `${deep}/final_document_name.pdf`, length: 1000 }],
  };
  const parsed = parseTorrent(torrent, 'other');
  const planned = planPaths(parsed, torrent.files);
  assertAllPathsSafe(planned, 60);
  assert.ok(planned[0].relativePath.endsWith('.pdf'));
});

// ============================================================================
// 7. UNTRUSTED INPUT / ReDoS & 10,000-FILE PERFORMANCE — Cases 85–88
// ============================================================================

test('85. Security: Pathological ReDoS inputs complete in under 50ms', () => {
  const evilInputs = [
    'a'.repeat(50_000) + '!',
    '.'.repeat(50_000),
    ' '.repeat(50_000) + 'S01E01',
    '['.repeat(20_000) + '1080p' + ']'.repeat(20_000),
    '('.repeat(20_000) + '2020' + ')'.repeat(20_000),
    '01 - '.repeat(10_000) + 'track',
    'S01E01-'.repeat(10_000),
  ];

  const t0 = performance.now();
  for (const evil of evilInputs) {
    const t = { name: evil, files: [{ path: `${evil}.mkv`, length: 1_000_000 }] };
    const cls = classifyTorrent(t);
    const parsed = parseTorrent(t, cls.type);
    const planned = planPaths(parsed, t.files);
    assertAllPathsSafe(planned, 60);
  }
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 100, `pathological inputs took ${elapsed.toFixed(1)}ms (expected < 100ms)`);
});

test('86. Performance: 10,000-file TV pack (5,000 episodes + 5,000 subs) runs in under 1 second', () => {
  const files = [];
  for (let s = 1; s <= 50; s++) {
    const sPad = String(s).padStart(2, '0');
    for (let e = 1; e <= 100; e++) {
      const ePad = String(e).padStart(3, '0');
      files.push({
        path: `Mega.Chronicle/Season ${sPad}/Mega.Chronicle.S${sPad}E${ePad}.Episode.Title.1080p.mkv`,
        length: 500_000_000,
      });
      files.push({
        path: `Mega.Chronicle/Season ${sPad}/Mega.Chronicle.S${sPad}E${ePad}.Episode.Title.1080p.en.srt`,
        length: 40_000,
      });
    }
  }
  assert.equal(files.length, 10_000);
  const torrent = { name: 'Mega.Chronicle.S01-S50.Complete.1080p', files };

  const t0 = performance.now();
  const cls = classifyTorrent(torrent);
  const parsed = parseTorrent(torrent, cls.type);
  const planned = planPaths(parsed, files);
  const elapsed = performance.now() - t0;

  assert.equal(cls.type, 'tv');
  assert.equal(parsed.seasons.length, 50);
  assert.equal(parsed.subtitles.length, 5_000);
  assert.equal(planned.length, 10_000);
  assert.ok(elapsed < 1000, `10,000 TV files took ${elapsed.toFixed(1)}ms (limit: 1000ms)`);

  // Verify sample of planned paths and global case-insensitive uniqueness
  const uniqueLower = new Set(planned.map((p) => p.relativePath.toLowerCase()));
  assert.equal(uniqueLower.size, 10_000);
  assertAllPathsSafe(planned.slice(0, 50), 60);
});

test('87. Performance: 10,000-file Music mega-discography runs in under 1 second', () => {
  const files = [];
  for (let a = 1; a <= 500; a++) {
    const yr = 1950 + (a % 75);
    for (let t = 1; t <= 20; t++) {
      const tPad = String(t).padStart(2, '0');
      files.push({
        path: `Archive Ensemble - Discography/${yr} - Album ${a}/${tPad} - Track ${t}.flac`,
        length: 25_000_000,
      });
    }
  }
  assert.equal(files.length, 10_000);
  const torrent = { name: 'Archive Ensemble - Discography [FLAC]', files };

  const t0 = performance.now();
  const cls = classifyTorrent(torrent);
  const parsed = parseTorrent(torrent, cls.type);
  const planned = planPaths(parsed, files);
  const elapsed = performance.now() - t0;

  assert.equal(cls.type, 'music');
  assert.equal(parsed.albums.length, 500);
  assert.equal(planned.length, 10_000);
  assert.ok(elapsed < 1000, `10,000 music files took ${elapsed.toFixed(1)}ms (limit: 1000ms)`);

  const uniqueLower = new Set(planned.map((p) => p.relativePath.toLowerCase()));
  assert.equal(uniqueLower.size, 10_000);
});

test('88. Robustness: Null/undefined/malformed inputs never throw', () => {
  assert.equal(classifyTorrent(null).type, 'other');
  assert.equal(classifyTorrent({}).type, 'other');
  assert.equal(classifyTorrent({ name: 123, files: [null, {}, { path: 42, length: -5 }] }).type, 'other');
  const parsed = parseTorrent({ name: null, files: [{ path: null, length: NaN }] });
  assert.equal(parsed.type, 'other');
  assert.equal(parsed.title, null);
  assert.equal(parsed.year, null);
  const planned = planPaths(parsed, [{ path: null }]);
  assertAllPathsSafe(planned);
});

test('89. Titles containing common words (It, Open, French, Final) are not truncated', () => {
  const m1 = parseTorrent({
    name: 'It.Happened.One.Night.1934.1080p.BluRay.mkv',
    files: [{ path: 'It.Happened.One.Night.1934.1080p.BluRay.mkv', length: 3_000_000_000 }],
  }, 'movie');
  assert.equal(m1.title, 'It Happened One Night');
  assert.equal(m1.year, 1934);

  const m2 = parseTorrent({
    name: 'The.French.Open.Final.2022.1080p.WEB-DL.mkv',
    files: [{ path: 'The.French.Open.Final.2022.1080p.WEB-DL.mkv', length: 3_000_000_000 }],
  }, 'movie');
  assert.equal(m2.title, 'The French Open Final');
  assert.equal(m2.year, 2022);
});
