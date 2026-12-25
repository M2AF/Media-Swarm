// The list of screens to play on: TVs on the home network, and this PC while a TV is playing.
import {$, make} from './dom.js';

const kinds = {chromecast: 'Google Cast', dlna: 'DLNA'};

export function createTvPicker({request}) {
  const dialog = $('tv-dialog');
  let known = [], search = 0, answer = null;
  function draw(current) {
    const row = (name, line, value) => { const button = make('button', {type: 'button'}, name, make('small', {textContent: line})); button.onclick = () => { answer?.(value); dialog.close(); }; return make('li', {}, button); };
    const focused = [...$('tv-list').querySelectorAll('button')].indexOf(document.activeElement);
    $('tv-list').replaceChildren(...(current ? [row('This PC', 'Go on in this window', null)] : []),
      ...known.map(tv => row(tv.name, tv.id === current?.id ? 'Playing here now' : [tv.model, kinds[tv.kind]].filter(Boolean).join(', '), {id: tv.id, name: tv.name})));
    $('tv-list').querySelectorAll('button')[focused]?.focus();
  }
  async function look(current) {
    const mine = ++search;
    $('tv-status').textContent = 'Looking for TVs'; $('tv-again').disabled = true; draw(current);
    try {
      const found = await request('tv-find');
      if (mine !== search) return;
      known = found; draw(current);
      $('tv-status').textContent = found.length ? '' : 'No TV found. Turn it on and connect it to the same network as this PC.';
    } catch (error) { if (mine === search) $('tv-status').textContent = error.message; }
    finally { if (mine === search) $('tv-again').disabled = false; }
  }
  $('tv-cancel').onclick = () => dialog.close();
  dialog.addEventListener('close', () => { search++; answer?.(undefined); answer = null; });
  return {
    /** The chosen {id, name}, null for this PC, or undefined when nothing was chosen. */
    choose(current) {
      return new Promise(done => { answer = done; $('tv-again').onclick = () => look(current); $('tv-dialog-title').textContent = current ? 'Choose a screen' : 'Play on a TV'; dialog.showModal(); $('tv-cancel').focus(); look(current); });
    }
  };
}
