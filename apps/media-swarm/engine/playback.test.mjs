import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {convertArgs, defaultAudioTrack, formatAudioTrack, pickToneMapper, pictureStart, playbackPlan, probe, rangeOf, releaseRange} from './playback.mjs';
import {asDolbyVision, makeHdr} from './pretend-hdr.mjs';

const run = promisify(execFile);
for (const [ending, wanted] of [['ts', 6], ['mkv', 4]]) test(`a copied ${ending} stream keeps its sound, and says where it really starts after skipping`, async () => {
  const base = await mkdtemp(join(tmpdir(), 'media-swarm-playback-')), file = join(base, 'a.' + ending), out = join(base, 'b.mp4');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24:duration=12', '-f', 'lavfi', '-i', 'sine=duration=12', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '96', '-keyint_min', '96', '-sc_threshold', '0', '-c:a', 'aac', file]);
  const bytes = await readFile(file), server = createServer((req, res) => { const from = Number(/(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0); res.writeHead(206, {'accept-ranges': 'bytes', 'content-range': `bytes ${from}-${bytes.length - 1}/${bytes.length}`}).end(bytes.subarray(from)); }).listen(0, '127.0.0.1');
  await new Promise(done => server.once('listening', done));
  try {
    const url = `http://127.0.0.1:${server.address().port}/`, media = await probe(url), plan = {direct: false, video: 'copy', audio: 'copy'}, start = await pictureStart(url, 6);
    if (ending === 'ts') assert.deepEqual(playbackPlan(media), plan); assert.ok(Math.abs(start - wanted) < .3, `starts at ${start}`);
    await run('ffmpeg', convertArgs(url, plan, {codec: 'h264', start: 6}).with(-1, out));
    const {streams} = JSON.parse((await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,duration', '-of', 'json', out])).stdout);
    assert.ok(Math.abs(Math.max(...streams.map(({duration}) => Number(duration))) - (12 - wanted)) < .4, JSON.stringify(streams));
  } finally { server.closeAllConnections(); server.close(); await rm(base, {recursive: true, force: true}); }
});

test('multi-audio files list all language tracks, default to English, and map the chosen track', async () => {
  const base = await mkdtemp(join(tmpdir(), 'media-swarm-audio-')), file = join(base, 'dual.mkv');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    '-map', '0:v:0', '-map', '1:a:0', '-map', '2:a:0', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac',
    '-metadata:s:a:0', 'language=jpn', '-metadata:s:a:1', 'language=eng', file]);
  const bytes = await readFile(file), server = createServer((req, res) => { const from = Number(/(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0); res.writeHead(206, {'accept-ranges': 'bytes', 'content-range': `bytes ${from}-${bytes.length - 1}/${bytes.length}`}).end(bytes.subarray(from)); }).listen(0, '127.0.0.1');
  await new Promise(done => server.once('listening', done));
  try {
    const url = `http://127.0.0.1:${server.address().port}/`, media = await probe(url);
    assert.equal(media.audioTracks.length, 2);
    assert.match(media.audioTracks[0].label, /Japanese/);
    assert.match(media.audioTracks[1].label, /English/);
    assert.equal(defaultAudioTrack(media.audioTracks), 1);
    assert.equal(playbackPlan(media, {audioTrack: 1}).direct, false);
    const args = convertArgs(url, playbackPlan(media, {audioTrack: 1}), {codec: 'h264', audioTrack: 1});
    assert.ok(args.includes('0:a:1?'));
    assert.match(formatAudioTrack({language: 'rus', channels: 6}, 0), /Russian · 5\.1/);
  } finally { server.closeAllConnections(); server.close(); await rm(base, {recursive: true, force: true}); }
});

test('release names tell Dolby Vision alone from Dolby Vision with HDR10 under it', () => {
  for (const [name, range] of [['Film.2023.2160p.WEB-DL.DDP5.1.DV.H.265-X', 'dv-only'], ['Film 2023 2160p DoVi P5 HDR', 'dv-only'], ['Film.2160p.Dolby.Vision.Profile.5.mkv', 'dv-only'], ['Film.2160p.WEB.DV.HDR10+.HEVC', 'dv'], ['Torrentio\n4k DV | HDR', 'dv'],
    ['Film.2160p.UHD.BluRay.REMUX.DV.HEVC', 'dv'], ['Film.2160p.DV.P8.1.HEVC', 'dv'], ['Film.2160p.Hybrid.DoVi', 'dv'], ['Film.2160p.HDR10Plus.x265', 'hdr'], ['Film.2160p.HLG', 'hdr'], ['Film.DVDRip.x264', null], ['Film.1080p.HDRip', null], [null, null]]) assert.equal(releaseRange(name), range, name);
});

test('HDR is recognised in the file itself, and is converted to an ordinary picture as bright as it was', async () => {
  const base = await mkdtemp(join(tmpdir(), 'media-swarm-hdr-')), plain = join(base, 'hdr.mp4'), colour = "color=c=0x30a060:size=640x360:rate=24:duration=1";
  const range = async (bytes, name) => { const path = join(base, name); await writeFile(path, bytes); const {stdout} = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,color_transfer:stream_side_data=dv_profile,dv_bl_signal_compatibility_id', '-of', 'json', path]); return rangeOf(JSON.parse(stdout).streams[0]); };
  try {
    await makeHdr(plain, ['-f', 'lavfi', '-i', colour]);
    const bytes = await readFile(plain);
    assert.equal(await range(bytes, 'a.mp4'), 'hdr10');
    assert.equal(await range(asDolbyVision(bytes, 5, 0), 'b.mp4'), 'dolby-vision');
    assert.equal(await range(asDolbyVision(bytes, 8, 1), 'c.mp4'), 'hdr10');
    assert.deepEqual([rangeOf({color_transfer: 'arib-std-b67'}), rangeOf({color_transfer: 'bt709'}), rangeOf({}), rangeOf(undefined)], ['hlg', null, null, null]);

    const media = {container: 'matroska,webm', video: {codec: 'hevc', range: 'hdr10'}, audio: {codec: 'aac'}};
    assert.deepEqual(playbackPlan(media), {direct: true});
    const average = async path => (await run('ffmpeg', ['-v', 'error', '-i', path, '-frames:v', '1', '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], {encoding: 'buffer'})).stdout;
    const mapper = await pickToneMapper();
    assert.ok(mapper, 'this FFmpeg can convert HDR');
    for (const toneMap of new Set([mapper, 'zscale'])) {
      const plan = playbackPlan(media, {toneMap}), out = join(base, toneMap + '.mp4');
      assert.deepEqual(plan, {direct: false, video: 'convert', audio: 'copy', toneMap});
      // Files only, so the list of allowed protocols is widened for this.
      await run('ffmpeg', convertArgs(plain, plan, {codec: 'hevc'}).map(part => part === 'http,tcp' ? 'file' : part).with(-1, out));
      const [red, green, blue] = await average(out);
      assert.ok(green > red + 40 && green > blue + 20, `${toneMap} keeps the colour: ${[red, green, blue]}`);
      if (toneMap === 'libplacebo') assert.ok(Math.abs(red - 0x30) < 35 && Math.abs(green - 0xa0) < 35 && Math.abs(blue - 0x60) < 35, `as bright as it was: ${[red, green, blue]}`);
    }
  } finally { await rm(base, {recursive: true, force: true}); }
});
