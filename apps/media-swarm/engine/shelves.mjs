// Reads the library folders (Movies, TV, Music, Other) into titles: films, shows, albums and the rest. The folders are
// the source of truth, so files that were there before, or whose download was removed from the list, are shown too.
import {createHash} from 'node:crypto';
import {readdir, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {parseTorrent} from '../library/index.mjs';
import {kindOf} from './contents.mjs';

const sections = {Movies: 'movie', TV: 'tv', Music: 'music', Other: 'other'};
const maxEntries = 100000, maxDepth = 7;
const order = new Intl.Collator('en', {numeric: true});
export const idOf = text => createHash('sha1').update(text.toLowerCase()).digest('hex').slice(0, 16);
const stem = path => path.split('/').at(-1).replace(/\.[^.]*$/, '');
const playable = file => file.kind === 'video' || file.kind === 'audio';

/** Every media file and picture below the four library folders of `root`. Links and hidden folders are not followed. */
export async function scanRoot(root) {
  const found = [];
  let left = maxEntries;
  async function walk(path, depth) {
    const entries = await readdir(join(root, path), {withFileTypes: true}).catch(() => []), files = [];
    for (const entry of entries) {
      if (left-- <= 0) return;
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const child = `${path}/${entry.name}`;
      if (entry.isDirectory()) { if (depth < maxDepth) await walk(child, depth + 1); } else if (entry.isFile() && ['video', 'audio', 'picture'].includes(kindOf(child))) files.push(child);
    }
    for (let i = 0; i < files.length; i += 32) await Promise.all(files.slice(i, i + 32).map(async file => {
      const info = await stat(join(root, file)).catch(() => null);
      if (info) found.push({root, path: file, kind: kindOf(file), length: info.size, added: info.mtimeMs});
    }));
  }
  for (const section of Object.keys(sections)) await walk(section, 1);
  return found;
}

const splitYear = name => { const match = /^(.+) \((\d{4})\)$/.exec(name); return match ? {title: match[1], year: Number(match[2])} : null; };

/** Groups files ({root, path, kind, length, added, ...}) into titles with their files in playing order. */
export function buildTitles(files) {
  const groups = new Map();
  for (const file of files) {
    const [section, ...rest] = file.path.split('/'), type = sections[Object.keys(sections).find(name => name.toLowerCase() === section.toLowerCase())];
    if (!type || !rest.length) continue;
    // A loose film or episode is a title of its own; a loose song belongs to its artist.
    const folder = type === 'music' ? rest.slice(0, Math.min(2, rest.length - 1)) : rest.length > 1 ? [rest[0]] : [stem(rest[0])];
    const key = [section, ...folder].join('/');
    if (!groups.has(key.toLowerCase())) groups.set(key.toLowerCase(), {key, type, folder, loose: type !== 'music' && rest.length === 1, files: []});
    groups.get(key.toLowerCase()).files.push(file);
  }
  const titles = [];
  for (const {key, type, folder, loose, files: all} of groups.values()) {
    const media = all.filter(playable).sort((a, b) => order.compare(a.path, b.path));
    if (!media.length) continue;
    const base = loose ? key.lastIndexOf('/') + 1 : key.length + 1;
    const details = type === 'music' ? album(folder, media, base) : type === 'other' ? {title: folder[0], groups: [{title: 'Files', files: media.map(file => ({...file, name: stem(file.path)}))}]}
      : (type === 'movie' ? film : show)(folder[0], media, base);
    for (const group of details.groups) for (const file of group.files) file.id = idOf(file.root + '/' + file.path);
    titles.push({id: idOf(key), key: key.toLowerCase(), folder: loose ? key.split('/')[0] : key, root: media[0].root, type, year: null, artist: null, ...details, added: Math.max(...media.map(file => file.added)),
      pictures: all.filter(file => file.kind === 'picture')});
  }
  return titles;
}

function parse(folder, media, base, type) { return parseTorrent({name: folder, files: media.map(file => ({path: file.path.slice(base), length: file.length}))}, type); }
function withExtras(groups, media) {
  const used = new Set(groups.flatMap(group => group.files.map(file => file.path))), rest = media.filter(file => !used.has(file.path));
  return [...groups, ...(rest.length ? [{title: 'Extras', extra: true, files: rest.map(file => ({...file, name: stem(file.path)}))}] : [])].filter(group => group.files.length);
}

function film(folder, media, base) {
  const parsed = parse(folder, media, base, 'movie'), extras = new Set(parsed.extras), named = splitYear(folder) ?? {title: parsed.title || folder, year: parsed.year};
  let main = media.filter((file, index) => file.kind === 'video' && !extras.has(index));
  if (!main.length) main = [media.reduce((a, b) => b.length > a.length ? b : a)];
  return {...named, groups: withExtras([{title: main.length > 1 ? 'Parts' : 'Film', files: main.map((file, i) => ({...file, name: main.length > 1 ? `Part ${i + 1}` : named.title}))}], media)};
}

function show(folder, media, base) {
  const parsed = parse(folder, media, base, 'tv'), named = splitYear(folder);
  const seasons = parsed.seasons.map(season => ({season: season.number, title: season.number === 0 ? 'Specials' : season.number === null ? 'Episodes' : `Season ${season.number}`,
    files: season.episodes.map(episode => ({...media[episode.fileIndex], season: season.number, number: episode.number, endNumber: episode.endNumber, airDate: episode.airDate ?? null, episodeTitle: episode.title ?? null}))
      .sort((a, b) => (a.number ?? 1e9) - (b.number ?? 1e9) || order.compare(a.path, b.path))}))
    // Specials come after the real seasons, so they never interrupt "next episode".
    .sort((a, b) => (a.season === 0) - (b.season === 0) || (a.season ?? 0) - (b.season ?? 0));
  for (const season of seasons) for (const file of season.files) file.name = file.episodeTitle ?? file.airDate ?? (file.number === null ? stem(file.path) : `Episode ${file.number}`);
  return {title: named?.title ?? (parsed.title || folder), year: named?.year ?? null, groups: withExtras(seasons, media)};
}

function album([artist, name], media, base) {
  const named = name ? splitYear(name) ?? {title: name, year: null} : {title: 'Other songs', year: null}, discs = new Map();
  for (const file of media) {
    const inner = file.path.slice(base).split('/'), disc = inner.length > 1 ? inner[0].replace(/^Disc 0?/, 'Disc ') : 'Tracks', track = /^(\d{1,3})(?: - |[. ]+)(.+)$/.exec(stem(file.path));
    if (!discs.has(disc)) discs.set(disc, {title: disc, extra: disc === 'Extras', files: []});
    discs.get(disc).files.push({...file, number: track ? Number(track[1]) : null, name: track ? track[2] : stem(file.path)});
  }
  return {...named, artist: artist ?? 'Unknown artist', groups: [...discs.values()].sort((a, b) => a.extra - b.extra)};
}

/** The film, or the episodes of a show, in playing order: what "continue watching" steps through. */
export const mainFiles = title => title.groups.filter(group => !group.extra && group.season !== 0).flatMap(group => group.files).filter(file => file.kind === 'video');
