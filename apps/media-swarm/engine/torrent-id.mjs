// Turns what the user pasted or dropped (magnet link, info hash, .torrent bytes) into a parsed torrent that is safe to
// hand to WebTorrent. WebTorrent would otherwise treat an unknown string as a file path or web address to open, and a
// magnet may name addresses (xs, ws, x.pe) that it contacts without asking, including ones on the home network.
import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
import parseTorrent from 'parse-torrent';

export const maxTorrentBytes = 16 * 1024 * 1024;
export const maxTorrentFiles = 20000;

/** True for a literal address or name that points at this PC or a private network. */
export function isLocalHost(hostname) {
  const host = String(hostname).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || host === 'localhost' || /\.(?:localhost|local|lan|home|internal|arpa)$/.test(host)) return true;
  const version = isIP(host);
  if (version === 4) {
    const [a, b] = host.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (version === 6) return host === '::' || host === '::1' || /^(?:f[cd]|fe[89ab]|ff|::ffff:)/.test(host);
  return !host.includes('.'); // a bare machine name
}

function publicUrl(value, protocols) {
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) && !url.username && !url.password && !isLocalHost(url.hostname);
  } catch { return false; }
}

/** Downloads the .torrent file behind a web link. Every hop has to be a public address. */
export async function fetchTorrent(link, {fetcher = fetch, resolve = host => lookup(host, {all: true})} = {}) {
  const signal = AbortSignal.timeout(30000);
  let url = link;
  for (let hop = 0; hop < 6; hop++) {
    if (!publicUrl(url, ['http:', 'https:'])) throw Error('That link does not lead to a public web address.');
    const addresses = await resolve(new URL(url).hostname.replace(/^\[|\]$/g, '')).catch(() => { throw Error('That web address could not be found.'); });
    if (addresses.some(({address}) => isLocalHost(address))) throw Error('That link does not lead to a public web address.');
    const response = await fetcher(url, {redirect: 'manual', signal, headers: {accept: 'application/x-bittorrent, */*'}});
    const next = response.status >= 300 && response.status < 400 && response.headers.get('location');
    if (next) { await response.body?.cancel(); url = new URL(next, url).href; continue; }
    if (!response.ok) throw Error(`That link answered with an error (${response.status}).`);
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) { size += chunk.length; if (size > maxTorrentBytes) throw Error('That link is not a .torrent file.'); chunks.push(chunk); }
    return new Uint8Array(Buffer.concat(chunks));
  }
  throw Error('That link redirects too many times.');
}

/** @param {string | Uint8Array} source */
export async function parseSource(source) {
  let input;
  if (typeof source === 'string') {
    input = source.trim();
    if (!/^magnet:\?/i.test(input) && !/^(?:[0-9a-f]{40}|[a-z2-7]{32})$/i.test(input)) throw Error('Paste a magnet link, or drop a .torrent file.');
    if (input.length > 64 * 1024) throw Error('That magnet link is too long.');
  } else if (source instanceof Uint8Array) {
    if (!source.length || source.length > maxTorrentBytes) throw Error('That .torrent file is empty or too large.');
    input = source;
  } else throw Error('Paste a magnet link, or drop a .torrent file.');
  let parsed;
  try { parsed = await parseTorrent(input); } catch (error) { throw Error('That is not a valid torrent.', {cause: error}); }
  if (!/^[0-9a-f]{40}$/.test(parsed?.infoHash ?? '')) throw Error('That torrent has no version 1 info hash, which Media Swarm needs.');
  if (parsed.files?.length > maxTorrentFiles) throw Error('That torrent has too many files.');
  parsed.announce = (parsed.announce ?? []).filter(url => publicUrl(url, ['http:', 'https:', 'udp:', 'ws:', 'wss:']));
  parsed.urlList = (parsed.urlList ?? []).filter(url => publicUrl(url, ['http:', 'https:']));
  delete parsed.xs; delete parsed.as; delete parsed.peerAddresses; delete parsed.so;
  return parsed;
}
