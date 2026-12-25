// The user's own debrid services, as Torrentio knows them (checked against its source, December 2026). Torrentio gets the
// key in its address and answers with links that hold it too, so neither the key nor such a link ever goes to the window.
export const DEBRID_SERVICES = [
  {id: 'realdebrid', label: 'Real-Debrid', page: 'https://real-debrid.com/apitoken'},
  {id: 'torbox', label: 'TorBox', page: 'https://torbox.app/settings'},
  {id: 'alldebrid', label: 'AllDebrid', page: 'https://alldebrid.com/apikeys'},
  {id: 'premiumize', label: 'Premiumize', page: 'https://www.premiumize.me/account'}
];
export const debridService = id => { const service = DEBRID_SERVICES.find(item => item.id === id); if (!service) throw Error('Unknown debrid service.'); return service; };

/** Torrentio refuses shorter keys. Only these characters keep a key from changing the rest of the address. */
export const isDebridKey = key => typeof key === 'string' && /^[A-Za-z0-9_-]{15,200}$/.test(key);
/** {service: key} with only what can be used. */
export const cleanDebridKeys = keys => Object.fromEntries(DEBRID_SERVICES.filter(({id}) => isDebridKey(keys?.[id])).map(({id}) => [id, keys[id]]));

/** What a stream of Torrentio's says about a debrid service: {service, label, ready, url, infoHash, fileIdx}, or null. */
export function debridLink(stream, origin) {
  if (typeof stream?.url !== 'string' || !stream.url.startsWith(origin + '/resolve/')) return null;
  const [id, , hash, , index] = stream.url.slice(origin.length + '/resolve/'.length).split('/'), service = DEBRID_SERVICES.find(item => item.id === id);
  if (!service || !/^[0-9a-f]{40}$/i.test(hash ?? '')) return null;
  // "[RD+]" is on the service already. "[RD download]" would only show a clip that asks to wait while it is fetched.
  return {service: id, label: service.label, ready: /^\[[^\]]*\+\]/.test(stream.name ?? ''), url: stream.url, infoHash: hash.toLowerCase(), fileIdx: /^\d{1,5}$/.test(index ?? '') ? Number(index) : null};
}

const shortNames = {RD: 'realdebrid', TB: 'torbox', AD: 'alldebrid', PM: 'premiumize'};
/** Torrentio answers a refused key with a stream that says so. That as a sentence, or null. */
export function debridProblem(stream) {
  const id = shortNames[/\n(RD|TB|AD|PM) error$/.exec(stream?.name ?? '')?.[1]];
  if (!id) return null;
  const {label} = debridService(id);
  return /unavailable/i.test(stream.title ?? '') ? `${label} is not available at the moment.` : `${label} did not accept your key or subscription. Check it under Sources.`;
}

const refusals = [[/^downloading/, 'is still fetching this one. Try again in a few minutes, or choose another version.'], [/^(?:failed_access|blocked_access)/, 'did not accept your key or subscription. Check it under Sources.'],
  [/^limits_exceeded/, 'says that the limit of your account is reached.'], [/^failed_infringement/, 'does not offer this one any more. Choose another version.']];
/** Instead of the film, Torrentio may lead to a short clip that explains what is wrong. That as a sentence, or null. */
export function debridRefusal(finalUrl, label, origin) {
  const clip = finalUrl.startsWith(origin + '/videos/') ? finalUrl.slice(origin.length + '/videos/'.length) : null;
  return clip === null ? null : `${label} ${refusals.find(([name]) => name.test(clip))?.[1] ?? 'could not play this one. Choose another version.'}`;
}
