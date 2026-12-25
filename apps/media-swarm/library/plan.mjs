// Library path planner for Media Swarm.
// Produces Windows NTFS & exFAT safe, case-insensitively unique relative paths
// under 240 total chars (for library roots up to 60 chars).

import { VIDEO_EXTENSIONS } from './constants.mjs';
import {
  splitSafeRawPath,
  getExtension,
  getStem,
  sanitizeSegment,
  fitRelativePath,
  ensureUniquePath,
} from './path-safety.mjs';

function pad2(n) {
  return String(n).padStart(2, '0');
}

function padEpisode(n) {
  return n >= 100 ? String(n) : String(n).padStart(2, '0');
}

/**
 * Look up an episode title override from `metadata`.
 * Supports:
 *   - metadata.episodes['S01E01'] / metadata.episodes['1x01'] / metadata.episodes['1:1']
 *   - metadata.episodes = [{ season, episode, title }]
 *   - metadata.seasons[1][1]
 *   - metadata.episodeTitles['S01E01']
 */
function resolveEpisodeTitle(metadata, seasonNum, epNum, parsedTitle, airDate) {
  if (!metadata || typeof metadata !== 'object') return parsedTitle;

  const keys = [];
  if (seasonNum !== null && epNum !== null) {
    keys.push(`S${pad2(seasonNum)}E${padEpisode(epNum)}`);
    keys.push(`s${pad2(seasonNum)}e${padEpisode(epNum)}`);
    keys.push(`${seasonNum}x${padEpisode(epNum)}`);
    keys.push(`${seasonNum}:${epNum}`);
  }
  if (epNum !== null) {
    keys.push(`E${padEpisode(epNum)}`);
    keys.push(String(epNum));
  }
  if (airDate) {
    keys.push(airDate);
  }

  // Check map objects: metadata.episodes (plain object) or metadata.episodeTitles
  const maps = [
    metadata.episodes && !Array.isArray(metadata.episodes) ? metadata.episodes : null,
    metadata.episodeTitles && typeof metadata.episodeTitles === 'object' ? metadata.episodeTitles : null,
  ];
  for (let m = 0; m < maps.length; m++) {
    const obj = maps[m];
    if (!obj) continue;
    for (let k = 0; k < keys.length; k++) {
      if (typeof obj[keys[k]] === 'string' && obj[keys[k]].trim()) {
        return obj[keys[k]].trim();
      }
    }
  }

  // Check array form: metadata.episodes = [{ season, episode, title }]
  if (Array.isArray(metadata.episodes)) {
    for (let i = 0; i < metadata.episodes.length; i++) {
      const item = metadata.episodes[i];
      if (!item || typeof item.title !== 'string') continue;
      if (airDate && item.airDate === airDate) return item.title.trim();
      if ((item.season ?? null) === seasonNum && item.episode === epNum) {
        return item.title.trim();
      }
    }
  }

  // Check nested seasons map: metadata.seasons[seasonNum][epNum]
  if (metadata.seasons && typeof metadata.seasons === 'object' && seasonNum !== null && epNum !== null) {
    const sObj = metadata.seasons[seasonNum] || metadata.seasons[String(seasonNum)];
    if (sObj && typeof sObj === 'object') {
      const val = sObj[epNum] || sObj[String(epNum)];
      if (typeof val === 'string' && val.trim()) return val.trim();
      if (val && typeof val.title === 'string' && val.title.trim()) return val.title.trim();
    }
  }

  return parsedTitle;
}

/**
 * Look up per-album metadata override when planning music.
 */
function resolveAlbumMeta(metadata, albumIndex, parsedAlbum) {
  if (!metadata || typeof metadata !== 'object') return null;
  if (Array.isArray(metadata.albums) && metadata.albums[albumIndex]) {
    return metadata.albums[albumIndex];
  }
  if (Array.isArray(metadata.albums) && parsedAlbum.title) {
    const lower = parsedAlbum.title.toLowerCase();
    for (let i = 0; i < metadata.albums.length; i++) {
      if (metadata.albums[i]?.title?.toLowerCase() === lower) {
        return metadata.albums[i];
      }
    }
  }
  return null;
}

/**
 * Plan safe, unique library relative paths for a parsed torrent.
 * @param {object} parsed - Output of parseTorrent()
 * @param {Array<{ path?: string, length?: number }>} files - Original torrent file list
 * @param {{ metadata?: object }} [options]
 * @returns {Array<{ fileIndex: number, relativePath: string }>}
 */
export function planPaths(parsed, files, options = {}) {
  const fileList = Array.isArray(files) ? files : [];
  const metadata = options?.metadata || null;
  const usedLower = new Set();
  const planned = [];
  const plannedPathByIndex = new Map();

  const addPlanned = (fileIndex, dirSegments, stem, ext) => {
    const fitted = fitRelativePath(dirSegments, stem, ext);
    const unique = ensureUniquePath(fitted, usedLower);
    planned.push({ fileIndex, relativePath: unique });
    plannedPathByIndex.set(fileIndex, unique);
    return unique;
  };

  if (!parsed || typeof parsed !== 'object') return planned;

  const extrasSet = new Set(Array.isArray(parsed.extras) ? parsed.extras : []);

  if (parsed.type === 'movie') {
    const rawTitle = (typeof metadata?.title === 'string' && metadata.title.trim())
      ? metadata.title.trim()
      : (parsed.title || 'Untitled');
    const year = (typeof metadata?.year === 'number' && Number.isFinite(metadata.year))
      ? metadata.year
      : parsed.year;

    const safeTitle = sanitizeSegment(rawTitle, 'Untitled');
    const folderName = year !== null && year !== undefined ? `${safeTitle} (${year})` : safeTitle;

    // Identify main video files (all video files not in extrasSet)
    const mainVideoIndices = [];
    for (let i = 0; i < fileList.length; i++) {
      if (extrasSet.has(i)) continue;
      const ext = getExtension(fileList[i]?.path || '');
      if (VIDEO_EXTENSIONS.has(ext)) {
        mainVideoIndices.push(i);
      }
    }

    for (let k = 0; k < mainVideoIndices.length; k++) {
      const idx = mainVideoIndices[k];
      const ext = getExtension(fileList[idx]?.path || '');
      const baseStem = mainVideoIndices.length > 1
        ? `${folderName} - Part ${k + 1}`
        : folderName;
      addPlanned(idx, ['Movies'], baseStem, ext);
    }

    // Subtitles
    planSubtitles(parsed.subtitles, fileList, plannedPathByIndex, ['Movies', 'Subtitles'], addPlanned);

    // Extras
    for (const idx of extrasSet) {
      if (idx < 0 || idx >= fileList.length) continue;
      const rawPath = fileList[idx]?.path || '';
      const ext = getExtension(rawPath);
      const stem = getStem(rawPath) || `Extra ${idx + 1}`;
      addPlanned(idx, ['Movies', folderName, 'Extras'], stem, ext);
    }

    return planned;
  }

  if (parsed.type === 'tv') {
    const rawShow = (typeof metadata?.title === 'string' && metadata.title.trim())
      ? metadata.title.trim()
      : (parsed.title || 'Untitled');
    const showName = sanitizeSegment(rawShow, 'Untitled');

    const seasons = Array.isArray(parsed.seasons) ? parsed.seasons : [];
    for (let s = 0; s < seasons.length; s++) {
      const season = seasons[s];
      const seasonNum = season.number;
      const episodes = Array.isArray(season.episodes) ? season.episodes : [];

      for (let e = 0; e < episodes.length; e++) {
        const ep = episodes[e];
        const idx = ep.fileIndex;
        if (idx < 0 || idx >= fileList.length) continue;
        const ext = getExtension(fileList[idx]?.path || '');
        const epTitle = resolveEpisodeTitle(metadata, seasonNum, ep.number, ep.title, ep.airDate || null);
        const safeEpTitle = epTitle ? sanitizeSegment(epTitle, '') : '';

        let dirs;
        let stem;

        if (ep.airDate) {
          // Daily show: TV/Show/Season 2024/Show - 2024-03-15 - Name.ext
          const seasonDir = seasonNum !== null ? `Season ${seasonNum}` : null;
          dirs = seasonDir ? ['TV', showName, seasonDir] : ['TV', showName];
          stem = safeEpTitle
            ? `${showName} - ${ep.airDate} - ${safeEpTitle}`
            : `${showName} - ${ep.airDate}`;
        } else if (seasonNum !== null && ep.number !== null) {
          // Standard or multi-episode or numbered special: TV/Show/Season 01/Show - S01E01 - Name.ext
          const seasonDir = `Season ${pad2(seasonNum)}`;
          dirs = ['TV', showName, seasonDir];
          let code = `S${pad2(seasonNum)}E${padEpisode(ep.number)}`;
          if (ep.endNumber !== null && ep.endNumber > ep.number) {
            code += `E${padEpisode(ep.endNumber)}`;
          }
          stem = safeEpTitle
            ? `${showName} - ${code} - ${safeEpTitle}`
            : `${showName} - ${code}`;
        } else if (seasonNum === null && ep.number !== null) {
          // Absolute anime numbering (no season): TV/Show/Show - E042 - Name.ext
          dirs = ['TV', showName];
          let code = `E${padEpisode(ep.number)}`;
          if (ep.endNumber !== null && ep.endNumber > ep.number) {
            code += `E${padEpisode(ep.endNumber)}`;
          }
          stem = safeEpTitle
            ? `${showName} - ${code} - ${safeEpTitle}`
            : `${showName} - ${code}`;
        } else if (seasonNum === 0) {
          // Unnumbered special in Season 00
          dirs = ['TV', showName, 'Season 00'];
          const fallbackStem = safeEpTitle || getStem(fileList[idx]?.path || '') || 'Special';
          stem = `${showName} - ${fallbackStem}`;
        } else {
          // Fallback episode without numbers
          dirs = seasonNum !== null ? ['TV', showName, `Season ${pad2(seasonNum)}`] : ['TV', showName];
          const fallbackStem = safeEpTitle || getStem(fileList[idx]?.path || '') || `Episode ${idx + 1}`;
          stem = `${showName} - ${fallbackStem}`;
        }

        addPlanned(idx, dirs, stem, ext);
      }
    }

    // Subtitles
    planSubtitles(parsed.subtitles, fileList, plannedPathByIndex, ['TV', showName, 'Subtitles'], addPlanned);

    // Extras
    for (const idx of extrasSet) {
      if (idx < 0 || idx >= fileList.length) continue;
      const rawPath = fileList[idx]?.path || '';
      const ext = getExtension(rawPath);
      const stem = getStem(rawPath) || `Extra ${idx + 1}`;
      addPlanned(idx, ['TV', showName, 'Extras'], stem, ext);
    }

    return planned;
  }

  if (parsed.type === 'music') {
    const albums = Array.isArray(parsed.albums) ? parsed.albums : [];
    const singleAlbum = albums.length === 1;

    for (let a = 0; a < albums.length; a++) {
      const album = albums[a];
      const albumOverride = resolveAlbumMeta(metadata, a, album);

      const rawArtist =
        (typeof albumOverride?.artist === 'string' && albumOverride.artist.trim()) ||
        (typeof metadata?.artist === 'string' && metadata.artist.trim()) ||
        album.artist ||
        'Unknown Artist';

      const rawAlbumTitle =
        (typeof albumOverride?.title === 'string' && albumOverride.title.trim()) ||
        (singleAlbum && typeof metadata?.album === 'string' && metadata.album.trim()) ||
        (singleAlbum && typeof metadata?.title === 'string' && metadata.title.trim()) ||
        album.title ||
        'Unknown Album';

      const albumYear =
        (typeof albumOverride?.year === 'number' && Number.isFinite(albumOverride.year)) ? albumOverride.year
          : (singleAlbum && typeof metadata?.year === 'number' && Number.isFinite(metadata.year)) ? metadata.year
            : album.year;

      const artistDir = sanitizeSegment(rawArtist, 'Unknown Artist');
      const albumBase = sanitizeSegment(rawAlbumTitle, 'Unknown Album');
      const albumDir = albumYear !== null && albumYear !== undefined ? `${albumBase} (${albumYear})` : albumBase;

      const tracks = Array.isArray(album.tracks) ? album.tracks : [];
      // Determine whether this album uses disc subfolders
      const hasDiscs = tracks.some((t) => t.disc !== null && t.disc !== undefined);

      for (let t = 0; t < tracks.length; t++) {
        const track = tracks[t];
        const idx = track.fileIndex;
        if (idx < 0 || idx >= fileList.length) continue;
        const ext = getExtension(fileList[idx]?.path || '');
        const rawTrackTitle = track.title || getStem(fileList[idx]?.path || '') || `Track ${t + 1}`;
        const safeTrack = sanitizeSegment(rawTrackTitle, `Track ${t + 1}`);
        const stem = track.number !== null && track.number !== undefined
          ? `${pad2(track.number)} - ${safeTrack}`
          : safeTrack;

        const dirs = hasDiscs && track.disc !== null && track.disc !== undefined
          ? ['Music', artistDir, albumDir, `Disc ${pad2(track.disc)}`]
          : ['Music', artistDir, albumDir];

        addPlanned(idx, dirs, stem, ext);
      }
    }

    // Extras (e.g. bonus music videos)
    if (extrasSet.size > 0) {
      const fallbackArtist = sanitizeSegment(
        (typeof metadata?.artist === 'string' && metadata.artist.trim()) ||
        albums[0]?.artist ||
        'Unknown Artist',
        'Unknown Artist'
      );
      for (const idx of extrasSet) {
        if (idx < 0 || idx >= fileList.length) continue;
        const rawPath = fileList[idx]?.path || '';
        const ext = getExtension(rawPath);
        const stem = getStem(rawPath) || `Extra ${idx + 1}`;
        addPlanned(idx, ['Music', fallbackArtist, 'Extras'], stem, ext);
      }
    }

    return planned;
  }

  // 'other' — preserve relative structure safely under Other/<Title>/...
  const rootName = sanitizeSegment(
    (typeof metadata?.title === 'string' && metadata.title.trim()) || parsed.title || 'Untitled',
    'Untitled'
  );
  for (let i = 0; i < fileList.length; i++) {
    const rawPath = fileList[i]?.path || '';
    const segs = splitSafeRawPath(rawPath);
    const ext = getExtension(rawPath);
    const stem = getStem(rawPath) || `File ${i + 1}`;
    const subDirs = segs.length > 1 ? segs.slice(0, -1) : [];
    // Avoid duplicating rootName if first segment matches it
    const trimmedSub = (subDirs.length > 0 && subDirs[0].toLowerCase() === rootName.toLowerCase())
      ? subDirs.slice(1)
      : subDirs;
    addPlanned(i, ['Other', rootName, ...trimmedSub], stem, ext);
  }

  return planned;
}

function planSubtitles(subtitles, fileList, plannedPathByIndex, fallbackDirs, addPlanned) {
  if (!Array.isArray(subtitles) || subtitles.length === 0) return;

  for (let i = 0; i < subtitles.length; i++) {
    const sub = subtitles[i];
    const idx = sub.fileIndex;
    if (idx < 0 || idx >= fileList.length) continue;
    const ext = getExtension(fileList[idx]?.path || '') || 'srt';

    if (sub.forFileIndex !== null && plannedPathByIndex.has(sub.forFileIndex)) {
      const videoPath = plannedPathByIndex.get(sub.forFileIndex);
      const lastSlash = videoPath.lastIndexOf('/');
      const videoDir = lastSlash >= 0 ? videoPath.slice(0, lastSlash) : '';
      const videoBase = lastSlash >= 0 ? videoPath.slice(lastSlash + 1) : videoPath;
      const videoExt = getExtension(videoBase);
      const videoStem = videoExt ? videoBase.slice(0, videoBase.length - videoExt.length - 1) : videoBase;

      const dirs = videoDir ? videoDir.split('/') : [];
      const subStem = sub.language ? `${videoStem}.${sub.language}` : videoStem;
      addPlanned(idx, dirs, subStem, ext);
    } else {
      const rawStem = getStem(fileList[idx]?.path || '') || `Subtitle ${idx + 1}`;
      const subStem = sub.language && !rawStem.toLowerCase().endsWith(`.${sub.language.toLowerCase()}`)
        ? `${rawStem}.${sub.language}`
        : rawStem;
      addPlanned(idx, fallbackDirs, subStem, ext);
    }
  }
}
