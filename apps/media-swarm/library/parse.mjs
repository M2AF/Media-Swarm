// Torrent parser: extracts structured movie, TV, music, extras, and subtitle metadata.
// Unknown values are strictly null — never guessed.
// Linear-time O(N) indexing (O(N log N) sorting) for 10,000+ file torrents.

import {
  VIDEO_EXTENSIONS,
  AUDIO_EXTENSIONS,
  SUBTITLE_EXTENSIONS,
  SUBTITLE_DIR_NAMES,
} from './constants.mjs';
import { splitSafeRawPath, getExtension, getStem } from './path-safety.mjs';
import {
  parseTitleAndYear,
  parseShowTitleFromTorrentName,
  parseEpisodeFromFile,
  isExtraOrSamplePath,
  parseSubtitleInfo,
  parseDiscFromDir,
  parseAudioTrack,
  parseAlbumHeader,
  stripBracketedTechBlocks,
} from './tokenize.mjs';
import { classifyTorrent } from './classify.mjs';

const RE_DISCOGRAPHY_WORDS = /\b(?:complete\s+)?(?:discography|studio\s+albums|albums?\s+collection|collection|anthology)\b/i;

/**
 * Strip discography noise from a root folder/torrent name to recover the artist name.
 */
function extractArtistFromDiscographyRoot(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let s = stripBracketedTechBlocks(raw);
  // Strip year ranges like "(1995-2020)" or "(1995 - 2020)"
  s = s.replace(/\(\s*\d{4}\s*[-–—]\s*\d{4}\s*\)/g, ' ');
  s = s.replace(/\[\s*\d{4}\s*[-–—]\s*\d{4}\s*\]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();

  // If "Artist - Discography ..." split on " - "
  const parts = s.split(/\s+[-–—]\s+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2 && RE_DISCOGRAPHY_WORDS.test(parts.slice(1).join(' '))) {
    return parts[0] || null;
  }
  // If "Artist Discography"
  const stripped = s.replace(RE_DISCOGRAPHY_WORDS, '').replace(/[\s\-–—]+$/g, '').trim();
  if (stripped && stripped !== s) {
    return stripped;
  }
  // Otherwise try parseAlbumHeader
  const hdr = parseAlbumHeader(raw);
  return hdr.artist || hdr.title || null;
}

/**
 * Build a canonical episode key for fast O(1) subtitle-to-video matching.
 */
function makeEpisodeKey(ep) {
  if (!ep) return null;
  if (ep.airDate) return `d:${ep.airDate}`;
  if (ep.season !== null && ep.number !== null) return `s${ep.season}e${ep.number}`;
  if (ep.number !== null) return `a${ep.number}`;
  return null;
}

/**
 * Match subtitle files to video files in O(N) time using hash maps.
 */
function matchSubtitles(subtitleEntries, mainVideos, videoMetaByIndex) {
  // Build O(1) lookup maps over mainVideos
  const byDirAndStem = new Map(); // "dirLower|stemLower" -> fileIndex
  const byStem = new Map();       // "stemLower" -> fileIndex
  const byDirAndEpKey = new Map();// "dirLower|epKey" -> fileIndex
  const byEpKey = new Map();      // "epKey" -> fileIndex

  for (let i = 0; i < mainVideos.length; i++) {
    const v = mainVideos[i];
    const dirLower = v.dirKey.toLowerCase();
    const stemLower = v.stem.toLowerCase();
    const dirStemKey = `${dirLower}|${stemLower}`;
    if (!byDirAndStem.has(dirStemKey)) byDirAndStem.set(dirStemKey, v.fileIndex);
    if (!byStem.has(stemLower)) byStem.set(stemLower, v.fileIndex);

    const epMeta = videoMetaByIndex ? videoMetaByIndex.get(v.fileIndex) : null;
    const epKey = makeEpisodeKey(epMeta);
    if (epKey) {
      const dirEpKey = `${dirLower}|${epKey}`;
      if (!byDirAndEpKey.has(dirEpKey)) byDirAndEpKey.set(dirEpKey, v.fileIndex);
      if (!byEpKey.has(epKey)) byEpKey.set(epKey, v.fileIndex);
    }
  }

  const singleVideoIndex = mainVideos.length === 1 ? mainVideos[0].fileIndex : null;
  const results = [];

  for (let i = 0; i < subtitleEntries.length; i++) {
    const sub = subtitleEntries[i];
    const { language, matchStem } = parseSubtitleInfo(sub.stem);
    let forFileIndex = null;

    // 1. Exact stem match in same directory
    if (matchStem) {
      const dirLower = sub.dirKey.toLowerCase();
      if (byDirAndStem.has(`${dirLower}|${matchStem}`)) {
        forFileIndex = byDirAndStem.get(`${dirLower}|${matchStem}`);
      } else if (byStem.has(matchStem)) {
        // 2. Exact stem match across directories (e.g. Subs/Movie.2020.en.srt)
        forFileIndex = byStem.get(matchStem);
      }
    }

    // 3. Parent directory name matches video stem (e.g. Subs/Show.S01E01/2_English.srt)
    if (forFileIndex === null && sub.parentDirs.length > 0) {
      const lastDirLower = sub.parentDirs[sub.parentDirs.length - 1].toLowerCase();
      if (!SUBTITLE_DIR_NAMES.has(lastDirLower) && byStem.has(lastDirLower)) {
        forFileIndex = byStem.get(lastDirLower);
      }
    }

    // 4. Episode key match for TV subtitles (check stem, then parent dir)
    if (forFileIndex === null && videoMetaByIndex) {
      const subEp = parseEpisodeFromFile(sub.stem, sub.parentDirs) ||
        (sub.parentDirs.length > 0 ? parseEpisodeFromFile(sub.parentDirs[sub.parentDirs.length - 1], sub.parentDirs.slice(0, -1)) : null);
      const epKey = makeEpisodeKey(subEp);
      if (epKey) {
        const dirLower = sub.dirKey.toLowerCase();
        if (byDirAndEpKey.has(`${dirLower}|${epKey}`)) {
          forFileIndex = byDirAndEpKey.get(`${dirLower}|${epKey}`);
        } else if (byEpKey.has(epKey)) {
          forFileIndex = byEpKey.get(epKey);
        }
      }
    }

    // 5. Single main video file in torrent (common for movies or single-episode torrents)
    if (forFileIndex === null && singleVideoIndex !== null) {
      forFileIndex = singleVideoIndex;
    }

    results.push({
      fileIndex: sub.fileIndex,
      language,
      forFileIndex,
    });
  }

  return results;
}

/**
 * Parse a torrent into structured movie / TV / music metadata.
 * @param {{ name?: string, files?: Array<{ path?: string, length?: number }> }} torrent
 * @param {'movie' | 'tv' | 'music' | 'other'} [explicitType]
 */
export function parseTorrent(torrent, explicitType) {
  const name = typeof torrent?.name === 'string' ? torrent.name : '';
  const files = Array.isArray(torrent?.files) ? torrent.files : [];
  const type = explicitType || classifyTorrent({ name, files }).type;

  // Pre-scan files once in O(N)
  const videoEntries = [];
  const audioEntries = [];
  const subtitleEntries = [];
  let maxVideoBytes = 0;

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const rawPath = typeof f?.path === 'string' ? f.path : '';
    const len = typeof f?.length === 'number' && Number.isFinite(f.length) && f.length > 0 ? f.length : 0;
    const ext = getExtension(rawPath);
    const segs = splitSafeRawPath(rawPath);
    const stem = getStem(rawPath);
    const parentDirs = segs.length > 1 ? segs.slice(0, -1) : [];
    const dirKey = parentDirs.join('/');

    if (VIDEO_EXTENSIONS.has(ext)) {
      if (len > maxVideoBytes) maxVideoBytes = len;
      videoEntries.push({ fileIndex: i, rawPath, len, segs, stem, parentDirs, dirKey, ext });
    } else if (AUDIO_EXTENSIONS.has(ext)) {
      audioEntries.push({ fileIndex: i, rawPath, len, segs, stem, parentDirs, dirKey, ext });
    } else if (SUBTITLE_EXTENSIONS.has(ext)) {
      subtitleEntries.push({ fileIndex: i, rawPath, len, segs, stem, parentDirs, dirKey, ext });
    }
  }

  if (type === 'movie') {
    return parseMovie(name, videoEntries, subtitleEntries, maxVideoBytes);
  }
  if (type === 'tv') {
    return parseTv(name, videoEntries, subtitleEntries, maxVideoBytes);
  }
  if (type === 'music') {
    return parseMusic(name, audioEntries, videoEntries);
  }

  // 'other'
  const parsed = parseTitleAndYear(name);
  return {
    type: 'other',
    title: parsed.title,
    year: parsed.year,
    seasons: [],
    albums: [],
    extras: [],
    subtitles: [],
  };
}

function parseMovie(name, videoEntries, subtitleEntries, maxVideoBytes) {
  const mainVideos = [];
  const extras = [];

  for (let i = 0; i < videoEntries.length; i++) {
    const v = videoEntries[i];
    const extraCheck = isExtraOrSamplePath(v.segs, v.stem, v.len, maxVideoBytes, videoEntries.length);
    if (extraCheck.isExtra) {
      extras.push(v.fileIndex);
    } else {
      mainVideos.push(v);
    }
  }

  // If every video got flagged as extra (e.g. a torrent containing only a single video), keep the largest as main
  if (mainVideos.length === 0 && videoEntries.length > 0) {
    let bestIdx = 0;
    for (let i = 1; i < videoEntries.length; i++) {
      if (videoEntries[i].len > videoEntries[bestIdx].len) bestIdx = i;
    }
    const best = videoEntries[bestIdx];
    mainVideos.push(best);
    const exPos = extras.indexOf(best.fileIndex);
    if (exPos >= 0) extras.splice(exPos, 1);
  }

  let { title, year } = parseTitleAndYear(name);

  // Fallback to largest main video filename if name lacked title or year
  if ((!title || year === null) && mainVideos.length > 0) {
    let largest = mainVideos[0];
    for (let i = 1; i < mainVideos.length; i++) {
      if (mainVideos[i].len > largest.len) largest = mainVideos[i];
    }
    const fromFile = parseTitleAndYear(largest.stem);
    if (!title && fromFile.title) title = fromFile.title;
    if (year === null && fromFile.year !== null) year = fromFile.year;
  }

  const subtitles = matchSubtitles(subtitleEntries, mainVideos, null);

  return {
    type: 'movie',
    title,
    year,
    seasons: [],
    albums: [],
    extras,
    subtitles,
  };
}

function parseTv(name, videoEntries, subtitleEntries, maxVideoBytes) {
  const mainVideos = [];
  const extras = [];
  const videoMetaByIndex = new Map();
  const seasonMap = new Map(); // number | null -> Episode[]

  // Track show title candidates from files if torrent name doesn't yield one
  const fileShowTitleCounts = new Map();
  let fileShowYear = null;

  for (let i = 0; i < videoEntries.length; i++) {
    const v = videoEntries[i];
    const extraCheck = isExtraOrSamplePath(v.segs, v.stem, v.len, maxVideoBytes, videoEntries.length);
    if (extraCheck.isExtra) {
      extras.push(v.fileIndex);
      continue;
    }

    const ep = parseEpisodeFromFile(v.stem, v.parentDirs);
    if (!ep) {
      // Unrecognized video inside a TV torrent (likely a bonus/extra featurette)
      extras.push(v.fileIndex);
      continue;
    }

    mainVideos.push(v);
    videoMetaByIndex.set(v.fileIndex, ep);

    if (ep.showTitle) {
      const k = ep.showTitle;
      fileShowTitleCounts.set(k, (fileShowTitleCounts.get(k) || 0) + 1);
    }
    if (fileShowYear === null && ep.showYear !== null) {
      fileShowYear = ep.showYear;
    }

    const sKey = ep.season; // integer (0..N) or null
    let list = seasonMap.get(sKey);
    if (!list) {
      list = [];
      seasonMap.set(sKey, list);
    }
    const epObj = {
      number: ep.number,
      endNumber: ep.endNumber,
      title: ep.title,
      fileIndex: v.fileIndex,
    };
    if (ep.airDate) {
      epObj.airDate = ep.airDate;
    }
    list.push(epObj);
  }

  // Determine show title & year
  const fromName = parseShowTitleFromTorrentName(name);
  let title = fromName.title;
  let year = fromName.year;

  if (!title && fileShowTitleCounts.size > 0) {
    let bestTitle = null;
    let bestCount = 0;
    for (const [t, c] of fileShowTitleCounts.entries()) {
      if (c > bestCount) {
        bestTitle = t;
        bestCount = c;
      }
    }
    title = bestTitle;
  }
  if (year === null && fileShowYear !== null) {
    year = fileShowYear;
  }

  // Sort seasons (0, 1, 2, ..., null last) and episodes within each season
  const seasonKeys = Array.from(seasonMap.keys()).sort((a, b) => {
    if (a === null && b === null) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return a - b;
  });

  const seasons = seasonKeys.map((sNum) => {
    const eps = seasonMap.get(sNum);
    eps.sort((a, b) => {
      if (a.number !== null && b.number !== null && a.number !== b.number) {
        return a.number - b.number;
      }
      if (a.number !== null && b.number === null) return -1;
      if (a.number === null && b.number !== null) return 1;
      if (a.airDate && b.airDate && a.airDate !== b.airDate) {
        return a.airDate < b.airDate ? -1 : 1;
      }
      return a.fileIndex - b.fileIndex;
    });
    return { number: sNum, episodes: eps };
  });

  const subtitles = matchSubtitles(subtitleEntries, mainVideos, videoMetaByIndex);

  return {
    type: 'tv',
    title,
    year,
    seasons,
    albums: [],
    extras,
    subtitles,
  };
}

function parseMusic(name, audioEntries, videoEntries) {
  // Any video files inside a music torrent (e.g. bonus music videos) are extras
  const extras = videoEntries.map((v) => v.fileIndex);

  // Group audio files by their logical album folder (stripping trailing CD1 / Disc 1 folder)
  const albumGroups = new Map(); // albumDirKey -> { albumDirName, parentDirName, files: [{entry, folderDisc}] }

  for (let i = 0; i < audioEntries.length; i++) {
    const entry = audioEntries[i];
    const dirs = entry.parentDirs.slice();
    let folderDisc = null;

    if (dirs.length > 0) {
      const maybeDisc = parseDiscFromDir(dirs[dirs.length - 1]);
      if (maybeDisc !== null) {
        folderDisc = maybeDisc;
        dirs.pop();
      }
    }

    const albumDirKey = dirs.join('/').toLowerCase();
    let group = albumGroups.get(albumDirKey);
    if (!group) {
      group = {
        albumDirName: dirs.length > 0 ? dirs[dirs.length - 1] : '',
        parentDirName: dirs.length > 1 ? dirs[dirs.length - 2] : '',
        rootDirName: dirs.length > 0 ? dirs[0] : '',
        files: [],
      };
      albumGroups.set(albumDirKey, group);
    }
    group.files.push({ entry, folderDisc });
  }

  const isDiscography = albumGroups.size > 1;
  const rootArtist = isDiscography
    ? extractArtistFromDiscographyRoot(name)
    : parseAlbumHeader(name).artist;
  const rootHeader = parseAlbumHeader(name);

  const albums = [];
  for (const group of albumGroups.values()) {
    let artist = null;
    let albumTitle = null;
    let albumYear = null;

    if (group.albumDirName) {
      const hdr = parseAlbumHeader(group.albumDirName);
      artist = hdr.artist;
      albumTitle = hdr.title;
      albumYear = hdr.year;

      // If album folder had no artist (e.g. "Artist/Album (2020)" or "Artist - Discography/1998 - Album")
      if (!artist) {
        if (group.parentDirName) {
          artist = extractArtistFromDiscographyRoot(group.parentDirName) || group.parentDirName;
        } else if (rootArtist) {
          artist = rootArtist;
        }
      }
      if (!isDiscography && albumYear === null && rootHeader.year !== null) {
        albumYear = rootHeader.year;
      }
    } else {
      // Flat audio files at root -> use torrent name
      artist = rootHeader.artist;
      albumTitle = rootHeader.title;
      albumYear = rootHeader.year;
    }

    const tracks = group.files.map(({ entry, folderDisc }) => {
      const t = parseAudioTrack(entry.stem, folderDisc, artist);
      return {
        disc: t.disc,
        number: t.number,
        title: t.title,
        fileIndex: entry.fileIndex,
      };
    });

    tracks.sort((a, b) => {
      const da = a.disc ?? 0;
      const db = b.disc ?? 0;
      if (da !== db) return da - db;
      if (a.number !== null && b.number !== null && a.number !== b.number) {
        return a.number - b.number;
      }
      if (a.number !== null && b.number === null) return -1;
      if (a.number === null && b.number !== null) return 1;
      return a.fileIndex - b.fileIndex;
    });

    albums.push({
      artist,
      title: albumTitle,
      year: albumYear,
      tracks,
    });
  }

  // Sort albums in a discography by year (if known) then title
  if (albums.length > 1) {
    albums.sort((a, b) => {
      if (a.year !== null && b.year !== null && a.year !== b.year) return a.year - b.year;
      if (a.year !== null && b.year === null) return -1;
      if (a.year === null && b.year !== null) return 1;
      const ta = (a.title || '').toLowerCase();
      const tb = (b.title || '').toLowerCase();
      return ta < tb ? -1 : ta > tb ? 1 : 0;
    });
  }

  let topTitle = null;
  let topYear = null;
  if (albums.length === 1) {
    topTitle = albums[0].title;
    topYear = albums[0].year;
  } else if (albums.length > 1) {
    topTitle = rootHeader.title || rootArtist || null;
    topYear = rootHeader.year;
  } else {
    topTitle = rootHeader.title;
    topYear = rootHeader.year;
  }

  return {
    type: 'music',
    title: topTitle,
    year: topYear,
    seasons: [],
    albums,
    extras,
    subtitles: [],
  };
}
