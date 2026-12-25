// Connects the user's Stremio add-ons (../../stremio-addons) to this app: a torrent stream becomes a download under its
// proper name, and a web stream plays through this PC.
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {StremioAddons} from '../../stremio-addons/addons.mjs';
import {kindOf} from './contents.mjs';
import {debridRefusal} from './debrid.mjs';
import {buildMagnet, TORRENTIO_ORIGIN} from './sources.mjs';

const hashOf = text => createHash('sha256').update(text).digest('hex').slice(0, 24);

/** The file of an episode in a season pack, when the add-on does not say which one it is. */
export function episodeFile(files, season, episode) {
  const named = new RegExp(`(?:s0*${season}[\\s._-]*e0*${episode}|(?<!\\d)0*${season}x0*${episode})(?!\\d)`, 'i');
  const found = files.map((file, index) => ({...file, index})).filter(file => kindOf(file.path) === 'video' && named.test(file.path.split('/').at(-1))).sort((a, b) => b.length - a.length);
  return found[0]?.index ?? null;
}

export class AddonDesk extends StremioAddons {
  constructor({data, downloads, discover, collection, ...options}) { super({path: join(data, 'stremio-addons.json'), ...options}); Object.assign(this, {downloads, discover, collection}); }

  /** A torrent stream as a Discover version, which knows how to name files and fetch them. */
  async version(key) {
    const {stream, type, id, videoId} = this.stream(key), meta = this.held(type, id)?.meta;
    if (stream.how !== 'torrent' || !meta) throw Error('Open that title again.');
    const video = meta.videos.find(item => item.id === videoId), magnet = buildMagnet(stream.infoHash, stream.filename ?? meta.name, stream.trackers);
    // What is not an episode is saved with the shows as well, under its own name, so that the library has it.
    const kind = type !== 'movie' && video ? 'tv' : 'movie', numbered = kind === 'tv' && video.season !== null && video.episode !== null;
    let fileIdx = stream.fileIndex;
    if (fileIdx === null && numbered) { const {infoHash} = await this.downloads.inspect(magnet); fileIdx = episodeFile(this.downloads.preview(infoHash).files, video.season, video.episode); }
    const entry = {id: 'addon-' + hashOf(type + videoId), imdb: /^tt\d+$/.test(id) ? id : null, type: kind, title: meta.name, year: Number(/\d{4}/.exec(meta.release ?? '')?.[0]) || null, fromSources: true};
    this.discover.keep(entry);
    return this.discover.version(entry, {magnet, fileIdx, filename: stream.filename, ...(kind === 'tv' && {episode: {season: numbered ? video.season : null, number: numbered ? video.episode : null, name: numbered && video.title === 'Untitled' ? `Episode ${video.episode}` : video.title}})}, {}).id;
  }
  async get(key, options) { return this.discover.get(await this.version(key), options); }
  async choose(key) { return this.discover.choose(await this.version(key)); }

  /** Plays a web stream. How far it was watched is kept by title, whichever stream is chosen next time. */
  async play(key, options) {
    const {type, id, videoId} = this.stream(key), held = this.held(type, id), open = await this.open(key);
    return this.downloads.present({...open, release: () => this.proxy.revoke(open.token)}, {root: 'web', path: 'stream/' + hashOf(type + ' ' + videoId), length: key, name: held?.meta.name ?? 'Stream', live: held?.meta.live}, options);
  }

  /** Plays a Discover version that the user's debrid service already has. The link stays here; the window gets one of this PC. */
  async playVersion(id, options) {
    const {how, entry} = this.discover.how(id);
    if (!how.web) throw Error('Open that title again.');
    const open = await this.proxy.stream({url: how.web}), refused = debridRefusal(open.finalUrl, how.service, TORRENTIO_ORIGIN), {episode} = how;
    if (refused) { this.proxy.revoke(open.token); throw Error(refused); }
    const result = await this.downloads.present({...open, release: () => this.proxy.revoke(open.token)}, {root: 'web', path: 'stream/' + hashOf(entry.id + ' ' + (episode ? `${episode.season}:${episode.number}` : '')), length: id, name: entry.title}, options);
    const play = this.downloads.playing.get(open.token);
    if (play && entry.imdb) play.about = episode ? {type: 'series', videoId: `${entry.imdb}:${episode.season}:${episode.number}`} : {type: 'movie', videoId: entry.imdb};
    return result;
  }

  /** Subtitles for what is playing. `about` is the add-on title it was started from; a library file is known by its artwork. */
  async subtitlesOf(token, about = null) {
    const play = this.downloads.playing.get(token);
    if (!play || play.kind !== 'video') return [];
    const file = [...this.collection.files.values()].find(item => item.root === play.root && item.path === play.path), given = play.root === 'web' ? {} : {filename: play.path.split('/').at(-1), videoSize: file?.length};
    about ??= play.about;
    if (about) return this.subtitlesFor(about.type, about.videoId, about.stream, given);
    const title = file && this.collection.titles.get(file.title), art = title && this.collection.art[title.key], id = (art?.match ?? art?.hint)?.id;
    if (!/^tt\d+$/.test(id ?? '') || (title.type === 'tv' && !(file.season !== null && file.number))) return [];
    return title.type === 'movie' ? this.subtitlesFor('movie', id, null, given) : title.type === 'tv' ? this.subtitlesFor('series', `${id}:${file.season}:${file.number}`, null, given) : [];
  }
}
