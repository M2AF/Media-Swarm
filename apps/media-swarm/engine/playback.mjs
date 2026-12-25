// Decides how a file plays on this PC, and converts what Electron cannot play while it streams.
// Measured in Electron 45 (2026-12-24): MKV, H.264, HEVC Main 10 and AV1 play as they are; AC-3 and E-AC-3 are silent
// and MPEG-4 AVI fails. So the video is normally copied and only the sound is converted.
import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {mediaSummary} from '../../stremio-tv/audio-probe.mjs';
import {directPlayCheck} from '../../stremio-tv/direct-play.mjs';

const run = promisify(execFile);
const containers = /(?:^|,)(?:matroska|webm|mov|mp4|mp3|flac|ogg|wav)(?:,|$)/;
const videos = new Set(['h264', 'hevc', 'av1', 'vp8', 'vp9']);
const sounds = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le']);
// Downloaded files are untrusted: FFmpeg may read only the stream it is given, and never as a playlist naming others.
export const untrusted = ['-protocol_whitelist', 'http,tcp', '-format_whitelist', 'matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,avi,mpeg,mpegts,ogg,flv,asf,mp3,flac,wav,aac,ac3,eac3'];

// A playlist (HLS) does name other files. It is only opened from the add-on proxy, which has already replaced every address
// in it with one of its own, so http to this PC is all it needs.
const playlist = ['-protocol_whitelist', 'http,tcp,crypto', '-format_whitelist', 'hls,mpegts,mov,mp4,m4a,aac,mp3,ac3,eac3,webvtt', '-allowed_extensions', 'ALL'];

const LANG_NAMES = {
  eng: ['🇺🇸', 'English'], en: ['🇺🇸', 'English'], jpn: ['🇯🇵', 'Japanese'], ja: ['🇯🇵', 'Japanese'],
  rus: ['🇷🇺', 'Russian'], ru: ['🇷🇺', 'Russian'], fre: ['🇫🇷', 'French'], fra: ['🇫🇷', 'French'], fr: ['🇫🇷', 'French'],
  spa: ['🇪🇸', 'Spanish'], es: ['🇪🇸', 'Spanish'], ita: ['🇮🇹', 'Italian'], it: ['🇮🇹', 'Italian'],
  por: ['🇵🇹', 'Portuguese'], pt: ['🇵🇹', 'Portuguese'], ger: ['🇩🇪', 'German'], deu: ['🇩🇪', 'German'], de: ['🇩🇪', 'German'],
  kor: ['🇰🇷', 'Korean'], ko: ['🇰🇷', 'Korean'], chi: ['🇨🇳', 'Chinese'], zho: ['🇨🇳', 'Chinese'], zh: ['🇨🇳', 'Chinese'],
  pol: ['🇵🇱', 'Polish'], pl: ['🇵🇱', 'Polish'], hin: ['🇮🇳', 'Hindi'], hi: ['🇮🇳', 'Hindi'],
  tur: ['🇹🇷', 'Turkish'], tr: ['🇹🇷', 'Turkish'], ukr: ['🇺🇦', 'Ukrainian'], uk: ['🇺🇦', 'Ukrainian'],
  dut: ['🇳🇱', 'Dutch'], nld: ['🇳🇱', 'Dutch'], nl: ['🇳🇱', 'Dutch'], ara: ['🇸🇦', 'Arabic'], ar: ['🇸🇦', 'Arabic'],
  swe: ['🇸🇪', 'Swedish'], sv: ['🇸🇪', 'Swedish'], cze: ['🇨🇿', 'Czech'], ces: ['🇨🇿', 'Czech'], cs: ['🇨🇿', 'Czech']
};

export function formatAudioTrack(track, index) {
  const code = String(track.language ?? '').toLowerCase().trim();
  const known = LANG_NAMES[code];
  const langLabel = known ? `${known[0]} ${known[1]}` : code && code !== 'und' ? code.toUpperCase() : `Track ${index + 1}`;
  const ch = track.channels >= 6 ? '5.1' : track.channels === 2 ? 'Stereo' : track.channels === 1 ? 'Mono' : null;
  const parts = [langLabel];
  if (track.title && !langLabel.toLowerCase().includes(track.title.toLowerCase())) parts.push(track.title);
  if (ch && !parts.some(p => p.includes(ch))) parts.push(ch);
  return parts.join(' · ');
}

export function defaultAudioTrack(tracks = []) {
  if (!Array.isArray(tracks) || tracks.length <= 1) return 0;
  const firstLang = String(tracks[0]?.language ?? '').toLowerCase();
  if (!firstLang || firstLang === 'und' || firstLang === 'eng' || firstLang === 'en') return 0;
  const eng = tracks.findIndex(t => /^(?:eng|en)$/i.test(t.language ?? '') || /\benglish\b/i.test(t.title ?? ''));
  return eng >= 0 ? eng : 0;
}

/**
 * What a picture needs from the screen: 'dolby-vision' (that alone: other screens show it green and purple), 'hdr10', 'hlg',
 * or null for an ordinary picture. Dolby Vision over an HDR10 or HLG picture counts as that, because it plays as that.
 */
export function rangeOf(stream) {
  const dovi = stream?.side_data_list?.find(item => Number.isInteger(item.dv_profile));
  if (dovi && (dovi.dv_profile === 5 || (!dovi.dv_bl_signal_compatibility_id && ![7, 8].includes(dovi.dv_profile)))) return 'dolby-vision';
  return {smpte2084: 'hdr10', 'arib-std-b67': 'hlg'}[stream?.color_transfer] ?? null;
}

/** The same from a release name, before anything is fetched: 'dv-only', 'dv' (with HDR10 or HLG under it), 'hdr' or null. */
export function releaseRange(name) {
  const has = words => new RegExp(`(?<![a-z0-9])(?:${words})(?![a-z0-9])`, 'i').test(name ?? '');
  const hdr = has('hdr(?:10(?:\\+|p|plus)?)?|hlg');
  if (!has('dv|dovi|dolby[ ._-]?vision')) return hdr ? 'hdr' : null;
  if (has('(?:p|profile)[ ._-]?5')) return 'dv-only';
  // Discs and hybrids always carry an HDR10 picture, also when their name does not say so.
  return hdr || has('hybrid|(?:bd|uhd)?remux|blu-?ray|b[dr]rip|(?:p|profile)[ ._-]?[78](?:[ ._]\\d)?') ? 'dv' : 'dv-only';
}

export async function probe(url, {ffprobe = 'ffprobe', signal, list = false} = {}) {
  const {stdout} = await run(ffprobe, ['-v', 'error', ...(list ? playlist : untrusted), '-show_entries',
    'stream=index,codec_type,codec_name,profile,pix_fmt,width,height,channels,color_transfer:stream_tags=language,title:stream_disposition=attached_pic:stream_side_data=dv_profile,dv_bl_signal_compatibility_id:format=format_name,duration', '-of', 'json', url],
  {windowsHide: true, timeout: 45000, maxBuffer: 1024 * 1024, signal});
  const parsed = JSON.parse(stdout);
  const audioTracks = (parsed.streams ?? []).filter(s => s.codec_type === 'audio').map((s, index) => {
    const track = {
      index,
      codec: String(s.codec_name ?? '').toLowerCase(),
      channels: Number(s.channels) || null,
      language: s.tags?.language ? String(s.tags.language).toLowerCase() : null,
      title: s.tags?.title ? String(s.tags.title).trim().slice(0, 60) : null
    };
    return {...track, label: formatAudioTrack(track, index)};
  });
  const {media} = mediaSummary(parsed), picture = (parsed.streams ?? []).find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  return {...media, ...(media.video && {video: {...media.video, range: rangeOf(picture)}}), audioTracks, duration: Number(parsed.format?.duration) || null};
}

/**
 * Where a stream with a copied picture really begins when skipping to `start`: at the full picture before it, or in
 * broadcast streams at `start` itself with only sound until the next full picture.
 */
export async function pictureStart(url, start, {ffprobe = 'ffprobe', list = false} = {}) {
  const args = ['-v', 'error', ...(list ? playlist : untrusted)], ask = async more => JSON.parse((await run(ffprobe, [...args, ...more, '-of', 'json', url], {windowsHide: true, timeout: 45000, maxBuffer: 1024 * 1024})).stdout);
  const first = Number((await ask(['-show_entries', 'format=start_time'])).format?.start_time) || 0; // broadcast streams do not count from 0
  const {packets = []} = await ask(['-read_intervals', `${first + start}%+#80`, '-show_entries', 'packet=codec_type,pts_time,flags']);
  const at = Math.min(...packets.filter(({codec_type, flags}) => codec_type === 'audio' || (codec_type === 'video' && flags?.startsWith('K'))).map(({pts_time}) => Number(pts_time)).filter(Number.isFinite)) - first;
  return at >= 0 && at < start ? at : start;
}

/** {direct: true}, or which parts to convert: 'copy', 'convert' or null when the file has no such part. `toneMap`: see pickToneMapper. */
export function playbackPlan({container, video, audio}, {audioTrack = 0, toneMap = null} = {}) {
  const videoOk = !video || (videos.has(video.codec) && !(video.codec === 'h264' && video.pixFmt && !/^yuvj?420p$/.test(video.pixFmt)));
  const audioOk = !audio || sounds.has(audio.codec);
  if (toneMap && video) return {direct: false, video: 'convert', audio: audio ? audio.codec === 'aac' ? 'copy' : 'convert' : null, toneMap};
  if (audioTrack === 0 && videoOk && audioOk && containers.test(container)) return {direct: true};
  return {direct: false, video: video ? videoOk && video.codec !== 'vp8' ? 'copy' : 'convert' : null, audio: audio ? audio.codec === 'aac' ? 'copy' : 'convert' : null};
}

const musicTypes = [[/(?:^|,)mp3(?:,|$)/, 'mp3', 'audio/mpeg'], [/(?:^|,)flac(?:,|$)/, 'flac', 'audio/flac'], [/(?:^|,)mov(?:,|$)/, 'aac', 'audio/mp4'], [/(?:^|,)wav(?:,|$)/, 'pcm_s16le', 'audio/wav']];
/**
 * How a TV gets a file: {direct: true, mime}, or what to convert, as playbackPlan, with the `format` it arrives in. The
 * rules are cautious for Chromecasts, because the older ones know neither HEVC nor 4K and stay silent with 5.1 sound.
 */
export function tvPlan({kind, model = ''}, {container, video, audio}) {
  if (!video) {
    const mime = musicTypes.find(([type, codec]) => type.test(container) && audio?.codec === codec)?.[2];
    return mime ? {direct: true, mime} : {direct: false, video: null, audio: 'convert', format: 'mp3', mime: 'audio/mpeg'};
  }
  const plain = video.codec === 'h264' && (!video.pixFmt || video.pixFmt === 'yuv420p');
  if (kind === 'dlna') {
    const check = directPlayCheck({container, video, audio: audio ?? {codec: 'aac'}});
    if (check.direct) return check;
    const copy = plain || (video.codec === 'hevc' && /^Main(?: 10)?$/.test(video.profile ?? ''));
    return {direct: false, video: copy ? 'copy' : 'convert', audio: audio ? /^(?:aac|ac3|eac3|mp3)$/.test(audio.codec) ? 'copy' : 'convert' : null, format: 'mpegts', mime: 'video/mpeg'};
  }
  const sharp = /ultra|4k|uhd|google tv|streamer|shield/i.test(model), fits = sharp || !(video.height > 1088 || video.width > 1920), stereo = !audio || !(audio.channels > 2);
  if (/(?:^|,)mov(?:,|$)/.test(container) && plain && fits && stereo && (!audio || /^(?:aac|mp3)$/.test(audio.codec))) return {direct: true, mime: 'video/mp4'};
  if (/(?:^|,)webm(?:,|$)/.test(container) && fits && stereo && (video.codec === 'vp8' || (video.codec === 'vp9' && sharp)) && (!audio || /^(?:opus|vorbis)$/.test(audio.codec))) return {direct: true, mime: 'video/webm'};
  const copy = fits && (plain || (sharp && video.codec === 'hevc' && /^Main(?: 10)?$/.test(video.profile ?? '')));
  return {direct: false, video: copy ? 'copy' : 'convert', audio: audio ? audio.codec === 'aac' && stereo ? 'copy' : 'convert' : null, format: 'mp4', mime: 'video/mp4', maxHeight: sharp ? null : 1080};
}

// HDR for an ordinary screen. libplacebo works on the graphics card, keeps the picture as bright as it should be and knows
// Dolby Vision. zscale works on the processor, which only keeps up at 1080p, and turns Dolby Vision into wrong colours.
const toneMaps = {
  libplacebo: "libplacebo=w=-2:h='min(ih,1440)':tonemapping=bt.2390:colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv:format=yuv420p",
  zscale: "scale=-2:'min(ih,1080)',zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=limited,format=yuv420p"
};

export function convertArgs(url, plan, {codec, start = 0, encoder = 'libx264', list = false, channels = 2, audioTrack = 0} = {}) {
  const {format = 'mp4', maxHeight = null, toneMap = null} = plan, filter = toneMap ? toneMaps[toneMap] : maxHeight ? `scale=-2:'min(${maxHeight},ih)'` : null;
  const track = Number.isInteger(audioTrack) && audioTrack >= 0 ? audioTrack : 0;
  return ['-v', 'error', '-nostdin', // A copied picture starts at the full picture before `start`, and its sound has to start there too.
    ...(start > 0 ? [...(plan.video === 'copy' ? ['-noaccurate_seek'] : []), '-ss', String(start)] : []), ...(list ? playlist : untrusted), '-i', url, '-map', '0:V:0?', '-map', `0:a:${track}?`, '-sn', '-dn', '-map_metadata', '-1',
    ...(plan.video === 'copy' ? ['-c:v', 'copy', ...(codec === 'hevc' && format === 'mp4' ? ['-tag:v', 'hvc1'] : [])] : plan.video ? [...(filter ? ['-vf', filter] : []), '-c:v', encoder, '-pix_fmt', 'yuv420p', '-b:v', toneMap ? '20M' : '8M', ...(encoder === 'libx264' ? ['-preset', 'veryfast'] : [])] : []),
    // AAC in broadcast streams (.ts, HLS) is framed in another way than MP4 allows; the filter leaves other AAC as it is.
    ...(plan.audio === 'copy' ? ['-c:a', 'copy', ...(format === 'mp4' ? ['-bsf:a', 'aac_adtstoasc'] : [])] : plan.audio && format === 'mpegts' ? ['-c:a', 'ac3', '-b:a', '448k', ...(channels > 6 ? ['-ac', '6'] : [])] : plan.audio && format === 'mp3' ? ['-c:a', 'libmp3lame', '-b:a', '320k', '-ac', '2'] : plan.audio ? ['-c:a', 'aac', '-b:a', '256k', '-ac', '2'] : []),
    ...(format === 'mp4' ? ['-movflags', 'frag_keyframe+empty_moov+default_base_moof'] : []), '-f', format, 'pipe:1'];
}

/** A stream-server file whose bytes come from FFmpeg. It has no fixed length; to skip, share a new one with `start`. */
export function convertedFile(name, url, plan, {ffmpeg = 'ffmpeg', ...options} = {}) {
  return {name: name.replace(/\.[^.]*$/, '') + {mp4: '.mp4', mpegts: '.ts', mp3: '.mp3'}[plan.format ?? 'mp4'], length: null, read: async function * () {
    const child = spawn(ffmpeg, convertArgs(url, plan, options), {windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']});
    const failed = new Promise((_, fail) => child.once('error', fail));
    failed.catch(() => {});
    try { await Promise.race([new Promise(done => child.once('spawn', done)), failed]); yield * child.stdout; }
    finally { child.kill(); }
  }};
}

/** The graphics card's H.264 encoder that works on this PC, or the processor's. */
export async function pickEncoder({ffmpeg = 'ffmpeg'} = {}) {
  for (const encoder of ['h264_nvenc', 'h264_amf', 'h264_qsv']) {
    try { await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=640x360:d=0.2', '-c:v', encoder, '-f', 'null', '-'], {windowsHide: true, timeout: 10000}); return encoder; } catch { /* not on this PC */ }
  }
  return 'libx264';
}

/** What can turn HDR into an ordinary picture on this PC: 'libplacebo', 'zscale', or null when this FFmpeg has neither. */
export async function pickToneMapper({ffmpeg = 'ffmpeg'} = {}) {
  for (const name of ['libplacebo', 'zscale']) {
    try { await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=320x180:d=0.1', '-vf', 'format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc:range=tv,' + toneMaps[name], '-f', 'null', '-'], {windowsHide: true, timeout: 15000}); return name; } catch { /* not in this FFmpeg, or not on this graphics card */ }
  }
  return null;
}
