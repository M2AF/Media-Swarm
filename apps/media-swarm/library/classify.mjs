// Torrent classifier: movie | tv | music | other.
// Plain Node ESM, zero dependencies, linear-time over file lists.

import {
  VIDEO_EXTENSIONS,
  AUDIO_EXTENSIONS,
  SUBTITLE_EXTENSIONS,
  MUSIC_AUX_EXTENSIONS,
  NON_MEDIA_EXTENSIONS,
  MUSIC_RELEASE_TAGS,
} from './constants.mjs';
import { splitSafeRawPath, getExtension, getStem } from './path-safety.mjs';
import {
  hasTvPattern,
  parseSeasonFromDir,
  isExtraOrSamplePath,
} from './tokenize.mjs';

const RE_MOVIE_PART = /(?:^|[\s._\-[(\/])(?:cd|disc|disk|part|pt)[\s._-]*([1-4])(?=$|[\s._\-\])])/i;
const RE_ABS_ANIME = /\s-\s(\d{2,4})(?:v\d)?(?=$|[\s._\-[(\/])/;
const RE_FANSUB_PREFIX = /^\[[^\]]{1,32}\]\s*/;
const RE_RELEASE_YEAR = /(?:^|[\s._\-(])((?:19|20)\d{2})(?=$|[\s._\-)])/;
const RE_VIDEO_TECH = /(?:^|[\s._\-[(\/])(480p|576p|720p|1080p|2160p|4k|uhd|bluray|blu-ray|bdrip|brrip|webrip|web-dl|webdl|hdtv|dvdrip|remux|x264|x265|h264|h265|hevc|av1|xvid)(?=$|[\s._\-\])])/i;

function clamp01(n) {
  if (n < 0) return 0;
  if (n > 1) return 1;
  return Math.round(n * 100) / 100;
}

/**
 * Classify a torrent from its name and file list.
 * @param {{ name?: string, files?: Array<{ path?: string, length?: number }> }} torrent
 * @returns {{ type: 'movie' | 'tv' | 'music' | 'other', confidence: number, reasons: string[] }}
 */
export function classifyTorrent(torrent) {
  const name = typeof torrent?.name === 'string' ? torrent.name : '';
  const files = Array.isArray(torrent?.files) ? torrent.files : [];
  const reasons = [];

  // Single linear pass over files to collect media stats
  let videoCount = 0;
  let videoBytes = 0;
  let maxVideoBytes = 0;
  let audioCount = 0;
  let audioBytes = 0;
  let subtitleCount = 0;
  let musicAuxCount = 0;
  let nonMediaCount = 0;
  let nonMediaBytes = 0;
  let totalBytes = 0;

  const videoEntries = [];

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const rawPath = typeof f?.path === 'string' ? f.path : '';
    const len = typeof f?.length === 'number' && Number.isFinite(f.length) && f.length > 0 ? f.length : 0;
    totalBytes += len;

    const ext = getExtension(rawPath);
    if (VIDEO_EXTENSIONS.has(ext)) {
      videoCount++;
      videoBytes += len;
      if (len > maxVideoBytes) maxVideoBytes = len;
      videoEntries.push({ rawPath, len });
    } else if (AUDIO_EXTENSIONS.has(ext)) {
      audioCount++;
      audioBytes += len;
    } else if (SUBTITLE_EXTENSIONS.has(ext)) {
      subtitleCount++;
    } else if (MUSIC_AUX_EXTENSIONS.has(ext)) {
      musicAuxCount++;
    } else if (NON_MEDIA_EXTENSIONS.has(ext)) {
      nonMediaCount++;
      nonMediaBytes += len;
    }
  }

  // Filter out samples/extras from videoEntries to inspect main videos
  let mainVideoCount = 0;
  let mainVideoBytes = 0;
  let tvFileHits = 0;
  let animeFileHits = 0;
  let seasonDirHits = 0;
  let multiPartHits = 0;

  for (let i = 0; i < videoEntries.length; i++) {
    const { rawPath, len } = videoEntries[i];
    const segs = splitSafeRawPath(rawPath);
    const stem = getStem(rawPath);
    const extraCheck = isExtraOrSamplePath(segs, stem, len, maxVideoBytes, videoCount);
    if (extraCheck.isExtra) continue;

    mainVideoCount++;
    mainVideoBytes += len;

    if (hasTvPattern(stem)) {
      tvFileHits++;
    } else {
      // Check parent dirs for season folders
      let dirIsSeason = false;
      for (let d = 0; d < segs.length - 1; d++) {
        if (parseSeasonFromDir(segs[d]) !== null) {
          dirIsSeason = true;
          break;
        }
      }
      if (dirIsSeason) {
        seasonDirHits++;
      } else if (RE_ABS_ANIME.test(stem) || (RE_FANSUB_PREFIX.test(stem) && /\d{2,3}/.test(stem))) {
        animeFileHits++;
      }
    }

    if (RE_MOVIE_PART.test(stem)) {
      multiPartHits++;
    }
  }

  // Name-level signals
  const nameTvPattern = hasTvPattern(name);
  const nameTokens = name.toLowerCase().split(/[\s._\-[\]()/,+]+/).filter(Boolean);
  let nameMusicTagHits = 0;
  for (let i = 0; i < nameTokens.length; i++) {
    if (MUSIC_RELEASE_TAGS.has(nameTokens[i])) nameMusicTagHits++;
  }
  const nameHasVideoTech = RE_VIDEO_TECH.test(name);
  const nameHasYear = RE_RELEASE_YEAR.test(name);
  const nameHasAnimePattern = RE_ABS_ANIME.test(name) || RE_FANSUB_PREFIX.test(name);

  // Case 1: Metadata-only (no files list provided)
  if (files.length === 0) {
    if (!name.trim()) {
      return { type: 'other', confidence: 0, reasons: ['empty torrent name and file list'] };
    }
    if (nameTvPattern) {
      reasons.push(`torrent name matches TV pattern (${nameTvPattern})`);
      return { type: 'tv', confidence: 0.85, reasons };
    }
    if (nameMusicTagHits > 0 && !nameHasVideoTech) {
      reasons.push('torrent name contains music release tags');
      return { type: 'music', confidence: clamp01(0.7 + Math.min(0.2, nameMusicTagHits * 0.1)), reasons };
    }
    if (nameHasAnimePattern && nameHasVideoTech) {
      reasons.push('torrent name matches anime/fansub release pattern');
      return { type: 'tv', confidence: 0.72, reasons };
    }
    if (nameHasVideoTech && nameHasYear) {
      reasons.push('torrent name has movie year and video release tags');
      return { type: 'movie', confidence: 0.8, reasons };
    }
    if (nameHasVideoTech) {
      reasons.push('torrent name has video release tags');
      return { type: 'movie', confidence: 0.65, reasons };
    }
    return { type: 'other', confidence: 0.5, reasons: ['no files and no definitive media markers in name'] };
  }

  // Case 2: No video and no audio files -> 'other'
  if (videoCount === 0 && audioCount === 0) {
    if (nonMediaCount > 0) {
      reasons.push(`contains ${nonMediaCount} non-media file(s) and no video/audio`);
      return { type: 'other', confidence: 0.95, reasons };
    }
    if (subtitleCount > 0) {
      reasons.push('contains only subtitle files without video');
      return { type: 'other', confidence: 0.75, reasons };
    }
    reasons.push('no video or audio files found');
    return { type: 'other', confidence: 0.9, reasons };
  }

  // Case 3: Dominant non-media payload (e.g., software/game ISO with a tiny intro video/audio)
  if (
    nonMediaCount > 0 &&
    totalBytes > 0 &&
    nonMediaBytes > (videoBytes + audioBytes) * 4 &&
    mainVideoCount === 0 &&
    audioCount <= 2
  ) {
    reasons.push('non-media files account for the vast majority of torrent size');
    return { type: 'other', confidence: 0.85, reasons };
  }

  // Case 4: Music — audio files present and either no main videos, or audio overwhelmingly dominates
  const audioDominates =
    audioCount > 0 && (
      videoCount === 0 ||
      mainVideoCount === 0 ||
      (audioCount >= 3 && audioCount >= mainVideoCount * 3 && (videoBytes === 0 || audioBytes >= videoBytes * 0.5)) ||
      (nameMusicTagHits >= 1 && !nameTvPattern && audioCount > mainVideoCount * 2)
    );

  if (audioDominates) {
    let conf = 0.85;
    reasons.push(`contains ${audioCount} audio file(s)`);
    if (videoCount === 0) {
      conf += 0.08;
      reasons.push('no video files present');
    }
    if (musicAuxCount > 0) {
      conf += 0.04;
      reasons.push('includes music metadata/cue/log files');
    }
    if (nameMusicTagHits > 0) {
      conf += 0.04;
      reasons.push('torrent name contains music release markers');
    }
    return { type: 'music', confidence: clamp01(conf), reasons };
  }

  // Case 5: Video torrent — distinguish TV vs Movie
  const totalTvSignals = tvFileHits + seasonDirHits + animeFileHits;
  const isMultiPartMovie = mainVideoCount >= 2 && mainVideoCount <= 4 && multiPartHits === mainVideoCount && tvFileHits === 0 && seasonDirHits === 0 && !nameTvPattern;

  if (tvFileHits > 0 || seasonDirHits > 0 || (nameTvPattern && !isMultiPartMovie)) {
    let conf = 0.78;
    if (tvFileHits > 0) {
      conf += 0.14;
      reasons.push(`${tvFileHits} video file(s) match TV episode patterns`);
    }
    if (seasonDirHits > 0) {
      conf += 0.08;
      reasons.push(`${seasonDirHits} video file(s) inside season directories`);
    }
    if (nameTvPattern) {
      conf += 0.08;
      reasons.push(`torrent name matches TV pattern (${nameTvPattern})`);
    }
    if (mainVideoCount >= 2) {
      conf += 0.04;
      reasons.push(`multi-episode pack (${mainVideoCount} main video files)`);
    }
    return { type: 'tv', confidence: clamp01(conf), reasons };
  }

  if (animeFileHits > 0 && (animeFileHits >= 2 || (mainVideoCount === 1 && RE_ABS_ANIME.test(getStem(videoEntries[0].rawPath))))) {
    let conf = 0.82;
    reasons.push(`${animeFileHits} video file(s) match absolute/anime episode numbering`);
    if (nameHasAnimePattern) {
      conf += 0.08;
      reasons.push('torrent name matches anime release naming');
    }
    return { type: 'tv', confidence: clamp01(conf), reasons };
  }

  // If many main video files (>= 3) with no TV tags and not multi-part movie, check if it's a TV pack
  if (mainVideoCount >= 3 && !isMultiPartMovie) {
    // Check if they look like numbered episodes
    if (totalTvSignals > 0) {
      reasons.push(`multiple video files (${mainVideoCount}) with episodic indicators`);
      return { type: 'tv', confidence: 0.75, reasons };
    }
  }

  // Otherwise Movie!
  if (videoCount > 0) {
    let conf = 0.75;
    if (mainVideoCount === 1) {
      conf += 0.12;
      reasons.push('single main video file without TV episode markers');
    } else if (isMultiPartMovie) {
      conf += 0.1;
      reasons.push(`multi-part movie (${mainVideoCount} parts)`);
    } else if (mainVideoCount === 0 && videoCount > 0) {
      conf = 0.6;
      reasons.push('video files present (only sample/extra-like filenames)');
    } else {
      reasons.push(`${mainVideoCount} main video file(s) without TV episode markers`);
    }
    if (nameHasYear) {
      conf += 0.06;
      reasons.push('torrent name includes release year');
    }
    if (nameHasVideoTech) {
      conf += 0.05;
      reasons.push('torrent name includes video release tags');
    }
    if (subtitleCount > 0) {
      conf += 0.02;
      reasons.push(`includes ${subtitleCount} subtitle file(s)`);
    }
    return { type: 'movie', confidence: clamp01(conf), reasons };
  }

  return { type: 'other', confidence: 0.5, reasons: ['could not classify media type'] };
}
