import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Watchlist} from './watchlist.mjs';

test('Watchlist toggles, records recently streamed progress, hides, and persists', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'media-swarm-watchlist-'));
  t.after(() => rm(dir, {recursive: true, force: true}));

  const wl = new Watchlist({data: dir});
  await wl.load();
  assert.deepEqual(wl.get(), {watchlist: [], recent: []});

  const added = await wl.toggle({id: 'tt1375666', type: 'movie', title: 'Inception', year: 2010});
  assert.equal(added.saved, true);
  assert.equal(added.watchlist.length, 1);

  await wl.record({id: 'tt0903747', type: 'tv', title: 'Breaking Bad', year: 2008, season: 1, episode: 3, episodeName: 'And the Bag', position: 1200, duration: 2800});
  const reloaded = new Watchlist({data: dir});
  await reloaded.load();
  assert.equal(reloaded.watchlist[0].title, 'Inception');
  assert.equal(reloaded.recent[0].episode, 3);
  assert.equal(reloaded.recent[0].position, 1200);

  const removed = await reloaded.toggle({id: 'tt1375666', type: 'movie', title: 'Inception', year: 2010});
  assert.equal(removed.saved, false);
  assert.equal(removed.watchlist.length, 0);

  const film = (await reloaded.record({id: 'tt1375666', type: 'movie', title: 'Inception', season: null, episode: null, position: 60, duration: 8000})).recent[0];
  assert.deepEqual([film.season, film.episode], [null, null]);
  await reloaded.hideRecent('tt1375666');

  const hidden = await reloaded.hideRecent('tt0903747');
  assert.equal(hidden.recent.length, 0);
});
