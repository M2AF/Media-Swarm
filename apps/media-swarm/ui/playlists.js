// Playlist builder & storage for Media Swarm.
// Persists named playlists in localStorage and provides an "Add to playlist" picker modal
// plus a playlist viewer/editor modal with Play All, Add to Now Playing, and track removal.
import {$, make, setText} from './dom.js';
import {plural} from './words.js';

const STORAGE_KEY = 'ms-playlists';

function loadAll() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter(p => p && typeof p.id === 'string' && typeof p.name === 'string' && Array.isArray(p.tracks)) : [];
  } catch { return []; }
}

function saveAll(list) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

export function createPlaylists({player, notify, onChange = () => {}}) {
  let playlists = loadAll();
  let pendingTracks = [];
  let viewingId = null;

  const pickDialog = $('playlist-pick');
  const viewDialog = $('playlist-view');

  const persist = () => { saveAll(playlists); onChange(playlists); };

  function create(name, initialTracks = []) {
    const clean = String(name ?? '').trim().slice(0, 80);
    if (!clean) throw Error('Enter a playlist name.');
    const entry = {
      id: 'pl-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      name: clean,
      createdAt: Date.now(),
      tracks: initialTracks.map(cleanTrack)
    };
    playlists.unshift(entry);
    persist();
    return entry;
  }

  function cleanTrack(t) {
    return {
      call: t.call,
      id: t.id ?? null,
      name: String(t.name ?? 'Track'),
      artist: t.artist ?? null,
      album: t.album ?? null,
      kind: t.kind ?? 'audio',
      cover: t.cover ?? null
    };
  }

  function addTracks(playlistId, tracks) {
    const pl = playlists.find(p => p.id === playlistId);
    if (!pl) return null;
    const list = (Array.isArray(tracks) ? tracks : [tracks]).map(cleanTrack);
    pl.tracks.push(...list);
    persist();
    notify(`Added ${plural(list.length, 'track')} to "${pl.name}".`);
    if (viewingId === playlistId && viewDialog.open) renderViewer();
    return pl;
  }

  function removeTrack(playlistId, index) {
    const pl = playlists.find(p => p.id === playlistId);
    if (!pl || index < 0 || index >= pl.tracks.length) return;
    pl.tracks.splice(index, 1);
    persist();
    if (viewingId === playlistId && viewDialog.open) renderViewer();
  }

  function reorderTrack(playlistId, from, dest) {
    const pl = playlists.find(p => p.id === playlistId);
    if (!pl || from === dest || from < 0 || dest < 0 || from >= pl.tracks.length || dest >= pl.tracks.length) return;
    const [moved] = pl.tracks.splice(from, 1);
    pl.tracks.splice(dest, 0, moved);
    persist();
    if (viewingId === playlistId && viewDialog.open) renderViewer();
  }

  function deletePlaylist(playlistId) {
    const idx = playlists.findIndex(p => p.id === playlistId);
    if (idx < 0) return;
    const [removed] = playlists.splice(idx, 1);
    persist();
    if (viewingId === playlistId && viewDialog.open) viewDialog.close();
    notify(`Deleted playlist "${removed.name}".`);
  }

  /** Opens the "Add to playlist" modal for one track or an entire album/queue. */
  function openPicker(tracks, label = '') {
    pendingTracks = (Array.isArray(tracks) ? tracks : [tracks]).filter(Boolean);
    if (!pendingTracks.length) return;
    setText($('playlist-pick-sub'), label ? `${label} (${plural(pendingTracks.length, 'track')})` : plural(pendingTracks.length, 'track'));
    $('playlist-new-name').value = '';
    renderPickerList();
    pickDialog.showModal();
  }

  function renderPickerList() {
    const ul = $('playlist-pick-list');
    $('playlist-pick-empty').hidden = playlists.length > 0;
    ul.replaceChildren(...playlists.map(pl => {
      const btn = make('button', {type: 'button', className: 'playlist-pick-btn'},
        make('strong', {textContent: pl.name}),
        make('span', {className: 'muted', textContent: plural(pl.tracks.length, 'track')})
      );
      btn.onclick = () => {
        addTracks(pl.id, pendingTracks);
        pickDialog.close();
      };
      return make('li', {}, btn);
    }));
  }

  $('playlist-new-form').onsubmit = event => {
    event.preventDefault();
    const name = $('playlist-new-name').value.trim();
    if (!name) return;
    const pl = create(name, pendingTracks);
    notify(pendingTracks.length ? `Created "${pl.name}" with ${plural(pendingTracks.length, 'track')}.` : `Created playlist "${pl.name}".`);
    pendingTracks = [];
    pickDialog.close();
  };
  $('playlist-pick-cancel').onclick = () => pickDialog.close();

  /** Opens a playlist to inspect, play, enqueue, or remove tracks. */
  function openViewer(playlistId) {
    viewingId = playlistId;
    renderViewer();
    viewDialog.showModal();
  }

  function renderViewer() {
    const pl = playlists.find(p => p.id === viewingId);
    if (!pl) { viewDialog.close(); return; }
    setText($('playlist-view-title'), pl.name);
    setText($('playlist-view-sub'), pl.tracks.length > 1 ? `${plural(pl.tracks.length, 'track')} · Drag to reorder` : plural(pl.tracks.length, 'track'));
    $('playlist-view-play').disabled = !pl.tracks.length;
    $('playlist-view-next').disabled = !pl.tracks.length;
    $('playlist-view-queue').disabled = !pl.tracks.length;
    $('playlist-view-play').onclick = () => { viewDialog.close(); player.open(pl.tracks.map(t => ({...t})), 0); };
    $('playlist-view-next').onclick = () => { player.playNext(pl.tracks.map(t => ({...t}))); viewDialog.close(); };
    $('playlist-view-queue').onclick = () => { player.enqueue(pl.tracks.map(t => ({...t}))); viewDialog.close(); };
    $('playlist-view-delete').onclick = () => deletePlaylist(pl.id);
    $('playlist-view-empty').hidden = pl.tracks.length > 0;
    let dragFrom = -1;
    const list = $('playlist-view-tracks');
    const clearDrops = () => list.querySelectorAll('.drag-over-top, .drag-over-bottom').forEach(el => el.classList.remove('drag-over-top', 'drag-over-bottom'));
    list.replaceChildren(...pl.tracks.map((tr, idx) => {
      const grip = make('span', {className: 'drag-handle', textContent: '⋮⋮', title: 'Drag to reorder'});
      grip.setAttribute('aria-hidden', 'true');
      const play = make('button', {type: 'button', className: 'playlist-track-play'},
        make('span', {className: 'file-number', textContent: String(idx + 1)}),
        make('span', {className: 'file-name', textContent: tr.name}),
        tr.artist ? make('span', {className: 'muted', textContent: tr.artist}) : null
      );
      play.onclick = () => { viewDialog.close(); player.open(pl.tracks.map(t => ({...t})), idx); };
      const nextBtn = make('button', {type: 'button', className: 'quiet', textContent: 'Play next', title: 'Play next in queue'});
      nextBtn.onclick = () => player.playNext([{...tr}]);
      const qBtn = make('button', {type: 'button', className: 'quiet', textContent: '+ Queue', title: 'Add to end of Now Playing'});
      qBtn.onclick = () => player.enqueue([{...tr}]);
      const rm = make('button', {type: 'button', className: 'quiet', textContent: '✕', title: 'Remove from playlist'});
      rm.onclick = () => removeTrack(pl.id, idx);
      const li = make('li', {className: 'playlist-row', draggable: true}, grip, play, nextBtn, qBtn, rm);
      li.addEventListener('dragstart', event => {
        dragFrom = idx;
        li.classList.add('dragging');
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(idx));
      });
      li.addEventListener('dragend', () => {
        dragFrom = -1;
        li.classList.remove('dragging');
        clearDrops();
      });
      li.addEventListener('dragover', event => {
        if (dragFrom < 0 || dragFrom === idx) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        clearDrops();
        const rect = li.getBoundingClientRect();
        li.classList.add(event.clientY > rect.top + rect.height / 2 ? 'drag-over-bottom' : 'drag-over-top');
      });
      li.addEventListener('drop', event => {
        event.preventDefault();
        if (dragFrom < 0) return;
        const rect = li.getBoundingClientRect();
        const after = event.clientY > rect.top + rect.height / 2;
        const dropIndex = after ? idx + 1 : idx;
        const dest = Math.max(0, Math.min(pl.tracks.length - 1, dragFrom < dropIndex ? dropIndex - 1 : dropIndex));
        const from = dragFrom;
        dragFrom = -1;
        clearDrops();
        reorderTrack(pl.id, from, dest);
      });
      return li;
    }));
  }
  $('playlist-view-close').onclick = () => viewDialog.close();

  /** Renders the Playlists shelf inside Library. */
  function renderShelf(container) {
    if (!container) return;
    const head = make('div', {className: 'playlist-shelf-head'},
      make('h2', {textContent: 'Playlists'}),
      (() => {
        const btn = make('button', {type: 'button', className: 'quiet', textContent: '+ New playlist'});
        btn.onclick = () => openPicker([], 'Create a new playlist');
        return btn;
      })()
    );
    if (!playlists.length) {
      container.replaceChildren(head, make('p', {className: 'muted', textContent: 'No playlists yet. Use "+ Playlist" on any album or track to start one.'}));
      return;
    }
    const grid = make('div', {className: 'playlist-grid'}, ...playlists.map(pl => {
      const cover = pl.tracks.find(t => t.cover)?.cover;
      const art = make('span', {className: 'art square'},
        cover ? make('img', {src: cover, alt: '', loading: 'lazy'}) : make('span', {className: 'playlist-art-fallback', textContent: '♫'})
      );
      const card = make('button', {type: 'button', className: 'card square'},
        art,
        make('span', {className: 'card-name', textContent: pl.name}),
        make('span', {className: 'card-line', textContent: plural(pl.tracks.length, 'track')})
      );
      card.onclick = () => openViewer(pl.id);
      return card;
    }));
    container.replaceChildren(head, grid);
  }

  return {
    list: () => playlists,
    create,
    addTracks,
    openPicker,
    openViewer,
    renderShelf
  };
}
