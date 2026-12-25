// What an add-on says it can do, checked and brought into one form: older manifests write the same things in other ways.
import {webUrl} from './address.mjs';

const text = (value, max) => typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\s+/g, ' ').trim().slice(0, max) : '';
const texts = (value, max = 200) => (Array.isArray(value) ? value : []).filter(item => typeof item === 'string' && item).slice(0, max);
const resources = new Set(['catalog', 'meta', 'stream', 'subtitles', 'addon_catalog']);

function extrasOf(catalog) {
  const required = new Set(texts(catalog.extraRequired)), found = new Map();
  for (const name of [...texts(catalog.extraSupported), ...required]) found.set(name, {name, required: required.has(name), options: name === 'genre' ? texts(catalog.genres, 500) : []});
  for (const extra of Array.isArray(catalog.extra) ? catalog.extra : []) {
    if (typeof extra === 'string') found.set(extra, {name: extra, required: false, options: []});
    else if (typeof extra?.name === 'string') found.set(extra.name, {name: extra.name, required: extra.isRequired === true, options: (Array.isArray(extra.options) ? extra.options : []).filter(option => ['string', 'number'].includes(typeof option)).map(String).slice(0, 500)});
  }
  return [...found.values()];
}
const catalogOf = item => ({type: item.type, id: item.id, name: text(item.name, 100) || text(item.id, 100), extra: extrasOf(item)});
const catalogsOf = list => (Array.isArray(list) ? list : []).filter(item => typeof item?.type === 'string' && item.type && typeof item.id === 'string' && item.id).slice(0, 300).map(catalogOf);

export function readManifest(input, url) {
  if (!input || typeof input !== 'object' || typeof input.id !== 'string' || !input.id || !text(input.name, 100) || !Array.isArray(input.resources)) throw Error('There is no Stremio add-on at that address.');
  const types = texts(input.types), prefixes = Array.isArray(input.idPrefixes) ? texts(input.idPrefixes) : null, hints = input.behaviorHints ?? {};
  const offered = input.resources.map(item => typeof item === 'string' ? {name: item, types, prefixes}
    : {name: item?.name, types: Array.isArray(item?.types) ? texts(item.types) : types, prefixes: Array.isArray(item?.idPrefixes) ? texts(item.idPrefixes) : Array.isArray(item?.types) ? null : prefixes});
  return {
    id: input.id.slice(0, 200), name: text(input.name, 100), version: text(input.version, 40), description: text(input.description, 600), logo: webUrl(input.logo, url), types,
    resources: offered.filter(item => resources.has(item.name)), catalogs: catalogsOf(input.catalogs), addonCatalogs: catalogsOf(input.addonCatalogs),
    // These two would send what the user watches to the add-on. Media Swarm never does.
    wantsHistory: offered.some(item => item.name === 'player' || item.name === 'library'),
    adult: hints.adult === true, p2p: hints.p2p === true, configurable: hints.configurable === true || hints.configurationRequired === true, needsSetup: hints.configurationRequired === true
  };
}

/** Whether the add-on wants to be asked for this. An empty prefix list means the same as none. */
export function answers(manifest, resource, type, id) {
  return manifest.resources.some(item => item.name === resource && item.types.includes(type) && (!item.prefixes?.length || item.prefixes.some(prefix => id.startsWith(prefix))));
}

/** Catalogues that can be browsed without typing anything: [{type, id, name, genres, needsGenre, pages}]. */
export function browsable({catalogs}) {
  return catalogs.filter(({extra}) => extra.every(item => !item.required || (item.name === 'genre' && item.options.length))).map(({type, id, name, extra}) => {
    const genre = extra.find(item => item.name === 'genre');
    return {type, id, name, genres: genre?.options ?? [], needsGenre: genre?.required === true, pages: extra.some(item => item.name === 'skip')};
  });
}
export const searchable = ({catalogs}) => catalogs.filter(({extra}) => extra.some(item => item.name === 'search') && extra.every(item => !item.required || item.name === 'search'));
