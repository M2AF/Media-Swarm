import './bridge.js';
import {$, make, setText} from './dom.js';
import {createAddons, isAddonLink} from './addons.js';
import {createDiscover} from './discover.js';
import {createLibrary} from './library.js';
import {moveLogo} from './logo.js';
import {createPlayer} from './player.js';
import {createPlaylists} from './playlists.js';
import {createSources} from './sources.js';
import {drawSwarm} from './swarm.js';
import {bytes, plural, progressLine} from './words.js';

const api = window.mediaSwarm;
const request = (method, ...args) => api.request(method, ...args).catch(error => { throw Error(String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); });

let state = {settings: {}, items: []};
let noticeTimer;
function notify(message) {
  $('notice').hidden = false;
  $('notice').firstElementChild.textContent = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 9000);
}
$('notice').querySelector('button').onclick = () => { $('notice').hidden = true; };
/** Runs a request from a button: the button waits, and a failure is shown. */
async function act(button, task) {
  if (button) button.disabled = true;
  try { return await task(); } catch (error) { notify(error.message); } finally { if (button) button.disabled = false; }
}
let playlists;
const player = createPlayer({request, notify, find: infoHash => state.items.find(item => item.infoHash === infoHash), onSaveQueue: (tracks, label) => playlists?.openPicker(tracks, label)});
playlists = createPlaylists({player, notify, onChange: () => { if (page === 'library') library.refreshPlaylists?.(); }});

// ---- Pages ----
const pages = ['discover', 'found', 'library', 'title', 'home', 'chooser', 'addons', 'addon-list', 'addon-title'];
let page = null;
function show(name) {
  page = name;
  for (const id of pages) $(id).hidden = id !== name;
  $('to-discover').setAttribute('aria-current', name === 'discover' || name === 'found' ? 'page' : 'false');
  $('to-library').setAttribute('aria-current', name === 'library' || name === 'title' ? 'page' : 'false');
  $('to-home').setAttribute('aria-current', name === 'home' || name === 'chooser' ? 'page' : 'false');
  $('to-addons').setAttribute('aria-current', name.startsWith('addon') ? 'page' : 'false');
  // The dots cannot be drawn while their page is hidden.
  if (name === 'home') for (const row of rows.values()) updateRow(row, row.item);
  if (name === 'discover') discover.start();
  if (name === 'addons') addons.start();
}
const leave = async name => { if (choice) await closeChooser(); show(name); };
$('to-discover').onclick = () => leave('discover'); $('to-library').onclick = () => leave('library'); $('to-home').onclick = () => leave('home'); $('to-addons').onclick = () => leave('addons');
$('library-add').onclick = () => { show('discover'); discover.focus(); };
const library = createLibrary({request, act, player, show, downloads: () => state.items, playlists, openDiscover: card => discover.openTitle(card), openDiscoverKind: nextKind => discover.browse(nextKind)});
const addons = createAddons({request, act, show, player, playDownload, showChooser, find: text => discover.find(text), settings: () => state.settings, downloads: () => state.items});
const discover = createDiscover({addons, player, request, act, show, look, showChooser, playDownload, openOwned: library.openTitle, settings: () => state.settings, downloads: () => state.items, onWatchlist: data => library.setWatchlist(data)});
const sources = createSources({request, act, notify, onChange: () => discover.refreshFeed()});
$('open-sources').onclick = () => sources.open();
$('settings-sources').onclick = () => { $('settings').close(); sources.open('torrentio'); };
$('settings-sources-custom').onclick = () => { $('settings').close(); sources.open('custom'); };
sources.load();

// ---- Downloads ----
const rows = new Map(), opened = new Set();
function buildRow(infoHash) {
  const row = {li: make('li', {className: 'item'}), name: make('h3', {className: 'item-name'}), percent: make('span', {className: 'item-percent'}), swarm: make('canvas', {className: 'swarm'}),
    line: make('p'), play: make('button', {textContent: 'Play', className: 'primary'}), pause: make('button'), files: make('ul', {className: 'item-files', hidden: true}), show: make('button', {className: 'quiet'}), fileRows: new Map()};
  const link = (text, task) => { const button = make('button', {className: 'quiet', textContent: text}); button.onclick = () => act(button, task); return button; };
  row.swarm.setAttribute('role', 'progressbar'); row.swarm.setAttribute('aria-valuemin', 0); row.swarm.setAttribute('aria-valuemax', 100);
  row.play.onclick = () => act(row.play, () => playDownload(infoHash));
  row.pause.onclick = () => act(row.pause, () => request(['paused', 'error', 'missing'].includes(row.item.state) ? 'resume' : 'pause', infoHash));
  row.show.onclick = () => { opened.has(infoHash) ? opened.delete(infoHash) : opened.add(infoHash); updateRow(row, row.item); };
  row.more = link('Add more files', async () => showChooser(await request('more', infoHash)));
  row.li.append(make('div', {className: 'item-head'}, row.name, row.percent, row.pause, row.play), row.swarm,
    make('div', {className: 'item-foot'}, row.line, make('div', {className: 'item-links'}, row.show, row.more, link('Open folder', () => request('show-folder', infoHash)), link('Remove', () => askRemoval(row.item)))), row.files);
  return row;
}
function updateRow(row, item) {
  row.item = item;
  const percent = item.length ? Math.floor(100 * item.downloaded / item.length) : 100, stopped = ['paused', 'error', 'missing'].includes(item.state);
  setText(row.name, item.name); setText(row.percent, percent + '%'); setText(row.line, progressLine(item));
  row.line.classList.toggle('problem', item.state === 'error' || item.state === 'missing');
  setText(row.pause, item.state === 'missing' ? 'Download again' : item.state === 'error' ? 'Try again' : stopped ? 'Resume' : item.state === 'seeding' ? 'Stop sharing' : 'Pause');
  row.pause.hidden = item.state === 'done';
  row.play.hidden = item.state === 'missing' || !item.files.some(file => file.kind === 'video' || file.kind === 'audio');
  row.swarm.setAttribute('aria-valuenow', percent); row.swarm.setAttribute('aria-label', 'Downloaded part of ' + item.name);
  drawSwarm(row.swarm, item.map, stopped);
  const open = opened.has(item.infoHash);
  setText(row.show, open ? 'Hide files' : plural(item.files.length, 'file'));
  row.show.setAttribute('aria-expanded', open); row.files.hidden = !open;
  if (!open) return;
  for (const file of item.files) {
    let entry = row.fileRows.get(file.index);
    if (!entry) {
      entry = {percent: make('span'), li: make('li')};
      const play = make('button', {textContent: 'Play'});
      play.setAttribute('aria-label', 'Play ' + file.name);
      play.onclick = () => act(play, () => playDownload(item.infoHash, file.index));
      entry.li.append(make('span', {textContent: file.name}), make('span', {textContent: bytes(file.length)}), entry.percent, file.kind === 'video' || file.kind === 'audio' ? play : make('span'));
      row.fileRows.set(file.index, entry); row.files.append(entry.li);
    }
    setText(entry.percent, Math.floor(file.progress * 100) + '%');
  }
}
const order = new Intl.Collator('en', {numeric: true});
async function playDownload(infoHash, index, about) {
  const item = state.items.find(entry => entry.infoHash === infoHash), files = (item?.files ?? []).filter(file => file.kind === 'video' || file.kind === 'audio').sort((a, b) => order.compare(a.name, b.name));
  if (!files.length) throw Error('There is nothing to play in this download.');
  // A film's main file is the largest one; a show goes on with the first episode not watched yet.
  const first = index !== undefined ? files.findIndex(file => file.index === index) : item.type === 'movie' ? files.indexOf(files.reduce((a, b) => b.length > a.length ? b : a)) : Math.max(0, files.findIndex(file => !file.done));
  await player.open(files.map(file => ({call: ['play', infoHash, file.index], infoHash, name: file.name.replace(/\.[^.]*$/, ''), kind: file.kind, about: file.index === index ? about : undefined})), first);
}
function render(next) {
  state = next;
  if (next.error) notify('The download list could not be saved: ' + next.error);
  const items = [...next.items].sort((a, b) => b.added - a.added);
  $('empty').hidden = items.length > 0;
  for (const [infoHash, row] of rows) if (!items.some(item => item.infoHash === infoHash)) { row.li.remove(); rows.delete(infoHash); }
  items.forEach((item, i) => {
    let row = rows.get(item.infoHash);
    if (!row) rows.set(item.infoHash, row = buildRow(item.infoHash));
    if ($('list').children[i] !== row.li) $('list').insertBefore(row.li, $('list').children[i] ?? null);
    updateRow(row, item);
  });
  const active = items.filter(item => ['downloading', 'checking'].includes(item.state)).length;
  setText($('to-home'), active ? `Downloads (${active})` : 'Downloads');
  showDestination();
  player.update(); library.progress(); discover.progress(); addons.progress();
}
addEventListener('resize', () => { for (const row of rows.values()) updateRow(row, row.item); });

function askRemoval(item) {
  const dialog = $('removal');
  $('removal-title').textContent = `Remove ${item.name}?`;
  $('removal-text').textContent = `Also delete its finished files from the library (${bytes(item.downloaded)}). This cannot be undone.`;
  $('removal-note').hidden = item.downloaded >= item.length;
  $('removal-files').checked = false;
  $('removal-ok').onclick = async () => { dialog.close(); await act(null, () => request('remove', item.infoHash, {deleteFiles: $('removal-files').checked})); };
  dialog.showModal();
}
$('removal-cancel').onclick = () => $('removal').close();
$('removal-files').onchange = () => { $('removal-ok').textContent = $('removal-files').checked ? 'Remove and delete files' : 'Remove'; };
$('removal').addEventListener('close', () => { $('removal-ok').textContent = 'Remove'; });

// ---- Adding ----
let search = 0;
async function look(source, label) {
  const mine = ++search;
  if (page !== 'chooser') show('home');
  $('looking').hidden = false; $('looking').lastElementChild.textContent = label; $('look').disabled = true;
  moveLogo($('empty-logo'), true); moveLogo($('looking').firstElementChild, true);
  try {
    const found = await request('inspect', source);
    // The user went on to something else while this one was still looking.
    if (mine !== search) { if (!found.listed) await request('discard', found.infoHash).catch(() => {}); return; }
    $('link').value = '';
    showChooser(found);
  } catch (error) { if (mine === search) notify(error.message); }
  finally { if (mine === search) { $('looking').hidden = true; $('look').disabled = false; moveLogo($('empty-logo'), false); } }
}
$('add-form').onsubmit = event => {
  event.preventDefault();
  const link = $('link').value.trim();
  if (!link) { $('link').focus(); return; }
  look(link, 'Finding out what is inside. This can take up to a minute.');
};
$('pick').onclick = () => $('file').click();
$('file').onchange = () => { const [file] = $('file').files; $('file').value = ''; if (file) readFile(file); };
async function readFile(file) {
  if (!/\.torrent$/i.test(file.name)) return notify('That is not a .torrent file.');
  if (file.size > 16 * 1024 * 1024) return notify('That .torrent file is too large.');
  if (!$('chooser').hidden) await closeChooser();
  look(new Uint8Array(await file.arrayBuffer()), 'Reading ' + file.name);
}
let drags = 0;
const carriesFile = event => event.dataTransfer?.types.includes('Files') || event.dataTransfer?.types.includes('text/plain');
addEventListener('dragenter', event => { if (carriesFile(event)) { drags++; setText($('drop').firstElementChild, page === 'addons' ? 'Drop a list or export of add-ons' : 'Drop the .torrent file to see what is inside'); $('drop').hidden = false; } });
addEventListener('dragleave', () => { if (drags && !--drags) $('drop').hidden = true; });
addEventListener('dragover', event => { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'; });
addEventListener('drop', async event => {
  event.preventDefault(); drags = 0; $('drop').hidden = true;
  const [file] = event.dataTransfer.files, text = event.dataTransfer.getData('text/plain').trim();
  if (file && page === 'addons') return addons.bringFiles([...event.dataTransfer.files]);
  if (file) return readFile(file);
  if (isAddonLink(text)) { if (!$('chooser').hidden) await closeChooser(); return addons.look(text); }
  if (/^(?:magnet:|https?:)/i.test(text)) { if (!$('chooser').hidden) await closeChooser(); look(text, 'Finding out what is inside. This can take up to a minute.'); }
});
// Pasting anywhere on the home screen fills the box, so there is no need to click it first.
addEventListener('paste', event => {
  const text = event.clipboardData.getData('text/plain').trim();
  if (page === 'chooser' || document.querySelector('dialog[open]') || !$('player').hidden || event.target instanceof HTMLInputElement) return;
  if (isAddonLink(text)) return addons.look(text);
  if (page === 'addons' || !/^(?:magnet:|https?:)/i.test(text)) return;
  show('home'); $('link').value = text; $('link').focus();
});

// ---- Choosing files ----
let choice = null; // {infoHash, name, listed, have, contents, chosen}
const maxShown = 300;
const labels = {movie: [['title', 'Title'], ['year', 'Year']], tv: [['title', 'Show']], music: [['artist', 'Artist'], ['title', 'Album'], ['year', 'Year']], other: [['title', 'Name']]};
const allFiles = () => choice.contents.groups.flatMap(group => group.files);
function showChooser(found) {
  choice = {...found, have: new Set(found.have), folded: new Map(), full: new Set()};
  choice.chosen = new Set(allFiles().filter(file => file.chosen && !choice.listed || choice.have.has(file.index)).map(file => file.index));
  $('chooser-title').textContent = found.name;
  show('chooser');
  for (const input of document.querySelectorAll('[name=type]')) { input.checked = input.value === found.contents.type; input.disabled = found.listed; }
  drawNames(); drawGroups();
  $('back').focus();
}
async function closeChooser({keep = false} = {}) {
  const closing = choice;
  choice = null; show('home');
  if (!keep) await request('discard', closing.infoHash).catch(() => {});
}
$('back').onclick = () => { closeChooser(); $('link').focus(); };
function names() { return Object.fromEntries([...$('names').querySelectorAll('input')].map(input => [input.name, input.value])); }
let nameTimer;
function drawNames() {
  $('names').replaceChildren(...labels[choice.contents.type].filter(([key]) => key in choice.contents.names).map(([key, text]) => {
    const input = make('input', {type: 'text', name: key, value: choice.contents.names[key] ?? '', maxLength: 200, disabled: choice.listed});
    input.oninput = () => { clearTimeout(nameTimer); nameTimer = setTimeout(() => refresh(names(), true), 250); };
    return make('label', {}, make('span', {textContent: text}), input);
  }));
}
async function refresh(newNames, keepChosen) {
  const mine = choice, type = document.querySelector('[name=type]:checked').value;
  try {
    const contents = await request('contents', mine.infoHash, type, newNames);
    if (choice !== mine || type !== document.querySelector('[name=type]:checked').value) return;
    mine.contents = contents;
    if (!keepChosen) { mine.chosen = new Set(allFiles().filter(file => file.chosen).map(file => file.index)); mine.folded.clear(); drawNames(); }
    drawGroups();
  } catch (error) { notify(error.message); }
}
for (const input of document.querySelectorAll('[name=type]')) input.onchange = () => { clearTimeout(nameTimer); refresh(undefined, false); };

function drawGroups() {
  const {groups} = choice.contents, many = allFiles().length > 60 && groups.length > 1;
  $('groups').replaceChildren(...groups.map(group => {
    const folded = choice.folded.get(group.title) ?? (many || (group.aside && groups.length > 1));
    const tick = make('input', {type: 'checkbox'}), list = make('ul', {className: 'group-files', hidden: folded}), fold = make('button', {className: 'quiet', textContent: folded ? 'Show' : 'Hide', type: 'button'});
    fold.setAttribute('aria-expanded', !folded); fold.setAttribute('aria-label', (folded ? 'Show ' : 'Hide ') + group.title);
    fold.onclick = () => { choice.folded.set(group.title, !folded); drawGroups(); [...$('groups').querySelectorAll('.group-head button')][groups.indexOf(group)].focus(); };
    tick.onchange = () => { for (const file of group.files) if (!choice.have.has(file.index)) tick.checked ? choice.chosen.add(file.index) : choice.chosen.delete(file.index); updateTicks(); };
    if (!folded) {
      const shown = choice.full.has(group.title) ? group.files : group.files.slice(0, maxShown);
      list.append(...shown.map(file => {
        const box = make('input', {type: 'checkbox', disabled: choice.have.has(file.index)});
        box.dataset.index = file.index;
        box.onchange = () => { box.checked ? choice.chosen.add(file.index) : choice.chosen.delete(file.index); updateTicks(); };
        const note = file.kind === 'program' ? ' (a program, not media)' : choice.have.has(file.index) ? ' (already in your library)' : '';
        return make('li', {title: file.original}, make('label', {}, box, make('span', {textContent: file.name + note, className: file.kind === 'program' ? 'warn' : ''})), make('span', {className: 'file-size', textContent: bytes(file.length)}));
      }));
      if (shown.length < group.files.length) { const more = make('button', {type: 'button', textContent: `Show all ${group.files.length} files`}); more.onclick = () => { choice.full.add(group.title); drawGroups(); }; list.append(make('li', {}, more)); }
    }
    const section = make('div', {}, make('div', {className: 'group-head'}, make('label', {}, tick, make('span', {textContent: group.title})), make('span', {className: 'group-size', textContent: `${plural(group.files.length, 'file')}, ${bytes(group.files.reduce((sum, file) => sum + file.length, 0))}`}), fold), list);
    section.tick = tick; section.group = group;
    return section;
  }));
  updateTicks();
}
function setTick(tick, files) {
  const count = files.filter(file => choice.chosen.has(file.index)).length;
  tick.checked = count > 0 && count === files.length; tick.indeterminate = count > 0 && count < files.length;
  tick.disabled = files.every(file => choice.have.has(file.index));
}
function updateTicks() {
  for (const section of $('groups').children) setTick(section.tick, section.group.files);
  for (const box of $('groups').querySelectorAll('[data-index]')) box.checked = choice.chosen.has(Number(box.dataset.index));
  const files = allFiles(), added = files.filter(file => choice.chosen.has(file.index) && !choice.have.has(file.index));
  setTick($('all'), files);
  $('all-text').textContent = `All files (${files.length})`;
  $('total').textContent = added.length ? `${plural(added.length, 'file')}, ${bytes(added.reduce((sum, file) => sum + file.length, 0))}` : 'Tick what you want';
  $('download').disabled = !added.length;
  $('play-now').disabled = !added.some(file => file.kind === 'video' || file.kind === 'audio');
  showDestination();
}
$('all').onchange = () => { for (const file of allFiles()) if (!choice.have.has(file.index)) $('all').checked ? choice.chosen.add(file.index) : choice.chosen.delete(file.index); updateTicks(); };
function showDestination() {
  const root = state.settings.root;
  if (choice) { $('destination').textContent = root ? root.replace(/[\\/]$/, '') + '\\' + choice.contents.folder.replaceAll('/', '\\') : 'No folder chosen yet'; $('change-folder').hidden = choice.listed; $('change-folder').textContent = root ? 'Change folder' : 'Choose a folder'; }
  $('settings-folder').textContent = root ?? 'Not chosen yet';
  $('settings-change').textContent = root ? 'Change folder' : 'Choose a folder';
  const torrentFolder = state.settings.torrentFolder ?? (root ? root.replace(/[\\/]$/, '') + '\\Torrent Files' : 'Not chosen yet');
  $('settings-torrent-folder').textContent = torrentFolder;
  $('settings-torrent-folder-row').hidden = state.settings.saveTorrentFiles === false;
}
const chooseFolder = button => act(button, () => request('choose-folder'));
$('change-folder').onclick = () => chooseFolder($('change-folder'));
$('settings-change').onclick = () => chooseFolder($('settings-change'));
$('settings-torrent-folder-change').onclick = () => act($('settings-torrent-folder-change'), () => request('choose-torrent-folder'));
$('details').onsubmit = event => event.preventDefault();

async function addChosen(button) {
  return act(button, async () => {
    clearTimeout(nameTimer);
    if (!choice.listed && !state.settings.root && !await request('choose-folder')) return null;
    const mine = choice, files = allFiles().filter(file => mine.chosen.has(file.index) && !mine.have.has(file.index));
    await request('add', {infoHash: mine.infoHash, type: mine.contents.type, names: names(), files: files.map(file => file.index)});
    await closeChooser({keep: true});
    return {infoHash: mine.infoHash, first: files.find(file => file.kind === 'video' || file.kind === 'audio')};
  });
}
$('download').onclick = () => addChosen($('download'));
$('play-now').onclick = async () => { const added = await addChosen($('play-now')); if (added?.first) act(null, () => playDownload(added.infoHash, added.first.index)); };

// ---- Settings ----
const asMegabytes = value => value === null || value === undefined ? '' : String(+(value / 1e6).toFixed(2));
async function refreshDefaultsStatus() {
  const row = $('settings-defaults-row');
  if (!row) return;
  try {
    const status = await request('defaults-status');
    if (!status?.supported) { row.hidden = true; return; }
    row.hidden = false;
    $('settings-defaults-status').textContent = status.registered ? 'Registered for torrents, video and music' : 'Not registered yet';
    $('settings-defaults-btn').textContent = status.registered ? 'Open Default Apps' : 'Register & set default';
  } catch { row.hidden = true; }
}
$('settings-defaults-btn').onclick = () => act($('settings-defaults-btn'), async () => {
  await request('defaults-register', {openSettings: true});
  await refreshDefaultsStatus();
  notify('Media Swarm is registered. Choose it in Windows Default Apps to finish.');
});
$('open-settings').onclick = () => {
  const {downloadLimit, uploadLimit, seedRatio, onlineArtwork, saveTorrentFiles, deleteAfterStream, toneMap} = state.settings, ratio = seedRatio === null ? 'none' : String(seedRatio);
  $('down-limit').value = asMegabytes(downloadLimit); $('up-limit').value = asMegabytes(uploadLimit);
  if (![...$('ratio').options].some(option => option.value === ratio)) $('ratio').append(new Option(`Share back ${ratio} times the size`, ratio));
  $('online-artwork').checked = onlineArtwork;
  $('delete-after-stream').checked = deleteAfterStream !== false;
  $('tone-map').checked = toneMap === true;
  $('save-torrent-files').checked = saveTorrentFiles !== false;
  $('settings-torrent-folder-row').hidden = !$('save-torrent-files').checked;
  $('ratio').value = ratio; $('settings-error').textContent = '';
  $('settings-custom-error').textContent = '';
  sources.load().then(() => sources.render());
  refreshDefaultsStatus();
  refreshUpdateState();
  $('settings').showModal();
};
$('save-torrent-files').onchange = () => { $('settings-torrent-folder-row').hidden = !$('save-torrent-files').checked; };
$('settings-cancel').onclick = () => $('settings').close();
$('settings-form').onsubmit = async event => {
  event.preventDefault();
  const limit = id => $(id).value.trim() === '' ? null : Math.round(Number($(id).value) * 1e6);
  try { await request('settings', {downloadLimit: limit('down-limit'), uploadLimit: limit('up-limit'), seedRatio: $('ratio').value === 'none' ? null : Number($('ratio').value), onlineArtwork: $('online-artwork').checked, deleteAfterStream: $('delete-after-stream').checked, toneMap: $('tone-map').checked, saveTorrentFiles: $('save-torrent-files').checked}); $('settings').close(); }
  catch (error) { $('settings-error').textContent = error.message; }
};

// ---- In-app updates (standalone Windows app) ----
let updateState = null, updateDismissed = '', updateBusy = false;
function updateCopy(st) {
  const mb = st.size ? ` (${Math.round(st.size / 1048576)} MB)` : '';
  switch (st.stage) {
    case 'checking': return {text: 'Checking for updates…', busy: true};
    case 'latest': return {text: 'You have the latest version.', action: 'check', label: 'Check for updates'};
    case 'available': return {card: true, text: `Media Swarm ${st.version} is ready to download${mb}.`, action: 'download', label: 'Download update', notes: true};
    case 'downloading': return {card: true, text: `Downloading Media Swarm ${st.version}… ${st.percent}%`, percent: st.percent, action: 'cancel', label: 'Cancel'};
    case 'ready': return {card: true, notes: true, action: 'install', label: st.installed ? 'Restart to update' : 'Close and open installer',
      text: st.installed ? `Media Swarm ${st.version} is downloaded. Restart to install it automatically.` : `Media Swarm ${st.version} is downloaded. Close Media Swarm to run the installer.`};
    case 'updated': return {card: true, text: st.note, action: 'check', label: 'Check for updates', cardAction: false, notes: true};
    case 'failed': return st.version ? {card: true, text: st.note, action: 'download', label: 'Try again', notes: true}
      : {card: /did not finish/.test(st.note), text: st.note, action: 'check', label: 'Check for updates'};
    default: return {text: 'Media Swarm checks GitHub Releases for new versions automatically.', action: 'check', label: 'Check for updates'};
  }
}
function renderUpdateUi() {
  const pane = $('settings-updates'), bar = $('update-bar');
  if (!updateState) { if (pane) pane.hidden = true; if (bar) bar.hidden = true; return; }
  const view = updateCopy(updateState);
  pane.hidden = false;
  setText($('update-version'), `v${updateState.current}`);
  $('update-auto').checked = updateState.auto !== false;
  for (const prefix of ['update-bar', 'update-pane']) {
    setText($(prefix + '-text'), view.text);
    const btn = $(prefix + '-action');
    btn.textContent = view.label ?? 'Check for updates';
    btn.disabled = !!view.busy || (updateBusy && view.action !== 'cancel');
    btn.dataset.action = view.action ?? '';
    const prog = $(prefix + '-progress');
    prog.hidden = view.percent === undefined;
    prog.firstElementChild.style.width = (view.percent ?? 0) + '%';
    $(prefix + '-notes').hidden = !view.notes;
  }
  $('update-bar-action').hidden = view.cardAction === false;
  $('update-bar-later').textContent = {downloading: 'Hide', updated: 'Close'}[updateState.stage] ?? 'Later';
  bar.hidden = !view.card || updateDismissed === updateState.stage + updateState.version;
}
async function runUpdateAction(action) {
  if (!action || (updateBusy && action !== 'cancel')) return;
  if (action !== 'download') updateBusy = true;
  renderUpdateUi();
  try {
    const method = {check: 'update-check', download: 'update-download', cancel: 'update-cancel', install: 'update-install'}[action];
    if (method) updateState = (await request(method)) ?? updateState;
  } catch (error) {
    notify(error.message);
    updateState = await request('update-state').catch(() => updateState);
  } finally {
    updateBusy = false;
    renderUpdateUi();
  }
}
async function refreshUpdateState() {
  try { updateState = await request('update-state'); } catch { updateState = null; }
  renderUpdateUi();
}
for (const id of ['update-bar-action', 'update-pane-action']) $(id).onclick = event => void runUpdateAction(event.currentTarget.dataset.action);
for (const id of ['update-bar-notes', 'update-pane-notes']) $(id).onclick = () => request('update-notes').catch(() => {});
$('update-bar-later').onclick = () => { if (updateState) { updateDismissed = updateState.stage + updateState.version; renderUpdateUi(); } };
$('update-auto').onchange = async () => { updateState = (await request('update-auto', $('update-auto').checked).catch(() => updateState)) ?? updateState; renderUpdateUi(); };
api.onAppUpdate?.(next => { updateState = next; renderUpdateUi(); });
void refreshUpdateState();

api.onUpdate(render);
api.onTv(player.heard);
api.onStopped(() => notify('The download engine stopped twice in a row. Restart Media Swarm to continue; your downloads are kept.'));
function renderLibrary(next) {
  library.render(next);
  // Start in the library once there is one.
  if (page === null) show(next.titles.length ? 'library' : 'discover');
}
api.onLibrary(renderLibrary);
addEventListener('focus', () => request('refresh').catch(() => {}));
// What Nebula's assistant asks for (../agent-tools.mjs).
const commands = {
  now: () => player.describe(),
  play: ({title, file, tv}) => library.play(title, file, tv).then(() => player.describe()),
  control: ({action, value}) => player.control(action, value),
  search: async ({text}) => { player.away(); await leave('discover'); discover.find(text); },
  link: async ({text}) => { player.away(); if (choice) await closeChooser(); look(text, 'Finding out what is inside. This can take up to a minute.'); }
};
api.onOpen?.(async payload => {
  if (!payload) return;
  if (payload.kind === 'error') { notify(payload.message); return; }
  if (payload.kind === 'magnet') {
    player.away();
    if (choice) await closeChooser();
    look(payload.target, 'Finding out what is inside. This can take up to a minute.');
    return;
  }
  if (payload.kind === 'torrent') {
    player.away();
    if (choice) await closeChooser();
    look(new Uint8Array(payload.bytes), 'Reading ' + payload.name);
    return;
  }
  if (payload.kind === 'media' && Array.isArray(payload.items) && payload.items.length) {
    if (choice) await closeChooser();
    act(null, () => player.open(payload.items.map(item => ({call: ['play-external', item.id], name: item.name, kind: item.kind})), payload.index ?? 0));
  }
});
api.onCommand?.((op, args) => { if (!Object.hasOwn(commands, op)) throw Error('Unknown request.'); return commands[op](args); });
/** Keeps trying: another window may still have the library open. */
async function begin() {
  try { render(await request('list')); } catch (error) { notify(error.message); setTimeout(begin, 2000); return; }
  $('notice').hidden = true;
  const next = await request('library').catch(() => null);
  if (next?.scanned) renderLibrary(next);
}
begin();
api.ready?.();
