// Finds TVs on the home network: DLNA here, Google Cast in tv-chromecast.mjs. Playing on one is in tv-dlna.mjs.
import {createSocket} from 'node:dgram';
import {networkInterfaces} from 'node:os';
import {avTransportControl, isPrivateIPv4, rendererLocation} from '../../stremio-tv/dlna.mjs';
import {findChromecasts} from './tv-chromecast.mjs';

const target = 'urn:schemas-upnp-org:device:MediaRenderer:1';
const search = Buffer.from(`M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${target}\r\n\r\n`);

/** The LOCATION of an SSDP answer, only when it is the answering device's own private address. */
export function answerLocation(message, host) {
  const text = String(message);
  if (!/^HTTP\/1\.1 200/i.test(text) || !text.toLowerCase().includes(target.toLowerCase())) return null;
  const location = /^location:\s*(\S+)\s*$/im.exec(text)?.[1];
  try { return rendererLocation({location, host}).href; } catch { return null; }
}

/** [{host, name, model, location, control, volume}] for every DLNA TV that answers and offers playback control. */
export async function findTvs({timeoutMs = 3000, interfaces = networkInterfaces()} = {}) {
  const found = new Map(), sockets = [];
  for (const {address, family, internal} of Object.values(interfaces).flat()) {
    if (internal || (family !== 'IPv4' && family !== 4) || !isPrivateIPv4(address)) continue;
    const socket = createSocket({type: 'udp4', reuseAddr: true});
    sockets.push(socket);
    socket.on('error', () => {});
    socket.on('message', (message, {address: host}) => { const location = answerLocation(message, host); if (location) found.set(location, host); });
    socket.bind(0, address, () => { try { socket.setMulticastInterface(address); } catch { return; } for (const wait of [0, 400]) setTimeout(() => { try { socket.send(search, 1900, '239.255.255.250'); } catch { /* closed */ } }, wait); });
  }
  await new Promise(done => setTimeout(done, timeoutMs));
  for (const socket of sockets) try { socket.close(); } catch { /* never opened */ }
  const tvs = await Promise.all([...found].map(async ([location, host]) => {
    try {
      const url = new URL(location), control = await avTransportControl(url);
      const text = (await (await fetch(url, {redirect: 'error', signal: AbortSignal.timeout(5000)})).text()).slice(0, 65536);
      const read = tag => new RegExp(`<${tag}>([^<]{1,100})</${tag}>`).exec(text)?.[1].replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim() ?? '';
      const sound = [...text.matchAll(/<service>([\s\S]*?)<\/service>/g)].map(([, block]) => block).find(block => block.includes('urn:schemas-upnp-org:service:RenderingControl:1')), address = /<controlURL>([^<]+)</.exec(sound ?? '')?.[1];
      const volume = address ? new URL(address.replace(/&amp;/g, '&').trim(), url) : null;
      return {kind: 'dlna', host, name: read('friendlyName').replace(/^\[TV\]\s*/, '') || host, model: read('modelName'), location, control: control.href, volume: volume?.origin === url.origin ? volume.href : null};
    } catch { return null; }
  }));
  return tvs.filter(Boolean);
}

/** Every TV of either kind. One that offers both is used through Google Cast, which also tells what it is doing. */
export async function findAllTvs(options) {
  const [casts, dlna] = await Promise.all([findChromecasts(options), findTvs(options)]);
  return [...casts, ...dlna.filter(tv => !casts.some(cast => cast.host === tv.host))].sort((a, b) => a.name.localeCompare(b.name));
}
