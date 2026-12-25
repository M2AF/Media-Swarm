import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUDIO_ASSOCIATIONS,
  PROGID_AUDIO,
  PROGID_MAGNET,
  PROGID_TORRENT,
  PROGID_VIDEO,
  REGISTERED_APP_NAME,
  TORRENT_EXTENSIONS,
  VIDEO_ASSOCIATIONS,
  buildRegistrationEntries,
  extractMediaSwarmTargets,
  getWindowsDefaultsStatus,
  registerWindowsDefaults
} from './windows-defaults.mjs';

test('extractMediaSwarmTargets parses magnet links, .torrent files, video and audio files while skipping flags and scripts', () => {
  const argv = [
    'C:\\Program Files\\Media Swarm\\MediaSwarm.exe',
    '--allow-file-access-from-files',
    'standalone/media-swarm/main.mjs',
    'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Example',
    'D:\\Downloads\\Ubuntu.torrent',
    'D:\\Videos\\Movies\\Dune.mkv',
    'D:\\Music\\Album\\01 Track.flac',
    'D:\\Notes\\readme.txt',
    'D:\\Videos\\Movies\\Dune.mkv' // duplicate ignored
  ];
  const targets = extractMediaSwarmTargets(argv);
  assert.equal(targets.length, 4);
  assert.equal(targets[0].kind, 'magnet');
  assert.ok(targets[0].target.startsWith('magnet:?xt='));
  assert.equal(targets[1].kind, 'torrent');
  assert.ok(targets[1].target.endsWith('Ubuntu.torrent'));
  assert.equal(targets[2].kind, 'media');
  assert.equal(targets[2].mediaKind, 'video');
  assert.ok(targets[2].target.endsWith('Dune.mkv'));
  assert.equal(targets[3].kind, 'media');
  assert.equal(targets[3].mediaKind, 'audio');
  assert.ok(targets[3].target.endsWith('01 Track.flac'));
});

test('buildRegistrationEntries registers magnet protocol, .torrent, video, and audio extensions in HKCU', () => {
  const entries = buildRegistrationEntries('C:\\Apps\\MediaSwarm.exe', 'C:\\Apps\\icon.ico');
  const find = (key, valueName = '') => entries.find(e => e.key === key && e.valueName === valueName);

  assert.equal(find('HKCU\\Software\\RegisteredApplications', REGISTERED_APP_NAME)?.data, 'Software\\MediaSwarm\\Capabilities');
  assert.equal(find('HKCU\\Software\\MediaSwarm\\Capabilities\\URLAssociations', 'magnet')?.data, PROGID_MAGNET);
  assert.equal(find('HKCU\\Software\\MediaSwarm\\Capabilities\\FileAssociations', '.torrent')?.data, PROGID_TORRENT);
  assert.equal(find('HKCU\\Software\\MediaSwarm\\Capabilities\\FileAssociations', '.mkv')?.data, PROGID_VIDEO);
  assert.equal(find('HKCU\\Software\\MediaSwarm\\Capabilities\\FileAssociations', '.mp4')?.data, PROGID_VIDEO);
  assert.equal(find('HKCU\\Software\\MediaSwarm\\Capabilities\\FileAssociations', '.flac')?.data, PROGID_AUDIO);
  assert.equal(find('HKCU\\Software\\MediaSwarm\\Capabilities\\FileAssociations', '.mp3')?.data, PROGID_AUDIO);
  assert.equal(find('HKCU\\Software\\Classes\\magnet\\shell\\open\\command', '')?.data, '"C:\\Apps\\MediaSwarm.exe" "%1"');
  assert.ok(TORRENT_EXTENSIONS.includes('torrent'));
  assert.ok(VIDEO_ASSOCIATIONS.includes('mkv') && VIDEO_ASSOCIATIONS.includes('mp4'));
  assert.ok(AUDIO_ASSOCIATIONS.includes('mp3') && AUDIO_ASSOCIATIONS.includes('flac'));
});

test('registerWindowsDefaults and getWindowsDefaultsStatus use mocked reg.exe cleanly', async () => {
  if (process.platform !== 'win32') return;
  const calls = [];
  const fakeExec = async (bin, args) => {
    calls.push({bin, args});
    if (args[0] === 'query' && args[1].includes('MediaSwarm.Video')) {
      return {stdout: '    (Default)    REG_SZ    "C:\\Apps\\MediaSwarm.exe" "%1"\r\n'};
    }
    return {stdout: 'OK'};
  };
  const reg = await registerWindowsDefaults('C:\\Apps\\MediaSwarm.exe', {exec: fakeExec});
  assert.equal(reg.registered, true);
  assert.ok(calls.length > 50);
  assert.ok(calls.every(c => c.bin === 'reg.exe' && c.args[0] === 'add'));

  const status = await getWindowsDefaultsStatus({exec: fakeExec});
  assert.equal(status.registered, true);
  assert.equal(status.exePath, 'C:\\Apps\\MediaSwarm.exe');
});
