// Subtitles in the player: from the file itself, beside it, from the user's add-ons or a file they pick. They come as plain
// text with times and are drawn by the video itself; a TV gets them from the engine.
import {$, make} from './dom.js';

const order = new Intl.Collator('en'), names = new Intl.DisplayNames('en', {type: 'language', fallback: 'none'});
// Add-ons use library codes, which the browser does not know, and a few of their own.
const codes = {alb: 'sq', arm: 'hy', baq: 'eu', bur: 'my', chi: 'zh', cze: 'cs', dut: 'nl', fre: 'fr', geo: 'ka', ger: 'de', gre: 'el', ice: 'is', mac: 'mk', may: 'ms', per: 'fa', rum: 'ro', slo: 'sk', tib: 'bo', wel: 'cy', pob: 'pt-BR', pb: 'pt-BR', zht: 'zh-Hant', zhe: 'zh', spl: 'es-419', scc: 'sr', scr: 'hr'};
export function languageName(code) {
  const text = String(code).trim();
  try { return names.of(codes[text.toLowerCase()] ?? text.replaceAll('_', '-')) ?? (text.length > 3 ? text : text.toUpperCase()); } catch { return text; }
}

const addFile = 'add-file';
/** toTv(): the player token while a TV is playing, which then shows the subtitles. */
export function createSubtitles({request, notify, video, toTv = () => null}) {
  const select = $('subtitles'), track = video.addTextTrack('subtitles', 'Subtitles');
  let turn = 0, cues = [], offset = 0, syncOffset = 0, found = [], raised = true, playing = null, chosen = '';
  const place = cue => { cue.line = -(raised ? 4 : 1) - cue.text.split('\n').length; };
  track.mode = 'hidden';
  function updateSyncUi() {
    const box = $('sub-sync-box'), val = $('sub-sync-val');
    if (box) box.hidden = !chosen || !!toTv();
    if (val) val.textContent = (syncOffset > 0 ? '+' : '') + syncOffset.toFixed(1).replace(/\.0$/, '') + 's';
  }
  function draw() {
    track.mode = 'showing'; // the list of cues cannot be reached while it is off
    for (const cue of [...track.cues]) track.removeCue(cue);
    for (const {start, end, text} of cues) {
      const s = start - offset + syncOffset, e = end - offset + syncOffset;
      if (e > 0) { const cue = new VTTCue(Math.max(0, s), e, text); place(cue); track.addCue(cue); }
    }
    if (!cues.length) track.mode = 'hidden';
    updateSyncUi();
  }
  async function pick(id) {
    const mine = ++turn, tv = toTv();
    cues = []; draw(); chosen = id;
    try {
      if (tv) { await request('tv-control', tv, 'subtitles', id || null); return; }
      if (!id) return;
      const got = await request(id.startsWith('own-') ? 'subtitles-cues' : 'addons-cues', id);
      if (mine === turn) { cues = got; draw(); }
    } catch (error) { if (mine === turn) { select.value = chosen = ''; notify(error.message); } }
  }
  function clear() { turn++; cues = []; found = []; playing = null; chosen = ''; syncOffset = 0; draw(); select.parentElement.hidden = true; select.replaceChildren(); }
  /** Asks the add-ons for subtitles of what is playing. The language chosen last time comes on by itself. */
  async function look(token, about) {
    clear();
    if (!token) return;
    const mine = turn;
    playing = token; list(); // a file can be picked right away
    const lists = await Promise.all([request('subtitles-own', token), request('addons-subtitles', token, about ?? null)].map(asked => asked.catch(() => [])));
    if (playing !== token) return;
    found = [...found, ...lists.flat()];
    const first = list();
    if (mine === turn && first) { select.value = first; pick(first); }
  }
  /** Fills the menu, and returns what is in the language chosen last time. */
  function list() {
    const wanted = localStorage.getItem('subtitles'), languages = Map.groupBy(found.map(item => ({...item, name: item.from === 'Your file' ? 'Your files' : item.language === 'und' ? 'Other' : languageName(item.language)})), item => item.name);
    const sorted = [...languages].sort(([a], [b]) => (b === wanted) - (a === wanted) || order.compare(a, b));
    select.replaceChildren(make('option', {value: '', textContent: 'Off'}), ...sorted.map(([name, items]) => make('optgroup', {label: name}, ...items.slice(0, 30).map((item, i) => {
      const option = make('option', {value: item.id, textContent: `${name}${items.length > 1 ? ' ' + (i + 1) : ''}, ${item.label && item.label !== item.language ? item.label : item.from}`});
      if (item.from === 'Your file') option.textContent = item.label;
      option.dataset.language = item.language === 'und' ? '' : name; return option;
    }))), make('option', {value: addFile, textContent: 'Choose a file'}));
    select.parentElement.hidden = false; select.value = chosen;
    return languages.get(wanted)?.[0].id ?? '';
  }
  const file = $('subtitle-file');
  file.onchange = async () => {
    const [picked] = file.files, token = playing; file.value = '';
    if (!picked || !token) return;
    try {
      if (picked.size > 16 * 1024 * 1024) throw Error('That subtitle file is too large.');
      const added = await request('subtitles-add', picked.name, new Uint8Array(await picked.arrayBuffer()));
      if (playing !== token) return;
      found = [added, ...found]; list(); select.value = added.id; pick(added.id);
    } catch (error) { notify(error.message); }
  };
  select.onchange = () => {
    if (select.value === addFile) { select.value = chosen; file.click(); return; }
    localStorage.setItem('subtitles', select.selectedOptions[0]?.dataset.language ?? ''); pick(select.value);
  };
  function adjustSync(delta) {
    if (!chosen || toTv()) return;
    syncOffset = Math.round((syncOffset + delta) * 10) / 10;
    if (cues.length) draw(); else updateSyncUi();
  }
  function cycle() {
    const opts = [...select.options].filter(o => o.value !== addFile);
    if (opts.length <= 1) return;
    const idx = opts.findIndex(o => o.value === select.value);
    const nextOpt = opts[(idx + 1) % opts.length];
    select.value = nextOpt.value;
    select.dispatchEvent(new Event('change'));
  }
  if ($('sub-sync-minus')) $('sub-sync-minus').onclick = () => adjustSync(-0.5);
  if ($('sub-sync-plus')) $('sub-sync-plus').onclick = () => adjustSync(0.5);
  /** While the controls are visible, subtitles stand above them. */
  function raise(up) { if (raised !== up) { raised = up; for (const cue of track.cues ?? []) place(cue); } }
  return {look, clear, raise, adjustSync, cycle, /** Puts the chosen ones on the screen that plays now. */ again: () => { if (chosen || toTv()) pick(chosen); }, shift: seconds => { if (seconds !== offset) { offset = seconds; if (cues.length) draw(); } }};
}
