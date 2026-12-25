// What the add screen shows: a torrent's files grouped by season, album or folder, with the library name each would get.
import {parseTorrent, planPaths} from '../library/index.mjs';
import {AUDIO_EXTENSIONS, SUBTITLE_EXTENSIONS, VIDEO_EXTENSIONS} from '../library/constants.mjs';
import {isPadding} from './archive-seed.mjs';
import {ensureUniquePath, fitRelativePath, getExtension, getStem} from '../library/path-safety.mjs';

export const mediaTypes = ['movie', 'tv', 'music', 'other'];
const programs = new Set(['exe', 'msi', 'scr', 'bat', 'cmd', 'com', 'pif', 'ps1', 'vbs', 'js', 'jse', 'wsf', 'hta', 'lnk', 'url', 'reg', 'jar', 'dll', 'cpl', 'appx', 'msix']);
const pictures = new Set(['jpg', 'jpeg', 'png', 'webp']), albumCover = /^(?:cover|folder|front|album ?art)$/i;
export function kindOf(path) {
  const ext = getExtension(path);
  return VIDEO_EXTENSIONS.has(ext) ? 'video' : AUDIO_EXTENSIONS.has(ext) ? 'audio' : SUBTITLE_EXTENSIONS.has(ext) ? 'subtitle' : programs.has(ext) ? 'program' : pictures.has(ext) ? 'picture' : 'other';
}

/** The names the user may correct, by type. Empty values fall back to what the torrent's own name says. */
function metadataFrom(type, names) {
  const {title, year, artist} = names ?? {};
  const text = value => typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : undefined;
  const number = Number(year);
  return {title: text(title), artist: type === 'music' ? text(artist) : undefined, year: Number.isInteger(number) && number >= 1800 && number <= 2200 ? number : undefined};
}

/** Library paths for every file of a torrent (or only `chosen` ones), including files the sorter has no rule for. */
export function planLibrary({name, files}, type, names, chosen = null) {
  if (!mediaTypes.includes(type)) throw Error('Choose Movie, TV, Music or Other.');
  // Unchosen files are blanked, not dropped, so indexes stay the same and a lone film is not named "Part 1".
  const list = chosen && type === 'movie' ? files.map((file, index) => chosen.has(index) ? file : {path: '', length: 0}) : files;
  const parsed = parseTorrent({name, files: list}, type), paths = new Map();
  for (const {fileIndex, relativePath} of planPaths(parsed, list, {metadata: metadataFrom(type, names)})) if (list[fileIndex].path) paths.set(fileIndex, relativePath);
  const main = [...paths.values()][0] ?? planPaths({type: 'other', title: name}, [{path: 'x'}], {metadata: metadataFrom(type, names)})[0].relativePath;
  const base = main.split('/').slice(0, type === 'music' && paths.size ? 3 : type === 'movie' ? 1 : 2), used = new Set([...paths.values()].map(path => path.toLowerCase()));
  // An album's pictures belong beside its songs, not in "Other files".
  if (type === 'music') files.forEach((file, index) => {
    if (paths.has(index) || kindOf(file.path) !== 'picture' || (chosen && !chosen.has(index))) return;
    const folder = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/') + 1) : '';
    const song = files.findIndex((other, i) => paths.has(i) && kindOf(other.path) === 'audio' && other.path.startsWith(folder));
    if (song >= 0) paths.set(index, ensureUniquePath(fitRelativePath(paths.get(song).split('/').slice(0, -1).filter(part => !/^Disc \d+$/.test(part)), getStem(file.path), getExtension(file.path)), used));
  });
  files.forEach((file, index) => {
    if (!paths.has(index) && (!chosen || chosen.has(index))) paths.set(index, ensureUniquePath(fitRelativePath([...base, 'Other files'], getStem(file.path) || `File ${index + 1}`, getExtension(file.path)), used));
  });
  return {parsed, paths};
}

export function describeContents(torrent, type, names) {
  const {parsed, paths} = planLibrary(torrent, type, names), groups = new Map();
  const mains = torrent.files.map((file, index) => ({index, length: file.length, ext: getExtension(file.path)})).filter(({index}) => kindOf(torrent.files[index].path) === 'video' && !/\/(?:Extras|Other files)\//.test(paths.get(index)));
  // The same film in several formats: offer the largest, not all of them.
  const formats = type === 'movie' && mains.length > 1 && new Set(mains.map(item => item.ext)).size > 1 ? mains.reduce((a, b) => b.length > a.length ? b : a).index : null;
  torrent.files.forEach((file, index) => {
    if (isPadding(file.path)) return;
    const path = paths.get(index), parts = path.split('/'), folders = parts.slice(type === 'movie' ? 1 : 2, -1), kind = kindOf(file.path), aside = folders.some(folder => folder === 'Extras' || folder === 'Other files');
    const title = folders.join(' / ').replace(/^Season 00/, 'Specials').replace(/^Season 0/, 'Season ') || {movie: 'Film', tv: 'Episodes', music: 'Tracks', other: 'Files'}[type];
    if (!groups.has(title)) groups.set(title, {title, aside, files: []});
    groups.get(title).files.push({index, name: type === 'tv' || type === 'music' ? parts.at(-1) : file.path.split('/').at(-1), original: file.path, length: file.length, kind,
      chosen: file.length > 0 && kind !== 'program' && !aside && (type === 'other' || (kind !== 'other' && (kind !== 'picture' || (type === 'music' && albumCover.test(getStem(file.path)))))) && (formats === null || kind !== 'video' || index === formats)});
  });
  const order = new Intl.Collator('en', {numeric: true});
  const list = [...groups.values()].sort((a, b) => a.aside - b.aside || order.compare(a.title, b.title));
  if (type === 'tv' || type === 'music') for (const group of list) group.files.sort((a, b) => order.compare(a.name, b.name));
  const albums = parsed.albums ?? [];
  return {type, groups: list, folder: [...paths.values()][0]?.split('/').slice(0, -1).slice(0, 2).join('/') ?? '',
    names: type === 'music' ? {artist: names?.artist ?? albums[0]?.artist ?? '', ...(albums.length === 1 && {title: names?.title ?? albums[0].title ?? '', year: names?.year ?? albums[0].year ?? ''})}
      : {title: names?.title ?? parsed.title ?? '', ...(type === 'movie' && {year: names?.year ?? parsed.year ?? ''})}};
}
