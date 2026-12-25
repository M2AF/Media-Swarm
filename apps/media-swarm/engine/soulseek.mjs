// Built-in Soulseek P2P music client for Media Swarm.
// Connects to the Soulseek network via slsk-client, searches for complete album folders in FLAC/MP3,
// and downloads tracks directly into the user's Music library or temporary stream folder.
import {mkdir, rm, stat} from 'node:fs/promises';
import {dirname, extname, join} from 'node:path';
import {FileAttribute, SlskClient} from 'slsk-client';
import {AUDIO_EXTENSIONS} from '../library/constants.mjs';
import {fitRelativePath, getExtension, getStem} from '../library/path-safety.mjs';
import {detectAudioQuality} from './sources.mjs';

const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'feat', 'various', 'artists', 'deluxe', 'edition', 'version', 'remastered', 'album', 'explicit', 'clean']);
const naturalOrder = new Intl.Collator('en', {numeric: true});

const folderOf = slskPath => {
  const norm = String(slskPath ?? '').replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  return idx > 0 ? norm.slice(0, idx) : '';
};
const baseOf = slskPath => {
  const norm = String(slskPath ?? '').replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
};

const tokensOf = text => String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 3 && !STOP_WORDS.has(w));

/** Detect audio tier from a Soulseek file's extension, path, and FileAttribute metadata. */
export function soulseekQuality(file) {
  const path = String(file?.file ?? '');
  const ext = extname(path).replace(/^\./, '').toLowerCase();
  const bitDepth = Number(file?.attribs?.[FileAttribute.BitDepth]) || 0;
  const bitrate = Number(file?.attribs?.[FileAttribute.Bitrate]) || 0;
  if (ext === 'flac') return bitDepth >= 24 || /24[- ]?bit|24[-/]96|24[-/]192/i.test(path) ? '24-bit FLAC' : 'FLAC';
  if (ext === 'alac') return 'ALAC';
  if (ext === 'wav' || ext === 'aiff' || ext === 'dsf') return 'WAV';
  if (ext === 'mp3') return bitrate >= 300 || /320/i.test(path) ? 'MP3 320' : 'MP3';
  if (ext === 'm4a' || ext === 'aac') return 'AAC';
  if (ext === 'opus') return 'Opus';
  if (ext === 'ogg') return 'Ogg';
  return detectAudioQuality(path) ?? 'MP3';
}

const qualityScore = q => ({'24-bit FLAC': 50, 'FLAC': 45, 'ALAC': 40, 'WAV': 38, 'MP3 320': 30, 'AAC': 24, 'Opus': 22, 'MP3': 18, 'Ogg': 16}[q] ?? 10);

/**
 * Groups individual Soulseek file hits by (user, folder) into complete album candidates,
 * filtering to audio files matching the requested artist & album and ranking free-slot,
 * complete, lossless, high-speed peers first.
 */
export function groupSoulseekAlbums(results = [], {artist = '', album = ''} = {}) {
  const artistTokens = tokensOf(artist);
  const albumTokens = tokensOf(album);
  const groups = new Map();

  for (const hit of results) {
    if (!hit?.user || !hit?.file) continue;
    const ext = extname(hit.file).replace(/^\./, '').toLowerCase();
    if (!AUDIO_EXTENSIONS.has(ext)) continue;
    const normPath = hit.file.replace(/\\/g, '/').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
    if (artistTokens.length && !artistTokens.some(t => normPath.includes(t))) continue;
    if (albumTokens.length && !albumTokens.some(t => normPath.includes(t))) continue;

    const folder = folderOf(hit.file);
    const key = `${hit.user}\0${folder}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        user: hit.user,
        folder,
        folderName: baseOf(folder) || `${artist} - ${album}`.trim(),
        slots: Boolean(hit.slots),
        speed: Number(hit.speed) || 0,
        files: [],
        seenFiles: new Set()
      };
      groups.set(key, group);
    }
    if (!group.seenFiles.has(hit.file)) {
      group.seenFiles.add(hit.file);
      group.files.push(hit);
    }
    if (hit.slots) group.slots = true;
    if ((Number(hit.speed) || 0) > group.speed) group.speed = Number(hit.speed) || 0;
  }

  const albums = [];
  for (const g of groups.values()) {
    g.files.sort((a, b) => naturalOrder.compare(baseOf(a.file), baseOf(b.file)));
    const totalSize = g.files.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
    const quality = soulseekQuality(g.files[0]);
    const trackCount = g.files.length;
    const score =
      qualityScore(quality) * 20 +
      (g.slots ? 220 : 0) +
      Math.min(trackCount, 24) * 18 +
      Math.log10(Math.max(1024, g.speed)) * 25;
    albums.push({
      user: g.user,
      folder: g.folder,
      folderName: g.folderName,
      quality,
      size: totalSize || null,
      tracks: trackCount,
      slots: g.slots,
      speed: g.speed,
      files: g.files,
      score
    });
  }

  return albums.sort((a, b) => b.score - a.score).slice(0, 20);
}

export class SoulseekService {
  constructor({clientFactory = () => new SlskClient()} = {}) {
    this.clientFactory = clientFactory;
    this.client = null;
    this.creds = null; // {username, password}
    this.connecting = null;
    this.connectedUser = null;
    this.lastError = null;
  }

  status() {
    return {
      configured: Boolean(this.creds?.username && this.creds?.password),
      connected: Boolean(this.client && this.connectedUser),
      username: this.creds?.username ?? null,
      error: this.lastError
    };
  }

  async setCredentials(creds) {
    const username = typeof creds?.username === 'string' ? creds.username.trim() : '';
    const password = typeof creds?.password === 'string' ? creds.password : '';
    if (!username || !password) {
      this.creds = null;
      this.lastError = null;
      await this.disconnect();
      return this.status();
    }
    const changed = this.creds?.username !== username || this.creds?.password !== password;
    this.creds = {username, password};
    if (changed) {
      await this.disconnect();
      await this.ensureConnected();
    }
    return this.status();
  }

  async ensureConnected() {
    if (!this.creds?.username || !this.creds?.password) return false;
    if (this.client && this.connectedUser === this.creds.username) return true;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      try {
        this.lastError = null;
        const client = this.clientFactory();
        await client.login(this.creds.username, this.creds.password);
        this.client = client;
        this.connectedUser = this.creds.username;
        return true;
      } catch (error) {
        this.client = null;
        this.connectedUser = null;
        this.lastError = error?.message || 'Could not sign in to Soulseek.';
        throw Error(this.lastError);
      } finally {
        this.connecting = null;
      }
    })();
    return this.connecting;
  }

  async disconnect() {
    this.connectedUser = null;
    const old = this.client;
    this.client = null;
    try { old?.destroy?.(); } catch { /* ignore */ }
  }

  async searchAlbums(query, {artist = '', album = '', timeout = 5500} = {}) {
    if (!this.creds?.username || !this.creds?.password) return [];
    const ok = await this.ensureConnected().catch(() => false);
    if (!ok || !this.client) return [];
    const results = await this.client.search({req: String(query ?? '').trim(), timeout});
    return groupSoulseekAlbums(results, {artist, album});
  }

  /**
   * Downloads a Soulseek album group's tracks into `destDir` (2 concurrent transfers).
   * Calls `onFirstReady(firstPath)` as soon as track 1 finishes so playback can start immediately!
   */
  async downloadAlbum(group, destDir, {onFirstReady = null} = {}) {
    await this.ensureConnected();
    if (!this.client) throw Error('Soulseek is not connected. Check your login in Sources.');
    await mkdir(destDir, {recursive: true});

    const savedPaths = [];
    const downloadOne = async (hit, idx) => {
      const name = baseOf(hit.file);
      const ext = getExtension(name) || 'mp3';
      const stem = getStem(name) || `Track ${String(idx + 1).padStart(2, '0')}`;
      const rel = fitRelativePath([], stem, ext);
      const target = join(destDir, rel);
      const existing = await stat(target).catch(() => null);
      if (existing && existing.size > 0 && (!hit.size || existing.size === hit.size)) {
        return target;
      }
      await mkdir(dirname(target), {recursive: true});
      const dl = this.client.download({...hit, path: target, signal: AbortSignal.timeout(120000)});
      await dl;
      return target;
    };

    const files = group.files ?? [];
    if (!files.length) throw Error('No audio files in this Soulseek folder.');

    // Download track 1 first so streaming playback can begin right away.
    const firstPath = await downloadOne(files[0], 0);
    savedPaths.push(firstPath);
    if (onFirstReady) onFirstReady(firstPath);

    // Download remaining tracks in the background (2 at a time).
    const rest = files.slice(1);
    const background = (async () => {
      let cursor = 0;
      const worker = async () => {
        while (cursor < rest.length) {
          const i = cursor++;
          try {
            const p = await downloadOne(rest[i], i + 1);
            savedPaths.push(p);
          } catch { /* skip single failed track */ }
        }
      };
      await Promise.all([worker(), worker()]);
      return savedPaths;
    })();

    return {firstPath, destDir, totalTracks: files.length, allFiles: files.map((f, idx) => {
      const name = baseOf(f.file);
      const ext = getExtension(name) || 'mp3';
      const stem = getStem(name) || `Track ${String(idx + 1).padStart(2, '0')}`;
      return {path: join(destDir, fitRelativePath([], stem, ext)), name: stem};
    }), done: background};
  }

  async cleanupDir(dir) {
    if (dir) await rm(dir, {recursive: true, force: true}).catch(() => {});
  }
}
