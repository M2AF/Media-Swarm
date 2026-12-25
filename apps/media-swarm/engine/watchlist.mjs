// Persistent Watchlist and Recently Streamed history for titles watched without permanently downloading.
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';

const maxWatchlist = 200, maxRecent = 40;

const numberOf = value => value !== null && value !== undefined && Number.isInteger(Number(value)) ? Number(value) : null; // Number(null) is 0

const cleanTitle = item => ({
  id: String(item.id ?? '').slice(0, 120),
  imdb: typeof item.imdb === 'string' && /^tt\d+$/.test(item.imdb) ? item.imdb : (typeof item.id === 'string' && /^tt\d+$/.test(item.id) ? item.id : null),
  type: ['movie', 'tv', 'music', 'other'].includes(item.type) ? item.type : 'movie',
  title: String(item.title ?? '').trim().slice(0, 200),
  year: Number.isInteger(Number(item.year)) && Number(item.year) >= 1800 ? Number(item.year) : null,
  artist: typeof item.artist === 'string' && item.artist.trim() ? item.artist.trim().slice(0, 200) : null
});

export class Watchlist {
  constructor({data}) {
    this.file = join(data, 'watchlist.json');
    this.watchlist = [];
    this.recent = [];
  }

  async load() {
    try {
      const saved = JSON.parse(await readFile(this.file, 'utf8'));
      if (Array.isArray(saved?.watchlist)) this.watchlist = saved.watchlist.filter(i => i?.id && i?.title).slice(0, maxWatchlist);
      if (Array.isArray(saved?.recent)) this.recent = saved.recent.filter(i => i?.id && i?.title).slice(0, maxRecent).map(i => i.type === 'movie' ? {...i, season: null, episode: null} : i); // films were once saved as season 0
    } catch { /* defaults */ }
  }

  async save() {
    await mkdir(dirname(this.file), {recursive: true});
    const temp = this.file + '.tmp';
    await writeFile(temp, JSON.stringify({version: 1, watchlist: this.watchlist, recent: this.recent}, null, 1));
    await rename(temp, this.file);
  }

  get() {
    return {
      watchlist: this.watchlist.map(item => ({...item})),
      recent: this.recent.map(item => ({...item}))
    };
  }

  async toggle(input) {
    const item = cleanTitle(input ?? {});
    if (!item.id || !item.title) throw Error('Invalid title.');
    const idx = this.watchlist.findIndex(w => w.id === item.id);
    let saved;
    if (idx >= 0) {
      this.watchlist.splice(idx, 1);
      saved = false;
    } else {
      this.watchlist.unshift({...item, added: Date.now()});
      if (this.watchlist.length > maxWatchlist) this.watchlist.length = maxWatchlist;
      saved = true;
    }
    await this.save();
    return {saved, ...this.get()};
  }

  async record(input) {
    const item = cleanTitle(input ?? {});
    if (!item.id || !item.title) return this.get();
    const season = numberOf(input.season);
    const episode = numberOf(input.episode);
    const episodeName = typeof input.episodeName === 'string' && input.episodeName.trim() ? input.episodeName.trim().slice(0, 200) : null;
    const position = Number.isFinite(Number(input.position)) && Number(input.position) >= 0 ? Math.round(Number(input.position)) : 0;
    const duration = Number.isFinite(Number(input.duration)) && Number(input.duration) > 0 ? Math.round(Number(input.duration)) : 0;
    this.recent = this.recent.filter(r => r.id !== item.id);
    this.recent.unshift({...item, season, episode, episodeName, position, duration, at: Date.now()});
    if (this.recent.length > maxRecent) this.recent.length = maxRecent;
    await this.save();
    return this.get();
  }

  async hideRecent(id) {
    const before = this.recent.length;
    this.recent = this.recent.filter(r => r.id !== id);
    if (this.recent.length !== before) await this.save();
    return this.get();
  }
}
