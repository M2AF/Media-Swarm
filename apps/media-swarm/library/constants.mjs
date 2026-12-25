// Shared constants for Media Swarm library sorter.
// Plain Node ESM, zero dependencies, linear-time lookup tables.

export const VIDEO_EXTENSIONS = new Set([
  'mkv', 'mp4', 'm4v', 'avi', 'mov', 'wmv', 'flv', 'webm',
  'ts', 'm2ts', 'mpg', 'mpeg', 'vob', 'ogv', 'divx', '3gp', 'rmvb',
]);

export const AUDIO_EXTENSIONS = new Set([
  'flac', 'mp3', 'm4a', 'aac', 'ogg', 'opus', 'wav', 'wma',
  'alac', 'ape', 'wv', 'aiff', 'aif', 'dsf', 'dff', 'mka',
]);

export const SUBTITLE_EXTENSIONS = new Set([
  'srt', 'ass', 'ssa', 'sub', 'idx', 'vtt', 'sup', 'smi', 'sbv',
]);

export const MUSIC_AUX_EXTENSIONS = new Set([
  'cue', 'log', 'm3u', 'm3u8', 'pls', 'accurip', 'sfv', 'md5',
]);

export const NON_MEDIA_EXTENSIONS = new Set([
  'exe', 'msi', 'dmg', 'pkg', 'iso', 'bin', 'img', 'apk', 'ipa',
  'deb', 'rpm', 'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz',
  'epub', 'mobi', 'azw3', 'cbz', 'cbr', 'djvu', 'pdf',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'dll', 'so', 'dylib', 'nsp', 'xci', 'rom', 'nds', 'gba',
]);

// Directory names (lowercased) that indicate extras or samples.
export const EXTRA_DIR_NAMES = new Set([
  'sample', 'samples', 'extra', 'extras', 'featurette', 'featurettes',
  'bonus', 'bonus features', 'behind the scenes', 'deleted scenes',
  'interviews', 'interview', 'trailer', 'trailers', 'teaser', 'teasers',
  'bloopers', 'gag reel', 'making of', 'shorts', 'short', 'other',
  'proof', 'ncop', 'nced', 'pv', 'cm', 'menus', 'menu', 'scans',
  'artwork', 'covers', 'booklet', 'ost', 'soundtrack',
]);

export const SAMPLE_DIR_NAMES = new Set(['sample', 'samples']);

export const SUBTITLE_DIR_NAMES = new Set([
  'sub', 'subs', 'subtitle', 'subtitles', 'srt', 'vobsub',
]);

export const SPECIALS_DIR_NAMES = new Set([
  'special', 'specials', 'ova', 'ovas', 'oad', 'oads', 'extras episodes',
  'season 0', 'season 00', 's00', 's0',
]);

// Lowercased tokens indicating a video file is an extra/bonus/sample.
export const EXTRA_FILENAME_KEYWORDS = [
  'behind the scenes', 'deleted scene', 'deleted scenes', 'making of',
  'gag reel', 'bonus feature', 'bonus features', 'audio commentary',
  'extended preview', 'sneak peek', 'cast interview', 'music video',
];

export const EXTRA_FILENAME_TOKENS = new Set([
  'sample', 'trailer', 'trailers', 'teaser', 'teasers', 'featurette',
  'featurettes', 'blooper', 'bloopers', 'outtake', 'outtakes',
  'interview', 'interviews', 'promo', 'preview', 'ncop', 'nced',
  'pv', 'cm', 'bonus', 'extra', 'extras',
]);

// Technical / release tags that mark the end of a media title.
// Deliberately excludes common English words (e.g. "final", "open", "real", "it", "french")
// so real movie/episode titles are never truncated.
export const TECH_TAGS = new Set([
  // Resolutions
  '480p', '576p', '720p', '1080p', '1080i', '2160p', '4320p', '4k', '8k', 'uhd', 'fhd', 'qhd',
  // Sources
  'bluray', 'blu-ray', 'bdrip', 'brrip', 'bdremux', 'remux', 'webrip', 'web-dl', 'webdl', 'web',
  'hdtv', 'pdtv', 'dsr', 'dvdrip', 'dvdscr', 'hdrip', 'hdcam', 'camrip', 'telesync',
  'telecine', 'screener', 'vhsrip', 'tvrip', 'satrip', 'amzn', 'nf', 'dsnp',
  'hmax', 'atvp', 'hulu', 'pcok', 'vudu', 'funi', 'hidive', 'bili',
  // Video codecs / HDR
  'x264', 'x265', 'h264', 'h265', 'avc', 'hevc', 'av1', 'vp9', 'xvid', 'divx', 'mpeg2', 'mpeg4',
  'vc-1', 'vc1', '10bit', '8bit', '12bit', 'hi10', 'hi10p', 'hdr', 'hdr10', 'hdr10plus', 'dovi',
  'sdr', 'hlg', 'hsbs', 'sbs',
  // Audio codecs / channels
  'aac', 'aac2', 'ac3', 'eac3', 'ddp', 'dd5', 'ddp5', 'dd2', 'dts', 'dts-hd', 'dtshd',
  'dts-x', 'dtsx', 'truehd', 'atmos', 'flac', 'mp3', 'opus', 'vorbis', 'lpcm', 'alac',
  '2ch', '6ch', '8ch', 'dual-audio', 'multi-audio',
  // Unambiguous release / edition tags
  'repack', 'proper', 'rerip', 'unrated', 'uncensored', 'remastered', 'restored',
  'criterion', 'imax', 'readnfo', 'subpack', 'multisub', 'multisubs',
  'hardsub', 'softsub', 'vostfr', 'truefrench',
]);

// Music-specific release markers (strong signal for music classification).
export const MUSIC_RELEASE_TAGS = new Set([
  'flac', 'mp3', '320kbps', '320', '256kbps', '192kbps', 'v0', 'v2', 'cbr', 'vbr',
  'lossless', '24bit', '16bit', '24-96', '24-48', '24-192', '16-44', 'hi-res', 'hires',
  'vinyl', 'cd-flac', 'cdrip', 'web-flac', 'sacd', 'dsd', 'alac', 'ape', 'wav',
  'discography', 'ost', 'soundtrack', 'album', 'albums', 'ep', 'lp', 'single', 'singles',
  'anthology', 'compilation', 'bootleg', 'live', 'unplugged', 'deluxe',
]);

// Language lookup table -> canonical ISO 639-1 (or BCP-47 for common regional variants).
export const LANGUAGE_MAP = new Map([
  ['en', 'en'], ['eng', 'en'], ['english', 'en'],
  ['en-us', 'en'], ['en-gb', 'en'], ['en_us', 'en'], ['en_gb', 'en'],
  ['fr', 'fr'], ['fre', 'fr'], ['fra', 'fr'], ['french', 'fr'], ['francais', 'fr'], ['français', 'fr'], ['vostfr', 'fr'],
  ['es', 'es'], ['spa', 'es'], ['spanish', 'es'], ['espanol', 'es'], ['español', 'es'], ['lat', 'es-419'], ['latino', 'es-419'],
  ['de', 'de'], ['ger', 'de'], ['deu', 'de'], ['german', 'de'], ['deutsch', 'de'],
  ['it', 'it'], ['ita', 'it'], ['italian', 'it'], ['italiano', 'it'],
  ['pt', 'pt'], ['por', 'pt'], ['portuguese', 'pt'], ['portugues', 'pt'], ['português', 'pt'],
  ['pt-br', 'pt-BR'], ['pt_br', 'pt-BR'], ['pob', 'pt-BR'], ['pb', 'pt-BR'], ['brazilian', 'pt-BR'],
  ['pt-pt', 'pt-PT'], ['pt_pt', 'pt-PT'],
  ['ja', 'ja'], ['jp', 'ja'], ['jpn', 'ja'], ['jap', 'ja'], ['japanese', 'ja'],
  ['ko', 'ko'], ['kor', 'ko'], ['korean', 'ko'],
  ['zh', 'zh'], ['chi', 'zh'], ['zho', 'zh'], ['chs', 'zh-Hans'], ['cht', 'zh-Hant'],
  ['zh-cn', 'zh-Hans'], ['zh-tw', 'zh-Hant'], ['zh-hans', 'zh-Hans'], ['zh-hant', 'zh-Hant'],
  ['chinese', 'zh'], ['mandarin', 'zh'],
  ['ru', 'ru'], ['rus', 'ru'], ['russian', 'ru'],
  ['ar', 'ar'], ['ara', 'ar'], ['arabic', 'ar'],
  ['nl', 'nl'], ['dut', 'nl'], ['nld', 'nl'], ['dutch', 'nl'],
  ['pl', 'pl'], ['pol', 'pl'], ['polish', 'pl'],
  ['sv', 'sv'], ['swe', 'sv'], ['swedish', 'sv'],
  ['no', 'no'], ['nor', 'no'], ['nob', 'nb'], ['norwegian', 'no'],
  ['da', 'da'], ['dan', 'da'], ['danish', 'da'],
  ['fi', 'fi'], ['fin', 'fi'], ['finnish', 'fi'],
  ['tr', 'tr'], ['tur', 'tr'], ['turkish', 'tr'],
  ['uk', 'uk'], ['ukr', 'uk'], ['ukrainian', 'uk'],
  ['cs', 'cs'], ['cze', 'cs'], ['ces', 'cs'], ['czech', 'cs'],
  ['el', 'el'], ['gre', 'el'], ['ell', 'el'], ['greek', 'el'],
  ['he', 'he'], ['heb', 'he'], ['hebrew', 'he'],
  ['hi', 'hi'], ['hin', 'hi'], ['hindi', 'hi'],
  ['hu', 'hu'], ['hun', 'hu'], ['hungarian', 'hu'],
  ['id', 'id'], ['ind', 'id'], ['indonesian', 'id'],
  ['ro', 'ro'], ['rum', 'ro'], ['ron', 'ro'], ['romanian', 'ro'],
  ['th', 'th'], ['tha', 'th'], ['thai', 'th'],
  ['vi', 'vi'], ['vie', 'vi'], ['vietnamese', 'vi'],
  ['bg', 'bg'], ['bul', 'bg'], ['bulgarian', 'bg'],
  ['hr', 'hr'], ['hrv', 'hr'], ['croatian', 'hr'],
  ['sr', 'sr'], ['srp', 'sr'], ['serbian', 'sr'],
  ['sk', 'sk'], ['slo', 'sk'], ['slk', 'sk'], ['slovak', 'sk'],
  ['sl', 'sl'], ['slv', 'sl'], ['slovenian', 'sl'],
  ['fa', 'fa'], ['per', 'fa'], ['fas', 'fa'], ['persian', 'fa'],
  ['ms', 'ms'], ['may', 'ms'], ['msa', 'ms'], ['malay', 'ms'],
]);

// Subtitle modifier suffixes that can appear alongside language codes.
export const SUBTITLE_MODIFIERS = new Set([
  'forced', 'sdh', 'cc', 'hi', 'default', 'full', 'signs', 'songs', 'commentary', 'dubtitle',
]);

// Windows NTFS / exFAT reserved device names (case-insensitive, even with extensions).
export const WINDOWS_RESERVED_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com0', 'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt0', 'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
  // Windows treats superscript digits as port numbers too.
  'com¹', 'com²', 'com³', 'lpt¹', 'lpt²', 'lpt³', 'conin$', 'conout$',
]);

// Valid release year range for movies, TV, and music.
export const MIN_RELEASE_YEAR = 1888;
export const MAX_RELEASE_YEAR = 2030;

// Path budget: library root up to 60 chars + 1 separator + relativePath < 240 -> relativePath <= 178.
export const MAX_LIBRARY_ROOT_LENGTH = 60;
export const MAX_TOTAL_PATH_LENGTH = 239;
export const MAX_RELATIVE_PATH_LENGTH = MAX_TOTAL_PATH_LENGTH - MAX_LIBRARY_ROOT_LENGTH - 1; // 178
export const MAX_SEGMENT_LENGTH = 120;
