// Finds Chromecasts and TVs with Google Cast, and plays on them with Google's own Default Media Receiver.
// The protocol is JSON inside small protobuf messages over TLS. Cast devices sign their own certificates, so the address
// has to be on the home network, and the only thing they are given is an address that opens one file.
import {createSocket} from 'node:dgram';
import {connect as connectPlain} from 'node:net';
import {networkInterfaces} from 'node:os';
import {connect as connectTls} from 'node:tls';
import {isPrivateIPv4} from '../../stremio-tv/dlna.mjs';

const service = '_googlecast._tcp.local', receiverApp = 'CC1AD845';
const spaces = {connection: 'urn:x-cast:com.google.cast.tp.connection', heartbeat: 'urn:x-cast:com.google.cast.tp.heartbeat', receiver: 'urn:x-cast:com.google.cast.receiver', media: 'urn:x-cast:com.google.cast.media'};

// ---- Finding them (mDNS) ----
export function question(name) {
  const labels = name.split('.').map(label => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]));
  return Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...labels, Buffer.from([0, 0, 12, 0x80, 1])]); // PTR, answered to us alone
}
/** The records of a DNS answer: [{name, type, target | port | text}]. Throws on a damaged one. */
export function readAnswer(packet) {
  const nameAt = at => {
    const labels = [];
    let end = null;
    for (let jumps = 0; ;) {
      const size = packet.readUInt8(at);
      if (size >= 0xc0) { if (++jumps > 20) throw Error('Damaged answer.'); end ??= at + 2; at = packet.readUInt16BE(at) & 0x3fff; continue; }
      if (!size) return {name: labels.join('.'), end: end ?? at + 1};
      if (labels.length > 40 || at + 1 + size > packet.length) throw Error('Damaged answer.');
      labels.push(packet.toString('utf8', at + 1, at + 1 + size)); at += 1 + size;
    }
  };
  const records = [], count = packet.readUInt16BE(6) + packet.readUInt16BE(8) + packet.readUInt16BE(10);
  let at = 12;
  for (let i = packet.readUInt16BE(4); i > 0; i--) at = nameAt(at).end + 4;
  for (let i = 0; i < Math.min(count, 200); i++) {
    const {name, end} = nameAt(at), type = packet.readUInt16BE(end), length = packet.readUInt16BE(end + 8), data = end + 10;
    if (data + length > packet.length) throw Error('Damaged answer.');
    at = data + length;
    if (type === 12) records.push({name, type: 'PTR', target: nameAt(data).name});
    if (type === 33) records.push({name, type: 'SRV', port: packet.readUInt16BE(data + 4)});
    if (type === 16) {
      const text = {};
      for (let part = data; part < at; part += 1 + packet[part]) { const [, key, value] = /^([^=]+)=([\s\S]*)$/.exec(packet.toString('utf8', part + 1, Math.min(at, part + 1 + packet[part]))) ?? []; if (key) text[key.toLowerCase()] = value; }
      records.push({name, type: 'TXT', text});
    }
  }
  return records;
}
/** The Cast device an answer from `host` describes, or null. */
export function castDevice(packet, host) {
  let records;
  try { records = readAnswer(packet); } catch { return null; }
  if (!isPrivateIPv4(host)) return null;
  const instance = records.find(record => record.type === 'PTR' && record.name.toLowerCase() === service)?.target, own = type => records.find(record => record.type === type && record.name === instance);
  const port = own('SRV')?.port, text = own('TXT')?.text ?? {};
  if (!instance || !port) return null;
  return {kind: 'chromecast', host, port, name: (text.fn || instance.split('.')[0]).slice(0, 100), model: (text.md ?? '').slice(0, 100)};
}
export async function findChromecasts({timeoutMs = 3000, interfaces = networkInterfaces()} = {}) {
  const found = new Map(), sockets = [], ask = question(service);
  for (const {address, family, internal} of Object.values(interfaces).flat()) {
    if (internal || (family !== 'IPv4' && family !== 4) || !isPrivateIPv4(address)) continue;
    const socket = createSocket({type: 'udp4', reuseAddr: true});
    sockets.push(socket);
    socket.on('error', () => {});
    socket.on('message', (message, {address: host}) => { const device = castDevice(message, host); if (device) found.set(`${host}:${device.port}`, device); });
    socket.bind(0, address, () => { try { socket.setMulticastInterface(address); } catch { return; } for (const wait of [0, 600]) setTimeout(() => { try { socket.send(ask, 5353, '224.0.0.251'); } catch { /* closed */ } }, wait); });
  }
  await new Promise(done => setTimeout(done, timeoutMs));
  for (const socket of sockets) try { socket.close(); } catch { /* never opened */ }
  return [...found.values()];
}

// ---- Messages ----
const varint = value => { const bytes = []; for (; value > 127; value = Math.floor(value / 128)) bytes.push(value % 128 | 128); return Buffer.from([...bytes, value]); };
const text = (number, value) => { const bytes = Buffer.from(value); return Buffer.concat([Buffer.from([number << 3 | 2]), varint(bytes.length), bytes]); };
export function packMessage({source = 'sender-0', target, space, data}) {
  const body = Buffer.concat([Buffer.from([8, 0]), text(2, source), text(3, target), text(4, space), Buffer.from([40, 0]), text(6, JSON.stringify(data))]), size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  return Buffer.concat([size, body]);
}
export function unpackMessage(body) {
  const fields = {};
  let at = 0;
  const number = () => { let value = 0, scale = 1; for (;;) { const byte = body.readUInt8(at++); value += (byte & 127) * scale; if (byte < 128) return value; scale *= 128; if (scale > 2 ** 49) throw Error('Damaged message.'); } };
  while (at < body.length) {
    const key = number(), size = number();
    if ((key & 7) === 0) fields[key >> 3] = size;
    else if ((key & 7) === 2 && at + size <= body.length) { fields[key >> 3] = body.toString('utf8', at, at + size); at += size; }
    else throw Error('Damaged message.');
  }
  return {source: fields[2], target: fields[3], space: fields[4], data: fields[6] ? JSON.parse(fields[6]) : {}};
}
/** Calls `onMessage` for every whole message in what arrives. */
export function messageReader(onMessage) {
  let waiting = Buffer.alloc(0);
  return chunk => {
    waiting = Buffer.concat([waiting, chunk]);
    while (waiting.length >= 4) {
      const size = waiting.readUInt32BE(0);
      if (size > 1024 * 1024) throw Error('The TV sent too much data.');
      if (waiting.length < 4 + size) return;
      const body = waiting.subarray(4, 4 + size);
      waiting = waiting.subarray(4 + size); onMessage(unpackMessage(body));
    }
  };
}

// ---- Playing ----
export class Chromecast {
  constructor({host, port, plain = false}) { Object.assign(this, {host, port, plain}); this.requests = new Map(); this.next = 1; this.status = null; this.level = null; this.app = null; this.subtitleType = 'vtt'; }

  async connect(signal) {
    if (this.socket && !this.socket.destroyed) return;
    this.app = null; this.status = null;
    const options = {host: this.host, port: this.port}, socket = this.socket = this.plain ? connectPlain(options) : connectTls({...options, rejectUnauthorized: false});
    const read = messageReader(message => this.receive(message));
    socket.on('data', chunk => { try { read(chunk); } catch (error) { socket.destroy(error); } });
    socket.on('error', () => {});
    socket.once('close', () => { clearInterval(this.beat); for (const {fail} of this.requests.values()) fail(Error('The connection to the TV was lost.')); this.requests.clear(); });
    await new Promise((done, fail) => {
      // Only while connecting: later on, what ends one request must not end the connection.
      const stop = () => { socket.destroy(); fail(signal.reason); }, settle = finish => { clearTimeout(timer); signal?.removeEventListener('abort', stop); finish(); };
      const failed = () => settle(() => fail(Error('The TV could not be reached. Is it on?'))), timer = setTimeout(() => socket.destroy(), 8000);
      socket.once(this.plain ? 'connect' : 'secureConnect', () => settle(done)); socket.once('close', failed);
      signal?.addEventListener('abort', stop, {once: true});
    });
    this.heard = Date.now();
    this.send(spaces.connection, 'receiver-0', {type: 'CONNECT'});
    this.beat = setInterval(() => { if (Date.now() - this.heard > 20000) socket.destroy(); else this.send(spaces.heartbeat, 'receiver-0', {type: 'PING'}); }, 5000);
  }
  send(space, target, data) { if (this.socket && !this.socket.destroyed) this.socket.write(packMessage({target, space, data})); }
  ask(space, target, data, signal, timeoutMs = 10000) {
    if (!this.socket || this.socket.destroyed) return Promise.reject(Error('The connection to the TV was lost.'));
    const requestId = this.next++;
    return new Promise((done, fail) => {
      const end = finish => value => { clearTimeout(timer); signal?.removeEventListener('abort', stop); this.requests.delete(requestId); finish(value); }, stop = () => end(fail)(signal.reason), timer = setTimeout(() => end(fail)(Error('The TV did not answer.')), timeoutMs);
      this.requests.set(requestId, {done: end(done), fail: end(fail)});
      signal?.addEventListener('abort', stop, {once: true});
      this.send(space, target, {...data, requestId});
    });
  }
  receive({source, space, data}) {
    this.heard = Date.now();
    if (space === spaces.heartbeat && data.type === 'PING') return this.send(spaces.heartbeat, source, {type: 'PONG'});
    if (space === spaces.connection && data.type === 'CLOSE' && source === this.app?.transportId) this.app = null;
    if (data.type === 'RECEIVER_STATUS') {
      this.level = data.status?.volume?.level ?? this.level;
      const app = data.status?.applications?.find(item => item.appId === receiverApp);
      // Another app was opened on the TV.
      if (this.app && app?.transportId !== this.app.transportId) this.app = null;
      this.running = app ?? null;
    }
    if (data.type === 'MEDIA_STATUS' && source === this.app?.transportId) { const [status] = data.status ?? []; if (status) this.status = {...this.status, ...status, at: Date.now()}; }
    const waiting = data.requestId && this.requests.get(data.requestId);
    if (!waiting) return;
    if (/^(?:LOAD_FAILED|LOAD_CANCELLED|LAUNCH_ERROR|INVALID_REQUEST|INVALID_PLAYER_STATE)$/.test(data.type)) waiting.fail(Error(data.type === 'LOAD_FAILED' ? 'The TV could not play this.' : 'The TV refused that.'));
    else if (data.type !== 'LAUNCH_STATUS') waiting.done(data);
  }

  async load({url, title, mime, duration, live, start = 0, subtitles}, signal) {
    await this.connect(signal);
    if (!this.app) {
      await this.ask(spaces.receiver, 'receiver-0', {type: 'LAUNCH', appId: receiverApp}, signal, 20000);
      if (!this.running) throw Error('The TV did not open its player.');
      this.app = this.running;
      this.send(spaces.connection, this.app.transportId, {type: 'CONNECT'});
    }
    this.status = null;
    const {status: [status] = []} = await this.ask(spaces.media, this.app.transportId, {type: 'LOAD', sessionId: this.app.sessionId, autoplay: true, currentTime: start, activeTrackIds: subtitles ? [1] : [],
      media: {contentId: url, contentUrl: url, contentType: mime, streamType: live && !duration ? 'LIVE' : 'BUFFERED', ...(duration && {duration}), metadata: {metadataType: 0, title},
        ...(subtitles && {tracks: [{trackId: 1, type: 'TEXT', subtype: 'SUBTITLES', trackContentId: subtitles, trackContentType: 'text/vtt', name: 'Subtitles', language: 'en'}]})}}, signal, 45000);
    this.status = {...status, at: Date.now()};
  }
  async state(signal) {
    if (!this.app) { if (!this.socket || this.socket.destroyed) throw Error('The connection to the TV was lost.'); return {state: 'idle', ours: false, position: null, duration: null}; }
    await this.ask(spaces.media, this.app.transportId, {type: 'GET_STATUS'}, signal);
    const {playerState, currentTime = null, media, idleReason} = this.status ?? {};
    return {state: {PLAYING: 'playing', PAUSED: 'paused', BUFFERING: 'waiting', LOADING: 'waiting'}[playerState] ?? 'idle', ours: true, position: currentTime, duration: media?.duration ?? null, finished: idleReason === 'FINISHED', failed: idleReason === 'ERROR'};
  }
  command(type, more, signal) {
    if (!this.app || !this.status?.mediaSessionId) return Promise.reject(Error('Nothing is playing on the TV.'));
    return this.ask(spaces.media, this.app.transportId, {type, mediaSessionId: this.status.mediaSessionId, ...more}, signal);
  }
  async pause(signal) { await this.command('PAUSE', {}, signal); }
  async resume(signal) { await this.command('PLAY', {}, signal); }
  async seek(seconds, signal) { await this.command('SEEK', {currentTime: seconds}, signal); }
  async volume() { return this.level; }
  async setVolume(level, signal) { await this.ask(spaces.receiver, 'receiver-0', {type: 'SET_VOLUME', volume: {level}}, signal); }
  /** Closes the player on the TV, unless something else was opened there. */
  async stop() { if (this.app) await this.ask(spaces.receiver, 'receiver-0', {type: 'STOP', sessionId: this.app.sessionId}); }
  close() { this.socket?.destroy(); }
}
