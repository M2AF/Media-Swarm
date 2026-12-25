// The Electron side that the standalone app and the Nebula add-on share: dialogs, the engine process, keeping the PC
// awake for a TV, and, in Nebula, serving the window's files. Electron is passed in, because an add-on lives outside the app.
import {existsSync} from 'node:fs';
import {mkdir, readdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname, extname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {MediaSwarmHost} from './host.mjs';
export {mediaSwarmTools} from './agent-tools.mjs';

/**
 * Debrid keys on disk, encrypted for this Windows user. Electron ties the encryption to the profile of the app, so Nebula and
 * the standalone app each keep their own file there, although they share a library.
 */
export function keyVault(path, safeStorage) {
  return {
    async read() {
      // A file that cannot be read back, for example from another PC, counts as no keys.
      try { return JSON.parse(safeStorage.decryptString(await readFile(path))) ?? {}; } catch { return {}; }
    },
    async write(keys) {
      if (!Object.keys(keys).length) return rm(path, {force: true});
      if (!safeStorage?.isEncryptionAvailable()) throw Error('Windows cannot encrypt the key at the moment, so it was not saved.');
      await mkdir(dirname(path), {recursive: true});
      await writeFile(path + '.tmp', safeStorage.encryptString(JSON.stringify(keys)));
      await rename(path + '.tmp', path);
    }
  };
}

/** window(): the window that dialogs belong to. send(kind, value): kind is update, library, tv or stopped. */
export function createMediaSwarm({electron: {app, dialog, powerSaveBlocker, safeStorage, shell, utilityProcess}, window, data, options = {}, send}) {
  let awake = null;
  /** The TV gets its film from this PC, so the PC must not go to sleep while it plays. */
  function stayAwake(needed) {
    if (needed && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension');
    if (!needed && awake !== null) { powerSaveBlocker.stop(awake); awake = null; }
  }
  // Nebula 1.1.2 and older do not pass safeStorage along.
  safeStorage ??= createRequire(import.meta.url)('electron').safeStorage;
  const host = new MediaSwarmHost({
    data, options, keys: keyVault(join(app.getPath('userData'), 'media-swarm-debrid.bin'), safeStorage),
    fork: (path, env) => utilityProcess.fork(path, [], {serviceName: 'Media Swarm engine', env: {UV_THREADPOOL_SIZE: '32', ...process.env, ...env}}),
    chooseFolder: async (current, title = 'Choose your library folder') => {
      const choice = await dialog.showOpenDialog(window(), {title, defaultPath: current ?? app.getPath('videos'), properties: ['openDirectory', 'createDirectory']});
      return choice.canceled ? null : choice.filePaths[0];
    },
    openFolder: async (root, folder) => {
      const path = resolve(root, folder);
      if (path !== resolve(root) && !path.startsWith(resolve(root) + sep)) throw Error('That folder is outside the library.');
      const failed = await shell.openPath(existsSync(path) ? path : root);
      if (failed) throw Error('The folder could not be opened: ' + failed);
    },
    // JustWatch lists the services that have a title. Only its name is sent, and only when asked.
    openWhereToWatch: ({title}) => shell.openExternal('https://www.justwatch.com/ca/search?q=' + encodeURIComponent(title)),
    openPage: url => shell.openExternal(url),
    onUpdate: update => send('update', update),
    onLibrary: library => send('library', library),
    onTv: tv => { stayAwake(['preparing', 'waiting', 'playing'].includes(tv.state)); send('tv', tv); },
    onStopped: () => send('stopped', null)
  });
  host.start();
  return host;
}

export const pageOrigin = 'nebula-media-swarm://app';
const types = {'.html': 'text/html;charset=utf-8', '.js': 'text/javascript;charset=utf-8', '.css': 'text/css;charset=utf-8', '.svg': 'image/svg+xml'};
/** Nebula shows the window in a frame with an origin of its own. Only the files of ui/ are served; its rules are in index.html. */
export async function servePages(protocol) {
  const names = (await readdir(new URL('./ui/', import.meta.url))).filter(name => Object.hasOwn(types, extname(name)));
  const pages = new Map(names.map(name => [`${pageOrigin}/${name}`, {path: fileURLToPath(new URL('./ui/' + name, import.meta.url)), type: types[extname(name)]}]));
  protocol.handle('nebula-media-swarm', async request => {
    const page = request.method === 'GET' ? pages.get(request.url.split(/[?#]/)[0]) : null, headers = {'content-type': page?.type ?? 'text/plain', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store'};
    return page ? new Response(await readFile(page.path), {headers}) : new Response('Not found', {status: 404, headers});
  });
}
