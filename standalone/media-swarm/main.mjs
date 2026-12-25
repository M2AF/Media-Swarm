// Standalone Media Swarm Windows app. The window, host and engine in apps/media-swarm are shared with the Nebula add-on.
import {app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, safeStorage, session, shell, utilityProcess} from 'electron';
import {spawn} from 'node:child_process';
import {readdir, readFile} from 'node:fs/promises';
import {basename, dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createMediaSwarm} from '../../apps/media-swarm/electron.mjs';
import {AUDIO_EXTENSIONS, VIDEO_EXTENSIONS} from '../../apps/media-swarm/library/constants.mjs';
import {extractMediaSwarmTargets, getWindowsDefaultsStatus, openWindowsDefaultApps, registerWindowsDefaults} from '../../apps/media-swarm/windows-defaults.mjs';
import {MediaSwarmUpdater, releasePage} from './updater.mjs';

const here = dirname(fileURLToPath(import.meta.url)), page = join(here, '..', '..', 'apps', 'media-swarm', 'ui', 'index.html');
if (process.env.MEDIA_SWARM_USER_DATA) app.setPath('userData', process.env.MEDIA_SWARM_USER_DATA);
app.setName('Media Swarm');
app.setAppUserModelId('local.media.swarm');

let win = null, host = null, updater = null, pendingInstall = null, uiReady = false, externalSeq = 0;
const pendingTargets = extractMediaSwarmTargets(process.argv);
const externalFiles = new Map();
const naturalOrder = new Intl.Collator('en', {numeric: true});
const send = (channel, value) => { if (win && !win.isDestroyed()) win.webContents.send(channel, value); };

function registerExternalPath(filePath) {
  for (const [id, existing] of externalFiles) if (existing === filePath) return id;
  const id = `ext-${++externalSeq}`;
  externalFiles.set(id, filePath);
  return id;
}

async function openExternalTarget(entry) {
  if (!entry || !win || win.isDestroyed()) return;
  if (entry.kind === 'magnet') {
    send('media-swarm:open', {kind: 'magnet', target: entry.target});
    return;
  }
  if (entry.kind === 'torrent') {
    try {
      const bytes = await readFile(entry.target);
      if (bytes.length > 16 * 1024 * 1024) throw Error('That .torrent file is too large.');
      send('media-swarm:open', {kind: 'torrent', name: basename(entry.target), bytes: new Uint8Array(bytes)});
    } catch (error) {
      send('media-swarm:open', {kind: 'error', message: `Could not open ${basename(entry.target)}: ${error.message}`});
    }
    return;
  }
  if (entry.kind === 'media') {
    const full = resolve(entry.target);
    const folder = dirname(full);
    const allowed = entry.mediaKind === 'audio' ? AUDIO_EXTENSIONS : VIDEO_EXTENSIONS;
    let peers = [full];
    try {
      const entries = await readdir(folder, {withFileTypes: true});
      const found = entries
        .filter(d => d.isFile() && allowed.has(extname(d.name).replace(/^\./, '').toLowerCase()))
        .map(d => join(folder, d.name))
        .sort((a, b) => naturalOrder.compare(basename(a), basename(b)));
      if (found.length) peers = found;
    } catch { /* play just the single file */ }
    if (!peers.some(p => p.toLowerCase() === full.toLowerCase())) peers.unshift(full);
    const index = Math.max(0, peers.findIndex(p => p.toLowerCase() === full.toLowerCase()));
    const items = peers.map(p => ({id: registerExternalPath(p), name: basename(p).replace(/\.[^.]*$/, ''), kind: entry.mediaKind}));
    send('media-swarm:open', {kind: 'media', items, index});
  }
}

function flushTargets() {
  if (!uiReady || !win || win.isDestroyed()) return;
  while (pendingTargets.length) void openExternalTarget(pendingTargets.shift());
}

// One copy at a time: two engines would write to the same files.
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', (_event, argv) => {
  const incoming = extractMediaSwarmTargets(argv);
  if (incoming.length) pendingTargets.push(...incoming);
  if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  flushTargets();
});

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_contents, permission, allow) => allow(permission === 'fullscreen'));
  host = createMediaSwarm({
    electron: {app, dialog, powerSaveBlocker, safeStorage, shell, utilityProcess}, window: () => win, data: join(app.getPath('userData'), 'media-swarm'),
    options: process.env.MEDIA_SWARM_OPTIONS ? JSON.parse(process.env.MEDIA_SWARM_OPTIONS) : {}, send: (kind, value) => send('media-swarm:' + kind, value)
  });
  updater = new MediaSwarmUpdater({
    version: app.getVersion(),
    dir: join(app.getPath('userData'), 'updates'),
    onChange: state => send('media-swarm:app-update', state)
  });
  await updater.init();
  setTimeout(() => { if (updater?.auto) void updater.check(false); }, 12000).unref();
  setInterval(() => { if (updater?.auto) void updater.check(false); }, 24 * 60 * 60 * 1000).unref();

  win = new BrowserWindow({
    title: 'Media Swarm', icon: join(here, 'icon.ico'), width: 1240, height: 820, minWidth: 720, minHeight: 540, backgroundColor: '#1b1230', autoHideMenuBar: true, show: false,
    titleBarStyle: 'hidden', titleBarOverlay: {color: '#00000000', symbolColor: '#efe9ff', height: 48},
    webPreferences: {preload: join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false}
  });
  const address = pathToFileURL(page).href;
  ipcMain.on('media-swarm:ready', event => {
    if (event.senderFrame !== win?.webContents.mainFrame || event.senderFrame.url.split('#')[0] !== address) return;
    uiReady = true;
    flushTargets();
  });
  ipcMain.handle('media-swarm:request', async (event, method, args) => {
    if (event.senderFrame !== win?.webContents.mainFrame || event.senderFrame.url.split('#')[0] !== address) throw Error('Unknown window.');
    if (method === 'window-controls') {
      const visible = args?.[0] !== false;
      try { win?.setTitleBarOverlay?.({color: '#00000000', symbolColor: visible ? '#efe9ff' : '#00000000', height: 48}); } catch { /* ignore */ }
      return null;
    }
    if (method === 'play-external') {
      const filePath = externalFiles.get(args?.[0]);
      if (!filePath) throw Error('That file is no longer available.');
      await host.ready;
      return host.call('playExternal', filePath, args?.[1]);
    }
    if (method === 'update-state') return updater?.snapshot() ?? null;
    if (method === 'update-check') return updater?.check(true) ?? null;
    if (method === 'update-download') return updater?.download() ?? null;
    if (method === 'update-cancel') return updater?.cancel() ?? null;
    if (method === 'update-auto') return updater?.setAuto(args?.[0]) ?? null;
    if (method === 'update-notes') { await shell.openExternal(releasePage(updater?.release?.version)); return null; }
    if (method === 'update-install') {
      const launch = await updater.prepare();
      await updater.noteHandover();
      pendingInstall = launch;
      setTimeout(() => app.quit(), 120);
      return updater.snapshot();
    }
    if (method === 'defaults-status') return getWindowsDefaultsStatus();
    if (method === 'defaults-register') {
      const exePath = app.isPackaged ? process.execPath : join(here, '..', '..', 'dist', 'margin-standalone', 'Media-Swarm', 'MediaSwarm.exe');
      const iconPath = app.isPackaged ? process.execPath : join(here, 'icon.ico');
      const status = await registerWindowsDefaults(exePath, {iconPath});
      if (app.isPackaged) try { app.setAsDefaultProtocolClient('magnet'); } catch { /* ignore */ }
      if (args?.[0]?.openSettings !== false) await openWindowsDefaultApps(shell).catch(() => {});
      return status;
    }
    return host.request(method, args);
  });
  win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  // A file dropped outside the drop area must not replace the app.
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.once('ready-to-show', () => { win.show(); });
  win.on('closed', () => { win = null; uiReady = false; });
  await win.loadFile(page);
}).catch(error => { dialog.showErrorBox('Media Swarm could not start', error.message); app.exit(1); });

let closed = false;
app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (closed || !host) return;
  event.preventDefault();
  host.close().finally(() => {
    closed = true;
    if (pendingInstall) {
      const launch = pendingInstall;
      pendingInstall = null;
      try { spawn(launch.file, launch.args, {detached: true, stdio: 'ignore'}).unref(); } catch { /* ignore */ }
    }
    app.quit();
  });
});
