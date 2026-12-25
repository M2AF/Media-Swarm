// Pretend TVs on this PC for the tests: they answer like a Samsung TV (DLNA) and a Chromecast, really fetch what they
// are told to play, and keep what they got in `seen`. The app reaches them at 127.0.0.1 and serves them from 127.0.0.2.
import {once} from 'node:events';
import {createServer as createHttp} from 'node:http';
import {createServer} from 'node:net';
import {messageReader, packMessage} from './tv-chromecast.mjs';

const plain = text => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const field = (xml, name) => plain(new RegExp(`<${name}>([^<]*)</`).exec(xml)?.[1] ?? '');
const clock = seconds => `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(Math.floor(seconds) % 60).padStart(2, '0')}`;

/** What both have: a picture that moves on, from bytes that were fetched. */
class Screen {
  constructor({fetches = true} = {}) { this.seen = {loads: [], commands: []}; this.fetches = fetches; this.level = .2; this.state = 'idle'; this.from = 0; this.since = 0; }
  get position() { const at = this.state === 'playing' ? this.from + (Date.now() - this.since) / 1000 : this.from; return this.length ? Math.min(at, this.length) : at; }
  move(state, position = this.position) { this.from = position; this.since = Date.now(); this.state = state; }
  async show(load, start = 0) {
    this.length = load.duration; this.move('waiting', start); this.seen.loads.push(load);
    if (!this.fetches) return;
    if (load.subtitles) { const answer = await fetch(load.subtitles); load.words = await answer.text(); load.shared = answer.headers.get('access-control-allow-origin'); }
    const answer = await fetch(load.url, {headers: {range: 'bytes=0-', 'getcaptioninfo.sec': '1'}});
    load.type = answer.headers.get('content-type'); load.status = answer.status; load.captions = answer.headers.get('captioninfo.sec');
    const reader = answer.body.getReader(), chunks = [];
    let size = 0;
    for (; size < 300000;) { const {done, value} = await reader.read(); if (done) break; chunks.push(value); size += value.length; }
    await reader.cancel().catch(() => {});
    load.bytes = Buffer.concat(chunks);
    if (this.seen.loads.at(-1) === load) this.move('playing', start);
  }
}

export async function pretendDlna(options = {}) {
  const screen = new Screen(options), {seen} = screen;
  let next = null;
  const actions = {
    Stop: () => screen.move('idle', 0), Pause: () => screen.move('paused'), SetAVTransportURI: body => { const about = field(body, 'CurrentURIMetaData'), [, h, m, s] = /duration="(\d+):(\d+):(\d+)"/.exec(about) ?? []; next = {url: field(body, 'CurrentURI'), about, title: field(about, 'dc:title'), duration: h ? h * 3600 + m * 60 + Number(s) : null, subtitles: plain(/<sec:CaptionInfoEx[^>]*>([^<]*)</.exec(about)?.[1] ?? '') || null}; },
    Play: () => { if (screen.state === 'paused') screen.move('playing'); else screen.show(next).catch(() => {}); },
    Seek: body => { if (screen.state !== 'playing' && screen.state !== 'paused') return 701; const [h, m, s] = field(body, 'Target').split(':').map(Number); screen.move(screen.state, h * 3600 + m * 60 + s); },
    GetTransportInfo: () => { if (screen.state === 'playing' && screen.length && screen.position >= screen.length) screen.move('idle', 0); return {CurrentTransportState: {idle: 'STOPPED', waiting: 'TRANSITIONING', playing: 'PLAYING', paused: 'PAUSED_PLAYBACK'}[screen.state]}; },
    GetPositionInfo: () => ({TrackURI: screen.other ?? next?.url ?? '', TrackDuration: clock(screen.length ?? 0), RelTime: clock(screen.position)}),
    GetVolume: () => ({CurrentVolume: Math.round(screen.level * 100)}), SetVolume: body => { screen.level = Number(field(body, 'DesiredVolume')) / 100; }
  };
  const server = createHttp(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    const name = /#(\w+)"/.exec(req.headers.soapaction)?.[1], answer = actions[name]?.(body);
    if (!/^Get/.test(name)) seen.commands.push(name);
    if (typeof answer === 'number') return void res.writeHead(500).end('<errorDescription>Transition not available</errorDescription>');
    res.end(`<s:Envelope><s:Body><u:${name}Response>${Object.entries(answer ?? {}).map(([key, value]) => `<${key}>${String(value).replace(/&/g, '&amp;')}</${key}>`).join('')}</u:${name}Response></s:Body></s:Envelope>`);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/`;
  return {screen, seen, tv: {kind: 'dlna', host: '127.0.0.1', address: '127.0.0.2', name: 'Living Room TV', model: 'Pretend 55', control: url + 'play', volume: url + 'sound'}, close: () => { server.closeAllConnections(); server.close(); }};
}

export async function pretendChromecast(options = {}) {
  const screen = new Screen(options), {seen} = screen, sockets = new Set(), media = 'urn:x-cast:com.google.cast.media', receiver = 'urn:x-cast:com.google.cast.receiver';
  let app = null, session = 0;
  const server = createServer(socket => {
    sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket));
    const say = (space, data, source = 'receiver-0') => socket.destroyed || socket.write(packMessage({source, target: 'sender-0', space, data}));
    const receiverStatus = requestId => say(receiver, {type: 'RECEIVER_STATUS', requestId, status: {volume: {level: screen.level}, applications: app ? [app] : []}});
    const status = requestId => {
      const over = screen.state === 'playing' && screen.length && screen.position >= screen.length;
      say(media, {type: 'MEDIA_STATUS', requestId, status: [{mediaSessionId: session, playerState: over ? 'IDLE' : {idle: 'IDLE', waiting: 'BUFFERING', playing: 'PLAYING', paused: 'PAUSED'}[screen.state], ...(over && {idleReason: 'FINISHED'}), currentTime: screen.position, media: {duration: screen.length}}]}, app?.transportId);
    };
    socket.on('data', messageReader(({space, data}) => {
      if (data.type === 'PING') return say(space, {type: 'PONG'});
      if (!data.requestId) return;
      if (!/^GET/.test(data.type)) seen.commands.push(data.type);
      if (space === receiver) {
        if (data.type === 'LAUNCH') app = {appId: data.appId, sessionId: 's1', transportId: 't1'};
        if (data.type === 'STOP') { app = null; screen.move('idle', 0); }
        if (data.type === 'SET_VOLUME') screen.level = data.volume.level;
        return receiverStatus(data.requestId);
      }
      if (data.type === 'LOAD') { session++; const {contentUrl, contentType, duration = null, metadata, tracks} = data.media; return void screen.show({url: contentUrl, mime: contentType, title: metadata.title, duration, subtitles: tracks?.[0].trackContentId ?? null}, data.currentTime).then(() => status(data.requestId), () => say(media, {type: 'LOAD_FAILED', requestId: data.requestId}, app?.transportId)); }
      if (data.type === 'PAUSE') screen.move('paused'); if (data.type === 'PLAY') screen.move('playing'); if (data.type === 'SEEK') screen.move(screen.state, data.currentTime);
      status(data.requestId);
    }));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {screen, seen, tv: {kind: 'chromecast', plain: true, host: '127.0.0.1', address: '127.0.0.2', port: server.address().port, name: 'Bedroom Chromecast', model: 'Chromecast'}, close: () => { for (const socket of sockets) socket.destroy(); server.close(); }};
}
