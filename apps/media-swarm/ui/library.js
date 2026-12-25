// The library: what to continue, everything by type, and a page for each title.
import {$, make, setText} from './dom.js';
import {swarmArt} from './swarm-art.js';
import {bytes, clock, listed, minutesLeft, plural} from './words.js';

const shelves = {movie: 'Movies', tv: 'TV', music: 'Music', other: 'Other'};
const order = new Intl.Collator('en', {numeric: true, sensitivity: 'base'});
const sortName = title => title.title.replace(/^(?:the|a|an) /i, '');
const sorts = {added: (a, b) => b.added - a.added, title: (a, b) => order.compare(sortName(a), sortName(b)), year: (a, b) => (b.year ?? 0) - (a.year ?? 0) || order.compare(sortName(a), sortName(b))};
const remembered = (key, allowed) => { const value = localStorage.getItem(key); return allowed.includes(value) ? value : allowed[0]; };
export const episodeText = episode => !episode ? '' : typeof episode === 'string' ? episode : [episode.season === null ? null : `Season ${episode.season}`, episode.number === null ? null : `episode ${episode.number}`].filter(Boolean).join(', ') || episode.name;

export function createLibrary({request, act, player, show, downloads, playlists = null, openDiscover = () => {}, openDiscoverKind = () => {}}) {
  let view = {titles: [], next: [], problem: null, scanned: false}, watchData = {watchlist: [], recent: []}, open = null, season = null, drawn = '';
  let type = remembered('type', ['all', ...Object.keys(shelves)]), sort = remembered('sort', Object.keys(sorts));
  const cards = new Map();
  const picture = (url, title, square) => { if (!url) return swarmArt(title, square); const image = make('img', {src: url, alt: '', loading: 'lazy', decoding: 'async'}); image.onerror = () => image.replaceWith(swarmArt(title, square)); return image; };
  const dots = part => { const bar = make('span', {className: 'watch'}); bar.style.setProperty('--part', Math.round(part * 100) + '%'); return bar; };
  /** How far the downloads behind a title are, or null when all of it is here. */
  function arriving(torrents) {
    const items = downloads().filter(item => torrents.includes(item.infoHash)), length = items.reduce((sum, item) => sum + item.length, 0);
    if (!items.length) return null;
    const percent = Math.floor(100 * items.reduce((sum, item) => sum + item.downloaded, 0) / (length || 1));
    return items.every(item => ['paused', 'error', 'missing'].includes(item.state)) ? `Paused at ${percent}%` : `Downloading, ${percent}%`;
  }

  // ---- The shelves ----
  function about(title) {
    if (title.type === 'music') return title.artist;
    const watched = title.seen ? 'watched' : null;
    if (title.type === 'tv') return [title.seasons > 1 ? plural(title.seasons, 'season') : plural(title.count, 'episode'), watched].filter(Boolean).join(', ');
    return [title.type === 'other' ? plural(title.count, 'file') : title.year, watched].filter(Boolean).join(', ') || ' ';
  }
  function card(title) {
    const key = JSON.stringify(title), old = cards.get(title.id);
    if (old?.key === key) return old.node;
    const line = make('span', {className: 'card-line'}), node = make('button', {className: 'card' + (title.type === 'music' ? ' square' : '')}, make('span', {className: 'art'}, picture(title.poster, title.title, title.type === 'music')), make('span', {className: 'card-name', textContent: title.title}), line);
    node.dataset.focus = title.id;
    node.onclick = () => act(null, () => openTitle(title.id));
    cards.set(title.id, {key, node, line, title});
    return node;
  }
  function nextCard(entry) {
    const play = make('button', {className: 'next-play'}, make('span', {className: 'art'}, picture(entry.picture, entry.name, true)), entry.position ? dots(entry.position / entry.duration) : null);
    const what = [episodeText(entry.episode), entry.position ? minutesLeft(entry.duration - entry.position) : 'Up next'].filter(Boolean).join(', ');
    play.setAttribute('aria-label', `Continue ${entry.name}, ${what}`); play.dataset.focus = 'next-' + entry.title;
    play.onclick = () => act(play, () => playFrom(entry.title, entry.file));
    const page = make('button', {className: 'next-name', textContent: entry.name}), hide = make('button', {className: 'quiet next-hide', textContent: 'Hide'});
    page.onclick = () => act(null, () => openTitle(entry.title));
    hide.setAttribute('aria-label', `Hide ${entry.name} from continue watching`); hide.onclick = () => act(hide, () => request('hideNext', entry.title));
    return make('li', {}, play, make('div', {className: 'next-text'}, page, make('span', {textContent: what})), hide);
  }
  function keepFocus(draw) {
    const key = document.activeElement?.dataset?.focus;
    draw();
    if (key && document.activeElement?.dataset?.focus !== key) document.querySelector(`main:not([hidden]) [data-focus="${CSS.escape(key)}"]`)?.focus({preventScroll: true});
  }
  function drawWatchlist() {
    const text = $('find').value.trim().toLowerCase();
    const recent = text ? [] : (watchData.recent ?? []);
    const watchlist = (watchData.watchlist ?? []).filter(item => !text || item.title.toLowerCase().includes(text));
    $('recent-streamed').hidden = !recent.length;
    $('recent-list').replaceChildren(...recent.map(entry => {
      const sub = [entry.season != null && entry.episode != null ? `S${entry.season} E${entry.episode}` : null, entry.episodeName, entry.position && entry.duration ? minutesLeft(entry.duration - entry.position) : entry.year].filter(Boolean).join(', ');
      const openBtn = make('button', {className: 'next-play'}, make('span', {className: 'art'}, swarmArt(entry.title, true)), entry.position && entry.duration ? dots(entry.position / entry.duration) : null);
      request('discover-picture', entry.id, entry).then(url => { if (url) openBtn.firstElementChild.replaceChildren(picture(url, entry.title, true)); }).catch(() => {});
      openBtn.onclick = () => openDiscover(entry);
      const nameBtn = make('button', {className: 'next-name', textContent: entry.title});
      nameBtn.onclick = () => openDiscover(entry);
      const hideBtn = make('button', {className: 'quiet next-hide', textContent: 'Hide'});
      hideBtn.onclick = () => act(hideBtn, async () => { watchData = await request('watchlist-hide', entry.id); draw(); });
      return make('li', {}, openBtn, make('div', {className: 'next-text'}, nameBtn, make('span', {textContent: sub || 'Streamed'})), hideBtn);
    }));
    $('watchlist-shelf').hidden = !watchlist.length;
    $('watchlist-grid').replaceChildren(...watchlist.map(item => {
      const artBox = make('span', {className: 'art'}, swarmArt(item.title, item.type === 'music'));
      request('discover-picture', item.id, item).then(url => { if (url) artBox.replaceChildren(picture(url, item.title, item.type === 'music')); }).catch(() => {});
      const node = make('button', {className: 'card' + (item.type === 'music' ? ' square' : '')}, artBox, make('span', {className: 'card-name', textContent: item.title}), make('span', {className: 'card-line', textContent: [item.type === 'tv' ? 'TV' : item.type === 'movie' ? 'Movie' : null, item.year].filter(Boolean).join(', ') || ' '}));
      node.onclick = () => openDiscover(item);
      return node;
    }));
  }
  function draw() {
    const coreKinds = ['movie', 'tv', 'music'];
    const hasOther = view.titles.some(title => title.type === 'other');
    const availableKinds = hasOther ? [...coreKinds, 'other'] : coreKinds;
    const activeKind = availableKinds.includes(type) ? type : 'all';
    const wanted = activeKind === 'all' ? availableKinds : [activeKind];
    const text = $('find').value.trim().toLowerCase();
    const problem = $('library-problem'); problem.hidden = !view.problem; setText(problem, view.problem ? view.problem + '. Connect the drive, or choose another folder in Settings.' : '');
    const hasAny = view.titles.length > 0 || (watchData.watchlist?.length ?? 0) > 0 || (watchData.recent?.length ?? 0) > 0;
    $('library-empty').hidden = hasAny || !view.scanned || !!view.problem;
    $('library-tools').hidden = !hasAny;
    $('next').hidden = !view.next.length || !!text;
    const nextKey = JSON.stringify(view.next);
    if (nextKey !== drawn) { drawn = nextKey; $('next-list').replaceChildren(...view.next.map(nextCard)); }
    drawWatchlist();
    const showPlaylists = !!playlists && !text && (activeKind === 'all' || activeKind === 'music') && (playlists.list().length > 0 || activeKind === 'music');
    $('playlists-shelf').hidden = !showPlaylists;
    if (showPlaylists) playlists.renderShelf($('playlists-shelf'));
    $('kinds').replaceChildren(...['all', ...availableKinds].map(name => {
      const button = make('button', {textContent: shelves[name] ?? 'All', className: 'quiet'}); button.dataset.focus = 'kind-' + name;
      button.setAttribute('aria-pressed', name === activeKind);
      button.onclick = () => { type = name; localStorage.setItem('type', name); draw2(); };
      return button;
    }));
    const groups = wanted.map(name => [name, view.titles.filter(title => title.type === name && (!text || `${title.title} ${title.artist ?? ''}`.toLowerCase().includes(text))).sort(sorts[sort])]).filter(([, titles]) => titles.length);
    const emptySection = !groups.length && !text && activeKind !== 'all'
      ? [make('p', {className: 'muted', textContent: `No ${shelves[activeKind].toLowerCase()} in your library yet. `}, (() => { const btn = make('button', {type: 'button', className: 'quiet', textContent: `Browse ${shelves[activeKind]} in Discover`}); btn.onclick = () => openDiscoverKind(activeKind); return btn; })())]
      : [];
    $('shelves').replaceChildren(...groups.map(([name, titles]) => make('section', {}, make('h2', {textContent: shelves[name]}), make('div', {className: 'grid'}, ...titles.map(card)))),
      ...emptySection,
      ...(!groups.length && text ? [make('p', {className: 'muted', textContent: `Nothing in your library is called "${$('find').value.trim()}".`})] : []));
    for (const id of cards.keys()) if (!view.titles.some(title => title.id === id)) cards.delete(id);
    progress();
  }
  const draw2 = () => keepFocus(draw);
  /** Download progress changes every second, so only these lines are touched. */
  function progress() {
    for (const {line, title} of cards.values()) setText(line, (title.torrents.length && arriving(title.torrents)) || about(title));
    if (open && !$('title').hidden) for (const line of $('title').querySelectorAll('[data-torrent]')) setText(line, fileProgress(line.dataset.torrent, Number(line.dataset.index)));
  }
  function fileProgress(infoHash, index) { const file = downloads().find(item => item.infoHash === infoHash)?.files.find(file => file.index === index); return file ? Math.floor(file.progress * 100) + '%' : ''; }
  $('find').oninput = draw; $('sort').value = sort;
  $('sort').onchange = () => { sort = $('sort').value; localStorage.setItem('sort', sort); draw(); };

  // ---- One title ----
  const queueOf = details => details.groups.flatMap(group => group.files.map(file => ({call: ['playFile', file.id], id: file.id, kind: file.kind, infoHash: file.ready ? null : file.torrent?.infoHash, cover: details.type === 'music' ? details.poster : null, artist: details.artist ?? null, album: details.title ?? null, extra: group.extra,
    name: details.type === 'tv' && !group.extra ? `${details.title}, ${episodeText({season: file.season, number: file.number, name: ''}) || file.name}${file.number !== null && file.name !== `Episode ${file.number}` ? ': ' + file.name : ''}` : details.type === 'movie' && group.files.length === 1 && !group.extra ? details.title : file.name})));
  async function playFrom(title, file, screen) { const queue = queueOf(await request('details', title)), at = queue.findIndex(entry => entry.id === file); if (at < 0) throw Error('That is not in the library any more.'); await player.open(queue, at, screen); }
  async function openTitle(id) {
    const details = await request('details', id);
    if (open?.id !== id) season = null;
    open = details; drawTitle(); show('title'); $('title').scrollTop = 0; $('title-back').focus({preventScroll: true});
  }
  function drawTitle() {
    const {type, groups, next} = open, files = groups.filter(group => !group.extra).flatMap(group => group.files), videos = files.filter(file => file.kind === 'video'), seen = videos.length > 0 && videos.every(file => file.done);
    $('title-backdrop').replaceChildren(...(open.backdrop ? [make('img', {src: open.backdrop, alt: ''})] : []));
    $('title-art').className = 'art' + (type === 'music' ? ' square' : ''); $('title-art').replaceChildren(picture(open.poster, open.title, type === 'music'));
    setText($('title-name'), open.title);
    setText($('title-about'), [open.artist, open.year, open.runtime, listed(open.genres)].filter(Boolean).join(', '));
    setText($('title-overview'), open.overview ?? '');
    const name = episodeText(next.episode);
    setText($('title-play'), next.position ? `Continue${name && type === 'tv' ? ' ' + name.toLowerCase() : ''} from ${clock(next.position)}` : name && type === 'tv' ? 'Play ' + name.toLowerCase() : 'Play');
    $('title-play').onclick = () => act($('title-play'), () => playFrom(open.id, next.file));
    const isMusic = type === 'music';
    $('title-play-next').hidden = !isMusic;
    $('title-queue').hidden = !isMusic;
    $('title-playlist').hidden = !isMusic || !playlists;
    if (isMusic) {
      $('title-play-next').onclick = () => act($('title-play-next'), () => player.playNext(queueOf(open)));
      $('title-queue').onclick = () => act($('title-queue'), () => player.enqueue(queueOf(open)));
      $('title-playlist').onclick = () => playlists?.openPicker(queueOf(open), open.title);
    }
    $('title-seen').hidden = !videos.length; setText($('title-seen'), seen ? 'Mark as not watched' : 'Mark as watched');
    $('title-seen').onclick = () => act($('title-seen'), () => request('setWatched', videos.map(file => file.id), !seen));
    $('title-change').hidden = type === 'other';
    // A long show is one season at a time; a film or album is one list.
    const chosen = type === 'tv' && groups.length > 1 ? groups.find(group => group.title === season) ?? groups.find(group => group.files.some(file => file.id === next.file)) ?? groups[0] : null;
    $('title-seasons').replaceChildren(...(chosen ? groups : []).map(group => {
      const button = make('button', {className: 'quiet', textContent: group.title}); button.dataset.focus = 'season-' + group.title; button.setAttribute('aria-pressed', group === chosen);
      button.onclick = () => { season = group.title; keepFocus(drawTitle); };
      return button;
    }));
    // One finished film needs no list: the buttons above say it all.
    $('title-files').hidden = type === 'movie' && files.length === 1 && groups.length === 1 && files[0].ready;
    $('title-files').replaceChildren(...(chosen ? [chosen] : groups).map(group => make('section', {}, chosen || (groups.length === 1 && type !== 'other') ? null : make('h3', {textContent: group.title}), make('ul', {}, ...group.files.map(fileRow)))));
  }
  function fileRow(file) {
    const play = make('button', {className: 'file-play'}, make('span', {className: 'file-number', textContent: file.number ?? ''}), make('span', {className: 'file-name', textContent: file.name}), file.part ? dots(file.part) : null);
    play.setAttribute('aria-label', `Play ${file.number === null ? '' : file.number + ', '}${file.name}`); play.dataset.focus = file.id;
    play.onclick = () => act(play, () => playFrom(open.id, file.id));
    const size = make('span', {className: 'file-size', textContent: bytes(file.length)});
    if (!file.ready && file.torrent) { size.dataset.torrent = file.torrent.infoHash; size.dataset.index = file.torrent.index; size.textContent = fileProgress(file.torrent.infoHash, file.torrent.index); }
    const mark = file.kind === 'video' ? make('button', {className: 'quiet mark', textContent: file.done ? 'Watched' : 'Mark watched'}) : null;
    if (mark) { mark.setAttribute('aria-pressed', file.done); mark.dataset.focus = 'mark-' + file.id; mark.onclick = () => act(mark, () => request('setWatched', [file.id], !file.done)); }
    const trackActions = file.kind === 'audio' ? make('div', {className: 'track-row-actions'},
      (() => {
        const pn = make('button', {type: 'button', className: 'quiet', textContent: 'Play next', title: 'Play next in queue'});
        pn.onclick = () => act(pn, () => player.playNext([queueOf(open).find(entry => entry.id === file.id)]));
        return pn;
      })(),
      (() => {
        const q = make('button', {type: 'button', className: 'quiet', textContent: '+ Queue', title: 'Add to end of Now Playing'});
        q.onclick = () => act(q, () => player.enqueue([queueOf(open).find(entry => entry.id === file.id)]));
        return q;
      })(),
      playlists ? (() => {
        const pl = make('button', {type: 'button', className: 'quiet', textContent: '+ Playlist', title: 'Add to playlist'});
        pl.onclick = () => playlists.openPicker([queueOf(open).find(entry => entry.id === file.id)], file.name);
        return pl;
      })() : null
    ) : null;
    return make('li', {className: (file.done ? 'done ' : '') + (file.kind === 'audio' ? 'audio-track-row' : '')}, play, size, mark ?? trackActions);
  }
  $('title-back').onclick = () => { const id = open?.id; open = null; show('library'); cards.get(id)?.node.focus(); };
  $('title-folder').onclick = () => act($('title-folder'), () => request('show-title', open.id));

  // ---- Changing artwork ----
  const dialog = $('artwork');
  let looking = 0;
  async function findChoices() {
    const mine = ++looking, title = open, text = $('artwork-text').value.trim();
    if (!text) return $('artwork-text').focus();
    setText($('artwork-status'), 'Looking'); $('artwork-choices').replaceChildren();
    try {
      const found = await request('findArt', title.id, text);
      if (mine !== looking) return;
      setText($('artwork-status'), found.length ? '' : 'Nothing found under that name. Try the original title.');
      $('artwork-choices').replaceChildren(...found.map(item => {
        const button = make('button', {type: 'button', className: 'card' + (title.type === 'music' ? ' square' : '')}, make('span', {className: 'art'}, picture(item.poster, item.name, title.type === 'music')), make('span', {className: 'card-name', textContent: item.name}), make('span', {className: 'card-line', textContent: [item.artist, item.year].filter(Boolean).join(', ')}));
        button.onclick = () => use(title, item.id, text);
        return button;
      }));
    } catch (error) { if (mine === looking) setText($('artwork-status'), error.message); }
  }
  async function use(title, choice, text) {
    setText($('artwork-status'), 'Getting it');
    try { await request('setArt', title.id, choice, text); dialog.close(); } catch (error) { setText($('artwork-status'), error.message); }
  }
  $('title-change').onclick = () => {
    $('artwork-text').value = open.title; setText($('artwork-status'), ''); $('artwork-choices').replaceChildren();
    setText($('artwork-frame'), open.type === 'music' ? 'Use the cover inside the songs' : 'Use a picture from the video');
    dialog.showModal(); $('artwork-text').select();
  };
  $('artwork-form').onsubmit = event => { event.preventDefault(); findChoices(); };
  $('artwork-frame').onclick = () => use(open, 'frame');
  $('artwork-cancel').onclick = () => { looking++; dialog.close(); };

  return {
    progress, openTitle, play: playFrom,
    refreshPlaylists: () => { if (playlists) draw(); },
    setWatchlist(next) { watchData = next ?? {watchlist: [], recent: []}; draw(); },
    get count() { return view.titles.length; },
    async render(next) {
      view = next; draw2();
      if (!open) return;
      if (!view.titles.some(title => title.id === open.id)) { open = null; if (!$('title').hidden) show('library'); return; }
      const id = open.id, details = await request('details', id).catch(() => null);
      if (details && open?.id === id) { open = details; keepFocus(drawTitle); }
    }
  };
}
