// Linear-time parsing helpers for torrent names, TV episodes, movies, music, and subtitles.
// Designed for untrusted input: no catastrophic-backtracking regexes, bounded scans.

import {
  TECH_TAGS,
  LANGUAGE_MAP,
  SUBTITLE_MODIFIERS,
  MIN_RELEASE_YEAR,
  MAX_RELEASE_YEAR,
  EXTRA_DIR_NAMES,
  SAMPLE_DIR_NAMES,
  EXTRA_FILENAME_KEYWORDS,
  EXTRA_FILENAME_TOKENS,
  SPECIALS_DIR_NAMES,
} from './constants.mjs';

// Cap untrusted name length before parsing to guarantee O(1) worst-case time per file.
const MAX_PARSE_INPUT_LEN = 512;

function clampInput(str) {
  if (typeof str !== 'string') return '';
  return str.length > MAX_PARSE_INPUT_LEN ? str.slice(0, MAX_PARSE_INPUT_LEN) : str;
}

/**
 * Strip leading fansub/release group brackets like "[SubGroup] " or "(Group) "
 * and trailing bracketed metadata like "[1080p][ABCD1234]" when not a year.
 */
export function stripLeadingGroupTag(raw) {
  let s = clampInput(raw).trim();
  // Strip leading [Group] if followed by remaining text
  if (s.startsWith('[')) {
    const close = s.indexOf(']');
    if (close > 0 && close < 40 && close < s.length - 1) {
      const rest = s.slice(close + 1).trim();
      if (rest.length > 0) {
        s = rest;
      }
    }
  }
  return s;
}

/**
 * Strip CRC32 hashes like [A1B2C3D4] or (A1B2C3D4) and tech bracket blocks like [1080p HEVC].
 * Preserves year brackets like (2019) or [2019].
 */
export function stripBracketedTechBlocks(raw) {
  const s = clampInput(raw);
  // Linear scan over brackets/parens
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '[' || ch === '(') {
      const closeCh = ch === '[' ? ']' : ')';
      const close = s.indexOf(closeCh, i + 1);
      if (close > i + 1) {
        const inner = s.slice(i + 1, close).trim();
        // Keep 4-digit release years like (2019) or [2019]
        if (/^(18|19|20)\d{2}$/.test(inner)) {
          const yr = Number(inner);
          if (yr >= MIN_RELEASE_YEAR && yr <= MAX_RELEASE_YEAR) {
            out += ` (${inner}) `;
            i = close + 1;
            continue;
          }
        }
        // Drop CRC32 hex tags [A1B2C3D4]
        if (/^[0-9a-fA-F]{8}$/.test(inner)) {
          out += ' ';
          i = close + 1;
          continue;
        }
        // Drop episode/year ranges like (001-104), [01-24], (1998-2008)
        if (/^\d{1,4}\s*[-–—~]\s*\d{1,4}$/.test(inner)) {
          out += ' ';
          i = close + 1;
          continue;
        }
        // Drop bracket blocks that are purely tech/audio/format tags
        if (isBracketTechBlock(inner)) {
          out += ' ';
          i = close + 1;
          continue;
        }
        // If square bracket at end or containing tech tags like [1080p FLAC], drop it
        if (ch === '[' && containsTechTag(inner)) {
          out += ' ';
          i = close + 1;
          continue;
        }
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function isBracketTechBlock(inner) {
  const tokens = inner.toLowerCase().split(/[\s._\-/,+]+/).filter(Boolean);
  if (tokens.length === 0) return true;
  let techHits = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (
      TECH_TAGS.has(t) ||
      /^\d{3,4}p$/.test(t) ||
      /^\d{3,4}x\d{3,4}$/.test(t) ||
      /^(flac|mp3|aac|opus|alac|wav|320|320kbps|v0|v2|24bit|16bit|web|cd|vinyl|lossless|hi10p?)$/.test(t) ||
      /^[0-9]\.[01]$/.test(t)
    ) {
      techHits++;
    }
  }
  return techHits > 0 && techHits >= Math.ceil(tokens.length * 0.5);
}

function containsTechTag(inner) {
  const tokens = inner.toLowerCase().split(/[\s._\-/,+]+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    if (TECH_TAGS.has(tokens[i]) || /^\d{3,4}p$/.test(tokens[i])) return true;
  }
  return false;
}

/**
 * Convert dots/underscores to spaces when they act as word separators,
 * preserving intentional abbreviations (like "Mr.", "Dr.", "St.", "U.S.A.") only lightly
 * and keeping Unicode letters/accents intact.
 */
export function normalizeSeparators(raw) {
  let s = clampInput(raw);
  // Replace underscores with spaces
  s = s.replace(/_/g, ' ');
  // Replace dots with spaces unless between single digits like "5.1" (handled before tech cut)
  // If string has many dots and few spaces, dots are scene separators.
  const dotCount = (s.match(/\./g) || []).length;
  const spaceCount = (s.match(/ /g) || []).length;
  if (dotCount > 0 && (spaceCount === 0 || dotCount >= spaceCount)) {
    s = s.replace(/\./g, ' ');
  } else if (dotCount > 0) {
    // Still convert dots that are surrounded by word chars when they look like separators
    s = s.replace(/\.+/g, ' ');
  }
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Strip trailing release group suffix like "-SPARKS" or "-GROUP" at the end of a scene name,
 * only when it looks like a scene release group (after tech tags or single token after hyphen).
 */
function stripTrailingReleaseGroup(raw) {
  // Only strip "-GROUP" when preceded by a space/dot/tech-tag and group is alphanumeric <= 16 chars
  const idx = raw.lastIndexOf('-');
  if (idx <= 0) return raw;
  const before = raw.slice(0, idx);
  const after = raw.slice(idx + 1).trim();
  if (!after || after.length > 16 || /\s/.test(after)) return raw;
  // Don't strip if there is a space right before '-' (that's usually "Title - Subtitle")
  if (before.endsWith(' ')) return raw;
  // Only strip if the token immediately before '-' is a tech tag or resolution/codec
  const prevTokens = before.toLowerCase().split(/[\s._]+/).filter(Boolean);
  const lastPrev = prevTokens[prevTokens.length - 1] || '';
  if (TECH_TAGS.has(lastPrev) || /^\d{3,4}p$/.test(lastPrev) || /^(x264|x265|h264|h265|hevc|avc|av1|xvid|aac|ac3|dts|flac|mp3|web|bluray|bdrip|webrip|hdtv)$/.test(lastPrev)) {
    return before;
  }
  return raw;
}

/**
 * Check if a token (lowercased) is a technical/release tag that terminates a title.
 */
export function isTechToken(tokenLower) {
  if (!tokenLower) return false;
  if (TECH_TAGS.has(tokenLower)) return true;
  if (/^\d{3,4}x\d{3,4}$/.test(tokenLower)) return true; // 1920x1080
  if (/^[xh]\.?26[45]$/.test(tokenLower)) return true; // x.264, h.265
  if (/^(ddp?|ac3|aac|dts|eac3)\d?\.?[01]?$/.test(tokenLower)) return true;
  if (/^(5\.1|7\.1|2\.0)$/.test(tokenLower)) return true;
  if (/^(320kbps|256kbps|192kbps|24bit|16bit)$/.test(tokenLower)) return true;
  return false;
}

/**
 * Find the index of the first technical tag token in an array of tokens.
 * Returns -1 if none found.
 */
function findFirstTechTagIndex(tokens) {
  for (let i = 0; i < tokens.length; i++) {
    const clean = tokens[i].replace(/^[\[(]+|[\]),]+$/g, '').toLowerCase();
    // Compound hyphenated tech tags like "WEB-DL", "Blu-Ray", "DTS-HD", "x264-GRP"
    if (isTechToken(clean)) return i;
    const dashIdx = clean.indexOf('-');
    if (dashIdx > 0) {
      const left = clean.slice(0, dashIdx);
      if (isTechToken(left)) return i;
    }
    // "H 264" or "H 265" split across two tokens
    if ((clean === 'h' || clean === 'x') && i + 1 < tokens.length) {
      const next = tokens[i + 1].toLowerCase().replace(/-.*$/, '');
      if (next === '264' || next === '265') return i;
    }
    // "DD 5 1" or "AAC 2 0"
    if (clean === '5' && i + 1 < tokens.length && tokens[i + 1] === '1' && i > 0) {
      const prev = tokens[i - 1].toLowerCase();
      if (prev === 'dd' || prev === 'ddp' || prev === 'ac3' || prev === 'dts' || prev === 'aac') {
        return i - 1;
      }
    }
  }
  return -1;
}

/**
 * Parse a movie or show title and optional release year from a raw torrent/file name.
 * Correctly handles titles containing years or numbers:
 *   - "1917.2019.1080p.BluRay" -> title: "1917", year: 2019
 *   - "1917.1080p.BluRay" -> title: "1917", year: null
 *   - "2001.A.Space.Odyssey.1968.2160p" -> title: "2001 A Space Odyssey", year: 1968
 *   - "2001: A Space Odyssey (1968)" -> title: "2001: A Space Odyssey", year: 1968
 *   - "Blade.Runner.2049.2017.1080p" -> title: "Blade Runner 2049", year: 2017
 *   - "1984 (1984)" -> title: "1984", year: 1984
 *   - "24" -> title: "24", year: null
 */
export function parseTitleAndYear(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { title: null, year: null };
  }

  let s = stripLeadingGroupTag(raw);
  s = stripTrailingReleaseGroup(s);
  s = stripBracketedTechBlocks(s);
  s = normalizeSeparators(s);

  if (!s) return { title: null, year: null };

  const tokens = s.split(' ').filter(Boolean);
  if (tokens.length === 0) return { title: null, year: null };

  // Cut off at first tech tag
  const techIdx = findFirstTechTagIndex(tokens);
  const titleTokens = techIdx >= 0 ? tokens.slice(0, techIdx) : tokens.slice();

  if (titleTokens.length === 0) return { title: null, year: null };

  // Find candidate release year in titleTokens:
  // Rule 1: Prefer a parenthesized year "(YYYY)" that is NOT at index 0.
  let yearIdx = -1;
  let yearVal = null;

  for (let i = titleTokens.length - 1; i >= 1; i--) {
    const m = /^\((\d{4})\)$/.exec(titleTokens[i]);
    if (m) {
      const y = Number(m[1]);
      if (y >= MIN_RELEASE_YEAR && y <= MAX_RELEASE_YEAR) {
        yearIdx = i;
        yearVal = y;
        break;
      }
    }
  }

  // Rule 2: Otherwise, check if the LAST token (at index >= 1) is a bare 4-digit valid release year.
  // (We only take a bare year if it is at the end of the pre-tech title tokens, OR followed only by
  // edition words like "Director's Cut", so "2001 A Space Odyssey" never treats 2001 as a year!)
  if (yearIdx < 0 && titleTokens.length >= 2) {
    const lastTok = titleTokens[titleTokens.length - 1];
    if (/^\d{4}$/.test(lastTok)) {
      const y = Number(lastTok);
      if (y >= MIN_RELEASE_YEAR && y <= MAX_RELEASE_YEAR) {
        yearIdx = titleTokens.length - 1;
        yearVal = y;
      }
    }
  }

  // Rule 3: Also check if a bare year appears near the end followed only by a hyphen/edition marker
  if (yearIdx < 0 && titleTokens.length >= 3) {
    for (let i = titleTokens.length - 2; i >= 1; i--) {
      const tok = titleTokens[i];
      if (/^\d{4}$/.test(tok)) {
        const y = Number(tok);
        if (y >= MIN_RELEASE_YEAR && y <= MAX_RELEASE_YEAR) {
          // Only accept if all tokens after it are edition/country/misc markers or trailing dash
          const tail = titleTokens.slice(i + 1).map((t) => t.toLowerCase());
          const allTailAreMarkers = tail.every((t) =>
            t === '-' || t === 'cut' || t === 'edition' || t === 'part' ||
            t === 'extended' || t === 'unrated' || t === 'remastered' ||
            t === 'complete' || t === 'series' || t === 'season' ||
            TECH_TAGS.has(t)
          );
          if (allTailAreMarkers) {
            yearIdx = i;
            yearVal = y;
            break;
          }
        }
      }
    }
  }

  let finalTokens;
  if (yearIdx >= 0) {
    finalTokens = titleTokens.slice(0, yearIdx);
  } else {
    finalTokens = titleTokens;
  }

  // Clean trailing dashes/separators left behind after stripping year or tech tags
  while (finalTokens.length > 0 && /^[-–—:,|]+$/.test(finalTokens[finalTokens.length - 1])) {
    finalTokens.pop();
  }
  while (finalTokens.length > 0 && /^[-–—|]+$/.test(finalTokens[0])) {
    finalTokens.shift();
  }

  const title = finalTokens.join(' ').trim() || null;
  return { title, year: yearVal };
}

/**
 * Validate a calendar date (YYYY, MM, DD).
 */
function isValidDate(year, month, day) {
  if (year < 1950 || year > MAX_RELEASE_YEAR) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  return true;
}

// Precompiled linear-time episode regexes.
// 1. S01E01, S01E01E02, S01E01-E03, S01E01-02, S01.E01, S01_E01, S00E01
const RE_SXE = /(?:^|[\s._\-[(\/])S(\d{1,3})[\s._-]?E(\d{1,4})(?:(?:[\s._-]?E|-E?|\+)(\d{1,4}))?(?:(?:[\s._-]?E)(\d{1,4}))?(?=$|[\s._\-\])v])/i;
// 2. 1x01, 02x14, 1x01-02, 1x01x02 (season 0..99, episode 2..4 digits to avoid 4x3 / 16x9)
const RE_NXNN = /(?:^|[\s._\-[(\/])(\d{1,2})x(\d{2,4})(?:(?:-|x)(\d{2,4}))?(?=$|[\s._\-\])v])/i;
// 3. Daily show: 2024.03.15, 2024-03-15, 2024 03 15
const RE_DAILY = /(?:^|[\s._\-[(\/])((?:19|20)\d{2})[\s._-](\d{2})[\s._-](\d{2})(?=$|[\s._\-\])])/;
// 4. Explicit "Episode 05" / "Ep 05" / "Ep.05"
const RE_EP_WORD = /(?:^|[\s._\-[(\/])(?:episode|ep\.?)\s*(\d{1,4})(?:\s*-\s*(\d{1,4}))?(?=$|[\s._\-\])v])/i;
// 5. Absolute anime numbering: " - 01 " or " - 042v2 " or " - 01-02 "
const RE_ABS_DASH = /\s-\s(\d{2,4})(?:v\d)?(?:\s*-\s*(\d{2,4}))?(?=$|[\s._\-[(\/])/;
// 6. Leading episode number in a season folder: "01 - Episode Name" or "01. Episode Name"
const RE_LEADING_NUM = /^(\d{1,3})(?:\s*[-–—.]\s*|\s+)(.*)$/;
// 7. Season-only marker in folder or torrent name: "Season 01", "S01", "Series 2", "Staffel 1", "Saison 1", "Temporada 1"
const RE_SEASON_FOLDER = /(?:^|[\s._\-[(\/])(?:season|series|staffel|saison|temporada)\s*(\d{1,3})(?=$|[\s._\-\])])/i;
const RE_SEASON_SHORT = /(?:^|[\s._\-[(\/])S(\d{1,3})(?=$|[\s._\-\])])/i;
const RE_SEASON_RANGE = /(?:^|[\s._\-[(\/])S(\d{1,3})\s*[-–—]\s*S?(\d{1,3})(?=$|[\s._\-\])])/i;
const RE_COMPLETE_TV = /(?:^|[\s._\-[(\/])(?:complete[\s._-]+(?:series|season|collection)|all[\s._-]+seasons|seasons?[\s._-]+\d+[\s._-]+(?:to|-)[\s._-]+\d+)(?=$|[\s._\-\])])/i;

/**
 * Check if a string (torrent name or filename) has a strong TV pattern.
 */
export function hasTvPattern(raw) {
  const s = clampInput(raw);
  if (RE_SXE.test(s)) return 'sxe';
  if (RE_NXNN.test(s)) return 'nxnn';
  const daily = RE_DAILY.exec(s);
  if (daily && isValidDate(Number(daily[1]), Number(daily[2]), Number(daily[3]))) return 'daily';
  if (RE_SEASON_RANGE.test(s)) return 'season-range';
  if (RE_COMPLETE_TV.test(s)) return 'complete-tv';
  if (RE_SEASON_FOLDER.test(s)) return 'season-folder';
  if (RE_EP_WORD.test(s)) return 'ep-word';
  return null;
}

/**
 * Parse a season number from a directory segment (e.g. "Season 01", "S02", "Specials" -> 0).
 * Returns integer or null.
 */
export function parseSeasonFromDir(dirSegment) {
  if (!dirSegment) return null;
  const s = clampInput(dirSegment).trim();
  const lower = s.toLowerCase();
  if (SPECIALS_DIR_NAMES.has(lower)) return 0;
  let m = RE_SEASON_FOLDER.exec(s);
  if (m) return Number(m[1]);
  m = RE_SEASON_SHORT.exec(s);
  if (m) return Number(m[1]);
  return null;
}

/**
 * Clean an episode title extracted from the remainder after S01E01 / 1x01 / date.
 */
export function cleanEpisodeTitle(rawTail) {
  if (!rawTail || typeof rawTail !== 'string') return null;
  let s = stripTrailingReleaseGroup(rawTail);
  s = stripBracketedTechBlocks(s);
  s = normalizeSeparators(s);
  if (!s) return null;

  const tokens = s.split(' ').filter(Boolean);
  const techIdx = findFirstTechTagIndex(tokens);
  const kept = techIdx >= 0 ? tokens.slice(0, techIdx) : tokens;

  while (kept.length > 0 && /^[-–—:,|]+$/.test(kept[0])) kept.shift();
  while (kept.length > 0 && /^[-–—:,|]+$/.test(kept[kept.length - 1])) kept.pop();

  // Drop lone version tag like "v2"
  if (kept.length === 1 && /^v\d$/i.test(kept[0])) return null;

  const result = kept.join(' ').trim();
  return result || null;
}

/**
 * Parse TV episode metadata from a file's stem and parent directory segments.
 * Returns { showTitle, season, number, endNumber, airDate, title, pattern } or null.
 */
export function parseEpisodeFromFile(stemRaw, parentDirs = []) {
  const s = stripLeadingGroupTag(clampInput(stemRaw));

  // Determine fallback season from parent directories (innermost first)
  let dirSeason = null;
  for (let i = parentDirs.length - 1; i >= 0; i--) {
    const found = parseSeasonFromDir(parentDirs[i]);
    if (found !== null) {
      dirSeason = found;
      break;
    }
  }

  // 1. S01E01 / S01E01E02 / S01E01-E03 / S00E01
  let m = RE_SXE.exec(s);
  if (m) {
    const season = Number(m[1]);
    const ep1 = Number(m[2]);
    // Support S01E01E02E03 -> endNumber is last matched ep
    const epLast = m[4] ? Number(m[4]) : (m[3] ? Number(m[3]) : null);
    const endNumber = (epLast !== null && epLast > ep1) ? epLast : null;
    const before = s.slice(0, m.index);
    const after = s.slice(m.index + m[0].length);
    const parsedShow = parseTitleAndYear(before);
    const epTitle = cleanEpisodeTitle(after);
    return {
      showTitle: parsedShow.title,
      showYear: parsedShow.year,
      season,
      number: ep1,
      endNumber,
      airDate: null,
      title: epTitle,
      pattern: 'sxe',
    };
  }

  // 2. 1x01 / 02x14 / 1x01-02
  m = RE_NXNN.exec(s);
  if (m) {
    const season = Number(m[1]);
    const ep1 = Number(m[2]);
    const ep2 = m[3] ? Number(m[3]) : null;
    const endNumber = (ep2 !== null && ep2 > ep1) ? ep2 : null;
    const before = s.slice(0, m.index);
    const after = s.slice(m.index + m[0].length);
    const parsedShow = parseTitleAndYear(before);
    const epTitle = cleanEpisodeTitle(after);
    return {
      showTitle: parsedShow.title,
      showYear: parsedShow.year,
      season,
      number: ep1,
      endNumber,
      airDate: null,
      title: epTitle,
      pattern: 'nxnn',
    };
  }

  // 3. Daily show: YYYY.MM.DD / YYYY-MM-DD
  m = RE_DAILY.exec(s);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (isValidDate(y, mo, d)) {
      const airDate = `${m[1]}-${m[2]}-${m[3]}`;
      const before = s.slice(0, m.index);
      const after = s.slice(m.index + m[0].length);
      const parsedShow = parseTitleAndYear(before);
      const epTitle = cleanEpisodeTitle(after);
      return {
        showTitle: parsedShow.title,
        showYear: parsedShow.year,
        season: y,
        number: null,
        endNumber: null,
        airDate,
        title: epTitle,
        pattern: 'daily',
      };
    }
  }

  // 4. Explicit "Episode 05" / "Ep 05"
  m = RE_EP_WORD.exec(s);
  if (m) {
    const ep1 = Number(m[1]);
    const ep2 = m[2] ? Number(m[2]) : null;
    const endNumber = (ep2 !== null && ep2 > ep1) ? ep2 : null;
    const before = s.slice(0, m.index);
    const after = s.slice(m.index + m[0].length);
    const parsedShow = parseTitleAndYear(before);
    const epTitle = cleanEpisodeTitle(after);
    return {
      showTitle: parsedShow.title,
      showYear: parsedShow.year,
      season: dirSeason,
      number: ep1,
      endNumber,
      airDate: null,
      title: epTitle,
      pattern: 'ep-word',
    };
  }

  // 5. Absolute anime numbering: "Show Name - 042 [1080p]" or "Show Name - 042 - Ep Title [1080p]"
  m = RE_ABS_DASH.exec(s);
  if (m) {
    const ep1 = Number(m[1]);
    // Avoid mistaking a release year like " - 2019 " for an absolute episode number
    if (!(ep1 >= MIN_RELEASE_YEAR && ep1 <= MAX_RELEASE_YEAR && m[1].length === 4)) {
      const ep2 = m[2] ? Number(m[2]) : null;
      const endNumber = (ep2 !== null && ep2 > ep1) ? ep2 : null;
      const before = s.slice(0, m.index);
      const after = s.slice(m.index + m[0].length);
      const parsedShow = parseTitleAndYear(before);
      const epTitle = cleanEpisodeTitle(after);
      return {
        showTitle: parsedShow.title,
        showYear: parsedShow.year,
        season: dirSeason,
        number: ep1,
        endNumber,
        airDate: null,
        title: epTitle,
        pattern: 'absolute',
      };
    }
  }

  // 6. Special / OVA inside a Specials folder or with explicit OVA/Special token
  const specialMatch = /(?:^|[\s._\-[(\/])(?:special|ova|oad|sp)[\s._-]*(\d{1,3})?(?=$|[\s._\-\])v])/i.exec(s);
  if (specialMatch && (dirSeason === 0 || specialMatch[1])) {
    const epNum = specialMatch[1] ? Number(specialMatch[1]) : null;
    const before = s.slice(0, specialMatch.index);
    const after = s.slice(specialMatch.index + specialMatch[0].length);
    const parsedShow = parseTitleAndYear(before);
    const epTitle = cleanEpisodeTitle(after) || (epNum === null ? cleanEpisodeTitle(s) : null);
    return {
      showTitle: parsedShow.title,
      showYear: parsedShow.year,
      season: 0,
      number: epNum,
      endNumber: null,
      airDate: null,
      title: epTitle,
      pattern: 'special',
    };
  }

  // 7. Leading episode number when inside a known Season folder (e.g. "Season 01/01 - Pilot.mkv")
  if (dirSeason !== null) {
    m = RE_LEADING_NUM.exec(s);
    if (m) {
      const ep1 = Number(m[1]);
      if (ep1 >= 0 && ep1 <= 999) {
        const epTitle = cleanEpisodeTitle(m[2]);
        return {
          showTitle: null,
          showYear: null,
          season: dirSeason,
          number: ep1,
          endNumber: null,
          airDate: null,
          title: epTitle,
          pattern: 'dir-numbered',
        };
      }
    }
    // Named special inside Specials/Season 00 without number
    if (dirSeason === 0) {
      return {
        showTitle: null,
        showYear: null,
        season: 0,
        number: null,
        endNumber: null,
        airDate: null,
        title: cleanEpisodeTitle(s),
        pattern: 'special-named',
      };
    }
  }

  return null;
}

/**
 * Parse a TV show title (and optional year) from a torrent name, stopping before
 * season/episode markers (S01, S01-S05, Season 1, 1x01, Complete Series, etc.).
 */
export function parseShowTitleFromTorrentName(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return { title: null, year: null };
  let s = stripLeadingGroupTag(raw);

  // Find earliest TV structural marker to slice before it
  let cutIdx = s.length;
  const markers = [RE_SXE, RE_NXNN, RE_DAILY, RE_SEASON_RANGE, RE_COMPLETE_TV, RE_SEASON_FOLDER, RE_SEASON_SHORT, RE_EP_WORD, RE_ABS_DASH];
  for (let i = 0; i < markers.length; i++) {
    const m = markers[i].exec(s);
    if (m && m.index < cutIdx && m.index > 0) {
      cutIdx = m.index;
    }
  }

  const head = s.slice(0, cutIdx);
  return parseTitleAndYear(head);
}

/**
 * Check if a file path represents a sample or extra video.
 */
export function isExtraOrSamplePath(segments, stemRaw, fileLength, maxVideoLength, videoCount) {
  const stemLower = clampInput(stemRaw).toLowerCase();

  // 1. Directory-based detection (any parent dir is Sample/Extras/Featurettes/etc.)
  for (let i = 0; i < segments.length - 1; i++) {
    const dirLower = segments[i].toLowerCase().trim();
    if (SAMPLE_DIR_NAMES.has(dirLower)) return { isExtra: true, reason: 'sample-dir' };
    if (EXTRA_DIR_NAMES.has(dirLower)) return { isExtra: true, reason: 'extra-dir' };
  }

  // 2. Multi-word extra keywords in filename (when there is at least 1 other video or clearly an extra)
  const normalizedLower = stemLower.replace(/[._-]+/g, ' ');
  for (let i = 0; i < EXTRA_FILENAME_KEYWORDS.length; i++) {
    if (normalizedLower.includes(EXTRA_FILENAME_KEYWORDS[i])) {
      // Avoid marking a solo movie literally titled "Making Of" if it's the only large video
      if (videoCount > 1 || (maxVideoLength > 0 && fileLength < maxVideoLength * 0.5)) {
        return { isExtra: true, reason: 'extra-keyword' };
      }
    }
  }

  // 3. Token-based detection (sample, trailer, ncop, nced, etc.)
  const tokens = normalizedLower.split(' ').filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === 'sample') {
      // Guard against a real movie titled "The Sample" when it's the sole large video file
      if (videoCount > 1) {
        if (maxVideoLength === 0 || fileLength < maxVideoLength * 0.3) {
          return { isExtra: true, reason: 'sample-token' };
        }
      } else if (fileLength > 0 && fileLength < 100 * 1024 * 1024) {
        // Single small file explicitly named sample
        if (tokens.length <= 2 || stemLower.endsWith('sample') || stemLower.startsWith('sample')) {
          return { isExtra: true, reason: 'sample-token' };
        }
      }
    } else if (/^(?:ncop|nced|pv|cm)\d*$/.test(tok)) {
      return { isExtra: true, reason: 'anime-extra' };
    } else if (EXTRA_FILENAME_TOKENS.has(tok) && tok !== 'extra' && tok !== 'extras') {
      if (videoCount > 1 && (maxVideoLength === 0 || fileLength < maxVideoLength * 0.5)) {
        return { isExtra: true, reason: 'extra-token' };
      }
    }
  }

  return { isExtra: false, reason: null };
}

/**
 * Parse subtitle language and clean stem for matching against video files.
 * Handles:
 *   - "Movie.2020.en.srt" -> { language: 'en', matchStem: 'movie.2020' }
 *   - "Movie.2020.en.forced.srt" -> { language: 'en', matchStem: 'movie.2020' }
 *   - "Movie.2020.pt-BR.sdh.srt" -> { language: 'pt-BR', matchStem: 'movie.2020' }
 *   - "2_English.srt" -> { language: 'en', matchStem: '' }
 *   - "Movie.2020.srt" -> { language: null, matchStem: 'movie.2020' }
 */
export function parseSubtitleInfo(stemRaw) {
  const s = clampInput(stemRaw).trim();
  if (!s) return { language: null, matchStem: '' };

  // Pattern like "2_English", "3_French_SDH", "English", "01.Spanish"
  const simpleLang = /^(?:\d+[\s._-]+)?([a-zA-Zçñáéíóú]+(?:[-_][a-zA-Z]{2,4})?)(?:[\s._-]+([a-zA-Z]+))?$/.exec(s);
  if (simpleLang) {
    const cand = simpleLang[1].toLowerCase();
    const mod = simpleLang[2] ? simpleLang[2].toLowerCase() : '';
    if (LANGUAGE_MAP.has(cand) && (!mod || SUBTITLE_MODIFIERS.has(mod) || LANGUAGE_MAP.has(mod))) {
      return { language: LANGUAGE_MAP.get(cand), matchStem: '' };
    }
  }

  // Peel trailing language/modifier dot-separated (or bracketed) suffixes from the right
  // e.g. "Show.S01E01.1080p.en.forced" -> peel "forced", then "en"
  let work = s;
  let language = null;
  for (let steps = 0; steps < 3; steps++) {
    // Check trailing [en] or (en)
    const brMatch = /[\s._-]*[\[(]([a-zA-Z]{2,12}(?:[-_][a-zA-Z]{2,4})?)[\])]$/.exec(work);
    if (brMatch) {
      const code = brMatch[1].toLowerCase();
      if (LANGUAGE_MAP.has(code)) {
        if (!language) language = LANGUAGE_MAP.get(code);
        work = work.slice(0, brMatch.index);
        continue;
      }
      if (SUBTITLE_MODIFIERS.has(code)) {
        work = work.slice(0, brMatch.index);
        continue;
      }
    }

    // Check trailing .lang or _lang or -lang
    const sepMatch = /([._-])([a-zA-Z]{2,12}(?:[-_][a-zA-Z]{2,4})?)$/.exec(work);
    if (sepMatch) {
      const code = sepMatch[2].toLowerCase();
      if (SUBTITLE_MODIFIERS.has(code)) {
        work = work.slice(0, sepMatch.index);
        continue;
      }
      if (LANGUAGE_MAP.has(code)) {
        // Avoid stripping a 2-letter word that is actually part of a title unless separated by dot or after tech/ep tag
        // Dot-separated `.en` / `.fr` / `.pt-BR` is always a language suffix on subtitles
        if (sepMatch[1] === '.' || code.length >= 3 || language !== null) {
          if (!language) language = LANGUAGE_MAP.get(code);
          work = work.slice(0, sepMatch.index);
          continue;
        }
      }
    }
    break;
  }

  return {
    language,
    matchStem: work.trim().toLowerCase(),
  };
}

/**
 * Parse a disc number from a directory name like "CD1", "CD 2", "Disc 01", "Disk 2".
 * Returns integer or null.
 */
export function parseDiscFromDir(dirSegment) {
  if (!dirSegment) return null;
  const s = clampInput(dirSegment).trim();
  const m = /^(?:cd|disc|disk|d)[\s._-]*0*(\d{1,2})(?:[\s._-].*)?$/i.exec(s);
  if (m) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 99) return n;
  }
  return null;
}

/**
 * Parse music track info (disc, number, title) from an audio file stem.
 * Handles:
 *   - "01 - Track Name"
 *   - "01. Track Name"
 *   - "1-01 - Track Name" / "2.05 Track Name" (disc 1 track 1, disc 2 track 5)
 *   - "CD1-03 - Track Name" / "D2T04 - Track Name"
 *   - "01 - Artist - Track Name" (when artist matches known artist, strip artist prefix)
 *   - "Track Name" (number: null, disc: null)
 */
export function parseAudioTrack(stemRaw, folderDisc = null, knownArtist = null) {
  const s = clampInput(stemRaw).trim();
  if (!s) return { disc: folderDisc, number: null, title: null };

  let disc = folderDisc;
  let number = null;
  let rest = s;

  // 1. "CD1-01 - Title" or "D1T01 - Title"
  let m = /^(?:cd|disc|disk|d)0*(\d{1,2})[\s._-]*t?0*(\d{1,3})(?:[\s._-]+(?:-\s*)?|\s+)(.+)$/i.exec(s);
  if (m) {
    disc = Number(m[1]);
    number = Number(m[2]);
    rest = m[3];
  } else {
    // 2. "1-01 - Title" or "2-14. Title" or "1.01 - Title"
    m = /^(\d{1,2})[-.](\d{2,3})(?:\s*[-–—.]\s*|\s+)(.+)$/.exec(s);
    if (m) {
      disc = Number(m[1]);
      number = Number(m[2]);
      rest = m[3];
    } else {
      // 3. "01 - Title" or "01. Title" or "01 Title"
      m = /^(\d{1,3})(?:\s*[-–—.]\s*|\s+)(.+)$/.exec(s);
      if (m) {
        const candidate = Number(m[1]);
        // Don't treat a 4-digit year as a track number (already <= 3 digits)
        if (candidate >= 1 && candidate <= 999) {
          number = candidate;
          rest = m[2];
        }
      }
    }
  }

  // Clean underscores if no spaces in rest
  if (!rest.includes(' ') && rest.includes('_')) {
    rest = rest.replace(/_/g, ' ');
  }
  rest = rest.trim();

  // If rest starts with "Artist - Title" and Artist matches knownArtist, strip it
  if (knownArtist && rest.includes(' - ')) {
    const dashIdx = rest.indexOf(' - ');
    const left = rest.slice(0, dashIdx).trim();
    if (left.toLowerCase() === knownArtist.toLowerCase()) {
      rest = rest.slice(dashIdx + 3).trim();
    }
  }

  // Strip trailing audio tech brackets like "[FLAC]" or "(320kbps)"
  rest = stripBracketedTechBlocks(rest).replace(/\s+/g, ' ').trim();

  return {
    disc: disc !== null ? disc : null,
    number,
    title: rest || null,
  };
}

/**
 * Parse artist, album title, and year from an album folder or torrent name.
 * Handles:
 *   - "Artist - Album Title (2020) [FLAC]"
 *   - "Artist - 2020 - Album Title [WEB FLAC]"
 *   - "2020 - Album Title [FLAC]" (artist: null, title: "Album Title", year: 2020)
 *   - "Album Title (2020)" (artist: null, title: "Album Title", year: 2020)
 *   - "Artist - Album (1998) [24-96]"
 */
export function parseAlbumHeader(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { artist: null, title: null, year: null };
  }

  let s = stripBracketedTechBlocks(clampInput(raw));
  // Remove trailing audio quality tags outside brackets like "FLAC", "MP3 320", "WEB"
  s = s.replace(/\s+/g, ' ').trim();

  // Remove trailing audio format words if separated by space or dash at the very end
  const cleanTrailingAudioTags = (str) => {
    const tokens = str.split(' ').filter(Boolean);
    while (tokens.length > 0) {
      const last = tokens[tokens.length - 1].toLowerCase().replace(/^[\[(]+|[\])]+$/g, '');
      if (
        last === 'flac' || last === 'mp3' || last === '320' || last === '320kbps' ||
        last === 'v0' || last === 'v2' || last === 'web' || last === 'cd' ||
        last === 'vinyl' || last === 'lossless' || last === 'alac' || last === 'aac' ||
        last === 'opus' || last === 'wav' || last === '24bit' || last === '16bit' ||
        last === 'cdrip' || last === 'webrip'
      ) {
        tokens.pop();
      } else {
        break;
      }
    }
    return tokens.join(' ').replace(/[\s\-–—]+$/, '').trim();
  };

  // Extract parenthesized year anywhere if valid
  let year = null;
  const parenYearMatches = [];
  const reParenYear = /\((\d{4})\)/g;
  let ym;
  while ((ym = reParenYear.exec(s)) !== null) {
    const y = Number(ym[1]);
    if (y >= MIN_RELEASE_YEAR && y <= MAX_RELEASE_YEAR) {
      parenYearMatches.push({ y, index: ym.index, len: ym[0].length });
    }
  }
  if (parenYearMatches.length > 0) {
    const lastY = parenYearMatches[parenYearMatches.length - 1];
    year = lastY.y;
    s = (s.slice(0, lastY.index) + ' ' + s.slice(lastY.index + lastY.len)).replace(/\s+/g, ' ').trim();
  }

  s = cleanTrailingAudioTags(s);

  // Split by " - " (or " – " / " — ")
  const parts = s.split(/\s+[-–—]\s+/).map((p) => p.trim()).filter(Boolean);

  if (parts.length >= 3) {
    // e.g. "Artist - 2020 - Album Title"
    if (/^\d{4}$/.test(parts[1])) {
      const y = Number(parts[1]);
      if (y >= MIN_RELEASE_YEAR && y <= MAX_RELEASE_YEAR) {
        return {
          artist: cleanTrailingAudioTags(parts[0]) || null,
          title: cleanTrailingAudioTags(parts.slice(2).join(' - ')) || null,
          year: year ?? y,
        };
      }
    }
    return {
      artist: cleanTrailingAudioTags(parts[0]) || null,
      title: cleanTrailingAudioTags(parts.slice(1).join(' - ')) || null,
      year,
    };
  }

  if (parts.length === 2) {
    // e.g. "2020 - Album Title"
    if (/^\d{4}$/.test(parts[0])) {
      const y = Number(parts[0]);
      if (y >= MIN_RELEASE_YEAR && y <= MAX_RELEASE_YEAR) {
        return {
          artist: null,
          title: cleanTrailingAudioTags(parts[1]) || null,
          year: year ?? y,
        };
      }
    }
    // e.g. "Album Title - 2020"
    if (/^\d{4}$/.test(parts[1])) {
      const y = Number(parts[1]);
      if (y >= MIN_RELEASE_YEAR && y <= MAX_RELEASE_YEAR) {
        return {
          artist: null,
          title: cleanTrailingAudioTags(parts[0]) || null,
          year: year ?? y,
        };
      }
    }
    return {
      artist: cleanTrailingAudioTags(parts[0]) || null,
      title: cleanTrailingAudioTags(parts[1]) || null,
      year,
    };
  }

  // Single part: check leading "YYYY Album Title" or trailing "Album Title YYYY"
  if (parts.length === 1) {
    const single = parts[0];
    const leadY = /^(\d{4})\s+(.+)$/.exec(single);
    if (leadY) {
      const y = Number(leadY[1]);
      if (y >= MIN_RELEASE_YEAR && y <= MAX_RELEASE_YEAR && year === null) {
        // Only treat leading year as year if rest is non-empty and not like "1984"
        return { artist: null, title: cleanTrailingAudioTags(leadY[2]) || null, year: y };
      }
    }
    return { artist: null, title: cleanTrailingAudioTags(single) || null, year };
  }

  return { artist: null, title: null, year };
}
