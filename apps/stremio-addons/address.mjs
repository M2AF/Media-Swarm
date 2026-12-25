// Web addresses named by add-ons. An add-on is a stranger's server, so what it names may not lead into the home network,
// unless the add-on itself runs there: people host their own on this PC or a server at home.
import {lookup} from 'node:dns/promises';
import {isLocalHost} from '../media-swarm/engine/torrent-id.mjs';

export const agent = 'MediaSwarm/0.1';
const resolveHost = host => lookup(host, {all: true});
const bare = hostname => hostname.replace(/^\[|\]$/g, '');

/** Turns what people copy (stremio:// links, Install and Configure pages, web.stremio.com links) into the manifest address. */
export function manifestUrl(text) {
  let input = String(text ?? '').trim();
  if (!input) throw Error('Paste the address of an add-on.');
  if (input.length > 16384) throw Error('That address is too long.');
  const shared = /^https?:\/\/(?:web|app)\.(?:stremio|strem)\.(?:com|io)\/.*[?&]addon(?:OpenUrl)?=([^&]+)/i.exec(input);
  if (shared) try { input = decodeURIComponent(shared[1]); } catch { /* used as it is */ }
  if (/^ip[fn]s:/i.test(input)) throw Error('Add-ons on IPFS are not supported. Look for an https address of the same add-on.');
  input = input.replace(/^stremio:\/\//i, 'https://');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) input = 'https://' + input;
  let url;
  try { url = new URL(input); } catch { throw Error('That is not a web address.'); }
  if (!/^https?:$/.test(url.protocol)) throw Error('An add-on address starts with https:// or stremio://.');
  if (url.username || url.password) throw Error('Remove the name and password from the address.');
  url.hash = '';
  if (/\/stremio\/v1\/?$/.test(url.pathname)) throw Error('This add-on uses the old version of Stremio’s add-on system, which is not supported.');
  if (!/\/manifest\.json$/.test(url.pathname)) url.pathname = url.pathname.replace(/\/(?:configure)?\/?$/, '') + '/manifest.json';
  // stremio:// links leave out the scheme, and an add-on on this PC has no certificate.
  if (/^stremio:/i.test(String(text).trim()) && isLocalHost(url.hostname)) url.protocol = 'http:';
  return url.href;
}

/** The address of a resource: /{resource}/{type}/{id}/{extra}.json beside the manifest. */
export function resourceUrl(manifest, resource, type, id, extra = {}) {
  const url = new URL(manifest), given = Object.entries(extra).filter(([, value]) => value !== undefined && value !== null && value !== '');
  const parts = [resource, type, id].map(encodeURIComponent);
  if (given.length) parts.push(given.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&'));
  url.pathname = url.pathname.replace(/\/manifest\.json$/, '/' + parts.join('/') + '.json');
  return url.href;
}

/** An http(s) address as text, or null. */
export function webUrl(value, base) {
  if (typeof value !== 'string' || value.length > 16384) return null;
  try { const url = new URL(value.trim(), base); return /^https?:$/.test(url.protocol) ? url.href : null; } catch { return null; }
}

/** fetch() that checks every hop. `local` allows addresses on this PC and the home network. */
export async function guardedFetch(link, {fetcher = fetch, resolve = resolveHost, local = false, headers = {}, method = 'GET', signal, timeoutMs = 20000} = {}) {
  // Only waiting for the answer is limited: a film's body may take hours.
  const timer = new AbortController(), timeout = setTimeout(() => timer.abort(Error('It did not answer in time.')), timeoutMs);
  try {
    let url = link, sent = headers;
    for (let hop = 0; hop < 8; hop++) {
      if (!webUrl(url)) throw Error('That is not a web address.');
      const {hostname, origin} = new URL(url);
      if (!local) {
        const addresses = isLocalHost(hostname) ? [{address: '127.0.0.1'}] : await resolve(bare(hostname)).catch(() => { throw Error('That web address could not be found.'); });
        if (addresses.some(({address}) => isLocalHost(address))) throw Error('That address is on the home network, so it was not opened.');
      }
      const response = await fetcher(url, {method, redirect: 'manual', headers: sent, signal: signal ? AbortSignal.any([signal, timer.signal]) : timer.signal});
      const next = response.status >= 300 && response.status < 400 && response.status !== 304 && response.headers.get('location');
      if (!next) return Object.assign(response, {finalUrl: url});
      await response.body?.cancel();
      url = new URL(next, url).href;
      // Sign-in headers are for the server they were given for.
      if (new URL(url).origin !== origin) sent = Object.fromEntries(Object.entries(sent).filter(([name]) => !/^(?:cookie|authorization)$/i.test(name)));
    }
    throw Error('That address redirects too many times.');
  } catch (error) {
    if (timer.signal.aborted && !signal?.aborted) throw Error('It did not answer in time.', {cause: error});
    if (error instanceof TypeError) throw Error('It could not be reached.', {cause: error});
    throw error;
  } finally { clearTimeout(timeout); }
}

export async function readBody(response, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) { size += chunk.length; if (size > max) throw Error('The answer is too large.'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
