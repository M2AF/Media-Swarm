// In-app updates from Media Swarm's public GitHub releases: finding a newer version, downloading its NSIS installer,
// verifying it against the SHA-256 GitHub publishes, and handing over to it once Media Swarm closes.
import {createHash} from 'node:crypto';
import {createReadStream, createWriteStream, existsSync} from 'node:fs';
import {mkdir, readFile, readdir, rename, rm, stat, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';

export const updateRepo = 'M2AF/Media-Swarm';
export const releasesPage = 'https://github.com/' + updateRepo + '/releases';
const latestRelease = 'https://api.github.com/repos/' + updateRepo + '/releases/latest';
const maxInstaller = 1024 ** 3;
const versionPattern = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

export const installerName = version => `Media-Swarm-Setup-${version}.exe`;
export const releasePage = version => releasesPage + (versionPattern.test(version ?? '') ? `/tag/v${version}` : '/latest');

export function newerVersion(candidate, current) {
  if (!versionPattern.test(candidate ?? '') || !versionPattern.test(current ?? '')) return false;
  const a = candidate.split('.').map(Number);
  const b = current.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

export function updateSource(server = process.env.MEDIA_SWARM_UPDATE_SERVER) {
  if (server && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(server)) return {latest: server + '/latest', downloads: server + '/'};
  return {latest: latestRelease, downloads: releasesPage + '/download/'};
}

export function newerRelease(reply, current, downloads) {
  const version = typeof reply?.tag_name === 'string' ? reply.tag_name.replace(/^v/i, '') : '';
  if (reply?.draft || reply?.prerelease || !versionPattern.test(version) || !newerVersion(version, current)) return null;
  const asset = (Array.isArray(reply.assets) ? reply.assets : []).find(item => item?.name === installerName(version));
  const sha256 = /^sha256:([0-9a-f]{64})$/i.exec(asset?.digest ?? '')?.[1].toLowerCase();
  if (!sha256 || typeof asset?.browser_download_url !== 'string' || !asset.browser_download_url.startsWith(downloads) ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > maxInstaller) {
    throw new Error(`Media Swarm ${version} is out, but has to be downloaded by hand from ${releasesPage}.`);
  }
  return {version, url: asset.browser_download_url, sha256, size: asset.size};
}

export async function fileSha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export function installerLaunch(file, execPath, {exists = existsSync} = {}) {
  const installed = exists(join(dirname(execPath), 'Uninstall Media Swarm.exe'));
  return {file, args: installed ? ['--updated', '/S', '--force-run'] : [], installed};
}

async function downloadFile(url, dest, {signal, fetchImpl = fetch, size = 0, onProgress = () => {}} = {}) {
  const part = dest + '.part';
  await mkdir(dirname(dest), {recursive: true});
  let existing = (await stat(part).catch(() => null))?.size ?? 0;
  if (size && existing >= size) { await rm(part, {force: true}); existing = 0; }
  const headers = {'user-agent': 'media-swarm-updater'};
  if (existing > 0) headers.range = `bytes=${existing}-`;
  const response = await fetchImpl(url, {signal, headers, redirect: 'follow'});
  if (response.status === 416) {
    await rm(part, {force: true});
    return downloadFile(url, dest, {signal, fetchImpl, size, onProgress});
  }
  if (!response.ok) throw new Error(`Download failed (HTTP ${response.status}).`);
  const resumed = response.status === 206 && existing > 0;
  let completed = resumed ? existing : 0;
  const out = createWriteStream(part, {flags: resumed ? 'a' : 'w'});
  const body = Readable.fromWeb(response.body);
  body.on('data', chunk => { completed += chunk.length; onProgress({completed}); });
  await pipeline(body, out, {signal});
  await rename(part, dest);
}

const plain = error => {
  if (error?.name === 'TimeoutError' || error?.cause?.code) return 'GitHub could not be reached. Check your connection and try again.';
  return String(error?.message ?? error).replace(/^Error:\s*/, '');
};

export class MediaSwarmUpdater {
  constructor({version, dir, execPath = process.execPath, onChange = () => {}, fetchImpl = fetch, source = updateSource(), fetchFile = downloadFile}) {
    Object.assign(this, {version, dir, execPath, onChange, fetchImpl, source, fetchFile});
    this.stage = 'idle';
    this.release = null;
    this.percent = 0;
    this.note = '';
    this.controller = null;
    this.auto = true;
  }

  snapshot() {
    const installed = existsSync(join(dirname(this.execPath), 'Uninstall Media Swarm.exe'));
    return {
      stage: this.stage,
      current: this.version,
      version: this.release?.version ?? null,
      size: this.release?.size ?? 0,
      percent: this.percent,
      note: this.note,
      installed,
      auto: this.auto
    };
  }

  #set(stage, {note = '', percent = 0, release = this.release} = {}) {
    Object.assign(this, {stage, note, percent, release});
    this.onChange(this.snapshot());
    return this.snapshot();
  }

  get #handover() { return join(this.dir, 'handover.json'); }
  get #prefs() { return join(this.dir, 'prefs.json'); }
  #file(release) { return join(this.dir, installerName(release.version)); }

  async init() {
    const prefs = await readFile(this.#prefs, 'utf8').then(t => JSON.parse(t), () => null);
    if (typeof prefs?.auto === 'boolean') this.auto = prefs.auto;
    const target = await readFile(this.#handover, 'utf8').then(t => JSON.parse(t)?.version, () => null);
    await rm(this.#handover, {force: true}).catch(() => {});
    const old = (await readdir(this.dir).catch(() => [])).filter(name => {
      const version = /^Media-Swarm-Setup-(\d+\.\d+\.\d+)\.exe(?:\.part)?$/.exec(name)?.[1];
      return version && !newerVersion(version, this.version);
    });
    this.cleaned = Promise.all(old.map(name => rm(join(this.dir, name), {force: true, maxRetries: 6, retryDelay: 1000}).catch(() => {})));
    if (typeof target === 'string' && versionPattern.test(target)) {
      if (newerVersion(target, this.version)) {
        this.#set('failed', {note: `The update to Media Swarm ${target} did not finish, so this is still ${this.version}. Check for updates to try again.`});
      } else {
        this.#set('updated', {note: `Media Swarm was updated to ${this.version}.`});
      }
    }
    return this;
  }

  async setAuto(value) {
    this.auto = value !== false;
    await mkdir(this.dir, {recursive: true});
    await writeFile(this.#prefs, JSON.stringify({auto: this.auto}));
    this.onChange(this.snapshot());
    return this.snapshot();
  }

  async check(asked = false) {
    if (['checking', 'downloading', 'ready'].includes(this.stage)) return this.snapshot();
    const before = {stage: this.stage, note: this.note, release: this.release};
    this.#set('checking');
    try {
      const response = await this.fetchImpl(this.source.latest, {
        signal: AbortSignal.timeout(20000),
        headers: {accept: 'application/vnd.github+json', 'user-agent': 'media-swarm-updater'}
      });
      if (!response.ok && response.status !== 404) throw new Error(`GitHub did not answer as expected (HTTP ${response.status}). Try again later.`);
      const release = response.status === 404 ? null : newerRelease(await response.json(), this.version, this.source.downloads);
      if (!release) return this.#set(asked ? 'latest' : 'idle', {release: null});
      const ready = await this.#verified(release);
      return this.#set(ready ? 'ready' : 'available', {release});
    } catch (error) {
      if (asked) return this.#set('failed', {note: plain(error), release: null});
      return this.#set(before.stage, before);
    }
  }

  async #verified(release) {
    const file = this.#file(release);
    if ((await stat(file).catch(() => null))?.size !== release.size) return false;
    return await fileSha256(file) === release.sha256;
  }

  async download() {
    const release = this.release;
    if (!release || !['available', 'failed'].includes(this.stage)) return this.snapshot();
    const controller = this.controller = new AbortController();
    this.#set('downloading');
    const file = this.#file(release);
    try {
      await mkdir(this.dir, {recursive: true});
      await rm(file, {force: true});
      await this.fetchFile(release.url, file, {
        signal: controller.signal,
        fetchImpl: this.fetchImpl,
        size: release.size,
        onProgress: ({completed}) => {
          const percent = Math.min(100, Math.floor(completed * 100 / release.size));
          if (percent !== this.percent && !controller.signal.aborted) this.#set('downloading', {percent});
        }
      });
      if (!(await this.#verified(release))) {
        await rm(file, {force: true});
        throw new Error('The download did not match the published checksum, so it was deleted and nothing was changed. Try again.');
      }
      return this.#set('ready');
    } catch (error) {
      return controller.signal.aborted ? this.#set('available') : this.#set('failed', {note: plain(error)});
    } finally {
      this.controller = null;
    }
  }

  cancel() { this.controller?.abort(); return this.snapshot(); }

  async prepare(execPath = this.execPath) {
    if (this.stage !== 'ready') throw new Error('Download the update first.');
    if (!(await this.#verified(this.release))) {
      await rm(this.#file(this.release), {force: true}).catch(() => {});
      this.#set('failed', {note: 'The downloaded update changed on disk, so it was not used. Download it again.'});
      throw new Error(this.note);
    }
    return installerLaunch(this.#file(this.release), execPath);
  }

  async noteHandover() {
    await mkdir(this.dir, {recursive: true});
    await writeFile(this.#handover, JSON.stringify({version: this.release.version}));
  }
}
