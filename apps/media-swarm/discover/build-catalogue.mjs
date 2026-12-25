// Rebuilds catalogue.json, the films Discover may offer from the Internet Archive. Run by hand before a release:
//   node apps/media-swarm/discover/build-catalogue.mjs
// An uploader's "public domain" label is not enough, as many commercial films carry a false one. A film is listed when
// Wikidata records it as public domain in the United States, and either it is old enough for that to be certain (95 full
// years) or it is an American film whose upload carries the label too. Wikidata is CC0. `doubtful` was read by hand.
import {readFile, writeFile} from 'node:fs/promises';

const certain = new Date().getFullYear() - 96, latest = 1977; // later films needed no notice or renewal to stay protected
const doubtful = new Set(JSON.parse(await readFile(new URL('./hand-picked.json', import.meta.url), 'utf8')).doubtful.map(entry => entry.imdb));
const headers = {'user-agent': 'MediaSwarm/0.1'}, wait = ms => new Promise(done => setTimeout(done, ms));
async function retry(task) { for (let i = 1; ; i++) try { return await task(); } catch (error) { if (i === 4) throw error; await wait(1500 * i); } }
async function pool(list, size, task) { const out = []; let next = 0; await Promise.all(Array.from({length: size}, async () => { while (next < list.length) { const i = next++; out[i] = await task(list[i]); } })); return out; }
const wikidata = query => retry(async () => {
  const response = await fetch('https://query.wikidata.org/sparql', {method: 'POST', signal: AbortSignal.timeout(58000), headers: {...headers, accept: 'application/sparql-results+json', 'content-type': 'application/sparql-query'}, body: query});
  if (!response.ok) throw Error('Wikidata answered with ' + response.status);
  return (await response.json()).results.bindings.map(row => Object.fromEntries(Object.entries(row).map(([key, {value}]) => [key, value.replace('http://www.wikidata.org/entity/', '')])));
});
const archive = query => retry(async () => {
  const url = new URL('https://archive.org/advancedsearch.php');
  for (const [key, value] of [['q', query], ['rows', '100'], ['output', 'json'], ...['identifier', 'licenseurl', 'downloads'].map(name => ['fl[]', name])]) url.searchParams.append(key, value);
  const {response} = JSON.parse(await (await fetch(url, {headers, signal: AbortSignal.timeout(30000)})).text());
  if (!response) throw Error('The Internet Archive gave no answer.');
  return response.docs;
});

const uploads = await wikidata('SELECT DISTINCT ?film ?upload ?imdb WHERE { ?film wdt:P724 ?upload ; wdt:P6216 wd:Q19652 ; wdt:P345 ?imdb . }');
const films = new Map();
for (const {film, upload, imdb} of uploads) if (/^tt\d+$/.test(imdb)) { if (!films.has(film)) films.set(film, {imdb, uploads: new Set()}); films.get(film).uploads.add(upload); }
const ids = [...films.keys()], batches = Array.from({length: Math.ceil(ids.length / 300)}, (_, i) => 'VALUES ?film { ' + ids.slice(i * 300, i * 300 + 300).map(id => 'wd:' + id).join(' ') + ' }');
await pool(batches, 3, async batch => {
  for (const row of await wikidata(`SELECT ?film (SAMPLE(?label) AS ?title) (MIN(YEAR(?date)) AS ?year) (SAMPLE(?links) AS ?fame) (MIN(?length) AS ?minutes) WHERE { ${batch} ?film wdt:P577 ?date ; wikibase:sitelinks ?links ; rdfs:label ?label . FILTER(LANG(?label) = 'en') OPTIONAL { ?film wdt:P2047 ?length } } GROUP BY ?film`)) Object.assign(films.get(row.film), {title: row.title, year: Number(row.year), fame: Number(row.fame), minutes: Math.round(Number(row.minutes)) || null});
  for (const row of await wikidata(`SELECT DISTINCT ?film ?place WHERE { ${batch} ?film p:P6216 ?law . ?law ps:P6216 wd:Q19652 . OPTIONAL { ?law pq:P1001 ?place } }`)) if (!row.place || row.place === 'Q30') films.get(row.film).free = true;
  for (const row of await wikidata(`SELECT ?film (GROUP_CONCAT(DISTINCT ?name ; separator = '|') AS ?genres) WHERE { ${batch} ?film wdt:P136 ?genre . ?genre rdfs:label ?name . FILTER(LANG(?name) = 'en') } GROUP BY ?film`)) films.get(row.film).genres = row.genres;
  for (const row of await wikidata(`SELECT DISTINCT ?film WHERE { ${batch} ?film wdt:P495 wd:Q30 }`)) films.get(row.film).american = true;
});

// Uploads that still exist and have a torrent.
const names = [...new Set([...films.values()].flatMap(film => [...film.uploads]))].filter(name => /^[\w.-]+$/.test(name)), known = new Map();
await pool(Array.from({length: Math.ceil(names.length / 40)}, (_, i) => names.slice(i * 40, i * 40 + 40)), 3, async part => {
  for (const item of await archive(`mediatype:movies AND format:"Archive BitTorrent" AND NOT collection:stream_only AND identifier:(${part.map(name => `"${name}"`).join(' OR ')})`)) known.set(item.identifier, item);
});

const kinds = {horror: /horror|zombie|ghost|monster/, 'science fiction': /science fiction/, comedy: /comedy|slapstick/, western: /western/, crime: /crime|noir|mystery|thriller/, animation: /anima|cartoon/, documentary: /documentary|propaganda/, romance: /romance|romantic/, adventure: /adventure|action|swashbuckler/, war: /war film/, musical: /musical/};
const listed = [];
for (const film of films.values()) {
  const old = film.year <= certain;
  if (!film.free || !film.title || film.year > latest || doubtful.has(film.imdb) || (!old && !film.american)) continue;
  const from = [...film.uploads].map(name => known.get(name)).filter(item => item && (old || /publicdomain/.test(item.licenseurl ?? ''))).sort((a, b) => (b.downloads ?? 0) - (a.downloads ?? 0)).slice(0, 4).map(item => item.identifier);
  if (from.length) listed.push({imdb: film.imdb, title: film.title, year: film.year, ...(film.minutes && {minutes: film.minutes}), fame: film.fame, genres: Object.keys(kinds).filter(kind => kinds[kind].test((film.genres ?? '').toLowerCase())), archive: from});
}
listed.sort((a, b) => b.fame - a.fame || a.title.localeCompare(b.title));
await writeFile(new URL('./catalogue.json', import.meta.url), '[\n' + listed.map(film => JSON.stringify(film)).join(',\n') + '\n]\n');
console.log(`${listed.length} films, ${listed.filter(film => film.year > certain).length} of them from after ${certain}`);
