// What has been watched and how far. Kept by library path without its ending, so it survives removing a download,
// moving the library to another drive, or replacing a file with a better copy.
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';

export const watchKey = path => path.replace(/\.[^./]*$/, '').toLowerCase();
const finishedAt = 0.93; // what is left after this is credits
const longAudio = 20 * 60; // concerts and audiobooks are worth resuming, songs are not

export async function writeJson(path, value) {
  await mkdir(dirname(path), {recursive: true});
  await writeFile(path + '.tmp', JSON.stringify(value));
  await rename(path + '.tmp', path);
}
/** A saved JSON object, or null. An unreadable one is set aside for recovery, so the next save cannot overwrite it. */
export async function readJson(path) {
  try { const value = JSON.parse(await readFile(path, 'utf8')); if (value && typeof value === 'object') return value; throw Error('Not an object.'); } catch (error) {
    if (error.code !== 'ENOENT') await rename(path, path + '.damaged-' + Date.now()).catch(() => {});
    return null;
  }
}

export class WatchHistory {
  constructor(path) { this.path = path; this.files = new Map(); this.hidden = new Map(); }
  async load() {
    const saved = await readJson(this.path), number = value => Number.isFinite(value) && value >= 0;
    for (const [key, entry] of Object.entries(saved?.files ?? {})) if (number(entry?.position) && number(entry.duration) && number(entry.at)) this.files.set(key, {position: entry.position, duration: entry.duration, at: entry.at, done: entry.done === true});
    for (const [key, at] of Object.entries(saved?.hidden ?? {})) if (number(at)) this.hidden.set(key, at);
  }
  save() {
    this.saving = (this.saving ?? Promise.resolve()).then(() => writeJson(this.path, {version: 1, files: Object.fromEntries(this.files), hidden: Object.fromEntries(this.hidden)})).catch(() => {});
    return this.saving;
  }

  get(path) { return this.files.get(watchKey(path)) ?? null; }
  /** Notes a playing position. Returns whether anything was kept: a glance at the start is not. */
  record(path, position, duration, kind = 'video') {
    if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0 || position < 0 || (kind === 'audio' && duration < longAudio)) return false;
    if (position < Math.min(30, duration * 0.03)) return false;
    this.files.set(watchKey(path), {position: Math.min(position, duration), duration, at: Date.now(), done: position >= duration * finishedAt});
    this.save();
    return true;
  }
  resumeAt(path) { const entry = this.get(path); return entry && !entry.done ? entry.position : 0; }
  mark(paths, done) {
    for (const path of paths) if (done) this.files.set(watchKey(path), {position: 0, duration: this.get(path)?.duration ?? 0, at: Date.now(), done: true}); else this.files.delete(watchKey(path));
    return this.save();
  }
  hide(title) { this.hidden.set(title, Date.now()); return this.save(); }
}
