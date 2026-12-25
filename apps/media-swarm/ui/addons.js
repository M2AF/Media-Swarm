// Stremio add-ons: installing them, browsing their catalogues, and a page for each title with the streams they offer.
// The add-ons' own words are shown as they are, because each writes its streams in its own way.
import {$, make, setText} from './dom.js';
import {moveLogo} from './logo.js';
import {swarmArt} from './swarm-art.js';
import {bytes, listed, plural} from './words.js';

const typeNames = {movie: 'films', series: 'shows', tv: 'live TV', channel: 'channels'};
const inRow = 18, atFirst = 12, kindOf = {movie: 'movie', series: 'tv'};
const capital = text => text[0].toUpperCase() + text.slice(1), named = type => typeNames[type] ?? type;
/** A link to an add-on, as the Install buttons on add-on pages give. */
export const isAddonLink = text => /^stremio:\/\/|^https?:\/\/\S+\/manifest\.json(?:\?\S*)?$/i.test(text);

export function createAddons({request, act, show, player, playDownload, showChooser, find, settings, downloads}) {
  let installed = [], tab = null, community = null, shelves = 0, list = null, open = null, season = null, looking = 0, openedVideo = null, back = 'addons';
  const taken = new Map(); // stream -> the download it became
  const button = (text, task, className = '', label = null) => { const node = make('button', {type: 'button', textContent: text, className}); if (label) node.setAttribute('aria-label', label); node.onclick = () => task(node); return node; };
  const problem = (text, again) => make('p', {className: 'problem'}, text + ' ', again ? button('Try again', again, 'quiet') : null);

  // ---- Pictures and cards ----
  function art(name, url, className = 'art') {
    const box = make('span', {className}), drawn = () => box.replaceChildren(swarmArt(name, className.includes('square')));
    if (!url) drawn(); else { const image = make('img', {src: url, alt: '', loading: 'lazy', decoding: 'async'}); image.onerror = drawn; box.append(image); }
    return box;
  }
  function cardNode(card, from) {
    const node = make('button', {className: `card ${card.shape}`}, art(card.name, card.poster, 'art ' + card.shape), make('span', {className: 'card-name', textContent: card.name}), make('span', {className: 'card-line', textContent: card.release ?? ' '}));
    node.onclick = () => openTitle(card, from);
    return node;
  }
  const shelfHead = (title, about, more) => make('div', {className: 'shelf-head'}, make('h2', {textContent: title}), make('p', {className: 'muted', textContent: about}), more ?? null);

  // ---- The Add-ons page ----
  const logo = item => { const box = make('span', {className: 'addon-logo', textContent: item.name[0].toUpperCase()}); if (item.logo) { const image = make('img', {src: item.logo, alt: '', loading: 'lazy'}); image.onload = () => box.replaceChildren(image); image.onerror = () => {}; box.append(image); } return box; };
  function facts(item) {
    const {offers} = item, gives = [offers.streams && 'streams', offers.catalogues && plural(offers.catalogues, 'catalogue'), offers.subtitles && 'subtitles', offers.titles && 'title details'].filter(Boolean);
    const types = item.types.map(named).slice(0, 6);
    return (gives.length ? capital(listed(gives)) : 'Needs setting up') + (types.length ? ` for ${listed(types)}` : '');
  }
  const notes = item => [item.adult && 'Has adult content.', item.p2p && 'Uses torrents, so others can see your internet address.', item.wantsHistory && 'Asks for what you watch. Media Swarm does not send that.'].filter(Boolean).join(' ');
  function addonRow(item, ...actions) {
    const note = notes(item);
    return make('li', {className: item.on === false ? 'off' : ''}, logo(item), make('div', {className: 'addon-about'}, make('h3', {textContent: item.name}), item.description ? make('p', {className: 'addon-words', textContent: item.description}) : null,
      make('p', {className: 'muted', textContent: `${facts(item)}. ${item.server}`}), note ? make('p', {className: 'muted', textContent: note}) : null), make('div', {className: 'addon-actions'}, ...actions.filter(Boolean)));
  }
  const setUp = id => button('Set up', node => act(node, async () => { await request('addons-setup', id); setText($('addon-error'), ''); $('addon-address').placeholder = 'Paste the link its page gives you'; $('addon-address').focus(); }));
  function offerRow(offer, done = () => {}) {
    if (offer.installed || installed.some(item => item.id === offer.offer)) return addonRow(offer, make('span', {className: 'muted', textContent: 'Installed'}));
    return addonRow(offer, offer.configurable ? setUp(offer.offer) : null, offer.needsSetup ? null : button('Install', node => act(node, async () => { changed(await request('addons-install', offer.offer)); done(); }), 'primary', `Install ${offer.name}`));
  }
  function changed(next) { installed = next; drawInstalled(); drawCommunity(); shelves++; $('addon-browse').replaceChildren(); if (tab === 'browse') drawBrowse(); }

  function drawInstalled() {
    setText($('addon-tabs').children[1], installed.length ? `Installed (${installed.length})` : 'Installed');
    $('addon-installed').replaceChildren(installed.length ? make('ul', {className: 'addon-list'}, ...installed.map((item, i) => {
      const box = make('input', {type: 'checkbox', checked: item.on}); box.setAttribute('aria-label', `Use ${item.name}`);
      box.onchange = () => act(box, async () => changed(await request('addons-turn', item.id, box.checked)));
      const move = (text, by, off) => { const node = button(text, node => act(node, async () => { changed(await request('addons-move', item.id, by)); [...$('addon-installed').querySelectorAll('li')][i + by]?.querySelector(`[data-by="${by}"]:not(:disabled), button`)?.focus(); }), 'quiet', `Move ${item.name} ${by < 0 ? 'up' : 'down'}`); node.disabled = off; node.dataset.by = by; return node; };
      return addonRow(item, make('label', {className: 'tick'}, box, make('span', {textContent: 'On'})), item.configurable ? setUp(item.id) : null, installed.length > 1 ? move('Up', -1, i === 0) : null, installed.length > 1 ? move('Down', 1, i === installed.length - 1) : null,
        button('Remove', node => act(node, async () => changed(await request('addons-remove', item.id))), 'quiet', `Remove ${item.name}`));
    })) : nothing('No add-ons yet', 'Stremio add-ons bring catalogues, streams and subtitles. Pick one from the community, or paste its address above.'));
  }
  const nothing = (title, text) => make('p', {className: 'empty'}, make('img', {src: 'logo-still.svg', alt: ''}), make('strong', {textContent: title}), text, button('See community add-ons', () => choose('community'), 'primary'));

  function drawCommunity() {
    if (!community) return;
    const words = $('addon-find').value.trim().toLowerCase(), offers = $('addon-offers').value;
    const fits = community.filter(item => ($('addon-adult').checked || !item.adult) && (!offers || item.offers[offers]) && (!words || `${item.name} ${item.description}`.toLowerCase().includes(words)));
    setText($('addon-community-status'), fits.length ? `${plural(fits.length, 'add-on')} from Stremio’s public list. Other people make and run them.` : 'No add-on fits. Many more are shared as links; paste one above.');
    $('addon-community-list').replaceChildren(...fits.map(item => offerRow(item)));
  }
  async function loadCommunity() {
    if (community) return drawCommunity();
    setText($('addon-community-status'), 'Getting the list');
    try { community = await request('addons-directory'); drawCommunity(); } catch (error) { $('addon-community-status').replaceChildren(problem(`The list could not be loaded. ${error.message}`, loadCommunity)); }
  }
  for (const id of ['addon-find', 'addon-offers', 'addon-adult']) $(id).addEventListener('input', drawCommunity);

  /** A shelf that fills itself when it comes into view: many add-ons have dozens of catalogues. */
  const seen = new IntersectionObserver(entries => { for (const {target, isIntersecting} of entries) if (isIntersecting) { seen.unobserve(target); target.fill(); } }, {rootMargin: '300px'});
  async function drawBrowse() {
    const mine = ++shelves, box = $('addon-browse');
    let catalogues;
    try { catalogues = await request('addons-catalogues'); } catch (error) { return box.replaceChildren(problem(error.message, drawBrowse)); }
    if (mine !== shelves) return;
    if (!catalogues.length) return box.replaceChildren(installed.some(item => item.on) ? make('p', {className: 'muted addon-none', textContent: 'Your add-ons have no catalogues to browse. They add streams or subtitles to films and shows: search in Discover, open a title and choose Streams from add-ons.'}) : nothing('No add-ons yet', 'Stremio add-ons bring catalogues, streams and subtitles. Pick one from the community, or paste its address above.'));
    box.replaceChildren(...catalogues.map(item => {
      const row = make('div', {className: 'row'}, make('span', {className: 'card waiting'})), section = make('section', {}, shelfHead(item.name, `${capital(named(item.type))}, ${item.from}`, button('Show all', () => openList(item), 'quiet', `Show all of ${item.name}`)), row);
      section.fill = async () => {
        try {
          const {titles} = await request('addons-catalogue', item.addon, item.type, item.id, {});
          row.replaceChildren(...titles.length ? titles.slice(0, inRow).map(card => cardNode(card, 'addons')) : [make('p', {className: 'muted', textContent: 'This catalogue is empty at the moment.'})]);
        } catch (error) { row.replaceChildren(problem(error.message, section.fill)); }
      };
      seen.observe(section);
      return section;
    }));
  }

  function choose(name) {
    tab = name;
    for (const node of $('addon-tabs').children) { node.setAttribute('aria-pressed', node.dataset.tab === name); $('addon-' + node.dataset.tab).hidden = node.dataset.tab !== name; }
    if (name === 'browse' && !$('addon-browse').childElementCount) drawBrowse();
    if (name === 'community') loadCommunity();
  }
  for (const node of $('addon-tabs').children) node.onclick = () => choose(node.dataset.tab);
  const loaded = request('addons-list').then(next => { installed = next; drawInstalled(); }, () => {});
  async function start() { await loaded; if (!tab) choose(installed.length ? 'browse' : 'community'); }

  async function look(address) {
    const mine = ++looking;
    show('addons'); $('addon-address').value = address; setText($('addon-error'), ''); $('addon-offer').replaceChildren(make('p', {className: 'muted', textContent: 'Looking at the add-on'}));
    try {
      const offer = await request('addons-look', address);
      if (mine !== looking) return;
      $('addon-address').value = '';
      showOffers([offer]);
    } catch (error) { if (mine === looking) { $('addon-offer').replaceChildren(); setText($('addon-error'), error.message); } }
  }
  function showOffers(offers, failed = []) {
    const can = offers.filter(offer => !offer.installed && !offer.needsSetup), all = can.length > 1 ? button(`Install all ${can.length}`, node => act(node, async () => {
      let next = installed;
      try { for (const offer of can) if (!next.some(item => item.id === offer.offer)) next = await request('addons-install', offer.offer, true); } finally { changed(next); }
      $('addon-offer').replaceChildren(); choose('installed');
    }), 'primary') : null;
    $('addon-offer').replaceChildren(...[all, failed.length ? make('ul', {className: 'problem addon-failed'}, ...failed.map(({server, why}) => make('li', {textContent: `${server}: ${why}`}))) : null,
      make('ul', {className: 'addon-list'}, ...offers.map(offer => offerRow(offer, () => { if (offers.length === 1) { $('addon-offer').replaceChildren(); choose('installed'); } else showOffers(offers.map(item => item === offer ? {...item, installed: true} : item), failed); })))].filter(Boolean));
    ($('addon-offer').querySelector('.primary') ?? $('addon-offer').querySelector('button'))?.focus();
  }
  /** Shows what is in a pasted list or a file, to install one by one or all together. */
  async function bring(task) {
    const mine = ++looking;
    show('addons'); setText($('addon-error'), ''); $('addon-offer').replaceChildren(make('p', {className: 'muted', textContent: 'Looking at the add-ons'}));
    try { const found = await task(); if (mine !== looking) return; if (found) { $('addon-address').value = ''; showOffers(found.offers, found.failed); } else $('addon-offer').replaceChildren(); }
    catch (error) { if (mine === looking) { $('addon-offer').replaceChildren(); setText($('addon-error'), error.message); } }
  }
  const bringFiles = files => bring(async () => {
    const all = {offers: [], failed: []};
    for (const file of files) try { if (file.size > 8 * 1024 * 1024) throw Error('This file is too large for a list of add-ons.'); const found = await request('addons-import', await file.text()); all.offers.push(...found.offers.filter(offer => !all.offers.some(item => item.offer === offer.offer))); all.failed.push(...found.failed); } catch (error) { all.failed.push({server: file.name, why: error.message}); }
    return all;
  });
  $('addon-file').onclick = () => $('addon-files').click();
  $('addon-files').onchange = () => { const files = [...$('addon-files').files]; $('addon-files').value = ''; if (files.length) bringFiles(files); };
  $('addon-folder').onclick = () => bring(async () => { const offer = await request('addons-folder'); return offer && {offers: [offer]}; });
  // A box of one line would join a pasted list into one address.
  $('addon-address').addEventListener('paste', event => { const text = event.clipboardData.getData('text/plain').trim(); if (/\s/.test(text)) { event.preventDefault(); bring(() => request('addons-import', text.replace(/\s+/g, '\n'))); } });
  $('addon-form').onsubmit = event => { event.preventDefault(); const address = $('addon-address').value.trim(); if (address) look(address); else $('addon-address').focus(); };

  // ---- One catalogue ----
  function openList(item) {
    list = {...item, skip: 0, seen: new Set(), genre: item.needsGenre ? item.genres[0] : ''};
    setText($('addon-list-name'), item.name); setText($('addon-list-from'), `${capital(named(item.type))}, ${item.from}`);
    $('addon-genre-box').hidden = !item.genres.length;
    $('addon-genre').replaceChildren(...item.needsGenre ? [] : [make('option', {value: '', textContent: 'All genres'})], ...item.genres.map(genre => make('option', {value: genre, textContent: genre})));
    show('addon-list'); $('addon-list').scrollTop = 0; $('addon-list-back').focus({preventScroll: true});
    $('addon-list-cards').replaceChildren(); more();
  }
  async function more() {
    const mine = list, {genre, skip} = mine, again = () => mine === list && genre === mine.genre;
    setText($('addon-list-status'), 'Getting titles'); $('addon-list-more').hidden = true;
    try {
      const {titles, count} = await request('addons-catalogue', mine.addon, mine.type, mine.id, {genre, skip});
      if (!again()) return;
      const fresh = titles.filter(card => !mine.seen.has(card.id));
      for (const card of fresh) mine.seen.add(card.id);
      mine.skip = skip + count;
      $('addon-list-cards').append(...fresh.map(card => cardNode(card, 'addon-list')));
      setText($('addon-list-status'), mine.seen.size ? '' : 'This catalogue is empty at the moment.');
      // An add-on that ignores the page number sends the same titles again: that is the end.
      $('addon-list-more').hidden = !mine.pages || !fresh.length;
    } catch (error) { if (again()) $('addon-list-status').replaceChildren(problem(error.message, more)); }
  }
  $('addon-genre').onchange = () => { list.genre = $('addon-genre').value; list.skip = 0; list.seen = new Set(); $('addon-list-cards').replaceChildren(); more(); };
  $('addon-list-more').onclick = more;
  $('addon-list-back').onclick = () => show('addons');

  // ---- Search results, below Discover's own ----
  let query = null, asked = 0;
  function filter(kind) { for (const section of $('addon-results').children) section.hidden = !!kind && kind !== 'all' && kindOf[section.dataset.type] !== kind; $('addon-results').hidden = query === null; }
  async function search(text) {
    const mine = ++asked;
    query = text; $('addon-results').replaceChildren(); $('addon-results').hidden = text === null;
    if (text === null) return;
    const places = await request('addons-searches').catch(() => []);
    if (mine !== asked) return;
    // Each add-on's results appear when it answers, always in the add-ons' order.
    $('addon-results').replaceChildren(...places.map(place => { const section = make('section'); section.dataset.type = place.type; return section; }));
    await Promise.all(places.map(async (place, i) => {
      const {titles} = await request('addons-catalogue', place.addon, place.type, place.id, {search: text}).catch(() => ({titles: []}));
      if (mine === asked && titles.length) $('addon-results').children[i].append(shelfHead(capital(named(place.type)), `From ${place.from}` + (places.filter(other => other.addon === place.addon && other.type === place.type).length > 1 ? `, ${place.name}` : '')), make('div', {className: 'row'}, ...titles.slice(0, 40).map(card => cardNode(card, 'discover'))));
    }));
  }

  // ---- One title ----
  async function openTitle(card, from) {
    back = from; open = {...card, loading: true, videos: []}; season = null; openedVideo = null;
    drawTitle(); show('addon-title'); $('addon-title').scrollTop = 0; $('addon-title-back').focus({preventScroll: true});
    const mine = open;
    try { const found = await request('addons-title', card.type, card.id, card.addon ?? null); if (open !== mine) return; open = found; drawTitle(); }
    catch (error) { if (open === mine) { open.loading = false; $('addon-title-status').replaceChildren(problem(error.message, () => openTitle(card, from))); } }
  }
  const seasonName = number => number === null ? 'Episodes' : number === 0 ? 'Specials' : `Season ${number}`;
  function drawTitle() {
    const square = open.shape === 'square';
    $('addon-title-art').replaceChildren(art(open.name, open.poster, 'art ' + (square ? 'square' : ''))); $('addon-title-art').className = 'art ' + (square ? 'square' : '');
    setText($('addon-title-name'), open.name);
    setText($('addon-title-about'), [open.release, open.runtime, open.genres?.length ? listed(open.genres.slice(0, 3)) : null, open.rating ? `IMDb ${open.rating}` : null].filter(Boolean).join(', '));
    setText($('addon-title-overview'), open.description ?? ''); setText($('addon-title-people'), open.cast?.length ? `With ${listed(open.cast.slice(0, 4))}` : '');
    setText($('addon-title-status'), open.loading ? 'Getting the details' : '');
    const seasons = [...new Set(open.videos.map(video => video.season))];
    // Start with the season of the newest episode that is out.
    if (!seasons.includes(season)) season = seasons.includes(1) ? 1 : seasons[0] ?? null;
    $('addon-seasons').replaceChildren(...(seasons.length > 1 ? seasons : []).map(number => {
      const node = button(seasonName(number), () => { season = number; openedVideo = null; drawTitle(); $('addon-seasons').querySelector('[aria-pressed=true]').focus(); }, 'quiet'); node.setAttribute('aria-pressed', number === season); return node;
    }));
    if (open.loading) return $('addon-streams').replaceChildren();
    if (open.videoId) { const box = make('div'); $('addon-streams').replaceChildren(box); return fillStreams(box, open.videoId, open.name); }
    const videos = open.videos.filter(video => video.season === season);
    $('addon-streams').replaceChildren(videos.length ? make('ul', {className: 'addon-episodes'}, ...videos.map(v => videoRow(v, videos))) : make('p', {className: 'muted', textContent: 'This add-on lists no episodes here.'}));
  }
  function videoRow(video, seasonVideos = []) {
    const box = make('div', {className: 'addon-episode-streams', hidden: true}), out = video.released ? new Date(video.released) : null, later = out && out > new Date();
    // Midnight means that only the day is known, so it is not moved to the local time.
    const day = out?.toLocaleDateString('en', {year: 'numeric', month: 'long', day: 'numeric', ...(/T00:00:00/.test(video.released) && {timeZone: 'UTC'})});
    const node = make('button', {className: 'addon-episode', type: 'button'}, make('span', {className: 'file-number', textContent: video.episode ?? ''}), video.thumbnail ? art(video.title, video.thumbnail, 'art landscape') : null,
      make('span', {className: 'addon-episode-text'}, make('span', {className: 'file-name', textContent: video.title}), day ? make('span', {className: 'muted', textContent: later ? `Out on ${day}` : day}) : null));
    node.setAttribute('aria-expanded', false);
    node.onclick = () => {
      const opening = box.hidden;
      if (openedVideo) { openedVideo.box.hidden = true; openedVideo.box.replaceChildren(); openedVideo.node.setAttribute('aria-expanded', false); openedVideo = null; }
      if (!opening) return;
      box.hidden = false; node.setAttribute('aria-expanded', true); openedVideo = {box, node};
      fillStreams(box, video.id, [open.name, video.season !== null && video.episode !== null ? `S${video.season} E${video.episode}` : null, video.title].filter(Boolean).join(' - '), seasonVideos);
      node.scrollIntoView({block: 'start'});
    };
    return make('li', {}, node, box);
  }

  // ---- Streams ----
  const streamQuality = s => /\b(2160p|4k|1080p|720p|480p)\b/i.exec(`${s.name ?? ''} ${s.description ?? ''}`)?.[1]?.toLowerCase() ?? null;
  const streamProvider = s => /⚙️\s*([^\n]+)/u.exec(`${s.name ?? ''}\n${s.description ?? ''}`)?.[1]?.trim().toLowerCase() ?? null;
  function pickAddonStream(streams, preferred) {
    const playable = streams.filter(s => s.how === 'torrent' || s.how === 'web');
    if (!playable.length) return null;
    const sameHow = playable.filter(s => s.how === preferred.how), pool = sameHow.length ? sameHow : playable;
    return pool.find(s => preferred.provider && preferred.quality && streamProvider(s) === preferred.provider && streamQuality(s) === preferred.quality)
      ?? pool.find(s => preferred.provider && streamProvider(s) === preferred.provider)
      ?? pool.find(s => preferred.quality && streamQuality(s) === preferred.quality)
      ?? pool[0];
  }
  function addonSeasonQueue({type, showId, showName, sourceAddon, seasonVideos, currentVideoId, currentEntry, preferred}) {
    const at = seasonVideos.findIndex(v => v.id === currentVideoId);
    if (at < 0 || seasonVideos.length <= 1) return null;
    const queue = seasonVideos.map((v, i) => {
      if (i === at) return currentEntry;
      const epName = [showName, v.season !== null && v.episode !== null ? `S${v.season} E${v.episode}` : null, v.title].filter(Boolean).join(' - ');
      return {
        name: epName,
        kind: 'video',
        resolve: async () => {
          const streams = await request('addons-streams', sourceAddon, type, showId, v.id);
          const picked = pickAddonStream(streams ?? [], preferred);
          if (!picked) throw Error(`No playable stream from the same source for ${epName}.`);
          const epAbout = {type, videoId: v.id, stream: picked.id};
          if (picked.how === 'torrent') {
            const got = await request('addons-get', picked.id, {temporary: true});
            taken.set(picked.id, got); progress();
            return {call: ['play', got.infoHash, got.index], infoHash: got.infoHash, about: epAbout};
          }
          return {call: ['addons-play', picked.id], about: epAbout};
        }
      };
    });
    return {queue, at};
  }
  async function fillStreams(box, videoId, name, seasonVideos = []) {
    const {type, id} = open;
    let sources;
    try { sources = await request('addons-sources', type, id, videoId); } catch (error) { return box.replaceChildren(problem(error.message)); }
    if (!sources.length) return box.replaceChildren(make('p', {className: 'muted'}, 'None of your add-ons has streams for this. ', button('Find add-ons', () => { show('addons'); $('addon-offers').value = 'streams'; choose('community'); drawCommunity(); }, 'quiet')));
    box.replaceChildren(...sources.map(source => {
      const status = make('p', {className: 'muted', textContent: 'Asking for streams'}), section = make('section', {className: 'addon-source'}, make('h3', {textContent: source.name}), status);
      const ask = async () => {
        setText(status, 'Asking for streams');
        try {
          const streams = await request('addons-streams', source.addon, type, id, videoId);
          if (!streams.length) return setText(status, 'Has nothing for this one.');
          const ctx = {type, videoId, name, sourceAddon: source.addon, seasonVideos};
          const rows = make('ul', {className: 'addon-stream-list'}, ...streams.slice(0, atFirst).map(stream => streamRow(stream, ctx)));
          status.remove(); section.append(rows);
          if (streams.length > atFirst) { const rest = button(`Show all ${streams.length} streams`, () => { rows.append(...streams.slice(atFirst).map(stream => streamRow(stream, ctx))); rows.children[atFirst].querySelector('button')?.focus(); rest.remove(); progress(); }, 'quiet'); section.append(rest); }
          progress();
        } catch (error) { status.replaceChildren(problem(error.message, ask)); }
      };
      ask();
      return section;
    }));
  }
  const wait = async (text, task) => { const box = $('addon-wait'); setText(box.lastElementChild, text); moveLogo(box.firstElementChild, true); box.hidden = false; try { return await task(); } finally { box.hidden = true; } };
  function streamRow(stream, {type, videoId, name, sourceAddon, seasonVideos = []}) {
    const about = {type, videoId, stream: stream.id}, what = (stream.name ?? stream.description ?? 'this stream').split('\n')[0], mine = open;
    const preferred = {how: stream.how, provider: streamProvider(stream), quality: streamQuality(stream)};
    const take = play => node => act(node, async () => {
      if (!settings().root && !await request('choose-folder')) return;
      const got = await wait(play ? 'Getting it ready' : 'Adding it to your downloads', () => request('addons-get', stream.id, {temporary: !!play}));
      taken.set(stream.id, got); progress();
      if (play && open === mine && !$('addon-title').hidden) {
        const queued = addonSeasonQueue({type, showId: mine.id, showName: mine.name, sourceAddon, seasonVideos, currentVideoId: videoId, currentEntry: {call: ['play', got.infoHash, got.index], infoHash: got.infoHash, name, kind: 'video', about}, preferred});
        if (queued) await player.open(queued.queue, queued.at);
        else await playDownload(got.infoHash, got.index, about);
      }
    });
    const playWeb = () => {
      const currentEntry = {call: ['addons-play', stream.id], name, kind: 'video', about};
      const queued = addonSeasonQueue({type, showId: mine.id, showName: mine.name, sourceAddon, seasonVideos, currentVideoId: videoId, currentEntry, preferred});
      return queued ? player.open(queued.queue, queued.at) : player.open([currentEntry], 0);
    };
    const inside = () => { const {link} = stream; if (link.to === 'search') find(link.text); else openTitle({type: link.type, id: link.id, name: what}, back); };
    const actions = {
      torrent: () => { const download = button('Download', take(false), '', `Download ${what}`); download.dataset.stream = stream.id; return [button('Play', take(true), 'primary', `Play ${what}`), download, button('Choose files', node => act(node, async () => showChooser(await wait('Looking inside', () => request('addons-choose', stream.id)))), 'quiet', `Choose files of ${what}`)]; },
      web: () => [button('Play', node => act(node, playWeb), 'primary', `Play ${what}`)],
      page: () => [button(`Open ${stream.site}`, node => act(node, () => request('addons-visit', stream.id)))],
      inside: () => [button('Open', inside, '', `Open ${what}`)],
      none: () => stream.why ? [make('span', {className: 'muted', textContent: stream.why})] : []
    }[stream.how]();
    // Size and file name are only added when the add-on's own text leaves them out.
    const text = stream.description ?? stream.filename ?? '', size = stream.size && !/\d\s?[KMGT]i?B/i.test(`${stream.name} ${text}`) ? bytes(stream.size) : null;
    return make('li', {}, make('strong', {className: 'addon-stream-name', textContent: stream.name ?? ''}), make('span', {className: 'addon-stream-text', textContent: [text, size].filter(Boolean).join('\n')}), make('div', {className: 'version-actions'}, ...actions));
  }
  /** The Download buttons of streams already added show how far they are. */
  function progress() {
    if ($('addon-title').hidden) return;
    for (const node of $('addon-title').querySelectorAll('[data-stream]')) {
      const got = taken.get(node.dataset.stream), part = got && downloads().find(item => item.infoHash === got.infoHash)?.files.find(file => file.index === got.index)?.progress;
      setText(node, part === undefined ? 'Download' : part >= 1 ? 'Downloaded' : `${Math.floor(part * 100)}% here`); node.classList.toggle('has', part !== undefined);
    }
  }
  $('addon-title-back').onclick = () => { open = null; $('addon-streams').replaceChildren(); show(back); };

  /** Whether any add-on in use has streams for films or shows. */
  const streams = type => installed.some(item => item.on && item.offers.streams && item.types.includes(type === 'tv' ? 'series' : 'movie'));
  return {start, look, bringFiles, search, filter, openTitle, progress, streams};
}
