// Plays on a DLNA TV: load, pause, skip, volume and Samsung/LG subtitles, on top of ../../stremio-tv/dlna.mjs.
import {DlnaRenderer, escapeXml, upnpTimeMs} from '../../stremio-tv/dlna.mjs';

const rendering = 'urn:schemas-upnp-org:service:RenderingControl:1';
const wait = (ms, signal) => new Promise((done, fail) => { const stop = () => { clearTimeout(timer); fail(signal.reason); }, timer = setTimeout(() => { signal?.removeEventListener('abort', stop); done(); }, ms); signal?.addEventListener('abort', stop, {once: true}); });
const field = (xml, name) => (new RegExp(`<(?:[\\w-]+:)?${name}>([^<]*)</`).exec(xml)?.[1] ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
export const upnpTime = seconds => { const s = Math.max(0, Math.floor(seconds)); return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };

/** What the TV is told about a file. `live` is a stream without a fixed length, in which the TV cannot skip. */
export function describe({url, title, mime, duration = null, live = false, subtitles = null}) {
  const features = `DLNA.ORG_OP=${live ? '00' : '01'};DLNA.ORG_CI=${live ? 1 : 0};DLNA.ORG_FLAGS=01700000000000000000000000000000`, music = mime.startsWith('audio/');
  return '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:sec="http://www.sec.co.kr/">'
    + `<item id="0" parentID="-1" restricted="1"><dc:title>${escapeXml(title)}</dc:title><upnp:class>object.item.${music ? 'audioItem.musicTrack' : 'videoItem'}</upnp:class>`
    + (subtitles ? `<sec:CaptionInfo sec:type="srt">${escapeXml(subtitles)}</sec:CaptionInfo><sec:CaptionInfoEx sec:type="srt">${escapeXml(subtitles)}</sec:CaptionInfoEx>` : '')
    + `<res protocolInfo="${escapeXml(`http-get:*:${mime}:${features}`)}"${duration ? ` duration="${upnpTime(duration)}"` : ''}>${escapeXml(url)}</res>`
    + (subtitles ? `<res protocolInfo="http-get:*:text/srt:*">${escapeXml(subtitles)}</res>` : '') + '</item></DIDL-Lite>';
}

export class DlnaTv {
  constructor({control, volume = null}, {fetcher = fetch} = {}) {
    this.player = new DlnaRenderer(control, {fetcher});
    this.sound = volume && new DlnaRenderer(volume, {fetcher, service: rendering});
    this.subtitleType = 'srt';
  }
  /** Replaces what the TV shows and waits for the picture. */
  async load(media, signal) {
    this.url = null;
    await this.player.action('Stop', {}, signal).catch(() => {});
    await this.player.action('SetAVTransportURI', {CurrentURI: media.url, CurrentURIMetaData: describe(media)}, signal);
    this.url = media.url;
    await this.player.action('Play', {Speed: 1}, signal);
    if (!media.start) return;
    // A TV refuses to skip before it is playing.
    for (const end = Date.now() + 45000; (await this.state(signal)).state !== 'playing'; await wait(500, signal)) if (Date.now() > end) throw Error('The TV did not start playing.');
    await this.seek(media.start, signal);
  }
  /** `ours` is false once something else is shown on the TV. */
  async state(signal) {
    const transport = field(await this.player.action('GetTransportInfo', {}, signal), 'CurrentTransportState'), info = await this.player.action('GetPositionInfo', {}, signal).catch(() => '');
    const uri = field(info, 'TrackURI'), position = upnpTimeMs(field(info, 'RelTime')), duration = upnpTimeMs(field(info, 'TrackDuration'));
    return {state: {PLAYING: 'playing', PAUSED_PLAYBACK: 'paused', TRANSITIONING: 'waiting'}[transport] ?? 'idle', ours: !uri || !this.url || uri === this.url,
      position: position === null ? null : position / 1000, duration: duration ? duration / 1000 : null};
  }
  async pause(signal) { await this.player.action('Pause', {}, signal); }
  async resume(signal) { await this.player.action('Play', {Speed: 1}, signal); }
  async seek(seconds, signal) { await this.player.action('Seek', {Unit: 'REL_TIME', Target: upnpTime(seconds)}, signal); }
  /** From 0 to 1, or null when the TV does not tell. */
  async volume(signal) {
    if (!this.sound) return null;
    const value = field(await this.sound.action('GetVolume', {Channel: 'Master'}, signal), 'CurrentVolume');
    return /^\d+$/.test(value) ? Math.min(1, Number(value) / 100) : null;
  }
  async setVolume(level, signal) { await this.sound?.action('SetVolume', {Channel: 'Master', DesiredVolume: Math.round(level * 100)}, signal); }
  async stop() { await this.player.action('Stop'); }
  close() {}
}
