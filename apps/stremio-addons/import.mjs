// Add-ons the user already has: addresses in a file or a pasted list, and folders with an add-on's ready-made answers.
import {readFile, stat} from 'node:fs/promises';
import {join, resolve, sep} from 'node:path';

const link = /(?:stremio|https?):\/\/[^\s"'<>]*[^\s"'<>,;.)]/gi, keys = new Set(['transporturl', 'manifesturl', 'manifest_url', 'addonurl', 'url']);
const isAddress = text => /^stremio:\/\//i.test(text) || /^https?:\/\/\S+\/(?:manifest\.json(?:\?\S*)?|configure\/?)$/i.test(text) || /^https?:\/\/\S*[?&]addon(?:OpenUrl)?=/i.test(text);

/** Every add-on address in a text: a list of links, a shortcut, a saved page, or an export of an add-on collection. */
export function addressesIn(text) {
  let json;
  try { json = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { /* not an export */ }
  const found = [];
  if (json && typeof json === 'object') {
    if (Array.isArray(json.resources) && typeof json.id === 'string') throw Error('That file describes an add-on but does not say where it runs. Choose the folder it is in, or paste the add-on’s address.');
    const left = [json];
    for (let item, count = 0; (item = left.shift()) !== undefined && count < 20000; count++) {
      if (typeof item === 'string') { if (isAddress(item)) found.push(item); continue; }
      // The manifest inside an export names other addresses, but none to install.
      for (const [key, value] of Object.entries(item ?? {})) if (typeof value === 'string' ? Array.isArray(item) || keys.has(key.toLowerCase()) : value && typeof value === 'object' && key !== 'manifest') left.push(value);
    }
  } else {
    // A line that is nothing but a web address counts as well, because people leave out /manifest.json.
    for (const line of text.split(/\r?\n/)) { const all = (line.match(link) ?? []).map(address => address.replaceAll('&amp;', '&')); found.push(...all.filter(address => isAddress(address) || line.trim() === address || /^URL=/i.test(line))); }
  }
  return [...new Set(found)];
}

/** An answer of an add-on that is a folder of files: <folder>/<resource>/<type>/<id>.json. */
export async function folderAnswer(folder, url) {
  const path = new URL(url).pathname.slice(1), root = resolve(folder);
  // Windows file names cannot hold a colon, so an episode's file is usually named as in its address.
  for (const parts of [path.split('/').map(decodeURIComponent), path.split('/')]) {
    const file = resolve(root, ...parts);
    if (!file.startsWith(root + sep) || parts.some(part => part.includes(':'))) continue;
    try { return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')); } catch (error) { if (error instanceof SyntaxError) throw Error('Its answer could not be read.', {cause: error}); }
  }
  return {};
}

/** The manifest of a folder. A folder with an add-on's program is explained, not run. */
export async function folderManifest(folder) {
  const has = name => stat(join(folder, name)).then(() => true, () => false), program = (await Promise.all(['package.json', 'requirements.txt', 'pyproject.toml', 'Dockerfile', 'go.mod', 'Cargo.toml'].map(has))).some(Boolean);
  const answers = (await Promise.all(['catalog', 'meta', 'stream', 'subtitles'].map(has))).some(Boolean);
  if (program && !answers) throw Error('This folder holds an add-on’s program. Start it as its README says, then paste the address it shows, such as http://127.0.0.1:7000/manifest.json.');
  if (!await has('manifest.json')) throw Error('There is no manifest.json in this folder, so it is not an add-on.');
  if (!answers) throw Error('This folder only describes an add-on: its catalogues and streams are not in it. Paste the add-on’s address.');
  return folderAnswer(folder, 'https://folder.invalid/manifest.json');
}
