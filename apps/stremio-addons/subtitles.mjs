// Subtitle files of any encoding and format as plain cues: [{start, end, text}] in seconds. The player draws them itself,
// so nothing in a file can reach the page as markup.
import {gunzipSync} from 'node:zlib';

// Old files do not say how they were written; the language is the best clue.
const encodings = {ara: 'windows-1256', per: 'windows-1256', fas: 'windows-1256', urd: 'windows-1256', rus: 'windows-1251', ukr: 'windows-1251', bul: 'windows-1251', srp: 'windows-1251', mkd: 'windows-1251', mac: 'windows-1251', bel: 'windows-1251',
  gre: 'windows-1253', ell: 'windows-1253', heb: 'windows-1255', tur: 'windows-1254', pol: 'windows-1250', cze: 'windows-1250', ces: 'windows-1250', slo: 'windows-1250', slk: 'windows-1250', slv: 'windows-1250', hun: 'windows-1250', rum: 'windows-1250', ron: 'windows-1250', hrv: 'windows-1250', bos: 'windows-1250',
  lit: 'windows-1257', lav: 'windows-1257', est: 'windows-1257', vie: 'windows-1258', tha: 'windows-874', jpn: 'shift_jis', kor: 'euc-kr', chi: 'gb18030', zho: 'gb18030', zht: 'big5'};
const twoLetters = {ar: 'ara', fa: 'per', ru: 'rus', uk: 'ukr', bg: 'bul', sr: 'srp', mk: 'mkd', el: 'ell', he: 'heb', tr: 'tur', pl: 'pol', cs: 'cze', sk: 'slk', sl: 'slv', hu: 'hun', ro: 'rum', hr: 'hrv', bs: 'bos', lt: 'lit', lv: 'lav', et: 'est', vi: 'vie', th: 'tha', ja: 'jpn', ko: 'kor', zh: 'chi'};

export function decodeText(bytes, language = '') {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes, {maxOutputLength: 32 * 1024 * 1024});
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', {fatal: true}).decode(bytes); } catch { /* an older encoding */ }
  const code = language.toLowerCase().split(/[-_ ]/)[0];
  return new TextDecoder(encodings[twoLetters[code] ?? code] ?? 'windows-1252').decode(bytes);
}

const seconds = text => { const [rest, part = '0'] = text.trim().split(/[.,]/); return rest.split(':').reduce((sum, value) => sum * 60 + Number(value), 0) + Number('0.' + part); };
const entities = {amp: '&', lt: '<', gt: '>', nbsp: ' ', quot: '"', apos: "'", lrm: '', rlm: ''};
const plain = text => text.replace(/\{\\[^}]*\}/g, '').replace(/<\/?[a-z][^>]*>|<\d[\d:.]*>/gi, '').replace(/&(amp|lt|gt|nbsp|quot|apos|lrm|rlm);/g, (_, name) => entities[name]).split('\n').map(line => line.trim()).filter(Boolean).join('\n');

function fromAss(text) {
  const cues = [];
  let columns = null, events = false;
  for (const line of text.split('\n')) {
    if (/^\s*\[/.test(line)) { events = /^\s*\[events\]/i.test(line); continue; }
    if (!events) continue;
    if (/^format:/i.test(line)) columns = line.slice(7).split(',').map(name => name.trim().toLowerCase());
    if (!columns || !/^dialogue:/i.test(line)) continue;
    const parts = line.slice(9).split(','), values = [...parts.slice(0, columns.length - 1), parts.slice(columns.length - 1).join(',')], field = name => values[columns.indexOf(name)] ?? '';
    // Lines that draw shapes hold coordinates, not words.
    if (!/\{[^}]*\\p[1-9]/.test(field('text'))) cues.push({start: seconds(field('start')), end: seconds(field('end')), text: plain(field('text').replace(/\\N|\\n/g, '\n').replace(/\\h/g, ' '))});
  }
  return cues;
}
/** Files written frame by frame: {100}{180}First line|second line */
function fromFrames(text) {
  const rows = [...text.matchAll(/^\{(\d+)\}\{(\d+)\}(.*)$/gm)], given = Number(rows[0]?.[1]) <= 1 ? Number(rows[0][3].replace(',', '.')) : NaN, rate = given >= 10 && given <= 120 ? given : 23.976;
  return rows.slice(Number.isNaN(given) ? 0 : 1).map(([, from, to, words]) => ({start: from / rate, end: to / rate, text: plain(words.replace(/\{[^}]*\}/g, '').replace(/\|/g, '\n'))}));
}
function fromBlocks(text) {
  const time = /^\s*((?:\d+:)?\d+:\d+(?:[.,]\d+)?)\s*-->\s*((?:\d+:)?\d+:\d+(?:[.,]\d+)?)/, cues = [], lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const match = time.exec(lines[i]);
    if (!match) continue;
    const words = [];
    // Some files leave out the empty line between cues, so a new time ends one too, along with the number above it.
    while (i + 1 < lines.length && lines[i + 1].trim() && !time.test(lines[i + 1])) words.push(lines[++i]);
    if (time.test(lines[i + 1] ?? '') && /^\s*\d+\s*$/.test(words.at(-1) ?? '')) words.pop();
    cues.push({start: seconds(match[1]), end: seconds(match[2]), text: plain(words.join('\n'))});
  }
  return cues;
}

export function readCues(bytes, language) {
  const text = decodeText(bytes, language).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const cues = (/^\s*\[(?:script info|v4\+? styles|events)\]/im.test(text) ? fromAss(text) : /^\s*\{\d+\}\{\d+\}/.test(text) ? fromFrames(text) : fromBlocks(text))
    .filter(cue => cue.text && Number.isFinite(cue.start) && cue.end > cue.start).slice(0, 20000).sort((a, b) => a.start - b.start);
  if (!cues.length) throw Error('That subtitle file is empty or in a format Media Swarm does not know.');
  return cues;
}
