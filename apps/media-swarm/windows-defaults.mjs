// Windows file-type and magnet: protocol registration + command-line target extraction for Media Swarm.
// Uses standard per-user HKCU RegisteredApplications + Capabilities + OpenWithProgids so Media Swarm appears
// in Windows Settings -> Default apps without requiring administrator privileges or touching protected UserChoice hashes.
import {execFile} from 'node:child_process';
import {extname, resolve} from 'node:path';
import {promisify} from 'node:util';
import {AUDIO_EXTENSIONS, VIDEO_EXTENSIONS} from './library/constants.mjs';

const run = promisify(execFile);

export const TORRENT_EXTENSIONS = ['torrent'];
export const VIDEO_ASSOCIATIONS = [...VIDEO_EXTENSIONS];
export const AUDIO_ASSOCIATIONS = [...AUDIO_EXTENSIONS];
export const ALL_FILE_ASSOCIATIONS = [...TORRENT_EXTENSIONS, ...VIDEO_ASSOCIATIONS, ...AUDIO_ASSOCIATIONS];

export const PROGID_MAGNET = 'MediaSwarm.Magnet';
export const PROGID_TORRENT = 'MediaSwarm.Torrent';
export const PROGID_VIDEO = 'MediaSwarm.Video';
export const PROGID_AUDIO = 'MediaSwarm.Audio';
export const REGISTERED_APP_NAME = 'MediaSwarm';
const CAPABILITIES_KEY = 'Software\\MediaSwarm\\Capabilities';

/**
 * Extracts launch targets (magnet links, .torrent files, or video/audio files) from process.argv.
 * Skips the executable, Electron flags (--foo), and non-media script paths (.mjs/.js/.cjs).
 */
export function extractMediaSwarmTargets(argv = []) {
  const targets = [];
  const seen = new Set();
  for (let i = 1; i < argv.length; i++) {
    const raw = String(argv[i] ?? '').trim();
    if (!raw || raw.startsWith('-')) continue;
    if (/^magnet:\?/i.test(raw)) {
      if (!seen.has(raw)) { seen.add(raw); targets.push({kind: 'magnet', target: raw}); }
      continue;
    }
    const ext = extname(raw).replace(/^\./, '').toLowerCase();
    if (!ext) continue;
    if (ext === 'torrent') {
      const full = resolve(raw);
      if (!seen.has(full)) { seen.add(full); targets.push({kind: 'torrent', target: full}); }
      continue;
    }
    if (VIDEO_EXTENSIONS.has(ext) || AUDIO_EXTENSIONS.has(ext)) {
      const full = resolve(raw);
      if (!seen.has(full)) {
        seen.add(full);
        targets.push({kind: 'media', target: full, mediaKind: VIDEO_EXTENSIONS.has(ext) ? 'video' : 'audio'});
      }
    }
  }
  return targets;
}

/** Builds the list of HKCU registry operations needed to register Media Swarm as a torrent & media handler. */
export function buildRegistrationEntries(exePath, iconPath = exePath) {
  const exe = resolve(exePath);
  const icon = `${resolve(iconPath)},0`;
  const cmd = `"${exe}" "%1"`;
  const entries = [];
  const add = (key, valueName, type, data) => entries.push({key, valueName, type, data});

  // ProgIDs
  const progIds = [
    [PROGID_MAGNET, 'Media Swarm Magnet Link', true],
    [PROGID_TORRENT, 'Media Swarm Torrent File', false],
    [PROGID_VIDEO, 'Media Swarm Video', false],
    [PROGID_AUDIO, 'Media Swarm Audio', false]
  ];
  for (const [id, label, isUrl] of progIds) {
    add(`HKCU\\Software\\Classes\\${id}`, '', 'REG_SZ', label);
    if (isUrl) add(`HKCU\\Software\\Classes\\${id}`, 'URL Protocol', 'REG_SZ', '');
    add(`HKCU\\Software\\Classes\\${id}\\DefaultIcon`, '', 'REG_SZ', icon);
    add(`HKCU\\Software\\Classes\\${id}\\shell\\open\\command`, '', 'REG_SZ', cmd);
  }

  // Direct magnet: protocol handler in HKCU (takes effect immediately unless Windows UserChoice overrides it)
  add('HKCU\\Software\\Classes\\magnet', '', 'REG_SZ', 'URL:Magnet Protocol');
  add('HKCU\\Software\\Classes\\magnet', 'URL Protocol', 'REG_SZ', '');
  add('HKCU\\Software\\Classes\\magnet\\DefaultIcon', '', 'REG_SZ', icon);
  add('HKCU\\Software\\Classes\\magnet\\shell\\open\\command', '', 'REG_SZ', cmd);

  // Applications\MediaSwarm.exe (Explorer "Open with" list)
  add('HKCU\\Software\\Classes\\Applications\\MediaSwarm.exe', 'FriendlyAppName', 'REG_SZ', 'Media Swarm');
  add('HKCU\\Software\\Classes\\Applications\\MediaSwarm.exe\\DefaultIcon', '', 'REG_SZ', icon);
  add('HKCU\\Software\\Classes\\Applications\\MediaSwarm.exe\\shell\\open\\command', '', 'REG_SZ', cmd);

  // Capabilities & RegisteredApplications (Windows Settings -> Default apps)
  add(`HKCU\\${CAPABILITIES_KEY}`, 'ApplicationName', 'REG_SZ', 'Media Swarm');
  add(`HKCU\\${CAPABILITIES_KEY}`, 'ApplicationDescription', 'REG_SZ', 'Torrent engine and media player for movies, TV shows, and music.');
  add(`HKCU\\${CAPABILITIES_KEY}`, 'ApplicationIcon', 'REG_SZ', icon);
  add(`HKCU\\${CAPABILITIES_KEY}\\URLAssociations`, 'magnet', 'REG_SZ', PROGID_MAGNET);
  add('HKCU\\Software\\RegisteredApplications', REGISTERED_APP_NAME, 'REG_SZ', CAPABILITIES_KEY);

  const registerExt = (ext, progId) => {
    const dot = '.' + ext;
    add(`HKCU\\${CAPABILITIES_KEY}\\FileAssociations`, dot, 'REG_SZ', progId);
    add(`HKCU\\Software\\Classes\\${dot}\\OpenWithProgids`, progId, 'REG_SZ', '');
    add('HKCU\\Software\\Classes\\Applications\\MediaSwarm.exe\\SupportedTypes', dot, 'REG_SZ', '');
  };
  for (const ext of TORRENT_EXTENSIONS) registerExt(ext, PROGID_TORRENT);
  for (const ext of VIDEO_ASSOCIATIONS) registerExt(ext, PROGID_VIDEO);
  for (const ext of AUDIO_ASSOCIATIONS) registerExt(ext, PROGID_AUDIO);

  return entries;
}

/** Registers Media Swarm in HKCU so Windows recognizes it as a default torrent engine & media player. */
export async function registerWindowsDefaults(exePath, {iconPath = exePath, exec = run} = {}) {
  if (process.platform !== 'win32') return {supported: false, registered: false};
  if (!exePath) throw Error('Executable path is required to register Media Swarm.');
  const entries = buildRegistrationEntries(exePath, iconPath);
  for (const {key, valueName, type, data} of entries) {
    const args = ['add', key, ...(valueName ? ['/v', valueName] : ['/ve']), '/t', type, '/d', data, '/f'];
    await exec('reg.exe', args, {windowsHide: true, timeout: 15000});
  }
  return {
    supported: true,
    registered: true,
    exePath: resolve(exePath),
    counts: {
      torrent: TORRENT_EXTENSIONS.length,
      video: VIDEO_ASSOCIATIONS.length,
      audio: AUDIO_ASSOCIATIONS.length,
      protocols: 1
    }
  };
}

/** Checks whether Media Swarm is currently registered in HKCU RegisteredApplications and returns the command path. */
export async function getWindowsDefaultsStatus({exec = run} = {}) {
  if (process.platform !== 'win32') return {supported: false, registered: false, exePath: null};
  try {
    await exec('reg.exe', ['query', 'HKCU\\Software\\RegisteredApplications', '/v', REGISTERED_APP_NAME], {windowsHide: true, timeout: 10000});
    let exePath = null;
    try {
      const {stdout} = await exec('reg.exe', ['query', `HKCU\\Software\\Classes\\${PROGID_VIDEO}\\shell\\open\\command`, '/ve'], {windowsHide: true, timeout: 10000});
      const match = stdout.match(/"([^"]+\.exe)"/i);
      if (match) exePath = match[1];
    } catch { /* optional */ }
    return {
      supported: true,
      registered: true,
      exePath,
      counts: {
        torrent: TORRENT_EXTENSIONS.length,
        video: VIDEO_ASSOCIATIONS.length,
        audio: AUDIO_ASSOCIATIONS.length,
        protocols: 1
      }
    };
  } catch {
    return {supported: true, registered: false, exePath: null};
  }
}

/** Opens Windows Settings -> Default apps directly to Media Swarm (falls back to the main Default Apps page). */
export async function openWindowsDefaultApps(shell) {
  if (process.platform !== 'win32') return false;
  try {
    await shell.openExternal(`ms-settings:defaultapps?registeredAppUser=${REGISTERED_APP_NAME}`);
    return true;
  } catch {
    await shell.openExternal('ms-settings:defaultapps');
    return true;
  }
}
