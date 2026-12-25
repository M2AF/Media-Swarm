// Windows NTFS and exFAT path sanitization, length budgeting, and case-insensitive deduplication.
// Zero dependencies, linear-time operations only.

import {
  WINDOWS_RESERVED_NAMES,
  MAX_RELATIVE_PATH_LENGTH,
  MAX_SEGMENT_LENGTH,
} from './constants.mjs';

// Forbidden on Windows NTFS/exFAT: < > : " / \ | ? * and control chars 0x00-0x1F, 0x7F.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARS_RE = /[<>:"/\\|?*\x00-\x1f\x7f]/g;
const MULTI_SPACE_RE = /\s+/g;

/**
 * Split a raw torrent file path into normalized non-empty segments,
 * stripping leading slashes, drive letters, and traversal segments.
 */
export function splitSafeRawPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath) return [];
  const normalized = rawPath.replace(/\\/g, '/');
  const rawParts = normalized.split('/');
  const out = [];
  for (let i = 0; i < rawParts.length; i++) {
    let seg = rawParts[i];
    if (!seg || seg === '.' || seg === '..') continue;
    // Strip Windows drive prefix on first segment (e.g. "C:" or "C:")
    if (out.length === 0 && seg.length >= 2 && seg[1] === ':') {
      seg = seg.slice(2);
      if (!seg || seg === '.' || seg === '..') continue;
    }
    out.push(seg);
  }
  return out;
}

/**
 * Get the lowercase file extension (without leading dot), or '' if none.
 */
export function getExtension(filePath) {
  if (typeof filePath !== 'string' || !filePath) return '';
  const lastSlash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  const base = lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath;
  const lastDot = base.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === base.length - 1) return '';
  const ext = base.slice(lastDot + 1).toLowerCase();
  // Extensions longer than 10 chars or containing spaces aren't real file extensions.
  if (ext.length > 10 || /[^a-z0-9]/.test(ext)) return '';
  return ext;
}

/**
 * Get the filename stem (without directory and without extension).
 */
export function getStem(filePath) {
  if (typeof filePath !== 'string' || !filePath) return '';
  const lastSlash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  const base = lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath;
  const ext = getExtension(base);
  if (!ext) return base;
  return base.slice(0, base.length - ext.length - 1);
}

/**
 * Strip trailing dots and spaces (forbidden on Windows NTFS/exFAT).
 * Linear O(n) scan from the end — no backtracking regex.
 */
function stripTrailingDotsAndSpaces(str) {
  let end = str.length;
  while (end > 0) {
    const ch = str.charCodeAt(end - 1);
    if (ch === 46 /* '.' */ || ch === 32 /* ' ' */) {
      end--;
    } else {
      break;
    }
  }
  return end === str.length ? str : str.slice(0, end);
}

/**
 * Strip leading spaces and dots when they would produce '.' or '..' or hidden traversal.
 */
function stripLeadingSpaces(str) {
  let start = 0;
  while (start < str.length && str.charCodeAt(start) === 32) {
    start++;
  }
  return start === 0 ? str : str.slice(start);
}

/**
 * Check if a filename/segment hits a Windows reserved device name.
 * Windows reserves CON, PRN, AUX, NUL, COM0-9, LPT0-9 both bare and before the first dot (e.g. CON.txt).
 */
export function isWindowsReservedName(segment) {
  if (!segment) return false;
  const dotIdx = segment.indexOf('.');
  const base = (dotIdx >= 0 ? segment.slice(0, dotIdx) : segment).trim().toLowerCase();
  return WINDOWS_RESERVED_NAMES.has(base);
}

/**
 * Guard a segment against Windows reserved names by appending an underscore to the base name.
 */
function guardReservedName(segment) {
  if (!isWindowsReservedName(segment)) return segment;
  const dotIdx = segment.indexOf('.');
  if (dotIdx >= 0) {
    return `${segment.slice(0, dotIdx)}_${segment.slice(dotIdx)}`;
  }
  return `${segment}_`;
}

/**
 * Sanitize a single path segment (directory name or filename stem) for Windows NTFS and exFAT.
 * Preserves Unicode letters and accents (NFC normalized).
 */
export function sanitizeSegment(raw, fallback = 'Untitled', maxLen = MAX_SEGMENT_LENGTH) {
  if (typeof raw !== 'string') return fallback;
  let s = raw.normalize('NFC');
  // Replace colon between words with " - " when it reads naturally (e.g. "2001: A Space Odyssey" -> "2001 - A Space Odyssey")
  s = s.replace(/:\s+/g, ' - ');
  s = s.replace(FORBIDDEN_CHARS_RE, ' ');
  // Invisible direction marks can make "x_gpj.exe" read as "x_exe.jpg".
  s = s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  s = s.replace(MULTI_SPACE_RE, ' ');
  s = stripLeadingSpaces(s);
  s = stripTrailingDotsAndSpaces(s);

  // Reject traversal or dot-only segments
  if (!s || s === '.' || s === '..' || /^\.+$/.test(s)) {
    s = fallback;
  }

  // Truncate safely without leaving trailing dots/spaces or broken surrogate pairs
  if (s.length > maxLen) {
    s = safeSlice(s, maxLen);
    s = stripTrailingDotsAndSpaces(s);
    if (!s || s === '.' || s === '..') s = fallback;
  }

  s = guardReservedName(s);
  return s;
}

/**
 * Sanitize a file extension (lowercase alphanumeric only, max 10 chars).
 */
export function sanitizeExtension(ext) {
  if (typeof ext !== 'string' || !ext) return '';
  const cleaned = ext.replace(/^\.+/, '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 10);
  return cleaned;
}

/**
 * Slice a UTF-16 string to at most maxLen code units without splitting a surrogate pair.
 */
function safeSlice(str, maxLen) {
  if (str.length <= maxLen) return str;
  if (maxLen <= 0) return '';
  let end = maxLen;
  const code = str.charCodeAt(end - 1);
  // If last code unit is a high surrogate (0xD800..0xDBFF), back up by 1
  if (code >= 0xd800 && code <= 0xdbff) {
    end--;
  }
  return str.slice(0, end);
}

/**
 * Build a safe filename from stem + optional extension, respecting maxLen.
 */
export function buildSafeFilename(stemRaw, extRaw, maxLen = MAX_SEGMENT_LENGTH) {
  const ext = sanitizeExtension(extRaw);
  const extPart = ext ? `.${ext}` : '';
  const maxStemLen = Math.max(1, maxLen - extPart.length);
  let stem = sanitizeSegment(stemRaw, 'Untitled', maxStemLen);
  // Ensure combined stem + ext isn't reserved (e.g. stem="CON", ext="mkv" -> "CON_.mkv")
  let full = `${stem}${extPart}`;
  if (isWindowsReservedName(full)) {
    stem = sanitizeSegment(`${stem}_`, 'Untitled_', maxStemLen);
    full = `${stem}${extPart}`;
  }
  return full;
}

/**
 * Fit an array of sanitized directory segments + filename (stem + ext) into
 * MAX_RELATIVE_PATH_LENGTH (178 chars, ensuring < 240 total with a 60-char library root).
 * Returns a forward-slash joined relative path.
 */
export function fitRelativePath(dirSegments, stemRaw, extRaw, maxTotal = MAX_RELATIVE_PATH_LENGTH) {
  const dirs = dirSegments.map((d) => sanitizeSegment(d, 'Untitled'));
  const ext = sanitizeExtension(extRaw);
  const extPart = ext ? `.${ext}` : '';

  const totalDirLen = () => dirs.reduce((sum, d) => sum + d.length + 1, 0); // +1 for '/'

  // First try fitting by shortening only the filename stem (keep at least 16 chars for stem if possible)
  let availableForFile = maxTotal - totalDirLen();
  if (availableForFile < extPart.length + 16 && dirs.length > 1) {
    // Shrink non-root directory segments (keep index 0 like 'Movies'/'TV'/'Music' intact)
    let excess = (extPart.length + 24) - availableForFile;
    // Shrink longest shrinkable directory segments first (indices 1..dirs.length-1)
    for (let pass = 0; pass < 4 && excess > 0; pass++) {
      for (let i = dirs.length - 1; i >= 1 && excess > 0; i--) {
        // Keep short structural dirs like "Season 01" or "Disc 01" if possible
        const minLen = dirs[i].length <= 12 ? dirs[i].length : 12;
        const reducible = dirs[i].length - minLen;
        if (reducible <= 0) continue;
        const cut = Math.min(reducible, excess);
        const nextLen = dirs[i].length - cut;
        dirs[i] = sanitizeSegment(safeSlice(dirs[i], nextLen), 'Dir', nextLen);
        excess -= cut;
      }
    }
    availableForFile = maxTotal - totalDirLen();
  }

  // If still tight (e.g. deeply nested 'Other' path), drop middle dirs or shrink further
  while (availableForFile < extPart.length + 8 && dirs.length > 2) {
    dirs.splice(dirs.length - 1, 1);
    availableForFile = maxTotal - totalDirLen();
  }

  const maxFileLen = Math.max(extPart.length + 1, availableForFile);
  const fileName = buildSafeFilename(stemRaw, ext, maxFileLen);

  return dirs.length > 0 ? `${dirs.join('/')}/${fileName}` : fileName;
}

/**
 * Ensure a planned relativePath is unique ignoring case against `usedLower` Set,
 * while staying within MAX_RELATIVE_PATH_LENGTH and NTFS/exFAT safety rules.
 */
export function ensureUniquePath(relativePath, usedLower, maxTotal = MAX_RELATIVE_PATH_LENGTH) {
  let candidate = relativePath;
  let key = candidate.toLowerCase();
  if (!usedLower.has(key)) {
    usedLower.add(key);
    return candidate;
  }

  const lastSlash = candidate.lastIndexOf('/');
  const dirPart = lastSlash >= 0 ? candidate.slice(0, lastSlash) : '';
  const baseName = lastSlash >= 0 ? candidate.slice(lastSlash + 1) : candidate;
  const ext = getExtension(baseName);
  const extPart = ext ? `.${ext}` : '';
  const stem = ext ? baseName.slice(0, baseName.length - extPart.length) : baseName;

  const prefixLen = dirPart ? dirPart.length + 1 : 0;

  let counter = 2;
  while (true) {
    const suffix = ` (${counter})`;
    const maxStemLen = Math.max(1, maxTotal - prefixLen - extPart.length - suffix.length);
    const trimmedStem = sanitizeSegment(safeSlice(stem, maxStemLen), 'File', maxStemLen);
    const nextBase = `${trimmedStem}${suffix}${extPart}`;
    candidate = dirPart ? `${dirPart}/${nextBase}` : nextBase;
    key = candidate.toLowerCase();
    if (!usedLower.has(key)) {
      usedLower.add(key);
      return candidate;
    }
    counter++;
  }
}
