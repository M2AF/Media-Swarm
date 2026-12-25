# Media Swarm

A torrent player and library: a signed Nebula add-on and a standalone Windows app. It can search built-in sources of free films, shows and music, add any torrent, choose, download, resume and play, and shows the library with artwork and what to continue. It plays on TVs too, with the window as the remote.

Start it from source with `npm run media-swarm`, or open it from Apps in a Nebula started from source.

| File | Job |
| --- | --- |
| `engine/torrent-id.mjs` | Accepts magnet links, info hashes and `.torrent` bytes, and removes addresses on the home network |
| `engine/store.mjs` | Writes files under their library names; parks early and unselected pieces in `.media-swarm/<hash>.parts` |
| `engine/stream-server.mjs` | Serves one file per random address, to this PC or to the TV being cast to |
| `engine/engine.mjs` | Inspect, start, stream, status, remove |
| `engine/playback.mjs` | Chooses direct play or FFmpeg conversion, and recognises HDR |
| `engine/debrid.mjs` | Debrid keys and links in Torrentio's answers |
| `engine/cast.mjs` | Runs a cast: what the TV gets, following it, skipping, subtitles and errors |
| `engine/tv.mjs` | Finds TVs |
| `engine/tv-dlna.mjs` | Plays on DLNA TVs, on top of `../stremio-tv/dlna.mjs` |
| `engine/tv-chromecast.mjs` | Finds and plays on Google Cast devices |
| `engine/subtitles.mjs` | Subtitles inside a finished file, beside it, or picked by the user |
| `engine/pretend-tvs.mjs` | A pretend DLNA TV and Chromecast for the tests |
| `engine/contents.mjs` | Groups a torrent's files by season, album or folder for the add screen, using `library/` |
| `engine/downloads.mjs` | The saved download list: pause, resume after a restart, speed and seeding limits, playing |
| `engine/shelves.mjs` | Reads the library folders into films, shows, albums and the rest |
| `engine/watch.mjs` | How far each file was watched |
| `engine/artwork.mjs` | Looks up posters, covers and descriptions, and takes frames from videos |
| `engine/collection.mjs` | The library the window shows: folders, downloads, watch history and artwork together |
| `engine/discover.mjs` | Discover: shelves, one search over all sources, ranked versions, and getting one under its proper name |
| `engine/archive.mjs` | The Internet Archive's search and items, and how good a file is |
| `engine/archive-seed.mjs` | Downloads the pieces of Archive torrents from its web servers, faster than WebTorrent's own way |
| `discover/` | The films and shows Discover may offer, and the script that rebuilds the list |
| `engine/addon-desk.mjs` | Connects Stremio add-ons (`../stremio-addons/`) to downloads, the player and the library |
| `engine/service.mjs` | Runs all of the above in its own process |
| `library/` | Tells films, shows and music apart and plans safe file names |
| `host.mjs` | Main-process side: starts the service and decides what the window may ask for |
| `ui/` | The window. `ui/library.js` has the library and title pages, `ui/discover.js` Discover and its result pages, `ui/addons.js` the Add-ons pages, `ui/subtitles.js` subtitles in the player, `ui/tv.js` the list of TVs; `ui/swarm-art.js` draws a picture for titles without one. `ui/swarm.js` draws the progress dots. The logo (`logo-still.svg`, `logo-moving.svg`) comes from Gemini's animated logo without its tile, and only moves while the app is working or music plays |
| `electron.mjs` | What the standalone app and Nebula share: dialogs, the engine process, keeping the PC awake, serving `ui/` in Nebula |
| `agent-tools.mjs` | The four tools of Nebula's assistant |
| `ui/bridge.js` | Connects the window to Nebula when it is shown there in a frame |
| `../../media-swarm-ui.mjs` | Nebula's side of that frame, in Nebula itself |
| `../../standalone/media-swarm/` | The standalone app's window and preload |

Measured on 2026-12-24 (Electron 45.3.4, Radeon RX 9070):

- The first write 2 GB into an empty file takes 10 to 16 s on NTFS and exFAT, which is why early pieces are parked.
- `cast-check.mjs` passed on a Samsung UN55RU7100 in 40 s: Sintel from its torrent, loaded again with subtitles, a skip to 5:00, pause, and a file converted to MPEG-TS from 0:20. The script cannot see whether the TV draws the subtitles. No real Chromecast has been tried.
- MKV, H.264, HEVC Main 10, AV1, AAC, Opus and FLAC play directly. AC-3 and E-AC-3 are silent and MPEG-4 AVI fails, so those are converted.

WebTorrent is a development dependency so that Nebula's core package leaves it out; the add-on build has to collect it, as Margin PDF's does. `no-webrtc/` replaces its native WebRTC module, so browser-only peers are not reached. Engine processes must be ended with the `close` request: uTP otherwise keeps them alive for 30 s.

State is kept in `<user data>/media-swarm/`: `downloads.json`, plus a `.torrent` and a `.bits` file (finished pieces) per download. Files that are already in the library are never overwritten, unless they are this torrent's own unfinished download or the user asks to download changed files again.

The library is what is in `Movies`, `TV`, `Music` and `Other`, so hand-added files appear too. Next to `downloads.json`, `watched.json` holds positions by library path without the ending, and `artwork.json` with `artwork/` holds pictures and descriptions. Removing a download deletes its unfinished files, except ones that were there before or replaced a finished one.

Artwork needs no account: Cinemeta for films and shows, MusicBrainz and the Cover Art Archive for albums. Only titles, artists and years are sent, and a setting turns it off. A match needs the same name and, for films and shows, the same year or one beside it when the year is known; otherwise a frame of the video or the album's own cover is used, and the user can choose another. Small open films such as Sintel are not in Cinemeta's search. MusicBrainz is often busy, so albums go last and are tried again after ten minutes.

Discover offers only what may be shared freely, because upload labels are unreliable: commercial films are often marked as public domain. Films come from `discover/catalogue.json` (1,670, from Wikidata: public domain in the United States, and either older than 95 full years or an American film whose upload says so too) and from open films picked by hand. Shows are a named list. Concerts come from the Archive's live music collection, where the artists allow it, and albums from its net labels under Creative Commons. Rebuild the catalogue with `node apps/media-swarm/discover/build-catalogue.mjs` (about 75 s) and read the films after 1930 before keeping it; `doubtful` in `hand-picked.json` keeps films out. Other titles are found by name through Cinemeta, and only open their JustWatch page in the browser.

Searches go to archive.org, and to Cinemeta unless online artwork is off. Versions are ranked by picture lines, whether the Archive's servers can keep up with streaming, format, downloads, and for music also the kind of recording. The start and end of a played file are fetched first, because players need both: films start in about 7 to 9 s, depending on the Archive's servers. Pictures are kept in `discover/` and the most popular concerts and albums in `discover.json`, in the state folder.

Add-ons for Stremio work here too; `../stremio-addons/README.md` says how and what is left out. When a converted file is skipped, playing starts at the full picture before the chosen moment, and the clock and subtitles follow that.

HDR is read from the file: `rangeOf` tells Dolby Vision without an HDR10 or SDR picture under it (profile 5) from HDR10 and HLG. Before a file is opened only its release name is known, so the "Dolby Vision only" warning in Discover is a guess: a WEB release marked DV and not HDR. "Convert HDR for this monitor" in Settings is off at first and applies to the window, never to a TV. It uses FFmpeg's `libplacebo` on the graphics card, up to 1440 lines, or `zscale` with `tonemap` up to 1080 lines, which is darker and cannot do profile 5. Eight seconds of 4K HDR10 took 3.7 and 4.9 s on the PC above. The tests use a made-up profile 5 marker; no real profile 5 film has been tried.

Debrid services are optional: Real-Debrid, TorBox, AllDebrid and Premiumize, under Sources. The keys are encrypted with Electron's `safeStorage` in `media-swarm-debrid.bin` in the profile of the app, so Nebula and the standalone app each keep their own. The main process hands them to the engine, which adds them to the Torrentio address, so Torrentio sees them. The window only learns whether a key is set, and engine errors are cleaned of keys. What a service already has plays from it; everything else, and every download, still uses BitTorrent. With a key Torrentio answers with that service's links only, so when it refuses the key the search is done again without one. This follows Torrentio's source code; no real account has been tried.

Casting sends the content, not the screen. Play on TV hands the TV an address on the home network that only that TV can open and that ends with the cast; `play` with a `tv` starts it, so the queue, the position and continue watching work as in the window. Files the TV knows go unchanged; otherwise FFmpeg converts only what is needed, to MPEG-TS for DLNA and MP4 for Chromecast, and skipping starts a new stream. Older Chromecasts get at most 1080p H.264 with stereo sound. Changing subtitles loads the file again at the same place, because neither kind of TV can add them later. Samsung and LG style subtitle links are sent; other DLNA TVs may ignore them. Subtitles inside a file are offered once it has finished downloading. While a TV plays, the PC is kept awake, and closing the app stops the TV.

In Nebula the app runs in a frame with its own origin. Minimizing keeps it going; closing it ends its engine, and with it downloads, seeding and a cast. The standalone app and the add-on use the same library and list, in `%APPDATA%/Media Swarm/media-swarm`. Only one engine can use them: a named pipe is the lock, and a second one says so and takes over once the first is closed. A Nebula with `GEMMA_HARNESS_USER_DATA` keeps its own.

Nebula's assistant has `media_swarm_look` (library, downloads, what is playing), `media_swarm_play`, `media_swarm_control` and `media_swarm_find`. None of them adds or removes anything: a search or magnet link opens in the window, where the user chooses. Playing on a TV and opening a magnet link ask first. Plan only mode has just `media_swarm_look`. `agent-routing.mjs` offers them for requests about films, shows and music.

Release, version 1.0.0 for both:

- Add-on: `npm run package:addons -- --key <path to the release key> --version 1.0.0 --app media-swarm`. Nebula has to know the app id, so users need a Nebula built with this code.
- Standalone: `npm run package:media-swarm`, which writes `dist/installer/Media-Swarm-Setup-1.0.0.exe`. It is not code-signed.

Checks: `node --test apps/media-swarm/engine/*.test.mjs apps/media-swarm/library/*.test.mjs apps/stremio-addons/*.test.mjs`; `node media-swarm-check.mjs`, which drives the real window against a local seeder and stand-ins for the Internet Archive and an add-on (add `main`, `addons` or `upgrades` to run one part, also side by side; `upgrades` has the watchlist, switching sources, up next, HDR and debrid keys); `node media-swarm-check.mjs tv`, which casts from the window to pretend TVs (set `MEDIA_SWARM_EXECUTABLE` to check a packaged app); `node media-swarm-nebula-check.mjs`, which installs the add-on in a separate Nebula and uses it there, also through the assistant; and `node apps/media-swarm/cast-check.mjs [part of its name]`, which plays on a real TV for about a minute (`--pretend` tries the script itself).
