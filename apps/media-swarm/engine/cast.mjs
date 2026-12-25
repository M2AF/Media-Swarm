// Plays on a TV what would otherwise play in the window: gives the TV an address only it can open, converts what it
// cannot play, and keeps following it. A cast belongs to the player token it was started with, and ends with it.
import {createHash} from 'node:crypto';
import {lanAddressFor, prebuffer} from '../../stremio-tv/direct-play.mjs';
import {convertedFile, pictureStart, tvPlan} from './playback.mjs';
import {Chromecast} from './tv-chromecast.mjs';
import {DlnaTv} from './tv-dlna.mjs';
import {findAllTvs} from './tv.mjs';

const MiB = 1024 * 1024, noteEvery = 10000, lostAfter = 6;
const idOf = tv => createHash('sha256').update(`${tv.kind} ${tv.host} ${tv.control ?? tv.port}`).digest('hex').slice(0, 16);

const stamp = (seconds, mark) => { const ms = Math.round(seconds * 1000), part = (value, size = 2) => String(value).padStart(size, '0'); return `${part(Math.floor(ms / 3600000))}:${part(Math.floor(ms / 60000) % 60)}:${part(Math.floor(ms / 1000) % 60)}${mark}${part(ms % 1000, 3)}`; };
/** Cues as an SRT or WebVTT file for a stream that began at `offset`. */
export function writeCues(cues, type, offset = 0) {
  const vtt = type === 'vtt', shown = cues.filter(cue => cue.end > offset), words = text => vtt ? text.replace(/&/g, '&amp;').replace(/</g, '&lt;') : text;
  return (vtt ? 'WEBVTT\n\n' : '\ufeff') + shown.map((cue, i) => `${vtt ? '' : i + 1 + '\n'}${stamp(Math.max(0, cue.start - offset), vtt ? '.' : ',')} --> ${stamp(cue.end - offset, vtt ? '.' : ',')}\n${words(cue.text)}\n`).join('\n');
}
/** A web stream as a file for the TV, read through the add-on proxy. Null when its server does not tell its length. */
async function webFile(url, name) {
  const response = await fetch(url, {headers: {range: 'bytes=0-0'}});
  await response.body?.cancel();
  const length = Number(/\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1]) || null;
  if (response.status !== 206 || !length) return null;
  return {name, length, read: async function * ({start, end}) {
    const abort = new AbortController();
    try { const part = await fetch(url, {headers: {range: `bytes=${start}-${end}`}, signal: abort.signal}); if (part.status !== 206) throw Error('The stream stopped.'); yield * part.body; } finally { abort.abort(); }
  }};
}

export class Caster {
  /** onState({token, tv, state, ...}): called about once a second. cuesOf(id): subtitles. */
  constructor({downloads, tools = {}, onState, cuesOf, search = findAllTvs, tickMs = 1000}) {
    Object.assign(this, {downloads, tools, onState, cuesOf, search, tickMs, server: downloads.engine.server});
    this.tvs = new Map(); this.cast = null;
  }
  async find() {
    const found = new Map((await this.search()).map(tv => [idOf(tv), tv]));
    for (const [id, tv] of found) this.tvs.set(id, tv);
    // The one in use may be too busy to answer.
    if (this.cast && !found.has(this.cast.id)) found.set(this.cast.id, this.cast.tv);
    return [...found].map(([id, {name, model, kind}]) => ({id, name, model, kind}));
  }

  /** Starts right away and tells how it goes through onState. */
  play(token, {tv: id, start, ...item}) {
    const tv = this.tvs.get(id);
    if (!tv) throw Error('That TV was not found any more. Look for TVs again.');
    const address = tv.address ?? lanAddressFor(tv.host);
    if (!address) throw Error('This PC and the TV are not on the same network.');
    if (this.cast) this.end(this.cast);
    const cast = this.cast = {token, id, tv, address, item, plan: tvPlan(tv, item.media), screen: tv.kind === 'chromecast' ? new Chromecast(tv) : new DlnaTv(tv), stop: new AbortController(), shares: new Set(), offset: 0, position: start, cues: null, volume: null, state: 'preparing', noted: Date.now(), misses: 0, asks: 0, turn: 0};
    // The one before has to be off the screen first, or stopping it would stop this one.
    Promise.resolve(this.ending).then(() => this.load(cast, start)).catch(() => {});
  }
  tell(cast, more = {}) {
    if (this.cast !== cast) return;
    const {token, id, tv, state, position, volume, item, plan} = cast;
    this.onState({token, tv: {id, name: tv.name}, state, position, duration: item.media.duration ?? cast.duration ?? null, volume, canSkip: !item.live, converted: !plan.direct, ...more});
  }

  /** Puts the file on the TV from `start`. Also used to skip in a converted file and to change subtitles. */
  async load(cast, start) {
    const turn = ++cast.turn, {item, tv, address, screen} = cast, web = item.web, before = cast.loading, mine = new AbortController(), signal = AbortSignal.any([cast.stop.signal, mine.signal]), current = () => !signal.aborted;
    const shares = [], share = async (what, options) => { const made = await this.server.share(what, {client: tv.host, address, ...options}); shares.push(made.token); cast.shares.add(made.token); return made; };
    const drop = async tokens => { for (const token of tokens) { cast.shares.delete(token); await this.server.revoke(token); } };
    let media, finished;
    cast.loading = {abort: () => mine.abort(Error('Replaced.')), done: new Promise(done => { finished = done; })};
    clearTimeout(cast.timer);
    cast.state = 'preparing'; cast.position = start; this.tell(cast);
    try {
      // Skipping again before the TV is ready replaces the first skip; two at once would mix up its commands.
      before?.abort(); await before?.done;
      if (!current()) return;
      if (!web && !cast.buffered) {
        // A TV gives up on a file that does not answer quickly, so its start and end have to be here.
        try { await prebuffer(item.source.url, {headBytes: 8 * MiB, tailBytes: MiB, timeoutMs: 120000, signal}); } catch (error) { if (signal.aborted) return; throw Error('This is arriving too slowly for the TV. Let it download for a while and try again.', {cause: error}); }
        cast.buffered = true;
        if (!current()) return;
      }
      let {plan} = cast, file = null;
      if (plan.direct) {
        file = web ? item.source.list ? null : await webFile(item.source.url, item.name) : this.server.streams.get(item.source.token)?.file;
        // Without a length the TV cannot read it by itself; FFmpeg passes it on unchanged.
        if (!file && web) plan = cast.plan = {direct: false, video: item.media.video ? 'copy' : null, audio: item.media.audio ? 'copy' : null, ...(tv.kind === 'dlna' ? {format: 'mpegts', mime: 'video/mpeg'} : {format: 'mp4', mime: 'video/mp4'})};
        else if (!file) return;
      }
      let offset = 0;
      if (!plan.direct) {
        const {list = false} = item.source, options = {ffmpeg: this.tools.ffmpeg, codec: item.media.video?.codec, channels: item.media.audio?.channels, list};
        if (plan.video === 'convert') options.encoder = await item.encoder();
        offset = start > 0 && plan.video === 'copy' ? await pictureStart(item.source.url, start, {ffprobe: this.tools.ffprobe, list}).catch(() => start) : start;
        file = convertedFile(item.name, item.source.url, plan, {...options, start: offset});
      }
      if (!current()) return;
      let subtitles = null;
      if (cast.cues) {
        const bytes = Buffer.from(writeCues(cast.cues, screen.subtitleType, offset));
        subtitles = (await share({name: 'subtitles.' + screen.subtitleType, length: bytes.length, read: async function * ({start, end}) { yield bytes.subarray(start, end + 1); }}, {mime: screen.subtitleType === 'vtt' ? 'text/vtt' : 'text/srt'})).url;
      }
      media = await share(file, {mime: plan.mime, captions: subtitles});
      if (!current()) return;
      cast.offset = offset; cast.media = media.token; cast.state = 'waiting'; this.tell(cast);
      const {duration} = item.media;
      await screen.load({url: media.url, title: item.name, mime: plan.mime, duration: duration && duration - offset, live: !plan.direct, start: plan.direct ? start : 0, subtitles}, signal);
      if (!current()) return;
      await drop([...cast.shares].filter(token => !shares.includes(token)));
      cast.volume = await screen.volume(signal).catch(() => null);
      cast.started = false; cast.misses = 0; cast.loaded = Date.now();
      this.follow(cast, turn);
    } catch (error) {
      if (!current()) return;
      const unreachable = media && !this.server.streams.get(media.token)?.asked;
      // What the TV library says names protocol steps; this says what it means.
      const off = /could not be reached|timed out/.test(error.message), refused = /^The TV refused/.test(error.message);
      this.fail(cast, off ? `${tv.name} could not be reached. Is it turned on?` : refused ? `${tv.name} refused this file.` : unreachable ? this.unreachable(cast) : error.message);
    } finally { if (!current()) await drop(shares); finished(); }
  }
  unreachable({tv}) { return `${tv.name} did not fetch the video from this PC. If Windows Firewall asked about Media Swarm, allow it on your private network, then try again.`; }
  fail(cast, message) { if (this.cast !== cast) return; cast.state = 'failed'; this.tell(cast, {message}); this.end(cast).catch(() => {}); }

  /** Asks the TV once a second how it is doing. */
  async follow(cast, turn) {
    const {screen, item, stop: {signal}} = cast, current = () => !signal.aborted && cast.turn === turn;
    try {
      const now = await screen.state(signal);
      if (!current()) return;
      cast.misses = 0;
      const last = cast.position, length = item.media.duration;
      if (now.state === 'playing' || now.state === 'paused') {
        // Some TVs say they play before they have anything, and count from there.
        cast.started ||= now.state === 'paused' || now.position > 0 || Date.now() - cast.loaded > 20000;
        if (now.position !== null && (cast.started || now.position > 0)) cast.position = cast.offset + now.position;
        cast.duration = now.duration && cast.plan.direct ? now.duration : cast.duration;
      }
      if (now.ours === false || (now.state === 'idle' && cast.started)) {
        const ended = now.finished || (now.ours && length && length - last < Math.max(5, Math.min(20, length * .02)));
        if (now.failed) return this.fail(cast, 'The TV stopped playing this. It may not support the format.');
        cast.state = ended ? 'ended' : 'stopped';
        this.note(cast, ended ? length : last); this.tell(cast);
        cast.gone = !now.ours;
        return void this.end(cast).catch(() => {});
      }
      if (now.failed || (!cast.started && Date.now() - cast.loaded > 45000)) return this.fail(cast, this.server.streams.get(cast.media)?.asked ? `${cast.tv.name} could not play this.` : this.unreachable(cast));
      cast.state = now.state === 'idle' ? 'waiting' : now.state;
      if (Date.now() - cast.noted > noteEvery) this.note(cast);
      if (++cast.asks % 5 === 0) { const level = await screen.volume(signal).catch(() => null); if (level !== null && Date.now() - (cast.louder ?? 0) > 3000) cast.volume = level; }
      this.tell(cast);
    } catch (error) {
      if (!current()) return;
      if (++cast.misses >= lostAfter) return this.fail(cast, `The connection to ${cast.tv.name} was lost.`);
    }
    if (current()) cast.timer = setTimeout(() => this.follow(cast, turn), this.tickMs);
  }
  note(cast, position = cast.position) { cast.noted = Date.now(); if (cast.item.media.duration) this.downloads.watched(cast.token, position, cast.item.media.duration); }

  /** 'pause', 'play', 'seek' (seconds), 'volume' (0 to 1) or 'subtitles' (an id, or null for none). */
  async control(token, action, value) {
    const cast = this.cast;
    if (cast?.token !== token) throw Error('Nothing is playing on the TV.');
    const {screen, stop: {signal}, item} = cast, number = Number.isFinite(value) ? Math.max(0, value) : null;
    if (action === 'subtitles') {
      const wish = cast.wish = {}, cues = value ? await this.cuesOf(value) : null;
      if (this.cast !== cast || cast.wish !== wish || cues === cast.cues) return;
      cast.cues = cues;
      return void await this.load(cast, cast.position);
    }
    if (action === 'volume' && number !== null) { cast.volume = Math.min(1, number); cast.louder = Date.now(); return void await screen.setVolume(cast.volume, signal); }
    if (cast.state === 'preparing') { if (action === 'seek' && number !== null) return void await this.load(cast, number); throw Error('The TV is not ready yet.'); }
    if (action === 'pause') { await screen.pause(signal); cast.state = 'paused'; this.note(cast); }
    else if (action === 'play') { await screen.resume(signal); cast.state = 'playing'; }
    else if (action === 'seek' && number !== null && !item.live) {
      const to = item.media.duration ? Math.min(number, Math.max(0, item.media.duration - 1)) : number;
      if (!cast.plan.direct) return void await this.load(cast, to);
      await screen.seek(to, signal); cast.position = to;
    } else throw Error('Unknown request.');
    this.tell(cast);
  }

  /** Ends the cast of this player token, if it is still the one on the TV. */
  async stop(token) { if (this.cast?.token === token) await this.end(this.cast); }
  async end(cast) {
    if (cast.ended) return cast.ended;
    if (['playing', 'paused', 'waiting'].includes(cast.state) && cast.started) this.note(cast);
    if (this.cast === cast) { this.cast = null; if (!['ended', 'stopped', 'failed'].includes(cast.state)) this.onState({token: cast.token, state: 'off'}); }
    clearTimeout(cast.timer); cast.stop.abort(Error('Stopped.'));
    return this.ending = cast.ended = (async () => {
      cast.loading?.abort(); await cast.loading?.done;
      if (!cast.gone) await Promise.race([cast.screen.stop().catch(() => {}), new Promise(done => setTimeout(done, 3000))]);
      cast.screen.close();
      for (const token of cast.shares) await this.server.revoke(token);
    })();
  }
  async close() { if (this.cast) await this.end(this.cast); }
}
