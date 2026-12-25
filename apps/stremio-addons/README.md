# Stremio add-ons

A client for Stremio's add-on protocol, written from its public documentation; no Stremio code is used. Media Swarm connects it in `../media-swarm/engine/addon-desk.mjs`.

| File | Job |
| --- | --- |
| `address.mjs` | Turns pasted links into the manifest address, and checks every web address before it is opened |
| `manifest.mjs` | Reads what an add-on offers, in the current and the older notation |
| `content.mjs` | Reads titles, episodes, streams and subtitle lists |
| `import.mjs` | Finds add-ons in lists, exports, shortcuts and folders |
| `addons.mjs` | Installing, order, and asking add-ons for things |
| `proxy.mjs` | Fetches pictures and web streams for the window, including playlists (HLS) |
| `subtitles.mjs` | Turns SRT, VTT, ASS and MicroDVD subtitles into plain cues |

Import takes one or several pasted links, a file with links or an export (`transportUrl` or `manifestUrl` entries), and a folder with ready-made answers (`manifest.json` beside `catalog/`, `stream/` and so on). A folder with an add-on's program is not run: start it yourself and paste the address it shows.

An address can hold the user's own keys, so the window only gets an add-on's number and server name. Public add-ons cannot lead into the home network; add-ons that run on it can.

Not supported: Usenet and archive (RAR, ZIP, 7-Zip, TAR) streams, RTMP, FTP, add-ons on IPFS or with the old `/stremio/v1` protocol. YouTube videos and pages of streaming services open in the browser. Add-ons that ask for what the user watches are not told. Web streams continue where they stopped when their title is opened again, but are not on the library's "Continue watching" shelf.
