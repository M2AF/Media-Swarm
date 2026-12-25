// Subtitles that come with a file: text tracks inside it, files beside it, and ones the user picks. The player and the TV
// get them as plain cues; add-ons bring their own (addon-desk.mjs).
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile, readdir, stat} from 'node:fs/promises';
import {promisify} from 'node:util';
import {readCues} from '../../stremio-addons/subtitles.mjs';
import {untrusted} from './playback.mjs';
import {insideRoot} from './store.mjs';

const run = promisify(execFile), files = /\.(?:srt|vtt|ass|ssa|sub)$/i, textTracks = /^(?:subrip|ass|ssa|webvtt|mov_text|text)$/, maxBytes = 16 * 1024 * 1024, maxKept = 500;
const idOf = text => 'own-' + createHash('sha256').update(text).digest('hex').slice(0, 24);
const stemOf = name => name.replace(/\.[^.]*$/, '');
/** 'The Harbor.en.forced.srt' beside 'The Harbor.mkv' -> 'en'. */
export function languageOf(name, video) { return /^(?:[a-z]{2,3})(?:-[a-z]{2,4})?$/i.exec(stemOf(name).slice(stemOf(video).length).split('.').filter(Boolean)[0] ?? '')?.[0] ?? null; }

export class OwnSubtitles {
  constructor({downloads, tools = {}}) { Object.assign(this, {downloads, tools}); this.known = new Map(); }
  keep(id, entry) { this.known.delete(id); this.known.set(id, entry); if (this.known.size > maxKept) this.known.delete(this.known.keys().next().value); return id; }

  /** [{id, language, label, from}] for what is playing. */
  async of(token) {
    const play = this.downloads.playing.get(token);
    if (!play || play.kind !== 'video' || play.root === 'web') return [];
    const slash = play.path.lastIndexOf('/'), folder = play.path.slice(0, slash + 1), name = play.path.slice(slash + 1), path = insideRoot(play.root, play.path), found = [];
    const beside = (await readdir(insideRoot(play.root, folder || '.'), {withFileTypes: true}).catch(() => [])).filter(entry => entry.isFile() && files.test(entry.name) && stemOf(entry.name).toLowerCase().startsWith(stemOf(name).toLowerCase()));
    for (const entry of beside.slice(0, 50)) found.push({id: this.keep(idOf(play.root + folder + entry.name), {path: insideRoot(play.root, folder + entry.name), language: languageOf(entry.name, name)}), language: languageOf(entry.name, name) ?? 'und', label: entry.name, from: 'Beside the film'});
    // They are spread over the whole file, so they can only be taken out of one that is all here.
    const item = play.infoHash && this.downloads.items.get(play.infoHash), whole = item?.files.find(file => file.path === play.path)?.progress === 1 || (await stat(path).catch(() => null))?.size === play.length && !(item && item.files.some(file => file.path === play.path && file.progress < 1));
    if (whole) for (const [order, track] of (await this.tracks(play.url)).entries()) if (textTracks.test(track.codec_name)) found.push({id: this.keep(idOf(path + '#' + order), {path, order}), language: track.tags?.language ?? 'und', label: track.tags?.title?.slice(0, 80) ?? '', from: 'In the file'});
    return found;
  }
  async tracks(url) {
    try { return JSON.parse((await run(this.tools.ffprobe ?? 'ffprobe', ['-v', 'error', ...untrusted, '-select_streams', 's', '-show_entries', 'stream=codec_name:stream_tags=language,title', '-of', 'json', url], {windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024})).stdout).streams ?? []; }
    catch { return []; }
  }
  /** A file the user picked: {id, language, label, from}. */
  add(name, bytes) {
    if (typeof name !== 'string' || !files.test(name)) throw Error('Choose a subtitle file: .srt, .vtt, .ass, .ssa or .sub.');
    if (!(bytes instanceof Uint8Array) || bytes.length > maxBytes) throw Error('That subtitle file is too large.');
    const label = name.slice(0, 200);
    return {id: this.keep(idOf('added ' + label + bytes.length + Date.now()), {cues: readCues(Buffer.from(bytes), '')}), language: 'und', label, from: 'Your file'};
  }
  async cues(id) {
    const entry = this.known.get(id);
    if (!entry) throw Error('Those subtitles are not available any more.');
    if (!entry.cues) {
      if (entry.order === undefined) {
        if ((await stat(entry.path).catch(() => null))?.size > maxBytes) throw Error('That subtitle file is too large.');
        entry.cues = readCues(await readFile(entry.path), entry.language ?? '');
      } else {
        const {stdout} = await run(this.tools.ffmpeg ?? 'ffmpeg', ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file', '-format_whitelist', untrusted.at(-1), '-i', entry.path, '-map', `0:s:${entry.order}`, '-c:s', 'srt', '-f', 'srt', 'pipe:1'], {windowsHide: true, timeout: 300000, maxBuffer: maxBytes, encoding: 'buffer'});
        entry.cues = readCues(stdout, 'en');
      }
    }
    return entry.cues;
  }
}
