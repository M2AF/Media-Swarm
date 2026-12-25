// Discover: one search over sources that may be shared freely. Films come from a checked catalogue (see
// ../discover/build-catalogue.mjs) and a hand-picked list of open films, shows from a list of named series, concerts from
// the Internet Archive's live music collection, where artists allow it, and albums from its net labels, under Creative
// Commons. Other titles are found by name only, to point to where they can be watched.
import {copyFile, readFile, readdir, stat, unlink, writeFile, mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {AUDIO_EXTENSIONS} from '../library/constants.mjs';
import {ensureUniquePath, fitRelativePath, getExtension, getStem} from '../library/path-safety.mjs';
import {Archive, filmFiles, isWave, musicFormats, recording, words} from './archive.mjs';
import {imageType, normal} from './artwork.mjs';
import {describeContents} from './contents.mjs';
import {releaseRange} from './playback.mjs';
import {idOf} from './shelves.mjs';
import {cleanMusicQuery, TorrentSources} from './sources.mjs';
import {fetchTorrent} from './torrent-id.mjs';
import {readJson, writeJson} from './watch.mjs';

const day = 24 * 60 * 60 * 1000, feedTtl = 6 * 60 * 60 * 1000, maxPictures = 3000, inRow = 18, maxShelf = 60;
const publicDomain = 'licenseurl:*publicdomain*';
const live = 'mediatype:etree', netlabels = 'mediatype:audio AND collection:netlabels AND licenseurl:*creativecommons.org*';
const shelfGenres = [['Comedy', 'comedy'], ['Horror', 'horror'], ['Crime and mystery', 'crime'], ['Westerns', 'western'], ['Science fiction', 'science fiction'], ['Animation', 'animation'], ['Romance', 'romance'], ['Documentary', 'documentary']];
const order = new Intl.Collator('en', {numeric: true});
const pad = number => String(number).padStart(2, '0');
const queryWords = (field, list) => list.map(word => `${field}:(${word})`).join(' AND ');

/** 'Grateful Dead Live at Barton Hall, Cornell University on 1977-05-08' -> 'Barton Hall, Cornell University' */
export function venueOf({title, creator}) {
  const match = /\blive (?:at|in|on) (.+?)(?: on \d{4}-\d\d-\d\d)?$/i.exec(title);
  return match ? match[1].trim() : title.replace(creator, '').replace(/^[\s:,-]+|\s+on \d{4}-\d\d-\d\d$/g, '').trim() || title;
}
/** Season, episode and name from an upload's title, checked against the show's own episode names {'1:2': name}. */
export function episodeFrom(title, show, names = {}) {
  let rest = title.replace(/[“”"]|''/g, ' ').replace(/\s+/g, ' ');
  const found = /\bs(?:eason)?\s*0?(\d{1,2})\s*[, ]*\s*(?:e|ep|episode)\.?\s*0?(\d{1,3})\b/i.exec(rest) ?? /\b(\d{1,2})x(\d{2,3})\b/i.exec(rest);
  if (found) { const key = `${Number(found[1])}:${Number(found[2])}`; return {season: Number(found[1]), number: Number(found[2]), name: names[key] ?? null}; }
  const plain = normal(rest), best = Object.entries(names).filter(([key, name]) => !key.startsWith('0:') && normal(name).length > 4 && plain.includes(normal(name))).sort((a, b) => normal(b[1]).length - normal(a[1]).length)[0];
  if (best) { const [season, number] = best[0].split(':').map(Number); return {season, number, name: best[1]}; }
  for (const word of [show.title, show.find ?? '']) if (word) rest = rest.replace(new RegExp(word.replace(/[^\p{L}\p{N} ]/gu, '.?').replace(/^The /, '(?:the )?'), 'i'), ' ');
  return {season: null, number: null, name: rest.replace(/^[\s:,.–-]+|[\s:,–-]+$/g, '').replace(/\s+/g, ' ') || title};
}

export class Discover {
  constructor({data, downloads, collection, sources, fetcher = fetch, archive = new Archive({fetcher}), torrent = url => fetchTorrent(url), torrentSources = new TorrentSources({data, fetcher}), soulseek = null}) {
    Object.assign(this, {downloads, collection, sources, fetcher, archive, torrent, torrentSources, soulseek, folder: join(data, 'discover'), tempMusicDir: join(data, 'soulseek-temp'), saved: join(data, 'discover.json'), savedFeed: join(data, 'discover-feed.json'), savedMusicFeed: join(data, 'discover-music-feed.json')});
    this.entries = new Map(); this.pictures = new Map(); this.versions = new Map(); this.torrents = new Map(); this.soulseekTracks = new Map();
  }
  async load() {
    await this.torrentSources.load();
    const read = async name => JSON.parse(await readFile(new URL('../discover/' + name, import.meta.url), 'utf8'));
    const [catalogue, picked] = await Promise.all([read('catalogue.json'), read('hand-picked.json')]);
    const idFor = item => item.imdb ?? 'title-' + idOf(item.title + item.year), taken = new Set([...picked.films, ...picked.classics].map(idFor));
    this.films = [...picked.films.map(film => ({...film, open: true, fame: 0})), ...picked.classics, ...catalogue.filter(film => !taken.has(film.imdb))].map(film => ({...film, id: idFor(film), type: 'movie', key: normal(film.title)}));
    this.films.sort((a, b) => b.fame - a.fame);
    this.shows = picked.shows.map(show => ({...show, id: idFor(show), type: 'tv', key: normal(show.title)}));
    for (const entry of [...this.films, ...this.shows]) this.entries.set(entry.id, entry);
    await mkdir(this.folder, {recursive: true});
    const old = await readdir(this.folder).catch(() => []);
    if (old.length > maxPictures) await Promise.all(old.slice(0, old.length - maxPictures / 2).map(name => unlink(join(this.folder, name)).catch(() => {})));
  }
  entry(id) { const entry = this.entries.get(id); if (!entry) throw Error('Search again to open that.'); return entry; }
  card({id, type, title, year, artist = null, date = null, elsewhere = false}) { return {id, type, title, year: year ?? null, artist, date, elsewhere}; }
  keep(entry) {
    // Found titles are remembered while the app runs; the oldest go first when there are very many.
    if (!this.entries.has(entry.id) && this.entries.size > this.films.length + this.shows.length + 2000) for (const [id, old] of this.entries) if (old.found) { this.entries.delete(id); break; }
    this.entries.set(entry.id, {...entry, found: true});
    return this.card(entry);
  }

  // ---- Browsing ----
  home() {
    // The oldest films are scenes of a few seconds. Each shelf starts with films no other one starts with.
    const used = new Set(), films = this.films.filter(film => film.year > 1901 && !(film.minutes < 5)), silent = films.filter(film => film.year < 1929);
    const pick = list => {
      const first = list.filter(film => !used.has(film.id)).slice(0, inRow);
      for (const film of first) used.add(film.id);
      return [...first, ...list.filter(film => !first.includes(film)).slice(0, maxShelf - first.length)].map(film => this.card(film));
    };
    const talkies = films.filter(film => !film.open && film.year >= 1929);
    return [{title: 'Classics', cards: pick(talkies)}, {title: 'Open films', about: 'Made to be shared by the people who made them', cards: pick(films.filter(film => film.open))}, {title: 'Classic TV', cards: this.shows.map(show => this.card(show))},
      {title: 'Silent era', cards: pick(silent)}, ...shelfGenres.map(([title, genre]) => ({title, cards: pick(films.filter(film => film.genres.includes(genre)))}))].filter(shelf => shelf.cards.length > 3);
  }
  /** Stremio-style live feed shelves (Popular / New / Featured movies & TV + genre + pagination + custom torrent sites). */
  async homeFeed({sort = 'top', genre = ''} = {}) {
    if (!this.torrentSources.hasActiveSources()) return [];
    const catalog = ['top', 'year', 'imdbRating'].includes(sort) ? sort : 'top';
    const cleanGenre = typeof genre === 'string' ? genre.trim().slice(0, 40) : '';
    const label = {top: 'Popular', year: 'New', imdbRating: 'Featured'}[catalog];
    const cacheKey = `${catalog}|${cleanGenre}`;
    this.feedCaches ??= new Map();
    if (cacheKey === 'top|' && !this.feedCaches.has(cacheKey)) {
      const disk = await readJson(this.savedFeed).catch(() => null);
      if (disk?.movies?.length || disk?.shows?.length) this.feedCaches.set(cacheKey, disk);
    }
    const cached = this.feedCaches.get(cacheKey);
    const useCache = cached && (Date.now() - cached.at < feedTtl) && (cached.movies?.length || cached.shows?.length);
    const catalogTask = useCache ? Promise.resolve(cached) : (async () => {
      const [movies, shows] = await Promise.all([
        this.sources.catalog('movie', catalog, {genre: cleanGenre}).catch(() => []),
        this.sources.catalog('tv', catalog, {genre: cleanGenre}).catch(() => [])
      ]);
      if (movies.length || shows.length) {
        const entry = {at: Date.now(), movies, shows};
        this.feedCaches.set(cacheKey, entry);
        if (cacheKey === 'top|') await writeJson(this.savedFeed, entry).catch(() => {});
        return entry;
      }
      // If live fetch failed transiently, fall back to any stale disk cache rather than showing nothing.
      return cached ?? {at: 0, movies: [], shows: []};
    })();
    const [data, customShelves] = await Promise.all([catalogTask, this.torrentSources.browseCustom().catch(() => [])]);

    const shelves = [];
    const toCards = (list, type) => {
      const seen = new Set();
      return (list ?? []).filter(item => item?.id && !seen.has(item.id)).map(item => {
        seen.add(item.id);
        return this.keep({id: item.id, imdb: item.id, type, title: item.name, year: item.year, fromSources: true});
      });
    };

    const genrePrefix = cleanGenre ? `${cleanGenre} ` : '';
    const movies = toCards(data.movies, 'movie');
    if (movies.length) shelves.push({title: `${label} ${genrePrefix}movies`, type: 'movie', fromSources: true, catalog, genre: cleanGenre, hasMore: movies.length >= 40, nextSkip: movies.length, about: 'Stream or download via your active torrent sources', cards: movies});
    const shows = toCards(data.shows, 'tv');
    if (shows.length) shelves.push({title: `${label} ${genrePrefix}TV shows`, type: 'tv', fromSources: true, catalog, genre: cleanGenre, hasMore: shows.length >= 40, nextSkip: shows.length, about: 'Pick any episode to find torrents', cards: shows});

    for (const custom of customShelves) {
      const cards = custom.items.slice(0, 36).map(item => this.keep({
        id: 'direct-' + idOf((item.infoHash ?? item.torrentUrl ?? item.title) + '|' + item.source),
        type: 'other',
        title: item.title,
        year: null,
        artist: [item.quality, item.seeders !== null ? `${item.seeders} seeders` : null].filter(Boolean).join(' · ') || item.source,
        directTorrent: item
      }));
      if (cards.length) shelves.push({title: `Latest from ${custom.source}`, type: 'other', fromSources: true, customSite: true, cards});
    }

    return shelves;
  }
  /** Loads the next page of movies or TV shows for the Discover grid. */
  async feedMore({type = 'movie', sort = 'top', genre = '', skip = 50} = {}) {
    if (!this.torrentSources.hasActiveSources()) return {cards: [], hasMore: false, nextSkip: skip};
    const catalog = ['top', 'year', 'imdbRating'].includes(sort) ? sort : 'top';
    const cleanGenre = typeof genre === 'string' ? genre.trim().slice(0, 40) : '';
    const offset = Math.max(0, Math.floor(Number(skip) || 0));
    const list = await this.sources.catalog(type === 'tv' ? 'tv' : 'movie', catalog, {genre: cleanGenre, skip: offset}).catch(() => []);
    const cards = list.map(item => this.keep({id: item.id, imdb: item.id, type: type === 'tv' ? 'tv' : 'movie', title: item.name, year: item.year, fromSources: true}));
    return {cards, hasMore: cards.length >= 40, nextSkip: offset + cards.length};
  }
  /** Fetch albums with cover art from Deezer's public API (Cinemeta-style music catalog: chart, new releases, and genres). */
  async browseDeezerCatalog({sort = 'top', genreId = 0, index = 0, limit = 50} = {}) {
    const g = Number.isInteger(Number(genreId)) && Number(genreId) >= 0 ? Number(genreId) : 0;
    const offset = Math.max(0, Math.floor(Number(index) || 0));
    const url = sort === 'year'
      ? `https://api.deezer.com/editorial/${g}/releases?limit=${limit}&index=${offset}`
      : `https://api.deezer.com/chart/${g}/albums?limit=${limit}&index=${offset}`;
    const res = await this.fetcher(url, {signal: AbortSignal.timeout(15000)});
    if (!res.ok) return [];
    const data = await res.json();
    const seen = new Set();
    return (data?.data ?? []).filter(a => a?.title && a?.artist?.name).map(a => ({
      id: 'dz-album-' + a.id,
      deezerId: Number(a.id),
      type: 'music',
      title: String(a.title).trim(),
      artist: String(a.artist.name).trim(),
      year: /^\d{4}/.test(String(a.release_date ?? '')) ? Number(String(a.release_date).slice(0, 4)) : null,
      genres: [],
      artworkUrl: (typeof a.cover_big === 'string' && a.cover_big.startsWith('https://')) ? a.cover_big : (typeof a.cover_xl === 'string' && a.cover_xl.startsWith('https://') ? a.cover_xl : null),
      fromSources: true
    })).filter(item => { if (seen.has(item.id)) return false; seen.add(item.id); return true; });
  }

  /** Fetch full album details (tracklist with durations, release year, label, genres) from Deezer. */
  async describeDeezerAlbum(deezerId) {
    if (!deezerId) return null;
    const res = await this.fetcher(`https://api.deezer.com/album/${encodeURIComponent(deezerId)}`, {signal: AbortSignal.timeout(12000)});
    if (!res.ok) return null;
    const a = await res.json();
    if (!a || a.error) return null;
    const tracks = (a.tracks?.data ?? []).map(t => ({title: String(t.title ?? '').trim(), seconds: Number(t.duration) || null})).filter(t => t.title);
    const genres = (a.genres?.data ?? []).map(g => String(g.name ?? '').trim()).filter(Boolean);
    const year = /^\d{4}/.test(String(a.release_date ?? '')) ? Number(String(a.release_date).slice(0, 4)) : null;
    const overview = [a.label ? `Label: ${a.label}` : null, a.nb_tracks ? `${a.nb_tracks} tracks` : null].filter(Boolean).join(' · ') || null;
    return {tracks: tracks.length ? tracks : null, genres, year, overview};
  }

  /** Fetch top chart albums with artwork from Apple Music RSS (free, no key). */
  async browseMusicCatalog() {
    const res = await this.fetcher('https://rss.applemarketingtools.com/api/v2/us/music/most-played/50/albums.json', {signal: AbortSignal.timeout(15000)});
    if (!res.ok) return [];
    const data = await res.json();
    return (data?.feed?.results ?? []).filter(a => a?.name && a?.artistName).map(a => ({
      id: 'ms-album-' + idOf(`${a.artistName}|${a.name}`),
      type: 'music',
      title: String(a.name).trim(),
      artist: String(a.artistName).trim(),
      year: /^\d{4}/.test(String(a.releaseDate ?? '')) ? Number(String(a.releaseDate).slice(0, 4)) : null,
      genres: (a.genres ?? []).map(g => g?.name).filter(g => g && g !== 'Music'),
      artworkUrl: typeof a.artworkUrl100 === 'string' && a.artworkUrl100.startsWith('https://') ? a.artworkUrl100.replace(/\/\d+x\d+bb\./, '/600x600bb.') : null,
      fromSources: true
    }));
  }

  /** Search albums with artwork via Deezer + iTunes Search API (free, no key). */
  async searchMusicCatalog(query) {
    const [dz, itunes] = await Promise.all([
      (async () => {
        try {
          const res = await this.fetcher(`https://api.deezer.com/search/album?q=${encodeURIComponent(query)}&limit=24`, {signal: AbortSignal.timeout(15000)});
          if (!res.ok) return [];
          const data = await res.json();
          return (data?.data ?? []).filter(a => a?.title && a?.artist?.name).map(a => ({
            id: 'dz-album-' + a.id,
            deezerId: Number(a.id),
            type: 'music',
            title: String(a.title).trim(),
            artist: String(a.artist.name).trim(),
            year: null,
            genres: [],
            artworkUrl: (typeof a.cover_big === 'string' && a.cover_big.startsWith('https://')) ? a.cover_big : null,
            fromSources: true
          }));
        } catch { return []; }
      })(),
      (async () => {
        try {
          const res = await this.fetcher(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=album&limit=18`, {signal: AbortSignal.timeout(15000)});
          if (!res.ok) return [];
          const data = await res.json();
          return (data?.results ?? []).filter(a => a?.collectionName && a?.artistName).map(a => ({
            id: 'ms-album-' + idOf(`${a.artistName}|${a.collectionName}`),
            type: 'music',
            title: String(a.collectionName).trim(),
            artist: String(a.artistName).trim(),
            year: /^\d{4}/.test(String(a.releaseDate ?? '')) ? Number(String(a.releaseDate).slice(0, 4)) : null,
            genres: a.primaryGenreName ? [a.primaryGenreName] : [],
            artworkUrl: typeof a.artworkUrl100 === 'string' && a.artworkUrl100.startsWith('https://') ? a.artworkUrl100.replace(/\/\d+x\d+bb\./, '/600x600bb.') : null,
            fromSources: true
          }));
        } catch { return []; }
      })()
    ]);
    const seen = new Set();
    return [...dz, ...itunes].filter(item => {
      const key = `${normal(item.artist)}|${normal(item.title)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  /** Music shelves: live Popular/New Albums by genre (Deezer + Apple Music) & Top FLAC torrents, plus Internet Archive. */
  async homeMusic({sort = 'top', genre = '', genreName = ''} = {}) {
    const activeSources = this.torrentSources.hasActiveSources();
    const catalog = sort === 'year' ? 'year' : 'top';
    const genreId = /^\d+$/.test(String(genre ?? '')) ? Number(genre) : 0;
    const cacheKey = `${catalog}|${genreId}`;
    this.musicFeedCaches ??= new Map();

    const liveTask = !activeSources ? Promise.resolve([]) : (async () => {
      if (cacheKey === 'top|0' && !this.musicFeedCaches.has(cacheKey)) {
        const disk = await readJson(this.savedMusicFeed).catch(() => null);
        if (disk?.albums?.length || disk?.torrents?.length) this.musicFeedCaches.set(cacheKey, disk);
      }
      let cached = this.musicFeedCaches.get(cacheKey);
      const fresh = cached && (Date.now() - cached.at < feedTtl) && (cached.albums?.length || cached.torrents?.length);
      if (!fresh) {
        const [dzAlbums, appleAlbums, torrents] = await Promise.all([
          this.browseDeezerCatalog({sort: catalog, genreId, limit: 50}).catch(() => []),
          genreId === 0 && catalog === 'top' ? this.browseMusicCatalog().catch(() => []) : [],
          genreId === 0 ? this.torrentSources.browseMusic().catch(() => []) : []
        ]);
        const seen = new Set();
        const albums = [...dzAlbums, ...appleAlbums].filter(a => {
          const key = `${normal(a.artist)}|${normal(a.title)}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        if (albums.length || torrents.length) {
          cached = {at: Date.now(), albums, torrents};
          this.musicFeedCaches.set(cacheKey, cached);
          if (cacheKey === 'top|0') await writeJson(this.savedMusicFeed, cached).catch(() => {});
        }
      }
      const shelves = [];
      const albums = (cached?.albums ?? []).map(entry => this.keep(entry));
      const label = catalog === 'year' ? 'New' : 'Popular';
      const genrePrefix = genreId > 0 && genreName ? `${genreName} ` : '';
      if (albums.length) shelves.push({title: `${label} ${genrePrefix}albums`, type: 'music', fromSources: true, about: 'Click any album for full tracklist and FLAC / MP3 torrent sources', cards: albums});
      const torrents = (cached?.torrents ?? []).slice(0, 30).map(item => this.keep({
        id: 'music-torrent-' + idOf((item.infoHash ?? item.title) + '|' + item.source),
        type: 'music',
        title: item.title,
        year: null,
        artist: [item.quality, item.seeders !== null ? `${item.seeders} seeders` : null].filter(Boolean).join(' · ') || item.source,
        directTorrent: item
      }));
      if (torrents.length) shelves.push({title: 'Top FLAC & music torrents', type: 'music', fromSources: true, about: 'Most seeded lossless and MP3 releases right now', cards: torrents});
      return shelves;
    })();

    const archiveTask = genreId > 0 ? Promise.resolve([]) : (async () => {
      this.music ??= await readJson(this.saved);
      if (!Array.isArray(this.music?.concerts) || !Array.isArray(this.music.albums) || !(Date.now() - this.music.at < day)) {
        try {
          const [concerts, albums] = await Promise.all([this.archive.find(live, 300), this.archive.find(netlabels, 120)]);
          this.music = {at: Date.now(), concerts, albums};
          await writeJson(this.saved, this.music);
        } catch (error) { if (!Array.isArray(this.music?.concerts)) { this.music = null; if (!activeSources) throw error; return []; } }
      }
      // A few artists have most of the popular concerts, so each gets two at most here.
      const count = new Map(), few = entry => { const n = count.get(entry.artist) ?? 0; count.set(entry.artist, n + 1); return n < 2; };
      return [{title: 'Live concerts', type: 'music', about: 'Recorded and shared with the artists’ permission', cards: this.concerts(this.music.concerts).filter(few).slice(0, 18).map(entry => this.keep(entry))},
        {title: 'Free albums', type: 'music', about: 'Released by net labels under Creative Commons', cards: this.albums(this.music.albums).filter(few).slice(0, 18).map(entry => this.keep(entry))}].filter(shelf => shelf.cards.length);
    })();

    const [liveShelves, archiveShelves] = await Promise.all([liveTask, archiveTask]);
    return [...liveShelves, ...archiveShelves];
  }
  /** One entry per concert, however many people recorded it. */
  concerts(items) {
    const shows = new Map();
    for (const item of items) {
      if (!item.creator || !item.date) continue;
      const id = 'concert-' + idOf(normal(item.creator) + item.date);
      if (!shows.has(id)) shows.set(id, {id, type: 'music', concert: true, title: venueOf(item), artist: item.creator, year: item.year, date: item.date, items: []});
      shows.get(id).items.push(item);
    }
    return [...shows.values()];
  }
  albums(items) {
    return items.filter(item => item.title).map(item => {
      const title = item.title.replace(/^\s*[\[(][^\])]{2,16}[\])]\s*/, '').replace(/\s*[\[(][^\])]*\d{2,}[\])]\s*$/, ''), artist = item.creator || (/^(.{2,60}?) [-–] /.exec(title)?.[1] ?? 'Various artists');
      return {id: 'album-' + item.id, type: 'music', artist, year: item.year, items: [item], title: title.toLowerCase().startsWith(artist.toLowerCase()) ? title.slice(artist.length).replace(/^[\s:–-]+/, '') || title : title};
    });
  }

  // ---- Searching ----
  /** Best matches first. Sources that fail are named in `problems`; the others still count. */
  async search(query) {
    const text = String(query ?? '').trim().slice(0, 200), all = words(text);
    if (!all.length) return {sections: [], problems: []};
    const year = all.length > 1 ? Number(all.find(word => /^(?:18|19|20)\d\d$/.test(word))) || null : null, named = year ? all.filter(word => word !== String(year)) : all, wanted = normal(named.join(' '));
    const rate = ({title, year: made, fame = 0}) => {
      const key = normal(title), own = words(title).map(word => word.toLowerCase());
      if (year && made && Math.abs(made - year) > 1) return 0;
      const fit = key === wanted ? 100 : key.startsWith(wanted) ? 80 : named.every(word => own.some(other => other.startsWith(word.toLowerCase()))) ? 60 : 0;
      return fit && fit + Math.min(fame, 60) / 4;
    };
    const best = list => list.map(entry => [rate(entry), entry]).filter(([score]) => score).sort((a, b) => b[0] - a[0]).map(([, entry]) => entry);
    const films = best(this.films).slice(0, 40), shows = best(this.shows), problems = [];
    const withCap = (task, ms, fallback) => Promise.race([task, new Promise(done => setTimeout(() => done(fallback), ms))]);
    const ask = async (name, task, capMs = 9000) => {
      try {
        const res = await Promise.race([task(), new Promise((_, fail) => setTimeout(() => fail(Error('timeout')), capMs))]);
        return res;
      } catch { problems.push(name); return []; }
    };
    const activeSources = this.torrentSources.hasActiveSources();
    const [concerts, albums, others, customSearch, catalogAlbums, musicTorrents] = await Promise.all([
      ask('concerts', () => this.archive.find(`${live} AND ${queryWords('title', all)}`, 100), 7000),
      ask('albums', () => this.archive.find(`${netlabels} AND ${all.map(word => `(title:(${word}) OR creator:(${word}))`).join(' AND ')}`, 40), 7000),
      ask('other titles', async () => !this.downloads.settings.onlineArtwork && !activeSources ? [] : (await Promise.all(['movie', 'tv'].map(async type => (await this.sources.search(type, {title: named.join(' ')})).map(item => ({...item, title: item.name, type}))))).flat(), 10000),
      withCap(this.torrentSources.searchCustom(text).catch(() => ({results: [], problems: []})), 8000, {results: [], problems: []}),
      activeSources ? withCap(this.searchMusicCatalog(text).catch(() => []), 9000, []) : [],
      activeSources ? withCap(this.torrentSources.searchMusic(text).catch(() => ({streams: [], problems: []})), 9000, {streams: [], problems: []}) : {streams: [], problems: []}
    ]);
    for (const p of customSearch.problems) problems.push(p);
    const free = new Set([...films, ...shows].map(entry => entry.imdb)), extra = best(others.filter(item => !free.has(item.id) && !this.entries.get(item.id)?.key)).slice(0, 24);
    const extraMovies = activeSources ? extra.filter(item => item.type === 'movie').map(item => this.keep({id: item.id, imdb: item.id, type: 'movie', title: item.title, year: item.year, fromSources: true})) : [];
    const extraShows = activeSources ? extra.filter(item => item.type === 'tv').map(item => this.keep({id: item.id, imdb: item.id, type: 'tv', title: item.title, year: item.year, fromSources: true})) : [];
    const elsewhere = activeSources ? [] : extra.slice(0, 18);
    const musicAlbumCards = catalogAlbums.slice(0, 24).map(entry => this.keep(entry));
    const musicTorrentCards = (musicTorrents.streams ?? []).slice(0, 24).map(item => this.keep({
      id: 'music-torrent-' + idOf((item.infoHash ?? item.torrentUrl ?? item.title) + '|' + item.source),
      type: 'music',
      title: item.title,
      year: null,
      artist: [item.quality, item.seeders !== null ? `${item.seeders} seeders` : null, item.provider].filter(Boolean).join(' · ') || item.source,
      directTorrent: item
    }));
    const directCards = customSearch.results.slice(0, 30).map(item => this.keep({
      id: 'direct-' + idOf((item.infoHash ?? item.torrentUrl ?? item.title) + '|' + item.source),
      type: 'other',
      title: item.title,
      year: null,
      artist: [item.quality, item.seeders !== null ? `${item.seeders} seeders` : null, item.provider].filter(Boolean).join(' · ') || item.source,
      directTorrent: item
    }));
    const sections = [
      {title: 'Movies', type: 'movie', cards: [...films.map(film => this.card(film)), ...extraMovies]},
      {title: 'TV', type: 'tv', cards: [...shows.map(show => this.card(show)), ...extraShows]},
      {title: 'Albums', type: 'music', cards: [...musicAlbumCards, ...this.albums(albums).slice(0, 30).map(entry => this.keep(entry))]},
      {title: 'Music torrents', type: 'music', about: 'Direct FLAC and MP3 releases from music torrent sources.', cards: musicTorrentCards},
      {title: 'Concerts', type: 'music', cards: this.concerts(concerts).slice(0, 30).map(entry => this.keep(entry))},
      {title: 'From your sources', type: 'other', about: 'Direct torrent results from your custom websites.', cards: directCards},
      {title: 'No free version here', type: 'elsewhere', about: 'Open one to see where it can be watched.', cards: elsewhere.map(item => this.keep({id: item.id, imdb: item.id, type: item.type, title: item.title, year: item.year, elsewhere: true}))}
    ].filter(section => section.cards.length);
    return {sections, problems};
  }

  /** Play opens the best version, so that is one this monitor can show. The order stays as it is. */
  markBest(versions) {
    const first = versions.find(version => version.best) ?? versions[0], shown = this.downloads.settings.toneMap || first?.range !== 'dv-only' ? first : versions.find(version => version.range !== 'dv-only') ?? first;
    for (const version of versions) version.best = version === shown;
    return versions;
  }
  /** Converts a torrent source stream object into a Discover version entry. */
  streamVersion(entry, stream, index, episode = null) {
    const how = {
      ...(stream.magnet ? {magnet: stream.magnet} : {torrent: stream.torrentUrl}),
      ...(stream.fileIdx !== null && stream.fileIdx !== undefined && {fileIdx: stream.fileIdx}),
      ...(stream.filename && {filename: stream.filename}),
      ...(stream.debrid && {web: stream.debrid.url, service: stream.debrid.label}),
      ...(episode && {episode})
    };
    return this.version(entry, how, {
      quality: stream.quality ?? null,
      size: stream.size ?? null,
      type: null,
      seeders: stream.seeders ?? null,
      languages: stream.languages ?? [],
      from: stream.provider === stream.source || !stream.provider ? stream.source : `${stream.provider} via ${stream.source}`,
      upload: stream.title,
      range: releaseRange([stream.title, stream.filename, stream.rawText].filter(Boolean).join('\n')),
      debrid: stream.debrid?.label ?? null,
      smooth: null,
      direct: null,
      parts: false,
      best: index === 0,
      sharpest: false
    });
  }

  // ---- One title ----
  /** What is known about a title, with every version that can be had, best first. */
  async found(id, hint = null) {
    if (!this.entries.has(id) && hint?.id) this.keep({id: hint.id, imdb: hint.imdb ?? (/^tt\d+$/.test(hint.id) ? hint.id : null), type: hint.type ?? 'movie', title: hint.title ?? hint.id, year: hint.year ?? null, artist: hint.artist ?? null, fromSources: true});
    const entry = this.entry(id), about = {...this.card(entry), overview: null, genres: entry.genres ?? [], runtime: entry.minutes ? entry.minutes + ' min' : null, by: entry.by ?? null, licence: entry.licence ?? null, place: null, owned: this.owned(entry), versions: [], groups: null, tracks: null, problem: null};
    if (entry.directTorrent) {
      about.versions = [this.streamVersion(entry, entry.directTorrent, 0)];
      return about;
    }
    const activeSources = this.torrentSources.hasActiveSources();
    const online = (this.downloads.settings.onlineArtwork || activeSources) && entry.imdb;
    const isExternal = entry.elsewhere || entry.fromSources;
    const fetchVersions = async () => {
      if (entry.type === 'music') return this.musicVersions(entry);
      if (entry.type === 'tv') {
        if (isExternal) return null; // TV episodes from Cinemeta are built from described.episodes below
        return this.uploads(entry);
      }
      // Movie: combine public domain Archive versions (if catalogued) with Torrentio / custom sources
      const [archiveRes, sourceRes] = await Promise.all([
        isExternal ? {versions: []} : this.filmVersions(entry).catch(error => ({versions: [], error})),
        activeSources ? this.torrentSources.streamsFor({type: 'movie', imdb: entry.imdb, title: entry.title, year: entry.year}).catch(error => ({streams: [], problems: [error.message]})) : {streams: [], problems: []}
      ]);
      const sourceVersions = sourceRes.streams.slice(0, 40).map((stream, i) => this.streamVersion(entry, stream, i + (archiveRes.versions?.length ?? 0)));
      const versions = [...(archiveRes.versions ?? []), ...sourceVersions];
      if (sourceVersions.length) this.markBest(versions);
      if (!versions.length && archiveRes.error) throw archiveRes.error;
      if (!versions.length && sourceRes.problems?.length) about.problem = sourceRes.problems[0];
      else if (sourceRes.notice) about.problem = sourceRes.notice;
      return {versions};
    };
    const [described, had] = await Promise.all([
      online ? this.sources.describe(entry.type, entry.imdb).catch(() => null) : null,
      entry.elsewhere && !activeSources ? null : fetchVersions().catch(error => { about.problem = error.message; return null; })
    ]);
    if (described) Object.assign(about, {overview: described.overview ?? null, runtime: about.runtime ?? described.runtime ?? null, genres: about.genres.length ? about.genres : (described.genres ?? []).map(name => name.toLowerCase().replace('sci-fi', 'science fiction'))});
    if (!isExternal && !about.licence && entry.type !== 'music') about.licence = 'Public domain';
    if (entry.type === 'tv') {
      if (had) about.groups = this.episodes(entry, had, described?.episodes ?? {});
      else if (isExternal && activeSources) about.groups = this.cinemetaEpisodes(entry, described?.episodes ?? {});
    } else if (had) Object.assign(about, had);
    const best = this.versions.get(about.versions.find(version => version.best)?.id);
    if (best && !best.magnet) (best.item ? this.archive.item(best.item).then(item => this.torrentOf(this.archive.torrentUrl(item))) : this.torrentOf(best.torrent)).catch(() => {});
    return about;
  }
  /** Builds selectable season/episode rows from Cinemeta metadata for TV shows sourced via Torrentio/custom sites. */
  cinemetaEpisodes(show, names) {
    const groups = new Map();
    const list = Object.entries(names).map(([key, name]) => {
      const [season, number] = key.split(':').map(Number);
      return {season, number, name};
    }).filter(e => Number.isInteger(e.season) && Number.isInteger(e.number) && e.season > 0)
      .sort((a, b) => a.season - b.season || a.number - b.number);
    for (const ep of list) {
      if (!groups.has(ep.season)) groups.set(ep.season, {title: `Season ${ep.season}`, rows: []});
      groups.get(ep.season).rows.push({number: ep.number, name: ep.name, season: ep.season, lookup: true, several: false});
    }
    return [...groups.values()];
  }
  /** Fetches ranked torrent versions for a specific TV episode from Torrentio and custom sources. */
  async episodeVersions(id, season, episode, episodeName = '') {
    const entry = this.entry(id);
    const ep = {season: Number(season), number: Number(episode), name: episodeName || `Episode ${episode}`};
    const {streams, problems, notice} = await this.torrentSources.streamsFor({type: 'tv', imdb: entry.imdb, season: ep.season, episode: ep.number, title: entry.title, year: entry.year});
    return {
      episode: ep,
      versions: this.markBest(streams.slice(0, 40).map((stream, i) => this.streamVersion(entry, stream, i, ep))),
      problems,
      notice
    };
  }
  owned({type, title, year, artist, date}) {
    if (type === 'music') { const key = normal(this.albumName({title, date})); return [...this.collection.titles.values()].find(own => own.type === 'music' && normal(own.title) === key && normal(own.artist) === normal(artist))?.id ?? null; }
    return [...this.collection.titles.values()].find(own => own.type === type && normal(own.title) === normal(title) && (type === 'tv' || !own.year || !year || Math.abs(own.year - year) < 2))?.id ?? null;
  }
  /** Remembers how to get a version. The window only sees its id. */
  version(entry, how, shown) { const id = idOf(entry.id + JSON.stringify(how)); this.versions.set(id, {...how, entry: entry.id}); return {id, ...shown}; }

  async filmVersions(entry) {
    const uploads = new Map((entry.archive ?? []).map(id => [id, 0]));
    if (!entry.open) {
      const near = [entry.year - 1, entry.year + 1].join(' TO ');
      const more = await this.archive.find(`mediatype:movies AND ${publicDomain} AND year:[${near}] AND ${queryWords('title', words(entry.title))}`, 12).catch(() => []);
      for (const item of more) if (uploads.has(item.id)) uploads.set(item.id, item.downloads); else if (uploads.size < 6 && normal(item.title).startsWith(entry.key) && !/trailer|preview|review|clip\b/i.test(item.title)) uploads.set(item.id, item.downloads);
    }
    let failed = null;
    const found = (await Promise.all([...uploads].map(async ([id, downloads]) => {
      const item = await this.archive.item(id).catch(error => { failed = error; return null; });
      if (!item) return [];
      const files = filmFiles(item, {minutes: entry.minutes, downloads}), sharpest = [...files].sort((a, b) => (b.lines ?? 0) - (a.lines ?? 0) || b.score - a.score)[0];
      if (!files.length) return item.files.some(file => /\.(?:mp4|mpe?g|avi|mkv)$/i.test(file.name)) ? [{score: -40, item, parts: true}] : [];
      return [...new Set([files[0], sharpest])].map(file => ({...file, item}));
    }))).flat();
    for (const torrent of entry.torrents ?? []) found.push({torrent: torrent.name, lines: torrent.height, quality: torrent.height >= 700 ? '1080p' : '720p', direct: true, smooth: true, shared: true, score: 20 * Math.log2(torrent.height / 240) + 25});
    if (!found.length && failed) throw failed;
    found.sort((a, b) => b.score - a.score);
    // One sharper version than the best is pointed out, for those who would rather wait for it.
    const lines = file => Math.min(file.lines ?? 0, 1080), sharpest = found.slice(1, 10).filter(file => file.quality !== found[0].quality && lines(file) > lines(found[0])).sort((a, b) => lines(b) - lines(a))[0];
    return {versions: found.slice(0, 10).map((file, i) => file.torrent ? this.version(entry, {torrent: `https://webtorrent.io/torrents/${file.torrent}.torrent`}, {quality: file.quality, size: null, type: null, from: 'Shared by other people and WebTorrent', upload: null, smooth: true, direct: true, parts: false, best: i === 0, sharpest: false})
      : this.version(entry, {item: file.item.id, file: file.name ?? null}, {quality: file.quality ?? null, size: file.size ?? null, type: file.type ?? null, from: 'Internet Archive', upload: file.item.title, smooth: file.smooth ?? null, direct: file.direct ?? null, parts: !!file.parts, best: i === 0 && !file.parts, sharpest: file === sharpest}))};
  }

  async uploads(show) {
    if (show.archive) return (await Promise.all(show.archive.map(id => this.archive.item(id)))).flatMap(item => item.files.filter(file => /\.(?:mp4|mkv)$/i.test(file.name)).map(file => ({id: item.id, file, title: file.name, downloads: 0})));
    const years = [show.from ? `year:[${show.from} TO ${show.until}]` : `NOT year:[${(show.until ?? 1977) + 1} TO 2100]`];
    return this.archive.find(`mediatype:movies AND collection:classic_tv AND ${publicDomain} AND ${years} AND title:("${words(show.find).join(' ')}")`, 200);
  }
  /** A show's uploads by season, one per episode. Those that hold several episodes, or cannot be told, come last. */
  episodes(show, uploads, names) {
    const seasons = new Map(), rest = [];
    for (const upload of uploads) {
      if (upload.file) { // a whole season in one item, in folders
        const match = /season\W*(\d+)\W+(\d+)/i.exec(upload.title);
        if (!match) continue;
        const key = `${Number(match[1])}:${Number(match[2])}`, old = seasons.get(key), better = !old || upload.file.size < old.how.size;
        if (better) seasons.set(key, {season: Number(match[1]), number: Number(match[2]), name: names[key] ?? `Episode ${Number(match[2])}`, how: {item: upload.id, file: upload.file.name, size: upload.file.size}, downloads: 0});
        continue;
      }
      if (/\b(?:commercials?|promo|theme|trailer|bloopers|radio)\b/i.test(upload.title.replace(/w\/ ?commercials?|with (?:original )?commercials?/i, ''))) continue;
      const episode = episodeFrom(upload.title, show, names), several = episode.season === null && /\bepisodes\b|\bcomplete\b|\bseries\b|\bseasons?\b|\bcollection\b|\bvolume\b|\bdvd\b|\(\d{4}\)$/i.test(upload.title);
      if (several || episode.season === null) { rest.push({name: several ? upload.title : episode.name, several, how: {item: upload.id}, downloads: upload.downloads}); continue; }
      const key = `${episode.season}:${episode.number}`, old = seasons.get(key);
      if (!old || upload.downloads > old.downloads) seasons.set(key, {...episode, name: episode.name ?? `Episode ${episode.number}`, how: {item: upload.id}, downloads: upload.downloads});
    }
    const groups = new Map();
    for (const episode of [...seasons.values()].sort((a, b) => a.season - b.season || a.number - b.number)) {
      if (!groups.has(episode.season)) groups.set(episode.season, {title: episode.season ? `Season ${episode.season}` : 'Specials', rows: []});
      groups.get(episode.season).rows.push(this.version(show, {...episode.how, size: undefined, episode: {season: episode.season, number: episode.number, name: episode.name}}, {number: episode.number, name: episode.name, several: false}));
    }
    if (rest.length) groups.set('rest', {title: groups.size ? 'More episodes and collections' : 'Episodes and collections', rows: rest.sort((a, b) => b.several - a.several || order.compare(a.name, b.name)).map(row => this.version(show, {...row.how, ...(!row.several && {episode: {season: null, number: null, name: row.name}})}, {number: null, name: row.name, several: row.several}))});
    return [...groups.values()];
  }

  async musicVersions(entry) {
    if (entry.fromSources && !entry.items?.length) {
      const fullQuery = cleanMusicQuery(entry.artist, entry.title);
      const [details, res, slskGroups] = await Promise.all([
        entry.deezerId ? this.describeDeezerAlbum(entry.deezerId).catch(() => null) : null,
        this.torrentSources.searchMusic(fullQuery, {artist: entry.artist, album: entry.title}),
        this.soulseek ? this.soulseek.searchAlbums(fullQuery, {artist: entry.artist, album: entry.title}).catch(() => []) : []
      ]);
      const torrentVersions = res.streams.slice(0, 30).map((stream, i) => this.streamVersion(entry, stream, i));
      const slskVersions = slskGroups.map((group, i) => this.version(entry, {soulseek: group}, {
        quality: group.quality,
        size: group.size,
        type: null,
        tracks: group.tracks,
        seeders: group.slots ? 1 : 0,
        languages: [{code: 'EN', flag: '🇺🇸', label: 'English'}],
        from: `Soulseek (@${group.user}${group.slots ? ' · free slot' : ''})`,
        upload: group.folderName,
        p2p: 'soulseek',
        smooth: true,
        direct: true,
        parts: false,
        best: i === 0 && !torrentVersions.length,
        sharpest: false
      }));
      const versions = this.markBest([...slskVersions, ...torrentVersions]);
      return {
        versions,
        ...(details?.tracks ? {tracks: details.tracks} : {}),
        ...(details?.overview ? {overview: details.overview} : {}),
        ...(details?.genres?.length ? {genres: details.genres} : {}),
        ...(details?.year && !entry.year ? {year: details.year} : {}),
        ...(res.problems?.length && !versions.length ? {problem: res.problems[0]} : {})
      };
    }
    let items = entry.items;
    // A search shows only some of the recordings of a concert.
    if (entry.concert) { const more = await this.archive.find(`${live} AND date:${entry.date} AND creator:("${words(entry.artist).join(' ')}")`, 12).catch(() => []); items = [...items, ...more.filter(item => normal(item.creator) === normal(entry.artist) && !items.some(own => own.id === item.id))]; }
    let failed = null;
    const found = (await Promise.all(items.slice(0, 8).map(async listed => {
      const item = await this.archive.item(listed.id).catch(error => { failed = error; return null; });
      return item ? musicFormats(item, listed).map(format => ({...format, item})) : [];
    }))).flat().sort((a, b) => b.score - a.score);
    if (!found.length && failed) throw failed;
    const best = found[0], first = best?.item;
    return {overview: entry.concert ? null : first?.about || null, licence: first?.licence ?? null, place: entry.concert ? first?.place || null : null,
      tracks: best?.files.map(({title, seconds}) => ({title, seconds})) ?? null,
      versions: found.slice(0, 8).map((format, i) => this.version(entry, {item: format.item.id, format: format.name}, {quality: format.name, size: format.size, type: null, tracks: format.files.length, from: 'Internet Archive', upload: entry.concert ? recording(format.item)[0] ?? 'Recording' : null, smooth: true, direct: true, parts: false, best: i === 0, sharpest: false}))};
  }

  // ---- Pictures ----
  pictureFile(id) { return join(this.folder, idOf(id) + '.img'); }
  /** The address of a title's picture for the window, or null. */
  async picture(id, hint = null) {
    if (!this.entries.has(id) && hint?.id) this.keep({id: hint.id, imdb: hint.imdb ?? (/^tt\d+$/.test(hint.id) ? hint.id : null), type: hint.type ?? 'movie', title: hint.title ?? hint.id, year: hint.year ?? null, artist: hint.artist ?? null, fromSources: true});
    const entry = this.entry(id);
    if (!this.downloads.settings.onlineArtwork) return null;
    if (!entry.imdb && !entry.items?.length && !entry.archive?.length && !entry.directTorrent && !entry.artworkUrl) return null;
    const path = this.pictureFile(id);
    if (!await stat(path).catch(() => null)) {
      if (!this.pictures.has(id)) this.pictures.set(id, this.fetchPicture(entry, path).catch(() => {}).finally(() => this.pictures.delete(id)));
      await this.pictures.get(id);
    }
    return this.collection.picture(path);
  }
  async fetchPicture(entry, path) {
    let url = null;
    if (entry.artworkUrl && /^https:\/\//i.test(entry.artworkUrl)) url = entry.artworkUrl;
    else if (entry.imdb) url = this.sources.posterUrl(entry.type, entry.imdb, true);
    else if (entry.items?.length || entry.archive?.length) url = this.archive.pictureUrl(entry.items?.[0].id ?? entry.archive[0]);
    else if (entry.directTorrent) {
      const raw = String(entry.title ?? '').replace(/[._]+/g, ' ');
      if (entry.type === 'music') {
        const cleaned = raw.replace(/\b(?:24[- ]?bit|16[- ]?bit|96\s*khz|44\.?1\s*khz|192\s*khz|flac|mp3|320\s*kbps|alac|wav|web|cdrip|vinyl|lossless|discography|deluxe|remastered)\b.*$/i, '').replace(/\[[^\]]*\]|\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
        if (cleaned.length >= 2) {
          const hits = await this.searchMusicCatalog(cleaned).catch(() => []);
          if (hits[0]?.artworkUrl) url = hits[0].artworkUrl;
        }
      } else {
        const isTv = /\bS\d{1,2}E\d{1,3}\b|\bSeason\s*\d+\b/i.test(raw);
        const yearMatch = /\b((?:19|20)\d\d)\b/.exec(raw);
        const cleaned = raw.replace(/\b(?:2160p|1080p|720p|480p|4k|uhd|web[- ]?dl|webrip|bluray|bdrip|dvdrip|hdtv|x264|x265|hevc|h\.?264|h\.?265|aac|ac3|dts|10bit|hdr|remux|S\d{1,2}E\d{1,3}|Season\s*\d+)\b.*$/i, '').replace(/\(\d{4}\)|\b(?:19|20)\d\d\b/g, '').replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
        if (cleaned.length >= 2) {
          const hit = await this.sources.match(isTv ? 'tv' : 'movie', {title: cleaned, year: yearMatch ? Number(yearMatch[1]) : null}).catch(() => null);
          if (hit) url = this.sources.posterUrl(isTv ? 'tv' : 'movie', hit.id, true);
        }
      }
    }
    const bytes = url ? await this.sources.image(url) : null;
    // An empty file remembers that there is none.
    await writeFile(path, bytes && imageType(bytes) && !isWave(bytes) ? bytes : '');
  }

  // ---- Getting it ----
  how(id) { const how = this.versions.get(id); if (!how) throw Error('Open that title again.'); return {how, entry: this.entry(how.entry)}; }
  albumName({title, date}) { return date ? `${date} ${title}` : title; }
  names(entry) { return entry.type === 'music' ? {artist: entry.artist, title: this.albumName(entry), ...(!entry.concert && entry.year && {year: entry.year})} : {title: entry.title, year: entry.year}; }
  /** A .torrent file. The best version's is fetched while its page is being read, so that playing starts sooner. */
  torrentOf(url) {
    if (!this.torrents.has(url)) {
      if (this.torrents.size >= 20) this.torrents.delete(this.torrents.keys().next().value);
      const bytes = this.torrent(url);
      bytes.catch(() => this.torrents.delete(url));
      this.torrents.set(url, bytes);
    }
    return this.torrents.get(url);
  }
  async open(how) {
    if (how.magnet) return {item: null, found: await this.downloads.inspect(how.magnet)};
    const item = how.item ? await this.archive.item(how.item) : null;
    let bytes;
    try { bytes = await this.torrentOf(how.torrent ?? this.archive.torrentUrl(item)); } catch (error) { throw Error('The torrent could not be fetched. Try another version.', {cause: error}); }
    return {item, found: await this.downloads.inspect(bytes)};
  }
  /** Adds a version to the downloads under its proper name. Returns what to play: {infoHash, index}. */
  async get(id, {temporary = false} = {}) {
    const {how, entry} = this.how(id), {item, found} = await this.open(how), info = this.downloads.preview(found.infoHash);
    try {
      const inside = new Map(info.files.map((file, index) => [item ? file.path.split('/').slice(1).join('/') : file.path, index])), paths = new Map(), used = new Set();
      const place = (index, folders, stem, name) => paths.set(index, ensureUniquePath(fitRelativePath(folders, stem, getExtension(name)), used));
      if (entry.type === 'music') {
        const {artist, title, year} = this.names(entry), album = year ? `${title} (${year})` : title;
        if (item) {
          const files = musicFormats(item).find(format => format.name === how.format)?.files.filter(file => inside.has(file.name)) ?? [];
          const discs = new Set(files.map(file => file.disc)).size > 1;
          for (const file of files) place(inside.get(file.name), ['Music', artist, album, ...(discs && file.disc ? ['Disc ' + pad(file.disc)] : [])], `${pad(file.track)} - ${file.title}`, file.name);
        } else {
          const audioFiles = info.files.filter(file => AUDIO_EXTENSIONS.has(getExtension(file.path).toLowerCase())).sort((a, b) => order.compare(a.path, b.path));
          const safeArtist = artist || 'Various Artists';
          for (const file of audioFiles) {
            const idx = inside.get(file.path);
            if (idx !== undefined) place(idx, ['Music', safeArtist, album], getStem(file.path), file.path);
          }
        }
      } else if (entry.type === 'other') {
        const video = info.files.filter(file => /\.(?:mp4|webm|mkv|avi|mov|m4v|ts)$/i.test(file.path)).sort((a, b) => b.length - a.length);
        const audio = info.files.filter(file => /\.(?:mp3|flac|m4a|ogg|opus|wav)$/i.test(file.path));
        const picked = video.length ? [video[0]] : audio.length ? audio : info.files.slice(0, 1);
        for (const file of picked) place(inside.get(file.path), ['Downloads', entry.title.slice(0, 120)], getStem(file.path), file.path);
      } else {
        const videoFiles = info.files.filter(file => /\.(?:mp4|webm|mkv|avi|mov|m4v|ts)$/i.test(file.path)).sort((a, b) => b.length - a.length);
        let chosenIndex = null;
        if (how.fileIdx != null && info.files[how.fileIdx]) chosenIndex = how.fileIdx;
        else if (how.filename) chosenIndex = info.files.findIndex(f => f.path.endsWith('/' + how.filename) || f.path === how.filename);
        const options = item ? filmFiles(item, {minutes: entry.type === 'movie' ? entry.minutes : null}).map(file => file.name) : videoFiles.map(file => file.path);
        const name = chosenIndex !== null && chosenIndex >= 0 ? info.files[chosenIndex].path : [...(how.file ? [how.file] : []), ...options].find(option => inside.has(option));
        const idx = chosenIndex !== null && chosenIndex >= 0 ? chosenIndex : (name ? inside.get(name) : undefined);
        if (name && idx !== undefined && entry.type === 'movie') { const title = entry.year ? `${entry.title} (${entry.year})` : entry.title; place(idx, ['Movies'], title, name); }
        if (name && idx !== undefined && entry.type === 'tv') {
          const {season, number, name: episode} = how.episode ?? {season: null, name: getStem(name)};
          if (season === null) place(idx, ['TV', entry.title, 'Extras'], episode, name);
          else place(idx, ['TV', entry.title, 'Season ' + pad(season)], `${entry.title} - S${pad(season)}E${pad(number)}` + (/^Episode \d+$/.test(episode) ? '' : ' - ' + episode), name);
        }
      }
      if (!paths.size) throw Error('This version has no file that can be played. Try another one.');
      const files = [...paths.keys()], listed = this.downloads.items.get(found.infoHash), missing = files.filter(index => !listed?.files.some(file => file.index === index));
      if (missing.length) {
        this.collection.hint([...paths.values()][0], entry.type === 'music' ? {file: this.pictureFile(entry.id)} : entry.imdb ? {id: entry.imdb, name: entry.title, year: entry.year} : null);
        await this.downloads.addAs({infoHash: found.infoHash, type: entry.type, names: this.names(entry), files: missing, temporary}, paths);
      } else {
        if (!temporary && listed?.temporary) await this.downloads.promote(found.infoHash);
        await this.downloads.discard(found.infoHash);
      }
      return {infoHash: found.infoHash, index: files[0]};
    } catch (error) { await this.downloads.discard(found.infoHash).catch(() => {}); throw error; }
  }
  /** Opens a version on the add screen, to choose files by hand. */
  async choose(id) {
    const {how, entry} = this.how(id), {found} = await this.open(how);
    return found.listed ? found : {...found, contents: describeContents(this.downloads.preview(found.infoHash), entry.type, this.names(entry))};
  }
  /** Downloads a Soulseek album version (track 1 ready immediately, rest in background) and returns opaque track tokens. */
  async soulseekGet(id, {temporary = false} = {}) {
    if (!this.soulseek) throw Error('Soulseek is not available here.');
    const {how, entry} = this.how(id);
    if (!how.soulseek) throw Error('That version is not from Soulseek.');
    const {artist, title, year} = this.names(entry);
    const safeArtist = (artist || 'Various Artists').replace(/[<>:"/\\|?*]+/g, '').trim() || 'Various Artists';
    const albumFolder = (year ? `${title} (${year})` : title).replace(/[<>:"/\\|?*]+/g, '').trim() || 'Album';
    const root = this.downloads.settings.root;
    const destDir = temporary
      ? join(this.tempMusicDir, idOf(`${id}|${Date.now()}`))
      : join(root ?? this.tempMusicDir, 'Music', safeArtist, albumFolder);
    const result = await this.soulseek.downloadAlbum(how.soulseek, destDir);
    // Copy cached cover art beside the downloaded album so Library -> Music shows it immediately.
    const pic = this.pictureFile(entry.id);
    if (!temporary && (await stat(pic).catch(() => null))?.size > 0) {
      await copyFile(pic, join(destDir, 'cover.jpg')).catch(() => {});
    }
    if (!temporary) result.done.then(() => this.collection.refresh?.()).catch(() => {});
    const tracks = result.allFiles.map((f, idx) => {
      const tid = 'slsk-' + idOf(`${destDir}|${idx}|${f.path}`);
      this.soulseekTracks.set(tid, {path: f.path, done: result.done});
      return {id: tid, name: f.name, kind: 'audio'};
    });
    return {kind: 'soulseek', tracks, totalTracks: result.totalTracks, temporary};
  }

  /** Plays a Soulseek track by opaque token, waiting briefly if it is still arriving in the background. */
  async soulseekPlay(trackId, options) {
    const info = this.soulseekTracks.get(trackId);
    if (!info) throw Error('That track is no longer available.');
    const deadline = Date.now() + 45000;
    while (!(await stat(info.path).catch(() => null))?.size && Date.now() < deadline) {
      await new Promise(done => setTimeout(done, 300));
    }
    return this.downloads.playExternal(info.path, options);
  }

  whereName(id) { const {title, year} = this.entry(id); return {title, year}; }
}
