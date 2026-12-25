import assert from 'node:assert/strict';
import test from 'node:test';
import {FileAttribute} from 'slsk-client';
import {groupSoulseekAlbums, soulseekQuality} from './soulseek.mjs';

test('soulseekQuality detects 24-bit FLAC, FLAC, and MP3 320 accurately', () => {
  assert.equal(soulseekQuality({file: 'Music\\Ella Langley\\still hungover\\01 hungover.flac', attribs: {[FileAttribute.BitDepth]: 24}}), '24-bit FLAC');
  assert.equal(soulseekQuality({file: 'Music\\Ella Langley\\still hungover\\01 hungover.flac', attribs: {[FileAttribute.BitDepth]: 16}}), 'FLAC');
  assert.equal(soulseekQuality({file: 'Music\\Ella Langley\\still hungover\\01 hungover.mp3', attribs: {[FileAttribute.Bitrate]: 320}}), 'MP3 320');
  assert.equal(soulseekQuality({file: 'Music\\Ella Langley\\still hungover\\01 hungover.mp3', attribs: {[FileAttribute.Bitrate]: 192}}), 'MP3');
});

test('groupSoulseekAlbums groups peer folders, rejects wrong albums, and ranks free-slot FLAC first', () => {
  const hits = [
    {user: 'peerA', file: '@@music\\Ella Langley\\still hungover (2024)\\01 hungover.mp3', size: 8e6, slots: true, speed: 500000, attribs: {[FileAttribute.Bitrate]: 320}},
    {user: 'peerA', file: '@@music\\Ella Langley\\still hungover (2024)\\02 i blame the bar.mp3', size: 7e6, slots: true, speed: 500000, attribs: {[FileAttribute.Bitrate]: 320}},
    {user: 'peerB', file: '@@flac\\Ella Langley - still hungover\\01 hungover.flac', size: 28e6, slots: true, speed: 900000, attribs: {[FileAttribute.BitDepth]: 16}},
    {user: 'peerB', file: '@@flac\\Ella Langley - still hungover\\02 i blame the bar.flac', size: 25e6, slots: true, speed: 900000, attribs: {[FileAttribute.BitDepth]: 16}},
    {user: 'peerB', file: '@@flac\\Ella Langley - still hungover\\cover.jpg', size: 2e5, slots: true, speed: 900000, attribs: {}},
    {user: 'peerC', file: '@@music\\Ella Langley\\Dandelion (2026)\\01 dandelion.flac', size: 30e6, slots: true, speed: 1000000, attribs: {}}
  ];
  const grouped = groupSoulseekAlbums(hits, {artist: 'Ella Langley', album: 'still hungover'});
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].user, 'peerB');
  assert.equal(grouped[0].quality, 'FLAC');
  assert.equal(grouped[0].tracks, 2);
  assert.equal(grouped[1].user, 'peerA');
  assert.equal(grouped[1].quality, 'MP3 320');
});
