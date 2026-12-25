// Real-TV check, through the same parts the window uses: streams the open film Sintel from its torrent with subtitles,
// skips ahead, pauses, then plays a file that has to be converted, and stops. It takes over the TV for about a minute and
// leaves its volume alone. Usage: node apps/media-swarm/cast-check.mjs [part of the TV's name] [--pretend]
import {execFile} from 'node:child_process';
import {mkdir, rm, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {checkDir} from '../../check-output.mjs';
import {Caster} from './engine/cast.mjs';
import {Downloads} from './engine/downloads.mjs';
import {pretendDlna} from './engine/pretend-tvs.mjs';
import {findAllTvs} from './engine/tv.mjs';

const sintel = 'magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337&tr=udp%3A%2F%2Fexplodie.org%3A6969';
const root = checkDir('media-swarm-cast'), library = join(root, 'library'), pretend = process.argv.includes('--pretend'), wanted = (process.argv.slice(2).find(word => !word.startsWith('--')) ?? '').toLowerCase();
const cues = Array.from({length: 180}, (_, i) => ({start: i * 5, end: i * 5 + 4.5, text: `Media Swarm subtitles, ${Math.floor(i * 5 / 60)}:${String(i * 5 % 60).padStart(2, '0')}`}));
let last = null, failed = false;
await mkdir(join(library, 'Movies'), {recursive: true});
const downloads = new Downloads({data: join(root, 'data'), options: {natUpnp: false, natPmp: false}}); await downloads.load();
const caster = downloads.tv = new Caster({downloads, onState: state => { last = state; }, cuesOf: async () => cues, ...(pretend && {search: async () => [(await pretendDlna()).tv]})});
async function reach(label, check, timeoutMs = 60000) {
  for (const end = Date.now() + timeoutMs; ; await new Promise(done => setTimeout(done, 200))) {
    if (last?.state === 'failed') throw Error(last.message);
    if (last && check(last)) return void console.log(label, JSON.stringify({state: last.state, position: last.position, volume: last.volume, converted: last.converted}));
    if (Date.now() > end) throw Error(`${label} was not reached: ${JSON.stringify(last)}`);
  }
}
try {
  await promisify(execFile)('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24:duration=60', '-f', 'lavfi', '-i', 'sine=duration=60', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '48', '-c:a', 'libopus', '-af', 'volume=0.1', join(library, 'Movies', 'Convert.mkv')]);
  const list = await caster.find(), tv = list.find(item => item.name.toLowerCase().includes(wanted));
  if (!tv) throw Error('No TV found. Turn it on and connect it to this network.');
  console.log('TV:', tv.name, tv.model, `(${tv.kind})`);
  await downloads.setSettings({root: library});
  const found = await downloads.inspect(sintel), film = downloads.preview(found.infoHash).files.findIndex(file => file.path.endsWith('.mp4'));
  await downloads.add({infoHash: found.infoHash, type: 'movie', names: {title: 'Sintel', year: '2010'}, files: [film]});
  const {token} = await downloads.play(found.infoHash, film, {tv: tv.id, start: 0});
  await reach('Playing:', state => state.state === 'playing' && state.position > 3);
  await caster.control(token, 'subtitles', 'made'); await reach('With subtitles:', state => state.state === 'playing' && state.position > 8);
  await caster.control(token, 'seek', 300); await reach('After skipping to 5:00:', state => state.state === 'playing' && state.position > 303 && state.position < 340);
  await caster.control(token, 'pause'); await reach('Paused:', state => state.state === 'paused', 10000);
  const file = join(library, 'Movies', 'Convert.mkv'), second = await downloads.playSaved({root: library, path: 'Movies/Convert.mkv', length: (await stat(file)).size}, {tv: tv.id, start: 20});
  await downloads.stop(token);
  await reach('Converted, from 0:20:', state => state.token === second.token && state.state === 'playing' && state.position > 23 && state.converted);
  await downloads.stop(second.token);
  console.log('Cast check passed.');
} catch (error) { failed = true; console.error('Cast check failed:', error.message); }
finally {
  await caster.close();
  await Promise.race([downloads.close(), new Promise(done => setTimeout(done, 5000))]);
  await rm(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 300}).catch(() => {});
  process.exit(failed ? 1 : 0);
}
