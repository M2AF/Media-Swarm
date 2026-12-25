import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, test} from 'node:test';
import {promisify} from 'node:util';
import {Caster, writeCues} from './cast.mjs';
import {Downloads} from './downloads.mjs';
import {tvPlan} from './playback.mjs';
import {pretendChromecast, pretendDlna} from './pretend-tvs.mjs';
import {OwnSubtitles, languageOf} from './subtitles.mjs';
import {castDevice, messageReader, packMessage, question, unpackMessage} from './tv-chromecast.mjs';
import {describe} from './tv-dlna.mjs';

const run = promisify(execFile), until = async (what, check, ms = 15000) => { for (const end = Date.now() + ms; ;) { const value = await check(); if (value) return value; if (Date.now() > end) throw Error('Timed out: ' + what); await new Promise(done => setTimeout(done, 25)); } };
let base, library;
const cues = [{start: 1, end: 3, text: 'One <b>'}, {start: 10, end: 12, text: 'Two & three'}];
before(async () => {
  base = await mkdtemp(join(tmpdir(), 'media-swarm-cast-')); library = join(base, 'library'); await mkdir(join(library, 'Movies'), {recursive: true});
  const picture = ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=40', '-f', 'lavfi', '-i', 'sine=duration=40'], h264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '48'];
  await writeFile(join(base, 'in.srt'), '1\n00:00:02,000 --> 00:00:04,000\nInside the file\n');
  await Promise.all([
    run('ffmpeg', [...picture, '-i', join(base, 'in.srt'), '-map', '0', '-map', '1', '-map', '2', ...h264, '-c:a', 'aac', '-c:s', 'srt', '-metadata:s:s:0', 'language=eng', join(library, 'Movies', 'Direct.mkv')]),
    run('ffmpeg', [...picture, ...h264, '-c:a', 'libopus', join(library, 'Movies', 'Opus.mkv')]),
    run('ffmpeg', [...picture, ...h264, '-c:a', 'aac', join(library, 'Movies', 'Plain.mp4')])
  ]);
  await writeFile(join(library, 'Movies', 'Direct.fr.srt'), '1\n00:00:02,000 --> 00:00:04,000\nÀ côté\n');
});
after(() => rm(base, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}));

async function setup(...makers) {
  const tvs = await Promise.all(makers), data = await mkdtemp(join(base, 'data-')), states = [];
  const downloads = new Downloads({data, options: {dht: false, tracker: false, lsd: false, natUpnp: false, natPmp: false, utp: false}}); await downloads.load();
  const own = new OwnSubtitles({downloads}), caster = downloads.tv = new Caster({downloads, tickMs: 60, search: async () => tvs.map(({tv}) => tv), onState: state => states.push(state), cuesOf: async id => id === 'given' ? cues : own.cues(id)});
  const list = await caster.find(), last = () => states.at(-1);
  const play = async (name, options = {}) => downloads.playSaved({root: library, path: 'Movies/' + name, length: (await stat(join(library, 'Movies', name))).size}, {tv: list[0].id, ...options});
  return {tvs, list, states, last, downloads, caster, own, play, close: async () => { await caster.close(); await downloads.close(); for (const tv of tvs) tv.close(); }};
}

test('chooses what a TV gets as it is and what is converted for it', () => {
  const samsung = {kind: 'dlna'}, old = {kind: 'chromecast', model: 'Chromecast'}, sharp = {kind: 'chromecast', model: 'Chromecast Ultra'};
  const h264 = {codec: 'h264', pixFmt: 'yuv420p', profile: 'High', width: 1920, height: 1080}, hevc = {codec: 'hevc', pixFmt: 'yuv420p10le', profile: 'Main 10', width: 3840, height: 2160}, aac = {codec: 'aac', channels: 2};
  assert.deepEqual(tvPlan(samsung, {container: 'matroska,webm', video: hevc, audio: {codec: 'eac3', channels: 6}}), {direct: true, mime: 'video/x-mkv'});
  assert.deepEqual(tvPlan(samsung, {container: 'matroska,webm', video: hevc, audio: {codec: 'dts', channels: 6}}), {direct: false, video: 'copy', audio: 'convert', format: 'mpegts', mime: 'video/mpeg'});
  assert.equal(tvPlan(samsung, {container: 'mov,mp4,m4a', video: h264}).direct, true);
  assert.equal(tvPlan(samsung, {container: 'avi', video: {codec: 'mpeg4'}, audio: {codec: 'mp3'}}).video, 'convert');
  assert.deepEqual(tvPlan(old, {container: 'mov,mp4,m4a', video: h264, audio: aac}), {direct: true, mime: 'video/mp4'});
  assert.equal(tvPlan(old, {container: 'mov,mp4,m4a', video: h264, audio: {codec: 'aac', channels: 6}}).audio, 'convert');
  assert.deepEqual([tvPlan(old, {container: 'matroska,webm', video: hevc, audio: aac}).video, tvPlan(sharp, {container: 'matroska,webm', video: hevc, audio: aac}).video], ['convert', 'copy']);
  assert.equal(tvPlan(old, {container: 'matroska,webm', video: hevc, audio: aac}).maxHeight, 1080);
  assert.deepEqual(tvPlan(samsung, {container: 'flac', audio: {codec: 'flac'}}), {direct: true, mime: 'audio/flac'});
  assert.equal(tvPlan(samsung, {container: 'ogg', audio: {codec: 'opus'}}).format, 'mp3');
});

test('subtitles are written for each kind of TV and moved along with the stream', () => {
  assert.equal(writeCues(cues, 'srt'), '\ufeff1\n00:00:01,000 --> 00:00:03,000\nOne <b>\n\n2\n00:00:10,000 --> 00:00:12,000\nTwo & three\n');
  assert.equal(writeCues(cues, 'vtt', 9), 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nTwo &amp; three\n');
  assert.deepEqual([languageOf('The Harbor.en.forced.srt', 'The Harbor.mkv'), languageOf('The Harbor.srt', 'The Harbor.mkv'), languageOf('The Harbor.pt-BR.srt', 'The Harbor.mkv')], ['en', null, 'pt-BR']);
  assert.match(describe({url: 'http://a/?x=1&y', title: 'A < B', mime: 'video/mp4', duration: 3725, subtitles: 'http://a/s'}), /A &lt; B.*CaptionInfoEx sec:type="srt">http:\/\/a\/s<.*duration="1:02:05">http:\/\/a\/\?x=1&amp;y</);
});

test('Cast messages survive being cut up, and damaged ones are refused', () => {
  const got = [], read = messageReader(message => got.push(message)), bytes = Buffer.concat([packMessage({target: 'a', space: 'b', data: {type: 'X', long: 'é'.repeat(300)}}), packMessage({target: 'c', space: 'd', data: {}})]);
  for (let i = 0; i < bytes.length; i += 7) read(bytes.subarray(i, i + 7));
  assert.deepEqual(got.map(({target, space, data}) => [target, space, data.long?.length]), [['a', 'b', 300], ['c', 'd', undefined]]);
  assert.throws(() => unpackMessage(Buffer.from([18, 200, 1, 65]))); assert.throws(() => read(Buffer.from([255, 255, 255, 255])));
});

test('a Chromecast is read from its mDNS answer, and only on the home network', () => {
  const name = text => Buffer.concat([...text.split('.').map(part => Buffer.concat([Buffer.from([part.length]), Buffer.from(part)])), Buffer.from([0])]), record = (owner, type, data) => { const head = Buffer.alloc(10); head.writeUInt16BE(type, 0); head.writeUInt16BE(1, 2); head.writeUInt16BE(data.length, 8); return Buffer.concat([owner, head, data]); };
  const service = '_googlecast._tcp.local', header = Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 2]), text = ['fn=Bedroom TV', 'md=Chromecast Ultra'].map(part => Buffer.concat([Buffer.from([part.length]), Buffer.from(part)]));
  const instance = 'abc.' + service, packet = Buffer.concat([header, record(name(service), 12, Buffer.concat([Buffer.from([3]), Buffer.from('abc'), Buffer.from([0xc0, 12])])), record(name(instance), 33, Buffer.concat([Buffer.from([0, 0, 0, 0, 0x1f, 0x49]), name('x.local')])), record(name(instance), 16, Buffer.concat(text))]);
  assert.deepEqual(castDevice(packet, '192.168.1.9'), {kind: 'chromecast', host: '192.168.1.9', port: 8009, name: 'Bedroom TV', model: 'Chromecast Ultra'});
  assert.equal(castDevice(packet, '8.8.8.8'), null); assert.equal(castDevice(packet.subarray(0, 70), '192.168.1.9'), null);
  assert.equal(castDevice(Buffer.concat([header, Buffer.from([0xc0, 12])]), '192.168.1.9'), null); assert.equal(question(service).readUInt16BE(4), 1);
});

test('a DLNA TV gets the file itself, continues where it was left, and is followed to the end', async () => {
  const {tvs: [{seen, screen}], states, last, downloads, caster, play, close} = await setup(pretendDlna());
  try {
    downloads.watch.record('Movies/Direct.mkv', 20, 40, 'video');
    const {token, tv, url} = await play('Direct.mkv'); assert.deepEqual([tv, url], [true, null]);
    await until('playing', () => last()?.state === 'playing' && last().position >= 20);
    assert.deepEqual([seen.loads[0].status, seen.loads[0].type, seen.loads[0].duration, seen.loads[0].title], [206, 'video/x-mkv', 40, 'Direct.mkv']);
    assert.ok(seen.loads[0].bytes.equals((await readFile(join(library, 'Movies', 'Direct.mkv'))).subarray(0, seen.loads[0].bytes.length)));
    assert.equal(states[0].state, 'preparing'); assert.equal(last().volume, .2);
    // Nobody but the TV can open the address it was given.
    assert.equal(new URL(seen.loads[0].url).hostname, '127.0.0.2');
    await caster.control(token, 'pause'); assert.equal(screen.state, 'paused'); await caster.control(token, 'play');
    await caster.control(token, 'volume', .35); assert.equal(screen.level, .35);
    await caster.control(token, 'seek', 30); assert.ok(screen.position >= 30); await assert.rejects(caster.control(token, 'jump'), /Unknown request/); await assert.rejects(caster.control('other', 'pause'), /Nothing is playing/);
    await caster.control(token, 'seek', 39); await until('ended', () => last().state === 'ended');
    assert.equal(downloads.watch.resumeAt('Movies/Direct.mkv'), 0);
    await downloads.stop(token); assert.equal((await fetch(seen.loads[0].url).catch(() => ({status: 'closed'}))).status, 'closed');
  } finally { await close(); }
});

test('sound a DLNA TV does not know is converted, and skipping starts a new stream with its subtitles moved', async () => {
  const {tvs: [{seen}], last, caster, play, close} = await setup(pretendDlna());
  try {
    const {token} = await play('Opus.mkv');
    await until('playing', () => last()?.state === 'playing'); assert.equal(last().converted, true); assert.equal(seen.loads[0].type, 'video/mpeg');
    await writeFile(join(base, 'got.ts'), seen.loads[0].bytes);
    assert.deepEqual((await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', join(base, 'got.ts')])).stdout.trim().split(/\s+/).map(name => name.replace(/,$/, '')).slice(0, 2).sort(), ['ac3', 'h264']);
    await caster.control(token, 'subtitles', 'given'); await until('with subtitles', () => seen.loads.length === 2 && last().state === 'playing');
    assert.match(seen.loads[1].words, /One <b>/); assert.equal(seen.loads[1].captions, seen.loads[1].subtitles);
    // Two skips right after each other: only the last one counts.
    const first = caster.control(token, 'seek', 5); await caster.control(token, 'seek', 9); await first;
    await until('skipped', () => last().state === 'playing' && last().position >= 8); assert.ok(last().position < 12, `at ${last().position}`);
    assert.doesNotMatch(seen.loads.at(-1).words, /One/); assert.match(seen.loads.at(-1).words, /00:00:0[12]/);
  } finally { await close(); }
});

test('a Chromecast plays, pauses, skips and shows subtitles, and gets MKV files repacked', async () => {
  const {tvs: [{seen, screen}], last, caster, play, downloads, close} = await setup(pretendChromecast());
  try {
    const {token} = await play('Plain.mp4', {start: 12});
    await until('playing', () => last()?.state === 'playing'); assert.ok(last().position >= 12); assert.equal(seen.loads[0].mime, 'video/mp4');
    await caster.control(token, 'pause'); await caster.control(token, 'seek', 25); assert.equal(screen.position, 25); await caster.control(token, 'play'); await caster.control(token, 'volume', .5); assert.equal(screen.level, .5);
    await caster.control(token, 'subtitles', 'given'); await until('with subtitles', () => seen.loads.length === 2 && last().state === 'playing');
    assert.equal(seen.commands.filter(name => name === 'LAUNCH').length, 1, 'the same connection is used again'); assert.match(seen.loads[1].words, /^WEBVTT/); assert.equal(seen.loads[1].shared, '*'); assert.ok(last().position >= 25);
    const next = await play('Opus.mkv'); await until('the next one', () => last().token === next.token && last().state === 'playing'); assert.equal(seen.loads[2].type, 'video/mp4');
    await downloads.stop(token); assert.equal(screen.state, 'playing', 'stopping the one before leaves this one alone');
    await downloads.stop(next.token); assert.equal(screen.state, 'idle'); assert.equal(seen.commands.at(-1), 'STOP');
  } finally { await close(); }
});

test('says why when the TV cannot be reached, is turned to something else, or never fetches the file', async () => {
  const {tvs: [{seen, screen}, unlucky], list, last, play, close} = await setup(pretendDlna(), pretendDlna({fetches: false}));
  try {
    await play('Direct.mkv'); await until('playing', () => last()?.state === 'playing');
    screen.other = 'http://192.168.1.4/another'; await until('taken over', () => last().state === 'stopped'); await new Promise(done => setTimeout(done, 100));
    assert.notEqual(seen.commands.at(-1), 'Stop', 'what someone else plays is left alone');
    await assert.rejects(play('Direct.mkv', {tv: 'nothing'}), /not found any more/);
    unlucky.close(); await play('Direct.mkv', {tv: list[1].id}); await until('failed', () => last().state === 'failed'); assert.equal(last().message, 'Living Room TV could not be reached. Is it turned on?');
  } finally { await close(); }
});

test('finds subtitles beside and inside a finished file, and reads one the user picks', async () => {
  const {own, downloads, close} = await setup();
  try {
    const {token} = await downloads.playSaved({root: library, path: 'Movies/Direct.mkv', length: (await stat(join(library, 'Movies', 'Direct.mkv'))).size});
    const [beside, inside, ...more] = await own.of(token); assert.equal(more.length, 0);
    assert.deepEqual([beside.language, beside.from, (await own.cues(beside.id))[0].text], ['fr', 'Beside the film', 'À côté']); assert.deepEqual([inside.language, inside.from, (await own.cues(inside.id))[0].text], ['eng', 'In the file', 'Inside the file']);
    const added = own.add('mine.srt', new Uint8Array(await readFile(join(base, 'in.srt')))); assert.equal((await own.cues(added.id)).length, 1);
    assert.throws(() => own.add('notes.txt', new Uint8Array(3)), /subtitle file/); assert.throws(() => own.add('x.srt', new Uint8Array(3)), /empty/); await assert.rejects(own.cues('own-x'), /not available/);
  } finally { await close(); }
});
