import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AddonDesk, episodeFile} from './addon-desk.mjs';

test('an episode is found in a season pack by its name', () => {
  const files = ['P/Show.S01E01.mkv', 'P/Show.S01E10.mkv', 'P/Show.S01E01.srt', 'P/Sample/show.s01e01.sample.mkv', 'P/Show 2x01.mkv'].map((path, i) => ({path, length: i === 3 ? 5 : 1000}));
  assert.deepEqual([[1, 1], [1, 10], [2, 1], [1, 2]].map(([season, episode]) => episodeFile(files, season, episode)), [0, 1, 4, null]);
});
test('a torrent stream becomes a version with the right name and file', async () => {
  const kept = [], asked = [], discover = {keep: entry => kept.push(entry), version: (entry, how) => (asked.push(how), {id: 'v' + asked.length})}, downloads = {inspect: async () => ({infoHash: 'h'}), preview: () => ({files: [{path: 'P/s01e01.mkv', length: 1}, {path: 'P/s01e02.mkv', length: 1}]})};
  const desk = new AddonDesk({data: '.', downloads, discover, collection: null}), torrent = {how: 'torrent', infoHash: 'ab'.repeat(20), fileIndex: null, trackers: [], filename: null};
  desk.titles = new Map([['["series","tt1"]', {meta: {name: 'Show', release: '2019-', videos: [{id: 'tt1:1:2', season: 1, episode: 2, title: 'Two'}, {id: 'x', season: null, episode: null, title: 'A talk'}]}}], ['["movie","ex:1"]', {meta: {name: 'Film', release: '1999', videos: []}}]]);
  for (const [key, type, id, videoId] of [['a', 'series', 'tt1', 'tt1:1:2'], ['b', 'series', 'tt1', 'x'], ['c', 'movie', 'ex:1', 'ex:1']]) { desk.streams.set(key, {stream: torrent, type, id, videoId}); await desk.version(key); }
  assert.deepEqual(kept.map(({type, imdb, title, year}) => [type, imdb, title, year]), [['tv', 'tt1', 'Show', 2019], ['tv', 'tt1', 'Show', 2019], ['movie', null, 'Film', 1999]]);
  assert.deepEqual(asked.map(({fileIdx, episode}) => [fileIdx, episode]), [[1, {season: 1, number: 2, name: 'Two'}], [null, {season: null, number: null, name: 'A talk'}], [null, undefined]]);
});
test('subtitles for a library file are asked by its artwork number', async () => {
  const file = {root: 'r', path: 'TV/Show/Season 01/Show - S01E02.mkv', title: 't', season: 1, number: 2, length: 9}, collection = {files: new Map([['f', file]]), titles: new Map([['t', {key: 'k', type: 'tv'}]]), art: {k: {match: {id: 'tt1'}}}}, downloads = {playing: new Map([['p', {root: 'r', path: file.path, kind: 'video'}], ['song', {root: 'r', path: 'x', kind: 'audio'}]])};
  const desk = new AddonDesk({data: '.', downloads, discover: null, collection}), asked = []; desk.subtitlesFor = async (...args) => { asked.push(args); return []; };
  await desk.subtitlesOf('p'); await desk.subtitlesOf('song'); collection.art = {}; await desk.subtitlesOf('p');
  assert.deepEqual(asked, [['series', 'tt1:1:2', null, {filename: 'Show - S01E02.mkv', videoSize: 9}]]);
});
