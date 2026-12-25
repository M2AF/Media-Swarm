// The Nebula add-on: what is packed, the page it serves, one engine at a time, and what Nebula's assistant can do.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {collectAppFiles, dependencyFolders} from '../../nebula-apps-build.mjs';
import {baseTools, routeTools} from '../../agent-routing.mjs';
import {mediaSwarmTools} from './agent-tools.mjs';
import {pageOrigin, servePages} from './electron.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('the add-on holds everything its engine needs, and no tests', async () => {
  const names = Object.keys(await collectAppFiles('media-swarm', {root}));
  for (const name of ['apps/media-swarm/electron.mjs', 'apps/media-swarm/ui/index.html', 'apps/media-swarm/discover/catalogue.json', 'apps/stremio-tv/dlna.mjs', 'apps/stremio-addons/addons.mjs', 'node_modules/webtorrent/index.js', 'node_modules/webtorrent/LICENSE', 'node_modules/webrtc-polyfill/index.js', 'node_modules/utp-native/package.json']) assert.ok(names.includes(name), name);
  assert.ok(names.some(name => /^node_modules\/utp-native\/prebuilds\/win32-x64\/.*[.]node$/.test(name)));
  assert.deepEqual(names.filter(name => /[.]test[.]mjs$|pretend-|cast-check|prebuilds\/(?!win32-x64)/.test(name)), []);
  for (const name of await dependencyFolders(root, ['webtorrent', 'utp-native'])) assert.ok(names.includes(`node_modules/${name}/package.json`), name);
});

test('only the files of the page are served', async () => {
  let handler; await servePages({handle: (scheme, handle) => { assert.equal(scheme, 'nebula-media-swarm'); handler = handle; }});
  const get = (path, method = 'GET') => handler({url: pageOrigin + path, method});
  assert.match(await (await get('/index.html')).text(), /Content-Security-Policy/); assert.equal((await get('/app.js?v=1')).headers.get('content-type'), 'text/javascript;charset=utf-8');
  for (const path of ['/', '/../host.mjs', '/..%2fhost.mjs', '/engine/service.mjs']) assert.equal((await get(path)).status, 404);
  assert.equal((await get('/index.html', 'POST')).status, 404);
  const wanted = [...(await readFile(join(root, 'desktop.mjs'), 'utf8')).matchAll(/scheme:'([a-z-]+)'/g)].map(match => match[1]);
  assert.ok(wanted.includes('nebula-media-swarm')); assert.match(await readFile(join(root, 'desktop-boot.cjs'), 'utf8'), /nebula-media-swarm/); assert.match(await readFile(join(root, 'desktop.html'), 'utf8'), /frame-src [^;"]*nebula-media-swarm:/);
});

test('two engines never share one library: the second waits until the first is closed', {skip: process.platform !== 'win32' && 'Windows only'}, async t => {
  const data = await mkdtemp(join(tmpdir(), 'media-swarm-one-')), children = [];
  t.after(async () => { for (const child of children) child.kill(); await rm(data, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}); });
  const start = () => {
    const child = fork(join(root, 'apps/media-swarm/engine/service.mjs'), [], {env: {...process.env, MEDIA_SWARM_SERVICE: JSON.stringify({data, tools: {}, options: {natUpnp: false, natPmp: false, dht: false, tracker: false, lsd: false}})}}), waiting = new Map();
    children.push(child); child.on('message', message => waiting.get(message.id)?.(message));
    return {child, list: () => new Promise(done => { waiting.set(waiting.size + 1, done); child.send({id: waiting.size, method: 'list'}); }), close: async () => { const gone = once(child, 'exit'); child.send({method: 'close'}); await gone; }};
  };
  const first = start(); assert.deepEqual((await first.list()).result.items, []);
  const second = start(); let answer;
  for (let i = 0; i < 100 && !(answer = await Promise.race([second.list(), new Promise(done => setTimeout(done, 100))]))?.error; i++);
  assert.match(answer.error, /already open/);
  await first.close();
  for (let i = 0; i < 100 && (answer = await second.list()).error; i++) await new Promise(done => setTimeout(done, 100));
  assert.deepEqual(answer.result.items, []); await second.close();
});

test('requests about films, shows and music get the Media Swarm tools; other work does not', () => {
  const swarm = mediaSwarmTools({}).map(tool => [tool.definition.function.name, tool]), other = Array.from({length: 40}, (_, i) => [`workspace_tool${i}`, {definition: {type: 'function', function: {name: `workspace_tool${i}`}}}]);
  const handlers = new Map([...baseTools.map(name => [name, {definition: {}}]), ...other, ...swarm]), got = task => [...routeTools(task, handlers)].filter(name => name.startsWith('media_swarm_')).length;
  for (const task of ['Play Harbour on my TV', 'pause it and play the next episode', 'what is downloading?', 'Find that film about a lantern', 'Is there any jazz in Media Swarm?', 'please skip to 10 minutes']) assert.equal(got(task), 4, task);
  for (const task of ['Fix the failing test in parser.js', 'Create a folder for my notes', 'Refactor the player component']) assert.equal(got(task), 0, task);
});

test('the assistant can look, play, use the remote and search, and has to ask before it uses a TV', async () => {
  const titles = [{id: 's', type: 'tv', title: 'The Lantern Road', year: 2019, count: 3, seasons: 2, torrents: []}, {id: 'a', type: 'movie', title: 'Harbour', year: 1950, torrents: ['x']}, {id: 'b', type: 'movie', title: 'Harbour', year: 1999, torrents: []}];
  const file = (id, season, number, done = false) => ({id, season, number, done});
  const details = {title: 'The Lantern Road', next: {file: 'e2'}, groups: [{files: [file('e1', 1, 1, true), file('e2', 1, 2)]}, {files: [file('f1', 2, 1)]}, {extra: true, files: [file('x', 1, 9)]}]};
  const calls = [], asked = []; let answer = true, reading = 2; // the folders are still being read the first two times
  const engine = {library: () => reading-- > 0 ? {titles: [], next: [], problem: null, scanned: false} : ({titles, scanned: true, next: [{name: 'The Lantern Road', episode: {season: 1, number: 2}}], problem: null}), details: () => details, 'tv-find': () => [{id: 1, name: 'Living Room TV'}, {id: 2, name: 'Bedroom TV'}], list: () => ({items: [{infoHash: 'h', name: 'Some album', state: 'downloading', length: 10, downloaded: 5, downloadSpeed: 2e6}]}), pause: () => null};
  const options = {call: async (method, ...args) => { calls.push([method, ...args]); return engine[method](...args); }, window: async (op, args) => { calls.push([op, args]); return {op}; }, approve: async request => { asked.push(request.title); return answer; }};
  const tools = Object.fromEntries(mediaSwarmTools(options).map(tool => [tool.definition.function.name, args => tool.run(args).then(result => result.data)]));
  const {media_swarm_look: look, media_swarm_play: play, media_swarm_control: control, media_swarm_find: find} = tools;
  assert.equal(Object.keys(tools).length, 4); assert.deepEqual(mediaSwarmTools({...options, planOnly: true}).map(tool => tool.definition.function.name), ['media_swarm_look']);
  assert.deepEqual((await look({what: 'library', text: 'harbour'})).total, 2); assert.equal((await look({what: 'library'})).continueWatching[0].episode, 'season 1, episode 2');
  assert.deepEqual((await look({what: 'downloads'})).downloads[0], {name: 'Some album', state: 'downloading', percent: 50, megabytesPerSecond: 2});
  const played = async args => { await play(args); return calls.at(-1)[1]; };
  assert.deepEqual(await played({title: 'lantern road'}), {title: 's', file: 'e2', tv: undefined});
  assert.equal((await played({title: 'The Lantern Road', season: 2})).file, 'f1'); assert.equal((await played({title: 'The Lantern Road', season: 1, episode: 1})).file, 'e1');
  assert.equal((await played({title: 'Harbour 1999', on: 'this pc'})).tv, null); assert.deepEqual(asked, []);
  assert.deepEqual((await played({title: 'Harbour 1999', on: 'bedroom'})).tv, {id: 2, name: 'Bedroom TV'}); assert.deepEqual(asked, ['Play Harbour on Bedroom TV?']);
  await assert.rejects(play({title: 'Harbour'}), /Several fit .*1950.*1999/); await assert.rejects(play({title: 'Nothing'}), /not in the library/); await assert.rejects(play({title: 'lantern', season: 1, episode: 9}), /no season 1, episode 9/); await assert.rejects(play({title: 'lantern', on: 'tv'}), /Living Room TV, Bedroom TV/);
  answer = false; const before = calls.length; await assert.rejects(play({title: 'lantern', on: 'bedroom'}), /declined/); assert.ok(!calls.slice(before).some(([name]) => name === 'play'));
  await assert.rejects(find({text: 'magnet:?xt=urn:btih:00'}), /declined/); await find({text: ' old films '}); assert.deepEqual(calls.at(-1), ['search', {text: 'old films'}]);
  await control({action: 'pause_download', title: 'some album'}); assert.deepEqual(calls.at(-1), ['pause', 'h']); await assert.rejects(control({action: 'volume', value: 400}), /0 to 100/); await control({action: 'skip_to', value: 60}); assert.deepEqual(calls.at(-1), ['control', {action: 'skip_to', value: 60}]);
});
