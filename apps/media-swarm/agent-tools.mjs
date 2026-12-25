// What Nebula's assistant can do with Media Swarm: look at the library, play from it, use the remote, and open a search.
// It cannot remove or start downloads: a search or a link opens in the window, and the user chooses there.
const plain = text => String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The entries that fit `text` best: the same name, or else every word in it. */
export function bestNamed(entries, text, nameOf) {
  const wanted = plain(text);
  if (!wanted) return [];
  const same = entries.filter(entry => plain(nameOf(entry)) === wanted || plain(entry.title ?? entry.name) === wanted);
  return same.length ? same : entries.filter(entry => { const words = plain(nameOf(entry)).split(' '); return wanted.split(' ').every(word => words.includes(word)); });
}
const listNames = entries => entries.slice(0, 8).map(entry => `"${entry.title ?? entry.name}"${entry.year ? ` (${entry.year})` : ''}`).join(', ');
function one(entries, text, nameOf, where) {
  const found = bestNamed(entries, text, nameOf);
  if (found.length === 1) return found[0];
  if (found.length) throw Error(`Several fit "${text}": ${listNames(found)}. Ask the user which one.`);
  throw Error(`"${text}" is not in ${where}.`);
}
/** The file to play: the asked episode, the first one of a season not watched yet, or where the user left off. */
export function chooseFile(details, season, episode) {
  if (season === undefined && episode === undefined) return details.next.file;
  const files = details.groups.filter(group => !group.extra).flatMap(group => group.files).filter(file => season === undefined || file.season === season);
  const file = episode === undefined ? files.find(entry => !entry.done) ?? files[0] : files.find(entry => entry.number === episode);
  if (!file) throw Error(`The library has no ${[season !== undefined && `season ${season}`, episode !== undefined && `episode ${episode}`].filter(Boolean).join(', ')} of "${details.title}".`);
  return file.id;
}

/** call(method, ...args): asks the engine. window(op, args): asks the open window, opening it first. approve(request): asks the user. */
export function mediaSwarmTools({call, window, approve, planOnly = false}) {
  /** The library, once its folders have been read: it is still empty right after the app starts. */
  const readLibrary = async () => { for (const end = Date.now() + 30000; ;) { const library = await call('library'); if (library.scanned !== false || Date.now() > end) return library; await new Promise(done => setTimeout(done, 200)); } };
  const allowed = async (name, title, detail) => { if (!await approve({name, args: {}, risk: 'write', title, detail, undoable: true, alwaysAsk: true})) throw Error('The user declined this. Do not retry it; ask how to proceed.'); };
  const nameOf = title => [title.title, title.artist, title.year].filter(Boolean).join(' ');
  async function screen(name) {
    if (name === undefined || name === '') return undefined;
    if (/^(?:this )?(?:pc|computer|window)$/i.test(name.trim())) return null;
    const tvs = await call('tv-find');
    if (!tvs.length) throw Error('No TV was found. It has to be on and on the same network.');
    const found = /^(?:the |my )?(?:smart )?tv$/i.test(name.trim()) ? tvs : tvs.filter(tv => plain(tv.name).includes(plain(name)));
    if (found.length !== 1) throw Error(`${found.length ? 'Several TVs fit' : 'No TV is called that'}. The TVs here: ${tvs.map(tv => tv.name).join(', ')}.`);
    return {id: found[0].id, name: found[0].name};
  }
  const text = description => ({type: 'string', description}), number = description => ({type: 'integer', description});
  const tools = [
    ['media_swarm_look', 'See what is in Media Swarm, the user\'s film, show and music library: the library and what to continue, the downloads with their progress, or what is playing now.', {
      what: {type: 'string', enum: ['library', 'downloads', 'playing']}, text: text('Only library titles that fit this name.')}, ['what'], true, async ({what, text}) => {
      if (what === 'playing') return {playing: await window('now', {})};
      if (what === 'downloads') return {downloads: (await call('list')).items.slice(0, 50).map(item => ({name: item.name, state: item.state, percent: item.length ? Math.floor(100 * item.downloaded / item.length) : 100, megabytesPerSecond: +(item.downloadSpeed / 1e6).toFixed(1)}))};
      const {titles, next, problem} = await readLibrary(), found = text ? bestNamed(titles, text, nameOf) : titles;
      return {total: found.length, titles: found.slice(0, 60).map(({title, type, year, artist, count, seasons, seen, torrents}) => ({title, type, ...(year && {year}), ...(artist && {artist}), ...(type === 'tv' && {episodes: count, seasons}), ...(seen && {watched: true}), ...(torrents.length && {stillDownloading: true})})),
        ...(!text && {continueWatching: next.slice(0, 10).map(({name, episode}) => ({title: name, ...(episode && {episode: typeof episode === 'string' ? episode : `season ${episode.season}, episode ${episode.number}`})}))}), ...(problem && {problem})};
    }],
    ['media_swarm_play', 'Play a film, show or album from the Media Swarm library, in its window or on a TV. It continues where the user left off. Use media_swarm_find when it is not in the library.', {
      title: text('Name of the film, show, album or artist.'), season: number('Season of a show.'), episode: number('Episode of a show.'), on: text('A TV\'s name, "tv" when there is only one, or "this pc". Leave out to keep the current screen.')}, ['title'], false, async ({title, season, episode, on}) => {
      const chosen = one((await readLibrary()).titles, title, nameOf, 'the library. Offer to look for it with media_swarm_find'), file = chooseFile(await call('details', chosen.id), season, episode), tv = await screen(on);
      if (tv) await allowed('media_swarm_play', `Play ${chosen.title} on ${tv.name}?`, `This takes over ${tv.name}.`);
      return {playing: await window('play', {title: chosen.id, file, tv})};
    }],
    ['media_swarm_control', 'The remote for what Media Swarm plays, on this PC or a TV, and pausing or resuming a download.', {
      action: {type: 'string', enum: ['pause', 'play', 'stop', 'next', 'skip_to', 'volume', 'pause_download', 'resume_download']}, value: {type: 'number', description: 'Seconds from the start for skip_to, 0 to 100 for volume.'}, title: text('Name of the download.')}, ['action'], false, async ({action, value, title}) => {
      if (action.endsWith('_download')) { const item = one((await call('list')).items, title, entry => entry.name, 'the downloads'); await call(action === 'pause_download' ? 'pause' : 'resume', item.infoHash); return {done: true, name: item.name}; }
      if (['skip_to', 'volume'].includes(action) && !(value >= 0 && (action === 'skip_to' || value <= 100))) throw Error(action === 'volume' ? 'Give a volume from 0 to 100.' : 'Give the number of seconds to skip to.');
      return {playing: await window('control', {action, value})};
    }],
    ['media_swarm_find', 'Open Media Swarm and search for a film, show or music, or open a magnet link to see what is in it. The results show in its window and the user chooses there; nothing is downloaded by this.', {
      text: text('What to look for, or a magnet link the user gave.')}, ['text'], false, async ({text}) => {
      const link = /^magnet:/i.test(text?.trim() ?? '');
      if (!text?.trim()) throw Error('Say what to look for.');
      if (link) await allowed('media_swarm_find', 'Look inside this torrent?', 'Media Swarm connects to the people sharing it to see its files. Nothing is downloaded until you choose.\n' + text.trim().slice(0, 300));
      await window(link ? 'link' : 'search', {text: text.trim()});
      return {opened: true, note: 'The results are in the Media Swarm window. Tell the user to choose there.'};
    }]
  ];
  return tools.filter(([, , , , readOnly]) => readOnly || !planOnly).map(([name, description, properties, required, , run]) => ({
    definition: {type: 'function', function: {name, description, parameters: {type: 'object', properties, required}}}, risk: 'read', run: async args => ({data: await run(args ?? {})})}));
}
